//! Standard API token equivalents, not invoices. Dates are UTC event dates.
//! Preserve prior windows when rates change. Never resolve a routing alias by prefix.
use super::{estimate_cost, price_in_effect, AiModelPricingRow, AiUsageRecord};
use wakaclock_core::ai::TokenSource;

// Thousandths of USD per million tokens: input, cached input, output.
// https://developers.openai.com/api/docs/changelog
// https://developers.openai.com/api/docs/pricing
// https://community.openai.com/t/20-price-reduction-for-gpt-5-6-sol-api-codex-credits-and-chatgpt-work/1391726
fn openai(model: &str, day: u32) -> Option<(u32, [u64; 3])> {
    Some(match model {
        "gpt-5.6-luna" => (20260730, [200, 20, 1200]),
        "gpt-5.6-terra" => (20260730, [2000, 200, 12000]),
        "gpt-5.6-sol" if day <= 20261121 => (20260821, [4000, 400, 20000]),
        // Standard price confirmed again on the model page. Leave transition days open.
        // https://developers.openai.com/api/docs/models/gpt-5.6-sol
        "gpt-5.6-sol" => (20261226, [5000, 500, 30000]),
        "gpt-6-astra" => (20260903, [10000, 1000, 50000]),
        "gpt-6-sol" => (20260922, [2000, 200, 10000]),
        "gpt-6-luna" => (20260922, [100, 10, 500]),
        "gpt-6.1-terra" => (20261026, [1000, 50, 5000]),
        "gpt-6.1-sol" => (20260929, [2000, 100, 10000]),
        "gpt-6.2-astra" => (20261117, [8000, 400, 40000]),
        "gpt-6.2-sol" => (20261117, [2000, 100, 10000]),
        "gpt-6.3-astra" => (20261211, [8000, 400, 40000]),
        _ => return None,
    })
}

// https://antigravity.google/docs/models/
// https://ai.google.dev/gemini-api/docs/changelog
// https://ai.google.dev/gemini-api/docs/pricing
fn gemini(model: &str) -> Option<(u32, [u64; 3])> {
    let base = match model.rsplit_once('-') {
        Some((base, "low" | "medium" | "high" | "xhigh")) => base,
        _ => model,
    };
    match base {
        "gemini-4-neon" => Some((20261118, [3000, 150, 15000])),
        "gemini-helium" => Some((20261218, [1500, 75, 7500])),
        _ => None,
    }
}

// https://www.anthropic.com/news/models
// https://www.anthropic.com/claude-haiku-5-5 (Sonnet cache price change)
// https://platform.claude.com/docs/en/about-claude/pricing
fn anthropic(model: &str, day: u32, context: u64) -> Option<(u32, [u64; 3])> {
    Some(match model {
        "claude-opus-5-5" => (20260922, [4000, 200, 20000]),
        "claude-sonnet-5-5" if day < 20261007 => (20260928, [2000, 200, 10000]),
        "claude-sonnet-5-5" if day == 20261007 => return None,
        "claude-sonnet-5-5" => (20261008, [2000, 100, 10000]),
        "claude-haiku-5-5" if context <= 100000 => (20261007, [100, 10, 500]),
        "claude-haiku-5-5" => (20261007, [500, 50, 2500]),
        "claude-fable-5-2" => (20261109, [8000, 200, 40000]),
        "claude-opus-5-6" => (20261221, [4000, 200, 20000]),
        "claude-sonnet-5-6" => (20261221, [2000, 100, 10000]),
        _ => return None,
    })
}

fn component(tokens: u64, rate: u64) -> Option<u64> {
    u64::try_from(u128::from(tokens) * u128::from(rate) / 1000).ok()
}

pub(super) fn quote(r: &AiUsageRecord, windows: &[AiModelPricingRow]) -> Option<(u64, String)> {
    use chrono::Datelike;
    if r.token_source != TokenSource::Transcript {
        return None;
    }
    let time = u32::try_from(r.occurred_at.timestamp()).ok()?;
    let day =
        r.occurred_at.year() as u32 * 10000 + r.occurred_at.month() * 100 + r.occurred_at.day();
    let model = r.model.as_deref()?;
    let provider = r.provider.as_deref();
    let input = r.input_tokens?;
    let cached = r.cache_read_tokens?;
    let output = r.output_tokens?;
    let context = input.checked_add(cached)?;
    let writes = r.cache_write_tokens.unwrap_or_default();
    if writes == 0 && r.cache_write_1h_tokens.is_some_and(|n| n != 0) {
        return None;
    }
    let mut tier = "standard";
    let mut write_cost = 0;
    let (start, [a, b, c]) = match provider {
        Some("openai") => {
            if r.cache_write_tokens != Some(0) {
                return None;
            }
            let (start, [a, b, c]) = openai(model, day)?;
            if context > 272000 {
                tier = "long";
                (start, [a * 2, b * 2, c * 3 / 2])
            } else {
                (start, [a, b, c])
            }
        }
        None | Some("google") if r.agent == "antigravity" => {
            // Gemini 4 cache writes become chargeable on 2027-01-12.
            if writes != 0 || day >= 20270112 {
                return None;
            }
            gemini(model)?
        }
        Some("anthropic") => {
            let writes = r.cache_write_tokens?;
            let context = context.checked_add(writes)?;
            let rates = anthropic(model, day, context);
            let catalog = price_in_effect(windows, time);
            let base = if let Some((_, [base, _, _])) = rates {
                base
            } else {
                let row = catalog?;
                if row.currency != "USD" || row.input_microusd_per_million % 1000 != 0 {
                    return None;
                }
                row.input_microusd_per_million / 1000
            };
            if writes > 0 {
                let hour = r.cache_write_1h_tokens?;
                let short = writes.checked_sub(hour)?;
                tier = match (short, hour) {
                    (0, _) => "1h",
                    (_, 0) => "5m",
                    _ => "mixed",
                };
                write_cost = component(short, base.checked_mul(5)? / 4)?
                    .checked_add(component(hour, base.checked_mul(2)?)?)?;
            }
            if let Some(rate) = rates {
                rate
            } else {
                let row = catalog?;
                let mut request = r.clone();
                request.cache_write_tokens = None;
                let cost = estimate_cost(&request, row)?.checked_add(write_cost)?;
                return Some((
                    cost,
                    format!("api-standard-estimate-{}-{tier}", row.pricing_version),
                ));
            }
        }
        _ => return None,
    };
    if day < start {
        return None;
    }
    let cost = component(input, a)?
        .checked_add(component(cached, b)?)?
        .checked_add(component(output, c)?)?
        .checked_add(write_cost)?;
    Some((cost, format!("api-standard-estimate-{start}-{tier}")))
}
