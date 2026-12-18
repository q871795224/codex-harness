//! Verification uses fixed Git operations only. No shell, revisions or flags from callers.
use super::*;
use std::process::Stdio;
use tokio::{
    io::AsyncReadExt,
    process::Command,
    time::{timeout, Duration},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Inspect {
    thread_id: String,
    action: String,
    path: Option<String>,
    query: Option<String>,
    line: Option<usize>,
}

fn relative(file: &str) -> Result<(), String> {
    if file.is_empty()
        || file.contains(['\0', '\n', '\r', ':', '\\'])
        || file.starts_with('-')
        || !Path::new(file)
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return Err("请指定仓库内的相对文件路径".into());
    }
    Ok(())
}

async fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut child = Command::new("git")
        .current_dir(cwd)
        .args([
            "--no-pager",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "color.ui=false",
        ])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .ok_or("没有输出")?
        .take(2_000_001)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| e.to_string())?;
    if bytes.len() > 2_000_000 {
        return Err("结果超过 2 MB，请缩小范围".into());
    }
    let code = child.wait().await.map_err(|e| e.to_string())?.code();
    if code != Some(0) && !(args[0] == "grep" && code == Some(1)) {
        return Err("无法读取，请检查仓库和路径".into());
    }
    if bytes.contains(&0) {
        return Err("不能读取二进制文件".into());
    }
    String::from_utf8(bytes).map_err(|_| "仅支持 UTF-8 文本".into())
}

async fn inspect_repo(cwd: &Path, a: &Inspect) -> Result<Value, String> {
    if !cwd.is_absolute() || !cwd.join(".git").exists() {
        return Err("只支持子会话的 Git 仓库根目录".into());
    }
    if let Some(path) = &a.path {
        relative(path)?;
    }
    let file = a.path.as_deref().unwrap_or("");
    let data = match a.action.as_str() {
        "read" if !file.is_empty() => {
            git(cwd, &["cat-file", "blob", &format!("HEAD:{file}")]).await?
        }
        "search" => {
            let term = a
                .query
                .as_deref()
                .filter(|s| !s.trim().is_empty() && !s.contains('\n'))
                .ok_or("请指定单行搜索文字")?;
            let mut args = vec![
                "grep",
                "--no-textconv",
                "-I",
                "-n",
                "-F",
                "-e",
                term,
                "HEAD",
                "--",
            ];
            if !file.is_empty() {
                args.push(file)
            }
            git(cwd, &args).await?
        }
        "diff" => {
            let mut args = vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--ignore-submodules",
                "HEAD",
                "--",
            ];
            if !file.is_empty() {
                args.push(file)
            }
            git(cwd, &args).await?
        }
        "log" => {
            git(
                cwd,
                &[
                    "log",
                    "-20",
                    "--format=%h %s",
                    "--no-show-signature",
                    "HEAD",
                    "--",
                ],
            )
            .await?
        }
        _ => return Err("未知操作或缺少路径".into()),
    };
    let first = a.line.unwrap_or(1).max(1);
    let mut result = String::new();
    let mut next = None;
    for (index, line) in data.lines().enumerate().skip(first - 1) {
        if line.len() > 32000 && result.is_empty() {
            return Err("单行过长".into());
        }
        if result.len() + line.len() > 32000 || index + 1 - first >= 200 {
            next = Some(index + 1);
            break;
        }
        result.push_str(line);
        result.push('\n');
    }
    Ok(json!({"action":a.action,"line":first,"data":result,"nextLine":next}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Batch {
    thread_ids: Vec<String>,
}

fn ensure_archive(status: &str, waiting: bool) -> Result<(), String> {
    if waiting || !matches!(status, "idle" | "codexTakeover") {
        return Err("子会话未空闲、状态未知或仍有待处理事项".into());
    }
    Ok(())
}

impl RelaySessions {
    pub(super) async fn inspect(&self, parent: &str, args: &Value) -> Result<Value, String> {
        let a: Inspect = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
        let child = self.own_child(parent, &a.thread_id)?;
        if child.thread_id.starts_with(crate::relay_superbot::PREFIX) {
            return Err("云端会话没有本机仓库".into());
        }
        timeout(
            Duration::from_secs(8),
            inspect_repo(Path::new(&child.cwd), &a),
        )
        .await
        .map_err(|_| "读取超时")?
    }

    async fn change_one(&self, parent: &str, id: &str, archive: bool) -> Result<(), String> {
        let _guard = self.dispatch.lock().await;
        self.own_child(parent, id)?;
        let cloud = id.starts_with(crate::relay_superbot::PREFIX);
        let _gate = self.waits.gate.lock().await;
        if archive {
            let waiting = self.waits.list()?.data.iter().any(|w| {
                !matches!(
                    w.status.as_str(),
                    "delivered" | "closed" | "cancelled" | "notified"
                ) && (w.thread_id == id
                    || matches!(&w.target,Target::Session{thread_id,..} if thread_id==id))
            });
            ensure_archive(
                &self.thread_status(id).await,
                waiting || (!cloud && self.server.has_pending_request(id).await?),
            )?;
        }
        if cloud {
            let snapshot = self.cloud.snapshot(id).await?;
            if archive {
                crate::relay_superbot::CloudRelay::ensure_idle(&snapshot)?;
            } else if snapshot["session"]["status"] != "archived" {
                return Err("会话未归档".into());
            }
            self.cloud
                .request(crate::superbot::Request::Archive {
                    id: crate::relay_superbot::remote(id)?,
                    archived: archive,
                })
                .await?;
            self.store.set_app_state(
                &format!("relayArchived:{id}"),
                if archive { "1" } else { "0" },
            )?;
        } else {
            if !archive && self.thread_status(id).await != "archived" {
                return Err("会话未归档或不可读取".into());
            }
            self.server
                .request(
                    if archive {
                        "thread/archive"
                    } else {
                        "thread/unarchive"
                    }
                    .into(),
                    json!({"threadId":id}),
                )
                .await?;
        }
        Ok(())
    }

    pub(super) async fn change_archive(
        &self,
        parent: &str,
        archive: bool,
        args: &Value,
    ) -> Result<Value, String> {
        let batch: Batch = serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
        if !(1..=20).contains(&batch.thread_ids.len()) {
            return Err("一次可处理 1–20 个子会话".into());
        }
        let mut results = vec![];
        let mut seen = HashSet::new();
        for id in &batch.thread_ids {
            if !seen.insert(id) {
                continue;
            }
            let result = self.change_one(parent, id, archive).await;
            results.push(json!({"threadId":id,"ok":result.is_ok(),"error":result.err()}));
        }
        Ok(json!({"results":results}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_fails_closed_for_activity_or_waits() {
        for status in [
            "running",
            "needsAttention",
            "unknown",
            "unavailable",
            "archived",
            "uncertain",
        ] {
            assert!(ensure_archive(status, false).is_err());
        }
        assert!(ensure_archive("idle", true).is_err());
        assert!(ensure_archive("idle", false).is_ok());
    }
    #[tokio::test]
    async fn read_only_git_actions_are_scoped_and_literal() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for bad in [
            "../secret",
            "/etc/passwd",
            "--help",
            ":/foo",
            "dir/../../file",
        ] {
            assert!(relative(bad).is_err());
        }
        let run = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .current_dir(root)
                .args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap()
                .status
                .success())
        };
        run(&["init", "-q"]);
        std::fs::write(root.join("file"), "hello\n--help\n").unwrap();
        run(&["add", "file"]);
        run(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "commit",
            "-qm",
            "first",
        ]);
        std::fs::write(root.join("file"), "changed\n").unwrap();
        for (action, expected) in [
            ("read", "hello"),
            ("search", "file:2:--help"),
            ("diff", "+changed"),
            ("log", "first"),
        ] {
            let a = Inspect {
                thread_id: "c".into(),
                action: action.into(),
                path: Some("file".into()),
                query: Some("--help".into()),
                line: None,
            };
            let v = inspect_repo(root, &a).await.unwrap();
            assert!(v["data"].as_str().unwrap().contains(expected), "{v}");
        }
    }
}
