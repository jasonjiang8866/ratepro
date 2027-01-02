"""One manual CPU-only probe. No application dependencies in the secret-bearing step."""
import base64
import datetime as dt
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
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
STARTUP_SECONDS = 270
# Allow for the last status/health requests and capture before the 360 s worker exit.
ACTIVE_SECONDS = STARTUP_SECONDS + 80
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


def spec(name, sha, offer, grant):
    # The Pod gets only public worker code and a one-use grant digest. Its
    # process exits independently even if the runner disappears after creation.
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
                dataCenterIds=[offer["dc"]], disk=DISK, image=IMAGE, ports=["8080/http"],
                startSsh=False, startJupyter=False, entrypoint=["/usr/local/bin/node"], cmd=["-e", command],
                stopAt=stamp(now() + dt.timedelta(minutes=8)),
                restarts={"policy": "NEVER", "terminateOnExit": True},
                env={"RATEPRO_JS": encoded, "RATEPRO_SHA": sha, "RATEPRO_RUN": name,
                     "RATEPRO_WORKER": WORKER_HASH,
                     "RATEPRO_GRANT_SHA256": hashlib.sha256(grant.encode("ascii")).hexdigest()})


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
            and pod["ports"] == ["8080/http"] and 0 < amount(pod["cost"]) <= offer["compute"] + 1e-8,
            "allocation-mismatch")
    require(pod.get("stopAt") and dt.datetime.fromisoformat(pod["stopAt"]) <=
            dt.datetime.fromisoformat(payload["stopAt"]) + dt.timedelta(seconds=1), "stop-mismatch")
    require(pod["status"] in ("PROVISIONING", "STARTING", "RUNNING"), "startup-failed")
    require(pod["dataCenterId"] in (None, offer["dc"]), "placement-mismatch")


def collect(api, pod_id, payload, offer, grant, deadline, folder):
    require(re.fullmatch("[a-z0-9-]{3,55}", pod_id), "invalid-proxy-id")
    url = "https://" + pod_id + "-8080.proxy.runpod.net"
    polls = checks = 0
    state, placed, health = "not-polled", False, "not-attempted"
    while time.monotonic() < deadline:
        pod = api("/pods/" + pod_id)
        validate(pod, payload, offer, pod_id)
        # Only record values after validate() enforces the state allowlist.
        polls += 1
        state, placed = pod["status"], pod["dataCenterId"] == offer["dc"]
        if state == "RUNNING" and placed:
            checks += 1
            try:
                code, raw = request(url + "/health", "GET", {}, timeout=5, limit=4096)
                if code != 200:
                    health = f"http-{code}" if type(code) is int and 100 <= code <= 599 else "invalid-status"
                elif json.loads(raw) == {"ready": True}:
                    break
                else:
                    health = "unexpected-payload"
            except Error as exc:
                if str(exc) == "interrupted":
                    raise
                health = "oversized" if str(exc) == "oversized" else "transport"
            except (ValueError, RecursionError):
                health = "invalid-json"
        time.sleep(5)
    else:
        # Never log the proxy URL, headers, response body or exception text.
        emit(phase="readiness", polls=polls, lastState=state, placed=placed,
             healthChecks=checks, lastHealth=health)
        raise Error("startup-timeout")
    start = stamp(now())
    code, raw = request(url + "/capture", "POST", {"Authorization": "Bearer " + grant},
                        b"", timeout=55, limit=10_670_000)
    end = stamp(dt.datetime.now(dt.timezone.utc))
    require(code == 200, "worker-" + str(code))
    with (folder / "input").open("xb") as out:
        out.write(raw)
    (folder / "bounds").write_text(start + "\n" + end + "\n")


def launch(api, name, sha, offer, folder):
    grant = secrets.token_hex(32)
    payload = spec(name, sha, offer, grant)
    start = time.monotonic()
    pod_id = None
    try:
        # Exactly one creation request. Never repeat a POST after a timeout.
        pod = api("/pods", "POST", payload, name)
        require(owned(pod, name, sha), "unknown-create")
        pod_id = pod["id"]
        emit(phase="created", pod=pod_id, stopAt=payload["stopAt"])
        validate(pod, payload, offer, pod_id)
        collect(api, pod_id, payload, offer, grant, start + STARTUP_SECONDS, folder)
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
    require(not any(p["name"].startswith(PREFIX) for p in inventory(api)), "existing-trial")
    offer = quote(api)
    emit(phase="preflight", sha=sha, worker=WORKER_HASH, image=IMAGE, vcpu=2, diskGB=DISK,
         snapshot=hashlib.sha256((HERE.parents[2] / "public/data/rates.json").read_bytes()).hexdigest(),
         **offer)
    if mode == "trial":
        require(os.environ.get("CONFIRM_PAID") == "true" and os.environ.get("GITHUB_RUN_ATTEMPT") == "1",
                "paid-consent")
        folder = Path(os.environ["RUNNER_TEMP"]) / "ratepro-private"
        folder.mkdir(mode=0o700)
        signal.alarm(ACTIVE_SECONDS)
        launch(api, name, sha, offer, folder)


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Error as error:
        emit(phase="failed", reason=str(error))
        sys.exit(1)
    except Exception:
        emit(phase="failed", reason="invalid-or-unavailable-response")
        sys.exit(1)
