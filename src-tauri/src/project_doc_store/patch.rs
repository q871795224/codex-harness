use super::*;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Read {
    project_name: Option<String>,
    section: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Patch {
    base_seq: i64,
    reason: String,
    edits: Vec<Edit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    old_text: String,
    new_text: String,
}

// Keep heading boundaries consistent with find_section, including code fences.
pub(super) fn sections(body: &str) -> Vec<(&str, &str)> {
    let mut result = Vec::new();
    let mut current = None;
    let mut offset = 0;
    let mut fence = None;
    for line in body.split_inclusive('\n') {
        let text = line.trim_end();
        if !entries::toggle_fence(text, &mut fence)
            && fence.is_none()
            && (line.starts_with("## ") || line.starts_with("# "))
        {
            if let Some((name, start)) = current.take() {
                result.push((name, &body[start..offset]));
            }
            current = text.strip_prefix("## ").map(|name| (name, offset));
        }
        offset += line.len();
    }
    if let Some((name, start)) = current {
        result.push((name, &body[start..]));
    }
    result
}

fn protected(body: &str) -> Vec<&str> {
    sections(body)
        .into_iter()
        .filter(|(name, _)| matches!(*name, "Status" | "Log"))
        .map(|(_, text)| text.trim_end())
        .collect()
}

impl ProjectDocStore {
    pub(crate) fn tool_read(&self, bound: Option<&str>, read: Read) -> Result<Value, String> {
        let project = match (bound, read.project_name.as_deref().map(str::trim)) {
            (Some(id), name) => {
                let meta = self.get_project(id)?;
                if name.is_some_and(|n| n != meta.name) {
                    return Err("只能读取已绑定项目".into());
                }
                meta
            }
            (None, Some(name)) if !name.is_empty() => {
                let mut hits = self.list_projects()?.into_iter().filter(|p| p.name == name);
                let hit = hits
                    .next()
                    .ok_or("未找到同名的未归档项目，请核对完整名称")?;
                if hits.next().is_some() {
                    return Err("项目重名，请在输入区选择并加入目标项目".into());
                }
                hit
            }
            _ => {
                return Ok(
                    json!({"bound":false,"readOnly":true,"message":"尚未加入项目。用户已指明项目时，用 projectName 按完整名称只读查阅。写入前请用户在输入区「新建或加入项目」中确认加入。"}),
                )
            }
        };
        let doc = self.read_doc(&project.project_id)?;
        let parts = sections(&doc.content);
        let content = if let Some(name) = read.section {
            let mut hits = parts.iter().filter(|(n, _)| *n == name);
            let (_, text) = hits.next().ok_or("章节不存在，请读取全文核对目录")?;
            if hits.next().is_some() {
                return Err("章节重名，请读取全文".into());
            }
            *text
        } else {
            &doc.content
        };
        Ok(
            json!({"bound":bound.is_some(),"readOnly":bound.is_none(),"projectName":project.name,
            "currentSeq":doc.current_seq,"consistent":doc.consistent,"documentChars":doc.content.chars().count(),
            "returnedChars":content.chars().count(),"truncated":false,
            "sections":parts.iter().map(|(name,_)|name).collect::<Vec<_>>(),
            "content":content,"entries":entries::list(content)?}),
        )
    }

    pub(crate) fn patch(&self, id: &str, patch: Patch, by: &str) -> Result<Value, String> {
        let id = validate_project_id(id)?;
        let guard = self.lock()?;
        let tx = Transaction::new_unchecked(&guard, TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let (seq, file) = compaction::current_checked(self, &tx, id)?;
        if patch.base_seq != seq {
            return Err(format!("文档版本冲突，当前 v{seq}，请重读"));
        }
        if patch.edits.is_empty() || patch.reason.trim().is_empty() {
            return Err("需要修改内容和原因".into());
        }
        let body = strip_front_matter(&file);
        let mut ranges = Vec::new();
        let mut appended = None;
        for edit in &patch.edits {
            let old = edit.old_text.as_str();
            let start = if old.is_empty() {
                let title = edit
                    .new_text
                    .lines()
                    .next()
                    .and_then(|line| line.strip_prefix("## "))
                    .map(str::trim_end)
                    .filter(|title| !title.is_empty())
                    .ok_or("空原文仅用于追加二级章节")?;
                appended = Some(title);
                body.len()
            } else {
                let start = body.find(old).ok_or("找不到原文，请重读")?;
                if body[start + old.chars().next().unwrap().len_utf8()..].contains(old) {
                    return Err("原文重复，请增加上下文".into());
                }
                start
            };
            ranges.push((start, start + old.len(), &edit.new_text));
        }
        ranges.sort_by_key(|r| r.0);
        let mut next = body.to_string();
        let mut limit = None;
        for (start, end, text) in ranges.into_iter().rev() {
            if limit.is_some_and(|at| end > at || start == at) {
                return Err("修改范围重叠".into());
            }
            if start == body.len() && !body.is_empty() {
                next.push_str("\n\n");
                next.push_str(text);
            } else {
                next.replace_range(start..end, text);
            }
            limit = Some(start);
        }
        let next = next.trim_start_matches('\n');
        if next == body || next.trim().is_empty() || strip_front_matter(next) != next {
            return Err("无有效修改、清空文档或包含文件头".into());
        }
        if let Some(name) = appended {
            let occurrences = |text: &str| sections(text).iter().filter(|s| s.0 == name).count();
            if occurrences(body) != 0 || occurrences(next) != 1 {
                return Err("新增章节重名或标题位于未闭合的代码块内".into());
            }
        }
        if protected(body) != protected(next) {
            return Err("Status 需审批，Log 只追加，请用 harness_project_propose".into());
        }
        if entries::managed_text(body)? != entries::managed_text(next)? {
            return Err("受管理条目请用 harness_project_mutate_entry".into());
        }
        let outcome = persist_body(
            tx,
            &self.project_dir(id),
            id,
            seq,
            next,
            by,
            &patch.reason,
            "edit",
        )?;
        drop(guard);
        match outcome {
            WriteOutcome::Conflict { current_seq, .. } => {
                Err(format!("已更新至 v{current_seq}，请重读"))
            }
            WriteOutcome::Applied {
                new_seq,
                content_hash,
            } => {
                let verified = self.read_doc(id).is_ok_and(|saved| {
                    saved.consistent && saved.current_seq == new_seq && saved.content == next
                });
                Ok(
                    json!({"applied":true,"currentSeq":new_seq,"contentHash":content_hash,"verified":verified,"editCount":patch.edits.len()}),
                )
            }
        }
    }
}
