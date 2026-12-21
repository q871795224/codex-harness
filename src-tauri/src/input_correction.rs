use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

pub const MODEL: &str = "gemini-3.8-flash";
static REQUESTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
const INSTRUCTIONS: &str = include_str!("input_correction.prompt.txt");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    text: String,
    context: String,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Replacement {
    before: String,
    after: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Output {
    edits: Vec<Replacement>,
}

fn validate_input(input: &Input) -> Result<(), String> {
    if input.text.trim().is_empty()
        || input.text.encode_utf16().count() > 2048
        || input.context.encode_utf16().count() > 4096
    {
        return Err("输入纠正片段超出限制".into());
    }
    Ok(())
}

fn payload(input: &Input) -> Value {
    json!({
        "model": MODEL,
        "messages": [
            {"role":"system","content":INSTRUCTIONS},
            {"role":"user","content":json!({"text":input.text,"context":input.context}).to_string()}
        ],
        "temperature":0,"stream":false,"max_tokens":1024,
        "extra_body":{"google":{"thinking_config":{"thinking_level":"low"}}}
    })
}

fn numbers(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        i += 1;
        while i < bytes.len()
            && (bytes[i].is_ascii_digit()
                || bytes[i] == b'.' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit())
        {
            i += 1;
        }
        tokens.push(&text[start..i]);
    }
    tokens
}

fn tokens(text: &str) -> Vec<&str> {
    text.split(|ch: char| !ch.is_ascii_alphanumeric() && !"_-./:@+\\".contains(ch))
        .map(|token| token.trim_matches(['.', ':', '+']))
        .filter(|token| !token.is_empty())
        .collect()
}

fn structured(token: &str) -> bool {
    token.contains(['_', '-', '/', ':', '@', '+', '\\', '.'])
}
fn known(token: &str) -> bool {
    matches!(
        token.to_ascii_lowercase().as_str(),
        "codex"
            | "harness"
            | "compass"
            | "claude"
            | "gemini"
            | "gpt"
            | "deepseek"
            | "glm"
            | "kimi"
            | "qwen"
            | "minimax"
            | "swp"
            | "agw"
            | "opsgw"
            | "cmdb"
            | "sam"
            | "dns"
            | "httpdns"
            | "dpdkdns"
            | "cachecloud"
            | "unbound"
            | "noti"
            | "sre"
            | "sop"
            | "mcp"
            | "cli"
            | "api"
            | "sdk"
            | "sync"
            | "async"
            | "luna"
            | "sol"
            | "astra"
            | "terra"
    ) || (2..=12).contains(&token.len()) && token.bytes().all(|ch| ch.is_ascii_uppercase())
}

fn safe(edit: &Replacement) -> bool {
    if edit.before.is_empty() || edit.before == edit.after || edit.before.contains("[受保护内容]")
        || edit.after.contains("[受保护内容]")
        || edit.before.encode_utf16().count() > 120 || edit.after.encode_utf16().count() > 120
        || edit.after.chars().any(|ch| ch.is_control() || matches!(ch, '\u{00ad}' | '\u{061c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'))
        || numbers(&edit.before) != numbers(&edit.after)
    { return false; }
    let before = tokens(&edit.before);
    let after = tokens(&edit.after);
    let before_structured: Vec<_> = before.iter().filter(|t| structured(t)).copied().collect();
    let after_structured: Vec<_> = after.iter().filter(|t| structured(t)).copied().collect();
    if before_structured != after_structured {
        return false;
    }
    // New recognized names may correct Chinese ASR (安棒→Unbound); existing names cannot disappear.
    for token in before.iter().filter(|t| known(t)) {
        if before
            .iter()
            .filter(|t| t.eq_ignore_ascii_case(token))
            .count()
            > after
                .iter()
                .filter(|t| t.eq_ignore_ascii_case(token))
                .count()
        {
            return false;
        }
    }
    true
}

fn parse_output(text: &str, raw: &str) -> Result<(Vec<Replacement>, usize), String> {
    let raw = raw.trim();
    let raw = raw
        .strip_prefix("```json")
        .or_else(|| raw.strip_prefix("```"))
        .and_then(|body| body.trim().strip_suffix("```"))
        .unwrap_or(raw)
        .trim();
    let output: Output = serde_json::from_str(raw).map_err(|_| "模型纠正输出格式无效")?;
    if output.edits.len() > 8 {
        return Err("模型纠正修改过多".into());
    }
    let proposed_count = output.edits.len();
    let mut spans = Vec::new();
    let mut edits = Vec::new();
    for edit in output.edits {
        if !safe(&edit) {
            continue;
        }
        let mut matches = text.match_indices(&edit.before);
        let Some((start, _)) = matches.next() else {
            continue;
        };
        if matches.next().is_some() {
            continue;
        }
        let end = start + edit.before.len();
        if spans.iter().any(|(a, b)| start < *b && end > *a) {
            continue;
        }
        spans.push((start, end));
        edits.push(edit);
    }
    Ok((edits, proposed_count))
}

#[cfg(test)]
fn parse(text: &str, raw: &str) -> Result<Vec<Replacement>, String> {
    parse_output(text, raw).map(|(edits, _)| edits)
}

fn record_usage(
    diagnostics: &crate::diagnostics::DiagnosticLog,
    attempt_id: Option<&str>,
    thread_id: Option<&str>,
    usage: Option<crate::compass::Usage>,
) {
    diagnostics.record(
        "info",
        "input-correction",
        "model.usage",
        json!({
            "attemptId": attempt_id, "threadId": thread_id, "model": MODEL,
            "usage": usage,
        }),
    );
}

pub async fn correct(
    secrets: &Path,
    input: Input,
    diagnostics: &crate::diagnostics::DiagnosticLog,
    attempt_id: Option<&str>,
    thread_id: Option<&str>,
) -> Result<Vec<Replacement>, String> {
    let started = std::time::Instant::now();
    let record = |event: &str, reason: Option<&str>, count: Option<usize>| {
        diagnostics.record(
            if reason.is_some() { "error" } else { "info" },
            "input-correction",
            event,
            json!({
                "attemptId": attempt_id, "threadId": thread_id, "model": MODEL,
                "durationMs": started.elapsed().as_millis() as u64,
                "reason": reason, "proposalCount": count,
            }),
        );
    };
    record("native.started", None, None);
    let result: Result<Vec<Replacement>, String> = async {
        validate_input(&input)?;
        let _permit = REQUESTS
            .try_acquire()
            .map_err(|_| "输入纠正正在处理其他片段")?;
        let raw = crate::compass::chat(
            secrets,
            MODEL,
            payload(&input),
            Duration::from_secs(8),
            |usage| record_usage(diagnostics, attempt_id, thread_id, usage),
        )
        .await?;
        let (edits, proposed_count) = parse_output(&input.text, &raw)?;
        record("model.completed", None, Some(proposed_count));
        Ok(edits)
    }
    .await;
    match &result {
        Ok(edits) => record("native.completed", None, Some(edits.len())),
        Err(error) => record("native.failed", Some(failure_reason(error)), None),
    }
    result
}

fn failure_reason(error: &str) -> &'static str {
    if error.contains("超出限制") {
        "input_limit"
    } else if error.contains("其他片段") {
        "concurrency_limit"
    } else if error.contains("API Key") {
        "missing_key"
    } else if error.contains("鉴权") {
        "authentication"
    } else if error.contains("限流") {
        "rate_limited"
    } else if error.contains("超时") {
        "timeout"
    } else if error.contains("连接") {
        "connection_failed"
    } else if error.contains("纠正输出") || error.contains("修改过多") {
        "invalid_proposals"
    } else {
        "gateway_or_response_failed"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_only_numeric_usage_once_per_response_even_without_edits() {
        let dir = tempfile::tempdir().unwrap();
        let diagnostics =
            crate::diagnostics::DiagnosticLog::open_at(dir.path().to_owned()).unwrap();
        let data = json!({
            "choices": [{"message": {"content": r#"{"edits":[]}"#}}],
            "usage": {
                "prompt_tokens": 143, "completion_tokens": 17, "total_tokens": 160,
                "completion_tokens_details": {"reasoning_tokens": 9, "extra": "private"},
                "price_cost": 0.000171, "debug": "private",
            }
        });
        let raw = crate::compass::finish_chat(&data, |usage| {
            record_usage(&diagnostics, Some("attempt"), Some("thread"), usage)
        })
        .unwrap();
        assert_eq!(parse_output("无需修改。", &raw).unwrap().1, 0);
        let file = std::fs::read_dir(dir.path())
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let entry: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        assert_eq!(entry["event"], "model.usage");
        assert_eq!(entry["area"], "input-correction");
        assert_eq!(
            entry["fields"],
            json!({
                "attemptId": "attempt", "threadId": "thread", "model": MODEL,
                "usage": {"inputTokens": 143, "outputTokens": 17, "totalTokens": 160,
                          "reasoningOutputTokens": 9, "costUsd": 0.000171}
            })
        );
    }

    #[tokio::test]
    async fn logs_rejected_requests_with_trace_without_reading_secrets_or_logging_body() {
        let dir = tempfile::tempdir().unwrap();
        let log_dir = dir.path().join("logs");
        let diagnostics = crate::diagnostics::DiagnosticLog::open_at(log_dir.clone()).unwrap();
        let result = correct(
            &dir.path().join("missing-secrets"),
            Input {
                text: "私密草稿".repeat(600),
                context: "私密上下文".into(),
            },
            &diagnostics,
            Some("attempt-test"),
            Some("thread-test"),
        )
        .await;
        assert!(result.is_err());
        let contents = std::fs::read_to_string(
            std::fs::read_dir(log_dir)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path(),
        )
        .unwrap();
        let entries: Vec<Value> = contents
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["event"], "native.started");
        assert_eq!(entries[1]["event"], "native.failed");
        assert_eq!(entries[1]["fields"]["reason"], "input_limit");
        for entry in entries {
            assert_eq!(entry["fields"]["attemptId"], "attempt-test");
            assert_eq!(entry["fields"]["threadId"], "thread-test");
        }
        assert!(!contents.contains("私密"));
    }

    #[test]
    fn distinguishes_model_proposals_from_native_filtered_edits() {
        let (edits, count) = parse_output(
            "版本3.97",
            r#"{"edits":[{"before":"3.97","after":"3.97.0"}]}"#,
        )
        .unwrap();
        assert_eq!(count, 1);
        assert!(edits.is_empty());
    }

    #[test]
    fn uses_fixed_gemini_and_native_low_thinking_without_history_or_tools() {
        let input = Input {
            text: "智能访问".into(),
            context: "只读前文".into(),
        };
        let body = payload(&input);
        assert_eq!(body["model"], MODEL);
        assert_eq!(
            body["extra_body"]["google"]["thinking_config"]["thinking_level"],
            "low"
        );
        assert!(body.get("tools").is_none());
        assert_eq!(body["messages"].as_array().unwrap().len(), 2);
    }
    #[test]
    fn accepts_localized_typos_and_chinese_asr_names() {
        assert_eq!(parse("智能访问安棒", r#"{"edits":[{"before":"智能","after":"只能"},{"before":"安棒","after":"Unbound"}]}"#).unwrap().len(), 2);
        assert_eq!(
            parse(
                "还有有什么",
                "```json\n{\"edits\":[{\"before\":\"还有有\",\"after\":\"还有\"}]}\n```"
            )
            .unwrap()
            .len(),
            1
        );
    }
    #[test]
    fn rejects_semantic_technical_and_invisible_changes_from_the_evaluation() {
        for (before, after) in [
            ("gpt 6 luna", "GPT-6.1 Sol"),
            ("sync", "async"),
            ("go-shopeelib/cmdutils", "go-shopee-lib/cmdutils"),
            ("3.97", "3.97.0"),
            ("1 21", "1.21"),
            ("定一定", "定一\u{200b}定"),
        ] {
            assert!(
                !safe(&Replacement {
                    before: before.into(),
                    after: after.into()
                }),
                "{before}"
            );
        }
    }
    #[test]
    fn ignores_unanchored_duplicate_overlapping_or_protected_edits() {
        assert!(parse("词词", r#"{"edits":[{"before":"词","after":"字"}]}"#)
            .unwrap()
            .is_empty());
        assert!(parse(
            "[受保护内容]",
            r#"{"edits":[{"before":"[受保护内容]","after":"改变"}]}"#
        )
        .unwrap()
        .is_empty());
        assert!(
            parse("原文", r#"{"edits":[{"before":"不存在","after":"字"}]}"#)
                .unwrap()
                .is_empty()
        );
        assert!(parse("原文", "不是JSON").is_err());
    }
    #[test]
    fn bounds_inputs_before_reading_credentials_or_network() {
        assert!(validate_input(&Input {
            text: "a".repeat(2049),
            context: String::new()
        })
        .is_err());
        assert!(validate_input(&Input {
            text: "字".into(),
            context: "x".repeat(4097)
        })
        .is_err());
    }
}
