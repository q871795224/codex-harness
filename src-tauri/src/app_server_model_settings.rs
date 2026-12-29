use crate::store::HarnessStore;
use serde_json::{json, Map, Value};
use std::hash::{DefaultHasher, Hash, Hasher};
use tokio::sync::{Mutex, MutexGuard};

const SAVE_ERROR: &str = "会话操作已生效，但无法保存模型设置，下次恢复可能使用原设置：";
type Settings = Map<String, Value>;

pub(super) struct ModelSettings {
    locks: [Mutex<()>; 64],
}

impl Default for ModelSettings {
    fn default() -> Self {
        Self {
            locks: std::array::from_fn(|_| Mutex::new(())),
        }
    }
}

impl ModelSettings {
    pub(super) async fn lock(&self, thread: &str) -> MutexGuard<'_, ()> {
        let mut hasher = DefaultHasher::new();
        thread.hash(&mut hasher);
        self.locks[(hasher.finish() % self.locks.len() as u64) as usize]
            .lock()
            .await
    }
}

fn key(thread: &str) -> String {
    format!("threadModelSettings.v1:{thread}")
}

pub(super) fn manages(method: &str) -> bool {
    matches!(
        method,
        "thread/start"
            | "thread/resume"
            | "thread/fork"
            | "thread/settings/update"
            | "thread/delete"
    )
}

pub(super) fn load(store: &HarnessStore, thread: &str) -> Result<Settings, String> {
    let saved = store.get_app_state(&key(thread))?;
    let value = saved
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null);
    Ok(patch(&value, "effort"))
}

fn patch(input: &Value, effort_key: &str) -> Settings {
    let mut settings = Map::new();
    for (source, target) in [("model", "model"), (effort_key, "effort")] {
        if let Some(value) = input
            .get(source)
            .filter(|value| value.as_str().is_some_and(|s| !s.is_empty()))
        {
            settings.insert(target.into(), value.clone());
        }
    }
    if let Some(tier) = input
        .get("serviceTier")
        .filter(|value| value.is_string() || value.is_null())
    {
        settings.insert("serviceTier".into(), tier.clone());
    }
    settings
}

fn same_history(params: &Value) -> bool {
    params["path"].is_null() && params["history"].is_null()
}

pub(super) struct ModelRequest {
    saved: Settings,
    requested: Settings,
    same_history: bool,
    ephemeral: bool,
}

impl ModelRequest {
    pub(super) fn prepare(
        store: &HarnessStore,
        method: &str,
        params: &mut Value,
    ) -> Result<Self, String> {
        let same_history = same_history(params);
        let saved = match params["threadId"].as_str() {
            Some(thread) if same_history && method != "thread/delete" => load(store, thread)?,
            _ => Map::new(),
        };
        if same_history
            && matches!(method, "thread/resume" | "thread/fork")
            && (params["experimentalPredictionMode"].is_null()
                || params["experimentalPredictionMode"] == false)
        {
            for field in ["model", "serviceTier"] {
                if let Some(value) = saved.get(field).filter(|_| params.get(field).is_none()) {
                    params[field] = value.clone();
                }
            }
            if let Some(effort) = saved
                .get("effort")
                .filter(|_| params["config"].get("model_reasoning_effort").is_none())
            {
                if params["config"].is_null() {
                    params["config"] = json!({});
                }
                if let Some(config) = params["config"].as_object_mut() {
                    config.insert("model_reasoning_effort".into(), effort.clone());
                }
            }
        }
        let mut requested = patch(params, "effort");
        if method != "thread/settings/update" {
            if let Some(effort) = params["config"]["model_reasoning_effort"]
                .as_str()
                .filter(|s| !s.is_empty())
            {
                requested.insert("effort".into(), json!(effort));
            }
        }
        Ok(Self {
            saved,
            requested,
            same_history,
            ephemeral: params["ephemeral"] == true,
        })
    }

    pub(super) fn accepted(
        self,
        store: &HarnessStore,
        method: &str,
        thread: Option<&str>,
        response: &Value,
    ) -> Result<(), String> {
        let save = match method {
            "thread/start" | "thread/fork"
                if !self.ephemeral && response["thread"]["ephemeral"] != true =>
            {
                let mut next = self.requested;
                next.extend(patch(response, "reasoningEffort"));
                response["thread"]["id"].as_str().map(|id| (id, next))
            }
            "thread/settings/update" if !self.requested.is_empty() => {
                let mut next = self.saved;
                next.extend(self.requested);
                thread.map(|id| (id, next))
            }
            "thread/resume" if self.same_history && response["thread"]["ephemeral"] != true => {
                let mut next = patch(response, "reasoningEffort");
                next.extend(self.saved.clone());
                next.extend(self.requested);
                thread.filter(|_| next != self.saved).map(|id| (id, next))
            }
            "thread/delete" => thread.map(|id| (id, Map::new())),
            _ => None,
        };
        if let Some((id, settings)) =
            save.filter(|(_, settings)| !settings.is_empty() || method == "thread/delete")
        {
            store
                .set_app_state(&key(id), &Value::Object(settings).to_string())
                .map_err(|error| format!("{SAVE_ERROR}{error}"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accepted(store: &HarnessStore, method: &str, mut params: Value, response: Value) -> Value {
        let thread = params["threadId"].as_str().map(str::to_owned);
        ModelRequest::prepare(store, method, &mut params)
            .unwrap()
            .accepted(store, method, thread.as_deref(), &response)
            .unwrap();
        params
    }

    #[test]
    fn first_turn_and_native_resume_keep_the_selected_model_across_store_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state");
        let store = HarnessStore::open_at(path.clone()).unwrap();
        accepted(
            &store,
            "thread/start",
            json!({"cwd":"/repo","developerInstructions":"private"}),
            json!({
                "thread":{"id":"child"},"model":"astra","reasoningEffort":"medium","serviceTier":null
            }),
        );
        assert_eq!(
            load(&store, "child").unwrap(),
            patch(
                &json!({"model":"astra","effort":"medium","serviceTier":null}),
                "effort"
            )
        );
        accepted(
            &store,
            "thread/settings/update",
            json!({
                "threadId":"child","model":"sol","effort":"high","cwd":"/private"
            }),
            Value::Null,
        );
        drop(store);

        let store = HarnessStore::open_at(path).unwrap();
        let resumed = accepted(
            &store,
            "thread/resume",
            json!({"threadId":"child","excludeTurns":true}),
            json!({
                "thread":{"id":"child"},"model":"sol","reasoningEffort":"high","serviceTier":null
            }),
        );
        assert_eq!(
            resumed,
            json!({
                "threadId":"child","excludeTurns":true,"model":"sol","serviceTier":null,
                "config":{"model_reasoning_effort":"high"}
            })
        );
        assert_eq!(
            super::super::thread_context(&json!({"model":"sol","reasoningEffort":"high"})),
            json!({"model":"sol","effort":"high"})
        );
        assert!(load(&store, "other").unwrap().is_empty());
    }

    #[test]
    fn legacy_settings_restore_without_overriding_fork_parameters_or_other_history() {
        let dir = tempfile::tempdir().unwrap();
        let store = HarnessStore::open_at(dir.path().join("state")).unwrap();
        let resume = accepted(
            &store,
            "thread/resume",
            json!({"threadId":"legacy"}),
            json!({
                "thread":{"id":"legacy"},"model":"old","reasoningEffort":"medium"
            }),
        );
        assert_eq!(resume, json!({"threadId":"legacy"}));
        let separate = json!({"threadId":"legacy","path":"/other/history"});
        assert_eq!(
            accepted(&store, "thread/resume", separate.clone(), Value::Null),
            separate
        );
        let fork = json!({
            "threadId":"legacy","model":"astra","serviceTier":null,
            "config":{"model_reasoning_effort":"high","other":true}
        });
        assert_eq!(
            accepted(
                &store,
                "thread/fork",
                fork.clone(),
                json!({"thread":{"id":"fork"}})
            ),
            fork
        );
        assert_eq!(load(&store, "fork").unwrap()["model"], "astra");
        assert_eq!(load(&store, "fork").unwrap()["effort"], "high");

        accepted(
            &store,
            "thread/delete",
            json!({"threadId":"legacy"}),
            Value::Null,
        );
        assert!(load(&store, "legacy").unwrap().is_empty());
        accepted(
            &store,
            "thread/start",
            json!({"ephemeral":true,"model":"old"}),
            json!({"thread":{"id":"ephemeral"}}),
        );
        assert!(load(&store, "ephemeral").unwrap().is_empty());
    }

    #[test]
    fn ignores_malformed_settings_and_does_not_persist_an_unaccepted_update() {
        let dir = tempfile::tempdir().unwrap();
        let store = HarnessStore::open_at(dir.path().join("state")).unwrap();
        for raw in [
            "broken",
            "null",
            "[]",
            r#"{"model":42,"serviceTier":false}"#,
        ] {
            store.set_app_state(&key("child"), raw).unwrap();
            assert!(load(&store, "child").unwrap().is_empty());
        }
        let mut rejected = json!({"threadId":"child","model":"unknown","effort":"high"});
        let _ = ModelRequest::prepare(&store, "thread/settings/update", &mut rejected).unwrap();
        assert!(load(&store, "child").unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_resume_waits_for_an_in_flight_update_on_the_same_thread() {
        let settings = ModelSettings::default();
        let held = settings.lock("child").await;
        let resume = settings.lock("child");
        tokio::pin!(resume);
        assert!(futures_util::poll!(&mut resume).is_pending());
        drop(held);
        let _resumed = resume.await;
    }
}
