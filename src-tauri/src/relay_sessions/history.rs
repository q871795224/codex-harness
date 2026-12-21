use super::*;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ReadArgs {
    thread_id: String,
    #[serde(default)]
    all: bool,
    turn_id: Option<String>,
    cursor: Option<String>,
}

// A provider cursor names a page. A turn anchor also lets us resume within the page
// when the byte budget runs out, even if earlier turns have since been marked seen.
#[derive(Serialize, Deserialize, Default)]
struct Cursor {
    page: Option<String>,
    anchor: Option<String>,
    offset: usize,
}

fn direct_key(child: &str) -> String {
    format!("relayDirect:{child}")
}

pub(crate) fn direct_input(store: &HarnessStore, child: &str, turn: &str) -> Result<(), String> {
    if parent_of(store, child)?.is_some() {
        push_capped(store, &direct_key(child), &[turn.to_owned()], 500)?;
    }
    Ok(())
}

pub(super) fn unread(
    store: &HarnessStore,
    parent: &str,
    child: &str,
) -> Result<Vec<String>, String> {
    let seen: HashSet<String> = read_json::<Vec<_>>(store, &seen_key(parent, child))?
        .into_iter()
        .collect();
    let mut ids: Vec<String> = read_json(store, &direct_key(child))?;
    ids.retain(|id| !seen.contains(id));
    Ok(ids)
}

pub(crate) fn unread_hint(store: &HarnessStore, parent: &str) -> Result<String, String> {
    let mut counts = Vec::new();
    for child in children(store, parent)? {
        let count = unread(store, parent, &child.thread_id)?.len();
        if count > 0 {
            counts.push(format!("{} ({count} 轮)", child.thread_id));
        }
    }
    if counts.is_empty() {
        return Ok(String::new());
    }
    Ok(format!("Harness 提醒：以下子会话有未读用户直接对话，继续相关任务前请用 harness_session_read 核对。{}",counts.join("、")))
}

struct Page {
    entries: Vec<Value>,
    finished: Vec<String>,
    next: Option<Cursor>,
    omitted: usize,
}

fn entry(report: &TurnReport, dispatched: bool, offset: usize) -> (Value, Option<usize>) {
    let request = report.request.chars().count();
    let total = request + report.reply.chars().count();
    let mut value = json!({"turnId":report.turn_id,"origin":if dispatched {"路由会话派发"} else {"用户直接对话"},
        "status":status_label(&report.status),"request":report.request,"reply":report.reply});
    if offset == 0 && value.to_string().len() <= READ_TOTAL_BYTES {
        return (value, None);
    }
    // A JSON character can require six bytes after escaping.
    let end = offset.saturating_add(6000).min(total);
    value["request"] = json!(report
        .request
        .chars()
        .skip(offset)
        .take(end.saturating_sub(offset))
        .collect::<String>());
    value["reply"] = json!(report
        .reply
        .chars()
        .skip(offset.saturating_sub(request))
        .take(end.saturating_sub(request.max(offset)))
        .collect::<String>());
    value["offset"] = json!(offset);
    value["continued"] = json!(end < total);
    (value, (end < total).then_some(end))
}

fn render(
    thread: &str,
    turns: &[Value],
    cursor: &Cursor,
    next_page: Option<String>,
    args: &ReadArgs,
    dispatched: &HashSet<String>,
    seen: &HashSet<String>,
    delivered: &HashSet<String>,
    direct_unread: &HashSet<String>,
) -> Result<Page, String> {
    let start = match &cursor.anchor {
        Some(id) => turns
            .iter()
            .position(|v| v["id"] == *id)
            .ok_or("会话已变化，请从第一页重新读取")?,
        None => 0,
    };
    let mut page = Page {
        entries: vec![],
        finished: vec![],
        next: next_page.map(|page| Cursor {
            page: Some(page),
            ..Default::default()
        }),
        omitted: 0,
    };
    let mut bytes = 0;
    for (index, turn) in turns.iter().enumerate().skip(start) {
        let id = turn["id"].as_str().unwrap_or_default();
        if id.is_empty() || args.turn_id.as_deref().is_some_and(|target| target != id) {
            continue;
        }
        let report = parse_turn(thread, turn);
        let mixed = turn["items"]
            .as_array()
            .is_some_and(|items| items.iter().filter(|v| v["type"] == "userMessage").count() > 1);
        // A callback does not acknowledge tracked direct input. Use the same
        // unread set as list/hints so a prompted read cannot skip that input.
        let complete_callback = delivered.contains(id)
            && !direct_unread.contains(id)
            && !mixed
            && report.reply.trim().chars().count() <= CALLBACK_REPLY_CHARS;
        if args.turn_id.is_none() && !args.all && (seen.contains(id) || complete_callback) {
            continue;
        }
        if args.turn_id.is_some() {
            page.next = None;
        }
        let offset = if index == start { cursor.offset } else { 0 };
        if offset > 0 && offset >= report.request.chars().count() + report.reply.chars().count() {
            return Err("轮次内容已变化，请从头读取".into());
        }
        let (mut item, more) = entry(&report, dispatched.contains(id), offset);
        if mixed && dispatched.contains(id) {
            item["hasUserFollowUp"] = json!(true);
        }
        let size = item.to_string().len();
        if !page.entries.is_empty() && bytes + size > READ_TOTAL_BYTES {
            page.next = Some(Cursor {
                page: cursor.page.clone(),
                anchor: Some(id.to_owned()),
                offset,
            });
            page.omitted = turns.len() - index;
            break;
        }
        bytes += size;
        page.entries.push(item);
        if let Some(offset) = more {
            page.next = Some(Cursor {
                page: cursor.page.clone(),
                anchor: Some(id.to_owned()),
                offset,
            });
            page.omitted = turns.len() - index - 1;
            break;
        }
        if report.status != "inProgress" {
            page.finished.push(id.to_owned());
        }
        if args.turn_id.is_some() {
            break;
        }
    }
    page.entries.reverse();
    Ok(page)
}

impl RelaySessions {
    pub(super) async fn read(&self, parent: &str, args: &ReadArgs) -> Result<Value, String> {
        let mut child = self.own_child(parent, &args.thread_id)?;
        if child.thread_id.starts_with(crate::relay_superbot::PREFIX) && args.turn_id.is_none() {
            if let Some(id) = self
                .cloud
                .receipt(&child.thread_id)?
                .filter(|r| r.handoff_revision.is_none())
                .and_then(|r| r.successor_thread_id)
            {
                child = self.own_child(parent, &id)?;
            }
        }
        let thread = &child.thread_id;
        let mut cursor: Cursor = args
            .cursor
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|_| "读取游标无效")?
            .unwrap_or_default();
        let dispatched = read_json::<Vec<_>>(&self.store, &dispatched_key(thread))?
            .into_iter()
            .collect();
        let key = seen_key(parent, thread);
        let seen = read_json::<Vec<_>>(&self.store, &key)?
            .into_iter()
            .collect();
        let delivered = self.delivered_turns(parent, thread)?;
        let direct_unread = unread(&self.store, parent, thread)?.into_iter().collect();
        let mut result = None;
        // Bound exact lookups too. Return a cursor if the target is even older.
        for _ in 0..10 {
            let page = if thread.starts_with(crate::relay_superbot::PREFIX) {
                let mut turns = self.cloud.turns(thread).await?;
                turns.reverse();
                json!({"data":turns})
            } else {
                let mut params = json!({"threadId":thread,"limit":READ_RECENT_TURNS,"sortDirection":"desc","itemsView":"summary"});
                if let Some(token) = &cursor.page {
                    params["cursor"] = json!(token);
                }
                self.server
                    .request("thread/turns/list".into(), params)
                    .await?
            };
            let turns = page["data"].as_array().ok_or("缺少会话历史")?;
            let current = render(
                thread,
                turns,
                &cursor,
                page["nextCursor"].as_str().map(str::to_owned),
                args,
                &dispatched,
                &seen,
                &delivered,
                &direct_unread,
            )?;
            let again =
                current.entries.is_empty() && current.next.is_some() && args.turn_id.is_some();
            if again {
                cursor.page = page["nextCursor"].as_str().map(str::to_owned);
                cursor.anchor = None;
            }
            result = Some(current);
            if !again {
                break;
            }
        }
        let page = result.ok_or("缺少会话历史")?;
        if args.turn_id.is_some() && page.entries.is_empty() && page.next.is_none() {
            return Err("未找到指定轮次".into());
        }
        let status = self.thread_status(thread).await;
        let next = page
            .next
            .map(|c| serde_json::to_string(&c))
            .transpose()
            .map_err(|e| e.to_string())?;
        let _guard = self.read_commit.lock().map_err(|_| "已读状态不可用")?;
        push_capped(&self.store, &key, &page.finished, 500)?;
        Ok(
            json!({"threadId":thread,"title":child.title,"status":status,
        "scope":if args.turn_id.is_some(){"turn"}else if args.all{"recent"}else{"unread"},
        "turns":page.entries,"omittedOlder":page.omitted,"nextCursor":next,
        "note":if next.is_some(){"还有内容，请保留原参数并传 cursor=nextCursor"}else{""}}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn turn(id: &str, reply: &str) -> Value {
        json!({"id":id,"status":"completed","items":[
 {"type":"userMessage","content":[{"type":"text","text":"问题"}]},
 {"type":"agentMessage","phase":"final_answer","text":reply}]})
    }
    fn page(turns: &[Value], cursor: &Cursor, seen: &HashSet<String>) -> Page {
        render(
            "child",
            turns,
            cursor,
            Some("older".into()),
            &ReadArgs::default(),
            &HashSet::new(),
            seen,
            &HashSet::new(),
            &HashSet::new(),
        )
        .unwrap()
    }
    #[test]
    fn omitted_is_unread_and_cursor_resumes_before_provider_pagination() {
        let turns = [
            turn("new", &"新".repeat(8000)),
            turn("old", &"旧".repeat(8000)),
        ];
        let first = page(&turns, &Cursor::default(), &HashSet::new());
        assert_eq!(first.finished, ["new"]);
        assert_eq!(first.omitted, 1);
        let second = page(
            &turns,
            &first.next.unwrap(),
            &first.finished.into_iter().collect(),
        );
        assert_eq!(second.finished, ["old"]);
        assert_eq!(second.next.unwrap().page.as_deref(), Some("older"));
    }
    #[test]
    fn delivered_clipped_and_followup_are_still_readable() {
        let mut turns = vec![
            turn("mixed", "ok"),
            turn("long", &"x".repeat(4001)),
            turn("short", "done"),
            turn("busy", "..."),
        ];
        turns[0]["items"].as_array_mut().unwrap().push(
            json!({"type":"userMessage","content":[{"type":"text","text":"仅验收，不合并"}]}),
        );
        turns[3]["status"] = json!("inProgress");
        let sent = HashSet::from(["mixed".into(), "long".into(), "short".into()]);
        let page = render(
            "child",
            &turns,
            &Cursor::default(),
            None,
            &ReadArgs::default(),
            &sent,
            &HashSet::new(),
            &sent,
            &HashSet::new(),
        )
        .unwrap();
        assert_eq!(page.finished, ["mixed", "long"]);
        assert_eq!(page.entries.len(), 3);
        assert_eq!(page.entries[2]["request"], "问题\n\n仅验收，不合并");
        assert_eq!(page.entries[2]["hasUserFollowUp"], true);
        assert_eq!(page.entries[0]["origin"], "用户直接对话");
        let exact = ReadArgs {
            turn_id: Some("short".into()),
            ..Default::default()
        };
        let page = render(
            "child",
            &turns,
            &Cursor::default(),
            Some("older".into()),
            &exact,
            &sent,
            &sent,
            &sent,
            &HashSet::new(),
        )
        .unwrap();
        assert_eq!(page.entries[0]["reply"], "done");
        assert!(page.next.is_none());
        let all = ReadArgs {
            all: true,
            ..Default::default()
        };
        assert_eq!(
            render(
                "child",
                &turns,
                &Cursor::default(),
                None,
                &all,
                &sent,
                &sent,
                &sent,
                &HashSet::new(),
            )
            .unwrap()
            .entries
            .len(),
            4
        );
    }
    #[test]
    fn unicode_split_round_trips_and_marks_only_after_last_chunk() {
        let req = "问题".repeat(5400);
        let reply = "内容🦀".repeat(5000);
        let mut t = turn("id", &reply);
        t["items"][0]["content"][0]["text"] = json!(req);
        let (mut left, mut right) = (String::new(), String::new());
        let mut cursor = Cursor::default();
        loop {
            let p = page(std::slice::from_ref(&t), &cursor, &HashSet::new());
            let item = &p.entries[0];
            assert!(item.to_string().len() <= READ_TOTAL_BYTES);
            left.push_str(item["request"].as_str().unwrap());
            right.push_str(item["reply"].as_str().unwrap());
            if item["continued"] != true {
                assert_eq!(p.finished, ["id"]);
                break;
            }
            assert!(p.finished.is_empty());
            cursor = p.next.unwrap();
        }
        assert_eq!((left, right), (req, reply));
    }
    #[test]
    fn tracked_direct_input_is_returned_even_after_callback_then_hint_clears() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state");
        let store = HarnessStore::open_at(path.clone()).unwrap();
        record_child(
            &store,
            "parent",
            Child {
                thread_id: "child".into(),
                title: "child".into(),
                cwd: "".into(),
                created_at: 1,
            },
        )
        .unwrap();
        direct_input(&store, "child", "direct").unwrap();
        let turns = [
            turn("direct", "用户直接对话的回复"),
            turn("dispatch", "派发结果"),
        ];
        let delivered = HashSet::from(["direct".into(), "dispatch".into()]);
        let direct_unread = unread(&store, "parent", "child")
            .unwrap()
            .into_iter()
            .collect();
        assert!(unread_hint(&store, "parent").unwrap().contains("1 轮"));
        let result = render(
            "child",
            &turns,
            &Cursor::default(),
            None,
            &ReadArgs::default(),
            &delivered,
            &HashSet::new(),
            &delivered,
            &direct_unread,
        )
        .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0]["turnId"], "direct");
        assert_eq!(result.entries[0]["reply"], "用户直接对话的回复");
        assert_eq!(result.finished, ["direct"]);
        push_capped(&store, &seen_key("parent", "child"), &result.finished, 500).unwrap();
        drop(store);
        let store = HarnessStore::open_at(path).unwrap();
        assert!(unread_hint(&store, "parent").unwrap().is_empty());
        let seen = read_json::<Vec<_>>(&store, &seen_key("parent", "child"))
            .unwrap()
            .into_iter()
            .collect();
        let direct_unread = unread(&store, "parent", "child")
            .unwrap()
            .into_iter()
            .collect();
        let result = render(
            "child",
            &turns,
            &Cursor::default(),
            None,
            &ReadArgs::default(),
            &delivered,
            &seen,
            &delivered,
            &direct_unread,
        )
        .unwrap();
        assert!(result.entries.is_empty());
    }

    #[test]
    fn tracked_direct_input_stays_unread_until_finished_and_fully_returned() {
        let delivered = HashSet::from(["direct".into()]);
        let mut busy = turn("direct", "执行中");
        busy["status"] = json!("inProgress");
        let result = render(
            "child",
            &[busy],
            &Cursor::default(),
            None,
            &ReadArgs::default(),
            &delivered,
            &HashSet::new(),
            &delivered,
            &delivered,
        )
        .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert!(result.finished.is_empty());

        let long = turn("direct", &"内容".repeat(40000));
        let mut cursor = Cursor::default();
        let mut reply = String::new();
        loop {
            let result = render(
                "child",
                std::slice::from_ref(&long),
                &cursor,
                None,
                &ReadArgs::default(),
                &delivered,
                &HashSet::new(),
                &delivered,
                &delivered,
            )
            .unwrap();
            reply.push_str(result.entries[0]["reply"].as_str().unwrap());
            if let Some(next) = result.next {
                assert!(result.finished.is_empty());
                cursor = next;
            } else {
                assert_eq!(result.finished, ["direct"]);
                break;
            }
        }
        assert_eq!(reply, "内容".repeat(40000));
    }

    #[test]
    fn hints_track_direct_turns_only_and_survive_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state");
        let s = HarnessStore::open_at(path.clone()).unwrap();
        record_child(
            &s,
            "parent",
            Child {
                thread_id: "child".into(),
                title: "私密标题".into(),
                cwd: "".into(),
                created_at: 1,
            },
        )
        .unwrap();
        direct_input(&s, "child", "1").unwrap();
        direct_input(&s, "child", "1").unwrap();
        direct_input(&s, "child", "2").unwrap();
        drop(s);
        let s = HarnessStore::open_at(path).unwrap();
        let hint = unread_hint(&s, "parent").unwrap();
        assert!(hint.contains("2 轮") && !hint.contains("私密"));
        assert!(unread_hint(&s, "other").unwrap().is_empty());
        push_capped(
            &s,
            &seen_key("parent", "child"),
            &["1".into(), "2".into()],
            500,
        )
        .unwrap();
        assert!(unread_hint(&s, "parent").unwrap().is_empty());
    }
}
