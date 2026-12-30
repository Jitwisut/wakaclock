FROM python:3.13-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o 65532 -g 65532 /catalog/data
COPY scripts/ai_pricing_sync.py /opt/ai_pricing_sync.py
USER 65532:65532
ENTRYPOINT ["python3", "-I", "-B", "/opt/ai_pricing_sync.py", "--directory", "/catalog/data"]
CMD ["--daily"]
