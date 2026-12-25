use anyhow::Result;
use std::sync::Arc;
use uuid::Uuid;

use crate::model::org::{OrgMemberRow, OrgRow, ROLE_ADMIN, ROLE_OWNER};
use crate::repository::org::OrgRepository;
use crate::services::authorization::AuthorizationDenied;
use crate::services::organizations::OrganizationRequestError;

pub struct OrgService {
    repo: Arc<OrgRepository>,
}

impl OrgService {
    pub fn new(repo: Arc<OrgRepository>) -> Self {
        Self { repo }
    }

    pub async fn create(&self, owner_user_id: Uuid, name: String) -> Result<OrgRow> {
        let name = name.trim().to_string();
        if name.is_empty() {
            return Err(OrganizationRequestError::Invalid("name cannot be empty").into());
        }

        let now = now_secs();
        let org = OrgRow {
            org_id: Uuid::new_v4(),
            name,
            owner_user_id,
            created_at: now,
            updated_at: now,
        };
        self.repo.insert_org(&org).await?;

        self.repo
            .upsert_member(&OrgMemberRow {
                org_id: org.org_id,
                user_id: owner_user_id,
                role: ROLE_OWNER.to_string(),
                joined_at: now,
                updated_at: now,
            })
            .await?;

        Ok(org)
    }

    pub async fn list_for_user(&self, user_id: Uuid) -> Result<Vec<OrgRow>> {
        self.repo.list_for_user(user_id).await
    }

    /// Any role may read what belongs to the org. An org that does not exist gives the
    /// same denial as one the caller is outside of, so the answer reveals neither.
    pub async fn require_member(&self, org_id: Uuid, user_id: Uuid) -> Result<()> {
        let role = self.repo.member_role(org_id, user_id).await?;
        Ok(member_access(role.as_deref())?)
    }

    /// Used by `TeamService::create` — creating a team requires being an org
    /// owner/admin, not just any member.
    pub async fn require_admin(&self, org_id: Uuid, user_id: Uuid) -> Result<()> {
        let role = self.repo.member_role(org_id, user_id).await?;
        Ok(admin_access(role.as_deref())?)
    }
}

fn member_access(role: Option<&str>) -> Result<(), AuthorizationDenied> {
    match role {
        Some(_) => Ok(()),
        None => Err(AuthorizationDenied("not a member of this org")),
    }
}

fn admin_access(role: Option<&str>) -> Result<(), AuthorizationDenied> {
    member_access(role)?;
    match role {
        Some(ROLE_OWNER | ROLE_ADMIN) => Ok(()),
        _ => Err(AuthorizationDenied(
            "only an org owner or admin can do this",
        )),
    }
}

pub fn now_secs() -> u32 {
    chrono::Utc::now().timestamp().max(0) as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::org::ROLE_MEMBER;

    #[test]
    fn only_members_may_read_an_org() {
        for role in [ROLE_OWNER, ROLE_ADMIN, ROLE_MEMBER] {
            assert_eq!(member_access(Some(role)), Ok(()));
        }
        assert_eq!(
            member_access(None),
            Err(AuthorizationDenied("not a member of this org"))
        );
    }

    #[test]
    fn only_owners_and_admins_may_manage_an_org() {
        for role in [ROLE_OWNER, ROLE_ADMIN] {
            assert_eq!(admin_access(Some(role)), Ok(()));
        }
        assert_eq!(
            admin_access(Some(ROLE_MEMBER)),
            Err(AuthorizationDenied(
                "only an org owner or admin can do this"
            ))
        );
        assert_eq!(
            admin_access(None),
            Err(AuthorizationDenied("not a member of this org"))
        );
    }
}
