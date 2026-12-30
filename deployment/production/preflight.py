"""Validate production Compose. Only an explicit --up can start services."""
import argparse
import base64
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from uuid import UUID
from urllib.parse import parse_qs, urlsplit

HERE = Path(__file__).resolve().parent
WORKER_KEY = "ATOAXIS_WORKER_JWT_SECRET"
MASTER = "ATOAXIS_KMS_KEY_ID"
API_ONLY = {"JWT_SECRET", MASTER, "SERVER_HOST", "SERVER_PORT", "CORS_ORIGINS", "ATOAXIS_APP_URL"}
OPTIONAL = {"ATOAXIS_IMAGE", "TRUSTED_PROXY_IPS", "INTERNAL_API_SECRET",
            "ATOAXIS_OBJECT_STORE_S3_SESSION_TOKEN"}
FIXED_PORTS = {
    "job-worker": ("ATOAXIS_JOB_WORKER_HEALTH_PORT", "8081"),
    "ai-session-worker": ("AI_SESSION_WORKER_HEALTH_PORT", "8085"),
    "projection-worker": ("PROJECTION_WORKER_HEALTH_PORT", "8086"),
    "export-worker": ("EXPORT_WORKER_HEALTH_PORT", "8082"),
    "account-deletion": ("ACCOUNT_DELETION_WORKER_HEALTH_PORT", "8087"),
}

# Each stream has one service identity through a rollout. Replacing its process
# avoids leaving a separate verifier running alongside a writer.
ROLES = {
    "heartbeat-enrichment": ("ATOAXIS_INGEST_MODE", "ATOAXIS_INGEST_KAFKA_COHORT", {
        "verify": ("heartbeat-verifier", "KAFKA_CONSUMER_HEALTH_PORT", "8082"),
        "kafka": ("heartbeat-enrichment", "KAFKA_CONSUMER_HEALTH_PORT", "8082"),
    }),
    "ai-usage-ingest": ("ATOAXIS_AI_USAGE_INGEST_MODE", "ATOAXIS_AI_USAGE_KAFKA_COHORT", {
        "verify": ("ai-usage-verifier", "AI_USAGE_VERIFIER_HEALTH_PORT", "8086"),
        "kafka": ("ai-usage-ingest", "AI_USAGE_CONSUMER_HEALTH_PORT", "8084"),
    }),
}


WORKERS = set(FIXED_PORTS) | set(ROLES)


class Blocked(Exception):
    """Only constant messages or names from the reviewed template are safe here."""


def require(condition, message):
    if not condition:
        raise Blocked(message)


def read_env(path):
    require(path.exists(), "missing production .env")
    mode = path.lstat()
    require(stat.S_ISREG(mode.st_mode) and mode.st_uid == os.getuid()
            and mode.st_nlink == 1 and stat.S_IMODE(mode.st_mode) in (0o400, 0o600),
            "use an owner-only regular .env file (0400 or 0600)")
    values = {}
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition("=")
        require(sep and re.fullmatch("[A-Z][A-Z0-9_]*", key) and key not in values
                and value and not re.search(r"""[\s<>'"$#\\]""", value),
                f"invalid, duplicate or placeholder assignment on line {number}")
        values[key] = value
    return values


def endpoint(value, schemes, origin=False):
    try:
        url = urlsplit(value)
        host = url.hostname
        if (url.scheme not in schemes or not host or url.port == 0 or url.fragment or url.netloc.endswith(":")
                or host.rstrip(".").endswith((".localhost", ".local")) or host.rstrip(".") == "localhost"):
            return False
        try:
            addr = ipaddress.ip_address(host)
        except ValueError:
            if (not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*", host)
                    or re.fullmatch(r"[0-9.]+", host)):
                return False
        else:
            if addr.is_loopback or addr.is_unspecified:
                return False
        if origin:
            return value == "https://" + url.netloc and url.username is None
        if url.scheme == "https":
            return url.username is None and not url.query
        if not url.password:
            return False
        if url.scheme in ("postgres", "postgresql"):
            return bool(url.username) and parse_qs(url.query, keep_blank_values=True).get("sslmode") == ["require"]
        return True
    except ValueError:
        return False


def validate(values, required):
    require(not values.keys() - required - OPTIONAL, "unexpected variable outside production template")
    for name in sorted(required):
        require(values.get(name), "missing " + name)
    require(values["SERVER_HOST"] == "0.0.0.0" and values["SERVER_PORT"] == "8080",
            "check API container listener")
    connections = values["POSTGRES_MAX_CONNECTIONS"]
    require(connections.isascii() and connections.isdecimal() and 0 < int(connections) <= 4294967295,
            "check PostgreSQL connection limit")
    for flag in ("PRESENCE_V2_ENABLED", "ATOAXIS_EDITOR_LINE_METRICS_ENABLED",
                 "ATOAXIS_OBJECT_STORE_S3_PATH_STYLE"):
        require(values[flag] in {"true", "false"}, "check " + flag)
    for broker in values["ATOAXIS_EVENT_BUS_URL"].split(","):
        address = urlsplit("//" + broker)
        require(address.port and address.username is None and not address.path
                and endpoint("https://" + broker, {"https"}, origin=True), "check Kafka broker host and port")
    origins = values["CORS_ORIGINS"].split(",")
    require(values["ATOAXIS_APP_URL"] in origins and
            all(endpoint(url, {"https"}, origin=True) for url in origins), "check HTTPS app and CORS origins")
    for name, schemes in (("POSTGRES_URL", {"postgres", "postgresql"}), ("REDIS_URL", {"rediss"}),
                          ("CLICKHOUSE_URL", {"https"}), ("ATOAXIS_JOB_QUEUE_URL", {"amqps"}),
                          ("ATOAXIS_OBJECT_STORE_S3_ENDPOINT", {"https"})):
        require(endpoint(values[name], schemes), "check secure endpoint " + name)
    require(values["ATOAXIS_EVENT_BUS_TLS"] == "true" and
            values["ATOAXIS_EVENT_BUS_SASL_MECHANISM"] in ("PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"),
            "check Kafka TLS and SASL")
    if "TRUSTED_PROXY_IPS" in values:
        for proxy in values["TRUSTED_PROXY_IPS"].split(","):
            address = ipaddress.ip_address(proxy)
            require(not (address.is_unspecified or address.is_multicast), "check trusted proxy IPs")
    keys = [values["JWT_SECRET"], values[WORKER_KEY]]
    if "INTERNAL_API_SECRET" in values:
        keys.append(values["INTERNAL_API_SECRET"])
    require(all(len(key.encode()) >= 32 and len(set(key)) > 1 for key in keys), "check signing secrets")
    master = base64.b64decode(values[MASTER], validate=True)
    require(len(master) == 32 and len(set(master)) > 1 and base64.b64encode(master).decode() == values[MASTER],
            "check master key format")
    require(len(set(keys)) == len(keys) and all(
        key != values[MASTER] and key.lower() != master.hex() and key.encode() != master
        for key in keys
    ), "separate API, worker and master keys")
    for name in ("CLICKHOUSE_PASSWORD", "ATOAXIS_EVENT_BUS_SASL_PASSWORD",
                 "ATOAXIS_OBJECT_STORE_S3_SECRET_KEY", "ATOAXIS_OBJECT_STORE_S3_SESSION_TOKEN"):
        require(values.get(name) not in keys + [values[MASTER]], "do not reuse signing keys for services")


def select_roles(values):
    roles = {}
    for service, (mode, cohort, choices) in ROLES.items():
        require(values[mode] in choices, "expected verify or kafka for " + mode)
        selected = values[cohort]
        if selected.startswith("users:"):
            for user in selected[6:].split(","):
                UUID(user)
        else:
            require(re.fullmatch(r"all|percent:(?:100|[1-9]?[0-9])", selected), "check " + cohort)
        roles[service] = choices[values[mode]]
    require(values["ATOAXIS_INGEST_STATE_SOURCE"] == "postgres", "check PostgreSQL ingest state")
    for key in ("ATOAXIS_REPROCESS_MODE", "ATOAXIS_PROJECTION_REBUILD_MODE",
                "ATOAXIS_EXPORT_MODE", "ATOAXIS_ACCOUNT_DELETION_MODE"):
        require(values[key] == "job", "expected job for " + key)
    return roles


SERVICES = WORKERS | {"api", "pricing-sync", "monitor"}
PRICE_KEY = "ATOAXIS_AI_PRICING_HISTORY"
PRICE_READERS = {"api", "ai-usage-ingest"}


def check_catalog(name, service):
    mounts = service.get("volumes", [])
    if name not in PRICE_READERS | {"pricing-sync"}:
        require(not mounts, "unexpected volume for " + name)
        return
    reader = name in PRICE_READERS
    require(len(mounts) == 1 and mounts[0].get("type") == "volume"
            and mounts[0].get("source") == "ai-pricing" and mounts[0].get("target") == "/catalog"
            and bool(mounts[0].get("read_only")) == reader
            and bool(mounts[0].get("volume", {}).get("nocopy")) == reader
            and not mounts[0].get("volume", {}).get("subpath"), "check catalog mount for " + name)
    if reader:
        require(service["environment"].get(PRICE_KEY) == "/catalog/data/history.json",
                "missing catalog for " + name)
    else:
        require(service.get("image") == "atoaxis-pricing:local" and service.get("read_only")
                and not any(service.get(key) for key in (
                    "command", "entrypoint", "ports", "environment", "env_file", "profiles", "secrets", "configs"))
                and service.get("healthcheck", {}).get("test") == [
                    "CMD", "python3", "-I", "-B", "/opt/ai_pricing_sync.py", "--directory", "/catalog/data", "--health"
                ] and not service["healthcheck"].get("disable"), "check isolated pricing updater")


def check_services(services, values, required, roles):
    require(services.keys() == SERVICES, "review changed service inventory")
    shared = required - API_ONLY - {WORKER_KEY}
    session = "ATOAXIS_OBJECT_STORE_S3_SESSION_TOKEN"
    if session in values:
        shared.add(session)
    for name, service in services.items():
        # Compose normalizes 60s to a Go duration in its JSON output.
        require(service.get("stop_grace_period") in {"60s", "1m0s", "1m"}
                and service.get("stop_signal", "SIGTERM") == "SIGTERM",
                "expected SIGTERM and 60s shutdown grace for " + name)
        require(service.get("user") == "65532:65532" and not service.get("privileged")
                and service.get("network_mode") != "host" and not service.get("volumes_from")
                and not service.get("cap_add") and "ALL" in service.get("cap_drop", [])
                and "no-new-privileges:true" in service.get("security_opt", []),
                "check container privileges for " + name)
        require(not service.get("configs"), "unexpected config mount")
        if name == "monitor":
            mounts = {m["target"]: m for m in service.get("volumes", [])}
            require(service.get("image") == "atoaxis-monitor:local" and service.get("read_only")
                    and service.get("environment") == {"AI_PORT": roles["ai-usage-ingest"][2]}
                    and not any(service.get(k) for k in ("ports", "entrypoint", "command", "profiles"))
                    and service.get("secrets") == [{"source": "monitor-webhook", "target": "/run/secrets/monitor-webhook"}]
                    and service.get("healthcheck", {}).get("test") ==
                    ["CMD", "python3", "-I", "-B", "/opt/monitor.py", "--health"]
                    and not service["healthcheck"].get("disable"), "check monitor isolation")
            require(len(service.get("volumes", [])) == 2 and mounts.keys() == {"/state", "/catalog"}
                    and all(m["type"] == "volume" for m in mounts.values())
                    and mounts["/state"]["source"] == "monitor-state"
                    and not mounts["/state"].get("read_only")
                    and mounts["/catalog"]["source"] == "ai-pricing"
                    and mounts["/catalog"].get("read_only"), "check monitor volumes")
            continue
        require(not service.get("secrets"), "unexpected secret mount")
        check_catalog(name, service)
        if name == "pricing-sync":
            continue
        env = dict(service["environment"])
        if name in PRICE_READERS:
            env.pop(PRICE_KEY)
        require(env.get(session, "") == values.get(session, ""), "check S3 session configuration")
        require(service.get("image") == values.get("ATOAXIS_IMAGE", "atoaxis-backend:local"),
                "unexpected image for " + name)
        if name != "api":
            if name in roles:
                binary, port_key, port = roles[name]
            else:
                binary = name
                port_key, port = FIXED_PORTS[name]
            require(service.get("entrypoint") == ["/usr/local/bin/" + binary]
                    and not service.get("command") and not service.get("profiles"),
                    "unexpected worker role for " + name)
            health = service.get("healthcheck", {})
            require(env.get(port_key) == port and not health.get("disable")
                    and health.get("test") == ["CMD", "curl", "--fail", f"http://127.0.0.1:{port}/ready"],
                    "incorrect readiness check for " + name)
        if name == "api":
            require(env.pop("ATOAXIS_METRICS_HOST", "") == "0.0.0.0"
                    and env.pop("ATOAXIS_METRICS_PORT", "") == "9090", "check internal metrics")
            require(all(env.get(k) == v for k, v in values.items() if k not in {WORKER_KEY, "ATOAXIS_IMAGE"})
                    and not env.get(WORKER_KEY) and not env.keys() - values.keys() - {session},
                    "API configuration mismatch")
            require(not service.get("entrypoint") and not service.get("command")
                    and not service.get("healthcheck", {}).get("disable")
                    and service.get("healthcheck", {}).get("test") ==
                    ["CMD", "curl", "--fail", "http://127.0.0.1:8080/ready"], "check API readiness")
            ports = service.get("ports", [])
            require(len(ports) == 1 and ports[0].get("host_ip") == "127.0.0.1"
                    and str(ports[0]["published"]) == "8080"
                    and str(ports[0]["target"]) == values["SERVER_PORT"], "check API port binding")
        else:
            extra = env.keys() - shared - {"JWT_SECRET", session}
            require(not service.get("ports") and all(env.get(k) == values[k] for k in shared)
                    and env.get("JWT_SECRET") == values[WORKER_KEY]
                    and all(k.endswith("_HEALTH_PORT") and str(env[k]).isdigit() for k in extra),
                    "check worker configuration for " + name)


def check(root):
    required = set(re.findall(r"^([A-Z0-9_]+)=", (root / ".env.example").read_text(), re.M))
    values = read_env(root / ".env")
    validate(values, required)
    require(not ((required | OPTIONAL) & os.environ.keys()), "remove shell overrides before checking Compose")
    require(not any(key.startswith("COMPOSE_") for key in os.environ),
            "remove Compose environment overrides")
    roles = select_roles(values)
    selectors = {
        "PREFLIGHT_HEARTBEAT_BIN": roles["heartbeat-enrichment"][0],
        "PREFLIGHT_AI_BIN": roles["ai-usage-ingest"][0],
        "PREFLIGHT_AI_PORT": roles["ai-usage-ingest"][2],
    }
    require(not selectors.keys() & os.environ.keys(), "remove manual preflight overrides")
    result = subprocess.run(
        ["docker", "compose", "--env-file", ".env", "-f", "compose.yaml", "config", "--format", "json"],
        cwd=root, env={**os.environ, **selectors}, capture_output=True, timeout=30, check=True,
    )
    model = json.loads(result.stdout)
    model = {key: value for key, value in model.items() if not key.startswith("x-")}
    require(model.get("name") == "atoaxis-production", "unexpected Compose project")
    require(model.get("volumes") == {k: {"name": "atoaxis-production_" + k}
                                    for k in ("ai-pricing", "monitor-state")},
            "check dedicated pricing volume")
    require(model.get("secrets") == {"monitor-webhook": {"name": "atoaxis-production_monitor-webhook",
            "file": "/etc/atoaxis/monitor-webhook"}}, "check webhook secret source")
    check_services(model["services"], values, required, roles)
    rendered = compose_model(root, model, ["config", "--format", "json"])
    require(json.loads(rendered.stdout) == model, "Compose snapshot changed on second render")
    return model


def compose_model(root, model, args):
    # Feed only the reviewed snapshot through stdin. Never put credentials in
    # command arguments, an intermediate file, or a deployment log.
    return subprocess.run(
        ["docker", "compose", "--env-file", os.devnull, "-f", "-", *args],
        input=json.dumps(model).encode(), cwd=root, capture_output=True, check=True,
        timeout=None if args[0] == "up" else 30,
    )


def check_webhook_file(path=Path("/etc/atoaxis/monitor-webhook")):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= 8192
            and ((info.st_uid == 65532 and stat.S_IMODE(info.st_mode) in (0o400, 0o600))
                 or (info.st_uid == 0 and info.st_gid == 65532 and stat.S_IMODE(info.st_mode) == 0o440)),
            "check monitor webhook ownership and permissions")


def main(root=HERE, *, up=False):
    try:
        model = check(root)
        if up:
            check_webhook_file()
            # Include stopped orphans that could restart under the old profile.
            inventory = compose_model(root, model, ["ps", "--all", "--orphans", "--format", "{{.Service}}"])
            require(set(inventory.stdout.decode().split()) <= SERVICES,
                    "review legacy or unexpected containers before rollout")
            compose_model(root, model, ["up", "--detach", "--wait", "--no-build"])
    except Blocked as exc:
        print("BLOCKED:", exc, file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        print("BLOCKED: check .env, key formats and Docker Compose status", file=sys.stderr)
        return 1
    print("Compose services ready." if up else "Production configuration checks passed. No services started.")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--up", action="store_true", help="start the validated stack with existing images")
    sys.exit(main(up=parser.parse_args().up))
