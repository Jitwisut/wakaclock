//! Dashboard overview analytics (plan.md 9.9).
//!
//! The read path deliberately uses one authoritative raw-fact source per response. The
//! versioned projection tables are built and published by the rebuild path, but the
//! timezone-aware dashboard fallback remains the safe source until a snapshot covering
//! every dashboard dimension is available for the requested IANA timezone. Every number
//! here is measured from real ingested data, and unavailable usage/pricing remains null.

use anyhow::Result;
use chrono::{Datelike, Duration, NaiveDate, Utc};
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;

use crate::infrastructure::database::ClickHouseClient;
use crate::model::dashboard_analytics::{
    AttributionCoverageStatus, BrowsingTotal, DailyAttribution, DailyAttributionRow, DailyTotalRow,
    DashboardAnalyticsResponse, DashboardBreakdowns, DashboardBrowsing, DashboardCoverage,
    DashboardEstimatedSpend, DashboardSummary, DashboardTokenTotals, DashboardUsageSummary,
    MostActiveDay, NamedTotalRow, UsageSummaryRow, DASHBOARD_SCHEMA_VERSION,
};
use crate::model::date_range::ResolvedRange;
use crate::model::metrics::{format_duration, Breakdown, DailyAverages, Metric, PeriodComparison};
use crate::services::activity_timeline::{
    report_totals, ActivityTimelineService, BridgeConfig, CanonicalInterval, Dimension, Timeline,
};

/// Weekday order the chart always renders, including days with no activity, so the axis
/// does not reshuffle between requests (plan.md 9.9).
const WEEKDAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

pub struct DashboardAnalyticsService {
    clickhouse: Arc<ClickHouseClient>,
    bridge: BridgeConfig,
}

#[derive(Debug, Clone, Copy)]
struct DurationMetrics {
    comparable_seconds: f64,
    ai_measured_seconds: f64,
    ai_additional_seconds: f64,
    calculation_version: &'static str,
}

struct DailyTotalsResult {
    intervals: Vec<CanonicalInterval>,
    rows: Vec<DailyTotalRow>,
    metrics: DurationMetrics,
    browsing: DashboardBrowsing,
}

impl DashboardAnalyticsService {
    pub fn new(clickhouse: Arc<ClickHouseClient>, bridge: impl Into<BridgeConfig>) -> Self {
        Self {
            clickhouse,
            bridge: bridge.into(),
        }
    }

    pub async fn overview(
        &self,
        user_id: Uuid,
        range: &ResolvedRange,
    ) -> Result<DashboardAnalyticsResponse> {
        let previous = range.previous_period();
        let service = ActivityTimelineService::new(self.clickhouse.clone(), self.bridge);
        let (current, prior) = service
            .comparison_timelines(user_id, range.unix_bounds(), previous.unix_bounds())
            .await?;
        let previous_total: i64 = Self::daily_rows(&previous, &prior)
            .iter()
            .map(|row| row.total)
            .sum();
        drop(prior);
        let current_totals = Self::daily_totals(range, current);
        let daily = current_totals.rows;
        let duration_metrics = current_totals.metrics;
        let browsing = current_totals.browsing;
        let (daily_attribution, models) = self.daily_attribution(user_id, range).await?;
        let usage = self.usage_summary(user_id, range).await?;

        let current_total: i64 = daily.iter().map(|row| row.total).sum();

        // "Today" only counts when it actually falls inside the requested range —
        // otherwise the card would report a number the rest of the page excludes.
        let today = range.today_in_timezone().to_string();
        let today_seconds = daily
            .iter()
            .find(|row| row.day == today)
            .map(|row| row.total)
            .unwrap_or(0);

        let most_active_day = daily
            .iter()
            .filter(|row| row.total > 0)
            .max_by_key(|row| row.total)
            .map(|row| MostActiveDay {
                date: row.day.clone(),
                total_seconds: row.total,
                text: format_duration(row.total),
            });

        let daily_values: Vec<i64> = daily.iter().map(|row| row.total).collect();

        // All duration bars share the exact snapshot used for the headline.
        let breakdown = |dimension| {
            Self::duration_breakdown(&current_totals.intervals, dimension, current_total)
        };
        let editors = breakdown(Dimension::Editor);
        let languages = breakdown(Dimension::Language);
        let operating_systems = breakdown(Dimension::OperatingSystem);
        let machines = breakdown(Dimension::Machine);

        let attribution = attribution_coverage(&daily_attribution);

        Ok(DashboardAnalyticsResponse {
            // Reads directly from authoritative raw facts while rebuilds are asynchronous;
            // no snapshot version has been selected for this response.
            data_version: 0,
            browsing,
            daily_attribution: daily_attribution
                .iter()
                .map(|row| DailyAttribution {
                    ai_added: row.ai_added,
                    ai_deleted: row.ai_deleted,
                    ai_verified_added: row.ai_verified_added,
                    ai_verified_deleted: row.ai_verified_deleted,
                    ai_inferred_added: row.ai_inferred_added,
                    ai_inferred_deleted: row.ai_inferred_deleted,
                    date: row.day.clone(),
                    human_added: row.human_added,
                    human_deleted: row.human_deleted,
                    unknown_added: row.unknown_added,
                    unknown_deleted: row.unknown_deleted,
                    unattributed_added: (row.unknown_attribution_rows == 0)
                        .then_some(row.unknown_added),
                    unattributed_deleted: (row.unknown_attribution_rows == 0)
                        .then_some(row.unknown_deleted),
                    unit: "lines",
                })
                .collect(),
            schema_version: DASHBOARD_SCHEMA_VERSION,
            generated_at: Utc::now().to_rfc3339(),
            range: range.info(),
            summary: DashboardSummary {
                today_seconds,
                today_text: format_duration(today_seconds),
                comparable_seconds: Some(duration_metrics.comparable_seconds),
                ai_measured_seconds: Some(duration_metrics.ai_measured_seconds),
                ai_additional_seconds: Some(duration_metrics.ai_additional_seconds),
                calculation_version: Some(duration_metrics.calculation_version),
                averages: DailyAverages::new(&daily_values, range.days_included()),
                most_active_day,
                previous_period: PeriodComparison::new(current_total, previous_total),
            },
            breakdowns: DashboardBreakdowns {
                models,
                editors,
                languages,
                operating_systems,
                machines,
                weekdays: weekday_breakdown(&daily),
            },
            coverage: DashboardCoverage {
                attribution_percent: attribution.percent,
                attribution_status: attribution.status,
                attribution_data_coverage_percent: attribution.data_coverage_percent,
                attributed_changes: attribution.attributed_changes,
                unattributed_changes: attribution.unattributed_changes,
                attribution_relevant_rows: attribution.relevant_rows,
                incomplete_attribution_rows: attribution.incomplete_rows,
                cost_percent: usage.as_ref().and_then(|row| {
                    (row.usage_events > 0)
                        .then(|| row.priced_events as f64 * 100.0 / row.usage_events as f64)
                }),
                token_percent: usage.as_ref().and_then(|row| {
                    (row.reported_tokens > 0)
                        .then(|| row.priced_tokens as f64 * 100.0 / row.reported_tokens as f64)
                }),
            },
            usage: usage
                .as_ref()
                .map(usage_response)
                .unwrap_or_else(empty_usage),
        })
    }

    fn daily_rows(range: &ResolvedRange, timeline: &Timeline) -> Vec<DailyTotalRow> {
        let mut rows = Vec::new();
        for offset in 0..range.days_included() {
            let day = range.start + Duration::days(offset);
            let day_range = ResolvedRange {
                start: day,
                end: day,
                timezone: range.timezone,
            };
            let (day_start, day_end) = day_range.unix_bounds();
            let total = timeline
                .bridged
                .iter()
                .filter_map(|interval| {
                    let start = interval.start.max(day_start);
                    let end = interval.end.min(day_end);
                    (end > start).then_some(end - start)
                })
                .sum::<f64>()
                .round() as i64;
            rows.push(DailyTotalRow {
                day: day.to_string(),
                total,
            });
        }
        rows
    }

    fn daily_totals(range: &ResolvedRange, timeline: Timeline) -> DailyTotalsResult {
        DailyTotalsResult {
            rows: Self::daily_rows(range, &timeline),
            intervals: timeline.bridged,
            browsing: browsing_summary(&timeline.browsing, range),
            metrics: DurationMetrics {
                comparable_seconds: timeline.comparable_seconds,
                ai_measured_seconds: timeline.ai_measured_seconds,
                ai_additional_seconds: timeline.ai_additional_seconds,
                calculation_version: timeline.calculation_version,
            },
        }
    }

    /// Models are counted in AI lines changed, not seconds: a model does not spend time
    /// in an editor, and reporting it in seconds would invite summing it against the
    /// editor breakdown (plan.md 9.0).
    async fn daily_attribution(
        &self,
        user_id: Uuid,
        range: &ResolvedRange,
    ) -> Result<(Vec<DailyAttributionRow>, Breakdown)> {
        // Two independent groupings over one canonical snapshot. The grouping
        // flag distinguishes actual values from ClickHouse's default keys.
        #[derive(clickhouse::Row, serde::Deserialize)]
        struct Group {
            model_group: u8,
            model: NamedTotalRow,
            daily: DailyAttributionRow,
        }
        let (start_epoch, end_epoch) = range.unix_bounds();
        let model = normalized_ai_model_dimension();
        let sql = format!(
                "SELECT toUInt8(grouping(day)) AS model_group,
                        {model} AS model_bucket,
                        toInt64(sumIf(ifNull(ai_lines_added, 0) + ifNull(ai_lines_deleted, 0),
                            actor_type IN ('ai_verified', 'ai_inferred'))) AS model_total,
                        toString(toDate(toDateTime(toUInt32(time), ?))) AS day,
                        sumIf(toUInt64(ifNull(ai_lines_added, 0)), actor_type IN ('ai_verified', 'ai_inferred')) AS ai_added,
                        sumIf(toUInt64(ifNull(ai_lines_deleted, 0)), actor_type IN ('ai_verified', 'ai_inferred')) AS ai_deleted,
                        sumIf(toUInt64(ifNull(ai_lines_added, 0)), actor_type = 'ai_verified') AS ai_verified_added,
                        sumIf(toUInt64(ifNull(ai_lines_deleted, 0)), actor_type = 'ai_verified') AS ai_verified_deleted,
                        sumIf(toUInt64(ifNull(ai_lines_added, 0)), actor_type = 'ai_inferred') AS ai_inferred_added,
                        sumIf(toUInt64(ifNull(ai_lines_deleted, 0)), actor_type = 'ai_inferred') AS ai_inferred_deleted,
                        sumIf(toUInt64(ifNull(human_lines_added, 0)), actor_type = 'human') AS human_added,
                        sumIf(toUInt64(ifNull(human_lines_deleted, 0)), actor_type = 'human') AS human_deleted,
                        sum(toUInt64(ifNull(unattributed_lines_added, 0)))
                            + sumIf(toUInt64(ifNull(ai_lines_added, 0) + ifNull(human_lines_added, 0)), actor_type = 'unknown') AS unknown_added,
                        sum(toUInt64(ifNull(unattributed_lines_deleted, 0)))
                            + sumIf(toUInt64(ifNull(ai_lines_deleted, 0) + ifNull(human_lines_deleted, 0)), actor_type = 'unknown') AS unknown_deleted,
                        countIf(
                            actor_type = 'unknown'
                            AND (
                                ifNull(ai_lines_added, 0) > 0 OR ifNull(ai_lines_deleted, 0) > 0
                                OR ifNull(human_lines_added, 0) > 0 OR ifNull(human_lines_deleted, 0) > 0
                                OR ifNull(unattributed_lines_added, 0) > 0
                                OR ifNull(unattributed_lines_deleted, 0) > 0
                            )
                        ) AS unknown_attribution_rows,
                        countIf(
                            ifNull(ai_lines_added, 0) > 0 OR ifNull(ai_lines_deleted, 0) > 0
                            OR ifNull(human_lines_added, 0) > 0 OR ifNull(human_lines_deleted, 0) > 0
                            OR ifNull(unattributed_lines_added, 0) > 0
                            OR ifNull(unattributed_lines_deleted, 0) > 0
                        ) AS attribution_relevant_rows,
                        countIf(
                            (
                                ifNull(ai_lines_added, 0) > 0 OR ifNull(ai_lines_deleted, 0) > 0
                                OR ifNull(human_lines_added, 0) > 0 OR ifNull(human_lines_deleted, 0) > 0
                                OR ifNull(unattributed_lines_added, 0) > 0
                                OR ifNull(unattributed_lines_deleted, 0) > 0
                            )
                            AND actor_type != 'unknown'
                        ) AS complete_attribution_rows
                 FROM wakaclock.heartbeats_canonical
                 WHERE user_id = ? AND time >= ? AND time < ?
                 GROUP BY GROUPING SETS ((day), (model_bucket))
                 HAVING model_group = 0 OR model_total > 0
                 ORDER BY model_group ASC, model_total DESC, model_bucket ASC
                 LIMIT {limit} SETTINGS group_by_use_nulls = 0",
                 limit = range.days_included() + 20);
        let groups = self
            .clickhouse
            .get_client()
            .query(&sql)
            .bind(range.timezone.to_string())
            .bind(user_id)
            .bind(start_epoch)
            .bind(end_epoch)
            .fetch_all::<Group>()
            .await
            .map_err(|error| {
                anyhow::anyhow!("ClickHouse dashboard attribution query error: {error}")
            })?;
        let mut days = Vec::new();
        let mut models = Vec::new();
        for group in groups {
            if group.model_group == 0 {
                days.push(group.daily);
            } else if models.len() < 20 {
                models.push((group.model.name, group.model.total));
            }
        }
        Ok((
            zero_fill_attribution(days, range),
            Breakdown::new(Metric::AiLinesChanged, models),
        ))
    }

    async fn usage_summary(
        &self,
        user_id: Uuid,
        range: &ResolvedRange,
    ) -> Result<Option<UsageSummaryRow>> {
        let (start_epoch, end_epoch) = range.unix_bounds();
        let row = self
            .clickhouse
            .get_client()
            .query(
                "SELECT count() AS usage_events,
                        sum(toUInt64(ifNull(usage.prompt_count, 0))) AS prompts,
                        uniqExact(usage.ai_session_id) AS sessions,
                        sum(toUInt64(ifNull(usage.input_tokens, 0))) AS input_tokens,
                        sum(toUInt64(ifNull(usage.output_tokens, 0))) AS output_tokens,
                        sum(toUInt64(ifNull(usage.cache_read_tokens, 0))) AS cache_read_tokens,
                        sum(toUInt64(ifNull(usage.cache_write_tokens, 0))) AS cache_write_tokens,
                        sum(toUInt64(ifNull(usage.input_tokens, 0) + ifNull(usage.output_tokens, 0)
                            + ifNull(usage.cache_read_tokens, 0) + ifNull(usage.cache_write_tokens, 0))) AS reported_tokens,
                        sumIf(toUInt64(ifNull(usage.input_tokens, 0) + ifNull(usage.output_tokens, 0)
                            + ifNull(usage.cache_read_tokens, 0) + ifNull(usage.cache_write_tokens, 0)),
                              isNotNull(usage.estimated_cost_microusd)) AS priced_tokens,
                        sum(toUInt64(ifNull(usage.estimated_cost_microusd, 0))) AS estimated_cost_microusd,
                        countIf(isNotNull(usage.estimated_cost_microusd)) AS priced_events
                 FROM wakaclock.ai_usage_events AS usage FINAL
                 WHERE usage.user_id = ? AND usage.event_time >= ? AND usage.event_time < ?",
            )
            .bind(user_id)
            .bind(start_epoch.max(0.0) as u32)
            .bind(end_epoch.max(0.0) as u32)
            .fetch_one::<UsageSummaryRow>()
            .await
            .map_err(|error| anyhow::anyhow!("ClickHouse dashboard usage query error: {error}"))?;

        Ok((row.usage_events > 0).then_some(row))
    }

    /// Rank the display dimension from the same clipped intervals as the daily totals.
    fn duration_breakdown(
        intervals: &[CanonicalInterval],
        dimension: Dimension,
        total: i64,
    ) -> Breakdown {
        Self::rounded_breakdown(report_totals(intervals, dimension), total)
    }

    // Daily totals are rounded independently. Apportion their sum by duration
    // using largest remainders, keeping original rank as a deterministic tie break.
    fn rounded_breakdown(totals: Vec<(String, f64, u64)>, total: i64) -> Breakdown {
        let seconds: f64 = totals.iter().map(|row| row.1).sum();
        let mut remaining = total;
        let mut fractions = Vec::with_capacity(totals.len());
        let mut rows: Vec<_> = totals
            .into_iter()
            .enumerate()
            .map(|(index, (name, value, _))| {
                let share = if seconds > 0.0 {
                    value / seconds * total as f64
                } else {
                    0.0
                };
                let whole = share.floor() as i64;
                remaining -= whole;
                fractions.push((index, share.fract()));
                (name, whole)
            })
            .collect();
        fractions.sort_by(|a, b| b.1.total_cmp(&a.1));
        for (index, _) in fractions.into_iter().take(remaining.max(0) as usize) {
            rows[index].1 += 1;
        }
        Breakdown::new(Metric::ActiveDuration, rows)
    }
}

fn normalized_ai_model_dimension() -> &'static str {
    // `ai_model` is Nullable(String) in ClickHouse. Normalize it in the selected
    // branch as well as the fallback so the aliased `name` column is plain String;
    // NamedTotalRow intentionally does not decode nullable names.
    "if(actor_type = 'ai_verified' AND lower(trim(ifNull(identity_status, ''))) = 'confirmed' AND lower(trim(ifNull(identity_reason, ''))) = '' AND lower(trim(ifNull(ai_agent, ''))) NOT IN ('', 'null', 'undefined', 'unknown', '<unknown>') AND lower(trim(ifNull(ai_provider, ''))) NOT IN ('', 'null', 'undefined', 'unknown', '<unknown>', 'not reported', 'provider not reported', '<synthetic>', 'synthetic', 'internal model marker', 'internal_model_marker') AND lower(trim(ifNull(ai_model, ''))) NOT IN ('', 'null', 'undefined', 'unknown', '<unknown>', 'not reported', 'model not reported', '<synthetic>', 'synthetic', 'internal model marker', 'internal_model_marker') AND lower(trim(ifNull(ai_confidence, ''))) IN ('verified', 'correlated') AND lower(trim(ifNull(identity_source, ifNull(ai_source, '')))) IN ('agent_hook', 'mcp', 'structured_mcp', 'transcript'), ifNull(nullIf(ai_model, ''), 'Unknown'), 'Unattributed AI')"
}

/// Group daily totals into Monday–Sunday, always emitting all seven days.
///
/// A weekday missing from the response would make the chart's bars shift position
/// between requests, so zero-activity days are kept rather than filtered out.
fn weekday_breakdown(daily: &[DailyTotalRow]) -> Breakdown {
    let mut totals = [0_i64; 7];

    for row in daily {
        if let Ok(date) = NaiveDate::parse_from_str(&row.day, "%Y-%m-%d") {
            // `num_days_from_monday` is 0 for Monday, matching WEEKDAYS' order.
            totals[date.weekday().num_days_from_monday() as usize] += row.total;
        }
    }

    Breakdown::new(
        Metric::ActiveDuration,
        WEEKDAYS
            .iter()
            .zip(totals)
            .map(|(name, total)| ((*name).to_string(), total))
            .collect(),
    )
}

#[derive(Debug, Clone, Copy)]
struct AttributionCoverage {
    percent: Option<f64>,
    data_coverage_percent: Option<f64>,
    status: AttributionCoverageStatus,
    attributed_changes: u64,
    unattributed_changes: u64,
    relevant_rows: u64,
    incomplete_rows: u64,
}

fn attribution_coverage(rows: &[DailyAttributionRow]) -> AttributionCoverage {
    let attributed_changes: u64 = rows
        .iter()
        .map(|row| row.ai_added + row.ai_deleted + row.human_added + row.human_deleted)
        .sum();
    let unattributed_changes: u64 = rows
        .iter()
        .map(|row| row.unknown_added + row.unknown_deleted)
        .sum();
    let relevant_rows: u64 = rows.iter().map(|row| row.attribution_relevant_rows).sum();
    let complete_rows: u64 = rows.iter().map(|row| row.complete_attribution_rows).sum();
    let incomplete_rows = relevant_rows.saturating_sub(complete_rows);
    let known_changes = attributed_changes.saturating_add(unattributed_changes);

    let percent =
        (known_changes > 0).then(|| attributed_changes as f64 * 100.0 / known_changes as f64);
    let data_coverage_percent =
        (relevant_rows > 0).then(|| complete_rows as f64 * 100.0 / relevant_rows as f64);
    let status = if relevant_rows == 0 {
        AttributionCoverageStatus::NoActivity
    } else if incomplete_rows > 0 {
        AttributionCoverageStatus::Partial
    } else {
        AttributionCoverageStatus::Complete
    };

    AttributionCoverage {
        percent,
        data_coverage_percent,
        status,
        attributed_changes,
        unattributed_changes,
        relevant_rows,
        incomplete_rows,
    }
}

fn empty_usage() -> DashboardUsageSummary {
    DashboardUsageSummary {
        prompts: None,
        sessions: None,
        tokens: DashboardTokenTotals {
            input: None,
            output: None,
            cache_read: None,
            cache_write: None,
            total: None,
            coverage_percent: None,
        },
        estimated_spend: DashboardEstimatedSpend {
            amount_microusd: None,
            coverage_percent: None,
            currency: "USD",
        },
    }
}

fn usage_response(row: &UsageSummaryRow) -> DashboardUsageSummary {
    let total = row
        .input_tokens
        .saturating_add(row.output_tokens)
        .saturating_add(row.cache_read_tokens)
        .saturating_add(row.cache_write_tokens);
    DashboardUsageSummary {
        prompts: Some(row.prompts),
        sessions: Some(row.sessions),
        tokens: DashboardTokenTotals {
            input: Some(row.input_tokens),
            output: Some(row.output_tokens),
            cache_read: Some(row.cache_read_tokens),
            cache_write: Some(row.cache_write_tokens),
            total: Some(total),
            coverage_percent: (row.reported_tokens > 0)
                .then(|| row.priced_tokens as f64 * 100.0 / row.reported_tokens as f64),
        },
        estimated_spend: DashboardEstimatedSpend {
            amount_microusd: (row.priced_events > 0).then_some(row.estimated_cost_microusd),
            coverage_percent: (row.usage_events > 0)
                .then(|| row.priced_events as f64 * 100.0 / row.usage_events as f64),
            currency: "USD",
        },
    }
}

fn zero_fill_attribution(
    mut rows: Vec<DailyAttributionRow>,
    range: &ResolvedRange,
) -> Vec<DailyAttributionRow> {
    let values: HashMap<NaiveDate, DailyAttributionRow> = rows
        .drain(..)
        .filter_map(|row| {
            NaiveDate::parse_from_str(&row.day, "%Y-%m-%d")
                .ok()
                .map(|day| (day, row))
        })
        .collect();
    (0..range.days_included())
        .map(|offset| {
            let day = range.start + Duration::days(offset);
            values.get(&day).cloned().unwrap_or(DailyAttributionRow {
                day: day.to_string(),
                ai_added: 0,
                ai_deleted: 0,
                ai_verified_added: 0,
                ai_verified_deleted: 0,
                ai_inferred_added: 0,
                ai_inferred_deleted: 0,
                human_added: 0,
                human_deleted: 0,
                unknown_added: 0,
                unknown_deleted: 0,
                unknown_attribution_rows: 0,
                attribution_relevant_rows: 0,
                complete_attribution_rows: 0,
            })
        })
        .collect()
}

/// Input has already been canonicalized and clipped: overlap belongs to one domain
/// and project, so every breakdown sums to the same measured union.
fn browsing_summary(
    intervals: &[crate::services::activity_timeline::CanonicalInterval],
    range: &ResolvedRange,
) -> DashboardBrowsing {
    let mut domains = HashMap::<String, f64>::new();
    let mut projects = HashMap::<String, f64>::new();
    let mut daily = Vec::new();
    for interval in intervals {
        let seconds = interval.end - interval.start;
        *domains.entry(interval.entity.clone()).or_default() += seconds;
        *projects
            .entry(
                interval
                    .project
                    .clone()
                    .unwrap_or_else(|| "Unassigned".into()),
            )
            .or_default() += seconds;
    }
    for offset in 0..range.days_included() {
        let day = range.start + Duration::days(offset);
        let (start, end) = ResolvedRange {
            start: day,
            end: day,
            timezone: range.timezone,
        }
        .unix_bounds();
        let seconds = intervals
            .iter()
            .map(|i| (i.end.min(end) - i.start.max(start)).max(0.0))
            .sum();
        daily.push(BrowsingTotal {
            name: day.to_string(),
            seconds,
        });
    }
    fn sorted(map: HashMap<String, f64>) -> Vec<BrowsingTotal> {
        let mut rows: Vec<_> = map
            .into_iter()
            .map(|(name, seconds)| BrowsingTotal { name, seconds })
            .collect();
        rows.sort_by(|a, b| {
            b.seconds
                .total_cmp(&a.seconds)
                .then_with(|| a.name.cmp(&b.name))
        });
        rows
    }
    DashboardBrowsing {
        total_seconds: intervals.iter().map(|i| i.end - i.start).sum(),
        domains: sorted(domains),
        projects: sorted(projects),
        daily,
        calculation_version: "browser_foreground_v1",
    }
}

#[cfg(test)]
mod tests {
    use chrono::NaiveDate;

    use crate::model::ai_usage::AiUsageEventRow;
    use crate::repository::ai_usage::AiUsageRepository;

    use super::*;
    use crate::config::DEFAULT_IDLE_TIMEOUT_MINUTES;

    #[test]
    fn browsing_breakdowns_preserve_measured_seconds_across_local_midnight() {
        use crate::services::activity_timeline::CanonicalInterval;
        use wakaclock_core::heartbeat::ActorType;

        let boundary = chrono::DateTime::parse_from_rfc3339("2026-10-06T17:00:00Z")
            .unwrap()
            .timestamp() as f64;
        let interval = |start, end, entity: &str, project: Option<&str>| CanonicalInterval {
            segment_id: "segment".into(),
            heartbeat_id: "heartbeat".into(),
            start,
            end,
            source: "browser_foreground_v1".into(),
            actor_type: ActorType::Unknown,
            actor_confidence: 0.0,
            entity: entity.into(),
            project: project.map(str::to_string),
            project_id: None,
            branch: None,
            language: None,
            category: "browsing".into(),
            editor: "AtoAxis Browser".into(),
            operating_system: "macOS".into(),
            machine: "fixture".into(),
        };
        let range = ResolvedRange {
            start: NaiveDate::from_ymd_opt(2026, 10, 6).unwrap(),
            end: NaiveDate::from_ymd_opt(2026, 10, 7).unwrap(),
            timezone: chrono_tz::Asia::Bangkok,
        };
        let summary = browsing_summary(
            &[
                interval(boundary - 30.0, boundary + 30.0, "example.com", None),
                interval(
                    boundary + 30.0,
                    boundary + 120.0,
                    "docs.example.com",
                    Some("Docs"),
                ),
            ],
            &range,
        );
        assert_eq!(summary.total_seconds, 150.0);
        assert_eq!(
            summary.domains.iter().map(|row| row.seconds).sum::<f64>(),
            150.0
        );
        assert_eq!(
            summary.projects.iter().map(|row| row.seconds).sum::<f64>(),
            150.0
        );
        assert_eq!(summary.daily[0].name, "2026-10-06");
        assert_eq!(summary.daily[0].seconds, 30.0);
        assert_eq!(summary.daily[1].name, "2026-10-07");
        assert_eq!(summary.daily[1].seconds, 120.0);
        assert_eq!(summary.domains[0].name, "docs.example.com");
        assert_eq!(summary.projects[1].name, "Unassigned");
        assert_eq!(summary.calculation_version, "browser_foreground_v1");
    }

    #[test]
    fn all_duration_rows_reconcile_with_the_displayed_daily_sum() {
        let totals = (0..25).map(|i| (i.to_string(), 1.4, 1)).collect();
        let bars = DashboardAnalyticsService::rounded_breakdown(totals, 35);
        assert_eq!(bars.items.len(), 25);
        assert_eq!(bars.total, 35);
        assert_eq!(bars.items[9].value, 2);
        assert_eq!(bars.items[10].value, 1);
        let days = DashboardAnalyticsService::rounded_breakdown(
            vec![("A".into(), 5.2, 1), ("B".into(), 3.8, 1)],
            8,
        );
        assert_eq!(days.total, 8);
        assert_eq!(days.items[0].value, 5);
        assert_eq!(days.items[1].value, 3);
    }

    #[test]
    fn empty_snapshot_has_no_duration_bars() {
        let bars = DashboardAnalyticsService::duration_breakdown(&[], Dimension::Language, 0);
        assert!(bars.items.is_empty());
        assert_eq!(bars.total, 0);
    }

    #[test]
    fn inferred_ai_models_are_grouped_as_unattributed() {
        assert_eq!(
            normalized_ai_model_dimension(),
    "if(actor_type = 'ai_verified' AND lower(trim(ifNull(identity_status, ''))) = 'confirmed' AND lower(trim(ifNull(identity_reason, ''))) = '' AND lower(trim(ifNull(ai_agent, ''))) NOT IN ('', 'null', 'undefined', 'unknown', '<unknown>') AND lower(trim(ifNull(ai_provider, ''))) NOT IN ('', 'null', 'undefined', 'unknown', '<unknown>', 'not reported', 'provider not reported', '<synthetic>', 'synthetic', 'internal model marker', 'internal_model_marker') AND lower(trim(ifNull(ai_model, ''))) NOT IN ('', 'null', 'undefined', 'unknown', '<unknown>', 'not reported', 'model not reported', '<synthetic>', 'synthetic', 'internal model marker', 'internal_model_marker') AND lower(trim(ifNull(ai_confidence, ''))) IN ('verified', 'correlated') AND lower(trim(ifNull(identity_source, ifNull(ai_source, '')))) IN ('agent_hook', 'mcp', 'structured_mcp', 'transcript'), ifNull(nullIf(ai_model, ''), 'Unknown'), 'Unattributed AI')"
        );
    }

    fn day(date: &str, total: i64) -> DailyTotalRow {
        DailyTotalRow {
            day: date.to_string(),
            total,
        }
    }

    #[test]
    fn weekday_breakdown_always_returns_seven_days_in_order() {
        let breakdown = weekday_breakdown(&[day("2026-08-13", 3_600)]);

        assert_eq!(breakdown.items.len(), 7);
        assert_eq!(breakdown.items[0].name, "Monday");
        assert_eq!(breakdown.items[6].name, "Sunday");
        // 2026-08-13 is a Thursday.
        assert_eq!(breakdown.items[3].value, 3_600);
    }

    #[test]
    fn weekday_breakdown_sums_repeats_of_the_same_weekday() {
        let breakdown = weekday_breakdown(&[day("2026-08-13", 100), day("2026-08-06", 50)]);
        assert_eq!(breakdown.items[3].value, 150, "both are Thursdays");
    }

    #[test]
    fn weekday_breakdown_ignores_unparseable_dates_without_dropping_the_chart() {
        let breakdown = weekday_breakdown(&[day("not-a-date", 999), day("2026-08-13", 10)]);
        assert_eq!(breakdown.items.len(), 7);
        assert_eq!(breakdown.total, 10);
    }

    fn attribution_row(
        attributed: u64,
        unattributed: u64,
        relevant_rows: u64,
        complete_rows: u64,
    ) -> DailyAttributionRow {
        DailyAttributionRow {
            day: "2026-08-28".to_string(),
            ai_added: attributed,
            ai_deleted: 0,
            ai_verified_added: attributed,
            ai_verified_deleted: 0,
            ai_inferred_added: 0,
            ai_inferred_deleted: 0,
            human_added: 0,
            human_deleted: 0,
            unknown_added: unattributed,
            unknown_deleted: 0,
            unknown_attribution_rows: relevant_rows.saturating_sub(complete_rows),
            attribution_relevant_rows: relevant_rows,
            complete_attribution_rows: complete_rows,
        }
    }

    #[test]
    fn attribution_coverage_reports_complete_measured_changes() {
        let coverage = attribution_coverage(&[attribution_row(90, 10, 2, 2)]);

        assert_eq!(coverage.status, AttributionCoverageStatus::Complete);
        assert_eq!(coverage.attributed_changes, 90);
        assert_eq!(coverage.unattributed_changes, 10);
        assert!((coverage.percent.unwrap() - 90.0).abs() < f64::EPSILON);
        assert!((coverage.data_coverage_percent.unwrap() - 100.0).abs() < f64::EPSILON);
        assert_eq!(coverage.incomplete_rows, 0);
    }

    #[test]
    fn attribution_coverage_keeps_partial_measurement_and_discloses_metadata_gap() {
        let coverage = attribution_coverage(&[attribution_row(90, 10, 2, 1)]);

        assert_eq!(coverage.status, AttributionCoverageStatus::Partial);
        assert!((coverage.percent.unwrap() - 90.0).abs() < f64::EPSILON);
        assert!((coverage.data_coverage_percent.unwrap() - 50.0).abs() < f64::EPSILON);
        assert_eq!(coverage.incomplete_rows, 1);
    }

    #[test]
    fn attribution_coverage_reports_no_activity_without_nan_or_fake_zero_percent() {
        let coverage = attribution_coverage(&[]);

        assert_eq!(coverage.status, AttributionCoverageStatus::NoActivity);
        assert_eq!(coverage.percent, None);
        assert_eq!(coverage.data_coverage_percent, None);
        assert_eq!(coverage.relevant_rows, 0);
    }

    #[tokio::test]
    #[ignore = "requires isolated ClickHouse via CLICKHOUSE_TEST_URL"]
    async fn attribution_and_models_share_only_one_request() {
        let ch = crate::test_support::clickhouse_client().await;
        crate::repository::heartbeat::HeartbeatRepository::new(ch.clone())
            .migrate()
            .await
            .unwrap();
        let service = DashboardAnalyticsService::new(ch.clone(), 120.0);
        let range = ResolvedRange::parse("1970-01-01", "1970-01-02", Some("UTC")).unwrap();
        let user = Uuid::new_v4();
        let (days, models) = service.daily_attribution(user, &range).await.unwrap();
        assert_eq!(days.len(), 2);
        assert!(models.items.is_empty());
        ch.get_client().query(
            "INSERT INTO wakaclock.heartbeats (user_id, entity, entity_type, time, heartbeat_id,
             actor_type, ai_lines_added, ai_lines_deleted, human_lines_added, ai_model)
             VALUES (?, 'a.rs','file', 42,'a','ai_inferred',3,2,0,'unconfirmed'),
                    (?, 'a.rs','file', 43,'b','human',90,1,7,'ignored'),
                    (?, 'a.rs','file', 86400,'c','ai_verified',1,0,0,NULL),
                    (?, 'a.rs','file', 172800,'d','ai_verified',30,0,0,NULL),
                    (?, 'a.rs','file', 43,'e','ai_inferred',60,0,0,NULL)"
        ).bind(user).bind(user).bind(user).bind(user).bind(Uuid::new_v4()).execute().await.unwrap();
        let (days, models) = service.daily_attribution(user, &range).await.unwrap();
        assert_eq!(
            (days[0].ai_added, days[0].ai_deleted, days[0].human_added),
            (3, 2, 7)
        );
        assert_eq!(days[1].ai_verified_added, 1);
        assert_eq!(models.items.len(), 1);
        assert_eq!(models.items[0].name, "Unattributed AI");
        assert_eq!(models.total, 6);
    }

    #[tokio::test]
    #[ignore = "requires an isolated ClickHouse 24.10 instance via CLICKHOUSE_TEST_URL"]
    async fn usage_summary_handles_reported_and_nullable_tokens_without_nested_aggregates() {
        let clickhouse = crate::test_support::clickhouse_client().await;
        let usage_repo = AiUsageRepository::new(clickhouse.clone());
        usage_repo.migrate().await.unwrap();

        let user_id = Uuid::new_v4();
        let range = ResolvedRange::parse("2026-08-01", "2026-08-01", Some("UTC")).unwrap();
        let service =
            DashboardAnalyticsService::new(clickhouse, DEFAULT_IDLE_TIMEOUT_MINUTES * 60.0);

        assert!(service
            .usage_summary(user_id, &range)
            .await
            .unwrap()
            .is_none());

        let day = NaiveDate::from_ymd_opt(2026, 8, 1).unwrap();
        let unix_day = day
            .signed_duration_since(NaiveDate::from_ymd_opt(1970, 1, 1).unwrap())
            .num_days() as u32;
        usage_repo
            .insert_usage_events(&[
                AiUsageEventRow {
                    collector_id: None,
                    user_id,
                    date: unix_day as u16,
                    usage_event_id: "dashboard-regression-priced".to_string(),
                    event_payload_hash: None,
                    ai_session_id: "dashboard-session-priced".to_string(),
                    event_time: unix_day * 86_400 + 60,
                    project_id: None,
                    project_attribution_method: None,
                    ai_agent: "test".to_string(),
                    ai_provider: Some("test".to_string()),
                    ai_model: Some("test".to_string()),
                    prompt_count: 2,
                    prompt_character_count: Some(16),
                    input_tokens: Some(100),
                    output_tokens: Some(20),
                    cache_read_tokens: Some(10),
                    cache_write_tokens: Some(5),
                    estimated_cost_microusd: Some(123),
                    pricing_version: Some("test".to_string()),
                    token_source: "reported".to_string(),
                    version: 1,
                    received_at: unix_day * 86_400 + 60,
                },
                AiUsageEventRow {
                    collector_id: None,
                    user_id,
                    date: unix_day as u16,
                    usage_event_id: "dashboard-regression-unpriced".to_string(),
                    event_payload_hash: None,
                    ai_session_id: "dashboard-session-unpriced".to_string(),
                    event_time: unix_day * 86_400 + 120,
                    project_id: None,
                    project_attribution_method: None,
                    ai_agent: "test".to_string(),
                    ai_provider: None,
                    ai_model: None,
                    prompt_count: 3,
                    prompt_character_count: None,
                    input_tokens: None,
                    output_tokens: Some(30),
                    cache_read_tokens: None,
                    cache_write_tokens: None,
                    estimated_cost_microusd: None,
                    pricing_version: None,
                    token_source: "reported".to_string(),
                    version: 1,
                    received_at: unix_day * 86_400 + 120,
                },
            ])
            .await
            .unwrap();

        let summary = service
            .usage_summary(user_id, &range)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(summary.usage_events, 2);
        assert_eq!(summary.prompts, 5);
        assert_eq!(summary.sessions, 2);
        assert_eq!(summary.input_tokens, 100);
        assert_eq!(summary.output_tokens, 50);
        assert_eq!(summary.cache_read_tokens, 10);
        assert_eq!(summary.cache_write_tokens, 5);
        assert_eq!(summary.reported_tokens, 165);
        assert_eq!(summary.priced_tokens, 135);
        assert_eq!(summary.estimated_cost_microusd, 123);
        assert_eq!(summary.priced_events, 1);
    }
}
