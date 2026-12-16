//! Shared local management listener and project proposal validation.
//! Project tools call validation directly; legacy project HTTP routes are removed.

use crate::project_doc_proposals::{self, ProposalQueue};
use crate::project_doc_store::{ProjectDocStore, WriteOutcome};
use crate::management::{Management, ManagementRequest, RELAY_LIST_WORKSPACES, RELAY_READ_REFERENCE, RELAY_SELECT_WORKSPACE};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::Arc};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const MAX_BODY_BYTES: usize = 256 * 1024;
const ENDPOINT_STATE_FILE: &str = "management-server.json";

/// 线程绑定信息（供 /propose 校验 project 是否真绑在该 thread 上）。
/// 绑定存在 state.sqlite 的 appState 里，这里注入一个查询闭包，避免本模块直接依赖 store 细节。
pub type ThreadProjectLookup = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProposeRequest {
    pub(crate) thread_id: String,
    pub(crate) project_id: String,
    pub(crate) section: String,
    pub(crate) content: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposeResponse {
    pub queued: bool,
    /// 追加区=true（已直接落盘）；受控区=false（待审批）。
    pub applied: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_seq: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// 处理一次 propose 的核心逻辑（与传输解耦，便于单测）。
/// 返回 (HTTP 状态码, body)。
pub fn handle_propose(
    store: &ProjectDocStore,
    proposals: &ProposalQueue,
    lookup: &ThreadProjectLookup,
    req: &ProposeRequest,
) -> (u16, Value) {
    // 校验：project 必须真绑在该 thread（防 Agent 传错/越权写别的项目）。
    match lookup(&req.thread_id) {
        Some(bound) if bound == req.project_id => {}
        Some(_) => {
            return (403, json!({ "error": format!("项目 {} 未绑定在会话 {}", req.project_id, req.thread_id) }))
        }
        None => {
            return (404, json!({ "error": format!("会话 {} 未绑定任何项目", req.thread_id) }))
        }
    }
    let section = req.section.trim().to_string();
    let content = req.content.trim().to_string();
    if content.is_empty() {
        return (400, json!({ "error": "内容为空" }));
    }

    let is_append = matches!(section.as_str(), "log" | "decisions" | "openQuestions");
    let is_controlled = section == "status";
    if !is_append && !is_controlled {
        return (400, json!({ "error": format!("未知分区 `{section}`") }));
    }

    let current_seq = match store.get_project(&req.project_id) {
        Ok(meta) => meta.current_seq,
        Err(e) => return (404, json!({ "error": e })),
    };

    if is_append {
        // 追加区：免审批直落盘（seq CAS 在 store 内兜底）。
        match store.write_section(&req.project_id, &section, None, &content, &req.thread_id, "Agent 经项目工具追加") {
            Ok(WriteOutcome::Applied { new_seq, .. }) => {
                (200, json!(ProposeResponse { queued: true, applied: true, new_seq: Some(new_seq), reason: None }))
            }
            Ok(WriteOutcome::Conflict { .. }) => (409, json!({ "error": "追加写入冲突" })),
            Err(e) => (500, json!({ "error": e })),
        }
    } else {
        // 受控区：入待审批队列，base_seq 用入队时的当前 seq。
        let proposal = project_doc_proposals::new_proposal(
            &req.project_id,
            &req.thread_id,
            &section,
            &content,
            current_seq,
        );
        let id = proposal.id.clone();
        match proposals.enqueue(&proposal) {
            Ok(()) => (202, json!({ "queued": true, "applied": false, "proposalId": id, "baseSeq": current_seq })),
            Err(e) => (500, json!({ "error": e })),
        }
    }
}

/// Harness owns the listener and endpoint registration for its entire lifetime.
pub struct ProjectDocServer {
    port: u16,
    task: tokio::task::JoinHandle<()>,
    _endpoint: EndpointRegistration,
}

impl ProjectDocServer {
    pub fn port(&self) -> Result<u16, String> {
        if self.task.is_finished() {
            return Err("项目文档服务已停止，请重启 Harness".into());
        }
        Ok(self.port)
    }
}

impl Drop for ProjectDocServer {
    fn drop(&mut self) {
        self.task.abort();
        // EndpointRegistration removes only this instance's registration.
    }
}

struct EndpointRegistration {
    path: PathBuf,
    body: String,
}

impl EndpointRegistration {
    fn publish_value(dir: &Path, filename: &str, value: Value) -> Result<Self, String> {
        let path = dir.join(filename);
        let body = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?;
        let registration = Self { path, body };
        let _lock = registration.lock()?;
        // Rename in the same directory: CLI readers never see partial JSON.
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut file, registration.body.as_bytes()).map_err(|e| e.to_string())?;
        file.persist(&registration.path).map_err(|e| format!("无法写入项目文档服务端点: {e}"))?;
        Ok(registration)
    }

    fn lock(&self) -> Result<std::fs::File, String> {
        let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true)
            .open(self.path.with_extension("lock")).map_err(|e| e.to_string())?;
        file.lock().map_err(|e| e.to_string())?;
        Ok(file)
    }
}

impl Drop for EndpointRegistration {
    fn drop(&mut self) {
        let Ok(_lock) = self.lock() else { return };
        if std::fs::read_to_string(&self.path).ok().as_ref() == Some(&self.body) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Called by native setup; project document operations are provider tools only.
pub async fn serve(endpoint_dir: &Path, management: Option<Arc<Management>>) -> Result<ProjectDocServer, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("无法绑定本地项目文档服务: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let endpoint = EndpointRegistration::publish_value(endpoint_dir, ENDPOINT_STATE_FILE, json!({
        "baseUrl": format!("http://127.0.0.1:{port}"),
        "token": management.as_ref().map(|manager| &manager.token),
        "pid": std::process::id(),
        "protocolVersion": 1,
        "harnessVersion": env!("CARGO_PKG_VERSION"),
    }))?;
    let task = tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let management = management.clone();
                    tokio::spawn(async move {
                        let _ = tokio::time::timeout(std::time::Duration::from_secs(75),
                            handle_connection(stream, management)).await;
                    });
                }
                Err(error) => {
                    eprintln!("项目文档服务接受连接失败，将重试: {error}");
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                }
            }
        }
    });
    Ok(ProjectDocServer { port, task, _endpoint: endpoint })
}

/// 处理单个连接：解析请求行 + 头 + 体，路由到 handler，写响应。
async fn handle_connection(
    mut stream: tokio::net::TcpStream,
    management: Option<Arc<Management>>,
) -> Result<(), String> {
    let mut buffer = Vec::with_capacity(8 * 1024);
    let mut chunk = [0_u8; 8 * 1024];
    // 读到头结束（\r\n\r\n）为止。
    let header_end = loop {
        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|e| format!("读取请求失败: {e}"))?;
        if n == 0 {
            return Err("连接提前关闭".to_string());
        }
        buffer.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_subsequence(&buffer, b"\r\n\r\n") {
            break pos;
        }
        if buffer.len() > 64 * 1024 {
            return Err("请求头过大".to_string());
        }
    };

    let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_uppercase();
    let raw_path = parts.next().unwrap_or("").to_string();

    let mut content_length = 0_usize;
    let mut authorization = String::new();
    let mut has_origin = false;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse().unwrap_or(0);
            }
            if name.trim().eq_ignore_ascii_case("authorization") { authorization = value.trim().to_string(); }
            if name.trim().eq_ignore_ascii_case("origin") { has_origin = true; }
        }
    }
    if content_length > MAX_BODY_BYTES {
        return write_response(&mut stream, 413, json!({ "error": "请求体过大" })).await;
    }

    // 体可能已部分随头一起到达；补齐到 content_length。
    let body_start = header_end + 4;
    while buffer.len() - body_start < content_length {
        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|e| format!("读取请求体失败: {e}"))?;
        if n == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..n]);
    }
    let body = &buffer[body_start..std::cmp::min(buffer.len(), body_start + content_length)];

    // 路由。
    let path = raw_path.split('?').next().unwrap_or("");
    let (status, payload) = match (method.as_str(), path) {
        ("POST", "/management/call") => {
            match management {
                Some(manager) if !has_origin && authorization == format!("Bearer {}", manager.token) => {
                    match serde_json::from_slice::<ManagementRequest>(body) {
                        Ok(request) if matches!(request.method.as_str(), RELAY_READ_REFERENCE | RELAY_SELECT_WORKSPACE | RELAY_LIST_WORKSPACES) =>
                            (400, json!({"error": "不支持的管理操作"})),
                        Ok(request) => manager.call(request).await,
                        Err(error) => (400, json!({"error": format!("管理请求无效: {error}")})),
                    }
                }
                Some(_) => (403, json!({"error": "管理入口认证失败"})),
                None => (404, json!({"error": "本实例不支持管理入口"})),
            }
        }
        _ => (404, json!({ "error": "未知端点" })),
    };

    write_response(&mut stream, status, payload).await
}

async fn write_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    payload: Value,
) -> Result<(), String> {
    let body = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Internal Server Error",
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(response.as_bytes())
        .await
        .map_err(|e| format!("写响应失败: {e}"))
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_doc_proposals::ProposalQueue;
    use rusqlite::Connection;

    fn lookup_binding(pairs: &[(&str, &str)]) -> ThreadProjectLookup {
        let map: std::collections::HashMap<String, String> = pairs
            .iter()
            .map(|(t, p)| (t.to_string(), p.to_string()))
            .collect();
        Arc::new(move |thread_id: &str| map.get(thread_id).cloned())
    }

    fn stores() -> (tempfile::TempDir, ProjectDocStore, ProposalQueue) {
        let dir = tempfile::tempdir().unwrap();
        let store = ProjectDocStore::open_at(dir.path().to_path_buf()).unwrap();
        let proposals = ProposalQueue::open_at(Connection::open_in_memory().unwrap()).unwrap();
        (dir, store, proposals)
    }

    fn req(thread: &str, project: &str, section: &str, content: &str) -> ProposeRequest {
        ProposeRequest {
            thread_id: thread.into(),
            project_id: project.into(),
            section: section.into(),
            content: content.into(),
        }
    }

    #[tokio::test]
    async fn legacy_project_http_routes_are_not_available() {
        let (dir, _store, _proposals) = stores();
        _store.create_project("p", "P").unwrap();
        let server = serve(dir.path(), None).await.unwrap();
        let base = format!("http://127.0.0.1:{}", server.port().unwrap());
        let client = reqwest::Client::new();
        for path in ["/propose", "/entries"] {
            assert_eq!(client.post(format!("{base}{path}")).json(&json!({"threadId":"t","projectId":"p","section":"log","content":"must not write"})).send().await.unwrap().status(), 404);
        }
        assert_eq!(client.get(format!("{base}/read?project_id=p")).send().await.unwrap().status(), 404);
        assert!(!dir.path().join("project-doc-server.json").exists());
        assert!(!_store.read_doc("p").unwrap().content.contains("must not write"));
    }

    #[tokio::test]
    async fn management_requires_token_and_dispatches_to_application_services() {
        let (dir, _store, _proposals) = stores();
        let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        let manager = Arc::new(Management::new(Arc::new(move |request| {
            sender.send(request.clone()).map_err(|e| e.to_string())
        })).unwrap());
        manager.set_ready(true).unwrap();
        let server = serve(dir.path(), Some(manager.clone())).await.unwrap();
        let endpoint_path = dir.path().join("management-server.json");
        let endpoint: Value = serde_json::from_str(&std::fs::read_to_string(&endpoint_path).unwrap()).unwrap();
        assert_eq!(endpoint["token"], manager.token);
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&endpoint_path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let url = format!("http://127.0.0.1:{}/management/call", server.port().unwrap());
        let client = reqwest::Client::new();
        let request = json!({"requestId": "fixture", "method": "plugins.setEnabled", "params": {"enabled": false}});
        assert_eq!(client.post(&url).json(&request).send().await.unwrap().status(), 403);
        assert_eq!(client.post(&url).bearer_auth(&manager.token).header("Origin", "http://example.com")
            .json(&request).send().await.unwrap().status(), 403);
        assert!(receiver.try_recv().is_err());
        let response = client.post(&url).bearer_auth(&manager.token).json(&request).send();
        let executor = async {
            let event = receiver.recv().await.unwrap();
            assert_eq!(event.method, "plugins.setEnabled");
            manager.respond(&event.request_id, Some(json!({"enabled": false})), None).unwrap();
        };
        let (response, _) = tokio::join!(response, executor);
        assert_eq!(response.unwrap().json::<Value>().await.unwrap()["result"]["enabled"], false);
        drop(server);
        assert!(!endpoint_path.exists());
    }

    #[tokio::test]
    async fn startup_replaces_stale_endpoint_and_serves_without_a_thread_binding() {
        let (dir, _store, _proposals) = stores();
        _store.create_project("p1", "Demo").unwrap();
        let path = dir.path().join(ENDPOINT_STATE_FILE);
        std::fs::write(&path, r#"{"baseUrl":"http://127.0.0.1:1"}"#).unwrap();
        let server = serve(dir.path(), None).await.unwrap();
        let port = server.port().unwrap();
        let endpoint: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(endpoint["baseUrl"], format!("http://127.0.0.1:{port}"));
        let client = reqwest::Client::new();
        let response = client.get(format!("http://127.0.0.1:{port}/read?project_id=p1"))
            .send().await.unwrap();
        assert_eq!(response.status(), 404);
        let response = client.post(format!("http://127.0.0.1:{port}/propose"))
            .header("Content-Type", "application/json")
            .body(r#"{"threadId":"unbound","projectId":"p1","section":"log","content":"test"}"#)
            .send().await.unwrap();
        assert_eq!(response.status(), 404); // Legacy transport paths remain unavailable.
        drop(server);
        assert!(!path.exists());
        // abort() schedules cancellation; a single yield does not guarantee that
        // the task has dropped its listener (or forked children have exec'd).
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await.expect("project document listener did not close after server drop");
    }

    #[tokio::test]
    async fn older_instance_exit_preserves_newer_instance_endpoint() {
        let (dir, _store, _proposals) = stores();
        let first = serve(dir.path(), None).await.unwrap();
        let second = serve(dir.path(), None).await.unwrap();
        let path = dir.path().join(ENDPOINT_STATE_FILE);
        let current = std::fs::read_to_string(&path).unwrap();
        drop(first);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), current);
        assert!(tokio::net::TcpStream::connect(("127.0.0.1", second.port().unwrap())).await.is_ok());
        drop(second);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn older_instance_cannot_remove_new_management_endpoint() {
        let (dir, _store, _proposals) = stores();
        let manager = || Arc::new(Management::new(Arc::new(|_| Ok(()))).unwrap());
        let first = serve(dir.path(), Some(manager())).await.unwrap();
        let second = serve(dir.path(), Some(manager())).await.unwrap();
        let path = dir.path().join("management-server.json");
        let current = std::fs::read_to_string(&path).unwrap();
        drop(first);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), current);
        drop(second);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn startup_reports_endpoint_publication_failure() {
        let (dir, _store, _proposals) = stores();
        std::fs::create_dir(dir.path().join(ENDPOINT_STATE_FILE)).unwrap();
        assert!(serve(dir.path(), None).await.is_err());
    }

    #[test]
    fn propose_append_writes_directly() {
        let (_d, store, proposals) = stores();
        store.create_project("p1", "Demo").unwrap();
        let lookup = lookup_binding(&[("t1", "p1")]);
        let (status, body) = handle_propose(&store, &proposals, &lookup, &req("t1", "p1", "log", "进展一条"));
        assert_eq!(status, 200);
        assert_eq!(body["applied"], true);
        assert!(store.read_doc("p1").unwrap().content.contains("进展一条"));
        assert_eq!(proposals.list_pending("p1").unwrap().len(), 0);
    }

    #[test]
    fn propose_status_enqueues_with_current_seq() {
        let (_d, store, proposals) = stores();
        store.create_project("p1", "Demo").unwrap();
        store.write_section("p1", "status", Some(0), "已有", "user", "init").unwrap();
        let lookup = lookup_binding(&[("t1", "p1")]);
        let (status, body) = handle_propose(&store, &proposals, &lookup, &req("t1", "p1", "status", "### run: 新状态"));
        assert_eq!(status, 202);
        assert_eq!(body["applied"], false);
        // 未落盘（待人审批），进了队列，base_seq 是当前 seq=1。
        assert!(!store.read_doc("p1").unwrap().content.contains("新状态"));
        let pending = proposals.list_pending("p1").unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].base_seq, 1);
        assert_eq!(pending[0].content, "### run: 新状态");
    }

    #[test]
    fn propose_rejects_unbound_or_mismatched_project() {
        let (_d, store, proposals) = stores();
        store.create_project("p1", "Demo").unwrap();
        let lookup = lookup_binding(&[("t1", "p1")]);
        // 会话绑的是 p1，却来写 p2 → 403。
        let (status, _) = handle_propose(&store, &proposals, &lookup, &req("t1", "p2", "log", "x"));
        assert_eq!(status, 403);
        // 会话没绑项目 → 404。
        let (status, _) = handle_propose(&store, &proposals, &lookup, &req("t9", "p1", "log", "x"));
        assert_eq!(status, 404);
    }

    #[test]
    fn propose_rejects_unknown_section_and_empty_content() {
        let (_d, store, proposals) = stores();
        store.create_project("p1", "Demo").unwrap();
        let lookup = lookup_binding(&[("t1", "p1")]);
        let (status, _) = handle_propose(&store, &proposals, &lookup, &req("t1", "p1", "random", "x"));
        assert_eq!(status, 400);
        let (status, _) = handle_propose(&store, &proposals, &lookup, &req("t1", "p1", "log", "   "));
        assert_eq!(status, 400);
    }

}
