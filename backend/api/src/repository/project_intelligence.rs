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

pub async fn read_annotation(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
    citation: &ReceiptCitation,
    kind: crate::model::project_intelligence::AnnotationKind,
) -> Result<crate::model::project_intelligence::ReceiptAnnotation> {
    Ok(store
        .query_opt(
            "SELECT revision,value FROM project_intelligence_annotations
         WHERE user_id=$1 AND project_id=$2 AND receipt_id=$3 AND evidence_revision=$4 AND kind=$5
           AND EXISTS (SELECT 1 FROM users WHERE id=$1 AND is_active AND deleted_at IS NULL)",
            &[
                &user,
                &project,
                &citation.receipt_id,
                &citation.evidence_revision,
                &kind.as_str(),
            ],
        )
        .await?
        .map(
            |row| crate::model::project_intelligence::ReceiptAnnotation {
                revision: row.get(0),
                value: row.get(1),
            },
        )
        .unwrap_or_default())
}

pub async fn update_annotation(
    store: &PostgresClient,
    user: Uuid,
    project: Uuid,
    citation: &ReceiptCitation,
    kind: crate::model::project_intelligence::AnnotationKind,
    expected: i64,
    value: Option<&serde_json::Value>,
) -> Result<Option<crate::model::project_intelligence::ReceiptAnnotation>> {
    // The tombstone retains the revision so a delayed create can't restore a
    // withdrawn value. A retry of the same value keeps its existing revision.
    Ok(store.query_opt(
        "INSERT INTO project_intelligence_annotations AS a
             (user_id,project_id,receipt_id,evidence_revision,kind,revision,value)
         SELECT $1,$2,$3,$4,$5,1,$7
         WHERE EXISTS (SELECT 1 FROM users WHERE id=$1 AND is_active AND deleted_at IS NULL)
           AND ($6::bigint=0 OR EXISTS (
             SELECT 1 FROM project_intelligence_annotations
             WHERE user_id=$1 AND project_id=$2 AND receipt_id=$3 AND evidence_revision=$4 AND kind=$5))
         ON CONFLICT (user_id,project_id,receipt_id,evidence_revision,kind)
         DO UPDATE SET value=EXCLUDED.value, revision=a.revision +
             CASE WHEN a.value IS DISTINCT FROM EXCLUDED.value THEN 1 ELSE 0 END
         WHERE a.revision=$6 OR a.value IS NOT DISTINCT FROM EXCLUDED.value
         RETURNING revision,value",
        &[&user, &project, &citation.receipt_id, &citation.evidence_revision, &kind.as_str(), &expected, &value],
    ).await?.map(|row| crate::model::project_intelligence::ReceiptAnnotation {
        revision: row.get(0),
        value: row.get(1),
    }))
}

pub async fn purge_expired_replay_batch(store: &PostgresClient) -> Result<u64> {
    store.execute(
        "WITH batch AS (
             SELECT id FROM project_intelligence_replay_shares WHERE expires_at<=now()
             ORDER BY expires_at,id LIMIT 500 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM project_intelligence_replay_shares AS share USING batch WHERE share.id=batch.id",
        &[],
    ).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::PostgresConfig, model::project_intelligence::AnnotationKind};
    use serde_json::json;

    #[tokio::test]
    #[ignore = "requires a disposable loopback POSTGRES_TEST_URL"]
    async fn annotations_preserve_revisions_and_purge_only_expired_shares() {
        let url = std::env::var("POSTGRES_TEST_URL").expect("isolated test PostgreSQL required");
        assert_eq!(
            reqwest::Url::parse(&url).unwrap().host_str(),
            Some("127.0.0.1")
        );
        let store = PostgresClient::connect(&PostgresConfig {
            url: Some(url),
            max_connections: 3,
        })
        .await
        .unwrap();
        store.migrate().await.unwrap();
        // A restart applies the additive migrations again.
        store.migrate().await.unwrap();
        let user = Uuid::new_v4();
        let other = Uuid::new_v4();
        for id in [user, other] {
            store
                .execute(
                    "INSERT INTO users(id,username) VALUES ($1,$2)",
                    &[&id, &format!("pi-annotation-{id}")],
                )
                .await
                .unwrap();
        }
        let project = Uuid::new_v4();
        let citation = ReceiptCitation {
            receipt_id: "a".repeat(64),
            evidence_revision: "b".repeat(64),
        };
        let kind = AnnotationKind::Story;
        let value = json!("Draft");
        let saved = update_annotation(&store, user, project, &citation, kind, 0, Some(&value))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(
            update_annotation(&store, user, project, &citation, kind, 0, Some(&value))
                .await
                .unwrap()
                .unwrap()
                .revision,
            1
        );
        let a = json!("First edit");
        let b = json!("Second edit");
        let (first, second) = tokio::join!(
            update_annotation(&store, user, project, &citation, kind, 1, Some(&a)),
            update_annotation(&store, user, project, &citation, kind, 1, Some(&b)),
        );
        assert_ne!(first.unwrap().is_some(), second.unwrap().is_some());
        assert!(read_annotation(&store, other, project, &citation, kind)
            .await
            .unwrap()
            .value
            .is_none());
        assert!(
            read_annotation(&store, user, Uuid::new_v4(), &citation, kind)
                .await
                .unwrap()
                .value
                .is_none()
        );
        let corrected = ReceiptCitation {
            receipt_id: citation.receipt_id.clone(),
            evidence_revision: "c".repeat(64),
        };
        assert!(read_annotation(&store, user, project, &corrected, kind)
            .await
            .unwrap()
            .value
            .is_none());
        let withdrawn = update_annotation(&store, user, project, &citation, kind, 2, None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(withdrawn.revision, 3);
        assert!(withdrawn.value.is_none());
        assert!(
            update_annotation(&store, user, project, &citation, kind, 0, Some(&value))
                .await
                .unwrap()
                .is_none()
        );

        let snapshot = ReplaySnapshot {
            schema_version: 1,
            events: vec![],
        };
        let expired = publish_replay(&store, user, project, &citation, &"d".repeat(64), &snapshot)
            .await
            .unwrap();
        let kept = publish_replay(&store, user, project, &citation, &"e".repeat(64), &snapshot)
            .await
            .unwrap();
        store.execute("UPDATE project_intelligence_replay_shares SET expires_at=now()-interval '1 second' WHERE id=$1", &[&expired.id])
            .await.unwrap();
        assert_eq!(purge_expired_replay_batch(&store).await.unwrap(), 1);
        let rows = list_replays(&store, user, project).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, kept.id);
        store
            .execute("DELETE FROM users WHERE id=$1 OR id=$2", &[&user, &other])
            .await
            .unwrap();
        assert!(read_annotation(&store, user, project, &citation, kind)
            .await
            .unwrap()
            .value
            .is_none());
    }
}
