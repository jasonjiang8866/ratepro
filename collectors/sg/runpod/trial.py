"""One manual CPU-only probe. No application dependencies in the secret-bearing step."""
import base64
import datetime as dt
import gzip
import hashlib
import json
import math
import os
from http.client import HTTPException
from pathlib import Path
import re
import signal
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

HERE = Path(__file__).resolve().parent
IMAGE = "docker.io/library/node@sha256:3f85f6ebae3420802287ac84c5d8f12390b5b594d1348c23940151ea59a2e3e6"
PREFIX = "ratepro-sg-cpu-"
DISK = 5
CAP = 0.10
WINDOW_MINUTES = 15
RETURN_SECONDS = 270
# Hard ceiling even for a stalled API or a stream that never stops.
ACTIVE_SECONDS = 350
API = "https://api.runpod.io/v2"
WORKER = (HERE / "worker.mjs").read_bytes()
WORKER_HASH = hashlib.sha256(WORKER).hexdigest()


class Error(Exception):
    """Only use literal or explicitly sanitized codes."""


def require(condition, code):
    if not condition:
        raise Error(code)


def now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def stamp(value):
    return value.isoformat().replace("+00:00", "Z")


def emit(**values):
    print(json.dumps(values, separators=(",", ":"), allow_nan=False), flush=True)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(url, method, headers, body=None, timeout=12, limit=12_000_000):
    try:
        with build_opener(NoRedirect).open(
            Request(url, data=body, headers=headers, method=method), timeout=timeout
        ) as response:
            data = response.read(limit + 1)
            require(len(data) <= limit, "oversized")
            return response.status, data
    except HTTPError as exc:
        # Discard error text. A fixed code distinguishes an API refusal from
        # an HTML gateway response without logging account or proxy details.
        with exc:
            kind = exc.headers.get_content_type()
            if kind in ("application/problem+json", "application/json"):
                return exc.code, b"json"
            return exc.code, b"html" if kind == "text/html" else b"other"
    except OSError:
        raise Error("transport") from None


def api(path, method="GET", body=None, key=None):
    # Reject unrelated operations before loading the secret or sending a request.
    route, sep, _ = path.partition("?")
    stage = {
        ("GET", "/pods"): "inventory",
        ("POST", "/pods"): "create",
        ("GET", "/catalog/cpus"): "cpu-catalog",
        ("GET", "/catalog/datacenters"): "disk-catalog",
    }.get((method, route))
    if not sep and re.fullmatch(r"/pods/[a-zA-Z0-9_-]{3,64}", route):
        stage = {"GET": "pod-status", "DELETE": "delete"}.get(method)
    require(stage is not None, "unknown-api-path")
    headers = {"Authorization": "Bearer " + os.environ["RUNPOD"],
               "Accept": "application/json", "User-Agent": "ratepro-actions/1.0"}
    if key:
        headers["Idempotency-Key"] = key
    if body is not None:
        headers["Content-Type"] = "application/json"
    status, data = request(API + path, method, headers, json.dumps(body).encode() if body else None)
    if method == "DELETE" and status in (204, 404):
        return {}
    if status != (201 if method == "POST" else 200):
        kind = "json" if data == b"json" else "html" if data == b"html" else "other"
        raise Error(f"{stage}-http-{status}-{kind}")
    try:
        return json.loads(data)
    except (UnicodeError, ValueError):
        raise Error(stage + "-bad-response") from None


def amount(value):
    require(type(value) in (int, float) and math.isfinite(value) and value >= 0, "bad-price")
    return value


def quote(api):
    cpus = api("/catalog/cpus?include=AVAILABILITY&product=POD&vcpuCount=2")["cpus"]
    disks = {d["id"]: d.get("podDiskPrice", {}) for d in api("/catalog/datacenters")["dataCenters"]}
    choices = []
    for cpu in cpus:
        if cpu["id"] not in ("cpu3c", "cpu3c-2-4"):
            continue
        if not (cpu["vcpu"]["min"] <= 2 <= cpu["vcpu"]["max"]
                and cpu["maxContainerDiskGbPerVcpu"] * 2 >= DISK
                and cpu["ramGbPerVcpu"] * 2 >= 4):
            continue
        rate = 2 * amount(cpu["price"]["securePerVcpu"])
        if not 0 < rate <= 0.06:
            continue
        for dc in cpu.get("dataCenters", []):
            loc = dc["id"]
            if not re.fullmatch(r"[A-Z0-9-]{3,24}", loc) or dc["availability"] not in ("HIGH", "MEDIUM", "LOW"):
                continue
            price = disks.get(loc, {}).get("containerDiskPerGbMonth")
            if price is None or amount(price) > 0.10:
                continue
            total = rate + price * DISK / (28 * 24)
            choices.append((loc != "US-CA-2", dc["availability"] != "HIGH", total, loc, cpu["id"], rate))
    require(choices, "no-eligible-cpu")
    _, _, hourly, dc, flavor, compute = min(choices)
    maximum = math.ceil(hourly * WINDOW_MINUTES / 60 * 1_000_000) / 1_000_000
    require(maximum <= CAP, "over-budget")
    return dict(flavor=flavor, dc=dc, compute=compute, hourly=hourly, maxEstimateUSD=maximum)


def inventory(api):
    result, seen = [], set()
    path = "/pods"
    for _ in range(20):
        response = api(path)
        result.extend(p for p in response["pods"] if p["status"] != "TERMINATED")
        page = response["pagination"]
        if page["hasNextPage"] is False and page["nextCursor"] is None:
            return result
        cursor = page["nextCursor"]
        require(page["hasNextPage"] is True and cursor and cursor not in seen, "inventory-cursor")
        seen.add(cursor)
        path = "/pods?" + urlencode({"cursor": cursor})
    raise Error("inventory-truncated")


def maybank_gate(feed, at):
    """Only a fresh, exhausted transient failure can justify a second environment."""
    def instant(value):
        parsed = dt.datetime.fromisoformat(value)
        if parsed.tzinfo is None:
            raise ValueError()
        return parsed

    try:
        if feed["version"] != 1:
            return "invalid-snapshot"
        status, = [s for s in feed["sources"] if s["sourceId"] == "maybank"]
        if status["status"] == "ok":
            return "primary-healthy"
        if status["status"] != "error" or status.get("attempts") != 2:
            return "no-exhausted-failure"
        # Keep in sync with scripts/retrieval.ts. Denials and rate limits stop here.
        kind = status.get("failureKind")
        if not ((kind in ("network", "timeout") and "httpStatus" not in status)
                or (kind == "http" and status.get("httpStatus") in (408, 500, 502, 503, 504))):
            return "not-transient"
        attempted = instant(status["attemptedAt"])
        generated = instant(feed["generatedAt"])
        if not attempted <= generated <= at or at - attempted >= dt.timedelta(days=1):
            return "outside-window"
        if "successAt" in status and instant(status["successAt"]) >= attempted:
            return "already-covered"
        offers = [o for o in feed["offers"] if o["sourceId"] == "maybank"]
        if any(instant(o["observedAt"]) >= attempted for o in offers):
            return "already-covered"
        if len(offers) != 6 or {o["id"] for o in offers} != {
            "maybank-fixed-2y", "maybank-fixed-3y", "maybank-sora-1m", "maybank-sora-3m",
            "maybank-sora-1m-buc", "maybank-sora-3m-buc",
        }:
            return "product-group"
    except (KeyError, TypeError, ValueError, OverflowError):
        return "invalid-snapshot"
    return "eligible"


def check_main(sha):
    # Public metadata only. Never forward the RunPod key or follow a redirect.
    def metadata(path):
        status, data = request("https://api.github.com/repos/jasonjiang8866/ratepro" + path,
                               "GET", {"Accept": "application/vnd.github+json",
                                       "User-Agent": "ratepro-actions/1.0"})
        require(status == 200, "github-state-unavailable")
        return json.loads(data)

    prs = metadata("/pulls?state=open&per_page=100")
    require(isinstance(prs, list) and len(prs) < 100, "github-state-unavailable")
    for pr in prs:
        head = pr["head"]
        if (head["ref"].startswith("data/maybank-")
                and head["repo"]["full_name"] == "jasonjiang8866/ratepro"):
            raise Error("pending-maybank-pr")
    require(metadata("/git/ref/heads/main")["object"]["sha"] == sha, "main-changed")


def check_reviewer(encoded):
    # Validate the offline reviewer's public key before any allocation.
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    try:
        require(0 < len(encoded) <= 1024, "review-public-key")
        key = serialization.load_der_public_key(base64.b64decode(encoded, validate=True))
        require(isinstance(key, rsa.RSAPublicKey) and key.key_size == 2048
                and key.public_numbers().e == 65537, "review-public-key")
        der = key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        require(base64.b64encode(der).decode("ascii") == encoded, "review-public-key")
    except (ValueError, TypeError):
        raise Error("review-public-key") from None


def plan(snapshot):
    try:
        return maybank_gate(json.loads(snapshot), now())
    except (ValueError, RecursionError):
        return "invalid-snapshot"


def spec(name, sha, offer, recipient, target="all"):
    require(target in ("maybank", "sbi", "all"), "invalid-target")
    # Only a one-run public key goes to the worker. No inbound listener or credentials.
    encoded = base64.b64encode(gzip.compress(WORKER, mtime=0)).decode("ascii")
    command = (
        "const fs=require('node:fs');"
        "const b=require('node:zlib').gunzipSync(Buffer.from(process.env.RATEPRO_JS,'base64'));"
        "if(require('node:crypto').createHash('sha256').update(b).digest('hex')!==process.env.RATEPRO_WORKER)process.exit(1);"
        "fs.writeFileSync('/tmp/worker.mjs',b,{flag:'wx',mode:384});"
        "setTimeout(()=>process.exit(0),360000);"
        "process.argv[1]='/tmp/worker.mjs';import('file:///tmp/worker.mjs');"
    )
    return dict(name=name, cloud="SECURE", cpu={"id": offer["flavor"], "vcpuCount": 2},
                dataCenterIds=[offer["dc"]], disk=DISK, image=IMAGE, ports=[],
                startSsh=False, startJupyter=False, entrypoint=["/usr/local/bin/node"], cmd=["-e", command],
                stopAt=stamp(now() + dt.timedelta(minutes=8)),
                restarts={"policy": "NEVER", "terminateOnExit": True},
                env={"RATEPRO_JS": encoded, "RATEPRO_SHA": sha, "RATEPRO_RUN": name,
                     "RATEPRO_WORKER": WORKER_HASH,
                     "RATEPRO_RECIPIENT": recipient, "RATEPRO_TARGET": target})


def owned(pod, name, sha, pod_id=None):
    env = pod.get("env") or {}
    return (pod["name"] == name and name.startswith(PREFIX)
            and env.get("RATEPRO_SHA") == sha and env.get("RATEPRO_RUN") == name
            and env.get("RATEPRO_WORKER") == WORKER_HASH
            and re.fullmatch(r"[a-zA-Z0-9_-]{3,64}", pod["id"])
            and (not pod_id or pod["id"] == pod_id))


def cleanup(api, name, sha, pod_id=None):
    # Do not apply the pricing checks to teardown. A malformed or overpriced
    # allocation must still be deleted, but only on exact ownership evidence.
    checks = 0
    deletes = 0
    while True:
        matches = [p for p in inventory(api) if p["name"] == name or (pod_id and p["id"] == pod_id)]
        if not matches:
            # A lost create response can precede visibility in the inventory.
            checks += 1
            if pod_id is not None or checks >= 3:
                return
            time.sleep(5)
            continue
        require(len(matches) == 1 and owned(matches[0], name, sha, pod_id), "ownership-mismatch")
        require(deletes < 5, "cleanup-unverified")
        pod_id = matches[0]["id"]
        api("/pods/" + pod_id, "DELETE")
        deletes += 1
        time.sleep(3)


def validate(pod, payload, offer, pod_id):
    require(owned(pod, payload["name"], payload["env"]["RATEPRO_SHA"], pod_id), "unowned")
    require(not pod.get("gpu") and pod.get("cloud") == "SECURE" and pod.get("image") == IMAGE
            and pod["cpu"]["id"] == offer["flavor"] and pod["cpu"]["vcpuCount"] == 2
            and pod["disk"] == DISK and not any((pod.get("mounts") or {}).values())
            and pod["restarts"]["policy"] == "NEVER" and pod["restarts"]["terminateOnExit"] is True
            and pod["env"].get("RATEPRO_TARGET") == payload["env"]["RATEPRO_TARGET"]
            and pod["ports"] == [] and pod["env"].get("RATEPRO_RECIPIENT") == payload["env"]["RATEPRO_RECIPIENT"]
            and 0 < amount(pod["cost"]) <= offer["compute"] + 1e-8,
            "allocation-mismatch")
    require(pod.get("stopAt") and dt.datetime.fromisoformat(pod["stopAt"]) <=
            dt.datetime.fromisoformat(payload["stopAt"]) + dt.timedelta(seconds=1), "stop-mismatch")
    require(pod["status"] in ("PROVISIONING", "STARTING", "RUNNING"), "startup-failed")
    require(pod["dataCenterId"] in (None, offer["dc"]), "placement-mismatch")


def read_events(stream, receiver, deadline):
    # RunPod v2 puts one JSON object on each SSE data line. Ignore event IDs,
    # heartbeats and unrelated output. Never print the stream or follow links.
    # Even a heartbeat-only stream must yield to a fresh status check and backfill.
    deadline = min(deadline, time.monotonic() + 45)
    for _ in range(25_000):
        if time.monotonic() >= deadline:
            return None
        line = stream.readline(16_385)
        if not line:
            return None
        require(len(line) <= 16_384, "log-event-too-large")
        if not line.startswith(b"data:"):
            continue
        try:
            event = json.loads(line[5:])
        except (ValueError, RecursionError):
            raise Error("log-event-invalid") from None
        if isinstance(event, dict) and event.get("source") == "container":
            entry = event.get("line")
            result = receiver.feed(entry)
            if result is not None:
                return result
            if entry.strip() == "RP1-DONE" and receiver.count:
                return None  # Missing frames. Request backfill, never restart the worker.
    raise Error("log-stream-limit")


def receive(pod_id, receiver, deadline):
    # Only a GET against the authenticated control plane for the validated ID.
    # Re-read historical lines on disconnect. Receiver deduplicates exact frames.
    require(re.fullmatch(r"[a-zA-Z0-9_-]{3,64}", pod_id), "invalid-log-id")
    req = Request(API + "/pods/" + pod_id + "/logs?source=container&tail=5000",
                  headers={"Authorization": "Bearer " + os.environ["RUNPOD"],
                           "Accept": "text/event-stream", "User-Agent": "ratepro-actions/1.0"})
    try:
        with build_opener(NoRedirect).open(req, timeout=20) as response:
            require(response.status == 200 and response.headers.get_content_type() == "text/event-stream",
                    "logs-bad-response")
            return read_events(response, receiver, deadline)
    except HTTPError as exc:
        with exc:
            if exc.code not in (404, 502, 503, 504):
                raise Error(f"logs-http-{exc.code}") from None
    except (OSError, HTTPException):
        pass
    return None


def collect(api, pod_id, payload, offer, receiver, deadline, folder, created):
    polls = streams = 0
    state, placed = "not-polled", False
    while time.monotonic() < deadline:
        pod = api("/pods/" + pod_id)
        validate(pod, payload, offer, pod_id)
        polls += 1
        state, placed = pod["status"], pod["dataCenterId"] == offer["dc"]
        if state == "RUNNING" and placed:
            streams += 1
            raw = receive(pod_id, receiver, deadline)
            if raw is not None:
                # Both bounds come from the runner. Limit eligible observations
                # to this Pod lifetime and the final two minutes before receipt.
                end = dt.datetime.now(dt.timezone.utc)
                start = max(created, end - dt.timedelta(seconds=120))
                with (folder / "input").open("xb") as out:
                    out.write(raw)
                (folder / "bounds").write_text(stamp(start) + "\n" + stamp(end) + "\n")
                emit(phase="received", polls=polls, streams=streams, chunks=receiver.count)
                return
        time.sleep(5)
    emit(phase="return-timeout", polls=polls, lastState=state, placed=placed,
         streams=streams, started=receiver.started, chunks=receiver.count)
    raise Error("incomplete-return" if streams else "startup-timeout")


def launch(api, name, sha, offer, folder, target="all"):
    # Import only for launch. A sweep must work without the crypto dependency.
    if __package__:
        from . import return_channel
    else:
        # -I excludes the script directory. Add only this reviewed sibling path.
        if str(HERE) not in sys.path:
            sys.path.append(str(HERE))
        import return_channel
    receiver = return_channel.Receiver(name, sha, WORKER_HASH)
    payload = spec(name, sha, offer, receiver.recipient, target)
    created = now()
    start = time.monotonic()
    pod_id = None
    try:
        # Exactly one creation request. Never repeat a POST after a timeout.
        pod = api("/pods", "POST", payload, name)
        require(owned(pod, name, sha), "unknown-create")
        pod_id = pod["id"]
        emit(phase="created", pod=pod_id, stopAt=payload["stopAt"])
        validate(pod, payload, offer, pod_id)
        collect(api, pod_id, payload, offer, receiver, start + RETURN_SECONDS, folder, created)
    except return_channel.ChannelError as exc:
        raise Error(str(exc)) from None
    finally:
        signal.alarm(90)
        if pod_id is None:
            # Reconcile a potentially accepted create whose reply was lost.
            time.sleep(5)
        cleanup(api, name, sha, pod_id)
        elapsed = math.ceil(time.monotonic() - start)
        emit(phase="cleanup", inventory="absent", create="confirmed" if pod_id else "unconfirmed",
             elapsedSeconds=elapsed,
             estimatedUSD=round(offer["hourly"] * elapsed / 3600, 6) if pod_id else None)


def stop(*_args):
    raise Error("interrupted")


def main(mode):
    os.umask(0o077)
    source = HERE.parents[2] / "public/data/rates.json"
    if mode == "plan":
        emit(phase="maybank-plan", decision=plan(source.read_bytes()))
        return
    sha = os.environ["GITHUB_SHA"]
    run = os.environ["GITHUB_RUN_ID"]
    require(os.environ.get("GITHUB_REPOSITORY") == "jasonjiang8866/ratepro"
            and os.environ.get("GITHUB_ACTOR") == "jasonjiang8866"
            and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and re.fullmatch(r"[0-9a-f]{40}", sha) and re.fullmatch(r"[0-9]+", run), "context")
    require(os.environ.get("RUNPOD", "").strip(), "missing-runpod-secret")
    name = PREFIX + run
    signal.signal(signal.SIGALRM, stop)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    signal.alarm(100)
    if mode == "sweep":
        cleanup(api, name, sha)
        emit(phase="independent-inventory", run=run, inventory="absent")
        return
    require(mode in ("preflight", "trial") and os.environ.get("EXPECTED_SHA") == sha, "revision")
    target = os.environ.get("TARGET")
    require(target in ("maybank", "sbi", "all"), "invalid-target")
    recipient = os.environ.get("REVIEW_PUBLIC_KEY", "")
    require(not recipient or target == "maybank", "unexpected-review-key")
    if mode == "trial":
        require(os.environ.get("CONFIRM_PAID") == "true" and os.environ.get("GITHUB_RUN_ATTEMPT") == "1",
                "paid-consent")
    snapshot = source.read_bytes()
    if target != "sbi":
        decision = plan(snapshot)
        emit(phase="maybank-plan", decision=decision)
        if decision != "eligible":
            if mode == "preflight":
                return
            raise Error("ineligible-maybank")
        if target == "maybank" and (mode == "trial" or recipient):
            check_reviewer(recipient)
        check_main(sha)
    require(not any(p["name"].startswith(PREFIX) for p in inventory(api)), "existing-trial")
    offer = quote(api)
    emit(phase="preflight", sha=sha, worker=WORKER_HASH, image=IMAGE, vcpu=2, diskGB=DISK,
         snapshot=hashlib.sha256(snapshot).hexdigest(), target=target,
         reviewerConfigured=bool(recipient), **offer)
    if mode == "trial":
        # A slow inventory or catalog request can take us past the freshness limit.
        if target != "sbi":
            require(plan(snapshot) == "eligible", "ineligible-maybank")
        folder = Path(os.environ["RUNNER_TEMP"]) / "ratepro-private"
        folder.mkdir(mode=0o700)
        signal.alarm(ACTIVE_SECONDS)
        launch(api, name, sha, offer, folder, target)
        if target != "sbi":
            signal.alarm(60)
            check_main(sha)
            require(source.read_bytes() == snapshot and plan(snapshot) == "eligible", "base-changed")


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Error as error:
        emit(phase="failed", reason=str(error))
        sys.exit(1)
    except Exception:
        emit(phase="failed", reason="invalid-or-unavailable-response")
        sys.exit(1)
