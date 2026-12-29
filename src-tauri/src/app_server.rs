#[path = "app_server_archive.rs"]
mod archive_metadata;
#[path = "app_server_model_settings.rs"]
mod model_settings;

use crate::{
    codex_analytics::CodexAnalytics,
    diagnostics::{error_code, DiagnosticLog},
    turn_ownership::TurnOwnership,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    env,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    sync::{mpsc, oneshot, Mutex},
    time::timeout,
};
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{
        error::CapacityError, protocol::WebSocketConfig, Error as WebSocketError, Message,
    },
};

pub fn history_response_limit(raw: Option<&str>) -> usize {
    let mib = raw
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .filter(|value| {
            matches!(
                value.get("loading").and_then(Value::as_str),
                Some("on-demand" | "eager")
            )
        })
        .and_then(|value| value.get("maxResponseMiB").and_then(Value::as_u64))
        .filter(|value| (16..=1024).contains(value))
        .unwrap_or(256);
    mib as usize * 1024 * 1024
}

fn websocket_config(max_response_bytes: usize) -> WebSocketConfig {
    // Bound both a single image/item frame and the assembled message. History
    // must still be paginated; increasing this is not a substitute for paging.
    WebSocketConfig::default()
        .max_frame_size(Some(max_response_bytes))
        .max_message_size(Some(max_response_bytes))
}

fn transport_error(error: &WebSocketError) -> (String, bool) {
    if let WebSocketError::Capacity(CapacityError::MessageTooLong { size, max_size }) = error {
        (
            format!("Codex App Server 响应过大（{size} > {max_size} 字节），已停止自动恢复。"),
            false,
        )
    } else {
        (format!("Codex App Server 连接已断开: {error}"), true)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonInfo {
    status: String,
    socket_path: Option<String>,
    #[serde(default)]
    app_server_version: Option<String>,
    #[serde(default)]
    managed_codex_version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeVersions {
    pub harness: String,
    pub app_server: Option<String>,
    pub codex_cli: Option<String>,
}

#[derive(Debug)]
pub(crate) struct CodexCommandSummary {
    pub exit_code: Option<i32>,
    pub stdout_bytes: usize,
    pub stderr_bytes: usize,
}

#[derive(Clone)]
struct Connection {
    outgoing: mpsc::Sender<String>,
    pending: Arc<Mutex<HashMap<u64, PendingRequest>>>,
    alive: Arc<AtomicBool>,
    intentional_disconnect: Arc<AtomicBool>,
    server_requests: Arc<Mutex<HashMap<String, Value>>>,
}

struct PendingRequest {
    sender: oneshot::Sender<Result<Value, String>>,
    method: String,
    context: Option<Value>,
}

pub struct AppServerManager {
    app: AppHandle,
    pub(crate) diagnostics: Arc<DiagnosticLog>,
    analytics: CodexAnalytics,
    ownership: Arc<TurnOwnership>,
    runtime_skill: crate::runtime_skill::RuntimeSkill,
    project_tools: Arc<crate::project_tools::ProjectTools>,
    state: Arc<crate::store::HarnessStore>,
    connection: Mutex<Option<Connection>>,
    next_request_id: AtomicU64,
    max_response_bytes: usize,
    analytics_requests: tokio::sync::Semaphore,
    model_settings: model_settings::ModelSettings,
}

pub(crate) enum WaitThreadState {
    Busy,
    Unavailable,
    Ready(Value),
}
pub(crate) fn wait_thread_unavailable(value: &Value) -> bool {
    value.pointer("/thread/ephemeral") == Some(&Value::Bool(true))
        || value
            .pointer("/thread/path")
            .and_then(Value::as_str)
            .is_some_and(|p| {
                std::path::Path::new(p)
                    .components()
                    .any(|c| c.as_os_str() == "archived_sessions")
            })
}
fn is_assistant_cwd(value: &Value, workspace: Option<&std::path::Path>) -> bool {
    workspace.is_some() && value["cwd"].as_str().map(std::path::Path::new) == workspace
}

fn annotate_assistant_threads(response: &mut Value, workspace: Option<&std::path::Path>) {
    let mark = |thread: &mut Value| {
        if is_assistant_cwd(thread, workspace) {
            thread["harnessAssistant"] = Value::Bool(true);
        }
    };
    if let Some(thread) = response.get_mut("thread") {
        mark(thread);
    }
    if let Some(threads) = response.get_mut("data").and_then(Value::as_array_mut) {
        threads.iter_mut().for_each(mark);
    }
}

/// Turn settings from a `thread/start` or `thread/resume` response.
pub(crate) fn thread_context(response: &Value) -> Value {
    let mut context = json!({});
    for (source, target) in [
        ("cwd", "cwd"),
        ("model", "model"),
        ("reasoningEffort", "effort"),
        ("approvalPolicy", "approvalPolicy"),
        ("approvalsReviewer", "approvalsReviewer"),
        ("sandbox", "sandboxPolicy"),
        ("runtimeWorkspaceRoots", "runtimeWorkspaceRoots"),
    ] {
        if let Some(value) = response.get(source) {
            context[target] = value.clone();
        }
    }
    context
}

fn wait_thread_idle(value: &Value) -> bool {
    matches!(
        value.pointer("/thread/status/type").and_then(Value::as_str),
        Some("idle" | "notLoaded")
    )
}

impl AppServerManager {
    pub async fn ensure_project_join_idle(&self, thread: &str) -> Result<(), String> {
        let result = self.request("thread/read".into(), json!({"threadId":thread,"includeTurns":false})).await?;
        if wait_thread_unavailable(&result) { return Err("来源会话已归档或不可继续".into()); }
        if !wait_thread_idle(&result) { return Err("来源会话正在执行，请等待轮次结束".into()); }
        Ok(())
    }
    pub fn new(
        app: AppHandle,
        diagnostics: Arc<DiagnosticLog>,
        analytics: CodexAnalytics,
        ownership: Arc<TurnOwnership>,
        runtime_skill: crate::runtime_skill::RuntimeSkill,
        project_tools: Arc<crate::project_tools::ProjectTools>,
        state: Arc<crate::store::HarnessStore>,
        max_response_bytes: usize,
    ) -> Self {
        Self {
            app,
            diagnostics,
            analytics,
            ownership,
            runtime_skill,
            project_tools,
            state,
            connection: Mutex::new(None),
            next_request_id: AtomicU64::new(1),
            max_response_bytes,
            analytics_requests: tokio::sync::Semaphore::new(4),
            model_settings: Default::default(),
        }
    }

    async fn analytics_request(&self, method: &str, params: Value) -> Result<Value, String> {
        let _permit = self
            .analytics_requests
            .acquire()
            .await
            .map_err(|_| "分析查询已关闭")?;
        // Analytics never starts a daemon or a model turn. Use the core's existing connection.
        let connection = self
            .connection
            .lock()
            .await
            .as_ref()
            .filter(|c| c.alive.load(Ordering::Relaxed))
            .cloned()
            .ok_or("Codex 尚未连接")?;
        self.send_request_with_timeout(&connection, method.into(), params, Duration::from_secs(6))
            .await
    }
    pub async fn analytics_thread_info(
        &self,
        id: &str,
    ) -> Result<crate::codex_analytics::ThreadInfo, String> {
        let response = self
            .analytics_request("thread/read", json!({"threadId":id,"includeTurns":false}))
            .await?;
        let thread = response.get("thread").ok_or("会话信息缺失")?;
        let title = thread
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                thread
                    .get("preview")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
            })
            .map(|s| s.chars().take(160).collect());
        Ok(crate::codex_analytics::ThreadInfo {
            id: id.into(),
            title,
            cwd: thread
                .get("cwd")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
            created_at: thread
                .get("createdAt")
                .and_then(Value::as_i64)
                .unwrap_or_default()
                * 1000,
        })
    }
    pub async fn analytics_thread_usage(
        &self,
        id: &str,
    ) -> Result<Option<crate::codex_analytics::ThreadUsage>, String> {
        let response = self
            .analytics_request("account/usage/read", json!({"threadId":id}))
            .await?;
        response
            .get("threadUsage")
            .filter(|v| !v.is_null())
            .map(|v| {
                serde_json::from_value(v.clone()).map_err(|_| "官方估算额度格式不可用".to_string())
            })
            .transpose()
    }

    pub async fn wait_thread_cwd(&self, thread: &str) -> Result<String, String> {
        if thread.is_empty() || thread.starts_with("claude:") {
            return Err("异步等待目前支持 Codex 会话".into());
        }
        let result = self
            .request(
                "thread/read".into(),
                json!({"threadId":thread,"includeTurns":false}),
            )
            .await?;
        if wait_thread_unavailable(&result) {
            return Err("来源会话已归档或不可继续".into());
        }
        result
            .pointer("/thread/cwd")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or("来源会话缺少工作目录".into())
    }

    pub async fn prepare_wait_continuation(
        &self,
        thread: &str,
        preferences: Option<&str>,
    ) -> Result<WaitThreadState, String> {
        let result = match self
            .request(
                "thread/read".into(),
                json!({"threadId":thread,"includeTurns":false}),
            )
            .await
        {
            Ok(result) => result,
            Err(error) if error.to_lowercase().contains("no rollout found") => {
                return Ok(WaitThreadState::Unavailable)
            }
            Err(error) => return Err(error),
        };
        if wait_thread_unavailable(&result) {
            return Ok(WaitThreadState::Unavailable);
        }
        if !wait_thread_idle(&result) {
            return Ok(WaitThreadState::Busy);
        }
        let mut params = json!({"threadId":thread,"excludeTurns":true});
        if let Some(saved) = preferences.and_then(|s| serde_json::from_str::<Value>(s).ok()) {
            for key in ["approvalPolicy", "approvalsReviewer", "sandbox"] {
                if let Some(value) = saved.get(key) {
                    params[key] = value.clone();
                }
            }
        }
        let resumed = self.request("thread/resume".into(), params).await?;
        if !wait_thread_idle(&resumed) {
            return Ok(WaitThreadState::Busy);
        }
        Ok(WaitThreadState::Ready(thread_context(&resumed)))
    }

    pub async fn start_wait_continuation(
        &self,
        thread: &str,
        client_id: &str,
        message: &str,
        context: Value,
    ) -> Result<String, String> {
        self.start_continuation(thread, client_id, message, context, "async-wait").await
    }

    /// Start a native-originated turn. The frontend adopts it through `async-waits:started`.
    pub async fn start_continuation(
        &self,
        thread: &str,
        client_id: &str,
        message: &str,
        mut context: Value,
        trigger: &str,
    ) -> Result<String, String> {
        context["threadId"] = json!(thread);
        context["clientUserMessageId"] = json!(client_id);
        context["input"] = json!([{"type":"text","text":message,"text_elements":[]}]);
        context["turnTrigger"] = json!(trigger);
        let response = self.request("turn/start".into(), context).await?;
        let turn = response
            .pointer("/turn/id")
            .and_then(Value::as_str)
            .ok_or("续跑未返回轮次 ID")?
            .to_owned();
        // This start originated in the native worker, rather than the Composer.
        // Reuse the ownership-aware resume path in the frontend; never infer ownership there.
        let _ = self.app.emit(
            "async-waits:started",
            json!({"threadId":thread,"turnId":turn}),
        );
        Ok(turn)
    }

    pub(crate) async fn relay_skills(&self, cwd: &str) -> crate::relay_sessions::skills::RelaySkills {
        let listing = async {
            let connection = self.connection().await?;
            self.send_request_with_timeout(&connection, "skills/list".into(),
                json!({"cwds":[cwd]}), Duration::from_secs(3)).await
        }.await;
        match listing {
            Ok(value) => crate::relay_sessions::skills::RelaySkills::from_listing(&value),
            Err(_) => {
                self.diagnostics.record("warn", "relay", "skills.unavailable", json!({}));
                Default::default()
            }
        }
    }

    async fn configure_relay(&self, params: &mut Value, cwd: &Path, base: &str) -> Result<(), String> {
        let skills = self.relay_skills(&cwd.to_string_lossy()).await;
        skills.configure_codex(params, base)
    }

    async fn restore_relay_instructions(&self, params: &mut Value) -> Result<(), String> {
        let Some(thread) = params["threadId"].as_str() else { return Ok(()) };
        if let Some(base) = crate::relay_sessions::resume_instructions(&self.state, thread)? {
            if crate::relay_sessions::is_relay(&self.state, thread)? {
                let cwd = crate::relay_sessions::workspace_path(&crate::store::harness_data_dir()?);
                self.configure_relay(params, &cwd, &base).await?;
            } else {
                params["developerInstructions"] = json!(base);
            }
        }
        Ok(())
    }

    pub async fn request(&self, method: String, mut params: Value) -> Result<Value, String> {
        let managed = model_settings::manages(&method);
        let thread = params["threadId"].as_str().map(str::to_owned);
        let _model_guard = match thread.as_deref().filter(|_| managed) {
            Some(id) => Some(self.model_settings.lock(id).await),
            None => None,
        };
        let model_request = managed.then(|| model_settings::ModelRequest::prepare(&self.state, &method, &mut params)).transpose()?;
        let result = self.request_inner(method.clone(), params).await?;
        if let Some(request) = model_request {
            request.accepted(&self.state, &method, thread.as_deref(), &result)?;
        }
        Ok(result)
    }

    async fn request_inner(&self, method: String, mut params: Value) -> Result<Value, String> {
        let archived_listing = method == "thread/list" && params["archived"] == true;
        let thread_response = matches!(
            method.as_str(), "thread/start" | "thread/resume" | "thread/fork" |
            "thread/read" | "thread/list" | "thread/unarchive"
        );
        let assistant_workspace = if thread_response {
            crate::store::harness_data_dir().ok()
                .map(|data_dir| crate::assistant_workspace_path(&data_dir))
                .and_then(|path| path.canonicalize().ok())
        } else {
            None
        };
        let relay_workspace = if method == "thread/start" {
            crate::store::harness_data_dir().ok()
                .map(|data_dir| crate::relay_sessions::workspace_path(&data_dir))
                .and_then(|path| path.canonicalize().ok())
        } else {
            None
        };
        // Relay roots get the session tools and fixed instructions instead of project tools.
        let relay_start = method == "thread/start" && params["ephemeral"] != true
            && is_assistant_cwd(&params, relay_workspace.as_deref());
        if relay_start {
            let cwd = relay_workspace.as_deref().ok_or("缺少路由目录")?;
            let base = crate::relay_sessions::parent_instructions(&self.state)?;
            self.configure_relay(&mut params, cwd, &base).await?;
            let object = params.as_object_mut().ok_or("thread/start 参数无效")?;
            let tools = object.entry("dynamicTools").or_insert_with(|| json!([]));
            let tools = tools.as_array_mut().ok_or("dynamicTools 必须是数组")?;
            for tool in crate::relay_sessions::definitions().as_array().unwrap() {
                if tools.iter().any(|existing| existing["name"] == tool["name"]) {
                    return Err("Harness 会话工具名称冲突".into());
                }
                tools.push(tool.clone());
            }
        }
        // developerInstructions only lives for one load; restore it whenever a relay root or child resumes.
        if method == "thread/resume" {
            self.restore_relay_instructions(&mut params).await?;
        }
        let register_tools = method == "thread/start" && params["ephemeral"] != true
            && !is_assistant_cwd(&params, assistant_workspace.as_deref());
        if register_tools {
            let tools = params.as_object_mut().ok_or("thread/start 参数无效")?
                .entry("dynamicTools").or_insert_with(|| json!([]));
            let tools = tools.as_array_mut().ok_or("dynamicTools 必须是数组")?;
            for tool in crate::project_tools::definitions().as_array().unwrap() {
                if tools.iter().any(|existing| existing["name"] == tool["name"]) {
                    return Err("Harness 项目工具名称冲突".into());
                }
                tools.push(tool.clone());
            }
        }
        let native_project = match params["threadId"].as_str() {
            Some(thread) => self.project_tools.enabled(thread)?,
            None => false,
        };
        let native_fork = method == "thread/fork" && native_project;
        if matches!(
            method.as_str(),
            "thread/queue/add"
                | "thread/queue/update"
                | "thread/queue/delete"
                | "thread/queue/start"
        ) {
            if let Some(thread) = params["threadId"].as_str() {
                self.ownership.check_thread(thread)?;
            }
        }
        if matches!(method.as_str(), "turn/steer" | "turn/interrupt") {
            if let (Some(thread), Some(turn)) = (
                params["threadId"].as_str(),
                params
                    .get("expectedTurnId")
                    .or_else(|| params.get("turnId"))
                    .and_then(Value::as_str),
            ) {
                self.ownership.check(thread, turn)?;
            }
        }
        let relay_input = matches!(method.as_str(), "turn/start" | "turn/steer" | "thread/queue/add" | "thread/queue/update")
            && params["threadId"].as_str().map(|id| crate::relay_sessions::is_relay(&self.state, id))
                .transpose()?.unwrap_or(false);
        if relay_input {
            crate::relay_sessions::skills::route_selections(&mut params);
            if method == "turn/start" {
                let parent = params["threadId"].as_str().unwrap_or_default().to_owned();
                crate::relay_sessions::append_turn_hints(&self.state, &parent, &mut params);
            }
        }
        let direct = if !relay_input && (matches!(method.as_str(), "turn/steer" | "thread/queue/start") ||
            (method == "turn/start" && matches!(params["turnTrigger"].as_str(), None | Some("seatalk")))) {
            params["threadId"].as_str().map(|id| (id.to_owned(), params["expectedTurnId"].as_str().map(str::to_owned)))
        } else { None };
        let runtime_load = if !relay_input && crate::runtime_skill::should_load(&method, params["turnTrigger"].as_str()) {
            let thread = params["threadId"].as_str().ok_or("turn/start 缺少 threadId")?;
            let load = self.runtime_skill.prepare(&resolved_codex_home()?, thread)?;
            if let Some(load) = &load {
                let connection = self.connection().await?;
                let cwd = if let Some(cwd) = params["cwd"].as_str() { cwd.to_owned() } else {
                    let response = self.send_request(&connection, "thread/read".into(), json!({"threadId":thread,"includeTurns":false})).await?;
                    response["thread"]["cwd"].as_str().ok_or("来源会话缺少 cwd")?.to_owned()
                };
                let listing = self.send_request(&connection, "skills/list".into(), json!({"cwds":[cwd],"forceReload":true})).await?;
                crate::runtime_skill::add_input(&mut params, &listing, &load.path)?;
            }
            load
        } else { None };
        let started = Instant::now();
        let usage_cwd = (method == "turn/start" && crate::store::counts_turn_source(params["turnTrigger"].as_str()))
            .then(|| params["cwd"].as_str().filter(|cwd| !cwd.is_empty()).map(str::to_owned)).flatten();
        let request_context = request_context(&params);
        let pending_turn = match method.as_str() {
            "turn/start" => self.analytics.prepare_turn(&params),
            "turn/steer" => self.analytics.prepare_steer(&params),
            _ => None,
        };
        let analytics_settings = json!({"model": params.get("model"), "cwd": params.get("cwd"), "reasoningEffort": params.get("reasoningEffort")});
        self.diagnostics.record(
            "info",
            "app-server",
            "request.started",
            json!({ "method": &method, "requestMeta": request_context.clone() }),
        );
        let mut result = match self.connection().await {
            Ok(connection) => self.send_request(&connection, method.clone(), params).await,
            Err(error) => Err(error),
        };
        if result.is_ok() {
            if let Some(load) = &runtime_load {
                if self.runtime_skill.accepted(load).is_err() {
                    self.diagnostics.record("error", "harness-runtime", "skill.marker_failed", json!({}));
                }
            }
        }
        if let Ok(response) = &mut result {
            if let Some((thread, expected)) = direct {
                if let Some(turn) = response.pointer("/turn/id").and_then(Value::as_str).or(expected.as_deref()) {
                    if crate::relay_sessions::direct_input(&self.state, &thread, turn).is_err() {
                        self.diagnostics.record("warning","relay","direct_input.unavailable",json!({"threadId":thread,"turnId":turn}));
                    }
                }
            }
            if archived_listing {
                if self.annotate_archive_times(response).await.is_err() {
                    // Keep history accessible if a future Codex schema changes;
                    // unknown dates are shown explicitly, never as activity dates.
                    self.diagnostics.record("warning", "app-server", "archive_metadata.unavailable", json!({}));
                }
            }
            if method == "turn/start" && native_project {
                if let Some(thread) = request_context.as_ref().and_then(|c| c["threadId"].as_str()) {
                    if self.project_tools.accepted_turn(thread).is_err() {
                        self.diagnostics.record("error", "project-doc", "binding.lock_failed", json!({}));
                    }
                }
            }
            if register_tools || native_fork {
                if let Some(thread) = response.pointer("/thread/id").and_then(Value::as_str) {
                    self.project_tools.register(thread)?;
                }
            }
            if relay_start {
                if let Some(thread) = response.pointer("/thread/id").and_then(Value::as_str) {
                    crate::relay_sessions::mark_relay(&self.state, thread)?;
                }
            }
            if thread_response {
                self.project_tools.annotate(response)?;
                crate::relay_sessions::annotate(&self.state, response)?;
                annotate_assistant_threads(response, assistant_workspace.as_deref());
            }
        }
        if method == "thread/resume" {
            if let Ok(response) = &mut result {
                self.ownership.annotate_resume(response, None)?;
            }
        }
        let duration_ms = started.elapsed().as_millis() as u64;
        if let Some(pending_turn) = pending_turn {
            match &result {
                Ok(response) => self.analytics.record_turn_start(pending_turn, response),
                Err(_) => self.analytics.cancel_turn_start(pending_turn),
            }
        }
        if let Ok(response) = &result {
            if let (Some(cwd), Some(turn_id)) = (usage_cwd, response.pointer("/turn/id").and_then(Value::as_str)) {
                crate::store::record_turn_usage(self.state.clone(), self.diagnostics.clone(), "codex", turn_id.to_owned(), cwd);
            }
            self.analytics
                .record_response(&method, &analytics_settings, response);
        }
        match &result {
            Ok(response) => self.diagnostics.record(
                "info",
                "app-server",
                "request.completed",
                json!({
                    "method": method,
                    "durationMs": duration_ms,
                    "requestMeta": request_context,
                    // Keep the safe, low-cardinality result metadata under a
                    // non-sensitive key so the sanitizer does not redact it
                    // wholesale along with arbitrary response bodies.
                    "resultMeta": result_context(response),
                }),
            ),
            Err(error) => self.diagnostics.record(
                "error",
                "app-server",
                "request.failed",
                json!({
                    "method": method,
                    "durationMs": duration_ms,
                    "requestMeta": request_context,
                    "errorCode": error_code(error),
                }),
            ),
        }
        result
    }

    async fn annotate_archive_times(&self, response: &mut Value) -> Result<(), String> {
        let ids: Vec<String> = response["data"].as_array().into_iter().flatten()
            .filter_map(|thread| thread["id"].as_str().map(str::to_owned)).collect();
        if ids.is_empty() { return Ok(()); }
        let connection = self.connection().await?;
        let config = self.send_request_with_timeout(&connection, "config/read".into(), json!({"includeLayers":false}), Duration::from_secs(6)).await?;
        let path = archive_metadata::database_path(&config, &resolved_codex_home()?, env::var("CODEX_SQLITE_HOME").ok().as_deref())?;
        let times = tokio::task::spawn_blocking(move || archive_metadata::read_archive_times(&path, &ids))
            .await.map_err(|error| error.to_string())??;
        archive_metadata::annotate(response, &times);
        Ok(())
    }

    pub(crate) async fn has_pending_request(&self, thread: &str) -> Result<bool, String> {
        let connection = self.connection().await?;
        let requests = connection.server_requests.lock().await;
        Ok(requests.values().any(|request| request["params"]["threadId"] == thread))
    }

    pub async fn pending_user_input(&self, thread: &str, turn: &str, request_id: &str) -> Result<Option<Value>, String> {
        let connection = self.connection().await?;
        let requests = connection.server_requests.lock().await;
        Ok(requests.values().find(|request| {
            let id = request.get("id").map(|id| id.as_str().map(str::to_owned).unwrap_or_else(|| id.to_string()));
            let identity = request.pointer("/params/itemId").and_then(Value::as_str).filter(|id| !id.is_empty());
            identity.or(id.as_deref()) == Some(request_id) && matches_server_request(request, thread, Some(turn), "item/tool/requestUserInput")
        }).map(|request| json!({"id":request["id"],"method":request["method"],"params":request["params"],"threadId":thread})))
    }

    pub async fn respond(
        &self,
        id: Value,
        result: Value,
        thread: &str,
        turn: Option<&str>,
        method: &str,
    ) -> Result<(), String> {
        let connection = self.connection().await?;
        let requests = connection.server_requests.lock().await;
        let request = requests
            .get(&id.to_string())
            .ok_or("该请求已失效，请重新打开会话以获取待处理请求。")?;
        if !matches_server_request(request, thread, turn, method) {
            return Err("该请求已失效，请重新打开会话以获取待处理请求。".into());
        }
        if let (Some(thread), Some(turn)) = (
            request.pointer("/params/threadId").and_then(Value::as_str),
            request.pointer("/params/turnId").and_then(Value::as_str),
        ) {
            self.ownership.check(thread, turn)?;
        } else {
            self.ownership.check_thread(thread)?;
        }
        self.send_frame(&connection, json!({ "id": id, "result": result }))
            .await
    }

    pub async fn take_over(&self, thread: &str, turn: &str) -> Result<Value, String> {
        // Resume against the daemon before transferring: never trust a UI's old turn ID.
        let connection = self.connection().await?;
        let mut params = json!({
            "threadId": thread, "excludeTurns": true,
            "initialTurnsPage": { "limit": 5, "sortDirection": "desc", "itemsView": "summary" }
        });
        let _model_guard = self.model_settings.lock(thread).await;
        let model_request = model_settings::ModelRequest::prepare(&self.state, "thread/resume", &mut params)?;
        self.restore_relay_instructions(&mut params).await?;
        let mut response = self.send_request(&connection, "thread/resume".into(), params).await?;
        model_request.accepted(&self.state, "thread/resume", Some(thread), &response)?;
        self.ownership.annotate_resume(&mut response, Some(turn))?;
        if response.pointer("/harnessOwnership/owned") != Some(&Value::Bool(true)) {
            return Err("此轮次没有可接管的 Harness 归属记录。".into());
        }
        Ok(response)
    }

    pub(crate) async fn restart_after_update(&self) -> Result<(), String> {
        let previous = self.connection.lock().await.take();
        if let Some(connection) = previous {
            connection.alive.store(false, Ordering::Relaxed);
            connection
                .intentional_disconnect
                .store(true, Ordering::Relaxed);
        }

        tauri::async_runtime::spawn_blocking(restart_daemon)
            .await
            .map_err(|error| format!("等待 Codex App Server 重启任务失败: {error}"))??;

        self.emit_update_stage("reconnect");
        self.connection().await.map(|_| ())
    }

    pub(crate) fn emit_update_stage(&self, stage: &str) {
        let _ = self.app.emit("codex-update:progress", stage);
    }

    async fn connection(&self) -> Result<Connection, String> {
        let mut guard = self.connection.lock().await;
        if let Some(connection) = guard.as_ref() {
            if connection.alive.load(Ordering::Relaxed) {
                return Ok(connection.clone());
            }
        }

        self.diagnostics
            .record("info", "app-server", "connection.opening", json!({}));
        let socket_path = match ensure_daemon() {
            Ok(socket_path) => socket_path,
            Err(error) => {
                self.diagnostics.record(
                    "error",
                    "app-server",
                    "connection.failed",
                    json!({ "errorCode": error_code(&error) }),
                );
                return Err(error);
            }
        };
        let stream = match UnixStream::connect(&socket_path).await {
            Ok(stream) => stream,
            Err(error) => {
                let error = format!("无法连接 Codex App Server ({socket_path}): {error}");
                self.diagnostics.record(
                    "error",
                    "app-server",
                    "connection.failed",
                    json!({ "errorCode": error_code(&error) }),
                );
                return Err(error);
            }
        };
        let (socket, _) = match client_async_with_config(
            "ws://localhost/",
            stream,
            Some(websocket_config(self.max_response_bytes)),
        )
        .await
        {
            Ok(socket) => socket,
            Err(error) => {
                let error = format!("无法建立 Codex App Server WebSocket 连接: {error}");
                self.diagnostics.record(
                    "error",
                    "app-server",
                    "connection.failed",
                    json!({ "errorCode": error_code(&error) }),
                );
                return Err(error);
            }
        };
        let connection = self.attach(socket);

        let initialize = json!({
            "clientInfo": {
                "name": "codex-harness",
                "title": "Codex Harness",
                "version": env!("CARGO_PKG_VERSION")
            },
            "capabilities": {
                "experimentalApi": true,
                "requestAttestation": false
            }
        });
        self.send_request(&connection, "initialize".to_string(), initialize)
            .await?;
        self.send_frame(&connection, json!({ "method": "initialized" }))
            .await?;
        *guard = Some(connection.clone());
        self.diagnostics
            .record("info", "app-server", "connection.opened", json!({}));
        Ok(connection)
    }

    fn attach(&self, socket: tokio_tungstenite::WebSocketStream<UnixStream>) -> Connection {
        let (mut writer, mut reader) = socket.split();
        let (outgoing, mut outbound) = mpsc::channel::<String>(128);
        let pending = Arc::new(Mutex::new(HashMap::<u64, PendingRequest>::new()));
        let reader_pending = pending.clone();
        let alive = Arc::new(AtomicBool::new(true));
        let writer_alive = alive.clone();
        let reader_alive = alive.clone();
        let intentional_disconnect = Arc::new(AtomicBool::new(false));
        let reader_intentional_disconnect = intentional_disconnect.clone();
        let app = self.app.clone();
        let writer_diagnostics = self.diagnostics.clone();
        let reader_diagnostics = self.diagnostics.clone();
        let reader_analytics = self.analytics.clone();
        let reader_ownership = self.ownership.clone();
        let server_requests = Arc::new(Mutex::new(HashMap::<String, Value>::new()));
        let reader_server_requests = server_requests.clone();
        let reader_project_tools = self.project_tools.clone();
        let tool_outgoing = outgoing.clone();

        tauri::async_runtime::spawn(async move {
            while let Some(frame) = outbound.recv().await {
                if writer.send(Message::Text(frame.into())).await.is_err() {
                    writer_alive.store(false, Ordering::Relaxed);
                    writer_diagnostics.record(
                        "error",
                        "app-server",
                        "connection.writer_closed",
                        json!({ "errorCode": "connection_failed" }),
                    );
                    break;
                }
            }
        });

        tauri::async_runtime::spawn(async move {
            let (wait_lifetime, _) = tokio::sync::watch::channel(());
            let mut disconnect_message: Option<String> = None;
            let mut retryable = true;
            while let Some(next) = reader.next().await {
                match next {
                    Ok(Message::Text(text)) => match serde_json::from_str::<Value>(&text) {
                        Ok(payload) => {
                            let is_response = payload.get("method").is_none()
                                && payload.get("id").and_then(Value::as_u64).is_some();
                            if is_response {
                                let id = payload
                                    .get("id")
                                    .and_then(Value::as_u64)
                                    .unwrap_or_default();
                                let pending = reader_pending.lock().await.remove(&id);
                                if let Some(pending) = pending {
                                    let response = if let Some(error) = payload.get("error") {
                                        reader_diagnostics.record(
                                            "error", "app-server", "rpc.rejected",
                                            json!({
                                                "requestId": id,
                                                "method": pending.method,
                                                "requestMeta": pending.context,
                                                "failure": crate::diagnostics::rpc_error_metadata(error),
                                            }),
                                        );
                                        Err(describe_error(error))
                                    } else {
                                        Ok(payload.get("result").cloned().unwrap_or(Value::Null))
                                    };
                                    if matches!(
                                        pending.method.as_str(),
                                        "turn/start" | "thread/queue/start"
                                    ) {
                                        if let (Some(thread), Some(turn)) = (
                                            pending
                                                .context
                                                .as_ref()
                                                .and_then(|c| c["threadId"].as_str()),
                                            response
                                                .as_ref()
                                                .ok()
                                                .and_then(|r| r.pointer("/turn/id"))
                                                .and_then(Value::as_str),
                                        ) {
                                            if let Err(error) =
                                                reader_ownership.record(thread, turn)
                                            {
                                                reader_diagnostics.record(
                                                    "error",
                                                    "app-server",
                                                    "ownership.persist-failed",
                                                    json!({ "reason": error }),
                                                );
                                            }
                                        }
                                    }
                                    let _ = pending.sender.send(response);
                                }
                            } else {
                                let method = payload.get("method").and_then(Value::as_str);
                                let params = payload.get("params").unwrap_or(&Value::Null);
                                if method == Some("item/tool/call") && payload.get("id").is_some() {
                                    // A shared daemon can replay pending requests to another
                                    // client. Leave a foreign owner's request for that owner;
                                    // sending an error here would resolve its request too.
                                    if let (Some(thread), Some(turn)) = (params["threadId"].as_str(), params["turnId"].as_str()) {
                                        if reader_ownership.check(thread, turn).is_err() { continue; }
                                    }
                                    if params["tool"].as_str().is_some_and(crate::relay_sessions::is_tool) {
                                        let relay = app.try_state::<Arc<crate::relay_sessions::RelaySessions>>().map(|s| s.inner().clone());
                                        let lifetime = wait_lifetime.subscribe();
                                        let params = params.clone();
                                        let id = payload["id"].clone();
                                        let outgoing = tool_outgoing.clone();
                                        tauri::async_runtime::spawn(async move {
                                            let result = match relay {
                                                Some(relay) => relay.execute(params, lifetime).await,
                                                None => json!({"success":false,"contentItems":[{"type":"inputText","text":"Harness 会话工具尚未就绪"}]}),
                                            };
                                            let _ = outgoing.send(json!({"id":id,"result":result}).to_string()).await;
                                        });
                                        continue;
                                    }
                                    let tools = reader_project_tools.clone();
                                    let params = params.clone();
                                    let id = payload["id"].clone();
                                    let outgoing = tool_outgoing.clone();
                                    // Never block the transport reader on SQLite or tool execution.
                                    tauri::async_runtime::spawn(async move {
                                        let result = tokio::task::spawn_blocking(move || tools.execute(&params)).await
                                            .unwrap_or_else(|_| json!({"success":false,"contentItems":[{"type":"inputText","text":"Harness 项目工具执行失败"}]}));
                                        let _ = outgoing.send(json!({"id":id,"result":result}).to_string()).await;
                                    });
                                    continue;
                                }
                                {
                                    let mut requests = reader_server_requests.lock().await;
                                    track_server_request(&mut requests, &payload);
                                }
                                let thread_id = params
                                    .as_object()
                                    .and_then(|params| params.get("threadId"))
                                    .and_then(Value::as_str);
                                if method == Some("turn/completed") {
                                    if let (Some(thread), Some(turn)) = (
                                        thread_id,
                                        params.pointer("/turn/id").and_then(Value::as_str),
                                    ) {
                                        if let Err(error) = reader_ownership.complete(thread, turn)
                                        {
                                            reader_diagnostics.record(
                                                "error",
                                                "app-server",
                                                "ownership.complete-failed",
                                                json!({ "reason": error }),
                                            );
                                        }
                                    }
                                }
                                reader_analytics.record_notification(method, params);
                                if method == Some("thread/tokenUsage/updated") {
                                    if let Some(usage) =
                                        token_usage_context(params.get("tokenUsage"))
                                    {
                                        reader_diagnostics.record(
                                            "info",
                                            "codex-usage",
                                            "usage.updated",
                                            json!({
                                                "threadId": thread_id,
                                                "turnId": params.get("turnId"),
                                                "usage": usage,
                                            }),
                                        );
                                    }
                                } else if should_persist_notification(method) {
                                    reader_diagnostics.record(
                                        "info",
                                        "app-server",
                                        "notification.received",
                                        json!({
                                            "method": method,
                                            "threadId": thread_id,
                                            "requestMeta": request_context(params),
                                        }),
                                    );
                                }
                                let _ = app.emit("app-server:event", payload);
                            }
                        }
                        Err(error) => {
                            reader_diagnostics.record(
                                "error",
                                "app-server",
                                "notification.invalid",
                                json!({ "errorCode": error_code(&error.to_string()) }),
                            );
                            let _ = app.emit(
                                "app-server:transport",
                                json!({
                                    "kind": "invalid-message",
                                    "message": format!("无法解析 App Server 消息: {error}")
                                }),
                            );
                        }
                    },
                    Ok(Message::Close(_)) => break,
                    Ok(_) => {}
                    Err(error) => {
                        let (message, can_retry) = transport_error(&error);
                        reader_diagnostics.record(
                            "error",
                            "app-server",
                            "connection.disconnected",
                            json!({ "errorCode": error_code(&message) }),
                        );
                        disconnect_message = Some(message);
                        retryable = can_retry;
                        break;
                    }
                }
            }

            drop(wait_lifetime);
            reader_alive.store(false, Ordering::Relaxed);
            reader_diagnostics.record("info", "app-server", "connection.closed", json!({}));
            let message = disconnect_message
                .unwrap_or_else(|| "Codex App Server 连接已关闭。请重试。".to_string());
            let mut waiters = reader_pending.lock().await;
            for (_, pending) in waiters.drain() {
                let _ = pending.sender.send(Err(message.clone()));
            }
            if !reader_intentional_disconnect.load(Ordering::Relaxed) {
                let _ = app.emit(
                    "app-server:transport",
                    json!({
                        "kind": "disconnected",
                        "message": message,
                        "retryable": retryable,
                    }),
                );
            }
        });

        Connection {
            outgoing,
            pending,
            alive,
            intentional_disconnect,
            server_requests,
        }
    }

    async fn send_request(
        &self,
        connection: &Connection,
        method: String,
        params: Value,
    ) -> Result<Value, String> {
        self.send_request_with_timeout(connection, method, params, Duration::from_secs(90))
            .await
    }
    async fn send_request_with_timeout(
        &self,
        connection: &Connection,
        method: String,
        params: Value,
        wait: Duration,
    ) -> Result<Value, String> {
        let id = self.next_request_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        connection.pending.lock().await.insert(
            id,
            PendingRequest {
                sender,
                method: method.clone(),
                context: request_context(&params),
            },
        );
        let frame = json!({ "id": id, "method": method, "params": params });
        if let Err(error) = self.send_frame(connection, frame).await {
            connection.pending.lock().await.remove(&id);
            return Err(error);
        }
        match timeout(wait, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("Codex App Server 在返回结果前断开连接。".to_string()),
            Err(_) => {
                connection.pending.lock().await.remove(&id);
                Err("Codex App Server 请求超时。".to_string())
            }
        }
    }

    async fn send_frame(&self, connection: &Connection, frame: Value) -> Result<(), String> {
        connection
            .outgoing
            .send(frame.to_string())
            .await
            .map_err(|_| "Codex App Server 连接已关闭。请重试。".to_string())
    }
}

fn ensure_daemon() -> Result<String, String> {
    let codex = find_codex_binary()?;
    if let Ok(info) = daemon_info(&codex) {
        if info.status == "running" {
            if let Some(socket_path) = info.socket_path {
                return Ok(socket_path);
            }
        }
    }

    let output = codex_daemon_command(&codex, "start")
        .output()
        .map_err(|error| format!("无法启动 Codex App Server: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "无法启动 Codex App Server: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    for _ in 0..16 {
        std::thread::sleep(Duration::from_millis(150));
        if let Ok(info) = daemon_info(&codex) {
            if info.status == "running" {
                if let Some(socket_path) = info.socket_path {
                    return Ok(socket_path);
                }
            }
        }
    }
    Err("Codex App Server 启动后没有暴露可用的本地 socket。".to_string())
}

pub fn runtime_versions() -> RuntimeVersions {
    let codex = find_codex_binary().ok();
    let app_server = codex.as_ref().and_then(|path| {
        daemon_info(path)
            .ok()
            .and_then(|info| info.app_server_version.or(info.managed_codex_version))
    });
    let codex_cli = codex.as_ref().and_then(|path| cli_version(path).ok());

    RuntimeVersions {
        harness: env!("CARGO_PKG_VERSION").to_owned(),
        app_server,
        codex_cli,
    }
}

pub(crate) fn codex_binary_paths() -> (Option<String>, Option<String>) {
    let selected = find_codex_binary().ok();
    let resolved = selected
        .as_ref()
        .and_then(|path| fs::canonicalize(path).ok());
    (
        selected.map(|path| path.display().to_string()),
        resolved.map(|path| path.display().to_string()),
    )
}

pub(crate) fn update_codex_cli() -> Result<CodexCommandSummary, String> {
    let codex = find_codex_binary()?;
    let output = codex_command(&codex)
        .arg("update")
        .output()
        .map_err(|error| format!("无法运行 Codex CLI 更新: {error}"))?;
    let summary = CodexCommandSummary {
        exit_code: output.status.code(),
        stdout_bytes: output.stdout.len(),
        stderr_bytes: output.stderr.len(),
    };
    if !output.status.success() {
        return Err(format!(
            "Codex CLI 更新失败: {}",
            command_error_detail(&output.stderr, &output.stdout)
        ));
    }
    Ok(summary)
}

fn restart_daemon() -> Result<(), String> {
    let codex = find_codex_binary()?;
    let first_error = match run_daemon_restart(&codex) {
        Ok(()) => return Ok(()),
        Err(error) => error,
    };
    if !is_unmanaged_daemon_error(&first_error) {
        return Err(first_error);
    }

    let pid =
        unmanaged_app_server_pid(&codex).map_err(|error| format!("{first_error}。{error}"))?;
    terminate_unmanaged_app_server(pid)?;
    run_daemon_restart(&codex)
}

fn run_daemon_restart(codex: &Path) -> Result<(), String> {
    let output = codex_daemon_command(codex, "restart")
        .output()
        .map_err(|error| format!("无法重启 Codex App Server: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "无法重启 Codex App Server: {}",
            command_error_detail(&output.stderr, &output.stdout)
        ));
    }
    Ok(())
}

fn is_unmanaged_daemon_error(error: &str) -> bool {
    error.contains("app server is running but is not managed by codex app-server daemon")
}

#[cfg(target_os = "macos")]
fn unmanaged_app_server_pid(codex: &Path) -> Result<u32, String> {
    use std::os::fd::AsRawFd;

    let socket_path = daemon_info(codex)?
        .socket_path
        .ok_or_else(|| "无法确认现有 App Server 的 socket。".to_string())?;
    let stream = std::os::unix::net::UnixStream::connect(&socket_path)
        .map_err(|error| format!("无法连接现有 App Server ({socket_path}): {error}"))?;
    let mut pid: libc::pid_t = 0;
    let mut length = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut length,
        )
    };
    if result != 0 || pid <= 1 {
        return Err("无法确认现有 App Server 进程，未执行自动接管。".to_string());
    }
    Ok(pid as u32)
}

#[cfg(not(target_os = "macos"))]
fn unmanaged_app_server_pid(_codex: &Path) -> Result<u32, String> {
    Err("当前平台不支持自动接管非 daemon 管理的 App Server。".to_string())
}

#[cfg(unix)]
fn terminate_unmanaged_app_server(pid: u32) -> Result<(), String> {
    let pid = pid as libc::pid_t;
    if pid <= 1 || pid == std::process::id() as libc::pid_t {
        return Err("拒绝终止无法确认的 App Server 进程。".to_string());
    }
    if unsafe { libc::kill(pid, libc::SIGTERM) } != 0 {
        return Err(format!(
            "无法停止非 daemon 管理的 App Server (PID {pid}): {}",
            std::io::Error::last_os_error()
        ));
    }
    for _ in 0..50 {
        if !process_is_running(pid) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if unsafe { libc::kill(pid, libc::SIGKILL) } != 0 && process_is_running(pid) {
        return Err(format!(
            "非 daemon 管理的 App Server (PID {pid}) 未能退出: {}",
            std::io::Error::last_os_error()
        ));
    }
    for _ in 0..20 {
        if !process_is_running(pid) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err(format!(
        "非 daemon 管理的 App Server (PID {pid}) 未能退出。"
    ))
}

#[cfg(unix)]
fn process_is_running(pid: libc::pid_t) -> bool {
    (unsafe { libc::kill(pid, 0) == 0 })
        || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
fn terminate_unmanaged_app_server(_pid: u32) -> Result<(), String> {
    Err("当前平台不支持自动接管非 daemon 管理的 App Server。".to_string())
}

fn daemon_info(codex: &Path) -> Result<DaemonInfo, String> {
    let output = codex_command(codex)
        .args(["app-server", "daemon", "version"])
        .output()
        .map_err(|error| format!("无法检查 Codex App Server: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("Codex App Server 返回了无效状态: {error}"))
}

fn cli_version(codex: &Path) -> Result<String, String> {
    let output = codex_command(codex)
        .arg("--version")
        .output()
        .map_err(|error| format!("无法读取 Codex CLI 版本: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    parse_cli_version(&String::from_utf8_lossy(&output.stdout))
        .ok_or_else(|| "Codex CLI 未返回版本号。".to_string())
}

fn parse_cli_version(output: &str) -> Option<String> {
    output.split_whitespace().last().map(ToOwned::to_owned)
}

fn command_error_detail(stderr: &[u8], stdout: &[u8]) -> String {
    let detail = if stderr.is_empty() { stdout } else { stderr };
    let detail = String::from_utf8_lossy(detail);
    let trimmed = detail.trim();
    if trimmed.is_empty() {
        return "命令没有返回错误详情".to_string();
    }
    trimmed.chars().take(1200).collect()
}

fn codex_command(codex: &Path) -> Command {
    let mut command = Command::new(codex);
    for (key, value) in codex_env_overrides(codex) {
        command.env(key, value);
    }
    command
}

/// `daemon start|restart` 启动的 daemon 会长期存活：放弃 macOS 责任进程归属，
/// 避免 Harness 换版后系统仍以旧 bundle（如 `.app.backup-*`）名义弹隐私授权。
fn codex_daemon_command(codex: &Path, action: &str) -> crate::detached_spawn::DetachedCommand {
    let mut command = crate::detached_spawn::DetachedCommand::new(codex);
    command
        .args(["app-server", "daemon", action])
        // The daemon inherits this limit from the short-lived `daemon` process.
        .open_file_soft_limit(4096);
    for (key, value) in codex_env_overrides(codex) {
        command.env(key, value);
    }
    command
}

fn codex_env_overrides(codex: &Path) -> Vec<(OsString, OsString)> {
    let mut overrides = Vec::new();
    if let Some(codex_home) = managed_codex_home(codex) {
        if let Some(home) = codex_home.parent() {
            overrides.push(("HOME".into(), home.as_os_str().to_owned()));
        }
        overrides.push(("CODEX_HOME".into(), codex_home.into_os_string()));
    }
    // 注入 MCP 环境变量（优先级：进程已有 > 文件加载）
    for (key, value) in load_mcp_env() {
        if env::var(&key).is_err() {
            overrides.push((key.into(), value.into()));
        }
    }
    overrides
}

/// 加载 MCP 需要的环境变量：
/// 1. 从 ~/.smc/smc_token.json 读动态 token（TEST_TOKEN / LIVE_TOKEN）
/// 2. 从 ~/.codex-harness/secrets 读静态 token（MGW_MCP_*）
fn load_mcp_env() -> HashMap<String, String> {
    let mut env_map = HashMap::new();

    // 1. 动态 token：~/.smc/smc_token.json
    if let Some(home) = env::var_os("HOME") {
        let smc_token_path = PathBuf::from(&home).join(".smc/smc_token.json");
        if let Ok(content) = fs::read_to_string(&smc_token_path) {
            if let Ok(json) = serde_json::from_str::<Value>(&content) {
                if let Some(token) = json["shopee"]["space_token"].as_str() {
                    env_map.insert("LIVE_TOKEN".to_string(), token.to_string());
                }
                if let Some(token) = json["shopeetest"]["space_token"].as_str() {
                    env_map.insert("TEST_TOKEN".to_string(), token.to_string());
                }
            }
        }
    }

    // 2. 静态 token：~/.codex-harness/secrets
    if let Some(home) = env::var_os("HOME") {
        let secrets_path = PathBuf::from(&home).join(".codex-harness/secrets");
        if let Ok(content) = fs::read_to_string(&secrets_path) {
            for line in content.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                if let Some((key, value)) = line.split_once('=') {
                    env_map.insert(key.trim().to_string(), value.trim().to_string());
                }
            }
        }
    }

    env_map
}

fn managed_codex_home(codex: &Path) -> Option<PathBuf> {
    fs::canonicalize(codex)
        .ok()
        .and_then(|path| codex_home_ancestor(&path))
        .or_else(|| codex_home_ancestor(codex))
        .or_else(|| {
            env::var_os("CODEX_HOME")
                .map(PathBuf::from)
                .filter(|path| path.file_name().is_some_and(|name| name == ".codex"))
        })
        .or_else(|| {
            env::var_os("HOME")
                .map(PathBuf::from)
                .map(|home| home.join(".codex"))
        })
}

pub(crate) fn resolved_codex_home() -> Result<PathBuf, String> {
    let codex = find_codex_binary()?;
    managed_codex_home(&codex).ok_or_else(|| "无法确定真实 Codex Home。".to_string())
}

pub(crate) async fn read_rate_limits_for_home(codex_home: &Path) -> Result<Value, String> {
    let codex = find_codex_binary()?;
    let real_home = codex_home
        .parent()
        .ok_or_else(|| "Codex Home 缺少用户目录。".to_string())?;
    let mut child = tokio::process::Command::new(codex)
        .args(["app-server", "--stdio"])
        .env("HOME", real_home)
        .env("CODEX_HOME", codex_home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("无法启动 Codex Personal App Server: {error}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Codex Personal App Server 没有 stdin。".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Codex Personal App Server 没有 stdout。".to_string())?;
    let mut lines = BufReader::new(stdout).lines();

    write_stdio_request(
        &mut stdin,
        1,
        "initialize",
        json!({
            "clientInfo": {
                "name": "codex-harness-usage",
                "title": "Codex Harness Usage",
                "version": env!("CARGO_PKG_VERSION")
            },
            "capabilities": {
                "experimentalApi": true,
                "requestAttestation": false
            }
        }),
    )
    .await?;
    read_stdio_response(&mut lines, 1).await?;
    write_stdio_request(&mut stdin, 2, "account/rateLimits/read", json!({})).await?;
    let result = read_stdio_response(&mut lines, 2).await;
    let _ = child.kill().await;
    let _ = child.wait().await;
    result
}

async fn write_stdio_request(
    stdin: &mut tokio::process::ChildStdin,
    id: u64,
    method: &str,
    params: Value,
) -> Result<(), String> {
    let line = json!({ "id": id, "method": method, "params": params }).to_string();
    stdin
        .write_all(format!("{line}\n").as_bytes())
        .await
        .map_err(|error| format!("无法写入 Codex Personal App Server: {error}"))?;
    stdin
        .flush()
        .await
        .map_err(|error| format!("无法刷新 Codex Personal App Server 请求: {error}"))
}

async fn read_stdio_response(
    lines: &mut tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    target_id: u64,
) -> Result<Value, String> {
    timeout(Duration::from_secs(20), async {
        while let Some(line) = lines
            .next_line()
            .await
            .map_err(|error| format!("无法读取 Codex Personal App Server: {error}"))?
        {
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message.get("id").and_then(Value::as_u64) != Some(target_id) {
                continue;
            }
            if let Some(error) = message.get("error") {
                return Err(format!("Codex Personal App Server 请求失败: {error}"));
            }
            return message
                .get("result")
                .cloned()
                .ok_or_else(|| "Codex Personal App Server 响应缺少 result。".to_string());
        }
        Err("Codex Personal App Server 提前退出。".to_string())
    })
    .await
    .map_err(|_| "Codex Personal App Server 请求超时。".to_string())?
}

fn codex_home_ancestor(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|ancestor| ancestor.file_name().is_some_and(|name| name == ".codex"))
        .map(Path::to_path_buf)
}

fn find_codex_binary() -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("CODEX_HARNESS_CODEX_PATH").map(PathBuf::from) {
        if path.is_file() {
            return Ok(path);
        }
    }

    if let Some(codex_home) = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .filter(|path| path.file_name().is_some_and(|name| name == ".codex"))
    {
        let candidate = codex_home.join("packages/standalone/current/codex");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    let home = env::var_os("HOME").map(PathBuf::from);
    if let Some(home) = home {
        for candidate in [
            home.join(".local/bin/codex"),
            home.join(".codex/packages/standalone/current/codex"),
        ] {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    let output = Command::new("which")
        .arg("codex")
        .output()
        .map_err(|error| format!("找不到 Codex CLI: {error}"))?;
    if output.status.success() {
        let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        if !path.is_empty() {
            return Ok(PathBuf::from(path));
        }
    }
    Err("找不到 Codex CLI。请先安装 Codex，或设置 CODEX_HARNESS_CODEX_PATH。".to_string())
}

fn request_context(value: &Value) -> Option<Value> {
    let mut context = Map::new();
    copy_string(&mut context, "threadId", value.get("threadId"));
    copy_string(&mut context, "cwd", value.get("cwd"));
    copy_string(&mut context, "model", value.get("model"));
    copy_string(
        &mut context,
        "effort",
        value.get("effort").or_else(|| value.get("reasoningEffort")),
    );
    copy_string(&mut context, "turnTrigger", value.get("turnTrigger"));
    copy_string(&mut context, "threadSource", value.get("threadSource"));
    copy_string_array(
        &mut context,
        "runtimeWorkspaceRoots",
        value.get("runtimeWorkspaceRoots"),
    );
    copy_input_summary(&mut context, value.get("input"));
    if !context.contains_key("effort") {
        if let Some(config) = value.get("config") {
            copy_string(&mut context, "effort", config.get("model_reasoning_effort"));
        }
    }
    if let Some(settings) = value.get("threadSettings") {
        copy_string(&mut context, "settingsCwd", settings.get("cwd"));
        copy_string_array(
            &mut context,
            "settingsRuntimeWorkspaceRoots",
            settings.get("runtimeWorkspaceRoots"),
        );
        if !context.contains_key("effort") {
            copy_string(
                &mut context,
                "effort",
                settings
                    .get("effort")
                    .or_else(|| settings.get("reasoningEffort")),
            );
        }
    }
    (!context.is_empty()).then_some(Value::Object(context))
}

fn copy_input_summary(context: &mut Map<String, Value>, value: Option<&Value>) {
    let Some(inputs) = value.and_then(Value::as_array) else {
        return;
    };

    let mut item_types = Vec::new();
    let mut body_chars = 0_u64;
    let mut mention_count = 0_u64;
    let mut skill_count = 0_u64;
    let mut image_count = 0_u64;
    let mut audio_count = 0_u64;
    for input in inputs {
        let Some(input) = input.as_object() else {
            item_types.push(Value::String("other".to_string()));
            continue;
        };
        let kind = match input.get("type").and_then(Value::as_str) {
            Some("text") => {
                body_chars = body_chars.saturating_add(
                    input
                        .get("text")
                        .and_then(Value::as_str)
                        .map(|text| text.chars().count() as u64)
                        .unwrap_or_default(),
                );
                "text"
            }
            Some("mention") => {
                mention_count += 1;
                "mention"
            }
            Some("skill") => {
                skill_count += 1;
                "skill"
            }
            Some("localImage" | "image") => {
                image_count += 1;
                "image"
            }
            Some("localAudio" | "audio") => {
                audio_count += 1;
                "audio"
            }
            _ => "other",
        };
        item_types.push(Value::String(kind.to_string()));
    }

    context.insert("itemTypes".to_string(), Value::Array(item_types));
    context.insert("bodyChars".to_string(), json!(body_chars));
    context.insert("mentionCount".to_string(), json!(mention_count));
    context.insert("skillCount".to_string(), json!(skill_count));
    context.insert("imageCount".to_string(), json!(image_count));
    context.insert("audioCount".to_string(), json!(audio_count));
}

fn token_usage_context(value: Option<&Value>) -> Option<Value> {
    const BREAKDOWN_FIELDS: [&str; 6] = [
        "totalTokens",
        "inputTokens",
        "cachedInputTokens",
        "cacheWriteInputTokens",
        "outputTokens",
        "reasoningOutputTokens",
    ];

    let raw = value?.as_object()?;
    let mut context = Map::new();
    for section_name in ["total", "last"] {
        let Some(section) = raw.get(section_name).and_then(Value::as_object) else {
            continue;
        };
        let mut breakdown = Map::new();
        for field in BREAKDOWN_FIELDS {
            if let Some(value) = section.get(field).filter(|value| value.is_number()) {
                breakdown.insert(field.to_string(), value.clone());
            }
        }
        if !breakdown.is_empty() {
            context.insert(section_name.to_string(), Value::Object(breakdown));
        }
    }
    if let Some(value) = raw
        .get("modelContextWindow")
        .filter(|value| value.is_number())
    {
        context.insert("contextWindow".to_string(), value.clone());
    }
    (!context.is_empty()).then_some(Value::Object(context))
}

fn result_context(value: &Value) -> Option<Value> {
    let mut context = Map::new();
    if let Some(turn) = value.get("turn") {
        copy_string(&mut context, "turnId", turn.get("id"));
    }
    copy_string(&mut context, "turnId", value.get("turnId"));
    if let Some(thread) = value.get("thread") {
        copy_string(&mut context, "resultThreadId", thread.get("id"));
        copy_string(&mut context, "resultCwd", thread.get("cwd"));
    }
    copy_string(&mut context, "resultCwd", value.get("cwd"));
    copy_string_array(
        &mut context,
        "resultRuntimeWorkspaceRoots",
        value.get("runtimeWorkspaceRoots"),
    );
    (!context.is_empty()).then_some(Value::Object(context))
}

fn copy_string(context: &mut Map<String, Value>, key: &str, value: Option<&Value>) {
    if let Some(value) = value.and_then(Value::as_str) {
        context.insert(key.to_string(), Value::String(value.to_string()));
    }
}

fn copy_string_array(context: &mut Map<String, Value>, key: &str, value: Option<&Value>) {
    let Some(values) = value.and_then(Value::as_array) else {
        return;
    };
    let values = values
        .iter()
        .filter_map(Value::as_str)
        .map(|value| Value::String(value.to_string()))
        .collect::<Vec<_>>();
    if !values.is_empty() {
        context.insert(key.to_string(), Value::Array(values));
    }
}

fn describe_error(error: &Value) -> String {
    error
        .get("message")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| error.to_string())
}

fn should_persist_notification(method: Option<&str>) -> bool {
    !matches!(
        method,
        Some("item/agentMessage/delta" | "item/commandExecution/outputDelta")
    )
}

// Requests are valid only on the connection where the daemon sent/replayed
// them. Never persist these IDs or their contents across connections.
fn track_server_request(requests: &mut HashMap<String, Value>, payload: &Value) {
    let method = payload["method"].as_str().unwrap_or_default();
    if let Some(id) = payload.get("id") {
        requests.insert(id.to_string(), payload.clone());
    } else if method == "serverRequest/resolved" {
        requests.remove(&payload["params"]["requestId"].to_string());
    } else if method == "turn/completed" {
        let params = &payload["params"];
        requests.retain(|_, request| {
            request["params"]["threadId"] != params["threadId"]
                || request["params"]["turnId"] != params["turn"]["id"]
        });
    }
}

fn matches_server_request(request: &Value, thread: &str, turn: Option<&str>, method: &str) -> bool {
    request["method"].as_str() == Some(method)
        && request["params"]
            .get("threadId")
            .or_else(|| request["params"].get("conversationId"))
            .and_then(Value::as_str)
            == Some(thread)
        && request["params"]["turnId"].as_str() == turn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_only_live_connection_requests_and_deduplicates_replays() {
        let mut requests = HashMap::new();
        let request = json!({"id": 7, "method": "item/tool/requestUserInput", "params": {"threadId":"thread", "turnId":"turn"}});
        track_server_request(&mut requests, &request);
        track_server_request(&mut requests, &request);
        assert_eq!(requests.len(), 1);
        assert!(matches_server_request(
            &request,
            "thread",
            Some("turn"),
            "item/tool/requestUserInput"
        ));
        assert!(!matches_server_request(
            &request,
            "thread",
            Some("old-turn"),
            "item/tool/requestUserInput"
        ));
        assert!(!matches_server_request(
            &request,
            "old-thread",
            Some("turn"),
            "item/tool/requestUserInput"
        ));
        assert!(!matches_server_request(
            &request,
            "thread",
            Some("turn"),
            "item/commandExecution/requestApproval"
        ));
        assert!(matches_server_request(
            &json!({"method":"execCommandApproval", "params":{"conversationId":"thread"}}),
            "thread",
            None,
            "execCommandApproval"
        ));
        track_server_request(
            &mut requests,
            &json!({"method":"serverRequest/resolved","params":{"threadId":"thread","requestId":7}}),
        );
        assert!(requests.is_empty());
        track_server_request(&mut requests, &request);
        track_server_request(
            &mut requests,
            &json!({"method":"turn/completed","params":{"threadId":"other","turn":{"id":"turn"}}}),
        );
        assert_eq!(requests.len(), 1);
        track_server_request(
            &mut requests,
            &json!({"method":"turn/completed","params":{"threadId":"thread","turn":{"id":"turn"}}}),
        );
        assert!(requests.is_empty());
    }

    #[tokio::test]
    async fn configurable_limit_accepts_large_frames_and_stops_retrying_over_limit() {
        for (mib, accepted) in [(256, true), (16, false)] {
            let (client, server) = UnixStream::pair().unwrap();
            let sender = tokio::spawn(async move {
                let mut ws = tokio_tungstenite::accept_async(server).await.unwrap();
                let _ = ws
                    .send(Message::Text("x".repeat(17 * 1024 * 1024).into()))
                    .await;
            });
            let limit = history_response_limit(Some(&format!(
                r#"{{"loading":"eager","maxResponseMiB":{mib}}}"#
            )));
            let config = websocket_config(limit);
            assert_eq!(config.max_frame_size, config.max_message_size);
            let (mut ws, _) = client_async_with_config("ws://localhost/", client, Some(config))
                .await
                .unwrap();
            let received = ws.next().await.unwrap();
            if accepted {
                assert_eq!(received.unwrap().len(), 17 * 1024 * 1024);
            } else {
                let (message, retryable) = transport_error(&received.unwrap_err());
                assert!(!retryable);
                assert_eq!(error_code(&message), "response_too_large");
            }
            drop(ws);
            sender.await.unwrap();
        }
    }

    #[test]
    fn validates_persisted_response_limits_and_keeps_transient_errors_retryable() {
        for raw in [
            None,
            Some("invalid"),
            Some(r#"{"loading":"invalid","maxResponseMiB":250}"#),
            Some(r#"{"maxResponseMiB":0}"#),
            Some(r#"{"maxResponseMiB":1025}"#),
            Some(r#"{"maxResponseMiB":20.5}"#),
        ] {
            assert_eq!(history_response_limit(raw), 256 * 1024 * 1024);
        }
        assert_eq!(
            history_response_limit(Some(r#"{"loading":"eager","maxResponseMiB":250}"#)),
            250 * 1024 * 1024
        );
        assert!(transport_error(&WebSocketError::ConnectionClosed).1);
    }

    #[test]
    fn reads_app_server_version_from_daemon_status() {
        let info: DaemonInfo = serde_json::from_str(
            r#"{
          "status": "running",
          "socketPath": "/tmp/codex.sock",
          "managedCodexVersion": "0.149.0",
          "appServerVersion": "0.150.1"
        }"#,
        )
        .expect("parses daemon response");

        assert_eq!(info.status, "running");
        assert_eq!(info.socket_path.as_deref(), Some("/tmp/codex.sock"));
        assert_eq!(info.app_server_version.as_deref(), Some("0.150.1"));
        assert_eq!(info.managed_codex_version.as_deref(), Some("0.149.0"));
    }

    #[test]
    fn extracts_the_cli_version_from_its_standard_output() {
        assert_eq!(
            parse_cli_version("codex-cli 0.150.1\n"),
            Some("0.150.1".to_string())
        );
        assert_eq!(parse_cli_version("\n"), None);
    }

    #[test]
    fn derives_codex_home_from_the_managed_binary_path() {
        assert_eq!(
            codex_home_ancestor(Path::new(
                "/Users/example/.codex/packages/standalone/current/bin/codex"
            )),
            Some(PathBuf::from("/Users/example/.codex"))
        );
        assert_eq!(codex_home_ancestor(Path::new("/usr/local/bin/codex")), None);
    }

    #[test]
    fn only_recovers_the_known_unmanaged_daemon_failure() {
        assert!(is_unmanaged_daemon_error(
            "无法重启 Codex App Server: Error: app server is running but is not managed by codex app-server daemon"
        ));
        assert!(!is_unmanaged_daemon_error(
            "无法重启 Codex App Server: permission denied"
        ));
    }

    #[test]
    fn omits_high_volume_output_deltas_from_diagnostics() {
        assert!(!should_persist_notification(Some(
            "item/agentMessage/delta"
        )));
        assert!(!should_persist_notification(Some(
            "item/commandExecution/outputDelta"
        )));
        assert!(should_persist_notification(Some("item/completed")));
        assert!(should_persist_notification(None));
    }

    #[test]
    fn summarizes_workspace_context_without_persisting_request_payloads() {
        let request = request_context(&json!({
            "threadId": "thread-1",
            "cwd": "/repo",
            "model": "gpt-test",
            "effort": "max",
            "turnTrigger": "quick-agent",
            "runtimeWorkspaceRoots": ["/repo"],
            "input": [
                { "type": "text", "text": "must not be logged" },
                { "type": "mention", "name": "README.md", "path": "/repo/README.md" },
                { "type": "skill", "name": "demo", "path": "/repo/SKILL.md" },
                { "type": "localImage", "path": "/tmp/image.png" },
            ],
        }))
        .expect("extracts request context");
        assert_eq!(request["threadId"], "thread-1");
        assert_eq!(request["cwd"], "/repo");
        assert_eq!(request["model"], "gpt-test");
        assert_eq!(request["effort"], "max");
        assert_eq!(request["turnTrigger"], "quick-agent");
        assert_eq!(
            request["itemTypes"],
            json!(["text", "mention", "skill", "image"])
        );
        assert_eq!(request["bodyChars"], 18);
        assert_eq!(request["mentionCount"], 1);
        assert_eq!(request["skillCount"], 1);
        assert_eq!(request["imageCount"], 1);
        assert!(!request.to_string().contains("must not be logged"));

        let response = result_context(&json!({
            "turn": { "id": "turn-1" },
            "thread": { "id": "thread-1", "cwd": "/repo/worktree" },
            "runtimeWorkspaceRoots": ["/repo/worktree"],
        }))
        .expect("extracts response context");
        assert_eq!(response["turnId"], "turn-1");
        assert_eq!(response["resultThreadId"], "thread-1");
        assert_eq!(response["resultCwd"], "/repo/worktree");
        assert_eq!(
            response["resultRuntimeWorkspaceRoots"],
            json!(["/repo/worktree"])
        );
    }

    #[test]
    fn keeps_only_numeric_token_usage_metadata_for_diagnostics() {
        let usage = token_usage_context(Some(&json!({
            "total": {
                "totalTokens": 1200,
                "inputTokens": 900,
                "outputTokens": 300,
                "text": "must not be copied",
            },
            "last": {
                "totalTokens": 400,
                "reasoningOutputTokens": 100,
            },
            "modelContextWindow": 200000,
            "secret": "must not be copied",
        })))
        .expect("extracts usage metadata");

        assert_eq!(usage["total"]["totalTokens"], 1200);
        assert_eq!(usage["last"]["reasoningOutputTokens"], 100);
        assert_eq!(usage["contextWindow"], 200000);
        assert!(!usage.to_string().contains("must not be copied"));
    }
}

#[cfg(test)]
#[test]
fn marks_only_threads_in_the_assistant_workspace() {
    let cwd = std::path::Path::new("/fixture/workspaces/assistant");
    let mut response = json!({
        "thread": {"cwd": cwd},
        "data": [{"cwd": cwd}, {"cwd": "/other/workspaces/assistant"}, {"cwd": "/fixture/workspaces/assistant-other"}],
    });
    annotate_assistant_threads(&mut response, Some(cwd));
    assert_eq!(response["thread"]["harnessAssistant"], true);
    assert_eq!(response["data"][0]["harnessAssistant"], true);
    assert!(response["data"][1].get("harnessAssistant").is_none());
    assert!(response["data"][2].get("harnessAssistant").is_none());
}
