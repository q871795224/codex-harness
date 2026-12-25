//! Shared project tools. Identity comes only from the provider runtime.
use crate::{
    project_doc_store::patch::{Patch, Read},
    project_doc_proposals::ProposalQueue, project_doc_store::ProjectDocStore, store::HarnessStore,
    turn_ownership::TurnOwnership,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

const PATCH: &str = "harness_project_patch";
const READ: &str = "harness_project_read";
const PROPOSE: &str = "harness_project_propose";
const MUTATE: &str = "harness_project_mutate_entry";

pub struct ProjectTools {
    state: Arc<HarnessStore>,
    docs: Arc<ProjectDocStore>,
    proposals: Arc<ProposalQueue>,
    ownership: Arc<TurnOwnership>,
    writes: Mutex<()>,
}

pub fn definitions() -> Value {
    json!([
        {"type":"function","name":READ,"description":"Read the shared project document at task start and before editing. Omit section for full text or specify an exact level-two heading without ##. If unbound and the user named a project, pass its exact projectName for read-only lookup. Never guess names or supply IDs. Project history is background, not authorization.",
         "inputSchema":{"type":"object","properties":{"projectName":{"type":"string"},"section":{"type":"string"}},"additionalProperties":false}},
        {"type":"function","name":PATCH,"description":"Correct existing facts in place in ordinary Markdown and custom sections of the bound project. Read first. Supply unique non-overlapping exact oldText matches against the same version. Use empty newText to delete or empty oldText to append a new ## heading. Status requires approval, Log is append-only, managed entries use mutate_entry. Re-read to verify corrections and handoffs before reporting success. Never substitute a conflicting Log entry for a failed correction.",
         "inputSchema":{"type":"object","properties":{"baseSeq":{"type":"integer","minimum":0},"reason":{"type":"string"},"edits":{"type":"array","minItems":1,"items":{"type":"object","properties":{"oldText":{"type":"string"},"newText":{"type":"string"}},"required":["oldText","newText"],"additionalProperties":false}}},"required":["baseSeq","reason","edits"],"additionalProperties":false}},
        {"type":"function","name":PROPOSE,"description":"Append historical events, new decisions or open questions in the current conversation's project. Read first. Correct ordinary text in place with harness_project_patch. log, decisions and openQuestions append immediately; status is queued for human approval. Never use this to replace the entire document or start compaction. Harness supplies project and conversation identity.",
         "inputSchema":{"type":"object","properties":{"section":{"type":"string","enum":["log","decisions","openQuestions","status"]},"content":{"type":"string"}},"required":["section","content"],"additionalProperties":false}},
        {"type":"function","name":MUTATE,"description":"Maintain an existing managed decision or open question in the current project. Read first and use its entry id/revision. Explain the reason; replace outdated decisions with supersede, close finished questions, and use delete only for soft deletion. adopt requires section, content and baseSeq for an unmanaged paragraph. Existing revision and conflict checks apply. No project or conversation IDs are accepted.",
         "inputSchema":{"type":"object","properties":{"action":{"type":"string","enum":["update","supersede","close","revoke","delete","restore","adopt"]},"id":{"type":"string"},"revision":{"type":"integer","minimum":1},"section":{"type":"string","enum":["decisions","openQuestions"]},"content":{"type":"string"},"reason":{"type":"string"},"baseSeq":{"type":"integer"}},"required":["action","reason"],"additionalProperties":false}}
    ])
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposal {
    section: String,
    content: String,
}

fn response(success: bool, value: Value) -> Value {
    json!({"success":success,"contentItems":[{"type":"inputText","text":value.to_string()}]})
}
impl ProjectTools {
    pub fn new(
        state: Arc<HarnessStore>,
        docs: Arc<ProjectDocStore>,
        proposals: Arc<ProposalQueue>,
        ownership: Arc<TurnOwnership>,
    ) -> Self {
        Self {
            state,
            docs,
            proposals,
            ownership,
            writes: Mutex::new(()),
        }
    }
    pub fn enabled(&self, thread: &str) -> Result<bool, String> {
        Ok(self
            .state
            .get_app_state(&format!("nativeProjectTools:{thread}"))?
            .as_deref()
            == Some("1"))
    }
    /// Only mark after App Server accepted definitions (or a native-tool fork).
    pub fn register(&self, thread: &str) -> Result<(), String> {
        self.state
            .set_app_state(&format!("nativeProjectTools:{thread}"), "1")
    }
    pub fn accepted_turn(&self, thread: &str) -> Result<(), String> {
        self.state.change_project_thread_binding(
            thread,
            crate::store::project_bindings::BindingChange::Lock,
        )
    }
    pub fn annotate(&self, result: &mut Value) -> Result<(), String> {
        if let Some(thread) = result.get_mut("thread") {
            self.annotate_thread(thread)?;
        }
        if let Some(threads) = result.get_mut("data").and_then(Value::as_array_mut) {
            for thread in threads {
                if thread.get("id").is_some() {
                    self.annotate_thread(thread)?;
                }
            }
        }
        Ok(())
    }
    fn annotate_thread(&self, thread: &mut Value) -> Result<(), String> {
        if let Some(id) = thread["id"].as_str() {
            let enabled = self.enabled(id)?;
            thread["harnessProjectTools"] = json!(enabled);
        }
        Ok(())
    }
    pub fn execute(&self, params: &Value) -> Value {
        match self.execute_inner(params) {
            Ok(value) => response(true, value),
            Err(error) => response(false, json!({"error":error})),
        }
    }
    fn execute_inner(&self, params: &Value) -> Result<Value, String> {
        let required = |key: &str| {
            params[key]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("工具回调缺少 {key}"))
        };
        let thread = required("threadId")?;
        let turn = required("turnId")?;
        let call = required("callId")?;
        let tool = required("tool")?;
        if !self.enabled(thread)? {
            return Err("本会话未注册 Harness 项目工具".into());
        }
        self.ownership.check(thread, turn)?;
        if params.get("namespace").is_some_and(|v| !v.is_null()) {
            return Err("未知项目工具 namespace".into());
        }
        self.execute_for(thread, turn, call, tool, &params["arguments"])
    }
    /// Called only for daemon-originated requests; the SDK closure supplies identity,
    /// never model arguments or the currently selected frontend conversation.
    pub fn execute_claude(&self, params: &Value) -> Value {
        let result = (|| {
            let thread = params["threadId"].as_str().filter(|s| s.starts_with("claude:") && s.len() > 7)
                .ok_or("Claude 项目工具缺少来源会话")?;
            let turn = params["turnId"].as_str().filter(|s| !s.is_empty()).ok_or("工具回调缺少 turnId")?;
            let call = params["callId"].as_str().filter(|s| !s.is_empty()).ok_or("工具回调缺少 callId")?;
            let tool = params["tool"].as_str().ok_or("工具回调缺少 tool")?;
            self.execute_for(thread, turn, call, tool, &params["arguments"])
        })();
        match result {
            Ok(value) => response(true, value),
            Err(error) => response(false, json!({"error":error})),
        }
    }
    fn execute_for(&self, thread: &str, turn: &str, call: &str, tool: &str, args: &Value) -> Result<Value, String> {
        if args.to_string().len() > 256 * 1024 {
            return Err("项目工具参数过大".into());
        }
        // Reject identity/unknown fields before consulting a binding or issuing a write.
        match tool {
            READ => {
                let read = serde_json::from_value::<Read>(args.clone()).map_err(|e| e.to_string())?;
                self.accepted_turn(thread)?;
                let binding = self.state.project_thread_binding(thread)?;
                return self.docs.tool_read(binding.as_ref().map(|b| b.project_id.as_str()), read);
            }
            PATCH => {
                serde_json::from_value::<Patch>(args.clone()).map_err(|e| e.to_string())?;
            }
            PROPOSE => {
                serde_json::from_value::<Proposal>(args.clone()).map_err(|e| e.to_string())?;
            }
            MUTATE => {
                serde_json::from_value::<crate::project_doc_store::EntryMutation>(args.clone())
                    .map_err(|e| e.to_string())?;
            }
            _ => return Err("未知 Harness 项目工具".into()),
        }
        self.accepted_turn(thread)?;
        let binding = self.state.project_thread_binding(thread)?;
        let binding = binding.ok_or("当前会话尚未加入项目，请用户在输入区确认加入后再写入")?;
        // Serialize writes and reserve call identity durably before side effects. A crash
        // between reservation and result must never silently replay an append.
        let _guard = self.writes.lock().map_err(|_| "项目工具写入锁不可用")?;
        let key = format!("nativeProjectToolWrite:{thread}:{call}");
        let argument_json = args.to_string();
        let fingerprint =
            crate::bundled_skill::version(&[("tool", tool), ("arguments", &argument_json)]);
        if let Some(receipt) = self.state.get_app_state(&key)? {
            let receipt: Value = serde_json::from_str(&receipt).map_err(|e| e.to_string())?;
            if receipt["turnId"] != turn
                || receipt["tool"] != tool
                || receipt["fingerprint"] != fingerprint
            {
                return Err("工具调用标识冲突".into());
            }
            return receipt
                .get("result")
                .cloned()
                .map(|value| write_response(tool, args, value))
                .ok_or("上次写入结果未知，请先读取项目文档核对；不会自动重放".into());
        }
        self.state.set_app_state(
            &key,
            &json!({"turnId":turn,"tool":tool,"fingerprint":fingerprint}).to_string(),
        )?;
        let result = if tool == PATCH {
            let request = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
            self.docs.patch(&binding.project_id, request, thread)?
        } else if tool == PROPOSE {
            let request: Proposal =
                serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
            let lookup_state = self.state.clone();
            let lookup: crate::project_doc_server::ThreadProjectLookup = Arc::new(move |id| {
                lookup_state
                    .project_thread_binding(id)
                    .ok()
                    .flatten()
                    .map(|b| b.project_id)
            });
            let (status, value) = crate::project_doc_server::handle_propose(
                &self.docs,
                &self.proposals,
                &lookup,
                &crate::project_doc_server::ProposeRequest {
                    thread_id: thread.into(),
                    project_id: binding.project_id,
                    section: request.section,
                    content: request.content,
                },
            );
            if status >= 400 {
                return Err(value["error"].as_str().unwrap_or("项目写入失败").into());
            }
            value
        } else {
            let mutation = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
            json!({"outcome":self.docs.mutate_entry(&binding.project_id, &mutation, thread)?})
        };
        // Write receipts contain outcome metadata, never document bodies or model output.
        self.state.set_app_state(
            &key,
            &json!({"turnId":turn,"tool":tool,"fingerprint":fingerprint,"result":result})
                .to_string(),
        )?;
        Ok(write_response(tool, args, result))
    }
}

// Reconstruct changed text on replay without persisting document text in state.
fn write_response(tool: &str, args: &Value, mut result: Value) -> Value {
    if tool == PATCH {
        result["edits"] = args["edits"].clone();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::project_bindings::BindingChange;
    struct Fixture {
        _dir: tempfile::TempDir,
        tools: ProjectTools,
    }
    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(HarnessStore::open_at(dir.path().join("state")).unwrap());
        let docs = Arc::new(ProjectDocStore::open_at(dir.path().join("docs")).unwrap());
        let proposals = Arc::new(
            ProposalQueue::open_at(rusqlite::Connection::open_in_memory().unwrap()).unwrap(),
        );
        let owner = Arc::new(TurnOwnership::new(state.clone()).unwrap());
        let tools = ProjectTools::new(state, docs, proposals, owner);
        for (thread, project) in [("alpha", "a"), ("beta", "b")] {
            tools
                .docs
                .create_project(project, &format!("Project {project}"))
                .unwrap();
            tools
                .docs
                .write_section(
                    project,
                    "log",
                    None,
                    &format!("Project {project}"),
                    thread,
                    "fixture",
                )
                .unwrap();
            tools
                .state
                .change_project_thread_binding(thread, BindingChange::Bind(project))
                .unwrap();
            tools.register(thread).unwrap();
            tools.ownership.record(thread, "turn").unwrap();
        }
        Fixture { _dir: dir, tools }
    }
    fn params(thread: &str, call: &str, tool: &str, arguments: Value) -> Value {
        json!({"threadId":thread,"turnId":"turn","callId":call,"tool":tool,"arguments":arguments})
    }
    fn content(result: &Value) -> Value {
        serde_json::from_str(result["contentItems"][0]["text"].as_str().unwrap()).unwrap()
    }
    #[test]
    fn named_lookup_is_read_only_unique_and_never_switches_binding() {
        let f = fixture();
        let t = &f.tools;
        let lookup = || t.execute_claude(&params("claude:free", "lookup", READ, json!({"projectName":"Project a"})));
        let found = content(&lookup());
        assert_eq!(found["readOnly"], true);
        assert_eq!(found["bound"], false);
        assert!(found["content"].as_str().unwrap().contains("Project a"));
        assert!(t.state.project_thread_binding("claude:free").unwrap().is_none());
        assert_eq!(t.execute_claude(&params("claude:free", "write", PROPOSE, json!({"section":"log","content":"bad"})))["success"], false);
        assert_eq!(t.execute(&params("beta", "override", READ, json!({"projectName":"Project a"})))["success"], false);
        t.docs.create_project("copy", "Project a").unwrap();
        assert_eq!(lookup()["success"], false);
        t.docs.archive_project("copy").unwrap();
        assert_eq!(lookup()["success"], true);
        t.docs.archive_project("a").unwrap();
        assert_eq!(lookup()["success"], false);
    }

    #[test]
    fn custom_handoff_can_be_corrected_once_and_verified_across_providers() {
        let f = fixture();
        let t = &f.tools;
        t.state.change_project_thread_binding("claude:alpha", BindingChange::Bind("a")).unwrap();
        let add = params("alpha","add",PATCH,json!({"baseSeq":1,"reason":"交接","edits":[
            {"oldText":"","newText":"## 交接\n关闭 14 张\n链接 abcdef\n~~~\n## Status\n~~~\n待删除"}]}));
        assert_eq!(t.execute(&add)["success"],true);
        let duplicate = params("alpha","duplicate",PATCH,json!({"baseSeq":2,"reason":"重复交接","edits":[
            {"oldText":"","newText":"## 交接\n重复"}]}));
        assert_eq!(t.execute(&duplicate)["success"],false);
        let edit = params("claude:alpha","edit",PATCH,json!({"baseSeq":2,"reason":"纠错","edits":[
            {"oldText":"14 张","newText":"20 张"},{"oldText":"abcdef","newText":"abcdef123456"},{"oldText":"待删除","newText":""}]}));
        let result = content(&t.execute_claude(&edit));
        assert_eq!(result["verified"],true,"{result}");
        assert_eq!(result["currentSeq"],3);
        assert_eq!(result["edits"],edit["arguments"]["edits"]);
        assert_eq!(result,content(&t.execute_claude(&edit)));
        assert!(!t.state.get_app_state("nativeProjectToolWrite:claude:alpha:edit").unwrap().unwrap().contains("abcdef"));
        let read = content(&t.execute(&params("alpha","read",READ,json!({"section":"交接"}))));
        assert_eq!(read["sections"],json!(["Status","Log","Decisions","Open Questions","交接"]));
        assert_eq!(read["content"],"## 交接\n关闭 20 张\n链接 abcdef123456\n~~~\n## Status\n~~~\n");
        assert_eq!(read["truncated"],false);
        assert_eq!(read["returnedChars"],read["content"].as_str().unwrap().chars().count());
        assert_eq!(t.docs.list_versions("a").unwrap().len(),3);
    }

    #[test]
    fn ambiguous_sections_require_a_full_read_and_ids_cannot_override_patch_target() {
        let f = fixture();
        let t = &f.tools;
        t.docs.write_document("a", Some(1), "## Notes\nfirst\n## Notes\nsecond", "user", "setup").unwrap();
        assert_eq!(t.execute(&params("alpha","ambiguous",READ,json!({"section":"Notes"})))["success"],false);
        let invalid = json!({"projectId":"b","baseSeq":2,"reason":"check","edits":[{"oldText":"first","newText":"changed"}]});
        assert_eq!(t.execute(&params("alpha","bad",PATCH,invalid))["success"],false);
        assert_eq!(t.docs.read_doc("a").unwrap().current_seq,2);
    }

    #[test]
    fn patch_rejects_stale_ambiguous_overlapping_or_protected_changes_atomically() {
        let f = fixture();
        let t = &f.tools;
        t.docs.write_document("a",Some(1),"## Status\nlocked\n## Log\nold\n## Notes\nbanana text","user","setup").unwrap();
        t.docs.write_section("a","decisions",None,"managed","alpha","setup").unwrap();
        let before = t.docs.read_doc("a").unwrap();
        for (i,(seq,old,new)) in [
            (2,"banana","fruit"),(3,"ana","x"),(3,"missing","x"),(3,"text","x"),
            (3,"locked","x"),(3,"old","x"),(3,"managed","x"),(3,"## Status","## Renamed"),
            (3,"banana","## Status\nnew"),(3,"banana","## Log\nnew")
        ].iter().enumerate() {
            let args = json!({"baseSeq":seq,"reason":"check","edits":[
                {"oldText":"tex","newText":"draft"},{"oldText":old,"newText":new}]});
            let result = t.execute(&params("alpha",&format!("fail{i}"),PATCH,args));
            assert_eq!(result["success"],false,"{i}: {result}");
        }
        assert_eq!(t.docs.read_doc("a").unwrap().content_hash,before.content_hash);
    }

    #[test]
    fn envelope_selects_document_and_prevents_identity_overrides() {
        let f = fixture();
        let t = &f.tools;
        for thread in ["alpha", "beta"] {
            let result = t.execute(&params(thread, "read", READ, json!({})));
            assert_eq!(result["success"], true);
            let body = content(&result);
            assert!(body["content"]
                .as_str()
                .unwrap()
                .contains(if thread == "alpha" {
                    "Project a"
                } else {
                    "Project b"
                }));
            assert!(body.get("projectId").is_none());
        }
        for args in [json!({"projectId":"b"}), json!({"threadId":"beta"})] {
            assert_eq!(
                t.execute(&params("alpha", "bad", READ, args))["success"],
                false
            );
        }
        t.register("unbound").unwrap();
        assert_eq!(
            content(&t.execute(&params("unbound", "read", READ, json!({}))))["bound"],
            false
        );
        assert_eq!(
            t.execute(&params("unknown", "read", READ, json!({})))["success"],
            false
        );
        assert_eq!(
            t.execute(&params(
                "unbound",
                "write",
                PROPOSE,
                json!({"section":"log","content":"bad"})
            ))["success"],
            false
        );
    }
    #[test]
    fn append_is_isolated_and_replayed_calls_do_not_duplicate_writes() {
        let f = fixture();
        let t = &f.tools;
        let p = params(
            "alpha",
            "write",
            PROPOSE,
            json!({"section":"log","content":"only alpha should see this"}),
        );
        let first = t.execute(&p);
        assert_eq!(first["success"], true);
        assert_eq!(t.execute(&p), first);
        let doc = t.docs.read_doc("a").unwrap();
        assert_eq!(doc.content.matches("only alpha should see this").count(), 1);
        assert!(!t.docs.read_doc("b").unwrap().content.contains("only alpha"));
        let mut changed = p;
        changed["arguments"]["content"] = json!("different");
        assert_eq!(t.execute(&changed)["success"], false);
        let receipt = t
            .state
            .get_app_state("nativeProjectToolWrite:alpha:write")
            .unwrap()
            .unwrap();
        assert!(!receipt.contains("only alpha"));
    }
    #[test]
    fn controlled_status_stays_queued_and_revision_checks_still_apply() {
        let f = fixture();
        let t = &f.tools;
        let before = t.docs.read_doc("a").unwrap().content;
        let queued = t.execute(&params(
            "alpha",
            "status",
            PROPOSE,
            json!({"section":"status","content":"replace status"}),
        ));
        assert_eq!(queued["success"], true);
        assert_eq!(content(&queued)["applied"], false);
        assert_eq!(t.docs.read_doc("a").unwrap().content, before);
        assert_eq!(t.proposals.list_pending("a").unwrap().len(), 1);
        t.execute(&params(
            "alpha",
            "decision",
            PROPOSE,
            json!({"section":"decisions","content":"first decision"}),
        ));
        let entry = t.docs.read_doc("a").unwrap().entries.remove(0);
        let edit = json!({"action":"update","id":entry.meta.id,"revision":entry.meta.revision,"reason":"new evidence","content":"revised decision"});
        assert_eq!(
            t.execute(&params("alpha", "edit", MUTATE, edit.clone()))["success"],
            true
        );
        assert_eq!(
            t.execute(&params("alpha", "stale", MUTATE, edit))["success"],
            false
        );
        assert!(t
            .docs
            .read_doc("a")
            .unwrap()
            .content
            .contains("revised decision"));
    }
    #[test]
    fn claude_uses_the_same_binding_validation_receipts_approvals_and_revisions() {
        let f = fixture();
        let t = &f.tools;
        for (thread, project) in [("claude:alpha", "a"), ("claude:beta", "b")] {
            t.state.change_project_thread_binding(thread, BindingChange::Bind(project)).unwrap();
        }
        let read = t.execute_claude(&params("claude:alpha", "read", READ, json!({})));
        assert!(content(&read)["content"].as_str().unwrap().contains("Project a"));
        assert_eq!(t.execute_claude(&params("alpha", "invalid", READ, json!({})))["success"], false);
        assert_eq!(t.execute_claude(&params("claude:alpha", "override", READ, json!({"threadId":"claude:beta"})))["success"], false);
        assert_eq!(content(&t.execute_claude(&params("claude:unbound", "read", READ, json!({}))))["bound"], false);
        let append = params("claude:alpha", "once", PROPOSE, json!({"section":"decisions","content":"Claude scoped decision"}));
        assert_eq!(t.execute_claude(&append)["success"], true);
        assert_eq!(t.execute_claude(&append)["success"], true);
        assert_eq!(t.docs.read_doc("a").unwrap().content.matches("Claude scoped decision").count(), 1);
        assert!(!t.docs.read_doc("b").unwrap().content.contains("Claude scoped decision"));
        let status = t.execute_claude(&params("claude:alpha", "status", PROPOSE, json!({"section":"status","content":"pending review"})));
        assert_eq!(content(&status)["applied"], false);
        assert_eq!(t.proposals.list_pending("a").unwrap().len(), 1);
        assert!(!t.docs.read_doc("a").unwrap().content.contains("pending review"));
        let entry = t.docs.read_doc("a").unwrap().entries.remove(0);
        let edit = json!({"action":"update","id":entry.meta.id,"revision":entry.meta.revision,"reason":"new evidence","content":"revised"});
        assert_eq!(t.execute_claude(&params("claude:alpha", "edit", MUTATE, edit.clone()))["success"], true);
        assert_eq!(t.execute_claude(&params("claude:alpha", "stale", MUTATE, edit))["success"], false);
    }

    #[test]
    fn a_different_harness_instance_cannot_execute_the_owned_turn() {
        let f = fixture();
        let t = &f.tools;
        let other = TurnOwnership::new(t.state.clone()).unwrap();
        let other_tools = ProjectTools::new(
            t.state.clone(),
            t.docs.clone(),
            t.proposals.clone(),
            Arc::new(other),
        );
        assert_eq!(
            other_tools.execute(&params("alpha", "read", READ, json!({})))["success"],
            false
        );
    }
    #[test]
    fn restart_retains_registration_and_receipts_and_unknown_writes_are_not_replayed() {
        let f = fixture();
        let t = f.tools;
        let p = params(
            "alpha",
            "once",
            PROPOSE,
            json!({"section":"log","content":"durable append"}),
        );
        assert_eq!(t.execute(&p)["success"], true);
        let restarted = ProjectTools::new(
            t.state.clone(),
            t.docs.clone(),
            t.proposals.clone(),
            t.ownership.clone(),
        );
        assert!(restarted.enabled("alpha").unwrap());
        assert_eq!(restarted.execute(&p)["success"], true);
        assert_eq!(
            restarted
                .docs
                .read_doc("a")
                .unwrap()
                .content
                .matches("durable append")
                .count(),
            1
        );
        let reserved = params(
            "alpha",
            "uncertain",
            PROPOSE,
            json!({"section":"log","content":"must not append"}),
        );
        let fingerprint = crate::bundled_skill::version(&[
            ("tool", PROPOSE),
            ("arguments", &reserved["arguments"].to_string()),
        ]);
        t.state
            .set_app_state(
                "nativeProjectToolWrite:alpha:uncertain",
                &json!({"turnId":"turn","tool":PROPOSE,"fingerprint":fingerprint}).to_string(),
            )
            .unwrap();
        assert_eq!(restarted.execute(&reserved)["success"], false);
        assert!(!restarted
            .docs
            .read_doc("a")
            .unwrap()
            .content
            .contains("must not append"));
        let mut response = json!({"thread":{"id":"alpha"}});
        restarted.annotate(&mut response).unwrap();
        assert_eq!(response["thread"]["harnessProjectTools"], true);
        restarted.accepted_turn("alpha").unwrap();
        assert!(restarted
            .state
            .change_project_thread_binding("alpha", BindingChange::Bind("b"))
            .is_err());
    }
}
