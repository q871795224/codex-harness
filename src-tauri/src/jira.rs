use std::{collections::HashMap, path::PathBuf, time::Duration};
use tokio::process::Command;

fn valid_key(key: &str) -> bool {
    let Some((project, number)) = key.split_once('-') else {
        return false;
    };
    (2..=32).contains(&project.len())
        && project.as_bytes()[0].is_ascii_uppercase()
        && project
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
        && (1..=12).contains(&number.len())
        && number.bytes().all(|b| b.is_ascii_digit())
}

fn summaries(bytes: &[u8], keys: &[String]) -> Result<HashMap<String, String>, String> {
    let data: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| "无效的 Jira 响应")?;
    Ok(data["issues"]
        .as_array()
        .ok_or("缺少 Jira issues")?
        .iter()
        .filter_map(|issue| {
            let key = issue["key"].as_str()?;
            let title = issue["fields"]["summary"].as_str()?.trim();
            (keys.iter().any(|k| k == key) && !title.is_empty())
                .then(|| (key.to_owned(), title.to_owned()))
        })
        .collect())
}

#[tauri::command]
pub async fn jira_summaries(keys: Vec<String>) -> Result<HashMap<String, String>, String> {
    if keys.is_empty() || keys.len() > 40 || !keys.iter().all(|key| valid_key(key)) {
        return Err("无效的 Jira 单号".into());
    }
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("找不到 HOME")?);
    let mut cmd = Command::new(home.join(".local/bin/atlassian-api"));
    cmd.current_dir(home)
        .kill_on_drop(true)
        .args([
            "jira-search",
            "--fields",
            "summary",
            "--limit",
            "40",
            "--jql",
        ])
        .arg(format!("key in ({})", keys.join(",")));
    let output = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| "Jira 查询超时")?
        .map_err(|_| "无法启动 atlassian-api")?;
    if !output.status.success() {
        return Err("Jira 查询失败".into());
    }
    summaries(&output.stdout, &keys)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn jira_keys_are_literals() {
        assert!(valid_key("SPPE-19112"));
        for key in [
            "",
            "A-1",
            "123-4",
            "ABC-1) OR (key=XYZ-2",
            "ABC-3\n",
            "SPPE-",
        ] {
            assert!(!valid_key(key));
        }
    }

    #[test]
    fn jira_returns_only_requested_titles() {
        let data = br#"{"issues":[{"key":"ABC-1","fields":{"summary":" test ","description":"private"}},{"key":"ABC-2","fields":{"summary":"other"}}]}"#;
        assert_eq!(
            summaries(data, &["ABC-1".into()]).unwrap(),
            HashMap::from([("ABC-1".into(), "test".into())])
        );
        assert!(summaries(b"{}", &[]).is_err());
    }
}
