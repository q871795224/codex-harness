//! Claude Provider client.
//!
//! Harness connects to a local Node.js daemon over a Unix socket. The daemon owns
//! Agent SDK queries and therefore survives Harness window and process exits.

use crate::diagnostics::DiagnosticLog;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    env,
    fs::{self, OpenOptions},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{unix::OwnedWriteHalf, UnixStream},
    sync::{oneshot, Mutex},
    time::{sleep, timeout, Duration},
};

const PROTOCOL_VERSION: u64 = 5;
const CONNECT_ATTEMPTS: usize = 50;
const LAUNCH_AGENT_LABEL: &str = "com.local.codex-harness.claude-provider";

type PendingResponse = oneshot::Sender<Result<Value, String>>;

struct ClaudeConnection {
    writer: Mutex<OwnedWriteHalf>,
    pending: Arc<Mutex<HashMap<u64, PendingResponse>>>,
    alive: Arc<AtomicBool>,
    supports_relay: AtomicBool,
    supports_relay_wait: AtomicBool,
    supports_wait_continuations: AtomicBool,
    supports_composer_skills: AtomicBool,
}

pub struct ClaudeRuntime {
    app_server: Arc<crate::app_server::AppServerManager>,
    state: Arc<crate::store::HarnessStore>,
    app: AppHandle,
    diagnostics: Arc<DiagnosticLog>,
    project_tools: Arc<crate::project_tools::ProjectTools>,
    connection: Mutex<Option<Arc<ClaudeConnection>>>,
    next_id: AtomicU64,
    latest_event_seq: Arc<AtomicU64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeRuntimeStatus {
    pub available: bool,
    pub managed: bool,
    pub running: bool,
    pub node_path: Option<String>,
    pub claude_path: Option<String>,
    pub daemon_path: Option<String>,
    pub socket_path: Option<String>,
    pub error: Option<String>,
}

pub(crate) fn session_settings(store: &crate::store::HarnessStore, thread: &str) -> Result<Value, String> {
    let Some(saved) = store.get_app_state("claude.sessionSettings")? else {
        return Ok(Value::Null);
    };
    let saved: Value = serde_json::from_str(&saved).map_err(|error| error.to_string())?;
    Ok(saved[thread].clone())
}

impl ClaudeRuntime {
    pub fn new(
        app_server: Arc<crate::app_server::AppServerManager>,
        app: AppHandle,
        diagnostics: Arc<DiagnosticLog>,
        project_tools: Arc<crate::project_tools::ProjectTools>,
        state: Arc<crate::store::HarnessStore>,
    ) -> Self {
        let runtime = Self {
            app_server,
            state,
            app,
            diagnostics: diagnostics.clone(),
            project_tools,
            connection: Mutex::new(None),
            next_id: AtomicU64::new(1),
            latest_event_seq: Arc::new(AtomicU64::new(0)),
        };
        match runtime.ensure_launch_agent() {
            Ok(state) => diagnostics.record(
                "info",
                "claude-runtime",
                "launch-agent.ready",
                json!({ "state": state }),
            ),
            Err(error) => diagnostics.record(
                "error",
                "claude-runtime",
                "launch-agent.install-failed",
                json!({ "errorLength": error.len() }),
            ),
        }
        runtime
    }

    pub fn status(&self) -> ClaudeRuntimeStatus {
        let node = find_node_binary();
        let claude = find_claude_binary();
        let daemon = find_daemon(&self.app);
        let error = node
            .as_ref()
            .err()
            .or_else(|| claude.as_ref().err())
            .or_else(|| daemon.as_ref().err())
            .cloned();
        ClaudeRuntimeStatus {
            available: error.is_none(),
            managed: launch_agent_loaded(),
            running: provider_socket_reachable(),
            node_path: node.ok().map(|path| path.display().to_string()),
            claude_path: claude.ok().map(|path| path.display().to_string()),
            daemon_path: daemon.ok().map(|path| path.display().to_string()),
            socket_path: provider_socket_path()
                .ok()
                .map(|path| path.display().to_string()),
            error,
        }
    }

    pub async fn request(&self, method: &str, mut params: Value) -> Result<Value, String> {
        let relay = if method == "turn/start" {
            // Tool definitions and relay identity are always assigned by the host.
            if let Some(params) = params.as_object_mut() {
                params.remove("relayInstructions");
                params.remove("runtimePlugin");
            }
            let session_id = params["sessionId"].as_str().ok_or("Claude turn 缺少 sessionId")?;
            let relay = crate::relay_sessions::is_relay(&self.state, session_id)?;
            if relay {
                let session = self.state.claude_session(session_id)?
                    .filter(|session| !session.archived)
                    .ok_or("Claude 路由会话已归档或不存在")?;
                let hint = crate::relay_sessions::unread_hint(&self.state, session_id).unwrap_or_default();
                params["cwd"] = json!(session.cwd);
                params["providerSessionId"] = json!(session.provider_session_id);
                params["projectTools"] = crate::relay_sessions::parent_tools();
                let skills = self.app_server.relay_skills(&session.cwd).await;
                let base = crate::relay_sessions::parent_instructions(&self.state)?;
                params["relayInstructions"] = json!(skills.instructions(&base));
                crate::relay_sessions::skills::route_selections(&mut params);
                if let Some(input) = params["input"].as_array_mut().filter(|_| !hint.is_empty()) {
                    input.push(json!({"type":"text","text":hint}));
                }
            } else {
                let session = self.state.claude_session(session_id)?
                    .filter(|session| !session.archived)
                    .ok_or("Claude 会话已归档或不存在")?;
                params["cwd"] = json!(session.cwd);
                params["providerSessionId"] = json!(session.provider_session_id);
                params["projectTools"] = crate::project_tools::definitions();
                params["runtimePlugin"] = json!(crate::runtime_skill::claude_plugin_at(
                    &crate::store::harness_data_dir()?.join("claude-skills"))?);
            }
            relay
        } else {
            false
        };
        if method == "provider/skills" {
            params["runtimePlugin"] = json!(crate::runtime_skill::claude_plugin_at(
                &crate::store::harness_data_dir()?.join("claude-skills"))?);
        }
        let connection = self.connection().await?;
        if method == "turn/start" && params["input"].as_array().is_some_and(|input|
            input.iter().any(|item| item["type"] == "claudeSkill"))
            && !connection.supports_composer_skills.load(Ordering::Acquire) {
            return Err("Claude Provider 正在等待空闲升级，请稍后重试 Skill 选择".into());
        }
        if relay && !connection.supports_relay.load(Ordering::Acquire) {
            return Err("Claude Provider 尚不支持路由会话，请等待运行中的会话结束后重试".into());
        }
        if relay && !connection.supports_relay_wait.load(Ordering::Acquire) {
            if let Some(tools) = params["projectTools"].as_array_mut() {
                tools.retain(|tool| tool["name"] != crate::relay_sessions::WAIT);
            }
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let project_thread = (method == "turn/start")
            .then(|| params["sessionId"].as_str().map(str::to_owned))
            .flatten();
        let usage = (method == "turn/start" && params["turnTrigger"] != "async-wait").then(|| {
            Some((params["turnId"].as_str()?.to_owned(), params["cwd"].as_str()?.to_owned()))
        }).flatten();
        if let Some(thread) = project_thread.as_deref().filter(|_| params["providerSessionId"].is_null()) {
            self.state.claim_claude_draft_turn(thread)?;
        }
        let result = send_request(&connection, id, method, params).await;
        if result.as_ref().is_ok_and(|value| value["accepted"] == true) {
            if let Some(thread) = project_thread {
                if self.project_tools.accepted_turn(&thread).is_err() {
                    self.diagnostics.record("error", "project-doc", "binding.lock_failed", json!({}));
                }
            }
            if let Some((turn_id, cwd)) = usage {
                crate::store::record_turn_usage(self.state.clone(), self.diagnostics.clone(), "claude", turn_id, cwd);
            }
        }
        result
    }

    pub async fn list_sessions(&self, archived: bool) -> Result<Vec<crate::store::ClaudeSession>, String> {
        let mut sessions = self.state.list_claude_sessions(archived)?;
        if archived {
            return Ok(sessions);
        }
        // All relay threads share one directory. Use native metadata to recover
        // activity from before turn events were saved or while Harness was closed.
        let Some(relay) = sessions.iter().find(|session| session.harness_relay && session.provider_session_id.is_some()) else {
            return Ok(sessions);
        };
        let registered: HashMap<_, _> = sessions.iter()
            .filter(|session| session.harness_relay && session.cwd == relay.cwd)
            .filter_map(|session| Some((session.provider_session_id.as_deref()?, session.updated_at)))
            .collect();
        if let Ok(activity) = self.request("sessions/activity", json!({
            "cwd": relay.cwd, "registered": registered,
        })).await {
            for session in sessions.iter_mut().filter(|session| session.harness_relay) {
                if let Some(updated_at) = session.provider_session_id.as_deref()
                    .and_then(|id| activity.get(id))
                    .and_then(Value::as_i64)
                {
                    session.updated_at = session.updated_at.max(updated_at);
                }
            }
            sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
        }
        Ok(sessions)
    }

    pub async fn prepare_wait_continuation(&self, thread: &str) -> Result<crate::app_server::WaitThreadState, String> {
        use crate::app_server::WaitThreadState;
        let Some(session) = self.state.claude_session(thread)?
            .filter(|session| !session.archived)
        else {
            return Ok(WaitThreadState::Unavailable);
        };
        let connection = self.connection().await?;
        if !connection.supports_wait_continuations.load(Ordering::Acquire) {
            return Err("Claude Provider 正在等待空闲升级，暂不提交异步续跑".into());
        }
        let status = self.request("session/status", json!({"sessionId":thread,"cwd":session.cwd})).await?;
        if status["active"] == true || status["busy"] == true || status["backgroundTaskCount"].as_u64().unwrap_or(0) > 0 {
            return Ok(WaitThreadState::Busy);
        }
        if session.provider_session_id.is_none() {
            // Recover the provider identity if the session/started event was missed.
            let provider_id = status["providerSessionId"].as_str().ok_or("Claude 会话缺少 Provider 会话 ID")?;
            self.state.save_claude_provider_id(thread, provider_id)?;
        }
        let settings = session_settings(&self.state, thread)?;
        let model = settings["model"].as_str().filter(|model| !model.is_empty() && *model != "default")
            .ok_or("Claude 会话缺少固定模型")?;
        let session = self.state.claude_session(thread)?.ok_or("Claude 会话已不存在")?;
        Ok(WaitThreadState::Ready(json!({
            "providerSessionId":session.provider_session_id, "cwd":session.cwd, "model":model, "effort":settings["effort"],
            "permissionMode":settings["permissionMode"].as_str().unwrap_or("bypassPermissions"),
        })))
    }

    pub async fn start_wait_continuation(
        &self, thread: &str, id: &str, message: &str, mut context: Value,
    ) -> Result<Option<String>, String> {
        let turn_id = format!("claude-turn:{id}");
        context["sessionId"] = json!(thread);
        context["turnId"] = json!(turn_id);
        context["input"] = json!([{"type":"text","text":message}]);
        context["waitContinuation"] = json!(true);
        context["turnTrigger"] = json!("async-wait");
        let result = self.request("turn/start", context).await?;
        if result["accepted"] == true {
            Ok(Some(turn_id))
        } else if result["accepted"] == false && result["reason"] == "busy" {
            Ok(None)
        } else {
            Err("Claude Provider 未接受异步续跑".into())
        }
    }

    async fn connection(&self) -> Result<Arc<ClaudeConnection>, String> {
        let mut guard = self.connection.lock().await;
        if let Some(connection) = guard.as_ref() {
            if connection.alive.load(Ordering::Acquire) {
                return Ok(connection.clone());
            }
            *guard = None;
        }

        let socket_path = provider_socket_path()?;
        let (mut connection, mut result) = self.open_connection(&socket_path).await?;
        let mut upgrade_pending = false;
        if let Some(expected) = installed_runtime_id() {
            if result.get("runtimeId").and_then(Value::as_str) != Some(expected.as_str()) {
                match self.request_restart_when_idle(&connection, &result).await {
                    UpgradeOutcome::Restarting => {
                        // The daemon exits now; launchd relaunches the new code.
                        wait_until_closed(&connection).await;
                        (connection, result) = self.open_connection(&socket_path).await?;
                    }
                    UpgradeOutcome::Deferred => upgrade_pending = true,
                }
            }
        }
        let version = result
            .get("protocolVersion")
            .and_then(Value::as_u64)
            .ok_or_else(|| "Claude Provider initialize 缺少 protocolVersion。".to_string())?;
        if version != PROTOCOL_VERSION {
            connection.alive.store(false, Ordering::Release);
            if upgrade_pending {
                return Err(format!(
                    "Claude Provider 正在等待进行中的会话结束后升级（Harness={PROTOCOL_VERSION}, daemon={version}），请稍后重试。"
                ));
            }
            return Err(format!(
                "Claude Provider 协议版本不兼容：Harness={PROTOCOL_VERSION}, daemon={version}"
            ));
        }
        self.diagnostics.record(
            "info",
            "claude-runtime",
            "daemon.connected",
            json!({
                "protocolVersion": version,
                "daemonPid": result.get("daemonPid"),
            }),
        );
        let _ = self.app.emit(
            "claude:transport",
            json!({
                "kind": "connected",
                "managed": launch_agent_loaded(),
                "daemonPid": result.get("daemonPid"),
            }),
        );
        connection.supports_relay_wait.store(result["relayWait"] == true, Ordering::Release);
        connection.supports_relay.store(result["relaySessions"] == true, Ordering::Release);
        connection.supports_wait_continuations.store(result["waitContinuations"] == true, Ordering::Release);
        connection.supports_composer_skills.store(result["composerSkills"] == true, Ordering::Release);
        *guard = Some(connection.clone());
        Ok(connection)
    }

    async fn open_connection(
        &self,
        socket_path: &Path,
    ) -> Result<(Arc<ClaudeConnection>, Value), String> {
        let stream = match UnixStream::connect(socket_path).await {
            Ok(stream) => stream,
            Err(_) if launch_agent_loaded() => {
                kickstart_launch_agent(false)?;
                connect_with_retry(socket_path).await?
            }
            Err(_) => {
                self.spawn_daemon(socket_path)?;
                connect_with_retry(socket_path).await?
            }
        };
        let connection = self.attach(stream);
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let result = send_request(
            &connection,
            id,
            "initialize",
            json!({ "lastEventSeq": self.latest_event_seq.load(Ordering::Acquire) }),
        )
        .await?;
        Ok((connection, result))
    }

    /// Asks a daemon running outdated code to restart itself once idle, so a
    /// release never interrupts running turns. Daemons predating this request
    /// are only restarted when their initialize snapshot shows nothing running.
    async fn request_restart_when_idle(
        &self,
        connection: &ClaudeConnection,
        snapshot: &Value,
    ) -> UpgradeOutcome {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let outcome = match send_request(connection, id, "daemon/restartWhenIdle", json!({})).await
        {
            Ok(value) if value["restarting"] == true => UpgradeOutcome::Restarting,
            Ok(_) => UpgradeOutcome::Deferred,
            Err(_) if snapshot_is_idle(snapshot) && kickstart_launch_agent(true).is_ok() => {
                UpgradeOutcome::Restarting
            }
            Err(_) => UpgradeOutcome::Deferred,
        };
        self.diagnostics.record(
            "info",
            "claude-runtime",
            "daemon.upgrade",
            json!({
                "outcome": match outcome {
                    UpgradeOutcome::Restarting => "restarting",
                    UpgradeOutcome::Deferred => "deferred-until-idle",
                },
                "daemonPid": snapshot.get("daemonPid"),
            }),
        );
        outcome
    }

    fn attach(&self, stream: UnixStream) -> Arc<ClaudeConnection> {
        let (reader, writer) = stream.into_split();
        let pending = Arc::new(Mutex::new(HashMap::<u64, PendingResponse>::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let connection = Arc::new(ClaudeConnection {
            writer: Mutex::new(writer),
            pending: pending.clone(),
            alive: alive.clone(),
            supports_relay: AtomicBool::new(false),
            supports_relay_wait: AtomicBool::new(false),
            supports_wait_continuations: AtomicBool::new(false),
            supports_composer_skills: AtomicBool::new(false),
        });
        let app = self.app.clone();
        let diagnostics = self.diagnostics.clone();
        let latest_event_seq = self.latest_event_seq.clone();
        let project_tools = self.project_tools.clone();
        let store = self.state.clone();
        let tool_connection = connection.clone();
        tauri::async_runtime::spawn(async move {
            let (wait_lifetime, _) = tokio::sync::watch::channel(());
            let mut lines = BufReader::new(reader).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    diagnostics.record(
                        "error",
                        "claude-runtime",
                        "daemon.invalid-json",
                        json!({ "length": line.len() }),
                    );
                    continue;
                };
                // Existing daemons route every tool on a relay query to relay/toolCall.
                let relay_project = message["method"] == "relay/toolCall"
                    && message["params"]["tool"].as_str().is_some_and(|name| name.starts_with("harness_project_"));
                if message["method"] == "relay/toolCall" && !relay_project {
                    let lifetime = wait_lifetime.subscribe();
                    let relay = app.try_state::<Arc<crate::relay_sessions::RelaySessions>>()
                        .map(|state| state.inner().clone());
                    let connection = tool_connection.clone();
                    tauri::async_runtime::spawn(async move {
                        let result = match relay {
                            Some(relay) if message["params"]["threadId"].as_str().is_some_and(|id| id.starts_with("claude:")) =>
                                relay.execute(message["params"].clone(), lifetime).await,
                            _ => json!({"success":false,"contentItems":[{"type":"inputText","text":"Claude 路由工具不可用"}]}),
                        };
                        let _ = connection.writer.lock().await.write_all(
                            format!("{}\n", json!({"id":message["id"],"result":result})).as_bytes()
                        ).await;
                    });
                    continue;
                }
                if message["method"] == "project/toolCall" || relay_project {
                    let tools = project_tools.clone();
                    let connection = tool_connection.clone();
                    tauri::async_runtime::spawn(async move {
                        let request_id = message["id"].clone();
                        let result = tauri::async_runtime::spawn_blocking(move || tools.execute_claude(&message["params"]))
                            .await.unwrap_or_else(|_| json!({"success":false,"contentItems":[{"type":"inputText","text":"项目工具执行失败，请读取文档核对结果"}]}));
                        let _ = connection.writer.lock().await.write_all(
                            format!("{}\n", json!({"id":request_id,"result":result})).as_bytes()
                        ).await;
                    });
                    continue;
                }
                if let Some(id) = message.get("id").and_then(Value::as_u64) {
                    if let Some(sender) = pending.lock().await.remove(&id) {
                        let response = if let Some(error) = message.get("error") {
                            Err(provider_error(error))
                        } else {
                            message
                                .get("result")
                                .cloned()
                                .ok_or_else(|| "Claude Provider 响应缺少 result。".to_string())
                        };
                        let _ = sender.send(response);
                    }
                } else if message.get("method").and_then(Value::as_str).is_some() {
                    if let Some(sequence) = message.get("seq").and_then(Value::as_u64) {
                        latest_event_seq.fetch_max(sequence, Ordering::AcqRel);
                    }
                    if message["method"] == "session/started" {
                        if let (Some(id), Some(provider_id)) = (
                            message["params"]["sessionId"].as_str(),
                            message["params"]["providerSessionId"].as_str(),
                        ) {
                            if store.save_claude_provider_id(id, provider_id).is_err() {
                                diagnostics.record("error", "claude-runtime", "session-id-save-failed", json!({}));
                            }
                        }
                    }
                    if matches!(message["method"].as_str(), Some("turn/started" | "turn/completed" | "turn/failed" | "turn/interrupted")) {
                        let params = &message["params"];
                        if let (Some(id), Some(updated_at)) = (params["sessionId"].as_str(), params["updatedAt"].as_i64()) {
                            if store.record_claude_activity(id, updated_at).is_err() {
                                diagnostics.record("error", "claude-runtime", "session-activity-save-failed", json!({}));
                            }
                        }
                    }
                    let _ = app.emit("claude:event", &message);
                }
            }
            drop(wait_lifetime);
            alive.store(false, Ordering::Release);
            for (_, sender) in pending.lock().await.drain() {
                let _ = sender.send(Err("Claude Provider 已断开。".to_string()));
            }
            let _ = app.emit("claude:transport", json!({ "kind": "disconnected" }));
        });
        connection
    }

    fn spawn_daemon(&self, socket_path: &Path) -> Result<(), String> {
        let node = find_node_binary()?;
        let claude = find_claude_binary()?;
        let daemon = find_daemon(&self.app)?;
        let state_dir = socket_path
            .parent()
            .ok_or_else(|| "Claude Provider socket 路径无效。".to_string())?;
        fs::create_dir_all(state_dir)
            .map_err(|error| format!("无法创建 Claude Provider 状态目录: {error}"))?;
        set_owner_only_directory(state_dir)?;
        let log_dir = state_dir.join("logs");
        fs::create_dir_all(&log_dir)
            .map_err(|error| format!("无法创建 Claude Provider 日志目录: {error}"))?;
        set_owner_only_directory(&log_dir)?;
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_dir.join("claude-provider.log"))
            .map_err(|error| format!("无法打开 Claude Provider 日志: {error}"))?;
        let root = daemon
            .parent()
            .and_then(Path::parent)
            .and_then(Path::parent)
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")));
        // Disclaimed so macOS does not attribute the long-lived daemon to this
        // Harness bundle, which a later release may rename to a backup.
        let mut command = crate::detached_spawn::DetachedCommand::new(&node);
        command
            .arg(&daemon)
            .current_dir(root)
            .env_clear()
            .env("CODEX_HARNESS_CLAUDE_PATH", &claude)
            .env("CODEX_HARNESS_CLAUDE_SOCKET", socket_path);
        if let Some(home) = real_home() {
            command.env("HOME", home);
        }
        for key in [
            "PATH",
            "TMPDIR",
            "USER",
            "LOGNAME",
            "SHELL",
            "LANG",
            "LC_ALL",
            "CLAUDE_CONFIG_DIR",
            "ANTHROPIC_BASE_URL",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_API_KEY",
        ] {
            if let Some(value) = env::var_os(key) {
                command.env(key, value);
            }
        }
        command
            .spawn_logged(&log)
            .map_err(|error| format!("无法启动 Claude Provider daemon: {error}"))?;
        self.diagnostics.record(
            "info",
            "claude-runtime",
            "daemon.spawned",
            json!({ "socketPath": socket_path }),
        );
        Ok(())
    }

    fn ensure_launch_agent(&self) -> Result<&'static str, String> {
        ensure_launch_agent(&self.app)
    }
}

enum UpgradeOutcome {
    Restarting,
    Deferred,
}

async fn wait_until_closed(connection: &ClaudeConnection) {
    for _ in 0..CONNECT_ATTEMPTS {
        if !connection.alive.load(Ordering::Acquire) {
            return;
        }
        sleep(Duration::from_millis(100)).await;
    }
    connection.alive.store(false, Ordering::Release);
}

/// Mirrors `daemonIsIdle()` in daemon.mjs using the initialize snapshot.
fn snapshot_is_idle(snapshot: &Value) -> bool {
    let empty = |key: &str| snapshot[key].as_array().is_some_and(Vec::is_empty);
    empty("activeTurns")
        && empty("pendingApprovals")
        && snapshot["sessionActivities"]
            .as_array()
            .is_some_and(|activities| {
                activities.iter().all(|activity| {
                    activity["state"] == "idle"
                        && activity["backgroundTaskCount"].as_u64() == Some(0)
                })
            })
}

/// Runtime id of the daemon files installed for the LaunchAgent, in the format
/// daemon.mjs reports: `sha256(daemon.mjs):sha256(sdk.mjs)`.
fn installed_runtime_id() -> Option<String> {
    if !launch_agent_loaded() {
        return None;
    }
    let state_dir = real_home()?.join(".codex-harness/claude-provider");
    Some(runtime_id(
        &state_dir.join("daemon.mjs"),
        &state_dir.join("sdk.mjs"),
    ))
}

fn runtime_id(daemon: &Path, sdk: &Path) -> String {
    use sha2::{Digest, Sha256};
    let digest = |path: &Path| {
        fs::read(path)
            .map(|bytes| {
                Sha256::digest(bytes)
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<String>()
            })
            .unwrap_or_else(|_| "none".to_string())
    };
    format!("{}:{}", digest(daemon), digest(sdk))
}

async fn connect_with_retry(socket_path: &Path) -> Result<UnixStream, String> {
    let mut last_error = None;
    for _ in 0..CONNECT_ATTEMPTS {
        match UnixStream::connect(socket_path).await {
            Ok(stream) => return Ok(stream),
            Err(error) => last_error = Some(error),
        }
        sleep(Duration::from_millis(100)).await;
    }
    Err(format!(
        "无法连接 Claude Provider daemon: {}",
        last_error
            .map(|error| error.to_string())
            .unwrap_or_else(|| "未知错误".to_string())
    ))
}

async fn send_request(
    connection: &ClaudeConnection,
    id: u64,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let (sender, receiver) = oneshot::channel();
    connection.pending.lock().await.insert(id, sender);
    let line = json!({ "id": id, "method": method, "params": params }).to_string();
    let write_result = async {
        let mut writer = connection.writer.lock().await;
        writer
            .write_all(format!("{line}\n").as_bytes())
            .await
            .map_err(|error| format!("无法写入 Claude Provider: {error}"))?;
        writer
            .flush()
            .await
            .map_err(|error| format!("无法刷新 Claude Provider 请求: {error}"))
    }
    .await;
    if let Err(error) = write_result {
        connection.alive.store(false, Ordering::Release);
        connection.pending.lock().await.remove(&id);
        return Err(error);
    }
    match timeout(Duration::from_secs(20), receiver).await {
        Ok(response) => response.map_err(|_| format!("Claude Provider 请求已取消: {method}"))?,
        Err(_) => {
            connection.pending.lock().await.remove(&id);
            Err(format!("Claude Provider 请求超时: {method}"))
        }
    }
}

fn provider_error(error: &Value) -> String {
    error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("Claude Provider 请求失败")
        .chars()
        .take(1200)
        .collect()
}

#[cfg(target_os = "macos")]
fn ensure_launch_agent(app: &AppHandle) -> Result<&'static str, String> {
    let home = real_home()
        .ok_or_else(|| "找不到用户 HOME，无法安装 Claude Provider LaunchAgent。".to_string())?;
    let node = find_node_binary()?;
    let claude = find_claude_binary()?;
    let source_daemon = find_daemon(app)?;
    let source_sdk = find_sdk(app)?;
    let source_zod = find_zod(app)?;
    let state_root = home.join(".codex-harness");
    let state_dir = state_root.join("claude-provider");
    let log_dir = state_root.join("logs");
    fs::create_dir_all(&state_root)
        .map_err(|error| format!("无法创建 Claude Provider 状态目录: {error}"))?;
    fs::create_dir_all(&state_dir)
        .map_err(|error| format!("无法创建 Claude Provider runtime 目录: {error}"))?;
    fs::create_dir_all(&log_dir)
        .map_err(|error| format!("无法创建 Claude Provider 日志目录: {error}"))?;
    set_owner_only_directory(&state_root)?;
    set_owner_only_directory(&state_dir)?;
    set_owner_only_directory(&log_dir)?;
    let installed_daemon = state_dir.join("daemon.mjs");
    // Never kill a running daemon after updating these files: it may own active
    // turns. `connection()` compares runtime ids and asks it to restart when idle.
    install_runtime_files(&source_daemon, &source_sdk, &source_zod, &state_dir)?;

    let launch_agents_dir = home.join("Library/LaunchAgents");
    fs::create_dir_all(&launch_agents_dir)
        .map_err(|error| format!("无法创建 LaunchAgents 目录: {error}"))?;
    let plist_path = launch_agents_dir.join(format!("{LAUNCH_AGENT_LABEL}.plist"));
    let socket_path = provider_socket_path()?;
    let log_path = log_dir.join("claude-provider.log");
    let path = env::var("PATH")
        .unwrap_or_else(|_| "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin".to_string());
    let plist = launch_agent_plist(
        &node,
        &installed_daemon,
        &claude,
        &socket_path,
        &home,
        &state_dir,
        &log_path,
        &path,
    );
    install_bytes(plist.as_bytes(), &plist_path, 0o644)?;

    if launch_agent_loaded() {
        kickstart_launch_agent(false)?;
        return Ok("loaded");
    }
    if std::os::unix::net::UnixStream::connect(&socket_path).is_ok() {
        // An older on-demand daemon may already own active turns. Keep it alive;
        // launchd will take ownership on the next user login.
        return Ok("installed-for-next-login");
    }
    let output = std::process::Command::new("/bin/launchctl")
        .args(["bootstrap", &launch_agent_domain()])
        .arg(&plist_path)
        .output()
        .map_err(|error| format!("无法注册 Claude Provider LaunchAgent: {error}"))?;
    if output.status.success() || launch_agent_loaded() {
        return Ok("bootstrapped");
    }
    Err(format!(
        "无法注册 Claude Provider LaunchAgent: {}",
        String::from_utf8_lossy(&output.stderr)
            .trim()
            .chars()
            .take(1200)
            .collect::<String>()
    ))
}

#[cfg(not(target_os = "macos"))]
fn ensure_launch_agent(_app: &AppHandle) -> Result<&'static str, String> {
    Ok("unsupported-platform")
}

#[cfg(target_os = "macos")]
fn launch_agent_loaded() -> bool {
    std::process::Command::new("/bin/launchctl")
        .args([
            "print",
            &format!("{}/{}", launch_agent_domain(), LAUNCH_AGENT_LABEL),
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(not(target_os = "macos"))]
fn launch_agent_loaded() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn kickstart_launch_agent(restart: bool) -> Result<(), String> {
    let service = format!("{}/{}", launch_agent_domain(), LAUNCH_AGENT_LABEL);
    let mut args = vec!["kickstart"];
    if restart {
        // 仅用于确认空闲的旧版 daemon：杀掉重启以加载新安装的代码。
        args.push("-k");
    }
    args.push(&service);
    let output = std::process::Command::new("/bin/launchctl")
        .args(&args)
        .output()
        .map_err(|error| format!("无法启动 Claude Provider LaunchAgent: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "无法启动 Claude Provider LaunchAgent: {}",
            String::from_utf8_lossy(&output.stderr)
                .trim()
                .chars()
                .take(1200)
                .collect::<String>()
        ))
    }
}

#[cfg(not(target_os = "macos"))]
fn kickstart_launch_agent(_restart: bool) -> Result<(), String> {
    Err("当前平台不支持 Claude Provider LaunchAgent。".to_string())
}

#[cfg(target_os = "macos")]
fn launch_agent_domain() -> String {
    format!("gui/{}", unsafe { libc::getuid() })
}

#[cfg(target_os = "macos")]
fn install_runtime_files(
    daemon: &Path,
    sdk: &Path,
    zod: &Path,
    destination: &Path,
) -> Result<(), String> {
    // launchd runs the copy outside the app bundle, so Node cannot resolve the
    // bundle's node_modules. Install dependencies before publishing the daemon.
    install_runtime_tree(zod, &destination.join("node_modules/zod"))?;
    install_runtime_file(daemon, &destination.join("daemon.mjs"))?;
    install_runtime_file(sdk, &destination.join("sdk.mjs"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn install_runtime_tree(source: &Path, destination: &Path) -> Result<(), String> {
    let entries = fs::read_dir(source).map_err(|error| {
        format!(
            "无法读取 Claude Provider resource {}: {error}",
            source.display()
        )
    })?;
    fs::create_dir_all(destination)
        .map_err(|error| format!("无法创建 Claude Provider runtime 目录: {error}"))?;
    set_owner_only_directory(destination)?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("无法读取 Claude Provider resource: {error}"))?;
        let target = destination.join(entry.file_name());
        if entry.path().is_dir() {
            install_runtime_tree(&entry.path(), &target)?;
        } else {
            install_runtime_file(&entry.path(), &target)?;
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn install_runtime_file(source: &Path, destination: &Path) -> Result<bool, String> {
    let bytes = fs::read(source).map_err(|error| {
        format!(
            "无法读取 Claude Provider resource {}: {error}",
            source.display()
        )
    })?;
    install_bytes(&bytes, destination, 0o600)
}

#[cfg(target_os = "macos")]
fn install_bytes(bytes: &[u8], destination: &Path, mode: u32) -> Result<bool, String> {
    use std::os::unix::fs::PermissionsExt;
    if fs::read(destination).is_ok_and(|current| current == bytes) {
        fs::set_permissions(destination, fs::Permissions::from_mode(mode))
            .map_err(|error| format!("无法设置 {} 的权限: {error}", destination.display()))?;
        return Ok(false);
    }
    let temporary = destination.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&temporary, bytes)
        .map_err(|error| format!("无法写入 {}: {error}", temporary.display()))?;
    fs::set_permissions(&temporary, fs::Permissions::from_mode(mode))
        .map_err(|error| format!("无法设置 {} 的权限: {error}", temporary.display()))?;
    fs::rename(&temporary, destination)
        .map_err(|error| format!("无法安装 {}: {error}", destination.display()))?;
    Ok(true)
}

#[cfg(target_os = "macos")]
#[allow(clippy::too_many_arguments)]
fn launch_agent_plist(
    node: &Path,
    daemon: &Path,
    claude: &Path,
    socket: &Path,
    home: &Path,
    working_directory: &Path,
    log: &Path,
    path: &str,
) -> String {
    let value = |path: &Path| xml_escape(&path.display().to_string());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string>
    <string>-i</string>
    <string>HOME={}</string>
    <string>PATH={}</string>
    <string>CODEX_HARNESS_CLAUDE_PATH={}</string>
    <string>CODEX_HARNESS_CLAUDE_SOCKET={}</string>
    <string>{}</string>
    <string>{}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>{}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>{}</string>
  <key>StandardErrorPath</key>
  <string>{}</string>
</dict>
</plist>
"#,
        value(home),
        xml_escape(path),
        value(claude),
        value(socket),
        value(node),
        value(daemon),
        value(working_directory),
        value(log),
        value(log),
    )
}

#[cfg(target_os = "macos")]
fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn provider_socket_path() -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("CODEX_HARNESS_CLAUDE_SOCKET").map(PathBuf::from) {
        return Ok(path);
    }
    real_home()
        .map(|home| home.join(".codex-harness/claude-provider.sock"))
        .ok_or_else(|| "找不到用户 HOME，无法确定 Claude Provider socket。".to_string())
}

fn provider_socket_reachable() -> bool {
    provider_socket_path().is_ok_and(|path| std::os::unix::net::UnixStream::connect(path).is_ok())
}

fn find_daemon(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("CODEX_HARNESS_CLAUDE_DAEMON_PATH").map(PathBuf::from) {
        if path.is_file() {
            return Ok(path);
        }
    }
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("claude-adapter/daemon.mjs");
    if cfg!(debug_assertions) && development.is_file() {
        return Ok(development.clone());
    }
    if let Ok(resources) = app.path().resource_dir() {
        let bundled = resources.join("claude-adapter/daemon.mjs");
        if bundled.is_file() {
            return Ok(bundled);
        }
    }
    if development.is_file() {
        return Ok(development);
    }
    Err("找不到 Claude Provider daemon。".to_string())
}

fn find_sdk(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("CODEX_HARNESS_CLAUDE_SDK_PATH").map(PathBuf::from) {
        if path.is_file() {
            return Ok(path);
        }
    }
    if cfg!(debug_assertions) {
        let development = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs");
        if development.is_file() {
            return Ok(development);
        }
    }
    if let Ok(resources) = app.path().resource_dir() {
        let bundled = resources.join("claude-adapter/sdk.mjs");
        if bundled.is_file() {
            return Ok(bundled);
        }
    }
    Err("找不到 Claude Agent SDK resource。".to_string())
}

#[cfg(target_os = "macos")]
fn find_zod(app: &AppHandle) -> Result<PathBuf, String> {
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../node_modules/zod");
    if cfg!(debug_assertions) && development.is_dir() {
        return Ok(development);
    }
    if let Ok(resources) = app.path().resource_dir() {
        let bundled = resources.join("claude-adapter/node_modules/zod");
        if bundled.is_dir() {
            return Ok(bundled);
        }
    }
    Err("找不到 Claude Provider zod resource。".to_string())
}

fn find_node_binary() -> Result<PathBuf, String> {
    let path = find_binary(
        "CODEX_HARNESS_NODE_PATH",
        "node",
        &[
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ],
    )
    .map_err(|_| "找不到 Node.js 18+。请设置 CODEX_HARNESS_NODE_PATH。".to_string())?;
    let output = std::process::Command::new(&path)
        .arg("--version")
        .output()
        .map_err(|error| format!("无法检查 Node.js 版本: {error}"))?;
    let major = String::from_utf8_lossy(&output.stdout)
        .trim()
        .trim_start_matches('v')
        .split('.')
        .next()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    if !output.status.success() || major < 18 {
        return Err("Claude Provider 需要 Node.js 18+。".to_string());
    }
    Ok(path)
}

fn find_claude_binary() -> Result<PathBuf, String> {
    let mut candidates = vec![];
    if let Some(home) = real_home() {
        candidates.push(home.join(".local/bin/claude"));
    }
    let fixed = candidates
        .iter()
        .filter_map(|path| path.to_str())
        .collect::<Vec<_>>();
    find_binary("CODEX_HARNESS_CLAUDE_PATH", "claude", &fixed)
        .map_err(|_| "找不到 Claude Code。请设置 CODEX_HARNESS_CLAUDE_PATH。".to_string())
}

fn find_binary(env_key: &str, name: &str, fixed: &[&str]) -> Result<PathBuf, String> {
    if let Some(path) = env::var_os(env_key).map(PathBuf::from) {
        if path.is_file() {
            return Ok(path);
        }
    }
    for candidate in fixed.iter().map(PathBuf::from) {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    let output = std::process::Command::new("which")
        .arg(name)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        let path = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim().to_string());
        if path.is_file() {
            return Ok(path);
        }
    }
    Err(format!("找不到 {name}"))
}

fn real_home() -> Option<PathBuf> {
    env::var_os("HOME").map(PathBuf::from)
}

#[cfg(unix)]
fn set_owner_only_directory(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .map_err(|error| format!("无法设置 {} 的权限: {error}", path.display()))
}

#[cfg(not(unix))]
fn set_owner_only_directory(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn installed_runtime_starts_without_source_dependencies() {
        use std::io::{BufRead, BufReader, Write};
        use std::os::unix::net::UnixStream;
        use std::process::{Child, Command};
        use std::time::{Duration, Instant};

        struct Daemon(Child);
        impl Drop for Daemon {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("bundle");
        let runtime = dir.path().join("runtime");
        fs::create_dir(&bundle).unwrap();
        fs::create_dir(&runtime).unwrap();
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        fs::copy(
            manifest.join("claude-adapter/daemon.mjs"),
            bundle.join("daemon.mjs"),
        )
        .unwrap();
        // No SDK queries or real credentials are needed to initialize the daemon.
        fs::write(bundle.join("sdk.mjs"), "export {};\n").unwrap();
        // Model the app's bundled node_modules, separate from the installed runtime.
        std::os::unix::fs::symlink(
            manifest.join("../node_modules"),
            bundle.join("node_modules"),
        )
        .unwrap();
        install_runtime_files(
            &bundle.join("daemon.mjs"),
            &bundle.join("sdk.mjs"),
            &bundle.join("node_modules/zod"),
            &runtime,
        )
        .unwrap();
        fs::remove_dir_all(&bundle).unwrap();

        let socket = dir.path().join("daemon.sock");
        let mut daemon = Daemon(
            Command::new(find_node_binary().unwrap())
                .arg(runtime.join("daemon.mjs"))
                .current_dir(&runtime)
                .env_clear()
                .env("HOME", dir.path())
                .env("CODEX_HARNESS_CLAUDE_SOCKET", &socket)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut stream = loop {
            if let Ok(stream) = UnixStream::connect(&socket) {
                break stream;
            }
            if daemon.0.try_wait().unwrap().is_some() {
                let error = std::io::read_to_string(daemon.0.stderr.take().unwrap()).unwrap();
                panic!("installed daemon exited before listening: {error}");
            }
            assert!(Instant::now() < deadline, "installed daemon did not start");
            std::thread::sleep(Duration::from_millis(10));
        };
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        writeln!(stream, "{}", json!({"id":1,"method":"initialize"})).unwrap();
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).unwrap();
        let response: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(response["result"]["protocolVersion"], PROTOCOL_VERSION);
        assert!(response["error"].is_null(), "{response}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn runtime_dependencies_are_repaired_and_updated_on_reinstall() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("zod");
        let destination = dir.path().join("runtime/node_modules/zod");
        fs::create_dir_all(source.join("v4/core")).unwrap();
        fs::write(source.join("package.json"), r#"{"type":"module"}"#).unwrap();
        fs::write(source.join("v4/core/index.js"), "export const version = 1").unwrap();
        install_runtime_tree(&source, &destination).unwrap();
        fs::remove_file(destination.join("package.json")).unwrap();
        fs::write(destination.join("v4/core/index.js"), "broken").unwrap();
        fs::write(source.join("v4/core/index.js"), "export const version = 2").unwrap();

        install_runtime_tree(&source, &destination).unwrap();
        install_runtime_tree(&source, &destination).unwrap();
        assert_eq!(
            fs::read(destination.join("package.json")).unwrap(),
            fs::read(source.join("package.json")).unwrap()
        );
        assert_eq!(
            fs::read_to_string(destination.join("v4/core/index.js")).unwrap(),
            "export const version = 2"
        );
        assert_eq!(
            fs::metadata(&destination).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(destination.join("v4/core/index.js"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }

    #[test]
    fn runtime_id_matches_daemon_format_and_tracks_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = dir.path().join("daemon.mjs");
        let sdk = dir.path().join("sdk.mjs");
        fs::write(&daemon, "abc").unwrap();
        assert_eq!(
            runtime_id(&daemon, &sdk),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad:none"
        );
        fs::write(&sdk, "abc").unwrap();
        let before = runtime_id(&daemon, &sdk);
        fs::write(&daemon, "abd").unwrap();
        assert_ne!(runtime_id(&daemon, &sdk), before);
    }

    #[test]
    fn only_an_empty_snapshot_counts_as_idle() {
        let idle = json!({
            "activeTurns": [],
            "pendingApprovals": [],
            "sessionActivities": [{ "sessionId": "s", "state": "idle", "backgroundTaskCount": 0 }],
        });
        assert!(snapshot_is_idle(&idle));
        let mut busy = idle.clone();
        busy["activeTurns"] = json!([{ "sessionId": "s", "turnId": "t" }]);
        assert!(!snapshot_is_idle(&busy));
        let mut background = idle.clone();
        background["sessionActivities"][0]["backgroundTaskCount"] = json!(1);
        assert!(!snapshot_is_idle(&background));
        let mut running = idle.clone();
        running["sessionActivities"][0]["state"] = json!("running");
        assert!(!snapshot_is_idle(&running));
        let mut approval = idle.clone();
        approval["pendingApprovals"] = json!([{ "requestId": "r" }]);
        assert!(!snapshot_is_idle(&approval));
        assert!(!snapshot_is_idle(&json!({})), "missing fields are not proof of idle");
    }

    #[test]
    fn extracts_bounded_provider_error() {
        assert_eq!(
            provider_error(&json!({ "message": "model_not_found" })),
            "model_not_found"
        );
    }

    #[test]
    fn serializes_provider_management_status_for_the_frontend() {
        let status = ClaudeRuntimeStatus {
            available: true,
            managed: true,
            running: true,
            node_path: Some("/node".to_string()),
            claude_path: Some("/claude".to_string()),
            daemon_path: Some("/daemon.mjs".to_string()),
            socket_path: Some("/provider.sock".to_string()),
            error: None,
        };
        let value = serde_json::to_value(status).expect("serializes status");

        assert_eq!(value["managed"], true);
        assert_eq!(value["running"], true);
        assert_eq!(value["daemonPath"], "/daemon.mjs");
        assert!(value.get("adapterPath").is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_agent_runs_at_login_without_persisting_credentials() {
        let plist = launch_agent_plist(
            Path::new("/opt/Node & Tools/node"),
            Path::new("/Users/test/.codex-harness/claude-provider/daemon.mjs"),
            Path::new("/Users/test/.local/bin/claude"),
            Path::new("/Users/test/.codex-harness/claude-provider.sock"),
            Path::new("/Users/test"),
            Path::new("/Users/test/.codex-harness/claude-provider"),
            Path::new("/Users/test/.codex-harness/logs/claude-provider.log"),
            "/usr/local/bin:/usr/bin:/bin",
        );

        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(plist.contains("<key>KeepAlive</key>\n  <true/>"));
        assert!(plist.contains("<string>/usr/bin/env</string>\n    <string>-i</string>"));
        assert!(plist.contains("/opt/Node &amp; Tools/node"));
        assert!(!plist.contains("ANTHROPIC_AUTH_TOKEN"));
        assert!(!plist.contains("ANTHROPIC_API_KEY"));
    }
}
