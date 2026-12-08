use super::{envelope, work_sessions, ApiError, V2Envelope};
use crate::{
    infrastructure::{app::AppState, postgres::PostgresClient},
    middleware::auth,
    model::project_intelligence::{DecisionInput, ReceiptCitation},
    repository::project_intelligence as repository,
    services::project_intelligence::{digest, replay_sharing_generation, replay_token_hash},
};
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::{IntoResponse, Response},
    routing::{delete, get},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use uuid::Uuid;

type Data = Result<Json<V2Envelope<Value>>, ApiError>;

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/me/projects/:project/intelligence/decisions",
            get(list_decisions).post(create_decision),
        )
        .route(
            "/me/projects/:project/intelligence/decisions/:id",
            axum::routing::put(update_decision).delete(delete_decision),
        )
        .route(
            "/me/projects/:project/intelligence/replay/:receipt",
            get(replay_preview),
        )
        .route(
            "/me/projects/:project/intelligence/shares",
            get(list_shares).post(publish_share),
        )
        .route(
            "/me/projects/:project/intelligence/shares/:id",
            delete(revoke_share),
        )
}

fn response(value: Value) -> Data {
    Ok(Json(envelope(value, "UTC", None)))
}

async fn owned_project(state: &AppState, user: Uuid, project: Uuid) -> Result<(), ApiError> {
    if state
        .project_identity_service
        .owned_identity(user, project)
        .await
        .map_err(ApiError::internal)?
        .is_none()
    {
        return Err(ApiError::not_found("Project not found."));
    }
    Ok(())
}

async fn project_scope<'a>(
    state: &'a AppState,
    headers: &HeaderMap,
    project: Uuid,
) -> Result<(Uuid, &'a PostgresClient), ApiError> {
    let user = auth::require_session_user(state, headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    if !state.config.work_sessions_enabled {
        return Err(ApiError::service_unavailable(
            "Project Intelligence is unavailable.",
        ));
    }
    let store = state.postgres.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Project Intelligence storage is unavailable.")
    })?;
    owned_project(state, user, project).await?;
    Ok((user, store))
}

#[derive(Deserialize)]
struct DecisionQuery {
    #[serde(default)]
    q: String,
}

#[derive(Deserialize)]
struct RevisionQuery {
    revision: i64,
}

async fn list_decisions(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(project): Path<Uuid>,
    Query(query): Query<DecisionQuery>,
) -> Data {
    let (user, store) = project_scope(&state, &headers, project).await?;
    if query.q.chars().count() > 100 {
        return Err(ApiError::bad_request(
            "Search is limited to 100 characters.",
        ));
    }
    let decisions = repository::list_decisions(store, user, project, query.q.trim(), None)
        .await
        .map_err(ApiError::internal)?;
    response(json!({ "decisions": decisions }))
}

async fn save_decision(
    state: &AppState,
    headers: &HeaderMap,
    project: Uuid,
    expected: Option<(Uuid, i64)>,
    mut input: DecisionInput,
) -> Data {
    let (user, store) = project_scope(state, headers, project).await?;
    input.title = input.title.trim().into();
    input.reason = input.reason.trim().into();
    if input.title.is_empty()
        || input.title.chars().count() > 180
        || input.reason.is_empty()
        || input.reason.chars().count() > 2000
        || input.title.contains('\0')
        || input.reason.contains('\0')
    {
        return Err(ApiError::bad_request(
            "Provide a title and reason within the character limits.",
        ));
    }
    if let Some(citation) = &input.citation {
        work_sessions::project_snapshot(
            state,
            user,
            project,
            &citation.receipt_id,
            Some(&citation.evidence_revision),
        )
        .await?;
    }
    let decision = repository::save_decision(store, user, project, expected, &input)
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(|| ApiError::conflict("Decision changed. Reload Project Memory."))?;
    response(json!(decision))
}

async fn create_decision(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(project): Path<Uuid>,
    Json(input): Json<DecisionInput>,
) -> Data {
    save_decision(&state, &headers, project, None, input).await
}

async fn update_decision(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((project, id)): Path<(Uuid, Uuid)>,
    Query(query): Query<RevisionQuery>,
    Json(input): Json<DecisionInput>,
) -> Data {
    save_decision(&state, &headers, project, Some((id, query.revision)), input).await
}

async fn delete_decision(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((project, id)): Path<(Uuid, Uuid)>,
    Query(query): Query<RevisionQuery>,
) -> Data {
    let (user, store) = project_scope(&state, &headers, project).await?;
    if !repository::delete_decision(store, user, project, id, query.revision)
        .await
        .map_err(ApiError::internal)?
    {
        return Err(ApiError::conflict(
            "Decision changed. Reload Project Memory.",
        ));
    }
    response(json!({ "withdrawn": true }))
}

async fn replay_preview(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((project, receipt)): Path<(Uuid, String)>,
) -> Data {
    let (user, store) = project_scope(&state, &headers, project).await?;
    let (revision, snapshot) =
        work_sessions::project_snapshot(&state, user, project, &receipt, None).await?;
    let decisions = repository::list_decisions(store, user, project, "", Some(&receipt))
        .await
        .map_err(ApiError::internal)?;
    let matching = decisions
        .into_iter()
        .filter(|decision| {
            decision
                .citation
                .as_ref()
                .is_some_and(|citation| citation.evidence_revision == revision)
        })
        .collect::<Vec<_>>();
    let preview_id = digest(&serde_json::to_vec(&snapshot).map_err(ApiError::internal)?);
    response(json!({
        "citation": ReceiptCitation { receipt_id: receipt, evidence_revision: revision },
        "preview_id": preview_id, "snapshot": snapshot, "decisions": matching,
        "sharing_available": replay_sharing_generation().is_some()
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublishInput {
    citation: ReceiptCitation,
    preview_id: String,
}

async fn publish_share(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(project): Path<Uuid>,
    Json(input): Json<PublishInput>,
) -> Data {
    let (user, store) = project_scope(&state, &headers, project).await?;
    let generation = replay_sharing_generation()
        .ok_or_else(|| ApiError::service_unavailable("Replay sharing is unavailable."))?;
    let (_, snapshot) = work_sessions::project_snapshot(
        &state,
        user,
        project,
        &input.citation.receipt_id,
        Some(&input.citation.evidence_revision),
    )
    .await?;
    if digest(&serde_json::to_vec(&snapshot).map_err(ApiError::internal)?) != input.preview_id {
        return Err(ApiError::conflict(
            "Replay preview changed. Review it before sharing.",
        ));
    }
    if snapshot.events.is_empty() {
        return Err(ApiError::bad_request(
            "There are no recorded events to share.",
        ));
    }
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let token_hash = replay_token_hash(generation, &token)
        .ok_or_else(|| ApiError::service_unavailable("Replay sharing is unavailable."))?;
    let share = repository::publish_replay(
        store,
        user,
        project,
        &input.citation,
        &token_hash,
        &snapshot,
    )
    .await
    .map_err(ApiError::internal)?;
    response(json!({ "share": share, "token": token }))
}

async fn list_shares(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(project): Path<Uuid>,
) -> Data {
    let (user, store) = project_scope(&state, &headers, project).await?;
    let shares = repository::list_replays(store, user, project)
        .await
        .map_err(ApiError::internal)?;
    response(json!({ "shares": shares }))
}

async fn revoke_share(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> Data {
    let (user, store) = project_scope(&state, &headers, project).await?;
    repository::revoke_replay(store, user, project, id)
        .await
        .map_err(ApiError::internal)?;
    response(json!({ "revoked": true }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PublicReplayInput {
    token: String,
}

async fn read_public(state: &AppState, token: &str) -> Option<Value> {
    let token_hash = replay_token_hash(replay_sharing_generation()?, token)?;
    let store = state.postgres.as_deref()?;
    let share = repository::lookup_replay(store, &token_hash).await.ok()??;
    owned_project(state, share.user_id, share.project_id)
        .await
        .ok()?;
    let (_, snapshot) = work_sessions::project_snapshot(
        state,
        share.user_id,
        share.project_id,
        &share.citation.receipt_id,
        Some(&share.citation.evidence_revision),
    )
    .await
    .ok()?;
    let current = repository::lookup_replay(store, &token_hash).await.ok()??;
    if share.snapshot != snapshot || current.snapshot != snapshot {
        return None;
    }
    Some(json!({ "snapshot": snapshot, "created_at": current.created_at }))
}

pub(crate) async fn public_replay(
    State(state): State<Arc<AppState>>,
    Json(input): Json<PublicReplayInput>,
) -> Response {
    let response = match read_public(&state, &input.token).await {
        Some(snapshot) => Json(snapshot).into_response(),
        None => ApiError::not_found("Replay unavailable.").into_response(),
    };
    let (mut parts, body) = response.into_parts();
    parts.headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    parts.headers.insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    parts.headers.insert(
        "x-robots-tag",
        header::HeaderValue::from_static("noindex, nofollow"),
    );
    Response::from_parts(parts, body)
}
