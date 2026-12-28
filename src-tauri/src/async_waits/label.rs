use super::{Changed, WaitStore, WaitTask};
use serde_json::{json, Value};
use std::time::Duration;

fn payload(title: &str, condition: &str) -> Value {
    let input = json!({ "title": title, "condition": condition });
    json!({
        "temperature": 0,
        "max_tokens": 384,
        "stream": false,
        "extra_body": {"google": {"thinking_config": {"thinking_level": "low"}}},
        "messages": [
            {"role": "system", "content": include_str!("label.prompt.txt")},
            {"role": "user", "content": input.to_string()}
        ]
    })
}

fn validated(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty()
        || text.chars().count() > 30
        || text.chars().any(char::is_control)
        || text.starts_with(['{', '[', '`'])
    {
        return None;
    }
    Some(text.to_owned())
}

pub(super) fn generate(task: &WaitTask, store: WaitStore, changed: Changed) {
    let Some(secrets) = store.secrets_path() else {
        return;
    };
    let id = task.id.clone();
    let request = payload(&task.title, &task.condition);
    tauri::async_runtime::spawn(async move {
        let result = crate::compass::chat(
            &secrets,
            "gemini-3.8-flash",
            request,
            Duration::from_secs(8),
            |_| {},
        )
        .await;
        if let Some(label) = result.ok().and_then(|text| validated(&text)) {
            if store.save_label(&id, label).is_ok() {
                changed();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_title_and_condition_are_sent_and_unusable_labels_fall_back() {
        let request = payload("MR", "!1684 merged");
        let input: Value =
            serde_json::from_str(request["messages"][1]["content"].as_str().unwrap()).unwrap();
        assert_eq!(input, json!({"title":"MR","condition":"!1684 merged"}));
        assert_eq!(
            validated("  !1684 是否已合入？\n").as_deref(),
            Some("!1684 是否已合入？")
        );
        for invalid in ["", "a\nb", "{}", &"长".repeat(31)] {
            assert!(validated(invalid).is_none());
        }
    }
}
