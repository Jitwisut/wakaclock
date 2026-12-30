//! Process-local snapshots. HTTP checks never trigger broker, database or S3 I/O.
use crate::config::brokers::IngestMode;
use crate::infrastructure::{
    app::AppState, contracts::EventTopic, object_store::S3ObjectStore, rabbitmq,
};
use std::{
    fmt::Write,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::watch;

const PERIOD: Duration = Duration::from_secs(15);
const MAX_AGE: Duration = Duration::from_secs(45);

#[derive(Default)]
pub struct Snapshot {
    checked: Option<Instant>,
    blocked: bool,
    metrics: String,
}

impl Snapshot {
    fn dependency(&mut self, name: &str, ok: bool, required: bool) {
        self.blocked |= required && !ok;
        let _ = writeln!(
            self.metrics,
            "atoaxis_dependency_up{{dependency=\"{name}\"}} {}",
            u8::from(ok)
        );
    }

    pub fn ready(&self) -> bool {
        !self.blocked && self.checked.is_some_and(|t| t.elapsed() < MAX_AGE)
    }

    pub fn metrics(&self) -> String {
        let age = self.checked.map_or(-1, |t| t.elapsed().as_secs() as i64);
        format!(
            "atoaxis_probe_age_seconds {age}\natoaxis_api_ready {}\n{}",
            u8::from(self.ready()),
            self.metrics
        )
    }
}

async fn bounded<T>(probe: impl std::future::Future<Output = Option<T>>) -> Option<T> {
    tokio::time::timeout(Duration::from_secs(5), probe)
        .await
        .ok()
        .flatten()
}

async fn kafka(
    state: &AppState,
    mode: IngestMode,
    topic: EventTopic,
    group: &'static str,
) -> (bool, Option<u64>) {
    if mode == IngestMode::Direct {
        return (true, None);
    }
    #[cfg(feature = "kafka")]
    if let Some(config) = state.config.brokers.event_bus.clone() {
        return tokio::task::spawn_blocking(move || {
            crate::infrastructure::kafka::inspect_group(&config, topic, group)
        })
        .await
        .unwrap_or_default();
    }
    #[cfg(not(feature = "kafka"))]
    let _ = (state, topic, group);
    (false, None)
}

async fn sample(state: &AppState, store: Option<&S3ObjectStore>) -> Snapshot {
    let config = &state.config.brokers;
    let hb = config.ingest.mode;
    let ai = config.ai_usage.mode;
    let (clickhouse, pg, redis, queues, s3, heartbeat, usage) = tokio::join!(
        bounded(async { state.clickhouse.health_check().await.ok() }),
        bounded(async { state.postgres.as_ref()?.health_check().await.ok() }),
        bounded(async { state.redis_presence.as_ref()?.health_check().await.ok() }),
        bounded(async { rabbitmq::queue_depths(config.job_queue.as_ref()?).await }),
        bounded(async { store?.head_bucket().await.ok() }),
        kafka(
            state,
            hb,
            EventTopic::Heartbeat,
            if hb == IngestMode::Verify {
                "wakaclock.heartbeat.verifier"
            } else {
                "wakaclock.heartbeat.fact-sink"
            }
        ),
        kafka(
            state,
            ai,
            EventTopic::AiUsage,
            if ai == IngestMode::Verify {
                "wakaclock.ai-usage.verifier"
            } else {
                "wakaclock.ai-usage.fact-sink"
            }
        ),
    );
    let mut result = Snapshot::default();
    result.dependency(
        "clickhouse",
        clickhouse.is_some(),
        config.api_requires_clickhouse(),
    );
    if state.postgres.is_some() {
        result.dependency("postgres", pg.is_some(), true);
    }
    let _ = writeln!(
        result.metrics,
        "atoaxis_redis_enabled {}",
        u8::from(state.redis_presence.is_some())
    );
    if state.redis_presence.is_some() {
        result.dependency("redis", redis.is_some(), true);
    }
    if state.object_store.is_some() {
        result.dependency("s3", s3.is_some(), false);
    }
    if config.job_queue.is_some() {
        result.dependency("rabbitmq", queues.is_some(), false);
        for (queue, count) in queues.unwrap_or_default() {
            let _ = writeln!(
                result.metrics,
                "atoaxis_rabbitmq_messages_ready{{queue=\"{queue}\"}} {count}"
            );
        }
    }
    for (mode, dependency, stream, (up, lag)) in [
        (hb, "kafka_heartbeat", "heartbeat", heartbeat),
        (ai, "kafka_ai_usage", "ai_usage", usage),
    ] {
        if mode == IngestMode::Direct {
            continue;
        }
        result.dependency(dependency, up, mode == IngestMode::Kafka);
        let _ = writeln!(
            result.metrics,
            "atoaxis_kafka_lag_known{{stream=\"{stream}\"}} {}",
            u8::from(lag.is_some())
        );
        if let Some(lag) = lag {
            let _ = writeln!(
                result.metrics,
                "atoaxis_kafka_committed_lag{{stream=\"{stream}\"}} {lag}"
            );
        }
    }
    result.checked = Some(Instant::now());
    result
}

pub fn start(state: Arc<AppState>) -> watch::Receiver<Snapshot> {
    let (tx, rx) = watch::channel(Snapshot::default());
    tokio::spawn(async move {
        let store = S3ObjectStore::from_env().ok().flatten();
        let mut timer = tokio::time::interval(PERIOD);
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            if tx.send(sample(&state, store.as_ref()).await).is_err() {
                break;
            }
        }
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn readiness_fails_closed_only_for_required_or_stale_checks() {
        let mut s = Snapshot::default();
        assert!(!s.ready());
        s.checked = Some(Instant::now());
        s.dependency("s3", false, false);
        s.dependency("rabbitmq", false, false);
        assert!(s.ready());
        s.checked = Some(Instant::now() - MAX_AGE);
        assert!(!s.ready());
        s.checked = Some(Instant::now());
        s.dependency("kafka_heartbeat", false, true);
        assert!(!s.ready());
    }
}
