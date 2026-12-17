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

fn parse(text: &str, raw: &str) -> Result<Vec<Replacement>, String> {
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
    Ok(edits)
}

pub async fn correct(secrets: &Path, input: Input) -> Result<Vec<Replacement>, String> {
    validate_input(&input)?;
    let _permit = REQUESTS
        .try_acquire()
        .map_err(|_| "输入纠正正在处理其他片段")?;
    let raw = crate::compass::chat(secrets, MODEL, payload(&input), Duration::from_secs(8)).await?;
    parse(&input.text, &raw)
}

#[cfg(test)]
mod tests {
    use super::*;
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
