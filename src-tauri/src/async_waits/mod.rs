//! Durable one-shot waits. The native scheduler owns polling; no model runs until ready.
mod label;
mod relay;
mod store;
mod target;
use crate::{
    app_server::{AppServerManager, WaitThreadState},
    claude_runtime::ClaudeRuntime,
    store::HarnessStore,
};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use serde_json::json;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use store::WaitStore;
pub use store::{CreateWait, WaitTask};
pub use target::Target;
use tauri::{Emitter, Listener};
use tokio::{io::AsyncReadExt, process::Command};

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    status: String,
    summary: String,
}
fn observation(bytes: &[u8]) -> Result<Observation, String> {
    if bytes.len() > 8192 {
        return Err("检查输出超过8KiB".into());
    }
    let result: Observation = serde_json::from_slice(bytes)
        .map_err(|_| "检查脚本必须输出单个 JSON 对象，包含 status 和 summary".to_string())?;
    if !matches!(
        result.status.as_str(),
        "waiting" | "ready" | "needsAttention" | "failed"
    ) || result.summary.len() > 4000
        || result.summary.trim().is_empty()
    {
        return Err("检查结果状态或摘要无效".into());
    }
    Ok(result)
}
// Kill the entire checker group on timeout/cancellation, including spawned CLI children.
struct ProcessGroup(u32);
impl Drop for ProcessGroup {
    fn drop(&mut self) {
        unsafe {
            libc::kill(-(self.0 as i32), libc::SIGKILL);
        }
    }
}
async fn check(script: &Path, cwd: &str) -> Result<Observation, String> {
    check_with_timeout(script, cwd, Duration::from_secs(30)).await
}
async fn check_with_timeout(
    script: &Path,
    cwd: &str,
    timeout: Duration,
) -> Result<Observation, String> {
    use std::os::unix::process::CommandExt;
    let python = [
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
    ]
    .into_iter()
    .find(|p| Path::new(p).is_file())
    .ok_or("未找到 Python 3")?;
    let mut command = Command::new(python);
    command
        .arg("-I")
        .arg(script)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    command.as_std_mut().process_group(0);
    let mut child = command
        .spawn()
        .map_err(|_| "无法启动检查脚本，请检查工作目录和 Python".to_string())?;
    let _group = ProcessGroup(child.id().ok_or("无法取得检查进程")?);
    let output = child.stdout.take().ok_or("无法读取检查结果")?;
    let result = tokio::time::timeout(timeout, async {
        let mut bytes = Vec::new();
        output
            .take(8193)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| "无法读取检查结果")?;
        if bytes.len() > 8192 {
            return Err("检查输出超过8KiB".into());
        }
        let status = child.wait().await.map_err(|_| "无法取得检查进程结果")?;
        if !status.success() {
            return Err("检查脚本退出失败；请检查脚本或登录态".into());
        }
        observation(&bytes)
    })
    .await
    .map_err(|_| "检查超过30秒，已停止".to_string())?;
    result
}
// Built-ins always execute the current app-owned implementation, never an Agent
// supplied file. Upgrades can update adapters without invalidating waiting targets.
async fn check_builtin(target: &Target, cwd: &str) -> Result<Observation, String> {
    use std::io::Write;
    let mut script = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    script
        .write_all(&target.script()?)
        .map_err(|e| e.to_string())?;
    check(script.path(), cwd).await
}
fn apply_observation(task: &mut WaitTask, result: Result<Observation, String>, at: u64) {
    task.last_checked_at = Some(at);
    task.updated_at = at;
    match result {
        Ok(result) => {
            task.failures = 0;
            task.last_observation = Some(result.summary.clone());
            task.summary = result.summary;
            task.status = match result.status.as_str() {
                "ready" => "ready",
                "needsAttention" | "failed" => "paused",
                _ => "waiting",
            }
            .into();
            task.next_check_at = at + 300;
        }
        Err(error) => {
            task.failures = task.failures.saturating_add(1);
            task.summary = error;
            task.status = if task.failures >= 5 {
                "paused"
            } else {
                "waiting"
            }
            .into();
            task.next_check_at = at + (60 * 2u64.pow(task.failures.min(6))).min(1800);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitSnapshot {
    pub data: Vec<WaitTask>,
    pub scheduler_error: Option<String>,
}

#[derive(Deserialize)]
struct PauseEvent {
    method: String,
    params: PauseParams,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PauseParams {
    #[serde(alias = "sessionId")]
    thread_id: Option<String>,
    turn: Option<PauseTurn>,
    turn_id: Option<String>,
}
#[derive(Deserialize)]
struct PauseTurn {
    id: Option<String>,
    status: Option<String>,
}
impl PauseEvent {
    fn pause(self) -> Option<(String, bool)> {
        let interrupted = match self.method.as_str() {
            "thread/archived" | "thread/deleted" => false,
            "turn/interrupted" => true,
            "turn/completed" if self.params.turn?.status.as_deref() == Some("interrupted") => true,
            _ => return None,
        };
        Some((self.params.thread_id?, interrupted))
    }
}

#[cfg(test)]
fn pause_event_thread(payload: &str) -> Option<(String, bool)> {
    serde_json::from_str::<PauseEvent>(payload).ok()?.pause()
}

type SettingsReader = Arc<dyn Fn(&str) -> Result<Option<String>, String> + Send + Sync>;
type Changed = Arc<dyn Fn() + Send + Sync>;
trait WaitTransport: Send + Sync {
    fn handoff(&self, _thread: &str, _turn: &str, _revision: u64) -> Result<Option<(String, String)>, String> {
        Ok(None)
    }
    fn cwd<'a>(
        &'a self,
        thread: &'a str,
    ) -> futures_util::future::BoxFuture<'a, Result<String, String>>;
    fn prepare<'a>(
        &'a self,
        thread: &'a str,
        preferences: Option<&'a str>,
    ) -> futures_util::future::BoxFuture<'a, Result<WaitThreadState, String>>;
    fn start<'a>(
        &'a self,
        thread: &'a str,
        id: &'a str,
        message: &'a str,
        context: Value,
    ) -> futures_util::future::BoxFuture<'a, Result<Option<String>, String>>;
    fn turn_report<'a>(
        &'a self,
        thread: &'a str,
        turn: &'a str,
    ) -> futures_util::future::BoxFuture<'a, Result<Option<crate::relay_sessions::TurnReport>, String>>;
}
struct ProviderWaitTransport {
    codex: Arc<AppServerManager>,
    cloud: Arc<crate::relay_superbot::CloudRelay>,
    claude: Arc<ClaudeRuntime>,
    store: Arc<HarnessStore>,
}

impl WaitTransport for ProviderWaitTransport {
    fn handoff(&self, thread: &str, turn: &str, revision: u64) -> Result<Option<(String, String)>, String> {
        Ok(self.cloud.receipt(thread)?
            .filter(|r| r.turn_id == turn && r.handoff_revision == Some(revision))
            .and_then(|r| r.successor_thread_id.zip(r.successor_turn_id)))
    }
    fn cwd<'a>(
        &'a self,
        thread: &'a str,
    ) -> futures_util::future::BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            if thread.starts_with("claude:") {
                return self.store.claude_session(thread)?
                    .filter(|session| !session.archived)
                    .map(|session| session.cwd)
                    .ok_or("Claude 会话已归档或不存在".into());
            }
            self.codex.wait_thread_cwd(thread).await
        })
    }
    fn prepare<'a>(
        &'a self,
        thread: &'a str,
        preferences: Option<&'a str>,
    ) -> futures_util::future::BoxFuture<'a, Result<WaitThreadState, String>> {
        if thread.starts_with("claude:") {
            Box::pin(self.claude.prepare_wait_continuation(thread))
        } else {
            Box::pin(self.codex.prepare_wait_continuation(thread, preferences))
        }
    }
    fn start<'a>(
        &'a self,
        thread: &'a str,
        id: &'a str,
        message: &'a str,
        context: Value,
    ) -> futures_util::future::BoxFuture<'a, Result<Option<String>, String>> {
        if thread.starts_with("claude:") {
            Box::pin(self.claude.start_wait_continuation(thread, id, message, context))
        } else {
            Box::pin(async move {
                self.codex.start_wait_continuation(thread, id, message, context).await.map(Some)
            })
        }
    }
    fn turn_report<'a>(
        &'a self,
        thread: &'a str,
        turn: &'a str,
    ) -> futures_util::future::BoxFuture<'a, Result<Option<crate::relay_sessions::TurnReport>, String>> {
        Box::pin(async move {
            let report = if thread.starts_with(crate::relay_superbot::PREFIX) {
                self.cloud.report(&self.codex, thread, turn).await?
            } else {
                crate::relay_sessions::finished_turn(&self.codex, thread, turn).await?
            };
            if let Some(result) = &report {
                let chars = result.reply.trim().chars().count();
                self.codex.diagnostics.record("info", "relay", "report.ready", serde_json::json!({
                    "child": thread, "childTurn": turn, "replyChars": chars,
                    "clipped": chars > crate::relay_sessions::CALLBACK_REPLY_CHARS,
                }));
            }
            Ok(report)
        })
    }
}

pub struct AsyncWaits {
    relay_signals: relay::RelaySignals,
    check_sessions: tokio::sync::Notify,
    store: WaitStore,
    settings: SettingsReader,
    server: Arc<dyn WaitTransport>,
    changed: Changed,
    error: std::sync::Mutex<Option<String>>,
    // Stop/archive and dispatch serialize within this instance, including their RPCs.
    pub gate: tokio::sync::Mutex<()>,
}
impl AsyncWaits {
    pub fn new(
        root: PathBuf,
        harness_store: Arc<HarnessStore>,
        server: Arc<AppServerManager>,
        claude: Arc<ClaudeRuntime>,
        cloud: Arc<crate::relay_superbot::CloudRelay>,
        app: tauri::AppHandle,
    ) -> Result<Arc<Self>, String> {
        let events = app.clone();
        let server = Arc::new(ProviderWaitTransport { codex: server, cloud, claude, store: harness_store.clone() });
        let this = Arc::new(Self {
            store: WaitStore::open(root)?,
            settings: Arc::new(move |thread| {
                harness_store.get_app_state(&format!("threadPermissions.v1:{thread}"))
            }),
            server,
            changed: Arc::new(move || {
                let _ = app.emit("async-waits:changed", ());
            }),
            error: std::sync::Mutex::new(None),
            relay_signals: Default::default(),
            check_sessions: Default::default(),
            gate: tokio::sync::Mutex::new(()),
        });
        for channel in ["app-server:event", "claude:event"] {
            let weak = Arc::downgrade(&this);
            events.listen(channel, move |event| {
                let Some(this) = weak.upgrade() else { return };
                let Ok(end) = serde_json::from_str::<PauseEvent>(event.payload()) else { return };
                let Some(thread) = end.params.thread_id.as_deref() else { return };
                if matches!(end.method.as_str(), "turn/completed" | "turn/failed" | "turn/interrupted") {
                    if let Some(turn) = end.params.turn_id.as_deref().or_else(|| end.params.turn.as_ref()?.id.as_deref()) {
                        this.wake_relay(thread, Some(turn), true);
                    }
                    if this.store.nudge_sessions(thread, now()).unwrap_or(false) {
                        this.check_sessions.notify_one();
                        this.changed();
                    }
                }
                if let Some((thread, interrupted)) = end.pause() {
                    tauri::async_runtime::spawn(async move {
                        let _gate = this.gate.lock().await;
                        if this.pause_thread(&thread, interrupted).is_err() {
                            if let Ok(mut error) = this.error.lock() {
                                *error = Some("会话暂停状态未能保存，请暂停异步任务后再继续".into());
                            }
                            this.changed();
                        }
                    });
                }
            });
        }
        Ok(this)
    }
    fn changed(&self) {
        self.relay_signals.changed();
        (self.changed)();
    }
    pub fn list(&self) -> Result<WaitSnapshot, String> {
        Ok(WaitSnapshot {
            data: self.store.list()?,
            scheduler_error: self.error.lock().map_err(|e| e.to_string())?.clone(),
        })
    }
    pub async fn create(&self, input: CreateWait) -> Result<WaitTask, String> {
        if matches!(input.target, Target::Session { .. }) {
            return Err("会话回调只能由路由会话工具创建".into());
        }
        self.create_unchecked(input, None).await
    }
    /// Relay tools register child callbacks here after Harness itself started the child turn.
    pub async fn create_session(&self, input: CreateWait, parent_turn_id: &str) -> Result<WaitTask, String> {
        if !matches!(input.target, Target::Session { .. }) {
            return Err("仅用于会话回调".into());
        }
        let task = self.create_unchecked(input, Some(parent_turn_id.to_owned())).await?;
        self.check_sessions.notify_one();
        Ok(task)
    }
    async fn create_unchecked(&self, input: CreateWait, relay_parent_turn_id: Option<String>) -> Result<WaitTask, String> {
        let _gate = self.gate.lock().await;
        if relay_parent_turn_id.as_deref().is_some_and(|turn| self.relay_stopped(&input.thread_id, turn)) {
            return Err("父轮次已停止".into());
        }
        let cwd = self.server.cwd(&input.thread_id).await?;
        let (task, created) = self.store.create(input, cwd, now(), relay_parent_turn_id)?;
        if created && !matches!(task.target, Target::Session { .. }) {
            label::generate(&task, self.store.clone(), self.changed.clone());
        }
        self.changed();
        Ok(task)
    }
    pub fn finish_handoff(&self, wait: &WaitTask, child: &str, turn: &str) -> Result<(), String> {
        self.store.handoff(wait, child, turn, now())?;
        self.changed();
        Ok(())
    }

    pub async fn request_repair(
        &self, parent: &str, id: &str, message: &str, claim: impl FnOnce() -> Result<(), String>,
    ) -> Result<Option<String>, String> {
        let _gate = self.gate.lock().await;
        let prefs = (self.settings)(parent)?;
        match self.server.prepare(parent, prefs.as_deref()).await? {
            WaitThreadState::Ready(context) => {
                claim()?;
                self.server.start(parent, id, message, context).await
            }
            WaitThreadState::Busy => Ok(None),
            WaitThreadState::Unavailable => Err("路由会话不可用".into()),
        }
    }

    pub async fn action(&self, id: &str, action: &str) -> Result<WaitTask, String> {
        let _gate = self.gate.lock().await;
        let task = self.store.action(id, action, now())?;
        self.changed();
        Ok(task)
    }
    pub async fn review(&self, id: &str, revision: u64, approve: bool) -> Result<WaitTask, String> {
        let _gate = self.gate.lock().await;
        let task = self.store.review(id, revision, approve, now())?;
        self.changed();
        Ok(task)
    }
    pub fn stage_draft(&self, id: &str) -> Result<WaitTask, String> {
        let task = self.store.stage_draft(id)?;
        self.changed();
        Ok(task)
    }
    pub fn pause_thread(&self, id: &str, keep_sessions: bool) -> Result<(), String> {
        self.store.pause_thread(id, now(), keep_sessions)?;
        self.changed();
        Ok(())
    }
    pub fn spawn(self: &Arc<Self>) {
        let this = self.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let error = this
                    .tick()
                    .await
                    .err()
                    .map(|_| "异步调度暂不可用，将自动重试；任务不会重复提交".to_string());
                if let Ok(mut current) = this.error.lock() {
                    if *current != error {
                        *current = error;
                        this.changed();
                    }
                }
                // Another live Harness may be the scheduler leader and write shared files.
                // Refresh this instance's view too; UI polling never owns execution.
                this.changed();
                tokio::select! {
                    _ = this.check_sessions.notified() => (),
                    _ = tokio::time::sleep(Duration::from_secs(10)) => (),
                }
            }
        });
    }
    async fn tick(&self) -> Result<(), String> {
        let Some(_leader) = self.store.leader()? else {
            return Ok(());
        };
        let mut recovery_error = None;
        let mut due = Vec::new();
        for mut task in self.store.list()? {
            // Recover a committed takeover interrupted between the receipt and wait files.
            if let Target::Session { thread_id, turn_id } = &task.target {
                if task.status == "paused" && thread_id.starts_with("superbot:") {
                    let recovery = self.server.handoff(thread_id, turn_id, task.revision)
                        .and_then(|pair| match pair {
                            Some((child, turn)) => self.finish_handoff(&task, &child, &turn),
                            None => Ok(()),
                        });
                    // One bad receipt or a full wait queue must not starve unrelated batches.
                    if let Err(error) = recovery {
                        recovery_error = Some(error);
                    }
                }
            }
            // Legacy custom checkers also require explicit approval before execution.
            if !task.approved && task.active() {
                task.status = "awaitingApproval".into();
                task.checker_source = Some(
                    std::fs::read_to_string(self.store.checker(&task.id))
                        .map_err(|e| e.to_string())?,
                );
                task.summary = "自定义检查器等待用户确认".into();
                self.store.update(&task)?;
                self.changed();
                continue;
            }
            if !task.active() {
                continue;
            }
            let at = now();
            if task.status == "ready" && matches!(task.target, Target::Session { .. }) {
                continue; // Immutable callback, including a completed cloud handoff.
            }
            if at >= task.deadline {
                task.status = "expired".into();
                task.summary = "等待已满7天，请核对后继续".into();
                task.updated_at = at;
                if self.store.update(&task)? {
                    self.changed();
                }
            } else if task.next_check_at <= at {
                due.push(task);
            }
        }
        // Oldest due work first. A slow checker must not starve other waits or
        // age every ready observation while a large queue is being scanned.
        due.sort_by_key(|task| task.next_check_at);
        let checked =
            futures_util::future::join_all(due.into_iter().take(4).map(|mut task| async move {
                let result = match &task.target {
                    Target::Custom => {
                        let intact =
                            std::fs::read(self.store.checker(&task.id)).is_ok_and(|bytes| {
                                task.checker_source.as_deref().map(str::as_bytes)
                                    == Some(bytes.as_slice())
                            });
                        if intact {
                            check(&self.store.checker(&task.id), &task.cwd).await
                        } else {
                            Ok(Observation {
                                status: "needsAttention".into(),
                                summary: "检查脚本与批准快照不一致，请重新创建任务".into(),
                            })
                        }
                    }
                    Target::Sleep { wake_at } => Ok(Observation {
                        status: if now() >= *wake_at {
                            "ready"
                        } else {
                            "waiting"
                        }
                        .into(),
                        summary: format!("定时唤醒：{wake_at}"),
                    }),
                    Target::Session { thread_id, turn_id } => {
                        session_observation(self.server.turn_report(thread_id, turn_id).await)
                    }
                    target => check_builtin(target, &task.cwd).await,
                };
                apply_observation(&mut task, result, now());
                if task.status == "waiting" && matches!(&task.target, Target::Session { thread_id, .. } if thread_id.starts_with(crate::relay_superbot::PREFIX)) {
                    task.next_check_at = now() + 10;
                }
                if let Target::Sleep { wake_at } = task.target {
                    task.next_check_at = if task.status == "waiting" {
                        wake_at
                    } else {
                        now() + 300
                    };
                }
                task
            }))
            .await;
        for task in checked {
            if self.store.update(&task)? {
                self.changed();
            }
        }
        let mut groups: BTreeMap<String, Vec<WaitTask>> = BTreeMap::new();
        let tasks = self.store.list()?;
        let blocked_batches = pending_relay_batches(&tasks, now());
        for task in &tasks {
            if task.status == "ready" && task.target.notify_only() {
                let mut notified = task.clone();
                notified.status = "notified".into();
                notified.summary = "结果已就绪，已通知；待预填来源会话，不自动发送".into();
                notified.updated_at = now();
                self.store.update(&notified)?;
                self.changed();
                continue;
            }
            if task.status == "ready" && task.next_delivery_at <= now()
                && relay_batch(task).is_none_or(|key| !blocked_batches.contains(&key) && !self.relay_signals.active(key))
            {
                groups.entry(task.thread_id.clone()).or_default().push(task.clone());
            }
        }
        for (thread, tasks) in groups {
            self.deliver(&thread, tasks).await?;
        }
        recovery_error.map_or(Ok(()), Err)
    }
    async fn deliver(&self, thread: &str, mut tasks: Vec<WaitTask>) -> Result<(), String> {
        // Serialize Claude readiness and submit with user sends and archive.
        let claude_gate = if thread.starts_with("claude:") { Some(self.gate.lock().await) } else { None };
        let preferences = (self.settings)(thread)?;
        let state = match self.server.prepare(thread, preferences.as_deref()).await {
            Ok(state) => state,
            Err(_) => {
                for mut task in tasks {
                    task.delivery_failures = task.delivery_failures.saturating_add(1);
                    task.next_delivery_at =
                        now() + (60 * 2u64.pow(task.delivery_failures.min(6))).min(1800);
                    task.updated_at = now();
                    task.summary = "无法恢复来源会话，正在退避重试；连续5次失败后暂停".into();
                    if task.delivery_failures >= 5 {
                        task.status = "paused".into();
                        task.summary = "来源会话连续5次恢复失败，请核对连接和会话后继续".into();
                    }
                    if self.store.update(&task)? {
                        self.changed();
                    }
                }
                return Ok(());
            }
        };
        let context = match state {
            WaitThreadState::Busy => return Ok(()),
            WaitThreadState::Unavailable => {
                self.pause_thread(thread, false)?;
                return Ok(());
            }
            WaitThreadState::Ready(context) => context,
        };
        if context
            .get("cwd")
            .and_then(Value::as_str)
            .is_some_and(|cwd| tasks.iter().any(|t| t.cwd != cwd))
        {
            for mut task in tasks {
                task.status = "paused".into();
                task.summary = "来源工作目录已变化，请核对后重新创建等待任务".into();
                task.updated_at = now();
                if self.store.update(&task)? {
                    self.changed();
                }
            }
            return Ok(());
        }
        let _gate = match claude_gate {
            Some(gate) => gate,
            None => self.gate.lock().await,
        };
        // The originating turn may have registered another child before the source
        // became idle. Read the batch again before submitting its callback.
        let scheduled_batches: HashSet<_> = tasks.iter().filter_map(relay_batch)
            .map(|(_, turn)| turn.to_owned()).collect();
        if !scheduled_batches.is_empty() {
            let snapshot = self.store.list()?;
            let blocked_batches = pending_relay_batches(&snapshot, now());
            tasks.retain(|task| relay_batch(task).is_none());
            tasks.extend(snapshot.iter().filter(|task| {
                task.status == "ready" && task.next_delivery_at <= now()
                    && relay_batch(task).is_some_and(|(parent, turn)| {
                        parent == thread && scheduled_batches.contains(turn)
                            && !blocked_batches.contains(&(parent, turn))
                    })
            }).cloned());
        }
        let mut fresh = Vec::new();
        for mut task in tasks {
            // A finished child turn is immutable. Rechecking older siblings would
            // split a batch when one child takes longer than the freshness window.
            if !matches!(task.target, Target::Session { .. })
                && now().saturating_sub(task.last_checked_at.unwrap_or(0)) > 60
            {
                task.status = "waiting".into();
                task.next_check_at = now();
                task.updated_at = now();
                task.summary = "观察结果已过期，等待重新核对".into();
                if self.store.update(&task)? {
                    self.changed();
                }
                continue;
            }
            fresh.push(task);
        }
        let mut ready = Vec::new();
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|e| e.to_string())?;
        let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
        for mut task in fresh {
            task.status = "dispatching".into();
            task.delivery_id = Some(id.clone());
            task.updated_at = now();
            if self.store.update(&task)? {
                task.revision += 1;
                ready.push(task);
            }
        }
        if ready.is_empty() {
            return Ok(());
        }
        self.changed();
        let client_id = ready[0].delivery_id.clone().unwrap();
        let message = continuation_message(&ready);
        // Write intent before turn/start. Unknown outcome is never automatically replayed.
        let result = self
            .server
            .start(thread, &client_id, &message, context)
            .await;
        for mut task in ready {
            match &result {
                Ok(Some(turn)) => {
                    task.status = "delivered".into();
                    task.turn_id = Some(turn.clone());
                    task.summary = "结果已送回原会话，已启动继续处理".into();
                }
                Ok(None) => {
                    // The provider confirmed it never accepted the message.
                    task.status = "ready".into();
                    task.delivery_id = None;
                }
                Err(_) => {
                    task.status = "uncertain".into();
                    task.summary = "续跑提交结果未知，请核对原会话；不会自动重发".into();
                }
            }
            task.updated_at = now();
            self.store.update(&task)?;
        }
        self.changed();
        Ok(())
    }
}
fn relay_batch(task: &WaitTask) -> Option<(&str, &str)> {
    task.relay_parent_turn_id.as_deref().map(|turn| (task.thread_id.as_str(), turn))
}

fn pending_relay_batches(tasks: &[WaitTask], at: u64) -> HashSet<(&str, &str)> {
    tasks.iter().filter(|task| {
        matches!(task.status.as_str(), "waiting" | "dispatching")
            || (matches!(task.status.as_str(), "paused" | "expired" | "uncertain")
                && matches!(&task.target, Target::Session { .. }))
            || (task.status == "ready" && task.next_delivery_at > at)
    }).filter_map(relay_batch).collect()
}

fn session_observation(
    result: Result<Option<crate::relay_sessions::TurnReport>, String>,
) -> Result<Observation, String> {
    Ok(match result? {
        None => Observation {
            status: "waiting".into(),
            summary: "子会话仍在执行".into(),
        },
        Some(report) if report.status.starts_with("blocked:") => Observation {
            status: "needsAttention".into(), summary: report.reply,
        },
        Some(report) => Observation {
            status: "ready".into(),
            summary: report.callback_summary(),
        },
    })
}
fn continuation_message(tasks: &[WaitTask]) -> String {
    let (mut sessions, others): (Vec<&WaitTask>, Vec<&WaitTask>) = tasks
        .iter()
        .partition(|t| matches!(t.target, Target::Session { .. }));
    let mut parts = Vec::new();
    if !sessions.is_empty() {
        sessions.sort_by_key(|task| task.created_at);
        parts.push(crate::relay_sessions::callback_message(
            &sessions
                .iter()
                .map(|t| (t.title.as_str(), t.last_observation.as_deref().unwrap_or(&t.summary)))
                .collect::<Vec<_>>(),
        ));
    }
    if !others.is_empty() {
        let items = others
            .iter()
            .map(|t| format!("{}（{}）", t.title.replace(['\n', '\r'], " "), t.id))
            .collect::<Vec<_>>()
            .join("；");
        parts.push(format!("Harness 异步任务已就绪：{items}。\n请用随附 CLI 的 async-waits get ID 读取任务观察和后续动作，核对外部状态后继续。"));
    }
    parts.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        sync::{
            atomic::{AtomicBool, Ordering},
            Mutex,
        },
    };
    impl AsyncWaits {
        async fn create_approved(&self, input: CreateWait) -> Result<WaitTask, String> {
            let task = self.create(input).await?;
            if task.approved {
                Ok(task)
            } else {
                self.review(&task.id, task.revision, true).await
            }
        }
    }
    impl WaitStore {
        fn create_approved(
            &self,
            input: CreateWait,
            cwd: String,
            at: u64,
        ) -> Result<WaitTask, String> {
            let (task, _) = self.create(input, cwd, at, None)?;
            if task.approved {
                Ok(task)
            } else {
                self.review(&task.id, task.revision, true, at)
            }
        }
    }
    struct FakeServer {
        cwd: String,
        busy: AtomicBool,
        fail: AtomicBool,
        unavailable: AtomicBool,
        prepare_fail: AtomicBool,
        busy_on_submit: AtomicBool,
        calls: Mutex<Vec<(String, String)>>,
        report: Mutex<Option<crate::relay_sessions::TurnReport>>,
        recover_handoff: AtomicBool,
    }
    impl WaitTransport for FakeServer {
        fn handoff(&self, thread: &str, _: &str, _: u64) -> Result<Option<(String, String)>, String> {
            Ok((thread == "superbot:b" && self.recover_handoff.load(Ordering::SeqCst))
                .then(|| ("codex-d".into(), "turn-d".into())))
        }
        fn cwd<'a>(
            &'a self,
            _: &'a str,
        ) -> futures_util::future::BoxFuture<'a, Result<String, String>> {
            Box::pin(async { Ok(self.cwd.clone()) })
        }
        fn prepare<'a>(
            &'a self,
            _: &'a str,
            _: Option<&'a str>,
        ) -> futures_util::future::BoxFuture<'a, Result<WaitThreadState, String>> {
            Box::pin(async {
                if self.prepare_fail.load(Ordering::SeqCst) {
                    return Err("offline".into());
                }
                Ok(if self.unavailable.load(Ordering::SeqCst) {
                    WaitThreadState::Unavailable
                } else if self.busy.load(Ordering::SeqCst) {
                    WaitThreadState::Busy
                } else {
                    WaitThreadState::Ready(json!({"cwd":self.cwd}))
                })
            })
        }
        fn start<'a>(
            &'a self,
            _: &'a str,
            id: &'a str,
            message: &'a str,
            _: Value,
        ) -> futures_util::future::BoxFuture<'a, Result<Option<String>, String>> {
            Box::pin(async move {
                self.calls.lock().unwrap().push((id.into(), message.into()));
                if self.fail.load(Ordering::SeqCst) {
                    Err("disconnected".into())
                } else if self.busy_on_submit.load(Ordering::SeqCst) {
                    Ok(None)
                } else {
                    Ok(Some("turn-1".into()))
                }
            })
        }
        fn turn_report<'a>(
            &'a self,
            thread: &'a str,
            turn: &'a str,
        ) -> futures_util::future::BoxFuture<'a, Result<Option<crate::relay_sessions::TurnReport>, String>> {
            Box::pin(async move {
                Ok(self.report.lock().unwrap().as_ref()
                    .filter(|report| report.thread_id == thread && report.turn_id == turn).cloned())
            })
        }
    }
    fn fixture() -> (tempfile::TempDir, AsyncWaits, Arc<FakeServer>) {
        let dir = tempfile::tempdir().unwrap();
        let server = Arc::new(FakeServer {
            cwd: dir.path().to_string_lossy().into_owned(),
            busy: AtomicBool::new(false),
            fail: AtomicBool::new(false),
            unavailable: AtomicBool::new(false),
            prepare_fail: AtomicBool::new(false),
            busy_on_submit: AtomicBool::new(false),
            calls: Mutex::new(Vec::new()),
            report: Mutex::new(None),
            recover_handoff: AtomicBool::new(false),
        });
        let waits = AsyncWaits {
            store: WaitStore::open(dir.path().join("waits")).unwrap(),
            settings: Arc::new(|_| Ok(None)),
            server: server.clone(),
            changed: Arc::new(|| {}),
            error: Mutex::new(None),
            relay_signals: Default::default(),
            check_sessions: Default::default(),
            gate: tokio::sync::Mutex::new(()),
        };
        (dir, waits, server)
    }
    fn input(dir: &Path, id: &str, result: &str) -> CreateWait {
        let path = dir.join(format!("source-{id}.py"));
        fs::write(&path, format!("print({result:?})")).unwrap();
        CreateWait {
            id: id.into(),
            thread_id: "thread-1".into(),
            title: id.into(),
            continuation: "Review the result, do not publish".into(),
            condition: "The expected result is ready".into(),
            checker_path: path.to_string_lossy().into_owned(),
            target: Target::Custom,
        }
    }
    #[test]
    fn display_label_survives_replay_approval_and_concurrent_scheduler_write() {
        let (dir, waits, server) = fixture();
        let spec = input(dir.path(), "label", "{}");
        let create = || waits.store.create(spec.clone(), server.cwd.clone(), now(), None).unwrap();
        let (task, created) = create();
        assert!(created);
        assert!(task.display_label.is_none());
        waits.store.save_label(&task.id, "检查结果".into()).unwrap();
        let (replayed, created) = create();
        assert!(!created);
        assert_eq!(replayed.display_label.as_deref(), Some("检查结果"));
        let mut approved = waits.store.review(&task.id, task.revision, true, now()).unwrap();
        approved.display_label = None;
        assert!(waits.store.update(&approved).unwrap());
        let reopened = WaitStore::open(dir.path().join("waits")).unwrap();
        let saved = reopened.list().unwrap().pop().unwrap();
        assert_eq!(saved.display_label, replayed.display_label);
        assert_eq!(saved.title, spec.title);
        assert_eq!(saved.continuation, spec.continuation);
        assert_eq!(saved.status, "waiting");
    }

    #[tokio::test]
    async fn ready_results_are_batched_and_delivered_once_across_restart() {
        let (dir, waits, server) = fixture();
        for id in ["certificate", "cors"] {
            waits
                .create_approved(input(
                    dir.path(),
                    id,
                    r#"{"status":"ready","summary":"verified"}"#,
                ))
                .await
                .unwrap();
        }
        waits.tick().await.unwrap();
        assert!(waits
            .list()
            .unwrap()
            .data
            .iter()
            .all(|t| t.status == "delivered"));
        let calls = server.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].1.contains("certificate") && calls[0].1.contains("cors"));
        assert!(!calls[0].1.contains("Review the result"));
        assert!(!calls[0].1.contains("verified"));
        assert!(!calls[0].1.contains("nextAction"));
        assert!(calls[0].1.contains("async-waits get"));
        drop(calls);
        let reopened = AsyncWaits {
            store: WaitStore::open(dir.path().join("waits")).unwrap(),
            ..waits
        };
        reopened.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
    }
    #[tokio::test]
    async fn busy_thread_retains_result_and_user_stop_prevents_future_start() {
        let (dir, waits, server) = fixture();
        server.busy.store(true, Ordering::SeqCst);
        waits
            .create_approved(input(
                dir.path(),
                "bot",
                r#"{"status":"ready","summary":"MR !123"}"#,
            ))
            .await
            .unwrap();
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "ready");
        assert!(server.calls.lock().unwrap().is_empty());
        waits.pause_thread("thread-1", false).unwrap();
        server.busy.store(false, Ordering::SeqCst);
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "paused");
        assert!(server.calls.lock().unwrap().is_empty());
        waits.action("bot", "resume").await.unwrap();
        waits.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
    }
    #[tokio::test]
    async fn unknown_send_outcome_and_crash_intent_are_never_replayed() {
        let (dir, waits, server) = fixture();
        server.fail.store(true, Ordering::SeqCst);
        waits
            .create_approved(input(
                dir.path(),
                "approval",
                r#"{"status":"ready","summary":"approved"}"#,
            ))
            .await
            .unwrap();
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "uncertain");
        waits.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
        let mut task = waits.list().unwrap().data[0].clone();
        task.status = "dispatching".into();
        waits.store.update(&task).unwrap();
        waits.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
        assert!(waits.action("approval", "resume").await.is_err());
        waits.action("approval", "acknowledge").await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "closed");
    }
    #[tokio::test]
    async fn overdue_checks_run_after_recovery_but_expired_and_archived_tasks_do_not_start() {
        let (dir, waits, server) = fixture();
        waits
            .create_approved(input(
                dir.path(),
                "recover",
                r#"{"status":"ready","summary":"done"}"#,
            ))
            .await
            .unwrap();
        let mut task = waits.list().unwrap().data[0].clone();
        task.next_check_at = 0;
        waits.store.update(&task).unwrap();
        server.unavailable.store(true, Ordering::SeqCst);
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "paused");
        waits.action("recover", "resume").await.unwrap();
        let mut task = waits.list().unwrap().data[0].clone();
        task.deadline = 0;
        waits.store.update(&task).unwrap();
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "expired");
        assert!(server.calls.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn leader_lock_prevents_two_instances_from_checking() {
        let (dir, waits, server) = fixture();
        waits
            .create_approved(input(
                dir.path(),
                "one",
                r#"{"status":"ready","summary":"done"}"#,
            ))
            .await
            .unwrap();
        let second = WaitStore::open(dir.path().join("waits")).unwrap();
        let leader = second.leader().unwrap().unwrap();
        waits.tick().await.unwrap();
        assert!(server.calls.lock().unwrap().is_empty());
        drop(leader);
        waits.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
    }
    #[test]
    fn transient_failures_back_off_and_auth_failure_pauses_without_a_model() {
        let (dir, waits, _) = fixture();
        let mut task = waits
            .store
            .create_approved(
                input(
                    dir.path(),
                    "one",
                    r#"{"status":"waiting","summary":"pending"}"#,
                ),
                dir.path().to_string_lossy().into_owned(),
                10,
            )
            .unwrap();
        apply_observation(&mut task, Err("network unavailable".into()), 20);
        assert_eq!(task.status, "waiting");
        assert_eq!(task.next_check_at, 140);
        for _ in 0..4 {
            apply_observation(&mut task, Err("network unavailable".into()), 30);
        }
        assert_eq!(task.status, "paused");
        apply_observation(
            &mut task,
            observation(br#"{"status":"needsAttention","summary":"login expired"}"#),
            40,
        );
        assert_eq!(task.status, "paused");
        assert_eq!(task.summary, "login expired");
    }
    #[test]
    fn a_concurrent_writer_cannot_drop_a_pause_request() {
        use std::os::fd::AsRawFd;
        let (dir, waits, _) = fixture();
        waits
            .store
            .create_approved(
                input(
                    dir.path(),
                    "one",
                    r#"{"status":"waiting","summary":"pending"}"#,
                ),
                dir.path().to_string_lossy().into_owned(),
                10,
            )
            .unwrap();
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(dir.path().join("waits/writer.lock"))
            .unwrap();
        assert_eq!(unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) }, 0);
        let second = WaitStore::open(dir.path().join("waits")).unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            send.send(second.action("one", "pause", 20)).unwrap();
        });
        assert!(receive.recv_timeout(Duration::from_millis(30)).is_err());
        drop(file);
        assert_eq!(
            receive
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
                .unwrap()
                .status,
            "paused"
        );
        worker.join().unwrap();
    }
    #[test]
    fn creation_is_durable_idempotent_and_checker_is_snapshotted() {
        let (dir, waits, _) = fixture();
        let spec = input(
            dir.path(),
            "one",
            r#"{"status":"waiting","summary":"pending"}"#,
        );
        let cwd = dir.path().to_string_lossy().into_owned();
        let task = waits
            .store
            .create_approved(spec.clone(), cwd.clone(), 10)
            .unwrap();
        let reopened = WaitStore::open(dir.path().join("waits")).unwrap();
        assert_eq!(
            reopened
                .create_approved(spec.clone(), cwd.clone(), 20)
                .unwrap()
                .created_at,
            10
        );
        fs::write(&spec.checker_path, "raise Exception()").unwrap();
        assert!(reopened.create_approved(spec, cwd, 30).is_err());
        assert!(fs::read_to_string(reopened.checker("one"))
            .unwrap()
            .contains("pending"));
        let mut stale = task.clone();
        stale.status = "ready".into();
        reopened.action("one", "cancel", 40).unwrap();
        assert!(!reopened.update(&stale).unwrap());
        assert_eq!(reopened.list().unwrap()[0].status, "cancelled");
        let mut invalid = input(dir.path(), "two", "{}");
        invalid.id = "../escape".into();
        assert!(reopened
            .create_approved(invalid, "/tmp".into(), 50)
            .is_err());
    }
    #[tokio::test]
    async fn restoring_the_conversation_backs_off_and_preserves_observation() {
        let (dir, waits, server) = fixture();
        waits
            .create_approved(input(
                dir.path(),
                "ready",
                r#"{"status":"ready","summary":"certificate uploaded"}"#,
            ))
            .await
            .unwrap();
        server.prepare_fail.store(true, Ordering::SeqCst);
        waits.tick().await.unwrap();
        let mut task = waits.list().unwrap().data[0].clone();
        assert_eq!(task.delivery_failures, 1);
        assert_eq!(task.status, "ready");
        assert!(task.next_delivery_at > now());
        assert_eq!(
            task.last_observation.as_deref(),
            Some("certificate uploaded")
        );
        for _ in 0..4 {
            task.next_delivery_at = 0;
            waits.store.update(&task).unwrap();
            waits.tick().await.unwrap();
            task = waits.list().unwrap().data[0].clone();
        }
        assert_eq!(task.status, "paused");
        assert!(server.calls.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn stale_ready_observation_is_rechecked_before_continuing() {
        let (dir, waits, server) = fixture();
        let external = dir.path().join("upstream.json");
        fs::write(&external, r#"{"status":"ready","summary":"ready"}"#).unwrap();
        let spec = input(dir.path(), "stale", "{}");
        fs::write(
            &spec.checker_path,
            format!(
                "from pathlib import Path; print(Path({:?}).read_text())",
                external.to_str().unwrap()
            ),
        )
        .unwrap();
        waits.create_approved(spec).await.unwrap();
        server.busy.store(true, Ordering::SeqCst);
        waits.tick().await.unwrap();
        let mut task = waits.list().unwrap().data[0].clone();
        task.last_checked_at = Some(now() - 61);
        task.next_check_at = now() + 300;
        waits.store.update(&task).unwrap();
        fs::write(
            &external,
            r#"{"status":"waiting","summary":"result changed"}"#,
        )
        .unwrap();
        server.busy.store(false, Ordering::SeqCst);
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "waiting");
        waits.tick().await.unwrap();
        assert_eq!(
            waits.list().unwrap().data[0].last_observation.as_deref(),
            Some("result changed")
        );
        assert!(server.calls.lock().unwrap().is_empty());
    }
    fn relay_input(parent: &str, id: &str) -> CreateWait {
        CreateWait {
            id: id.into(), thread_id: parent.into(), title: id.into(), continuation: "汇报".into(),
            condition: String::new(), checker_path: String::new(),
            target: Target::Session { thread_id: format!("child-{id}"), turn_id: id.into() },
        }
    }

    #[tokio::test]
    async fn synchronous_relay_waits_for_all_siblings_and_never_requeues_delivered_reports() {
        for parent in ["thread-1", "claude:relay"] {
            let (_dir, waits, server) = fixture();
            for id in ["first", "second"] {
                waits.create_session(relay_input(parent, id), "batch").await.unwrap();
            }
            let wait = waits.wait_relay(parent, "batch", "call");
            tokio::pin!(wait);
            assert!(futures_util::poll!(&mut wait).is_pending());
            for (id, status) in [("first", "failed"), ("second", "completed")] {
                let child = format!("child-{id}");
                *server.report.lock().unwrap() = Some(crate::relay_sessions::TurnReport {
                    thread_id: child.clone(), turn_id: id.into(), status: status.into(),
                    request: String::new(), reply: format!("report-{id}"),
                });
                waits.store.nudge_sessions(&child, now()).unwrap();
                waits.tick().await.unwrap();
                if id == "first" { assert!(futures_util::poll!(&mut wait).is_pending()); }
            }
            let result = tokio::time::timeout(Duration::from_secs(1), wait).await.unwrap().unwrap();
            assert_eq!(result["status"], "completed");
            for id in ["first", "second"] {
                assert!(result["reports"].as_str().unwrap().contains(&format!("report-{id}")));
            }
            assert_eq!(waits.wait_relay(parent, "batch", "call").await.unwrap(), result);
            assert_eq!(waits.wait_relay(parent, "batch", "retry").await.unwrap()["status"], "empty");
            waits.tick().await.unwrap();
            assert!(server.calls.lock().unwrap().is_empty());
            waits.create_session(relay_input(parent, "third"), "batch").await.unwrap();
            assert_eq!(waits.cancel_relay(parent, "batch").unwrap(), vec![("child-third".into(), "third".into())]);
        }
    }

    #[tokio::test]
    async fn relay_interjection_preserves_children_and_stop_is_scoped_to_the_original_turn() {
        let (_dir, waits, _server) = fixture();
        for batch in ["background", "current"] {
            waits.create_session(relay_input("thread-1", batch), batch).await.unwrap();
        }
        let wait = waits.wait_relay("thread-1", "current", "call");
        tokio::pin!(wait);
        assert!(futures_util::poll!(&mut wait).is_pending());
        waits.wake_relay("thread-1", Some("background"), false);
        assert!(futures_util::poll!(&mut wait).is_pending());
        waits.wake_relay("thread-1", Some("current"), false);
        assert_eq!(wait.await.unwrap()["status"], "interjected");
        let again = waits.wait_relay("thread-1", "current", "again");
        tokio::pin!(again);
        assert!(futures_util::poll!(&mut again).is_pending());
        assert_eq!(waits.cancel_relay("thread-1", "current").unwrap(), vec![("child-current".into(), "current".into())]);
        assert!(again.await.is_err());
        assert!(waits.create_session(relay_input("thread-1", "late"), "current").await.is_err());
        assert!(waits.relay_stopped("thread-1", "current"));
        assert_eq!(waits.list().unwrap().data.iter().filter(|t| t.active()).count(), 1);
    }

    #[tokio::test]
    async fn disconnected_wait_falls_back_to_single_background_callback() {
        let (_dir, waits, server) = fixture();
        waits.create_session(relay_input("thread-1", "task"), "batch").await.unwrap();
        {
            let wait = waits.wait_relay("thread-1", "batch", "call");
            tokio::pin!(wait);
            assert!(futures_util::poll!(&mut wait).is_pending());
        }
        *server.report.lock().unwrap() = Some(crate::relay_sessions::TurnReport {
            thread_id: "child-task".into(), turn_id: "task".into(), status: "completed".into(),
            request: String::new(), reply: "fallback".into(),
        });
        waits.tick().await.unwrap();
        waits.tick().await.unwrap();
        let calls = server.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].1.contains("fallback"));
    }

    #[tokio::test]
    async fn relay_child_callbacks_wait_for_the_turn_then_deliver_the_report() {
        for parent in ["thread-1", "claude:relay"] {
            assert_relay_child_callback(parent).await;
        }
    }
    async fn assert_relay_child_callback(parent: &str) {
        let (_dir, waits, server) = fixture();
        let session = |id: &str, turn: &str| CreateWait {
            id: id.into(),
            thread_id: parent.into(),
            title: "子会话「A」".into(),
            continuation: "整理".into(),
            condition: String::new(),
            checker_path: String::new(),
            target: Target::Session { thread_id: "child".into(), turn_id: turn.into() },
        };
        // IPC/CLI may never forge a session callback.
        assert!(waits.create(session("relay-forged", "t0")).await.is_err());
        waits.create_session(session("relay-t1", "t1"), "parent-t1").await.unwrap();
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "waiting");
        assert!(server.calls.lock().unwrap().is_empty());
        *server.report.lock().unwrap() = Some(crate::relay_sessions::TurnReport {
            thread_id: "child".into(),
            turn_id: "t1".into(),
            status: "completed".into(),
            request: "任务".into(),
            reply: "已完成，产物见 MR !1".into(),
        });
        assert!(waits.store.nudge_sessions("child", now()).unwrap());
        assert!(!waits.store.nudge_sessions("other", now()).unwrap());
        server.busy.store(true, Ordering::SeqCst);
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "ready");
        assert!(server.calls.lock().unwrap().is_empty());
        server.busy.store(false, Ordering::SeqCst);
        if parent.starts_with("claude:") {
            server.busy_on_submit.store(true, Ordering::SeqCst);
            waits.tick().await.unwrap();
            let task = &waits.list().unwrap().data[0];
            assert_eq!(task.status, "ready");
            assert!(task.delivery_id.is_none());
            assert_eq!(server.calls.lock().unwrap().len(), 1);
            server.calls.lock().unwrap().clear();
            server.busy_on_submit.store(false, Ordering::SeqCst);
        }
        waits.tick().await.unwrap();
        let calls = server.calls.lock().unwrap().clone();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].1.contains("Harness 路由回调"));
        assert!(calls[0].1.contains("已完成，产物见 MR !1"));
        assert!(!calls[0].1.contains("async-waits get"));
        assert_eq!(waits.list().unwrap().data[0].status, "delivered");
    }
    #[tokio::test]
    async fn blocked_cloud_worker_suppresses_parent_and_batch_across_restart_until_user_resumes() {
        let (_dir, waits, server) = fixture();
        for (id, child) in [("cloud-a", "superbot:a"), ("cloud-b", "superbot:b")] {
            waits.create_session(CreateWait { id:id.into(), thread_id:"thread-1".into(), title:id.into(),
                continuation:"整理".into(), condition:String::new(), checker_path:String::new(),
                target:Target::Session {thread_id:child.into(),turn_id:id.into()} }, "batch").await.unwrap();
        }
        let report = |child: &str, turn: &str, status: &str| crate::relay_sessions::TurnReport {
            thread_id:child.into(),turn_id:turn.into(),status:status.into(),request:String::new(),reply:"结果".into(),
        };
        *server.report.lock().unwrap() = Some(report("superbot:a", "cloud-a", "completed"));
        waits.tick().await.unwrap();
        *server.report.lock().unwrap() = Some(report("superbot:b", "cloud-b", "blocked:superbot"));
        waits.store.nudge_sessions("superbot:b", now()).unwrap();
        waits.tick().await.unwrap();
        assert!(server.calls.lock().unwrap().is_empty());
        assert_eq!(waits.list().unwrap().data.iter().find(|t| t.id=="cloud-b").unwrap().status, "paused");
        let restarted = AsyncWaits { store:waits.store.clone(), settings:waits.settings.clone(), server:server.clone(),
            changed:Arc::new(|| {}),error:Mutex::new(None),relay_signals: Default::default(),
            check_sessions: Default::default(),
            gate:tokio::sync::Mutex::new(()) };
        drop(waits);
        restarted.tick().await.unwrap();
        assert!(server.calls.lock().unwrap().is_empty());
        *server.report.lock().unwrap() = Some(report("superbot:b", "cloud-b", "completed"));
        restarted.action("cloud-b", "resume").await.unwrap();
        restarted.tick().await.unwrap();
        restarted.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
        assert!(restarted.list().unwrap().data.iter().all(|t| t.status=="delivered"));
    }

    #[tokio::test]
    async fn relay_takeover_recovers_both_slots_and_sends_one_batch_with_real_identities() {
        let (dir, waits, server) = fixture();
        for child in ["superbot:a", "superbot:b", "superbot:c"] {
            let id = child.strip_prefix("superbot:").unwrap();
            waits.create_session(CreateWait {
                id: id.into(), thread_id: "thread-1".into(), title: format!("子会话「{id}」"),
                continuation: "整理".into(), condition: String::new(), checker_path: String::new(),
                target: Target::Session { thread_id: child.into(), turn_id: id.into() },
            }, "batch").await.unwrap();
        }
        let report = |child: &str, turn: &str, status: &str| crate::relay_sessions::TurnReport {
            thread_id: child.into(), turn_id: turn.into(), status: status.into(),
            request: String::new(), reply: format!("{child} 的结果"),
        };
        for child in ["superbot:a", "superbot:b", "superbot:c"] {
            let status = if child == "superbot:b" { "blocked:superbot" } else { "completed" };
            *server.report.lock().unwrap() = Some(report(child, &child[9..], status));
            waits.store.nudge_sessions(child, now()).unwrap();
            waits.tick().await.unwrap();
        }
        let source = waits.list().unwrap().data.into_iter().find(|t| t.id == "b").unwrap();
        assert_eq!(source.status, "paused");
        // The app stopped after saving the receipt, before registering the Codex callback.
        let restarted = AsyncWaits { store: WaitStore::open(dir.path().join("waits")).unwrap(), ..waits };
        server.recover_handoff.store(true, Ordering::SeqCst);
        restarted.tick().await.unwrap();
        restarted.finish_handoff(&source, "codex-d", "turn-d").unwrap();
        restarted.tick().await.unwrap();
        let tasks = restarted.list().unwrap().data;
        assert_eq!(tasks.len(), 4);
        assert!(tasks.iter().all(|t| t.relay_parent_turn_id.as_deref() == Some("batch")));
        assert!(server.calls.lock().unwrap().is_empty());
        *server.report.lock().unwrap() = Some(report("codex-d", "turn-d", "completed"));
        restarted.store.nudge_sessions("codex-d", now()).unwrap();
        restarted.tick().await.unwrap();
        restarted.tick().await.unwrap();
        let calls = server.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        let message = &calls[0].1;
        assert_eq!(message.matches("threadId: ").count(), 4);
        assert!(message.contains("threadId: superbot:b\n状态：已转交 Codex"));
        assert!(message.contains("threadId: codex-d\n状态：已完成\ncodex-d 的结果"));
    }

    #[tokio::test]
    async fn relay_repair_request_sends_once_only_to_idle_parent() {
        let (_dir, waits, server) = fixture();
        server.busy.store(true, Ordering::SeqCst);
        assert_eq!(waits.request_repair("thread-1", "first", "修复", || panic!("busy parent must not claim")).await.unwrap(), None);
        server.busy.store(false, Ordering::SeqCst);
        assert!(waits.request_repair("thread-1", "second", "修复", || Ok(())).await.unwrap().is_some());
        assert_eq!(*server.calls.lock().unwrap(), vec![("second".into(), "修复".into())]);
    }

    #[tokio::test]
    async fn relay_batches_wait_for_siblings_but_not_other_parent_turns() {
        let (_dir, waits, server) = fixture();
        let parent = "claude:relay";
        for (child, parent_turn) in [("A", "batch-1"), ("B", "batch-1"), ("C", "batch-2")] {
            waits.create_session(CreateWait {
                id: child.into(),
                thread_id: parent.into(),
                title: format!("子会话 {child}"),
                continuation: "整理".into(),
                condition: String::new(),
                checker_path: String::new(),
                target: Target::Session { thread_id: child.into(), turn_id: child.into() },
            }, parent_turn).await.unwrap();
        }
        let finish = |child: &str, status: &str| {
            *server.report.lock().unwrap() = Some(crate::relay_sessions::TurnReport {
                thread_id: child.into(),
                turn_id: child.into(),
                status: status.into(),
                request: String::new(),
                reply: format!("结果 {child}"),
            });
            waits.store.nudge_sessions(child, now()).unwrap();
        };

        finish("A", "completed");
        waits.tick().await.unwrap();
        assert!(server.calls.lock().unwrap().is_empty());
        let mut early = waits.list().unwrap().data.into_iter().find(|task| task.id == "A").unwrap();
        assert_eq!(early.status, "ready");
        early.last_checked_at = Some(now() - 300);
        early.summary = "先前恢复失败，等待重试".into();
        waits.store.update(&early).unwrap();

        finish("C", "completed");
        waits.tick().await.unwrap();

        finish("B", "failed");
        waits.tick().await.unwrap();
        waits.tick().await.unwrap();
        let calls = server.calls.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert!(calls[0].1.contains("结果 C"));
        assert!(!calls[0].1.contains("结果 A"));
        assert!(calls[1].1.contains("结果 A"));
        assert!(calls[1].1.contains("状态：失败"));
        assert!(calls[1].1.contains("结果 B"));
        assert!(waits.list().unwrap().data.iter().all(|task| task.status == "delivered"));
    }

    #[test]
    fn parent_interrupt_keeps_child_callbacks_but_archive_pauses_them() {
        let (_dir, waits, _server) = fixture();
        let at = now();
        waits.store.create(CreateWait {
            id: "relay-t1".into(),
            thread_id: "thread-1".into(),
            title: "子会话".into(),
            continuation: "整理".into(),
            condition: String::new(),
            checker_path: String::new(),
            target: Target::Session { thread_id: "child".into(), turn_id: "t1".into() },
        }, "/tmp".into(), at, None).unwrap();
        waits.pause_thread("thread-1", true).unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "waiting");
        waits.pause_thread("thread-1", false).unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "paused");
    }
    #[test]
    fn external_stop_and_archive_events_pause_but_normal_completions_do_not() {
        for method in ["thread/archived", "thread/deleted"] {
            assert_eq!(
                pause_event_thread(
                    &json!({"method":method,"params":{"threadId":"origin"}}).to_string()
                ),
                Some(("origin".into(), false))
            );
        }
        assert_eq!(pause_event_thread(r#"{"method":"turn/completed","params":{"threadId":"origin","turn":{"status":"interrupted"}}}"#), Some(("origin".into(), true)));
        assert!(pause_event_thread(r#"{"method":"turn/completed","params":{"threadId":"origin","turn":{"status":"completed"}}}"#).is_none());
        assert!(pause_event_thread(
            r#"{"method":"item/completed","params":{"threadId":"origin","item":{"text":"secret"}}}"#
        )
        .is_none());
    }
    #[tokio::test]
    async fn checker_timeout_stops_the_process_group() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("checker.py");
        fs::write(&script, "import time; time.sleep(60)").unwrap();
        let started = std::time::Instant::now();
        assert!(check_with_timeout(
            &script,
            dir.path().to_str().unwrap(),
            Duration::from_millis(50)
        )
        .await
        .unwrap_err()
        .contains("已停止"));
        assert!(started.elapsed() < Duration::from_secs(3));
    }
    #[tokio::test]
    async fn checker_rejects_invalid_and_excessive_output() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("checker.py");
        for body in [
            "print('not JSON')",
            "print('x' * 100000)",
            "raise Exception('secret')",
        ] {
            fs::write(&script, body).unwrap();
            let error = check(&script, dir.path().to_str().unwrap())
                .await
                .unwrap_err();
            assert!(!error.contains("secret"));
        }
    }
    #[tokio::test]
    async fn custom_proposals_never_execute_until_ui_approval_and_survive_restart() {
        let (dir, waits, server) = fixture();
        let spec = input(
            dir.path(),
            "proposal",
            r#"{"status":"ready","summary":"done"}"#,
        );
        let proposal = waits.create(spec).await.unwrap();
        assert_eq!(proposal.status, "awaitingApproval");
        assert!(!proposal.approved);
        assert!(waits.action("proposal", "resume").await.is_err());
        assert!(waits.action("proposal", "check").await.is_err());
        assert!(waits.action("proposal", "approve").await.is_err());
        waits.tick().await.unwrap();
        assert!(waits.list().unwrap().data[0].last_checked_at.is_none());
        assert!(server.calls.lock().unwrap().is_empty());
        let reopened = AsyncWaits {
            store: WaitStore::open(dir.path().join("waits")).unwrap(),
            ..waits
        };
        assert!(reopened
            .review("proposal", proposal.revision + 1, true)
            .await
            .is_err());
        reopened
            .review("proposal", proposal.revision, true)
            .await
            .unwrap();
        reopened.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
    }
    #[tokio::test]
    async fn rejected_and_modified_proposals_cannot_execute() {
        let (dir, waits, server) = fixture();
        let task = waits
            .create(input(
                dir.path(),
                "rejected",
                r#"{"status":"ready","summary":"done"}"#,
            ))
            .await
            .unwrap();
        waits.review(&task.id, task.revision, false).await.unwrap();
        assert!(waits.action(&task.id, "resume").await.is_err());
        let task = waits
            .create(input(
                dir.path(),
                "modified",
                r#"{"status":"ready","summary":"done"}"#,
            ))
            .await
            .unwrap();
        fs::write(waits.store.checker(&task.id), "raise Exception()").unwrap();
        assert!(waits.review(&task.id, task.revision, true).await.is_err());
        waits.tick().await.unwrap();
        assert!(server.calls.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn ci_and_deployment_notify_without_restoring_or_starting_a_thread() {
        let (dir, waits, server) = fixture();
        server.prepare_fail.store(true, Ordering::SeqCst);
        let targets = [
            Target::GitlabCi {
                project: "group/project".into(),
                pipeline: 42,
                sha: "a".repeat(40),
            },
            Target::Sdp {
                service: "dns-api-test-sg".into(),
                environment: "test".into(),
                callback: "123abc".into(),
                sha: "a".repeat(40),
                tasks: vec!["dns-api-test-sg.123.456".into()],
            },
        ];
        for (i, target) in targets.into_iter().enumerate() {
            let mut spec = input(dir.path(), &format!("builtin-{i}"), "{}");
            spec.checker_path.clear();
            spec.target = target;
            spec.thread_id = "claude:ordinary".into();
            let mut task = waits.create(spec).await.unwrap();
            assert!(task.approved);
            task.status = "ready".into();
            task.last_observation = Some("pipeline failed".into());
            task.next_check_at = now() + 300;
            waits.store.update(&task).unwrap();
        }
        waits.tick().await.unwrap();
        let tasks = waits.list().unwrap().data;
        assert!(tasks
            .iter()
            .all(|t| t.status == "notified" && !t.draft_staged && t.turn_id.is_none()));
        waits.stage_draft(&tasks[0].id).unwrap();
        waits.tick().await.unwrap();
        assert!(
            waits
                .list()
                .unwrap()
                .data
                .iter()
                .find(|t| t.id == tasks[0].id)
                .unwrap()
                .draft_staged
        );
        assert!(server.calls.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn sleep_wakes_after_resume_from_sleep_and_does_not_expire_at_seven_days() {
        let (dir, waits, server) = fixture();
        let mut spec = input(dir.path(), "timer", "{}");
        spec.checker_path.clear();
        spec.target = Target::Sleep { wake_at: now() - 1 };
        let (task, _) = waits
            .store
            .create(spec, server.cwd.clone(), now() - 10 * 86400, None)
            .unwrap();
        assert!(task.deadline > now());
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "delivered");
        waits.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
    }
    #[test]
    fn builtins_reject_executables_unknown_fields_and_invalid_identities() {
        assert!(serde_json::from_value::<Target>(
            json!({"type":"sleep","wakeAt":now()+10,"script":"evil"})
        )
        .is_err());
        assert!(Target::GithubCi {
            repo: "--help".into(),
            pr: 1,
            sha: "a".repeat(40)
        }
        .validate(now())
        .is_err());
        let (dir, waits, _) = fixture();
        let mut spec = input(dir.path(), "bad", "{}");
        spec.target = Target::Sleep {
            wake_at: now() + 10,
        };
        assert!(waits
            .store
            .create(spec, server_cwd(dir.path()), now(), None)
            .is_err());
    }
    fn server_cwd(dir: &Path) -> String {
        dir.to_string_lossy().into_owned()
    }
    #[tokio::test]
    async fn legacy_waits_require_reapproval_before_any_check() {
        let (dir, waits, server) = fixture();
        let task = waits
            .create_approved(input(
                dir.path(),
                "legacy",
                r#"{"status":"ready","summary":"done"}"#,
            ))
            .await
            .unwrap();
        let path = dir.path().join("waits/legacy.json");
        let mut old = serde_json::to_value(task).unwrap();
        for key in [
            "target",
            "approved",
            "checkerSource",
            "condition",
            "draftStaged",
        ] {
            old.as_object_mut().unwrap().remove(key);
        }
        fs::write(path, serde_json::to_vec(&old).unwrap()).unwrap();
        waits.tick().await.unwrap();
        let pending = waits.list().unwrap().data[0].clone();
        assert_eq!(pending.status, "awaitingApproval");
        assert!(pending.last_checked_at.is_none());
        assert!(pending.checker_source.unwrap().contains("ready"));
        assert!(server.calls.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn builtin_script_is_a_self_contained_python_program() {
        let dir = tempfile::tempdir().unwrap();
        let target = Target::GitlabCi {
            project: "group/repo".into(),
            pipeline: 42,
            sha: "a".repeat(40),
        };
        let mut script = target.script().unwrap();
        // Test actual native serialization and Python parsing using a fake read-only response.
        script.extend_from_slice(br#"
print(__import__('json').dumps(main(SPEC, lambda *args: '{"id":42,"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","status":"failed"}')))"#);
        let source = String::from_utf8(script)
            .unwrap()
            .replace("if __name__ == '__main__':", "if False:");
        let path = dir.path().join("builtin.py");
        fs::write(&path, source).unwrap();
        let observed = check(&path, dir.path().to_str().unwrap()).await.unwrap();
        assert_eq!(observed.status, "ready");
        assert!(observed.summary.contains("failed"));
    }
    #[tokio::test]
    async fn gitlab_merge_wait_persists_and_wakes_only_when_ready() {
        let (dir, waits, server) = fixture();
        let mut spec = input(dir.path(), "merge-ready", r#"{"status":"ready","summary":"ready"}"#);
        let target = serde_json::json!({
            "type": "gitlabMergeReady",
            "project": "group/repo",
            "mergeRequests": [
                {"iid": 1, "sha": "a".repeat(40), "targetBranch": "main"},
                {"iid": 2, "sha": "b".repeat(40), "targetBranch": "main"}
            ]
        });
        let mut invalid = target.clone();
        invalid["mergeRequests"][1]["iid"] = 1.into();
        assert!(serde_json::from_value::<Target>(invalid).unwrap().validate(now()).is_err());
        let mut invalid = target.clone();
        invalid["mergeRequests"][1]["command"] = "ignored".into();
        assert!(serde_json::from_value::<Target>(invalid).is_err());
        spec.target = serde_json::from_value(target.clone()).unwrap();
        assert_eq!(serde_json::to_value(&spec.target).unwrap(), target);
        spec.checker_path.clear();
        spec.condition.clear();
        let mut task = waits.create(spec).await.unwrap();
        assert!(task.approved);
        assert!(!dir.path().join("waits/merge-ready.json").exists());
        assert!(dir.path().join("waits/merge-ready.wait-v2").is_file());

        for (status, summary, expected) in [
            ("waiting", "CI is still running", "waiting"),
            ("needsAttention", "CI failed", "paused"),
        ] {
            apply_observation(&mut task, Ok(Observation { status: status.into(), summary: summary.into() }), now());
            assert!(waits.store.update(&task).unwrap());
            waits.tick().await.unwrap();
            task = waits.list().unwrap().data.pop().unwrap();
            assert_eq!(task.status, expected);
            assert!(server.calls.lock().unwrap().is_empty());
        }
        let mut task = waits.action("merge-ready", "resume").await.unwrap();
        apply_observation(&mut task, Ok(Observation { status: "ready".into(), summary: "Both MRs ready".into() }), now());
        assert!(waits.store.update(&task).unwrap());
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "delivered");

        let reopened = AsyncWaits {
            store: WaitStore::open(dir.path().join("waits")).unwrap(),
            ..waits
        };
        reopened.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
    }
    #[tokio::test]
    async fn ordinary_claude_custom_wait_preserves_approval_and_busy_delivery_after_restart() {
        let (dir, waits, server) = fixture();
        let mut spec = input(dir.path(), "claude-custom", r#"{"status":"ready","summary":"ready"}"#);
        spec.thread_id = "claude:ordinary".into();
        let task = waits.create(spec).await.unwrap();
        assert_eq!(task.status, "awaitingApproval");
        waits.tick().await.unwrap();
        assert!(server.calls.lock().unwrap().is_empty());
        let waits = AsyncWaits { store:WaitStore::open(dir.path().join("waits")).unwrap(), ..waits };
        waits.review(&task.id, task.revision, true).await.unwrap();
        server.busy.store(true, Ordering::SeqCst);
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "ready");
        assert!(server.calls.lock().unwrap().is_empty());
        server.busy.store(false, Ordering::SeqCst);
        waits.tick().await.unwrap();
        assert_eq!(waits.list().unwrap().data[0].status, "delivered");
        assert_eq!(server.calls.lock().unwrap().len(), 1);
        waits.tick().await.unwrap();
        assert_eq!(server.calls.lock().unwrap().len(), 1);
    }
    #[test]
    fn claude_interrupt_events_pause_only_the_originating_waits() {
        assert_eq!(pause_event_thread(r#"{"method":"turn/interrupted","params":{"sessionId":"claude:ordinary"}}"#),Some(("claude:ordinary".into(),true)));
        assert_eq!(pause_event_thread(r#"{"method":"turn/completed","params":{"sessionId":"claude:ordinary"}}"#),None);
    }

}
