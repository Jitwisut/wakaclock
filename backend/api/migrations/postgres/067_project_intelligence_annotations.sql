CREATE TABLE IF NOT EXISTS project_intelligence_annotations (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id UUID NOT NULL,
    receipt_id TEXT NOT NULL CHECK (receipt_id ~ '^[0-9a-f]{64}$'),
    evidence_revision TEXT NOT NULL CHECK (evidence_revision ~ '^[0-9a-f]{64}$'),
    kind TEXT NOT NULL CHECK (kind IN ('story', 'assessment', 'retention')),
    revision BIGINT NOT NULL CHECK (revision > 0),
    value JSONB,
    PRIMARY KEY (user_id, project_id, receipt_id, evidence_revision, kind)
);

CREATE INDEX IF NOT EXISTS project_intelligence_replay_shares_expiry
    ON project_intelligence_replay_shares (expires_at, id);
