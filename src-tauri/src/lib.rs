mod workspace_router;
mod workspace_router_decision;
mod workspace_router_context;
mod async_waits;
mod detached_spawn;
mod runtime_skill;
mod bundled_skill;
mod api_workbench;
mod app_launcher;
mod app_server;
mod turn_ownership;
mod claude_runtime;
mod superbot;
mod superbot_references;
mod clipboard_image;
mod codex_analytics;
mod codex_radar;
mod codex_update;
mod compass;
mod input_correction;
mod secrets;
mod diagnostics;
mod desktop_pet;
mod desktop_pet_hd;
mod desktop_assistant;
mod git_workspace;
mod handover_store;
mod harness_files;
mod jev;
mod jira;
mod local_connector;
mod question_links;
mod markdown_image;
mod management;
mod project_doc_proposals;
mod project_doc_server;
mod project_tools;
mod relay_sessions;
mod relay_superbot;
mod relay_worker_decision;
mod project_doc_store;
mod quick_command;
mod release_command;
mod store;
mod system_notification;
mod terminal;
mod usage;

use app_server::AppServerManager;
use claude_runtime::{ClaudeRuntime, ClaudeRuntimeStatus};
use codex_analytics::{AnalyticsCounterStatus, AnalyticsQuery, AnalyticsSnapshot, CodexAnalytics};
use codex_radar::{CodexRadarClient, RadarModelTable};
use diagnostics::DiagnosticLog;
use local_connector::{
    ConnectorHealth, ConnectorMessage, LocalConnector, SendMessageInput, SendMessageResult,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use store::{
    ClaudeSession, ClaudeSessionInput, ComposerDraftInput, ComposerDraftRecord, HarnessStore,
    PluginInstance, PluginInstanceInput, PluginRun, PluginRunInput, ThreadUiState, Workspace,
};
use tauri::{Emitter, Manager, State};

struct AppState {
    app_server: Arc<AppServerManager>,
    async_waits: Arc<async_waits::AsyncWaits>,
    claude_runtime: Arc<ClaudeRuntime>,
    superbot: Arc<superbot::SuperbotClient>,
    cloud_relay: Arc<relay_superbot::CloudRelay>,
    diagnostics: Arc<DiagnosticLog>,
    local_connector: LocalConnector,
    question_links: question_links::QuestionLinkInbox,
    codex_radar: CodexRadarClient,
    jev: jev::JevClient,
    codex_analytics: CodexAnalytics,
    store: Arc<HarnessStore>,
    desktop_pet_activity: Mutex<desktop_pet::Activity>,
    desktop_pet_layout: Mutex<desktop_pet::Layout>,
    desktop_pet_hit_bounds: Mutex<Option<desktop_pet::HitBounds>>,
    desktop_pet_window: tokio::sync::Mutex<()>,
    project_docs: Mutex<Option<Arc<project_doc_store::ProjectDocStore>>>,
    project_doc_proposals: Mutex<Option<project_doc_proposals::ProposalQueue>>,
    project_doc_server: Mutex<Option<project_doc_server::ProjectDocServer>>,
    management: Arc<management::Management>,
    terminal: Arc<terminal::TerminalManager>,
    api_workbench: api_workbench::ApiWorkbenchStore,
    codex_update: tokio::sync::Mutex<()>,
    release_start: tokio::sync::Mutex<()>,
    usage_refresh: tokio::sync::Mutex<()>,
    workspace_cache: Arc<Mutex<HashMap<String, Option<Workspace>>>>,
}

#[tauri::command]
async fn superbot_request(state: State<'_, AppState>, request: superbot::Request) -> Result<Value, String> {
    let home = std::env::var_os("HOME").ok_or("无法定位用户目录")?;
    let change = match &request {
        superbot::Request::Send { id, .. } => Some((format!("{}{id}", relay_superbot::PREFIX), None)),
        superbot::Request::Archive { id, archived } => Some((format!("{}{id}", relay_superbot::PREFIX), Some(*archived))),
        _ => None,
    };
    let mut result = state.superbot.request(&std::path::PathBuf::from(home).join(".multica/config.json"), request).await?;
    // A failed local marker must not turn an accepted remote send into a retry.
    if let Some((thread, archive)) = change {
        if let Some(archived) = archive {
            if relay_sessions::parent_of(&state.store, &thread).ok().flatten().is_some() {
                let _ = state.store.set_app_state(&format!("relayArchived:{thread}"), if archived { "1" } else { "0" });
            }
        } else if let Some(turn) = result["task_id"].as_str() {
            let _ = relay_sessions::direct_input(&state.store, &thread, turn);
        }
    }
    state.cloud_relay.annotate(&mut result)?;
    Ok(result)
}

#[tauri::command]
async fn relay_superbot_action(
    relay: State<'_, Arc<relay_sessions::RelaySessions>>,
    thread_id: String, task_id: String, action: String, message: Option<String>,
) -> Result<Value, String> {
    relay.cloud_action(&thread_id, &task_id, &action, message.as_deref()).await
}

#[tauri::command]
fn async_wait_list(state: State<'_, AppState>) -> Result<async_waits::WaitSnapshot, String> {
    state.async_waits.list()
}
#[tauri::command]
async fn async_wait_create(
    state: State<'_, AppState>,
    input: async_waits::CreateWait,
) -> Result<async_waits::WaitTask, String> {
    state.async_waits.create(input).await
}
#[tauri::command]
async fn async_wait_action(
    state: State<'_, AppState>,
    id: String,
    action: String,
) -> Result<async_waits::WaitTask, String> {
    state.async_waits.action(&id, &action).await
}

#[tauri::command]
async fn async_wait_review(
    state: State<'_, AppState>,
    id: String,
    revision: u64,
    approve: bool,
) -> Result<async_waits::WaitTask, String> {
    state.async_waits.review(&id, revision, approve).await
}
#[tauri::command]
fn async_wait_stage_draft(
    state: State<'_, AppState>,
    id: String,
) -> Result<async_waits::WaitTask, String> {
    state.async_waits.stage_draft(&id)
}

#[tauri::command]
fn management_ready(state: State<'_, AppState>, ready: bool) -> Result<(), String> {
    state.management.set_ready(ready)
}

#[tauri::command]
fn management_respond(state: State<'_, AppState>, request_id: String, result: Option<Value>, error: Option<String>) -> Result<(), String> {
    state.management.respond(&request_id, result, error)
}

#[tauri::command]
async fn team_read_document(state: State<'_, AppState>, key: String) -> Result<store::TeamDocument, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.team_read_document(&key)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn team_write_document(state: State<'_, AppState>, key: String, expected_revision: u64, content: String) -> Result<store::TeamDocument, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.team_write_document(&key, expected_revision, &content)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn memory_domain_settings(state: State<'_, AppState>) -> Result<store::MemoryDomainSettings, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.memory_domain_settings()).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn memory_create_domain(state: State<'_, AppState>, name: String) -> Result<(), String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.memory_create_domain(&name)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn memory_delete_domain(state: State<'_, AppState>, name: String) -> Result<(), String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.memory_delete_domain(&name)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn memory_set_domain_binding(state: State<'_, AppState>, workspace_root: Option<String>, domain: String, linked: bool) -> Result<(), String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.memory_set_domain_binding(workspace_root.as_deref(), &domain, linked)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn memory_catalog(
    state: State<'_, AppState>,
    cwd: String,
) -> Result<store::MemoryCatalog, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.memory_catalog(&cwd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn memory_save(
    state: State<'_, AppState>,
    input: store::MemorySaveInput,
) -> Result<Vec<store::SavedMemory>, String> {
    let store = state.store.clone();
    let diagnostics = state.diagnostics.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let metadata = input.validation_diagnostics();
        let result = store.memory_save(input);
        if result.is_err() {
            diagnostics.record("warn", "memory", "save.failed", metadata);
        }
        result
    })
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn claude_runtime_status(state: State<'_, AppState>) -> ClaudeRuntimeStatus {
    state.claude_runtime.status()
}

#[tauri::command]
async fn claude_runtime_request(
    state: State<'_, AppState>,
    method: String,
    params: Value,
) -> Result<Value, String> {
    if matches!(method.as_str(), "turn/start" | "turn/interrupt" | "session/stop") {
        let _gate = state.async_waits.gate.lock().await;
        if matches!(method.as_str(), "turn/interrupt" | "session/stop") {
            if let Some(id) = params["sessionId"].as_str() { state.async_waits.pause_thread(id, true)?; }
        }
        let parent = params["sessionId"].as_str().map(str::to_owned);
        let result = state.claude_runtime.request(&method, params).await?;
        if let Some(parent) = parent {
            // Claude interjection interrupts only the query and drains queued input.
            if method == "turn/interrupt" {
                state.async_waits.wake_relay(&parent, None, true);
            } else if method == "session/stop" && relay_sessions::is_relay(&state.store, &parent)? {
                if let Some(turn) = result["turnId"].as_str() {
                    let children = state.async_waits.cancel_relay(&parent, turn)?;
                    drop(_gate);
                    relay_sessions::stop_children(&state.app_server, &state.cloud_relay, children).await?;
                }
            }
        }
        return Ok(result);
    }
    state.claude_runtime.request(&method, params).await
}

#[tauri::command]
async fn list_claude_sessions(
    state: State<'_, AppState>,
    archived: bool,
) -> Result<Vec<ClaudeSession>, String> {
    state.claude_runtime.list_sessions(archived).await
}

#[tauri::command]
async fn upsert_claude_session(
    state: State<'_, AppState>,
    mut input: ClaudeSessionInput,
) -> Result<ClaudeSession, String> {
    let _gate = state.async_waits.gate.lock().await;
    if let Some(existing) = state.store.claude_session(&input.id)? {
        if !existing.harness_relay && existing.cwd != input.cwd {
            if existing.archived { return Err("归档会话不能切换目录".into()); }
            let status = state.claude_runtime.request("session/status", json!({"sessionId":input.id,"cwd":existing.cwd})).await?;
            if status["active"] == true || status["busy"] == true || status["backgroundTaskCount"].as_u64().unwrap_or(0) > 0 {
                return Err("请等待 Claude 会话及后台任务结束后再切换目录".into());
            }
        }
    }
    if input.relay {
        if !input.id.strip_prefix("claude:").is_some_and(|id| !id.is_empty())
            || input.provider_session_id.is_some()
        {
            return Err("创建 Claude 路由会话需要新的会话 ID".into());
        }
        input.cwd = relay_sessions::directory_at(&store::harness_data_dir()?)?;
    }
    state.store.upsert_claude_session(&input)
}

#[tauri::command]
async fn discard_claude_session_draft(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<bool, String> {
    let _gate = state.async_waits.gate.lock().await;
    state.store.discard_claude_session_draft(&session_id)
}

#[tauri::command]
async fn set_claude_session_archived(
    state: State<'_, AppState>,
    session_id: String,
    archived: bool,
) -> Result<(), String> {
    let _gate = state.async_waits.gate.lock().await;
    state.store.set_claude_session_archived(&session_id, archived)?;
    if archived { state.async_waits.pause_thread(&session_id, false)?; }
    Ok(())
}

#[tauri::command]
fn api_workbench_load(state: State<'_, AppState>) -> Result<Option<Value>, String> {
    state.api_workbench.load()
}

#[tauri::command]
fn api_workbench_save(state: State<'_, AppState>, value: Value) -> Result<Value, String> {
    state.api_workbench.save(&value)
}

#[tauri::command]
async fn api_workbench_send(
    input: api_workbench::ApiSendInput,
) -> Result<api_workbench::ApiSendResponse, String> {
    api_workbench::send(input).await
}

#[tauri::command]
fn api_workbench_read_import_file(path: String) -> Result<String, String> {
    api_workbench::read_import_file(&path)
}

#[tauri::command]
async fn paste_composer_image() -> Result<clipboard_image::ComposerImage, String> {
    tokio::task::spawn_blocking(clipboard_image::paste)
        .await
        .map_err(|error| format!("读取剪贴板图片任务失败：{error}"))?
}

#[tauri::command]
async fn validate_composer_image(path: String) -> Result<clipboard_image::ComposerImage, String> {
    tokio::task::spawn_blocking(move || clipboard_image::validate(&path))
        .await
        .map_err(|error| format!("校验图片任务失败：{error}"))?
}

#[tauri::command]
async fn read_markdown_image(path: String, cwd: Option<String>) -> Result<tauri::ipc::Response, String> {
    let bytes = tokio::task::spawn_blocking(move || markdown_image::read(&path, cwd.as_deref()))
        .await
        .map_err(|error| format!("读取图片任务失败：{error}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientDiagnostic {
    level: String,
    area: String,
    event: String,
    context: Option<Value>,
    method: Option<String>,
    thread_id: Option<String>,
    error_code: Option<String>,
    duration_ms: Option<u64>,
    attempt_id: Option<String>,
    stage: Option<String>,
    generator_thread_id: Option<String>,
    trigger: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    reason: Option<String>,
    source_chars: Option<u64>,
    generated_chars: Option<u64>,
    accepted: Option<bool>,
    status: Option<String>,
}

#[tauri::command]
async fn seatalk_title_context(state: State<'_, AppState>, reference: String) -> Result<String, String> {
    state.local_connector.seatalk_title_context(&reference).await
}

#[tauri::command]
async fn seatalk_remote_call(state: State<'_, AppState>, action: String, input: Value) -> Result<Value, String> {
    state.local_connector.harness_remote(&action, input).await
}

#[tauri::command]
async fn local_connector_health(
    state: State<'_, AppState>,
    base_url: String,
) -> Result<ConnectorHealth, String> {
    state.local_connector.health(&base_url).await
}

#[tauri::command]
async fn local_connector_list_messages(
    state: State<'_, AppState>,
    base_url: String,
    limit: u16,
) -> Result<Vec<ConnectorMessage>, String> {
    state.local_connector.list_messages(&base_url, limit).await
}

#[tauri::command]
async fn local_connector_send_message(
    state: State<'_, AppState>,
    base_url: String,
    input: SendMessageInput,
) -> Result<SendMessageResult, String> {
    state.local_connector.send_message(&base_url, input).await
}

#[tauri::command]
fn drain_question_links(state: State<'_, AppState>) -> Vec<String> {
    state.question_links.drain()
}

#[tauri::command]
fn open_session_link(app: tauri::AppHandle, state: State<'_, AppState>, url: String) -> Result<(), String> {
    if !question_links::is_session_link(&url) || !state.question_links.push(&url) {
        return Err("无效的 Harness 会话链接".into());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    app.emit("questions:links-available", ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn send_question_notification(
    state: State<'_, AppState>,
    base_url: String,
    account: String,
    target_id: String,
    input: question_links::QuestionNotification,
) -> Result<(), String> {
    let payload = question_links::card_payload(&base_url, &account, &target_id, &input)?;
    if !state.store.claim_question_notification(&input.locator.notification_key())? {
        return Ok(());
    }
    state.local_connector.send_question(&base_url, payload).await
}

#[tauri::command]
async fn pending_user_input(
    state: State<'_, AppState>,
    thread_id: String,
    turn_id: String,
    request_id: String,
) -> Result<Option<Value>, String> {
    state.app_server.pending_user_input(&thread_id, &turn_id, &request_id).await
}

#[tauri::command]
fn jev_status(state: State<'_, AppState>) -> Result<jev::JevStatus, String> {
    state
        .jev
        .status(&store::harness_data_dir()?.join("secrets"))
}

#[tauri::command]
async fn jev_evaluate(
    state: State<'_, AppState>,
    input: jev::JevRequest,
) -> Result<jev::JevResponse, String> {
    state
        .jev
        .evaluate(&store::harness_data_dir()?.join("secrets"), input)
        .await
}

#[tauri::command]
async fn codex_radar_model_table(state: State<'_, AppState>, force: Option<bool>) -> Result<RadarModelTable, String> {
    state.codex_radar.model_table(force.unwrap_or(false)).await
}

#[tauri::command]
fn usage_cached_snapshot(
    state: State<'_, AppState>,
    since: String,
    until: String,
) -> Result<Option<usage::UsageSnapshot>, String> {
    let key = usage::cache_key(&since, &until)?;
    Ok(state
        .store
        .get_usage_snapshot(&key)?
        .and_then(|raw| serde_json::from_str(&raw).ok()))
}

#[tauri::command]
async fn usage_refresh_snapshot(
    state: State<'_, AppState>,
    since: String,
    until: String,
) -> Result<usage::UsageSnapshot, String> {
    let key = usage::cache_key(&since, &until)?;
    let _refresh = state.usage_refresh.lock().await;
    if let Some(cached) = state
        .store
        .get_usage_snapshot(&key)?
        .and_then(|raw| serde_json::from_str::<usage::UsageSnapshot>(&raw).ok())
        .filter(|snapshot| current_time_millis().saturating_sub(snapshot.fetched_at) < 30_000)
    {
        return Ok(cached);
    }
    let codex_home = app_server::resolved_codex_home()?;
    let snapshot = usage::collect(&state.app_server, codex_home, since, until).await?;
    let raw =
        serde_json::to_string(&snapshot).map_err(|error| format!("无法序列化用量快照: {error}"))?;
    state
        .store
        .set_usage_snapshot(&key, &raw, snapshot.fetched_at as i64)?;
    Ok(snapshot)
}

fn current_time_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[tauri::command]
async fn run_quick_command(
    command_id: String,
) -> Result<quick_command::QuickCommandResult, String> {
    quick_command::run(&command_id).await
}

#[tauri::command]
fn release_command_info(
    workspace_root: String,
    refresh: bool,
) -> Result<release_command::ReleaseCommandInfo, String> {
    release_command::info(&workspace_root, refresh)
}

#[tauri::command]
fn release_command_status(
    workspace_root: String,
) -> Result<Option<release_command::ReleaseStatus>, String> {
    release_command::status(&workspace_root)
}

#[tauri::command]
async fn start_release_command(
    state: State<'_, AppState>,
    workspace_root: String,
    version: String,
    base_sha: Option<String>,
) -> Result<release_command::ReleaseStatus, String> {
    let _guard = state.release_start.lock().await;
    release_command::start(&workspace_root, &version, base_sha.as_deref())
}

#[tauri::command]
fn dismiss_release_failure(
    workspace_root: String,
) -> Result<Option<release_command::ReleaseStatus>, String> {
    release_command::dismiss(&workspace_root)
}

#[tauri::command]
fn open_release_log(workspace_root: String, run_id: Option<String>) -> Result<(), String> {
    release_command::open_log(&workspace_root, run_id.as_deref())
}

#[tauri::command]
fn terminal_create(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    input: terminal::TerminalCreateInput,
) -> Result<terminal::TerminalSessionInfo, String> {
    state.terminal.create(app, input)
}

#[tauri::command]
fn terminal_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    state.terminal.write(&session_id, &data)
}

#[tauri::command]
fn terminal_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.terminal.resize(&session_id, cols, rows)
}

#[tauri::command]
fn terminal_close(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.terminal.close(&session_id)
}

#[tauri::command]
fn terminal_open_iterm(cwd: String) -> Result<(), String> {
    terminal::open_iterm(&cwd)
}

#[tauri::command]
fn open_workspace_app(app_id: String, cwd: String) -> Result<(), String> {
    app_launcher::open(&app_id, &cwd)
}

#[tauri::command]
fn open_workspace_path(
    app_id: String,
    cwd: String,
    path: String,
    line: Option<u32>,
) -> Result<(), String> {
    app_launcher::open_path(&app_id, &cwd, &path, line)
}

#[tauri::command]
async fn request_system_notification_permission(
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let result = system_notification::request_permission().await;
    match &result {
        Ok(granted) => state.diagnostics.record(
            if *granted { "info" } else { "warn" },
            "system-notification",
            if *granted {
                "permission.granted"
            } else {
                "permission.denied"
            },
            json!({}),
        ),
        Err(error) => state.diagnostics.record(
            "error",
            "system-notification",
            "permission.failed",
            json!({
                "errorCode": diagnostics::error_code(error),
                "reason": error,
            }),
        ),
    }
    result
}

#[tauri::command]
async fn dismiss_thread_system_notifications(thread_id: String) -> Result<(), String> {
    system_notification::dismiss_thread(thread_id).await
}

#[tauri::command]
async fn send_system_notification(
    state: State<'_, AppState>,
    input: system_notification::SystemNotificationInput,
) -> Result<(), String> {
    let thread_id = input.thread_id().to_string();
    let turn_id = input.turn_id().to_string();
    let result = system_notification::send(input).await;
    match &result {
        Ok(()) => state.diagnostics.record(
            "info",
            "system-notification",
            "delivery.scheduled",
            json!({ "threadId": thread_id, "turnId": turn_id }),
        ),
        Err(error) => state.diagnostics.record(
            "error",
            "system-notification",
            "delivery.failed",
            json!({
                "threadId": thread_id,
                "turnId": turn_id,
                "errorCode": diagnostics::error_code(error),
                "reason": error,
            }),
        ),
    }
    result
}

#[tauri::command]
async fn app_server_request(
    state: State<'_, AppState>,
    method: String,
    params: Value,
) -> Result<Value, String> {
    if matches!(method.as_str(), "turn/interrupt" | "thread/archive" | "thread/delete") {
        let _gate = state.async_waits.gate.lock().await;
        if let Some(thread) = params.get("threadId").and_then(Value::as_str) { state.async_waits.pause_thread(thread, method == "turn/interrupt")?; }
        if method == "turn/interrupt" {
            let parent = params["threadId"].as_str().ok_or("缺少会话 ID")?.to_owned();
            let turn = params["turnId"].as_str().ok_or("缺少轮次 ID")?.to_owned();
            let result = state.app_server.request(method, params).await?;
            if !relay_sessions::is_relay(&state.store, &parent)? { return Ok(result); }
            let children = state.async_waits.cancel_relay(&parent, &turn)?;
            drop(_gate);
            relay_sessions::stop_children(&state.app_server, &state.cloud_relay, children).await?;
            return Ok(result);
        }
        return state.app_server.request(method, params).await;
    }
    if method == "turn/steer" {
        let parent = params["threadId"].as_str().ok_or("缺少会话 ID")?.to_owned();
        let result = state.app_server.request(method, params).await?;
        if let Some(turn) = result["turnId"].as_str() {
            state.async_waits.wake_relay(&parent, Some(turn), false);
        }
        return Ok(result);
    }
    state.app_server.request(method, params).await
}

#[tauri::command]
async fn app_server_respond(
    state: State<'_, AppState>,
    id: Value,
    result: Value,
    thread_id: String,
    turn_id: Option<String>,
    method: String,
) -> Result<(), String> {
    state.app_server.respond(id, result, &thread_id, turn_id.as_deref(), &method).await
}

#[tauri::command]
async fn app_server_take_over(
    state: State<'_, AppState>,
    thread_id: String,
    expected_turn_id: String,
) -> Result<Value, String> {
    state.app_server.take_over(&thread_id, &expected_turn_id).await
}

#[tauri::command]
fn record_client_diagnostic(state: State<'_, AppState>, diagnostic: ClientDiagnostic) {
    let error_code = diagnostic.error_code.filter(|value| {
        matches!(
            value.as_str(),
            "no_rollout_found"
                | "timeout"
                | "connection_failed"
                | "permission_denied"
                | "request_failed"
                | "unhandled_error"
        )
    });
    state.diagnostics.record(
        &diagnostic.level,
        &diagnostic.area,
        &diagnostic.event,
        json!({
            "context": diagnostic.context,
            "method": diagnostic.method,
            "threadId": diagnostic.thread_id,
            "errorCode": error_code,
            "durationMs": diagnostic.duration_ms,
            "attemptId": diagnostic.attempt_id,
            "stage": diagnostic.stage,
            "generatorThreadId": diagnostic.generator_thread_id,
            "trigger": diagnostic.trigger,
            "model": diagnostic.model,
            "effort": diagnostic.effort,
            "reason": diagnostic.reason,
            "sourceChars": diagnostic.source_chars,
            "generatedChars": diagnostic.generated_chars,
            "accepted": diagnostic.accepted,
            "status": diagnostic.status,
        }),
    );
}

fn assistant_workspace_path(data_dir: &std::path::Path) -> std::path::PathBuf {
    data_dir.join("workspaces").join("assistant")
}

fn assistant_directory_at(data_dir: &std::path::Path) -> Result<String, String> {
    let path = assistant_workspace_path(data_dir);
    std::fs::create_dir_all(&path).map_err(|error| format!("无法创建助理目录：{error}"))?;
    path.canonicalize()
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| format!("无法解析助理目录：{error}"))
}

#[tauri::command]
fn assistant_workspace_directory() -> Result<String, String> {
    assistant_directory_at(&store::harness_data_dir()?)
}

#[tauri::command]
fn relay_parent_prompt_settings(state: State<'_, AppState>) -> Result<relay_sessions::ParentPromptSettings, String> {
    relay_sessions::parent_prompt_settings(&state.store)
}

#[tauri::command]
fn relay_save_parent_prompt(state: State<'_, AppState>, prompt: Option<String>) -> Result<relay_sessions::ParentPromptSettings, String> {
    relay_sessions::save_parent_prompt(&state.store, prompt.as_deref())
}

#[tauri::command]
fn relay_dispatch_prompt_settings(state: State<'_, AppState>) -> Result<relay_sessions::DispatchPromptSettings, String> {
    relay_sessions::dispatch_prompt_settings(&state.store)
}

#[tauri::command]
fn relay_save_dispatch_prompt(state: State<'_, AppState>, prompt: relay_sessions::DispatchPrompt) -> Result<relay_sessions::DispatchPromptSettings, String> {
    relay_sessions::save_dispatch_prompt(&state.store, prompt)
}

#[tauri::command]
fn relay_workspace_directory() -> Result<String, String> {
    relay_sessions::directory_at(&store::harness_data_dir()?)
}

#[tauri::command]
async fn retain_thread_cost(
    state: State<'_, AppState>,
    thread_id: String,
    native_usd_micros: Option<i64>,
    estimated_usd_micros: Option<i64>,
) -> Result<Option<store::ThreadCostSnapshot>, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.retain_thread_cost(&thread_id, native_usd_micros, estimated_usd_micros)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn relay_child_ids(state: State<'_, AppState>, thread_id: String) -> Result<Vec<String>, String> {
    Ok(relay_sessions::children(&state.store, &thread_id)?
        .into_iter()
        .map(|child| child.thread_id)
        .collect())
}

#[cfg(test)]
#[test]
fn assistant_uses_its_own_workspace() {
    let data = tempfile::tempdir().unwrap();
    let directory = assistant_directory_at(data.path()).unwrap();
    assert_eq!(
        std::path::PathBuf::from(directory),
        data.path().canonicalize().unwrap().join("workspaces/assistant")
    );
    assert!(!data.path().join("workspaces/general").exists());
}

#[tauri::command]
fn workspace_router_directory() -> Result<String, String> {
    workspace_router::directory_at(&store::harness_data_dir()?)
}

#[tauri::command]
fn workspace_router_general_directory() -> Result<String, String> {
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .ok_or_else(|| "找不到当前用户的 HOME 目录".to_string())?;
    workspace_router::general_directory_at(&home)
}

#[tauri::command]
async fn workspace_router_corrections(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.router_corrections()).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn workspace_router_feedback(state: State<'_, AppState>, offset: Option<usize>, limit: Option<usize>) -> Result<Value, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.router_feedback(offset.unwrap_or(0), limit.unwrap_or(20))).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn workspace_router_summaries(state: State<'_, AppState>, roots: Vec<String>) -> Result<Vec<store::RouterSummary>, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.router_summaries(&roots)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn workspace_router_summary_claim(state: State<'_, AppState>, root: String, checkout_root: String, check_now: Option<bool>) -> Result<Option<store::SummaryClaim>, String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.check_router_summary(&root, &checkout_root, router_now_ms(), check_now.unwrap_or(false))).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn workspace_router_summary_finish(state: State<'_, AppState>, root: String, lease: String, description: Option<String>) -> Result<(), String> {
    let store = state.store.clone();
    tauri::async_runtime::spawn_blocking(move || store.finish_router_summary(&root, &lease, description.as_deref(), router_now_ms())).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn workspace_router_build_prompt(input: workspace_router_context::PromptInput) -> Result<workspace_router_context::Prompt, String> {
    tauri::async_runtime::spawn_blocking(move || workspace_router_context::build_prompt(input)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn workspace_router_prepare_decision(input: workspace_router_context::PromptInput) -> Result<workspace_router_decision::DecisionPrompt, String> {
    tauri::async_runtime::spawn_blocking(move || workspace_router_decision::build_prompt(input)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn workspace_router_decision(input: workspace_router_context::PromptInput) -> Result<workspace_router_decision::DecisionResult, String> {
    workspace_router_decision::evaluate(input).await
}
fn router_now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

#[tauri::command]
async fn compass_has_key() -> Result<bool, String> {
    let path = store::harness_data_dir()?.join("secrets");
    tauri::async_runtime::spawn_blocking(move || compass::configured(&path))
        .await
        .map_err(|_| "无法读取 Compass 设置")?
}

#[tauri::command]
async fn compass_save_key(api_key: String) -> Result<(), String> {
    let path = store::harness_data_dir()?.join("secrets");
    tauri::async_runtime::spawn_blocking(move || compass::save_key(&path, &api_key))
        .await
        .map_err(|_| "无法保存 Compass API Key")?
}

#[tauri::command]
fn compass_save_model(state: State<'_, AppState>, model: String) -> Result<String, String> {
    let model = compass::validate_model(&model)?;
    state.store.set_app_state(compass::MODEL_KEY, model)?;
    Ok(model.to_owned())
}

#[tauri::command]
async fn input_correction(
    state: State<'_, AppState>,
    input: input_correction::Input,
    attempt_id: Option<String>,
    thread_id: Option<String>,
) -> Result<Vec<input_correction::Replacement>, String> {
    input_correction::correct(
        &store::harness_data_dir()?.join("secrets"),
        input,
        &state.diagnostics,
        attempt_id.as_deref(),
        thread_id.as_deref(),
    ).await
}

#[tauri::command]
async fn compass_probe(state: State<'_, AppState>, api: compass::Api) -> Result<(), String> {
    let model = state.store.get_app_state(compass::MODEL_KEY)?
        .ok_or("请先在设置中选择 Compass 模型")?;
    compass::complete(
        &store::harness_data_dir()?.join("secrets"),
        &model,
        api,
        "Reply with the single word OK.",
    )
    .await
    .map(|_| ())
}

#[tauri::command]
fn open_diagnostics_directory(state: State<'_, AppState>) -> Result<(), String> {
    state.diagnostics.reveal()
}

#[tauri::command]
fn runtime_versions() -> app_server::RuntimeVersions {
    app_server::runtime_versions()
}

#[tauri::command]
async fn codex_update_status(
    state: State<'_, AppState>,
    force: bool,
) -> Result<codex_update::CodexUpdateStatus, String> {
    let _guard = state.codex_update.lock().await;
    Ok(codex_update::status(&state.store, &state.diagnostics, force).await)
}

#[tauri::command]
async fn install_codex_update(
    state: State<'_, AppState>,
) -> Result<codex_update::CodexUpdateStatus, String> {
    let _guard = state.codex_update.lock().await;
    codex_update::install(
        &state.store,
        state.diagnostics.clone(),
        state.app_server.clone(),
    )
    .await
}

#[tauri::command]
async fn skip_codex_update(
    state: State<'_, AppState>,
    version: String,
) -> Result<codex_update::CodexUpdateStatus, String> {
    let _guard = state.codex_update.lock().await;
    codex_update::skip_version(&state.store, &state.diagnostics, &version)
}

#[tauri::command]
fn list_workspaces(state: State<'_, AppState>) -> Result<Vec<Workspace>, String> {
    state.store.list_workspaces()
}

#[tauri::command]
fn workspace_usage(state: State<'_, AppState>) -> Result<Vec<store::WorkspaceUsage>, String> {
    state.store.workspace_usage()
}

#[tauri::command]
fn register_workspace(state: State<'_, AppState>, path: String) -> Result<Workspace, String> {
    let mut workspace = git_workspace::resolve_workspace(&path)?;
    let stored = state
        .store
        .upsert_workspace(&workspace.root, &workspace.name)?;
    workspace.created_at = stored.created_at;
    workspace.last_opened_at = stored.last_opened_at;
    Ok(workspace)
}

#[tauri::command]
fn workspace_delivery_context(
    cwd: String,
) -> Result<git_workspace::WorkspaceDeliveryContext, String> {
    git_workspace::delivery_context(&cwd)
}

#[tauri::command]
fn git_changed_files(cwd: String) -> Result<String, String> {
    git_workspace::changed_files(&cwd)
}

#[tauri::command]
fn read_handover_template(file_name: String, default_content: String) -> Result<String, String> {
    handover_store::read_template(&file_name, &default_content)
}

#[tauri::command]
fn write_handover_template(file_name: String, content: String) -> Result<(), String> {
    handover_store::write("templates", &file_name, &content)
}

#[tauri::command]
fn write_handover_document(file_name: String, content: String) -> Result<(), String> {
    handover_store::write_document(&file_name, &content)
}

#[tauri::command]
fn read_handover_document(file_name: String) -> Result<String, String> {
    handover_store::read_document(&file_name)
}

/// 惰性开启项目文档库：首次使用时初始化，避免拖累启动路径（项目文档是可选能力）。
fn project_docs<'a>(
    state: &'a State<'a, AppState>,
) -> Result<std::sync::MutexGuard<'a, Option<Arc<project_doc_store::ProjectDocStore>>>, String> {
    let mut guard = state
        .project_docs
        .lock()
        .map_err(|_| "项目文档库锁不可用".to_string())?;
    if guard.is_none() {
        *guard = Some(Arc::new(project_doc_store::ProjectDocStore::open()?));
    }
    Ok(guard)
}

#[tauri::command]
fn project_doc_create(
    state: State<'_, AppState>,
    project_id: String,
    name: String,
) -> Result<project_doc_store::ProjectMeta, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().create_project(&project_id, &name)
}

#[tauri::command]
fn project_doc_list(state: State<'_, AppState>) -> Result<Vec<project_doc_store::ProjectMeta>, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().list_projects()
}

#[tauri::command]
fn project_doc_rename(state: State<'_, AppState>, project_id: String, name: String) -> Result<(), String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().rename_project(&project_id, &name)
}

#[tauri::command]
fn project_doc_set_short_name(state: State<'_, AppState>, project_id: String, short_name: String, only_if_empty: bool) -> Result<Option<String>, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().set_short_name(&project_id, &short_name, only_if_empty)
}

#[tauri::command]
fn project_doc_archive(state: State<'_, AppState>, project_id: String) -> Result<(), String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().archive_project(&project_id)
}

#[tauri::command]
fn project_doc_get(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<project_doc_store::ProjectMeta, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().get_project(&project_id)
}

#[tauri::command]
fn project_doc_bind_workspace(
    state: State<'_, AppState>,
    project_id: String,
    workspace_root: String,
) -> Result<(), String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().bind_workspace(&project_id, &workspace_root)
}

#[tauri::command]
fn project_doc_workspaces(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<String>, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().list_workspaces(&project_id)
}

#[tauri::command]
fn project_doc_read(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<project_doc_store::ProjectDocSnapshot, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().read_doc(&project_id)
}

#[tauri::command]
fn project_doc_versions(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<project_doc_store::ProjectVersion>, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().list_versions(&project_id)
}

#[tauri::command]
fn project_doc_write_section(
    state: State<'_, AppState>,
    project_id: String,
    section: String,
    base_seq: Option<i64>,
    content: String,
    updated_by: String,
    summary: String,
) -> Result<project_doc_store::WriteOutcome, String> {
    let guard = project_docs(&state)?;
    guard.as_ref().unwrap().write_section(
        &project_id,
        &section,
        base_seq,
        &content,
        &updated_by,
        &summary,
    )
}

/// 惰性开启提议队列（与项目文档库同一 project_docs.sqlite 文件）。
fn project_doc_proposals_queue<'a>(
    state: &'a State<'a, AppState>,
) -> Result<std::sync::MutexGuard<'a, Option<project_doc_proposals::ProposalQueue>>, String> {
    let mut guard = state
        .project_doc_proposals
        .lock()
        .map_err(|_| "提议队列锁不可用".to_string())?;
    if guard.is_none() {
        let db = store::harness_data_dir()?.join("projects").join("project_docs.sqlite");
        let connection = rusqlite::Connection::open(db).map_err(|e| format!("无法打开提议队列库: {e}"))?;
        *guard = Some(project_doc_proposals::ProposalQueue::open_at(connection)?);
    }
    Ok(guard)
}

#[tauri::command]
fn project_doc_thread_binding(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<Option<store::project_bindings::ThreadProjectBinding>, String> {
    state.store.project_thread_binding(&thread_id)
}

#[tauri::command]
fn project_onboarding_requests(state: State<'_, AppState>) -> Result<Vec<store::onboarding_requests::StoredOnboardingRequest>, String> {
    state.store.project_onboarding_requests()
}

#[tauri::command]
fn project_doc_pending_onboardings(state: State<'_, AppState>) -> Result<Vec<project_doc_store::SavedOnboarding>, String> {
    let saved = project_docs(&state)?.as_ref().unwrap().saved_onboardings()?;
    let mut pending = Vec::new();
    for card in saved {
        if state.store.get_app_state(&format!("projectOnboardingFinished:{}", card.request_id))?.is_none() { pending.push(card); }
    }
    Ok(pending)
}

#[tauri::command]
fn project_doc_commit_onboarding(state: State<'_, AppState>, input: project_doc_store::OnboardingCommit) -> Result<project_doc_store::OnboardingReceipt, String> {
    if let Some(binding) = state.store.project_thread_binding(&input.thread_id)? {
        let docs = project_docs(&state)?;
        let receipt = docs.as_ref().unwrap().onboarding_receipt(&input.request_id, &input.thread_id)?;
        if binding.project_id != input.project_id || receipt.is_none() { return Err("会话已加入项目，请刷新后重试".into()); }
    }
    project_docs(&state)?.as_ref().unwrap().commit_onboarding(&input)
}

#[tauri::command]
async fn project_doc_finish_onboarding(state: State<'_, AppState>, request_id: String, thread_id: String, workspace_root: String) -> Result<String, String> {
    if thread_id.starts_with("claude:") {
        let status = state.claude_runtime.request("session/status", json!({"sessionId":thread_id})).await?;
        if status["active"] == true || status["backgroundTaskCount"].as_u64().unwrap_or(0) > 0 {
            return Err("来源会话正在执行，请等待轮次结束".into());
        }
    } else {
        state.app_server.ensure_project_join_idle(&thread_id).await?;
    }
    let docs = project_docs(&state)?;
    let docs = docs.as_ref().unwrap();
    let receipt = docs.onboarding_receipt(&request_id, &thread_id)?.ok_or("项目文档尚未保存")?;
    docs.bind_workspace(&receipt.project_id, &workspace_root)?;
    state.store.change_project_thread_binding(&thread_id, store::project_bindings::BindingChange::Join(&receipt.project_id, &request_id))?;
    Ok(receipt.project_id)
}

#[tauri::command]
fn project_doc_bind_thread(
    state: State<'_, AppState>,
    thread_id: String,
    project_id: String,
) -> Result<(), String> {
    state.store.change_project_thread_binding(
        &thread_id,
        store::project_bindings::BindingChange::Bind(&project_id),
    )
}

#[tauri::command]
fn project_doc_lock_thread_binding(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<(), String> {
    state
        .store
        .change_project_thread_binding(&thread_id, store::project_bindings::BindingChange::Lock)
}

#[tauri::command]
fn project_doc_unbind_thread(state: State<'_, AppState>, thread_id: String) -> Result<(), String> {
    state
        .store
        .change_project_thread_binding(&thread_id, store::project_bindings::BindingChange::Unbind)
}

#[tauri::command]
fn project_doc_list_proposals(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<project_doc_proposals::DocProposal>, String> {
    let guard = project_doc_proposals_queue(&state)?;
    guard.as_ref().unwrap().list_pending(&project_id)
}

/// 确认一条受控区提议：读出来 → write_section（CAS 在 store 兜底）→ 成功后从队列移除。
#[tauri::command]
fn project_doc_approve_proposal(
    state: State<'_, AppState>,
    proposal_id: String,
) -> Result<project_doc_store::WriteOutcome, String> {
    let proposal = {
        let guard = project_doc_proposals_queue(&state)?;
        guard.as_ref().unwrap().get(&proposal_id)?
            .ok_or_else(|| "提议不存在或已被处理".to_string())?
    };
    let outcome = {
        let guard = project_docs(&state)?;
        guard.as_ref().unwrap().write_section(
            &proposal.project_id,
            &proposal.section,
            Some(proposal.base_seq),
            &proposal.content,
            &proposal.thread_id,
            "Agent 提议（经审批落盘）",
        )?
    };
    // 只有落盘成功才从队列移除；冲突保留在队列里，前端据此展示冲突卡并走差异/重写流程。
    if matches!(outcome, project_doc_store::WriteOutcome::Applied { .. }) {
        let guard = project_doc_proposals_queue(&state)?;
        guard.as_ref().unwrap().remove(&proposal_id)?;
    }
    Ok(outcome)
}

#[tauri::command]
fn project_doc_reject_proposal(
    state: State<'_, AppState>,
    proposal_id: String,
) -> Result<(), String> {
    let guard = project_doc_proposals_queue(&state)?;
    guard.as_ref().unwrap().remove(&proposal_id)
}

#[tauri::command]
fn project_doc_write_document(
    state: State<'_, AppState>,
    project_id: String,
    base_seq: Option<i64>,
    content: String,
    updated_by: String,
    summary: String,
) -> Result<project_doc_store::WriteOutcome, String> {
    let guard = project_docs(&state)?;
    guard
        .as_ref()
        .unwrap()
        .write_document(&project_id, base_seq, &content, &updated_by, &summary)
}

#[tauri::command]
async fn project_doc_mutate_entry(state: State<'_, AppState>, project_id: String, mutation: project_doc_store::EntryMutation) -> Result<project_doc_store::WriteOutcome, String> {
    let docs = project_docs(&state)?.as_ref().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || docs.mutate_entry(&project_id, &mutation, "user")).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn project_doc_measure(state: State<'_, AppState>, project_id: String) -> Result<project_doc_store::DocumentMeasure, String> {
    let docs = project_docs(&state)?.as_ref().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || docs.measure(&project_id)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_doc_begin_compaction(state: State<'_, AppState>, project_id: String) -> Result<project_doc_store::CompactionInput, String> {
    let docs = project_docs(&state)?.as_ref().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || docs.begin_compaction(&project_id)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_doc_complete_compaction(state: State<'_, AppState>, project_id: String, job_id: String, content: String) -> Result<project_doc_store::CompactionResult, String> {
    let docs = project_docs(&state)?.as_ref().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || docs.complete_compaction(&project_id, &job_id, &content)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_doc_cancel_compaction(state: State<'_, AppState>, project_id: String, job_id: String) -> Result<(), String> {
    let docs = project_docs(&state)?.as_ref().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || docs.cancel_compaction(&project_id, &job_id)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_doc_read_version(state: State<'_, AppState>, project_id: String, seq: i64) -> Result<String, String> {
    let docs = project_docs(&state)?.as_ref().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || docs.read_version(&project_id, seq)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_doc_restore_version(state: State<'_, AppState>, project_id: String, seq: i64, base_seq: i64) -> Result<project_doc_store::WriteOutcome, String> {
    let docs = project_docs(&state)?.as_ref().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || docs.restore_version(&project_id, seq, base_seq)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn create_agent_worktree(cwd: String, run_id: String) -> Result<String, String> {
    let data_dir = store::harness_data_dir()?;
    git_workspace::create_agent_worktree(&cwd, &run_id, &data_dir)
}

#[tauri::command]
fn remove_agent_worktree(cwd: String, run_id: String) -> Result<(), String> {
    let data_dir = store::harness_data_dir()?;
    git_workspace::remove_agent_worktree(&cwd, &run_id, &data_dir)
}

#[tauri::command]
async fn map_thread_workspaces(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<HashMap<String, Option<Workspace>>, String> {
    let cache = state.workspace_cache.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut cache = cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut mapped = HashMap::new();
        for path in paths {
            let workspace = cache
                .entry(path.clone())
                .or_insert_with(|| git_workspace::resolve_workspace(&path).ok())
                .clone();
            mapped.insert(path, workspace);
        }
        mapped
    })
    .await
    .map_err(|error| format!("工作区映射任务异常结束: {error}"))
}

#[tauri::command]
fn list_thread_states(state: State<'_, AppState>) -> Result<Vec<ThreadUiState>, String> {
    state.store.list_thread_states()
}

#[tauri::command]
fn set_thread_state(
    state: State<'_, AppState>,
    thread_id: String,
    last_read_at: Option<i64>,
    badge: Option<String>,
) -> Result<(), String> {
    state
        .store
        .set_thread_state(&thread_id, last_read_at, badge.as_deref())
}

#[tauri::command]
fn get_app_state(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    state.store.get_app_state(&key)
}

#[tauri::command]
fn set_app_state(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    state.store.set_app_state(&key, &value)
}

#[tauri::command]
fn list_composer_drafts(state: State<'_, AppState>) -> Result<Vec<ComposerDraftRecord>, String> {
    state.store.list_composer_drafts()
}

#[tauri::command]
fn upsert_composer_draft(
    state: State<'_, AppState>,
    input: ComposerDraftInput,
) -> Result<(), String> {
    state.store.upsert_composer_draft(&input)
}

#[tauri::command]
fn delete_composer_draft(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<(), String> {
    state.store.delete_composer_draft(&conversation_id)
}

#[tauri::command]
fn list_plugin_instances(state: State<'_, AppState>) -> Result<Vec<PluginInstance>, String> {
    state.store.list_plugin_instances()
}

#[tauri::command]
fn upsert_plugin_instance(
    state: State<'_, AppState>,
    input: PluginInstanceInput,
) -> Result<PluginInstance, String> {
    state.store.upsert_plugin_instance(&input)
}

#[tauri::command]
fn delete_plugin_instance(state: State<'_, AppState>, instance_id: String) -> Result<(), String> {
    state.store.delete_plugin_instance(&instance_id)
}

#[tauri::command]
fn get_plugin_state(
    state: State<'_, AppState>,
    instance_id: String,
    key: String,
) -> Result<Option<Value>, String> {
    state.store.get_plugin_state(&instance_id, &key)
}

#[tauri::command]
fn set_plugin_state(
    state: State<'_, AppState>,
    instance_id: String,
    key: String,
    value: Value,
) -> Result<(), String> {
    state.store.set_plugin_state(&instance_id, &key, &value)
}

#[tauri::command]
fn read_study_progress(state: State<'_, AppState>, cwd: String) -> Result<Option<String>, String> {
    let registered = state.store.list_workspaces()?.iter().any(|w| w.checkout_root == cwd);
    if !registered {
        return Err("学习目录不在已登记的工作区内".into());
    }
    harness_files::study_progress(std::path::Path::new(&cwd))
}

#[tauri::command]
fn list_harness_files(
    state: State<'_, AppState>,
    cwd: String,
    fallback_filenames: Vec<String>,
    max_bytes: usize,
    provider: Option<String>,
) -> Result<harness_files::HarnessFileTree, String> {
    let codex_home = app_server::resolved_codex_home()?;
    let mut tree = harness_files::list_for_provider(
        &cwd,
        &codex_home,
        &fallback_filenames,
        max_bytes,
        provider.as_deref().unwrap_or("codex"),
    )?;
    tree.roots.push(state.store.memory_files_node()?);
    Ok(tree)
}

#[tauri::command]
fn read_harness_file(
    state: State<'_, AppState>,
    cwd: String,
    path: String,
    fallback_filenames: Vec<String>,
    provider: Option<String>,
) -> Result<String, String> {
    if state.store.is_memory_file_path(&path) {
        return state.store.memory_read_file(&path);
    }
    let codex_home = app_server::resolved_codex_home()?;
    harness_files::read_for_provider(
        &cwd,
        &codex_home,
        &path,
        &fallback_filenames,
        provider.as_deref().unwrap_or("codex"),
    )
}

#[tauri::command]
fn write_harness_file(
    state: State<'_, AppState>,
    expected_content: Option<String>,
    cwd: String,
    path: String,
    content: String,
    fallback_filenames: Vec<String>,
    provider: Option<String>,
) -> Result<(), String> {
    if state.store.is_memory_file_path(&path) {
        return state.store.memory_write_file(&path, &content, expected_content.as_deref());
    }
    let codex_home = app_server::resolved_codex_home()?;
    harness_files::write_for_provider(
        &cwd,
        &codex_home,
        &path,
        &content,
        &fallback_filenames,
        provider.as_deref().unwrap_or("codex"),
        expected_content.as_deref(),
    )
}

#[tauri::command]
fn create_harness_directory(
    cwd: String,
    path: String,
    fallback_filenames: Vec<String>,
    provider: Option<String>,
) -> Result<(), String> {
    let codex_home = app_server::resolved_codex_home()?;
    harness_files::create_directory_for_provider(
        &cwd,
        &codex_home,
        &path,
        &fallback_filenames,
        provider.as_deref().unwrap_or("codex"),
    )
}

#[tauri::command]
fn rename_harness_path(
    cwd: String,
    path: String,
    next_path: String,
    fallback_filenames: Vec<String>,
    provider: Option<String>,
) -> Result<(), String> {
    let codex_home = app_server::resolved_codex_home()?;
    harness_files::rename_for_provider(
        &cwd,
        &codex_home,
        &path,
        &next_path,
        &fallback_filenames,
        provider.as_deref().unwrap_or("codex"),
    )
}

#[tauri::command]
fn remove_harness_path(
    cwd: String,
    path: String,
    fallback_filenames: Vec<String>,
    provider: Option<String>,
) -> Result<(), String> {
    let codex_home = app_server::resolved_codex_home()?;
    harness_files::remove_for_provider(
        &cwd,
        &codex_home,
        &path,
        &fallback_filenames,
        provider.as_deref().unwrap_or("codex"),
    )
}

#[tauri::command]
fn list_plugin_runs(state: State<'_, AppState>) -> Result<Vec<PluginRun>, String> {
    state.store.list_plugin_runs()
}

#[tauri::command]
fn upsert_plugin_run(
    state: State<'_, AppState>,
    input: PluginRunInput,
) -> Result<PluginRun, String> {
    state.store.upsert_plugin_run(&input)
}

#[tauri::command]
async fn codex_analytics_snapshot(
    state: State<'_, AppState>,
    query: AnalyticsQuery,
) -> Result<AnalyticsSnapshot, String> {
    let analytics = state.codex_analytics.clone();
    tauri::async_runtime::spawn_blocking(move || analytics.snapshot(&query))
        .await
        .map_err(|error| format!("等待 Codex 分析查询失败: {error}"))?
}

#[tauri::command]
async fn codex_analytics_refresh_metadata(state: State<'_, AppState>) -> Result<u64, String> {
    use futures_util::{stream, StreamExt};
    let _refresh = state.codex_analytics.metadata_refresh.lock().await;
    let analytics = state.codex_analytics.clone();
    let ids = tauri::async_runtime::spawn_blocking(move || analytics.metadata_candidates())
        .await
        .map_err(|e| e.to_string())??;
    let server = &state.app_server;
    let values = stream::iter(ids)
        .map(|id| async move {
            let info = server.analytics_thread_info(&id).await.ok();
            (id, info)
        })
        .buffer_unordered(4)
        .collect::<Vec<_>>()
        .await;
    let analytics = state.codex_analytics.clone();
    tauri::async_runtime::spawn_blocking(move || analytics.save_metadata(values))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn codex_analytics_thread_usage(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<Option<codex_analytics::ThreadUsage>, String> {
    state.app_server.analytics_thread_usage(&thread_id).await
}

#[tauri::command]
async fn codex_analytics_costs(
    state: State<'_, AppState>,
    query: AnalyticsQuery,
) -> Result<codex_analytics::AnalyticsCosts, String> {
    use codex_analytics::{matching_costs, AnalyticsCosts, ModelCost};
    use futures_util::{stream, StreamExt};
    let since = query.since;
    let until = query.until;
    let analytics = state.codex_analytics.clone();
    let candidates =
        tauri::async_runtime::spawn_blocking(move || analytics.cost_candidates(&query))
            .await
            .map_err(|e| e.to_string())??;
    if candidates.is_empty() {
        return Ok(AnalyticsCosts::unavailable("所选时间范围暂无用量"));
    }
    let server = &state.app_server;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let results = stream::iter(candidates)
        .map(|(id, expected)| async move {
                let info = server.analytics_thread_info(&id).await.ok()?;
                if info.created_at < since || until < now {
                    return None;
                }
                let usage = server.analytics_thread_usage(&id).await.ok()??;
                matching_costs(&expected, &info, usage, since, until, now)
        })
        .buffer_unordered(4)
        .collect::<Vec<_>>()
        .await;
    let mut totals: std::collections::BTreeMap<Option<String>, f64> = Default::default();
    for result in results {
        let Some(rows) = result else {
            return Ok(AnalyticsCosts::unavailable(
                "官方累计估算暂不可用，或无法与所选日期及 Token 范围核对一致",
            ));
        };
        for row in rows {
            *totals.entry(row.model).or_default() += row.credits;
        }
    }
    Ok(AnalyticsCosts {
        models: totals
            .into_iter()
            .map(|(model, credits)| ModelCost { model, credits })
            .collect(),
        message: None,
    })
}

#[tauri::command]
fn codex_analytics_configure(
    state: State<'_, AppState>,
    mode: String,
) -> Result<AnalyticsCounterStatus, String> {
    state.codex_analytics.configure(&mode)
}

pub fn run() {
    let store = HarnessStore::open().expect("无法初始化 Codex Harness 本地状态库");
    let api_workbench =
        api_workbench::ApiWorkbenchStore::open().expect("Unable to initialize API Workbench");
    let diagnostics = Arc::new(DiagnosticLog::open().expect("无法初始化 Codex Harness 诊断日志"));
    let analytics_root = store::harness_data_dir().expect("无法定位 Codex Harness 数据目录");
    let analytics = CodexAnalytics::open(&analytics_root).unwrap_or_else(|_| {
        diagnostics.record(
            "error",
            "codex-analytics",
            "collector.disabled",
            json!({ "errorCode": "initialization_failed" }),
        );
        CodexAnalytics::disabled(analytics_root.join("state.sqlite"))
    });
    diagnostics.record(
        "info",
        "runtime",
        "application.started",
        json!({ "harnessVersion": env!("CARGO_PKG_VERSION") }),
    );
    let application = tauri::Builder::default()
        .manage(desktop_assistant::DesktopAssistant::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            system_notification::install(app.handle());
            let store = Arc::new(store);
            let ownership = Arc::new(turn_ownership::TurnOwnership::new(store.clone())?);
            let relay_ownership = ownership.clone();
            let docs = Arc::new(project_doc_store::ProjectDocStore::open()?);
            let dir = store::harness_data_dir()?;
            let connection = rusqlite::Connection::open(dir.join("projects/project_docs.sqlite"))?;
            let proposals = Arc::new(project_doc_proposals::ProposalQueue::open_at(connection)?);
            let project_tools = Arc::new(project_tools::ProjectTools::new(
                store.clone(), docs.clone(), proposals.clone(), ownership.clone(),
            ));
            let manager = Arc::new(AppServerManager::new(
                app.handle().clone(),
                diagnostics.clone(),
                analytics.clone(),
                ownership,
                crate::runtime_skill::RuntimeSkill::new(store.clone()),
                project_tools.clone(),
                store.clone(),
                app_server::history_response_limit(
                    store.get_app_state("conversationHistoryPreferences")?.as_deref(),
                ),
            ));
            let claude_runtime = Arc::new(ClaudeRuntime::new(
                manager.clone(),
                app.handle().clone(),
                diagnostics.clone(),
                project_tools,
                store.clone(),
            ));
            let terminal = Arc::new(terminal::TerminalManager::new(diagnostics.clone()));
            let management_app = app.handle().clone();
            let management = Arc::new(management::Management::new(Arc::new(move |request| {
                management_app.emit("management:request", request).map_err(|e| e.to_string())
            }))?);
            // A required local capability: fail setup visibly instead of silently
            // leaving the CLI pointed at a previous process's endpoint.
            let project_doc_server = tauri::async_runtime::block_on(async {
                project_doc_server::serve(&dir, Some(management.clone())).await
            }).map_err(|error: String| {
                diagnostics.record("error", "project-doc", "server.start_failed",
                    json!({ "errorCode": "initialization_failed" }));
                std::io::Error::other(format!("无法启动项目文档服务: {error}"))
            })?;
            let superbot = Arc::new(superbot::SuperbotClient::new()?);
            let home = std::env::var_os("HOME").ok_or("无法定位用户目录")?;
            let cloud_relay = Arc::new(relay_superbot::CloudRelay::new(
                superbot.clone(), std::path::PathBuf::from(home).join(".multica/config.json"),
                store.clone(), diagnostics.clone(),
            ));
            let async_waits = async_waits::AsyncWaits::new(
                store::harness_data_dir()?.join("async-waits"), store.clone(),
                manager.clone(), claude_runtime.clone(), cloud_relay.clone(), app.handle().clone(),
            )?;
            let relay_dir = relay_sessions::directory_at(&store::harness_data_dir()?)
                .ok()
                .map(std::path::PathBuf::from);
            app.manage(Arc::new(relay_sessions::RelaySessions::new(
                store.clone(), manager.clone(), async_waits.clone(), relay_ownership, relay_dir,
                management.clone(), cloud_relay.clone(),
            )));
            app.manage(AppState {
                app_server: manager,
                async_waits: async_waits.clone(),
                claude_runtime,
                superbot,
                cloud_relay,
                diagnostics: diagnostics.clone(),
                local_connector: LocalConnector::new(),
                question_links: question_links::QuestionLinkInbox::default(),
                codex_radar: CodexRadarClient::new(diagnostics.clone()),
                jev: jev::JevClient::new()?,
                codex_analytics: analytics,
                store,
                desktop_pet_activity: Mutex::default(),
                desktop_pet_layout: Mutex::default(),
                desktop_pet_hit_bounds: Mutex::default(),
                desktop_pet_window: tokio::sync::Mutex::new(()),
                project_docs: Mutex::new(None),
                project_doc_proposals: Mutex::new(None),
                project_doc_server: Mutex::new(Some(project_doc_server)),
                management,
                terminal,
                api_workbench,
                codex_update: tokio::sync::Mutex::new(()),
                release_start: tokio::sync::Mutex::new(()),
                usage_refresh: tokio::sync::Mutex::new(()),
                workspace_cache: Arc::new(Mutex::new(HashMap::new())),
            });
            async_waits.spawn();
            Ok(())
        })
        .on_window_event(desktop_pet::handle_window_event);
    let invoke: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
            desktop_pet::desktop_pet_catalog,
            desktop_pet::desktop_pet_download_hd,
            desktop_pet::desktop_pet_movie,
            desktop_pet::desktop_pet_set_scale,
            desktop_pet::desktop_pet_import,
            desktop_pet::desktop_pet_select,
            desktop_pet::desktop_pet_asset,
            desktop_pet::desktop_pet_snapshot,
            desktop_pet::desktop_pet_publish,
            desktop_pet::desktop_pet_open,
            desktop_pet::desktop_pet_menu,
            desktop_pet::desktop_pet_drag,
            desktop_pet::desktop_pet_set_hit_bounds,
            desktop_pet::desktop_pet_set_layout,
            desktop_assistant::desktop_assistant_request,
            desktop_assistant::desktop_assistant_reply,
            desktop_assistant::desktop_assistant_state,
            desktop_assistant::desktop_assistant_hide,
            desktop_pet::desktop_pet_visibility,
            superbot_request,
            superbot_references::superbot_message_reference,
            relay_superbot_action,
            async_wait_list,
            async_wait_create,
            async_wait_review,
            async_wait_stage_draft,
            async_wait_action,
            management_ready,
            management_respond,
            team_read_document,
            team_write_document,
            memory_domain_settings,
            memory_create_domain,
            memory_delete_domain,
            memory_set_domain_binding,
            memory_catalog,
            memory_save,
            app_server_request,
            app_server_respond,
            app_server_take_over,
            claude_runtime_status,
            claude_runtime_request,
            list_claude_sessions,
            upsert_claude_session,
            set_claude_session_archived,
            discard_claude_session_draft,
            record_client_diagnostic,
            workspace_router_directory,
            assistant_workspace_directory,
            workspace_router_general_directory,
            relay_parent_prompt_settings,
            relay_save_parent_prompt,
            relay_dispatch_prompt_settings,
            relay_save_dispatch_prompt,
            relay_workspace_directory,
            relay_child_ids,
            retain_thread_cost,
            workspace_router_summaries,
            workspace_router_corrections,
            workspace_router_feedback,
            workspace_router_summary_claim,
            workspace_router_summary_finish,
            workspace_router_build_prompt,
            workspace_router_prepare_decision,
            workspace_router_decision,
            compass_has_key,
            compass_save_key,
            compass_save_model,
            compass_probe,
            input_correction,
            open_diagnostics_directory,
            runtime_versions,
            codex_update_status,
            install_codex_update,
            skip_codex_update,
            list_workspaces,
            workspace_usage,
            register_workspace,
            workspace_delivery_context,
            git_changed_files,
            read_handover_template,
            write_handover_template,
            write_handover_document,
            read_handover_document,
            project_doc_thread_binding,
            project_doc_commit_onboarding,
            project_doc_pending_onboardings,
            project_onboarding_requests,
            project_doc_finish_onboarding,
            project_doc_bind_thread,
            project_doc_lock_thread_binding,
            project_doc_unbind_thread,
            project_doc_create,
            project_doc_list,
            project_doc_rename,
            project_doc_set_short_name,
            project_doc_archive,
            project_doc_get,
            project_doc_bind_workspace,
            project_doc_workspaces,
            project_doc_read,
            project_doc_versions,
            project_doc_write_section,
            project_doc_write_document,
            project_doc_measure,
            project_doc_mutate_entry,
            project_doc_begin_compaction,
            project_doc_complete_compaction,
            project_doc_cancel_compaction,
            project_doc_read_version,
            project_doc_restore_version,
            project_doc_list_proposals,
            project_doc_approve_proposal,
            project_doc_reject_proposal,
            create_agent_worktree,
            remove_agent_worktree,
            map_thread_workspaces,
            list_thread_states,
            set_thread_state,
            get_app_state,
            set_app_state,
            list_composer_drafts,
            upsert_composer_draft,
            delete_composer_draft,
            list_plugin_instances,
            upsert_plugin_instance,
            delete_plugin_instance,
            get_plugin_state,
            set_plugin_state,
            read_study_progress,
            list_harness_files,
            read_harness_file,
            write_harness_file,
            create_harness_directory,
            rename_harness_path,
            remove_harness_path,
            list_plugin_runs,
            upsert_plugin_run,
            drain_question_links,
            open_session_link,
            send_question_notification,
            pending_user_input,
            seatalk_remote_call,
            seatalk_title_context,
            local_connector_health,
            local_connector_list_messages,
            local_connector_send_message,
            codex_radar_model_table,
            jira::jira_summaries,
            jev_status,
            jev_evaluate,
            usage_cached_snapshot,
            usage_refresh_snapshot,
            codex_analytics_snapshot,
            codex_analytics_configure,
            codex_analytics_refresh_metadata,
            codex_analytics_thread_usage,
            codex_analytics_costs,
            run_quick_command,
            release_command_info,
            release_command_status,
            start_release_command,
            dismiss_release_failure,
            open_release_log,
            terminal_create,
            terminal_write,
            terminal_resize,
            terminal_close,
            terminal_open_iterm,
            open_workspace_app,
            open_workspace_path,
            request_system_notification_permission,
            send_system_notification,
            dismiss_thread_system_notifications,
            api_workbench_load,
            api_workbench_save,
            api_workbench_send,
            api_workbench_read_import_file,
            paste_composer_image,
            validate_composer_image,
            read_markdown_image,
        ];
    application
        .invoke_handler(move |request| {
            let webview = request.message.webview();
            let command = request.message.command();
            if (webview.label() == desktop_pet::LABEL && !desktop_pet::allows_command(command))
                || (webview.label() == desktop_assistant::LABEL && !desktop_assistant::allows_command(command)) {
                request.resolver.reject("此命令在宠物窗口不可用。");
                return true;
            }
            invoke(request)
        })
        .build(tauri::generate_context!())
        .expect("运行 Codex Harness 时出错")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                for url in urls {
                    if app.state::<AppState>().question_links.push(url.as_str()) {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                        let _ = app.emit("questions:links-available", ());
                    }
                }
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                desktop_pet::reopen_main(app);
            }
            if matches!(event, tauri::RunEvent::Exit) {
                if let Ok(mut server) = app.state::<AppState>().project_doc_server.lock() {
                    server.take();
                }
            }
        });
}
