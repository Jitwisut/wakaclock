use anyhow::Result;
use std::sync::Arc;
use uuid::Uuid;

use crate::model::org::{ROLE_MEMBER, ROLE_OWNER};
use crate::model::team::{TeamMemberRow, TeamRow};
use crate::repository::team::TeamRepository;
use crate::services::authorization::AuthorizationDenied;
use crate::services::org::{now_secs, OrgService};
use crate::services::organizations::OrganizationRequestError;

pub struct TeamService {
    repo: Arc<TeamRepository>,
    org_service: Arc<OrgService>,
}

impl TeamService {
    pub fn new(repo: Arc<TeamRepository>, org_service: Arc<OrgService>) -> Self {
        Self { repo, org_service }
    }

    /// Only an org owner/admin can create a team — matches plan.md 6.1's stated rule
    /// that only those roles may manage org structure, applied here one level down.
    pub async fn create(&self, org_id: Uuid, actor_user_id: Uuid, name: String) -> Result<TeamRow> {
        self.org_service
            .require_admin(org_id, actor_user_id)
            .await?;

        let name = name.trim().to_string();
        if name.is_empty() {
            return Err(OrganizationRequestError::Invalid("name cannot be empty").into());
        }

        let now = now_secs();
        let team = TeamRow {
            team_id: Uuid::new_v4(),
            org_id,
            name,
            created_at: now,
            updated_at: now,
        };
        self.repo.insert_team(&team).await?;

        // The creator is automatically a team member — otherwise the person who just
        // made the team wouldn't be able to create a presence room tied to it.
        self.repo
            .upsert_member(&TeamMemberRow {
                team_id: team.team_id,
                user_id: actor_user_id,
                role: ROLE_OWNER.to_string(),
                joined_at: now,
                updated_at: now,
            })
            .await?;

        Ok(team)
    }

    pub async fn add_member(
        &self,
        team_id: Uuid,
        actor_user_id: Uuid,
        member_user_id: Uuid,
    ) -> Result<()> {
        let team = self
            .repo
            .get(team_id)
            .await?
            .ok_or(OrganizationRequestError::NotFound("team not found"))?;

        self.org_service
            .require_admin(team.org_id, actor_user_id)
            .await?;

        let now = now_secs();
        self.repo
            .upsert_member(&TeamMemberRow {
                team_id,
                user_id: member_user_id,
                role: ROLE_MEMBER.to_string(),
                joined_at: now,
                updated_at: now,
            })
            .await
    }

    pub async fn list_for_org(&self, org_id: Uuid, actor_user_id: Uuid) -> Result<Vec<TeamRow>> {
        self.org_service
            .require_member(org_id, actor_user_id)
            .await?;
        self.repo.list_for_org(org_id).await
    }

    pub async fn get(&self, team_id: Uuid) -> Result<Option<TeamRow>> {
        self.repo.get(team_id).await
    }

    pub async fn is_member(&self, team_id: Uuid, user_id: Uuid) -> Result<bool> {
        self.repo.is_member(team_id, user_id).await
    }

    /// A room labelled with a team is open to that team only. A room without a team is an
    /// invite link: whoever has its id may join.
    pub async fn require_room_access(&self, team_id: Option<Uuid>, user_id: Uuid) -> Result<()> {
        match team_id {
            Some(team_id) if !self.is_member(team_id, user_id).await? => {
                Err(AuthorizationDenied("you are not a member of that team").into())
            }
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repository::org::OrgRepository;

    fn denied<T>(result: Result<T>) -> bool {
        result
            .err()
            .is_some_and(|e| e.downcast_ref::<AuthorizationDenied>().is_some())
    }

    #[tokio::test]
    #[ignore = "requires an isolated ClickHouse 24.10 instance via CLICKHOUSE_TEST_URL"]
    async fn teams_and_their_rooms_are_closed_to_outsiders() {
        let clickhouse = crate::test_support::clickhouse_client().await;
        let org_repo = Arc::new(OrgRepository::new(clickhouse.clone()));
        org_repo.migrate().await.unwrap();
        let team_repo = Arc::new(TeamRepository::new(clickhouse));
        team_repo.migrate().await.unwrap();
        let orgs = Arc::new(OrgService::new(org_repo));
        let teams = TeamService::new(team_repo, orgs.clone());

        let (owner, colleague, outsider) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let org = orgs.create(owner, "org".into()).await.unwrap();
        let team = teams
            .create(org.org_id, owner, "team".into())
            .await
            .unwrap();
        teams
            .add_member(team.team_id, owner, colleague)
            .await
            .unwrap();

        // Refusals must stay typed: the handler answers anything else with a 500.
        assert!(denied(
            teams.add_member(team.team_id, colleague, outsider).await
        ));
        assert!(denied(
            teams.create(org.org_id, outsider, "team".into()).await
        ));
        let missing = teams.add_member(Uuid::new_v4(), owner, colleague).await;
        assert_eq!(
            missing
                .unwrap_err()
                .downcast_ref::<OrganizationRequestError>(),
            Some(&OrganizationRequestError::NotFound("team not found"))
        );

        let listed = teams.list_for_org(org.org_id, owner).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert!(denied(teams.list_for_org(org.org_id, outsider).await));
        assert!(denied(teams.list_for_org(Uuid::new_v4(), owner).await));

        let room_team = Some(team.team_id);
        assert!(teams
            .require_room_access(room_team, colleague)
            .await
            .is_ok());
        assert!(denied(teams.require_room_access(room_team, outsider).await));
        assert!(teams.require_room_access(None, outsider).await.is_ok());
    }
}
