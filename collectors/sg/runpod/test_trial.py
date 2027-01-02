"""Offline Runpod v2 contract tests. No credentials or paid resources required."""

import base64
from email.message import Message
from io import BytesIO
from urllib.error import HTTPError
import gzip
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

if __package__:
    from . import trial
else:
    import trial


SHA = "b" * 40
NAME = "ratepro-sg-cpu-12345"
GRANT = "a" * 64
DC = "US-CA-2"


class FakeApi:
    """Allow only known reads and simulated DELETEs; never forward requests."""

    def __init__(self):
        self.flavor = {
            "id": "cpu3c",
            "vcpu": {"min": 2, "max": 32},
            "ramGbPerVcpu": 2,
            "maxContainerDiskGbPerVcpu": 10,
            "price": {"securePerVcpu": 0.03},
            "availability": "HIGH",
            "dataCenters": [{"id": DC, "availability": "HIGH"}],
        }
        self.disk = 0.10
        self.balance = 5
        self.limit = 80
        self.spend = 10
        self.pods = []
        self.deleted = []
        self.pages = []

    def __call__(self, path, method="GET", body=None, key=None):
        url = urlsplit(path)
        params = parse_qs(url.query)
        if method == "DELETE" and url.path.startswith("/pods/"):
            pod_id = url.path.removeprefix("/pods/")
            self.deleted.append(pod_id)
            self.pods = [p for p in self.pods if p["id"] != pod_id]
            return {}
        if method != "GET":
            raise AssertionError("Unexpected write")
        if url.path.startswith("/pods/"):
            return next(p for p in self.pods if url.path == "/pods/" + p["id"])
        if url.path == "/pods":
            cursor = params.get("cursor", [None])[0]
            self.pages.append(cursor)
            if cursor not in (None, "next+/="):
                raise AssertionError("Cursor must round-trip through URL encoding")
            more = cursor is None and len(self.pods) > 1
            return {
                "pods": self.pods[:1] if cursor is None else self.pods[1:],
                "pagination": {"hasNextPage": more, "nextCursor": "next+/=" if more else None},
            }
        if url.path == "/catalog/cpus":
            if params != {"include": ["AVAILABILITY"], "product": ["POD"], "vcpuCount": ["2"]}:
                raise AssertionError("Expected the exact two-vCPU Pod availability query")
            return {"cpus": [self.flavor]}
        if url.path == "/catalog/datacenters":
            return {"dataCenters": [{"id": DC, "podDiskPrice": {"containerDiskPerGbMonth": self.disk}}]}
        if url.path == "/account/limits":
            return {"spendRate": {"limit": self.limit, "current": 0}}
        if url.path == "/billing/balance":
            return {"billingMode": "PREPAID", "balanceAmount": self.balance}
        if url.path == "/billing":
            return {"metadata": {"totals": {"totalAmount": self.spend}}}
        raise AssertionError(f"Unexpected API path {url.path}")


class DiagnosticTests(unittest.TestCase):
    def test_private_denial_has_fixed_labels_only(self):
        for path, stage in [
            ("/pods?cursor=private", "inventory"), ("/catalog/cpus", "cpu-catalog"),
            ("/catalog/datacenters", "disk-catalog"), ("/account/limits", "account-limits"),
            ("/billing/balance", "balance"), ("/billing?startTime=private", "monthly-usage"),
            ("/pods/private", "pod-status"),
        ]:
            for mime, category in [("text/html", "html"), ("application/problem+json", "json")]:
                with self.subTest(path=path, mime=mime), patch.dict(os.environ, {"RUNPOD": "secret"}), patch.object(trial, "build_opener") as fake:
                    headers = Message()
                    headers["Content-Type"] = mime
                    fake.return_value.open.side_effect = HTTPError(
                        "private", 403, "forbidden", headers, BytesIO(b"secret account detail")
                    )
                    with self.assertRaises(trial.Error) as ctx:
                        trial.api(path)
                    self.assertEqual(str(ctx.exception), f"{stage}-http-403-{category}")
                    self.assertEqual(fake.return_value.open.call_count, 1)
                    req = fake.return_value.open.call_args[0][0]
                    self.assertEqual(req.get_header("User-agent"), "ratepro-actions/1.0")


class TrialTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeApi()
        self.enterContext(patch("time.sleep"))
        self.enterContext(patch.dict(os.environ, {"MONTH_LIMIT": ""}))
        self.enterContext(patch.object(trial, "request", side_effect=AssertionError("Network forbidden")))

    def test_minimum_cpu_spec_and_no_raw_grant(self):
        offer = trial.quote(self.api)
        self.assertEqual(offer["flavor"], "cpu3c")
        self.assertEqual(offer["dc"], DC)
        self.assertEqual(offer["compute"], 0.06)
        self.assertAlmostEqual(offer["hourly"], 0.06 + 5 * 0.10 / (28 * 24))
        self.assertEqual(offer["maxEstimateUSD"], 0.015187)
        request = trial.spec(NAME, SHA, offer, GRANT)
        self.assertEqual(request["cpu"], {"id": "cpu3c", "vcpuCount": 2})
        self.assertEqual(request["dataCenterIds"], [DC])
        self.assertEqual(request["disk"], 5)
        self.assertEqual(request["ports"], ["8080/http"])
        self.assertNotIn("gpu", request)
        self.assertFalse(request.get("mounts"))
        self.assertFalse(request.get("startSsh"))
        self.assertFalse(request.get("startJupyter"))
        self.assertRegex(request["image"], r"@sha256:[0-9a-f]{64}$")
        self.assertEqual(request["restarts"], {"policy": "NEVER", "terminateOnExit": True})
        self.assertIn("stopAt", request)
        self.assertNotIn(GRANT, json.dumps(request))
        env = request["env"]
        self.assertEqual(set(env), {
            "RATEPRO_JS", "RATEPRO_RUN", "RATEPRO_SHA", "RATEPRO_WORKER", "RATEPRO_GRANT_SHA256"
        })
        self.assertEqual(env["RATEPRO_GRANT_SHA256"], hashlib.sha256(GRANT.encode()).hexdigest())
        worker = gzip.decompress(base64.b64decode(env["RATEPRO_JS"]))
        self.assertEqual(worker, trial.WORKER)
        self.assertEqual(hashlib.sha256(worker).hexdigest(), env["RATEPRO_WORKER"])

    def test_reject_higher_compute_price(self):
        self.api.flavor["price"]["securePerVcpu"] = 0.030001
        with self.assertRaises(trial.Error):
            trial.quote(self.api)

    def test_reject_higher_disk_price(self):
        self.api.disk = 0.100001
        with self.assertRaises(trial.Error):
            trial.quote(self.api)

    def test_reject_insufficient_balance(self):
        self.api.balance = 0
        with self.assertRaises(trial.Error):
            trial.quote(self.api)

    def test_reject_insufficient_account_hourly_and_monthly_headroom(self):
        self.api.limit = 0.06
        with self.assertRaisesRegex(trial.Error, "account-rate"):
            trial.quote(self.api)
        self.api.limit = 80
        with patch.dict(os.environ, {"MONTH_LIMIT": "10.10"}):
            with self.assertRaisesRegex(trial.Error, "month-headroom"):
                trial.quote(self.api)

    def test_reject_wrong_cpu_size_and_missing_capacity(self):
        for change in [
            {"vcpu": {"min": 4, "max": 8}},
            {"ramGbPerVcpu": 1},
            {"maxContainerDiskGbPerVcpu": 2},
            {"id": "cpu5c"},
            {"price": {"securePerVcpu": float("nan")}},
            {"price": {"securePerVcpu": True}},
        ]:
            with self.subTest(change=change):
                api = FakeApi()
                api.flavor.update(change)
                with self.assertRaises(trial.Error):
                    trial.quote(api)

    def test_no_capacity(self):
        self.api.flavor["dataCenters"][0]["availability"] = "NONE"
        with self.assertRaises(trial.Error):
            trial.quote(self.api)

    def test_complete_paginated_inventory(self):
        self.api.pods = [
            {"id": "alpha", "status": "EXITED"},
            {"id": "beta", "status": "RUNNING"},
            {"id": "old", "status": "TERMINATED"},
        ]
        self.assertEqual(trial.inventory(self.api), self.api.pods[:2])
        self.assertEqual(self.api.pages, [None, "next+/="])

    def test_repeated_cursor_is_not_proof_of_absence(self):
        page = {"pods": [], "pagination": {"hasNextPage": True, "nextCursor": "same"}}
        with self.assertRaisesRegex(trial.Error, "inventory-cursor"):
            trial.inventory(lambda path: page)

    def pod(self, pod_id="pod12345", name=NAME, sha=SHA):
        spec = trial.spec(name, sha, trial.quote(self.api), GRANT)
        return {**spec, "id": pod_id, "status": "RUNNING", "dataCenterId": DC, "cost": 0.06}

    def test_no_owned_pod(self):
        self.api.pods = [self.pod(name="another-project")]
        trial.cleanup(self.api, NAME, SHA)
        self.assertEqual(self.api.deleted, [])

    def test_unknown_create_result_only_deletes_matching_pod(self):
        other = self.pod("unrelated", "another-project")
        self.api.pods = [other, self.pod()]
        trial.cleanup(self.api, NAME, SHA)
        self.assertEqual(self.api.deleted, ["pod12345"])
        self.assertEqual(self.api.pods, [other])
        self.assertGreaterEqual(self.api.pages.count(None), 2)

    def test_duplicate_owned_pods_are_ambiguous(self):
        self.api.pods = [self.pod(), self.pod("secondpod")]
        with self.assertRaises(trial.Error):
            trial.cleanup(self.api, NAME, SHA)
        self.assertEqual(self.api.deleted, [])

    def test_same_name_wrong_revision(self):
        self.api.pods = [self.pod(sha="c" * 40)]
        with self.assertRaises(trial.Error):
            trial.cleanup(self.api, NAME, SHA)
        self.assertEqual(self.api.deleted, [])

    def test_known_id_mismatch(self):
        self.api.pods = [self.pod()]
        with self.assertRaises(trial.Error):
            trial.cleanup(self.api, NAME, SHA, "unexpected")
        self.assertEqual(self.api.deleted, [])

    def test_unexpected_gpu_or_rate_is_rejected_but_owned_pod_is_deleted(self):
        offer = trial.quote(self.api)
        request = trial.spec(NAME, SHA, offer, GRANT)
        for change in [{"gpu": {"count": 1}}, {"cost": 1}, {"mounts": {"persistent": {"size": 2}}}]:
            with self.subTest(change=change):
                pod = {**self.pod(), **change}
                self.api.pods = [pod]
                with self.assertRaisesRegex(trial.Error, "allocation-mismatch"):
                    trial.validate(pod, request, offer, pod["id"])
                trial.cleanup(self.api, NAME, SHA, pod["id"])
                self.assertEqual(self.api.pods, [])
                self.assertEqual(self.api.deleted.pop(), pod["id"])

    def test_create_timeout_reconciles_once_without_retry(self):
        creates = []

        def lost_response(path, method="GET", body=None, key=None):
            if method == "POST":
                self.assertEqual(path, "/pods")
                creates.append(key)
                self.api.pods.append({**body, "id": "pod12345", "status": "PROVISIONING"})
                raise trial.Error("transport")
            return self.api(path, method, body, key)

        with patch.object(trial.signal, "alarm"), patch.object(trial, "emit"):
            with self.assertRaisesRegex(trial.Error, "transport"):
                trial.launch(lost_response, NAME, SHA, trial.quote(self.api), None)
        self.assertEqual(creates, [NAME])
        self.assertEqual(self.api.deleted, ["pod12345"])
        self.assertEqual(self.api.pods, [])

    def test_worker_transfer_and_cleanup(self):
        calls = []
        offer = trial.quote(self.api)

        def simulated(path, method="GET", body=None, key=None):
            if method == "POST":
                self.assertEqual(key, NAME)
                p = {**body, "status": "RUNNING", "id": "abc123", "cost": 0.06, "dataCenterId": DC}
                self.api.pods = [p]
                return p
            return self.api(path, method, body, key)

        def local_request(url, method, headers, *args, **kwargs):
            calls.append(method)
            self.assertTrue(url.startswith("https://abc123-8080.proxy.runpod.net/"))
            if method == "GET":
                self.assertEqual(headers, {})
                return 200, b'{"ready":true}'
            self.assertEqual(headers, {"Authorization": "Bearer " + GRANT})
            return 200, b'{"entries":[]}'

        old = os.umask(0o077)
        self.addCleanup(os.umask, old)
        with (TemporaryDirectory() as directory, patch.object(trial.signal, "alarm"),
              patch.object(trial, "request", local_request),
              patch.object(trial.secrets, "token_hex", return_value=GRANT),
              patch.object(trial, "emit") as output):
            trial.launch(simulated, NAME, SHA, offer, Path(directory))
            self.assertEqual(calls, ["GET", "POST"])
            self.assertEqual(os.stat(Path(directory, "input")).st_mode & 0o777, 0o600)
            self.assertEqual(len(Path(directory, "bounds").read_text().splitlines()), 2)
            self.assertEqual(self.api.deleted, ["abc123"])
            self.assertNotIn(GRANT, str(output.call_args_list))
            self.assertNotIn("entries", str(output.call_args_list))

    def test_dispatch_fails_closed(self):
        env = dict(GITHUB_RUN_ID="12345", GITHUB_SHA=SHA, GITHUB_REPOSITORY="jasonjiang8866/ratepro",
                   GITHUB_REF="refs/heads/main", GITHUB_ACTOR="jasonjiang8866", GITHUB_RUN_ATTEMPT="1",
                   GITHUB_EVENT_NAME="workflow_dispatch", EXPECTED_SHA=SHA, RUNPOD="fake", CONFIRM_PAID="true")
        with (patch.dict(os.environ, env, clear=True), patch.object(trial, "api", self.api),
              patch.object(trial, "launch") as launch, patch.object(trial, "emit"),
              patch.object(trial.signal, "signal"), patch.object(trial.signal, "alarm")):
            trial.main("preflight")
            for change in [{"GITHUB_REF": "refs/heads/dev"}, {"GITHUB_ACTOR": "unexpected"},
                           {"GITHUB_RUN_ATTEMPT": "2"}, {"GITHUB_EVENT_NAME": "push"},
                           {"CONFIRM_PAID": "false"}, {"EXPECTED_SHA": "0" * 40}, {"RUNPOD": ""}]:
                with self.subTest(change=change), patch.dict(os.environ, change):
                    with self.assertRaises(trial.Error):
                        trial.main("trial")
            self.api.pods = [self.pod(name=NAME + "9")]
            with self.assertRaisesRegex(trial.Error, "existing-trial"):
                trial.main("trial")
            launch.assert_not_called()


if __name__ == "__main__":
    unittest.main()
