//! Organization membership, invitations and team administration.
use super::*;

pub async fn organizations_list(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<V2Envelope<Vec<Organization>>>, ApiError> {
    let user_id = require_scope(&state, &headers, "read_orgs").await?;
    let organizations = state
        .organizations_service
        .list_for_user(user_id)
        .await
        .map_err(ApiError::service_unavailable)?;
    Ok(Json(envelope(organizations, "UTC", None)))
}

pub async fn organizations_create(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(input): Json<CreateOrganizationRequest>,
) -> Result<(StatusCode, Json<V2Envelope<Organization>>), ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    ensure_pg_identity(&state, user_id).await?;
    let organization = state
        .organizations_service
        .create(user_id, input)
        .await
        .map_err(|error| {
            if error.to_string().contains("organization")
                || error.to_string().contains("slug")
                || error.to_string().contains("duplicate")
            {
                ApiError::bad_request(error.to_string())
            } else {
                ApiError::service_unavailable(error)
            }
        })?;
    Ok((
        StatusCode::CREATED,
        Json(envelope(organization, "UTC", None)),
    ))
}

pub async fn organization_get(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
) -> Result<Json<V2Envelope<Organization>>, ApiError> {
    let user_id = require_scope(&state, &headers, "read_orgs").await?;
    let organization = state
        .organizations_service
        .get(user_id, organization_id)
        .await
        .map_err(ApiError::service_unavailable)?
        .ok_or_else(|| ApiError::not_found("organization not found"))?;
    Ok(Json(envelope(organization, "UTC", None)))
}

pub async fn organization_update(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
    Json(input): Json<UpdateOrganizationRequest>,
) -> Result<Json<V2Envelope<Organization>>, ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let organization = state
        .organizations_service
        .update(user_id, organization_id, input)
        .await
        .map_err(|error| {
            if error.to_string().contains("permission")
                || error.to_string().contains("must contain")
            {
                ApiError::bad_request(error.to_string())
            } else {
                ApiError::service_unavailable(error)
            }
        })?
        .ok_or_else(|| ApiError::not_found("organization not found"))?;
    Ok(Json(envelope(organization, "UTC", None)))
}

pub async fn organization_members(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
) -> Result<Json<V2Envelope<Vec<OrganizationMember>>>, ApiError> {
    let user_id = require_scope(&state, &headers, "read_org_members").await?;
    let members = state
        .organizations_service
        .members(user_id, organization_id)
        .await
        .map_err(ApiError::service_unavailable)?;
    Ok(Json(envelope(members, "UTC", None)))
}

pub async fn organization_add_member(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
    Json(input): Json<AddOrganizationMemberRequest>,
) -> Result<(StatusCode, Json<V2Envelope<OrganizationMember>>), ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let member = state
        .organizations_service
        .add_member(user_id, organization_id, input)
        .await
        .map_err(organization_error)?;
    Ok((StatusCode::CREATED, Json(envelope(member, "UTC", None))))
}

pub(super) async fn organization_transfer_ownership(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((org, successor)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiError> {
    let actor = auth::require_session_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    state
        .organizations_service
        .transfer_ownership(actor, org, successor)
        .await
        .map_err(organization_error)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn organization_remove_member(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((organization_id, member_user_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    if state
        .organizations_service
        .remove_member(user_id, organization_id, member_user_id)
        .await
        .map_err(organization_error)?
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("organization member not found"))
    }
}

pub async fn organization_teams(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
) -> Result<Json<V2Envelope<Vec<OrganizationTeam>>>, ApiError> {
    let user_id = require_scope(&state, &headers, "read_orgs").await?;
    let teams = state
        .organizations_service
        .teams(user_id, organization_id)
        .await
        .map_err(ApiError::service_unavailable)?;
    Ok(Json(envelope(teams, "UTC", None)))
}

pub async fn organization_create_team(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
    Json(input): Json<CreateOrganizationTeamRequest>,
) -> Result<(StatusCode, Json<V2Envelope<OrganizationTeam>>), ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let team = state
        .organizations_service
        .create_team(user_id, organization_id, input)
        .await
        .map_err(|error| {
            if error.to_string().contains("team")
                || error.to_string().contains("slug")
                || error.to_string().contains("permission")
            {
                ApiError::bad_request(error.to_string())
            } else {
                ApiError::service_unavailable(error)
            }
        })?;
    Ok((StatusCode::CREATED, Json(envelope(team, "UTC", None))))
}

/// Maps organization service errors to HTTP: a denied action is 403, a fixable request
/// is 404/400, anything else (PostgreSQL down or unconfigured) is 503.
fn organization_error(error: anyhow::Error) -> ApiError {
    use crate::services::authorization::AuthorizationDenied;
    use crate::services::organizations::OrganizationRequestError;
    if let Some(denied) = error.downcast_ref::<AuthorizationDenied>() {
        return ApiError::forbidden(denied.to_string());
    }
    match error.downcast_ref::<OrganizationRequestError>() {
        Some(OrganizationRequestError::NotFound(message)) => ApiError::not_found(*message),
        Some(OrganizationRequestError::Invalid(message)) => ApiError::bad_request(*message),
        Some(OrganizationRequestError::Conflict(message)) => ApiError::conflict(*message),
        None => ApiError::service_unavailable(error),
    }
}

pub async fn organization_invite_member(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
    Json(input): Json<InviteOrganizationMemberRequest>,
) -> Result<(StatusCode, Json<V2Envelope<OrganizationUserInvite>>), ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let invite = state
        .organizations_service
        .invite_member(user_id, organization_id, input)
        .await
        .map_err(organization_error)?;
    Ok((StatusCode::CREATED, Json(envelope(invite, "UTC", None))))
}

pub async fn organization_invites(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(organization_id): Path<Uuid>,
) -> Result<Json<V2Envelope<Vec<OrganizationUserInvite>>>, ApiError> {
    let user_id = require_scope(&state, &headers, "read_orgs").await?;
    let invites = state
        .organizations_service
        .pending_invites(user_id, organization_id)
        .await
        .map_err(organization_error)?;
    Ok(Json(envelope(invites, "UTC", None)))
}

pub async fn organization_revoke_invite(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((organization_id, invite_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    if state
        .organizations_service
        .revoke_invite(user_id, organization_id, invite_id)
        .await
        .map_err(organization_error)?
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("invite not found"))
    }
}

pub async fn my_organization_invites(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<V2Envelope<Vec<OrganizationUserInvite>>>, ApiError> {
    let user_id = require_scope(&state, &headers, "read_orgs").await?;
    let invites = state
        .organizations_service
        .my_invites(user_id)
        .await
        .map_err(organization_error)?;
    Ok(Json(envelope(invites, "UTC", None)))
}

pub async fn accept_organization_invite(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(invite_id): Path<Uuid>,
) -> Result<Json<V2Envelope<AcceptedOrganizationInvite>>, ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let accepted = state
        .organizations_service
        .accept_invite(user_id, invite_id)
        .await
        .map_err(organization_error)?;
    Ok(Json(envelope(accepted, "UTC", None)))
}

pub async fn decline_organization_invite(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(invite_id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    if state
        .organizations_service
        .decline_invite(user_id, invite_id)
        .await
        .map_err(organization_error)?
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("invite not found"))
    }
}

pub async fn organization_team_members(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((organization_id, team_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<V2Envelope<Vec<OrganizationTeamMember>>>, ApiError> {
    let user_id = require_scope(&state, &headers, "read_orgs").await?;
    let members = state
        .organizations_service
        .team_members(user_id, organization_id, team_id)
        .await
        .map_err(organization_error)?;
    Ok(Json(envelope(members, "UTC", None)))
}

pub async fn organization_add_team_member(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((organization_id, team_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<AddOrganizationTeamMemberRequest>,
) -> Result<(StatusCode, Json<V2Envelope<OrganizationTeamMember>>), ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let member = state
        .organizations_service
        .add_team_member(user_id, organization_id, team_id, input)
        .await
        .map_err(organization_error)?;
    Ok((StatusCode::CREATED, Json(envelope(member, "UTC", None))))
}

pub async fn organization_remove_team_member(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path((organization_id, team_id, member_user_id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<StatusCode, ApiError> {
    let user_id = auth::require_account_user(&state, &headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    if state
        .organizations_service
        .remove_team_member(user_id, organization_id, team_id, member_user_id)
        .await
        .map_err(organization_error)?
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("team member not found"))
    }
}

#[cfg(test)]
mod organization_error_tests {
    use super::organization_error;
    use crate::services::authorization::AuthorizationDenied;
    use crate::services::organizations::OrganizationRequestError;
    use axum::http::StatusCode;

    #[test]
    fn maps_organization_errors_to_http_statuses() {
        let denied =
            organization_error(AuthorizationDenied("role does not permit this action").into());
        assert_eq!(denied.status, StatusCode::FORBIDDEN);
        assert_eq!(denied.message, "role does not permit this action");
        assert_eq!(
            organization_error(OrganizationRequestError::NotFound("team not found").into()).status,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            organization_error(OrganizationRequestError::Invalid("bad role").into()).status,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            organization_error(anyhow::anyhow!("PostgreSQL is not configured")).status,
            StatusCode::SERVICE_UNAVAILABLE
        );
    }
}
