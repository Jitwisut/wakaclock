//! Read one immutable snapshot per batch. The scheduled importer owns networking
//! and publication. A configured but unavailable catalog cannot fall back to
//! today's compiled rates for an event whose actual price is unknown.
use super::{pricing, AiUsageRecord};
use chrono::NaiveDate;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::PathBuf};
use wakaclock_core::ai::TokenSource;

#[derive(Deserialize)]
struct Feed {
    checked_at: i64,
    models: HashMap<String, Timeline>,
}

#[derive(Deserialize)]
struct Timeline {
    versions: Vec<Version>,
    pending: bool,
}

#[derive(Deserialize)]
struct Version {
    effective: NaiveDate,
    // A change with only a calendar date doesn't establish an intra-day cutoff.
    transition: bool,
    through: Option<NaiveDate>,
    digest: String,
    // micro-USD per million: input, cached input, output, 5m writes, 1h writes
    rates: [u64; 5],
    threshold: Option<u64>,
    long: Option<[u64; 5]>,
}

#[derive(Deserialize)]
pub(super) struct History {
    schema: u8,
    providers: HashMap<String, Feed>,
}

impl History {
    // Python writes compact, sorted JSON. Verify the original version object
    // (including its evidence URLs and optional fields) before projecting it
    // into the smaller runtime representation.
    fn verified(data: &[u8]) -> Option<Self> {
        let raw: serde_json::Value = serde_json::from_slice(data).ok()?;
        let mut history: Self = serde_json::from_value(raw.clone()).ok()?;
        if history.schema != 1 {
            return None;
        }
        history.providers.retain(|name, feed| {
            let valid = feed.checked_at > 0
                && feed.checked_at <= chrono::Utc::now().timestamp()
                && feed.models.keys().all(|model| {
                    raw["providers"][name]["models"][model]["versions"]
                        .as_array()
                        .is_some_and(|versions| versions.iter().all(Self::valid_version))
                });
            if !valid {
                tracing::warn!("Invalid provider history; retaining usage without estimates");
            }
            valid
        });
        Some(history)
    }

    fn valid_version(value: &serde_json::Value) -> bool {
        let Some(mut fields) = value.as_object().cloned() else {
            return false;
        };
        let Some(serde_json::Value::String(digest)) = fields.remove("digest") else {
            return false;
        };
        if !fields
            .get("sources")
            .and_then(|s| s.as_object())
            .is_some_and(|sources| {
                sources.len() == 2
                    && sources.iter().all(|(url, hash)| {
                        url.starts_with("https://")
                            && hash.as_str().is_some_and(|s| {
                                s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
                            })
                    })
            })
        {
            return false;
        }
        serde_json::to_vec(&fields)
            .is_ok_and(|bytes| format!("{:x}", Sha256::digest(bytes)) == digest)
    }

    pub(super) async fn load() -> Option<Self> {
        let path = PathBuf::from(std::env::var_os("ATOAXIS_AI_PRICING_HISTORY")?);
        let snapshot = tokio::task::spawn_blocking(move || {
            use std::io::Read;
            let mut data = Vec::new();
            std::fs::File::open(path)
                .ok()?
                .take(2_000_001)
                .read_to_end(&mut data)
                .ok()?;
            if data.len() > 2_000_000 {
                return None;
            }
            Self::verified(&data)
        })
        .await
        .ok()
        .flatten();
        if snapshot.is_none() {
            tracing::warn!("Pricing history unavailable; retaining usage without estimates");
        }
        Some(snapshot.unwrap_or(Self {
            schema: 1,
            providers: HashMap::new(),
        }))
    }

    pub(super) fn quote(&self, r: &AiUsageRecord) -> Option<(u64, String)> {
        let model = r.model.as_deref()?;
        let (provider, model) = match r.provider.as_deref() {
            None | Some("google") if r.agent == "antigravity" => {
                ("google", pricing::gemini_base(model))
            }
            Some(p @ ("anthropic" | "openai")) => (p, model),
            _ => return None,
        };
        let feed = self.providers.get(provider)?;
        let day = r.occurred_at.date_naive();
        if r.token_source != TokenSource::Transcript
            || r.occurred_at.timestamp() > feed.checked_at.checked_add(48 * 3600)?
        {
            return None;
        }
        let timeline = feed.models.get(model)?;
        if timeline
            .versions
            .windows(2)
            .any(|w| w[0].effective >= w[1].effective)
        {
            return None;
        }
        let v = timeline
            .versions
            .iter()
            .rev()
            .find(|v| v.effective <= day)?;
        if v.through.is_some_and(|end| day > end)
            || timeline.pending
                && timeline.versions.last()?.effective == v.effective
                && v.through.is_none()
            || v.transition && day == v.effective
            || v.digest.len() != 64
            || !v.digest.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return None;
        }
        let (input, read, output) = (r.input_tokens?, r.cache_read_tokens?, r.output_tokens?);
        let writes = match provider {
            "google" => {
                // No write evidence is available from Antigravity once writes are billed.
                if day >= NaiveDate::from_ymd_opt(2027, 1, 12)? {
                    return None;
                }
                r.cache_write_tokens.unwrap_or_default()
            }
            _ => r.cache_write_tokens?,
        };
        if provider != "anthropic" && writes != 0 {
            return None;
        }
        let hour = if writes > 0 {
            r.cache_write_1h_tokens?
        } else {
            r.cache_write_1h_tokens.unwrap_or_default()
        };
        let short = writes.checked_sub(hour)?;
        let context = input.checked_add(read)?.checked_add(writes)?;
        if v.threshold.is_some() != v.long.is_some() {
            return None;
        }
        let long = v.threshold.is_some_and(|limit| context > limit);
        let rates = if long { v.long? } else { v.rates };
        let mut total = 0u64;
        for (tokens, rate) in [input, read, output, short, hour].into_iter().zip(rates) {
            if tokens > 0 && rate == 0 {
                return None;
            }
            let cost = u128::from(tokens) * u128::from(rate) / 1_000_000;
            total = total.checked_add(u64::try_from(cost).ok()?)?;
        }
        let tier = if long { "long" } else { "standard" };
        Some((
            total,
            format!(
                "api-standard-estimate-{}-{tier}-{}",
                v.effective.format("%Y%m%d"),
                &v.digest[..12]
            ),
        ))
    }
}

impl History {
    pub(super) fn freshness(&self) -> serde_json::Value {
        serde_json::Value::Object(
            self.providers
                .iter()
                .map(|(k, v)| {
                    (
                        k.clone(),
                        serde_json::json!({
                            "checked_at": v.checked_at,
                            "pending":v.models.values().filter(|m|m.pending).count()
                        }),
                    )
                })
                .collect(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn invalid_version_only_blocks_its_provider() {
        let mut version = json!({
            "effective":"2020-01-01", "rates":[1,2,3,0,0], "transition":false,
            "sources":{"https://example.test/prices":"a".repeat(64),
                       "https://example.test/releases":"b".repeat(64)}
        });
        let encoded = serde_json::to_vec(&version).unwrap();
        version["digest"] = json!(format!("{:x}", Sha256::digest(encoded)));
        let feed =
            json!({"checked_at":1, "models":{"model":{"pending":false,"versions":[version]}}});
        let mut data =
            json!({"schema":1,"providers":{"openai":feed,"google":feed,"anthropic":feed}});
        let read = |data: &serde_json::Value| {
            History::verified(&serde_json::to_vec(data).unwrap()).unwrap()
        };
        assert_eq!(read(&data).providers.len(), 3);
        data["providers"]["google"]["models"]["model"]["versions"][0]["rates"][0] = json!(9);
        let result = read(&data);
        assert!(!result.providers.contains_key("google"));
        assert_eq!(result.providers.len(), 2);
    }

    #[test]
    fn selection_uses_event_day_and_blocks_ambiguous_or_stale_rates() {
        let version = |day, transition, rate| {
            json!({"effective":day,"transition":transition,"digest":"a".repeat(64),
            "rates":[rate,100000,1000000,5000000,8000000],"threshold":100,"long":[2000000,200000,2000000,5000000,8000000]})
        };
        let mut h: History = serde_json::from_value(json!({"schema":1,"providers":{"anthropic":{
            "checked_at":1798761600,"models":{"claude-test":{"pending":false,"versions":[
                version("2026-12-01",false,1000000),version("2026-12-15",true,1500000)]}}}}}))
        .unwrap();
        let quote = |h: &History, day: &str, n: u64| {
            let r:AiUsageRecord=serde_json::from_value(json!({
                "agent":"claude-code","provider":"anthropic","model":"claude-test","usage_event_id":"i","ai_session_id":"s",
                "occurred_at":format!("{day}T12:00:00Z"),"input_tokens":n,"output_tokens":2,"cache_read_tokens":10,
                "cache_write_tokens":10,"cache_write_1h_tokens":4,"prompt_count":0,"token_source":"transcript"
            })).unwrap();
            h.quote(&r).map(|v| v.0)
        };
        assert_eq!(quote(&h, "2026-11-30", 80), None);
        assert_eq!(quote(&h, "2026-12-14", 80), Some(145));
        assert_eq!(quote(&h, "2026-12-15", 80), None);
        assert_eq!(quote(&h, "2026-12-16", 80), Some(185));
        assert_eq!(quote(&h, "2026-12-16", 81), Some(230));
        assert_eq!(quote(&h, "2027-02-01", 80), None);
        h.providers
            .get_mut("anthropic")
            .unwrap()
            .models
            .get_mut("claude-test")
            .unwrap()
            .pending = true;
        assert_eq!(quote(&h, "2026-12-16", 80), None);
        assert_eq!(quote(&h, "2026-12-14", 80), Some(145));
    }
}
