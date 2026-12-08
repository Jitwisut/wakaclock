use crate::infrastructure::postgres::PostgresClient;
use crate::model::project_intelligence::{
    Decision, DecisionInput, ReceiptCitation, ReplayShare, ReplaySnapshot, StoredReplayShare,
};
use anyhow::Result;
use tokio_postgres::Row;
use uuid::Uuid;

fn decision(row: Row) -> Decision {
    Decision {
        id: row.get("id"),
        title: row.get("title"),
        reason: row.get("reason"),
        citation: row
            .get::<_, Option<String>>("receipt_id")
            .zip(row.get("evidence_revision"))
            .map(|(receipt_id, evidence_revision)| ReceiptCitation {
                receipt_id,
                evidence_revision,
            }),
        revision: row.get("revision"),
        recorded_at: row.get("recorded_at"),
        updated_at: row.get("updated_at"),
    }
}

pub async fn list_decisions(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
    search: &str,
    receipt: Option<&str>,
) -> Result<Vec<Decision>> {
    Ok(store.query(
        "SELECT * FROM project_intelligence_decisions
         WHERE user_id=$1 AND project_id=$2 AND ($3='' OR strpos(lower(title || ' ' || reason),lower($3))>0)
           AND ($4::text IS NULL OR receipt_id=$4)
         ORDER BY updated_at DESC,id DESC LIMIT 50",
        &[&user, &project, &search, &receipt],
    ).await?.into_iter().map(decision).collect())
}

pub async fn save_decision(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
    expected: Option<(Uuid, i64)>,
    input: &DecisionInput,
) -> Result<Option<Decision>> {
    let receipt = input
        .citation
        .as_ref()
        .map(|citation| citation.receipt_id.as_str());
    let evidence = input
        .citation
        .as_ref()
        .map(|citation| citation.evidence_revision.as_str());
    let row = if let Some((id, revision)) = expected {
        store.query_opt(
            "UPDATE project_intelligence_decisions
             SET title=$5,reason=$6,receipt_id=$7,evidence_revision=$8,revision=revision+1,updated_at=now()
             WHERE user_id=$1 AND project_id=$2 AND id=$3 AND revision=$4 RETURNING *",
            &[&user, &project, &id, &revision, &input.title, &input.reason, &receipt, &evidence],
        ).await?
    } else {
        Some(store.query_one(
            "INSERT INTO project_intelligence_decisions(id,user_id,project_id,title,reason,receipt_id,evidence_revision)
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
            &[&Uuid::new_v4(), &user, &project, &input.title, &input.reason, &receipt, &evidence],
        ).await?)
    };
    Ok(row.map(decision))
}

pub async fn delete_decision(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
    id: Uuid,
    revision: i64,
) -> Result<bool> {
    let count = store.execute(
        "DELETE FROM project_intelligence_decisions WHERE user_id=$1 AND project_id=$2 AND id=$3 AND revision=$4",
        &[&user, &project, &id, &revision],
    ).await?;
    Ok(count == 1)
}

pub async fn publish_replay(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
    citation: &ReceiptCitation,
    token_hash: &str,
    snapshot: &ReplaySnapshot,
) -> Result<ReplayShare> {
    let body = serde_json::to_value(snapshot)?;
    let id = Uuid::new_v4();
    let row = store
        .query_one(
            "INSERT INTO project_intelligence_replay_shares
            (id,user_id,project_id,receipt_id,evidence_revision,token_hash,snapshot,expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,now()+interval '24 hours') RETURNING expires_at",
            &[
                &id,
                &user,
                &project,
                &citation.receipt_id,
                &citation.evidence_revision,
                &token_hash,
                &body,
            ],
        )
        .await?;
    Ok(ReplayShare {
        id,
        expires_at: row.get(0),
    })
}

pub async fn lookup_replay(
    store: &PostgresClient,
    token_hash: &str,
) -> Result<Option<StoredReplayShare>> {
    let row = store
        .query_opt(
            "SELECT s.user_id,s.project_id,s.receipt_id,s.evidence_revision,s.snapshot,s.created_at
         FROM project_intelligence_replay_shares s JOIN users u ON u.id=s.user_id
         WHERE s.token_hash=$1 AND s.expires_at>now() AND u.is_active AND u.deleted_at IS NULL",
            &[&token_hash],
        )
        .await?;
    row.map(|row| -> Result<_> {
        Ok(StoredReplayShare {
            user_id: row.get(0),
            project_id: row.get(1),
            citation: ReceiptCitation {
                receipt_id: row.get(2),
                evidence_revision: row.get(3),
            },
            snapshot: serde_json::from_value(row.get(4))?,
            created_at: row.get(5),
        })
    })
    .transpose()
}

pub async fn list_replays(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
) -> Result<Vec<ReplayShare>> {
    store
        .execute(
            "DELETE FROM project_intelligence_replay_shares
         WHERE user_id=$1 AND project_id=$2 AND expires_at<=now()",
            &[&user, &project],
        )
        .await?;
    Ok(store
        .query(
            "SELECT id,expires_at FROM project_intelligence_replay_shares
         WHERE user_id=$1 AND project_id=$2 AND expires_at>now() ORDER BY created_at DESC LIMIT 50",
            &[&user, &project],
        )
        .await?
        .into_iter()
        .map(|row| ReplayShare {
            id: row.get(0),
            expires_at: row.get(1),
        })
        .collect())
}

pub async fn revoke_replay(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
    id: Uuid,
) -> Result<()> {
    store.execute(
        "DELETE FROM project_intelligence_replay_shares WHERE user_id=$1 AND project_id=$2 AND id=$3",
        &[&user, &project, &id],
    ).await?;
    Ok(())
}
