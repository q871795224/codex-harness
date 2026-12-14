//! Only explicit copies are kept. Never fetch history or open the Collab credential store here.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Locator {
    thread_id: String,
    turn_id: String,
    item_id: String,
}

#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Role {
    User,
    Assistant,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Message {
    name: String,
    role: Role,
    text: String,
}

#[derive(Deserialize, Serialize)]
struct Snapshot {
    locator: Locator,
    message: Message,
}

#[tauri::command]
pub async fn superbot_message_reference(
    locator: Locator,
    message: Option<Message>,
) -> Result<Option<Message>, String> {
    access(&crate::store::harness_data_dir()?, locator, message)
}

fn access(
    root: &Path,
    locator: Locator,
    message: Option<Message>,
) -> Result<Option<Message>, String> {
    if !locator.thread_id.starts_with("superbot:")
        || locator.thread_id == "superbot:"
        || [&locator.thread_id, &locator.turn_id, &locator.item_id]
            .iter()
            .any(|s| s.trim().is_empty() || s.len() > 2048)
    {
        return Err("无效的 SuperBot 消息引用".into());
    }
    let dir = root.join("superbot-references");
    let key = Sha256::digest(serde_json::to_vec(&locator).map_err(|_| "无效的消息引用")?);
    let path = dir.join(format!("{key:x}.json"));
    if let Some(message) = message {
        let error = "无法保存 SuperBot 消息引用";
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(&dir).map_err(|_| error)?;
        let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|_| error)?;
        serde_json::to_writer(&mut file, &Snapshot { locator, message }).map_err(|_| error)?;
        file.flush().map_err(|_| error)?;
        file.persist(path).map_err(|_| error)?;
        return Ok(None);
    }
    let data = fs::read(path).map_err(|_| "本机未找到 SuperBot 消息，请在原会话重新复制引用")?;
    let snapshot: Snapshot = serde_json::from_slice(&data).map_err(|_| "SuperBot 消息快照损坏")?;
    if snapshot.locator != locator {
        return Err("SuperBot 消息引用与快照不匹配".into());
    }
    Ok(Some(snapshot.message))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_read_is_scoped_to_all_three_ids() {
        let root = tempfile::tempdir().unwrap();
        let key = || Locator {
            thread_id: "superbot:one".into(),
            turn_id: "turn".into(),
            item_id: "../item".into(),
        };
        let read = |id| access(root.path(), id, None);
        assert!(read(key()).is_err());
        for text in ["first", "更新"] {
            access(
                root.path(),
                key(),
                Some(Message {
                    name: "标题".into(),
                    role: Role::Assistant,
                    text: text.into(),
                }),
            )
            .unwrap();
            let saved = read(key()).unwrap().unwrap();
            assert_eq!(saved.text, text);
            assert_eq!(saved.role, Role::Assistant);
        }
        assert!(read(Locator {
            thread_id: "superbot:two".into(),
            ..key()
        })
        .is_err());
        assert!(read(Locator {
            turn_id: "other".into(),
            ..key()
        })
        .is_err());
        assert!(read(Locator {
            item_id: "other".into(),
            ..key()
        })
        .is_err());
        let file = fs::read_dir(root.path().join("superbot-references"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0);
        }
        fs::write(file, b"bad").unwrap();
        assert!(read(key()).is_err());
    }
}
