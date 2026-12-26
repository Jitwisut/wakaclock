# Build the live AtoAxis Rust workspace. Build from the repository root with -f backend/api/Dockerfile.
FROM rust:1.96.0-bookworm AS builder

WORKDIR /app/backend/api
RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config libssl-dev ca-certificates cmake \
    && rm -rf /var/lib/apt/lists/*

COPY backend/api/Cargo.toml backend/api/Cargo.lock ./
COPY wakatime-api-routes.json /app/
COPY docs/wakatime-compatibility-manifest.json docs/phase-10-feature-matrix.json /app/docs/
COPY backend/api/crates ./crates
COPY backend/api/src ./src
COPY backend/api/migrations ./migrations

# Build the server and workers with Kafka support.  Direct ingest remains the
# runtime default; enabling the feature only makes the explicitly configured
# verify/kafka modes available.
# Only link binaries shipped in this image. Avoid compiling local spike tools.
# Full cross-crate LTO exhausted the 8 GiB builder even with two jobs.
# Keep release optimizations and stripping, limit this override to the image.
RUN CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
    cargo build --jobs 1 --locked -p wakaclock-server --release --features kafka \
    --bin wakaclock-server --bin ingest-state-backfill \
    --bin heartbeat-enrichment --bin heartbeat-verifier \
    --bin ai-usage-ingest --bin ai-usage-verifier --bin ai-session-worker \
    --bin projection-worker --bin outbox-relay --bin integration-sync \
    --bin export-worker --bin report-worker --bin billing-reconciliation \
    --bin account-deletion --bin job-worker

FROM debian:bookworm-slim AS runtime

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libssl3 curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/backend/api/target/release/wakaclock-server /usr/local/bin/wakaclock-server
COPY --from=builder /app/backend/api/target/release/ingest-state-backfill /usr/local/bin/ingest-state-backfill
COPY --from=builder /app/backend/api/target/release/heartbeat-enrichment /usr/local/bin/heartbeat-enrichment
COPY --from=builder /app/backend/api/target/release/heartbeat-verifier /usr/local/bin/heartbeat-verifier
COPY --from=builder /app/backend/api/target/release/ai-usage-ingest /usr/local/bin/ai-usage-ingest
COPY --from=builder /app/backend/api/target/release/ai-usage-verifier /usr/local/bin/ai-usage-verifier
COPY --from=builder /app/backend/api/target/release/ai-session-worker /usr/local/bin/ai-session-worker
COPY --from=builder /app/backend/api/target/release/projection-worker /usr/local/bin/projection-worker
COPY --from=builder /app/backend/api/target/release/outbox-relay /usr/local/bin/outbox-relay
COPY --from=builder /app/backend/api/target/release/integration-sync /usr/local/bin/integration-sync
COPY --from=builder /app/backend/api/target/release/export-worker /usr/local/bin/export-worker
COPY --from=builder /app/backend/api/target/release/report-worker /usr/local/bin/report-worker
COPY --from=builder /app/backend/api/target/release/billing-reconciliation /usr/local/bin/billing-reconciliation
COPY --from=builder /app/backend/api/target/release/account-deletion /usr/local/bin/account-deletion
COPY --from=builder /app/backend/api/target/release/job-worker /usr/local/bin/job-worker

ENV SERVER_HOST=0.0.0.0 \
    SERVER_PORT=8080

EXPOSE 8080
EXPOSE 8081
EXPOSE 8082
EXPOSE 8084
EXPOSE 8085
EXPOSE 8086
EXPOSE 8087

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD curl --fail http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/usr/local/bin/wakaclock-server"]
