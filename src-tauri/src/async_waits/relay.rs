//! A live tool and the durable scheduler share one set of session receipts.
//! Never hold the scheduler gate while waiting for children or user input.
use super::{continuation_message, now, relay_batch, AsyncWaits, Target};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex};
use tokio::sync::watch;

#[derive(Clone, Copy, PartialEq)]
enum Signal {
    Check,
    Wake,
    Cancel,
}

#[derive(Default)]
pub(super) struct RelaySignals {
    live: Mutex<HashMap<(String, String), watch::Sender<Signal>>>,
    stopped: Mutex<std::collections::VecDeque<(String, String)>>,
}

impl RelaySignals {
    pub(super) fn active(&self, (parent, turn): (&str, &str)) -> bool {
        self.live
            .lock()
            .unwrap()
            .get(&(parent.into(), turn.into()))
            .is_some_and(|tx| !tx.is_closed())
    }

    pub(super) fn changed(&self) {
        self.live.lock().unwrap().retain(|_, tx| {
            tx.send_modify(|_| {});
            !tx.is_closed()
        });
    }

    fn subscribe(&self, parent: &str, turn: &str) -> watch::Receiver<Signal> {
        let (tx, rx) = watch::channel(Signal::Check);
        // A reattached provider may replay an outstanding tool request.
        self.live
            .lock()
            .unwrap()
            .insert((parent.into(), turn.into()), tx);
        rx
    }
}

impl AsyncWaits {
    pub fn wake_relay(&self, parent: &str, turn: Option<&str>, cancel: bool) {
        for ((id, batch), tx) in self.relay_signals.live.lock().unwrap().iter() {
            if id == parent && turn.is_none_or(|t| batch == t) {
                tx.send_replace(if cancel { Signal::Cancel } else { Signal::Wake });
            }
        }
    }

    pub async fn wait_relay(&self, parent: &str, turn: &str, call: &str) -> Result<Value, String> {
        let mut events = self.relay_signals.subscribe(parent, turn);
        loop {
            {
                let _gate = self.gate.lock().await;
                let signal = *events.borrow_and_update();
                if events.has_changed().is_err() || signal == Signal::Cancel {
                    return Err("等待已取消".into());
                }
                if signal == Signal::Wake {
                    return Ok(
                        json!({"status":"interjected","next":"先处理用户追加的消息，子任务仍在执行。需要结果时再次调用等待工具。"}),
                    );
                }
                let mut tasks: Vec<_> = self
                    .store
                    .list()?
                    .into_iter()
                    .filter(|task| {
                        relay_batch(task) == Some((parent, turn))
                            && matches!(task.target, Target::Session { .. })
                            && !matches!(task.status.as_str(), "cancelled" | "closed")
                    })
                    .collect();
                // A daemon reconnect may replay the exact same call after the receipt
                // was persisted but before the original response reached the client.
                let replay: Vec<_> = tasks
                    .iter()
                    .filter(|t| t.status == "delivered" && t.delivery_id.as_deref() == Some(call))
                    .cloned()
                    .collect();
                if !replay.is_empty() {
                    return Ok(
                        json!({"status":"completed","reports":continuation_message(&replay)}),
                    );
                }
                tasks.retain(|task| task.status != "delivered");
                if tasks.is_empty() {
                    return Ok(json!({"status":"empty","next":"没有待汇报的派发，请勿重复等待。"}));
                }
                if let Some(blocked) = tasks.iter().find(|t| !t.active()) {
                    return Ok(json!({"status":"needsAttention","reason":blocked.summary,
                        "next":"等待用户处置，保留原回调，不要重复等待或派发。"}));
                }
                if tasks.iter().all(|t| t.status == "ready") {
                    let reports = continuation_message(&tasks);
                    if self.store.complete_relay(&tasks, turn, call, now())? {
                        self.changed();
                        return Ok(json!({"status":"completed","reports":reports}));
                    }
                    continue;
                }
            }
            events.changed().await.map_err(|_| "等待已被接管")?;
        }
    }

    pub fn relay_stopped(&self, parent: &str, turn: &str) -> bool {
        self.relay_signals
            .stopped
            .lock()
            .unwrap()
            .iter()
            .any(|(p, t)| p == parent && t == turn)
    }

    // Called with the gate held, after the provider accepts the parent stop.
    pub fn cancel_relay(&self, parent: &str, turn: &str) -> Result<Vec<(String, String)>, String> {
        self.wake_relay(parent, Some(turn), true);
        {
            let mut stopped = self.relay_signals.stopped.lock().unwrap();
            stopped.push_front((parent.into(), turn.into()));
            stopped.truncate(256);
        }
        let running = self.store.cancel_relay_batch(parent, turn, now())?;
        self.changed();
        Ok(running)
    }
}
