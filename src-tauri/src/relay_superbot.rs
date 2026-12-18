//! Cloud worker receipts and result gate. Persist identifiers/classifications only.
use crate::{
    diagnostics::DiagnosticLog,
    relay_sessions::{parse_turn, DispatchPrompt, TurnReport, SUPERBOT_PREFIX},
    store::HarnessStore,
    superbot::{FollowUpMode, Request, RunConfig, SuperbotClient},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

pub const PREFIX: &str = "superbot:";
#[derive(Clone, Debug, Serialize, Deserialize)]
struct IntroMarker {
    bytes: usize,
    sha256: String,
}

impl IntroMarker {
    fn new(prefix: &str) -> Self {
        Self { bytes: prefix.len(), sha256: format!("{:x}", Sha256::digest(prefix.as_bytes())) }
    }

    fn strip<'a>(&self, message: &'a str) -> &'a str {
        if let Some((prefix, body)) = message.split_at_checked(self.bytes) {
            if self.sha256 == format!("{:x}", Sha256::digest(prefix.as_bytes())) {
                return body;
            }
        }
        message
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Reportable,
    CapabilityBlocked,
    NeedsInput,
    QuotaOrAuth,
    Unknown,
}
impl Outcome {
    pub fn label(self) -> &'static str {
        match self {
            Self::Reportable => "已有可汇报结果",
            Self::CapabilityBlocked => "SuperBot 缺少执行能力，需要处理",
            Self::NeedsInput => "SuperBot 等待你补充信息或批准",
            Self::QuotaOrAuth => "SuperBot 的额度或登录需要处理",
            Self::Unknown => "SuperBot 的执行结果待核对",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub turn_id: String,
    pub active_task_id: String,
    pub outcome: Option<Outcome>,
    pub successor_thread_id: Option<String>,
    pub successor_turn_id: Option<String>,
    // Only new takeovers have an independent callback. Old receipts keep their single wait.
    #[serde(default)]
    pub handoff_revision: Option<u64>,
    #[serde(default)]
    pub repair_turn_id: Option<String>,
    pub action_pending: bool,
    #[serde(default)]
    pub pending_action: Option<String>,
    #[serde(default)]
    intro: Option<IntroMarker>,
}

pub struct CloudRelay {
    pub client: Arc<SuperbotClient>,
    pub credentials: PathBuf,
    store: Arc<HarnessStore>,
    diagnostics: Arc<DiagnosticLog>,
}
fn key(thread: &str) -> String {
    format!("relaySuperbot:{thread}")
}
pub fn remote(thread: &str) -> Result<String, String> {
    thread
        .strip_prefix(PREFIX)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or("不是 SuperBot 子会话".into())
}
impl CloudRelay {
    pub fn new(
        client: Arc<SuperbotClient>,
        credentials: PathBuf,
        store: Arc<HarnessStore>,
        diagnostics: Arc<DiagnosticLog>,
    ) -> Self {
        Self {
            client,
            credentials,
            store,
            diagnostics,
        }
    }
    pub fn receipt(&self, thread: &str) -> Result<Option<Receipt>, String> {
        self.store
            .get_app_state(&key(thread))?
            .map(|s| serde_json::from_str(&s).map_err(|_| "SuperBot 派发状态损坏".into()))
            .transpose()
    }
    pub fn save(&self, thread: &str, receipt: &Receipt) -> Result<(), String> {
        self.store.set_app_state(
            &key(thread),
            &serde_json::to_string(receipt).map_err(|e| e.to_string())?,
        )?;
        self.diagnostics.record("info", "relay-superbot", "receipt.updated", json!({
            "threadId":thread,"taskId":receipt.active_task_id,"outcome":receipt.outcome,
            "actionPending":receipt.action_pending,"pendingAction":receipt.pending_action,
            "successorThreadId":receipt.successor_thread_id,"successorTurnId":receipt.successor_turn_id,
        }));
        Ok(())
    }
    /// Cross-instance CAS before any user-triggered mutation; never replay an uncertain action.
    pub fn claim(
        &self,
        thread: &str,
        expected_task: &str,
        action: &str,
    ) -> Result<Receipt, String> {
        let raw = self
            .store
            .get_app_state(&key(thread))?
            .ok_or("没有 SuperBot 派发记录")?;
        let mut r: Receipt = serde_json::from_str(&raw).map_err(|_| "SuperBot 派发状态损坏")?;
        if r.active_task_id != expected_task
            || (r.action_pending
                && !(action == "recheck" && matches!(r.pending_action.as_deref(), Some("send" | "repair"))))
            || (action == "repair" && (r.repair_turn_id.is_some() || r.outcome != Some(Outcome::CapabilityBlocked)))
            || r.successor_thread_id.is_some()
            || !r.outcome.is_some_and(|o| o != Outcome::Reportable)
        {
            return Err("派发状态已变化，请刷新；结果未知的操作不会自动重发".into());
        }
        r.action_pending = true;
        r.pending_action = Some(action.into());
        if !self
            .store
            .compare_app_state(&key(thread), &raw, &serde_json::to_string(&r).unwrap())?
        {
            return Err("另一个窗口正在处理这项任务，请刷新".into());
        }
        self.diagnostics.record(
            "info",
            "relay-superbot",
            "action.claimed",
            json!({"threadId":thread,"taskId":expected_task,"action":action}),
        );
        Ok(r)
    }
    pub fn metadata(&self, thread: &str) -> Result<Value, String> {
        let Some(r) = self.receipt(thread)? else {
            return Ok(Value::Null);
        };
        Ok(
            json!({"taskId":r.active_task_id,"outcome":r.outcome,"label":r.outcome.map(Outcome::label),
            "repairRequested":r.repair_turn_id.is_some(),"actionPending":r.action_pending,"canRecheck":matches!(r.pending_action.as_deref(), Some("send" | "repair")),"successorThreadId":r.successor_thread_id}),
        )
    }
    pub fn annotate(&self, value: &mut Value) -> Result<(), String> {
        let mark = |s: &mut Value| -> Result<(), String> {
            if let Some(id) = s["id"].as_str() {
                let thread = format!("{PREFIX}{id}");
                let parent = crate::relay_sessions::parent_of(&self.store, &thread)?;
                let meta = self.metadata(&thread)?;
                s["harnessRelayParent"] = json!(parent);
                s["harnessRelayWorker"] = meta;
            }
            Ok(())
        };
        if let Some(rows) = value.as_array_mut() {
            for s in rows {
                mark(s)?;
            }
        } else if let Some(s) = value.get_mut("session") {
            mark(s)?;
        } else if value["id"].is_string() {
            mark(value)?;
        }
        Ok(())
    }
    pub async fn request(&self, request: Request) -> Result<Value, String> {
        self.client.request(&self.credentials, request).await
    }
    pub async fn create(&self) -> Result<String, String> {
        let result = self.request(Request::Create {}).await?;
        Ok(format!(
            "{PREFIX}{}",
            result["id"].as_str().ok_or("SuperBot 未返回会话 ID")?
        ))
    }
    pub async fn snapshot(&self, thread: &str) -> Result<Value, String> {
        self.request(Request::Read {
            id: remote(thread)?,
            before_created_at: None,
            before_id: None,
        })
        .await
    }
    pub fn ensure_idle(snapshot: &Value) -> Result<(), String> {
        if snapshot["session"]["read_only"] != false || snapshot["session"]["status"] == "archived"
        {
            return Err("SuperBot 会话只读或已归档".into());
        }
        if snapshot["pending"]["task_id"].as_str().is_some()
            || snapshot["pending"]["queued_tasks"]
                .as_array()
                .is_some_and(|q| !q.is_empty())
        {
            return Err("SuperBot 还有正在执行或排队的任务，请先核对".into());
        }
        Ok(())
    }
    pub async fn send(&self, thread: &str, message: &str, first: bool) -> Result<String, String> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| "无法创建发送标识")?;
        let intent: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let (content, intro) = if first {
            let prefix = format!("{}\n\n", DispatchPrompt::load(&self.store)?.superbot_intro());
            (format!("{prefix}{message}"), Some(IntroMarker::new(&prefix)))
        } else {
            (message.to_owned(), self.receipt(thread)?.and_then(|r| r.intro))
        };
        let mut receipt = Receipt {
            turn_id: intent.clone(),
            active_task_id: intent,
            outcome: Some(Outcome::Unknown),
            successor_thread_id: None,
            successor_turn_id: None,
            handoff_revision: None,
            repair_turn_id: None,
            action_pending: true,
            pending_action: Some("send".into()),
            intro,
        };
        self.save(thread, &receipt)?;
        let result = self
            .request(Request::Send {
                id: remote(thread)?,
                content,
                run_config: RunConfig {
                    model: Some("claude-opus-5-5".into()),
                    thinking_level: Some("medium".into()),
                    reset: None,
                },
                attachment_paths: vec![],
                mode: FollowUpMode::Queue,
            })
            .await;
        self.diagnostics.record(if result.is_ok() { "info" } else { "warning" }, "relay-superbot", "send.observed",
            json!({"threadId":thread,"taskId":result.as_ref().ok().and_then(|r| r["task_id"].as_str()),"accepted":result.is_ok(),"errorCode":if result.is_err() { "remote_request_failed_or_unknown" } else { "" }}));
        let result = result?;
        let turn = result["task_id"]
            .as_str()
            .ok_or("SuperBot 未返回任务 ID")?
            .to_owned();
        receipt.turn_id = turn.clone();
        receipt.active_task_id = turn.clone();
        receipt.outcome = None;
        receipt.action_pending = false;
        receipt.pending_action = None;
        self.save(thread, &receipt)?;
        Ok(turn)
    }
    /// Read bounded history without persisting it. Missing older tasks fail closed.
    pub async fn turns(&self, thread: &str) -> Result<Vec<Value>, String> {
        let id = remote(thread)?;
        let intro = self.receipt(thread)?.and_then(|r| r.intro);
        let mut before_created_at = None;
        let mut before_id = None;
        let mut messages = Vec::new();
        let mut bytes = 0;
        for _ in 0..20 {
            let snapshot = self
                .request(Request::Read {
                    id: id.clone(),
                    before_created_at,
                    before_id,
                })
                .await?;
            let rows = snapshot["page"]["messages"]
                .as_array()
                .ok_or("无法读取 SuperBot 历史")?;
            bytes += rows.iter().map(|m| m.to_string().len()).sum::<usize>();
            if bytes > 512 * 1024 {
                return Err("SuperBot 历史超过接手读取上限，请人工核对".into());
            }
            messages.extend(rows.iter().cloned());
            if snapshot["page"]["has_more"] != true {
                return Ok(message_turns(
                    &messages,
                    snapshot["pending"]["task_id"].as_str(),
                    intro.as_ref(),
                ));
            }
            before_created_at = snapshot["page"]["next_cursor"]["created_at"]
                .as_str()
                .map(str::to_owned);
            before_id = snapshot["page"]["next_cursor"]["id"]
                .as_str()
                .map(str::to_owned);
            if before_created_at.is_none() || before_id.is_none() {
                return Err("SuperBot 历史分页游标缺失".into());
            }
        }
        Err("SuperBot 历史超过20页，请人工核对".into())
    }
    pub async fn report(
        &self,
        server: &crate::app_server::AppServerManager,
        thread: &str,
        turn: &str,
    ) -> Result<Option<TurnReport>, String> {
        let Some(mut receipt) = self.receipt(thread)? else {
            return Err("SuperBot 派发记录缺失".into());
        };
        if receipt.turn_id != turn {
            return Err("SuperBot 派发轮次不匹配".into());
        }
        if receipt.action_pending {
            return Ok(Some(blocked(thread, turn, Outcome::Unknown)));
        }
        if let (Some(child), Some(child_turn)) =
            (&receipt.successor_thread_id, &receipt.successor_turn_id)
        {
            if receipt.handoff_revision.is_some() {
                return Err("交接结果由同批次的独立回调处理".into());
            }
            return crate::relay_sessions::finished_turn(server, child, child_turn)
                .await
                .map(|r| {
                    r.map(|mut r| {
                        r.thread_id = thread.to_owned();
                        r.turn_id = turn.to_owned();
                        r
                    })
                });
        }
        if let Some(outcome) = receipt.outcome.filter(|o| *o != Outcome::Reportable) {
            return Ok(Some(blocked(thread, turn, outcome)));
        }
        let mut report = match self.turns(thread).await {
            Ok(turns) => match turns.iter().find(|t| t["id"] == receipt.active_task_id) {
                Some(t) if t["status"] == "inProgress" => return Ok(None),
                Some(t) => {
                    let mut report = parse_turn(thread, t);
                    if let Some(original) = turns.first() {
                        let original = parse_turn(thread, original);
                        report.request = format!(
                            "原始任务：{}\n当前请求：{}",
                            original.request, report.request
                        );
                    }
                    report
                }
                None => blocked(thread, turn, Outcome::Unknown),
            },
            Err(_) => blocked(thread, turn, Outcome::Unknown),
        };
        let started = std::time::Instant::now();
        let mut decision_failed = false;
        let outcome = if report.status.starts_with("blocked:") {
            Outcome::Unknown
        } else if let Some(outcome) = receipt.outcome {
            outcome
        } else {
            crate::relay_worker_decision::classify(&report)
                .await
                .unwrap_or_else(|_| {
                    decision_failed = true;
                    Outcome::Unknown
                })
        };
        if receipt.outcome != Some(outcome) {
            receipt.outcome = Some(outcome);
            self.save(thread, &receipt)?;
            self.diagnostics.record(if outcome == Outcome::Reportable { "info" } else { "warning" }, "relay-superbot", "result.classified",
                json!({"threadId":thread,"taskId":receipt.active_task_id,"remoteStatus":report.status,"outcome":outcome,"decisionFailed":decision_failed,"durationMs":started.elapsed().as_millis(),"classifierVersion":2}));
        }
        if outcome != Outcome::Reportable {
            return Ok(Some(blocked(thread, turn, outcome)));
        }
        report.turn_id = turn.to_owned();
        Ok(Some(report))
    }
}
fn blocked(thread: &str, turn: &str, outcome: Outcome) -> TurnReport {
    TurnReport {
        thread_id: thread.into(),
        turn_id: turn.into(),
        status: "blocked:superbot".into(),
        request: String::new(),
        reply: outcome.label().into(),
    }
}

fn message_turns(messages: &[Value], pending: Option<&str>, intro: Option<&IntroMarker>) -> Vec<Value> {
    let mut messages: Vec<&Value> = messages.iter().collect();
    messages.sort_by_key(|m| {
        (
            m["created_at"].as_str().unwrap_or(""),
            m["id"].as_str().unwrap_or(""),
        )
    });
    let mut turns: BTreeMap<String, Value> = BTreeMap::new();
    let mut previous = None;
    let mut first_user = true;
    for m in messages {
        let id = m["task_id"].as_str().or_else(|| {
            if m["role"] == "assistant" {
                previous
            } else {
                None
            }
        });
        let Some(id) = id else { continue };
        previous = Some(id);
        let t = turns.entry(id.into()).or_insert_with(
            || json!({"id":id,"createdAt":m["created_at"],"status":"inProgress","items":[]}),
        );
        let status = match m["task_status"].as_str() {
            Some("completed") => "completed",
            Some("failed" | "timeout" | "expired") => "failed",
            Some("cancelled") => "interrupted",
            _ => "inProgress",
        };
        if pending == Some(id)
            || (m["task_status"].is_string()
                && t["status"] != "failed"
                && t["status"] != "interrupted")
        {
            t["status"] = json!(if pending == Some(id) {
                "inProgress"
            } else {
                status
            });
        }
        let item = if m["role"] == "user" {
            let text = m["content"].as_str().unwrap_or("");
            let text = if std::mem::take(&mut first_user) {
                match intro {
                    Some(marker) => marker.strip(text),
                    None => text.strip_prefix(SUPERBOT_PREFIX)
                        .or_else(|| text.strip_prefix("【Harness 子会话】直接完成下面的任务；需要信息或授权时说明，不扩大授权。"))
                        .and_then(|body| body.strip_prefix("\n\n")).unwrap_or(text),
                }
            } else {
                text
            };
            json!({"type":"userMessage","content":[{"type":"text","text":text}]})
        } else {
            json!({"type":"agentMessage","phase":"final_answer","text":m["content"]})
        };
        t["items"].as_array_mut().unwrap().push(item);
        if let Some(reason) = m["failure_reason"].as_str() {
            t["error"] = json!({"message":reason});
            if pending != Some(id) {
                t["status"] = json!("failed");
            }
        }
    }
    let mut result: Vec<Value> = turns.into_values().collect();
    result.sort_by(|a, b| {
        a["createdAt"]
            .as_str()
            .cmp(&b["createdAt"].as_str())
            .then_with(|| a["id"].as_str().cmp(&b["id"].as_str()))
    });
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "281fd131-9fe9-4a14-bdd7-36ec840e5e15";
    fn setup(client: SuperbotClient) -> (tempfile::TempDir, CloudRelay) {
        let dir = tempfile::tempdir().unwrap();
        let credentials = dir.path().join("config.json");
        std::fs::write(&credentials, r#"{"token":"fixture-key"}"#).unwrap();
        let store = Arc::new(HarnessStore::open_at(dir.path().join("state")).unwrap());
        let log = Arc::new(DiagnosticLog::open_at(dir.path().join("logs")).unwrap());
        let relay = CloudRelay::new(Arc::new(client), credentials, store, log);
        (dir, relay)
    }
    fn receipt() -> Receipt {
        Receipt {
            turn_id: "first".into(),
            active_task_id: "last".into(),
            outcome: Some(Outcome::CapabilityBlocked),
            successor_thread_id: None,
            successor_turn_id: None,
            handoff_revision: None,
            repair_turn_id: None,
            action_pending: false,
            pending_action: None,
            intro: None,
        }
    }
    #[test]
    fn receipt_survives_restart_and_claims_are_exclusive() {
        let (_dir, relay) = setup(SuperbotClient::new().unwrap());
        relay.save("superbot:a", &receipt()).unwrap();
        assert!(relay.claim("superbot:a", "stale", "codex").is_err());
        let claimed = relay.claim("superbot:a", "last", "codex").unwrap();
        assert!(claimed.action_pending);
        assert!(relay.claim("superbot:a", "last", "codex").is_err());
        assert!(relay.claim("superbot:a", "last", "recheck").is_err());
        let restarted = CloudRelay::new(
            relay.client.clone(),
            relay.credentials.clone(),
            relay.store.clone(),
            relay.diagnostics.clone(),
        );
        assert!(
            restarted
                .receipt("superbot:a")
                .unwrap()
                .unwrap()
                .action_pending
        );
    }
    #[test]
    fn repair_is_once_per_blocked_task_and_forward_still_requires_current_identity() {
        let (_dir, relay) = setup(SuperbotClient::new().unwrap());
        let thread = "superbot:a";
        let mut r = receipt();
        relay.save(thread, &r).unwrap();
        relay.claim(thread, "last", "repair").unwrap();
        assert!(relay.claim(thread, "last", "forward").is_err());
        r.repair_turn_id = Some("repair-turn".into());
        relay.save(thread, &r).unwrap();
        assert_eq!(relay.metadata(thread).unwrap()["repairRequested"], true);
        assert!(relay.claim(thread, "last", "repair").is_err());
        assert!(relay.claim(thread, "stale", "forward").is_err());
        assert!(relay.claim(thread, "last", "forward").is_ok());
    }

    #[test]
    fn history_correlates_exact_tasks_preserves_chronology_and_terminal_state() {
        let rows = vec![
            json!({"id":"m3","role":"user","task_id":"a","task_status":"running","content":"later","created_at":"2026-12-02"}),
            json!({"id":"m1","role":"user","task_id":"z","task_status":"completed","content":format!("{SUPERBOT_PREFIX}\n\noriginal"),"created_at":"2026-12-01"}),
            json!({"id":"m2","role":"assistant","task_id":"z","content":"done","created_at":"2026-12-01T00:01"}),
        ];
        let turns = message_turns(&rows, Some("a"), None);
        assert_eq!(turns[0]["id"], "z");
        let report = parse_turn("superbot:a", &turns[0]);
        assert_eq!(report.request, "original");
        assert_eq!(report.reply, "done");
        assert_eq!(report.status, "completed");
        assert_eq!(turns[1]["status"], "inProgress");
        let pending = message_turns(&rows, Some("z"), None);
        assert_eq!(pending[0]["status"], "inProgress");
    }
    #[test]
    fn idle_check_rejects_read_only_archived_and_queued_sessions() {
        let mut snapshot = json!({"session":{"read_only":false,"status":"active"},"pending":{}});
        assert!(CloudRelay::ensure_idle(&snapshot).is_ok());
        snapshot["pending"]["queued_tasks"] = json!([{"task_id":"queued"}]);
        assert!(CloudRelay::ensure_idle(&snapshot).is_err());
        snapshot["pending"] = json!({});
        snapshot["session"]["status"] = json!("archived");
        assert!(CloudRelay::ensure_idle(&snapshot).is_err());
        snapshot["session"]["status"] = json!("active");
        snapshot["session"]["read_only"] = json!(true);
        assert!(CloudRelay::ensure_idle(&snapshot).is_err());
    }
    #[tokio::test]
    async fn sends_intro_once_and_keeps_its_identity_after_follow_up() {
        use crate::superbot::tests::{fixture, runtimes_fixture, session_fixture};
        let prefix = "自定义前缀\n\n派发偏好（当前任务的明确要求与授权优先）：\n优先开 Draft MR\n\n";
        let first_message = format!("{prefix}实现邮件 client");
        let mut requests = Vec::new();
        for (content, task) in [(first_message.as_str(), "first"), ("新增一项测试", "next")] {
            requests.extend([
                ("GET", format!("/api/chat/sessions/{ID}"), None, 200, session_fixture()),
                ("GET", "/api/runtimes".into(), None, 200, runtimes_fixture()),
                ("POST", format!("/api/chat/sessions/{ID}/messages"),
                    Some(json!({"content":content,"run_config":{"model":"claude-opus-5-5","thinking_level":"medium"}})),
                    200, json!({"message_id":task,"task_id":task})),
            ]);
        }
        let (client, server) = fixture(requests);
        let (_dir, relay) = setup(client);
        let thread = format!("superbot:{ID}");
        let config = serde_json::from_value(json!({"superbotPrefix":"自定义前缀","preferences":"优先开 Draft MR"})).unwrap();
        crate::relay_sessions::save_dispatch_prompt(&relay.store, config).unwrap();
        assert_eq!(relay.send(&thread, "实现邮件 client", true).await.unwrap(), "first");
        crate::relay_sessions::save_dispatch_prompt(&relay.store, DispatchPrompt::default()).unwrap();
        assert_eq!(relay.send(&thread, "新增一项测试", false).await.unwrap(), "next");
        server.join().unwrap();

        let receipt = relay.receipt(&thread).unwrap().unwrap();
        let rows = [
            json!({"id":"1","role":"user","task_id":"first","content":first_message,"created_at":"2026-12-01"}),
            json!({"id":"2","role":"user","task_id":"next","content":format!("{prefix}续派中的原文"),"created_at":"2026-12-02"}),
        ];
        let turns = message_turns(&rows, None, receipt.intro.as_ref());
        assert_eq!(parse_turn(&thread, &turns[0]).request, "实现邮件 client");
        assert_eq!(parse_turn(&thread, &turns[1]).request, format!("{prefix}续派中的原文").trim());
        assert!(!serde_json::to_string(&receipt).unwrap().contains("自定义前缀"));
    }

    #[tokio::test]
    async fn uncertain_send_keeps_an_intent_and_never_logs_the_request_or_server_body() {
        use crate::superbot::tests::{fixture, runtimes_fixture, session_fixture};
        let (client, server) = fixture(vec![
            (
                "GET",
                format!("/api/chat/sessions/{ID}"),
                None,
                200,
                session_fixture(),
            ),
            ("GET", "/api/runtimes".into(), None, 200, runtimes_fixture()),
            (
                "POST",
                format!("/api/chat/sessions/{ID}/messages"),
                None,
                200,
                json!({"secret":"upstream-body-marker"}),
            ),
        ]);
        let (dir, relay) = setup(client);
        let thread = format!("superbot:{ID}");
        assert!(relay
            .send(&thread, "private-task-marker", true)
            .await
            .is_err());
        server.join().unwrap();
        let intent = relay.receipt(&thread).unwrap().unwrap();
        assert!(intent.action_pending);
        assert_eq!(intent.outcome, Some(Outcome::Unknown));
        assert!(relay
            .claim(&thread, &intent.active_task_id, "codex")
            .is_err());
        assert!(relay
            .claim(&thread, &intent.active_task_id, "recheck")
            .is_ok());
        for entry in std::fs::read_dir(dir.path().join("logs")).unwrap() {
            let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
            assert!(!text.contains("private-task-marker"));
            assert!(!text.contains("upstream-body-marker"));
            assert!(!text.contains("fixture-key"));
        }
    }
}
