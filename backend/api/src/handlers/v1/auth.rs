use axum::{
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use std::net::SocketAddr;
use std::sync::Arc;

use crate::handlers::failure;
use crate::infrastructure::app::AppState;
use crate::middleware::auth;
use crate::model::auth::{AuthResponse, LoginRequest, RegisterRequest};

/// POST /api/v1/auth/register
pub async fn register(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<RegisterRequest>,
) -> Result<Json<AuthResponse>, (StatusCode, Json<serde_json::Value>)> {
    auth::check_rate_limit(
        &state,
        auth::client_ip(addr.ip(), &headers, &state.config.trusted_proxy_ips),
    )?;

    if payload.username.trim().is_empty()
        || payload.username.len() > 160
        || !(8..=1024).contains(&payload.password.len())
    {
        return Err(app_error(
            StatusCode::BAD_REQUEST,
            "username must contain 1-160 bytes and password 8-1024 bytes",
        ));
    }

    let data = state
        .user_service
        .register(
            payload.username.trim(),
            &payload.password,
            &state.config.jwt_secret,
        )
        .await
        .map_err(register_error)?;

    Ok(Json(AuthResponse { data }))
}

/// POST /api/v1/auth/login
pub async fn login(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Result<Json<AuthResponse>, (StatusCode, Json<serde_json::Value>)> {
    auth::check_rate_limit(
        &state,
        auth::client_ip(addr.ip(), &headers, &state.config.trusted_proxy_ips),
    )?;

    if payload.username.len() > 160 || payload.password.len() > 1024 {
        return Err(app_error(
            StatusCode::BAD_REQUEST,
            "credentials exceed size limits",
        ));
    }
    let data = state
        .user_service
        .login(
            payload.username.trim(),
            &payload.password,
            &state.config.jwt_secret,
        )
        .await
        .map_err(login_error)?;

    Ok(Json(AuthResponse { data }))
}

/// POST /api/v1/auth/logout. Revoking the same signed session twice is safe.
pub async fn logout(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<StatusCode, auth::AuthFailure> {
    auth::check_rate_limit(
        &state,
        auth::client_ip(addr.ip(), &headers, &state.config.trusted_proxy_ips),
    )?;
    let session = auth::session_to_revoke(&headers, &state.config.jwt_secret)
        .ok_or_else(auth::unauthorized)?;
    crate::services::session_revocation::revoke(
        state.postgres.as_deref(),
        &state.clickhouse.get_client(),
        session,
    )
    .await
    .map_err(|_| {
        app_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "session revocation temporarily unavailable",
        )
    })?;
    Ok(StatusCode::NO_CONTENT)
}

fn app_error(status: StatusCode, msg: &str) -> (StatusCode, Json<serde_json::Value>) {
    (status, Json(serde_json::json!({ "error": msg })))
}

/// Only a taken name is the caller's to fix. An outage must not read as a bad request,
/// nor show which store failed.
fn register_error(error: anyhow::Error) -> (StatusCode, Json<serde_json::Value>) {
    // Two replicas may both pass the initial lookup. Only the exact users
    // constraint represents the same outcome as an already reserved name.
    let name_conflict = error
        .downcast_ref::<tokio_postgres::Error>()
        .and_then(tokio_postgres::Error::as_db_error)
        .is_some_and(|db| {
            db.code() == &tokio_postgres::error::SqlState::UNIQUE_VIOLATION
                && db.table() == Some("users")
                && db.constraint() == Some("users_username_key")
        });
    if name_conflict || error.to_string() == "username already taken" {
        app_error(StatusCode::BAD_REQUEST, "username already taken")
    } else {
        failure::unavailable(error)
    }
}

fn login_error(error: anyhow::Error) -> (StatusCode, Json<serde_json::Value>) {
    if error.is::<crate::services::user::LoginRejected>() {
        app_error(StatusCode::UNAUTHORIZED, "invalid username or password")
    } else {
        failure::hide(StatusCode::SERVICE_UNAVAILABLE, &error);
        app_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "authentication service temporarily unavailable",
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn register_outage_is_not_a_bad_request() {
        let taken = register_error(anyhow::anyhow!("username already taken"));
        assert_eq!(taken.0, StatusCode::BAD_REQUEST);
        assert_eq!(taken.1["error"], "username already taken");
        let outage = register_error(anyhow::anyhow!("PostgreSQL connection unavailable"));
        assert_eq!(outage.0, StatusCode::SERVICE_UNAVAILABLE);
        assert!(!outage.1.to_string().contains("PostgreSQL"));
    }
    #[test]
    fn registration_never_classifies_unstructured_database_messages_as_name_conflicts() {
        let response = register_error(anyhow::anyhow!(
            "duplicate key value violates unique constraint users_username_key"
        ));
        assert_eq!(response.0, StatusCode::SERVICE_UNAVAILABLE);
        assert!(!response.1.to_string().contains("users_username_key"));
    }
    #[test]
    fn login_outage_is_not_bad_credentials() {
        assert_eq!(
            login_error(anyhow::anyhow!("database down")).0,
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            login_error(crate::services::user::LoginRejected.into()).0,
            StatusCode::UNAUTHORIZED
        );
    }
}
