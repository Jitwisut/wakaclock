//! Answers for failures the caller did not cause.

use axum::{http::StatusCode, Json};
use serde_json::{json, Value};

use crate::infrastructure::error_log;
use crate::services::authorization::AuthorizationDenied;
use crate::services::organizations::OrganizationRequestError;

/// Log why a dependency failed and return the sentence the caller may see.
pub(crate) fn hide(status: StatusCode, error: &anyhow::Error) -> &'static str {
    tracing::error!(
        status = status.as_u16(),
        cause = %error_log::cause(error),
        "request failed"
    );
    if status == StatusCode::SERVICE_UNAVAILABLE {
        "service temporarily unavailable"
    } else {
        "internal server error"
    }
}

/// 500 in the `{"error": …}` shape most handlers use.
pub(crate) fn internal(error: anyhow::Error) -> (StatusCode, Json<Value>) {
    respond(StatusCode::INTERNAL_SERVER_ERROR, &error)
}

/// A refusal of the request keeps its reason; anything else is our failure.
pub(crate) fn rejected_or_internal(error: anyhow::Error) -> (StatusCode, Json<Value>) {
    let status = if error.is::<AuthorizationDenied>() {
        StatusCode::FORBIDDEN
    } else {
        match error.downcast_ref::<OrganizationRequestError>() {
            Some(OrganizationRequestError::Conflict(_)) => StatusCode::CONFLICT,
            Some(OrganizationRequestError::Invalid(_)) => StatusCode::BAD_REQUEST,
            Some(OrganizationRequestError::NotFound(_)) => StatusCode::NOT_FOUND,
            None => return internal(error),
        }
    };
    (status, Json(json!({ "error": error.to_string() })))
}

/// For services whose refusals are plain text: a message that starts with one of
/// `refusals` is the caller's to fix (400), anything else is our failure.
pub(crate) fn invalid_or_internal(
    error: anyhow::Error,
    refusals: &[&str],
) -> (StatusCode, Json<Value>) {
    let message = error.to_string();
    if refusals.iter().any(|refusal| message.starts_with(refusal)) {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": message })))
    } else {
        internal(error)
    }
}

/// 503 in the same shape.
pub(crate) fn unavailable(error: anyhow::Error) -> (StatusCode, Json<Value>) {
    respond(StatusCode::SERVICE_UNAVAILABLE, &error)
}

fn respond(status: StatusCode, error: &anyhow::Error) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "error": hide(status, error) })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_caller_never_sees_the_cause() {
        let error = || anyhow::anyhow!("connect to db.internal:8123 as admin failed");
        for (response, status) in [
            (internal(error()), StatusCode::INTERNAL_SERVER_ERROR),
            (unavailable(error()), StatusCode::SERVICE_UNAVAILABLE),
        ] {
            assert_eq!(response.0, status);
            assert!(!response.1.to_string().contains("db.internal"));
        }
    }

    #[test]
    fn a_plain_refusal_is_recognised_only_by_its_own_text() {
        let refusals = ["pattern cannot be empty"];
        let refused = invalid_or_internal(anyhow::anyhow!("pattern cannot be empty"), &refusals);
        assert_eq!(refused.0, StatusCode::BAD_REQUEST);
        assert_eq!(refused.1["error"], "pattern cannot be empty");
        let outage = invalid_or_internal(anyhow::anyhow!("query failed: x"), &refusals);
        assert_eq!(outage.0, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(outage.1["error"], "internal server error");
    }

    #[test]
    fn a_refusal_keeps_its_reason_and_an_outage_is_not_a_refusal() {
        for (error, status, message) in [
            (
                AuthorizationDenied("not a member of this org").into(),
                StatusCode::FORBIDDEN,
                "not a member of this org",
            ),
            (
                OrganizationRequestError::Invalid("name cannot be empty").into(),
                StatusCode::BAD_REQUEST,
                "name cannot be empty",
            ),
            (
                OrganizationRequestError::NotFound("team not found").into(),
                StatusCode::NOT_FOUND,
                "team not found",
            ),
            (
                anyhow::anyhow!("ClickHouse query error: connection refused"),
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal server error",
            ),
        ] {
            let response = rejected_or_internal(error);
            assert_eq!(response.0, status);
            assert_eq!(response.1 .0, json!({ "error": message }));
        }
    }
}
