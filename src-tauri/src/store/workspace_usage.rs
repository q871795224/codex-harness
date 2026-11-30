use super::{now_ms, HarnessStore};
use crate::diagnostics::DiagnosticLog;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::sync::Arc;

const WINDOW_MS: i64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Debug, Serialize)]
pub(crate) struct WorkspaceUsage {
    pub root: String,
    pub turns: i64,
}

pub(super) fn initialize(connection: &Connection) -> Result<(), String> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS workspace_turn_usage (
            provider TEXT NOT NULL,
            turn_id TEXT NOT NULL,
            workspace_root TEXT NOT NULL,
            accepted_at INTEGER NOT NULL,
            PRIMARY KEY (provider, turn_id)
        );
        CREATE INDEX IF NOT EXISTS workspace_turn_usage_accepted ON workspace_turn_usage(accepted_at);",
    ).map_err(|error| error.to_string())
}

pub(crate) fn counts_turn_source(source: Option<&str>) -> bool {
    matches!(source, None | Some("seatalk" | "conversation-restart" | "continue-after-failure"))
}

// Recording must never turn an accepted conversation request into a failed send.
pub(crate) fn record_turn_usage(
    store: Arc<HarnessStore>,
    diagnostics: Arc<DiagnosticLog>,
    provider: &'static str,
    turn_id: String,
    cwd: String,
) {
    let accepted_at = now_ms();
    tauri::async_runtime::spawn_blocking(move || {
        let root = crate::git_workspace::resolve_workspace(&cwd)
            .map(|workspace| workspace.root)
            .unwrap_or(cwd);
        if store.record_workspace_turn(provider, &turn_id, &root, accepted_at).is_err() {
            diagnostics.record("error", "workspace-usage", "record.failed", serde_json::json!({}));
        }
    });
}

impl HarnessStore {
    fn record_workspace_turn(&self, provider: &str, turn: &str, root: &str, at: i64) -> Result<(), String> {
        self.connection.lock().map_err(|e| e.to_string())?.execute(
            "INSERT OR IGNORE INTO workspace_turn_usage VALUES (?1, ?2, ?3, ?4)",
            params![provider, turn, root, at],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn workspace_usage(&self) -> Result<Vec<WorkspaceUsage>, String> {
        self.workspace_usage_at(now_ms())
    }

    fn workspace_usage_at(&self, now: i64) -> Result<Vec<WorkspaceUsage>, String> {
        let connection = self.connection.lock().map_err(|e| e.to_string())?;
        let mut statement = connection.prepare(
            "SELECT workspace_root, COUNT(*) FROM workspace_turn_usage
             WHERE accepted_at > ?1 AND accepted_at <= ?2 GROUP BY workspace_root",
        ).map_err(|e| e.to_string())?;
        let rows = statement.query_map(params![now - WINDOW_MS, now], |row| {
            Ok(WorkspaceUsage { root: row.get(0)?, turns: row.get(1)? })
        }).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests::TestDir;

    #[test]
    fn persists_and_deduplicates_accepted_turns_across_providers() {
        let directory = TestDir::new();
        let store = HarnessStore::open_at(directory.0.clone()).unwrap();
        store.record_workspace_turn("codex", "same", "/a/repo", 100).unwrap();
        store.record_workspace_turn("codex", "same", "/b/repo", 101).unwrap();
        store.record_workspace_turn("claude", "same", "/a/repo", 102).unwrap();
        drop(store);
        let reopened = HarnessStore::open_at(directory.0.clone()).unwrap();
        let usage = reopened.workspace_usage_at(103).unwrap();
        assert_eq!(usage.len(), 1);
        assert_eq!(usage[0].root, "/a/repo");
        assert_eq!(usage[0].turns, 2);
    }

    #[test]
    fn counts_only_the_rolling_thirty_day_window_and_keeps_full_paths_distinct() {
        let directory = TestDir::new();
        let store = HarnessStore::open_at(directory.0.clone()).unwrap();
        let now = WINDOW_MS * 2;
        for (turn, root, at) in [
            ("expired", "/a/repo", now - WINDOW_MS),
            ("inside", "/a/repo", now - WINDOW_MS + 1),
            ("today", "/b/repo", now),
            ("future", "/b/repo", now + 1),
        ] { store.record_workspace_turn("codex", turn, root, at).unwrap(); }
        let usage = store.workspace_usage_at(now).unwrap();
        assert_eq!(usage.len(), 2);
        assert!(usage.iter().all(|row| row.turns == 1));
        let later = store.workspace_usage_at(now + WINDOW_MS).unwrap();
        assert_eq!(later.len(), 1);
        assert_eq!(later[0].root, "/b/repo");
        assert_eq!(later[0].turns, 1);
    }

    #[test]
    fn excludes_background_generation_and_job_sources() {
        for source in [None, Some("seatalk"), Some("continue-after-failure"), Some("conversation-restart")] {
            assert!(counts_turn_source(source));
        }
        for source in ["thread-title", "workspace-router", "workspace-router-summary", "recap", "memory-save", "quick-agent", "async-wait", "harness-assistant"] {
            assert!(!counts_turn_source(Some(source)));
        }
    }
}
