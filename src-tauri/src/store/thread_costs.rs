//! Durable observations, not a replacement for the provider's billing ledger.
//! A lower or missing reading keeps the previous amount visibly unverified.
use super::{now_ms, HarnessStore};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader},
};

const RECOVERED: &str = "threadCost.diagnosticsRecovered.v1";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThreadCostSnapshot {
    usd_micros: i64,
    estimated: bool,
    stale: bool,
    observed_at: i64,
}

pub(super) fn initialize(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS thread_cost_observations (
        thread_id TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('native', 'estimated')),
        usd_micros INTEGER NOT NULL CHECK (usd_micros >= 0),
        observed_at INTEGER NOT NULL,
        regressed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (thread_id, source)
    );",
        )
        .map_err(|e| e.to_string())
}

fn save(
    connection: &Connection,
    thread: &str,
    source: &str,
    amount: i64,
    at: i64,
    regressed: bool,
) -> Result<(), String> {
    connection.execute("INSERT INTO thread_cost_observations VALUES (?1, ?2, ?3, ?4, ?5)
        ON CONFLICT(thread_id, source) DO UPDATE SET
        regressed = regressed OR excluded.regressed OR (excluded.usd_micros < usd_micros AND excluded.observed_at >= observed_at),
        observed_at = CASE WHEN excluded.usd_micros >= usd_micros THEN MAX(observed_at, excluded.observed_at) ELSE observed_at END,
        usd_micros = MAX(usd_micros, excluded.usd_micros)",
        params![thread, source, amount, at, regressed]).map_err(|e| e.to_string())?;
    Ok(())
}

impl HarnessStore {
    pub(crate) fn retain_thread_cost(
        &self,
        thread: &str,
        native: Option<i64>,
        estimated: Option<i64>,
    ) -> Result<Option<ThreadCostSnapshot>, String> {
        if thread.is_empty()
            || thread.len() > 512
            || native.is_some_and(|v| v < 0)
            || estimated.is_some_and(|v| v < 0)
        {
            return Err("会话费用参数无效".into());
        }
        self.recover_thread_costs()?;
        let at = now_ms();
        let mut connection = self.connection.lock().map_err(|e| e.to_string())?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        if let Some(amount) = native {
            save(&transaction, thread, "native", amount, at, false)?;
        }
        // Zero credit estimates can be placeholders for unknown native usage.
        // An explicit native zero remains a valid observed amount.
        if let Some(amount) = estimated.filter(|v| *v > 0) {
            save(&transaction, thread, "estimated", amount, at, false)?;
        }
        let snapshot = transaction
            .query_row(
                "SELECT source, usd_micros, observed_at, regressed FROM thread_cost_observations
            WHERE thread_id = ?1 ORDER BY source = 'native' DESC LIMIT 1",
                [thread],
                |row| {
                    let source: String = row.get(0)?;
                    let amount: i64 = row.get(1)?;
                    let current = if source == "native" {
                        native
                    } else {
                        estimated.filter(|v| *v > 0)
                    };
                    Ok(ThreadCostSnapshot {
                        usd_micros: amount,
                        estimated: source == "estimated",
                        stale: row.get::<_, bool>(3)? || current.is_none_or(|value| value < amount),
                        observed_at: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())?;
        Ok(snapshot)
    }

    // Upgrade recovery runs once on a blocking worker. Only existing numeric
    // codex-cost projections enter the new table; no raw responses are copied.
    fn recover_thread_costs(&self) -> Result<(), String> {
        let mut recovered = self.cost_recovery.lock().map_err(|e| e.to_string())?;
        if *recovered {
            return Ok(());
        }
        if self.get_app_state(RECOVERED)?.is_some() {
            *recovered = true;
            return Ok(());
        }
        let mut observations: HashMap<(String, String), Vec<(i64, i64)>> = HashMap::new();
        let entries = match fs::read_dir(self.root.join("logs")) {
            Ok(entries) => Some(entries),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.to_string()),
        };
        for entry in entries.into_iter().flatten() {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !name.starts_with("harness-")
                || !name.ends_with(".jsonl")
                || !entry.file_type().map_err(|e| e.to_string())?.is_file()
            {
                continue;
            }
            for line in
                BufReader::new(fs::File::open(entry.path()).map_err(|e| e.to_string())?).lines()
            {
                let line = line.map_err(|e| e.to_string())?;
                if !line.contains("\"codex-cost\"") || !line.contains("\"read.completed\"") {
                    continue;
                }
                let Ok(event) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if event["area"] != "codex-cost" || event["event"] != "read.completed" {
                    continue;
                }
                let fields = &event["fields"];
                let context = &fields["context"];
                let (Some(thread), Some(source), Some(amount), Some(at)) = (
                    fields["threadId"].as_str(),
                    context["source"].as_str(),
                    context["selectedUsdMicros"].as_i64(),
                    event["timestampMs"].as_i64(),
                ) else {
                    continue;
                };
                if thread.is_empty()
                    || thread.len() > 512
                    || amount < 0
                    || at <= 0
                    || !matches!(source, "native" | "estimated")
                    || (source == "estimated" && amount == 0)
                {
                    continue;
                }
                observations
                    .entry((thread.to_owned(), source.to_owned()))
                    .or_default()
                    .push((at, amount));
            }
        }
        let mut connection = self.connection.lock().map_err(|e| e.to_string())?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        for ((thread, source), mut readings) in observations {
            readings.sort_unstable();
            let regressed = readings.windows(2).any(|pair| pair[1].1 < pair[0].1);
            if let Some(&(at, amount)) = readings.iter().max_by_key(|(at, amount)| (*amount, *at)) {
                save(&transaction, &thread, &source, amount, at, regressed)?;
            }
        }
        transaction
            .execute(
                "INSERT OR IGNORE INTO app_state VALUES (?1, '1', ?2)",
                params![RECOVERED, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())?;
        *recovered = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preserves_cost_after_missing_or_lower_reads_and_store_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let store = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        assert!(
            !store
                .retain_thread_cost("child", Some(4_406_087), Some(0))
                .unwrap()
                .unwrap()
                .stale
        );
        drop(store);
        let store = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        for amount in [None, Some(0), Some(229_429)] {
            let cost = store
                .retain_thread_cost("child", amount, Some(0))
                .unwrap()
                .unwrap();
            assert_eq!(cost.usd_micros, 4_406_087);
            assert!(cost.stale);
        }
        assert!(store
            .retain_thread_cost("other", None, Some(0))
            .unwrap()
            .is_none());
        let cost = store
            .retain_thread_cost("child", Some(4_500_000), Some(0))
            .unwrap()
            .unwrap();
        assert_eq!(cost.usd_micros, 4_500_000);
        // A new segment can eventually exceed the old amount: this does not
        // establish that the lost history has returned, so keep it unverified.
        assert!(cost.stale);
    }

    #[test]
    fn restores_the_reported_twelve_child_group_without_summing_cumulative_samples() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        fs::create_dir(&logs).unwrap();
        let prior = [
            1_238_362, 3_866_420, 898_537, 315_131, 243_580, 237_759, 686_600, 4_406_087, 143_196,
            63_482, 333_459, 211_775,
        ];
        let mut lines = Vec::new();
        for (index, amount) in prior.iter().enumerate() {
            for at in [1000, 2000] {
                lines.push(json!({"area":"codex-cost", "event":"read.completed", "timestampMs":at,
                    "fields":{"threadId":format!("child-{index}"), "context":{"source":"native","selectedUsdMicros":amount}}}).to_string());
            }
        }
        fs::write(logs.join("harness-fixture.jsonl"), lines.join("\n")).unwrap();
        let store = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        let mut total = 0;
        let mut stale = 0;
        for (index, amount) in prior.iter().enumerate() {
            let current = match index {
                0..=6 => None,
                7 => Some(229_429),
                _ => Some(*amount),
            };
            let cost = store
                .retain_thread_cost(&format!("child-{index}"), current, Some(0))
                .unwrap()
                .unwrap();
            total += cost.usd_micros;
            stale += usize::from(cost.stale);
        }
        assert_eq!(total, 12_644_388);
        assert_eq!(stale, 8);
    }

    #[test]
    fn keeps_native_zero_and_prefers_native_to_larger_estimates() {
        let dir = tempfile::tempdir().unwrap();
        let store = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        let estimate = store
            .retain_thread_cost("child", None, Some(2_000_000))
            .unwrap()
            .unwrap();
        assert!(estimate.estimated);
        let native = store
            .retain_thread_cost("child", Some(0), Some(3_000_000))
            .unwrap()
            .unwrap();
        assert_eq!(native.usd_micros, 0);
        assert!(!native.estimated);
        assert!(!native.stale);
        let missing = store
            .retain_thread_cost("child", None, Some(4_000_000))
            .unwrap()
            .unwrap();
        assert_eq!(missing.usd_micros, 0);
        assert!(missing.stale);
    }

    #[test]
    fn recovers_highest_observed_costs_from_numeric_diagnostics_once() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        fs::create_dir(&logs).unwrap();
        let event = |source: &str, amount: i64, at: i64| {
            json!({"area":"codex-cost", "event":"read.completed", "timestampMs":at,
            "fields":{"threadId":"child", "context":{"source":source,"selectedUsdMicros":amount,"private":"must-not-persist"}}}).to_string()
        };
        fs::write(
            logs.join("harness-fixture.jsonl"),
            [
                event("native", 4_406_087, 1000),
                event("estimated", 0, 2000),
                event("native", 229_429, 3000),
                event("native", -1, 4000),
                "malformed".into(),
            ]
            .join("\n"),
        )
        .unwrap();
        let store = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        let cost = store
            .retain_thread_cost("child", None, Some(0))
            .unwrap()
            .unwrap();
        assert_eq!(cost.usd_micros, 4_406_087);
        assert_eq!(cost.observed_at, 1000);
        assert!(cost.stale);
        assert!(
            store
                .retain_thread_cost("child", Some(5_000_000), None)
                .unwrap()
                .unwrap()
                .stale
        );
        fs::write(
            logs.join("harness-fixture.jsonl"),
            event("native", 9_000_000, 5000),
        )
        .unwrap();
        drop(store);
        let store = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        assert_eq!(
            store
                .retain_thread_cost("child", None, None)
                .unwrap()
                .unwrap()
                .usd_micros,
            5_000_000
        );
        let connection = store.connection.lock().unwrap();
        let count: i64 = connection
            .query_row("SELECT COUNT(*) FROM thread_cost_observations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);
        drop(connection);
        drop(store);
        assert!(
            !String::from_utf8_lossy(&fs::read(dir.path().join("state.sqlite")).unwrap())
                .contains("must-not-persist")
        );
    }

    #[test]
    fn does_not_lose_a_larger_observation_from_another_store_connection() {
        let dir = tempfile::tempdir().unwrap();
        let first = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        let second = HarnessStore::open_at(dir.path().to_owned()).unwrap();
        first
            .retain_thread_cost("child", Some(5_000_000), None)
            .unwrap();
        second
            .retain_thread_cost("child", Some(1_000_000), None)
            .unwrap();
        assert_eq!(
            first
                .retain_thread_cost("child", None, None)
                .unwrap()
                .unwrap()
                .usd_micros,
            5_000_000
        );
    }
}
