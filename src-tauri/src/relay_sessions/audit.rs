//! Whitelist metadata. Tool arguments, errors and conversation text are never logged.
use super::*;

fn id(value: &Value) -> Option<&str> {
    value.as_str().filter(|v| {
        v.len() <= 120
            && v.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-:.".contains(&c))
    })
}
fn metadata(params: &Value, result: &Result<Value, String>) -> Value {
    let args = &params["arguments"];
    let v = result.as_ref().ok().unwrap_or(&Value::Null);
    let tool = params["tool"].as_str().filter(|s| is_tool(s));
    let mut meta = json!({"tool":tool,"parent":id(&params["threadId"]),"batch":id(&params["turnId"]),"callId":id(&params["callId"]),
        "ok":result.is_ok(),"child":id(&v["threadId"]).or_else(||id(&args["threadId"])),
        "childTurn":id(&v["turnId"]).or_else(||id(&args["turnId"])),"resultBytes":v.to_string().len()});
    match tool {
        Some(READ) => {
            meta["all"] = json!(args["all"] == true);
            meta["continuation"] = json!(args["cursor"].is_string());
            meta["omittedOlder"] = v["omittedOlder"].clone();
            meta["more"] = json!(v["nextCursor"].is_string());
        }
        Some(SPAWN | SEND) => {
            meta["chars"] = json!(args["task"]
                .as_str()
                .or(args["message"].as_str())
                .unwrap_or("")
                .chars()
                .count());
            meta["callbackWarning"] = json!(!v["callbackWarning"].is_null());
        }
        Some(WAIT) => {
            meta["status"] = v["status"].clone();
            meta["clipped"] = json!(v["reports"]
                .as_str()
                .unwrap_or("")
                .matches("…（已截断，共 ")
                .count());
        }
        _ => {}
    }
    meta
}
impl RelaySessions {
    pub(super) fn audit(&self, params: &Value, result: &Result<Value, String>) {
        let log = &self.server.diagnostics;
        log.record("info", "relay", "tool.completed", metadata(params, result));
        if let Ok(value) = result {
            let key = match params["tool"].as_str() {
                Some(READ) => "turns",
                Some(LIST) => "children",
                Some(ARCHIVE | RESTORE) => "results",
                _ => return,
            };
            if let Some(rows) = value[key].as_array() {
                // Diagnostics caps arrays at 16 entries.
                for chunk in rows.chunks(16) {
                    let entries: Vec<_> = chunk
                        .iter()
                        .map(|row| {
                            let seen = key == "turns"
                                && row["continued"] != true
                                && row["status"] != "执行中";
                            json!({
                                "id": id(&row["threadId"]).or_else(|| id(&row["turnId"])),
                                "status": row["status"], "unread": row["unreadDirectTurns"],
                                "continued": row["continued"], "ok": row["ok"],
                                "offset": row["offset"], "markedSeen": seen
                            })
                        })
                        .collect();
                    log.record(
                        "info",
                        "relay",
                        "tool.rows",
                        json!({"callId":id(&params["callId"]),"kind":key,"entries":entries}),
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn audit_has_no_body_or_error() {
        let params = json!({"tool":SEND,"threadId":"parent","arguments":{"threadId":"child","message":"私密文本"}});
        let fields = metadata(&params, &Err("私密错误".into()));
        assert_eq!(fields["chars"], 4);
        assert_eq!(fields["child"], "child");
        assert!(!fields.to_string().contains("私密"));
    }
}
