use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use std::sync::Arc;

use crate::infrastructure::app::AppState;
use crate::middleware::auth;
use crate::model::date_range::ResolvedRange;
use axum::response::{IntoResponse, Response};

#[derive(Debug, Deserialize)]
pub struct DashboardQuery {
    pub start: String,
    pub end: String,
    pub timezone: Option<String>,
}

/// GET /api/v1/dashboard/analytics
///
/// Range validation happens before any query runs, so a malformed date or unknown
/// timezone is a 400 describing the problem rather than an empty result set that looks
/// like "you did no work" (plan.md 9.8).
pub async fn overview(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(query): Query<DashboardQuery>,
) -> Result<Response, (StatusCode, Json<serde_json::Value>)> {
    let user_id = auth::require_scoped_user(&state, &headers, "read_stats").await?;
    auth::check_analytics_rate_limit(&state, user_id)?;

    let range = ResolvedRange::parse(
        &query.start,
        &query.end,
        crate::model::date_range::report_timezone(query.timezone.as_deref()).as_deref(),
    )
    .map_err(|error| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": error.to_string() })),
        )
    })?;

    let body = state
        .dashboard_load
        .analytics(user_id, &range, async {
            let response = state
                .dashboard_analytics_service
                .overview(user_id, &range)
                .await
                .map_err(dashboard_error)?;
            serde_json::to_vec(&response)
                .map(Into::into)
                .map_err(dashboard_error)
        })
        .await?;
    Ok((
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        body,
    )
        .into_response())
}

fn dashboard_error(error: impl std::fmt::Display) -> (StatusCode, Json<serde_json::Value>) {
    tracing::error!(error = %error, "dashboard analytics request failed");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": "Dashboard analytics request failed" })),
    )
}
