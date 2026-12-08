CREATE TABLE IF NOT EXISTS project_intelligence_decisions (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id UUID NOT NULL,
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 180),
    reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 2000),
    receipt_id TEXT CHECK (receipt_id ~ '^[0-9a-f]{64}$'),
    evidence_revision TEXT CHECK (evidence_revision ~ '^[0-9a-f]{64}$'),
    revision BIGINT NOT NULL DEFAULT 1,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((receipt_id IS NULL) = (evidence_revision IS NULL))
);
CREATE INDEX IF NOT EXISTS project_intelligence_decisions_scope
    ON project_intelligence_decisions (user_id, project_id, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS project_intelligence_replay_shares (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id UUID NOT NULL,
    receipt_id TEXT NOT NULL CHECK (receipt_id ~ '^[0-9a-f]{64}$'),
    evidence_revision TEXT NOT NULL CHECK (evidence_revision ~ '^[0-9a-f]{64}$'),
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    snapshot JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_intelligence_replay_shares_scope
    ON project_intelligence_replay_shares (user_id, project_id, receipt_id, expires_at);
