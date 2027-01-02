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
CATALOG = [("GET", "/catalog/cpus"), ("GET", "/catalog/datacenters")]
DISPATCH = dict(GITHUB_RUN_ID="12345", GITHUB_SHA=SHA, GITHUB_REPOSITORY="jasonjiang8866/ratepro",
                GITHUB_REF="refs/heads/main", GITHUB_ACTOR="jasonjiang8866", GITHUB_RUN_ATTEMPT="1",
                GITHUB_EVENT_NAME="workflow_dispatch", EXPECTED_SHA=SHA, RUNPOD="fake",
                CONFIRM_PAID="true", MONTH_LIMIT="stale-value")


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
        self.calls = []
        self.pods = []
        self.deleted = []
        self.pages = []

    def __call__(self, path, method="GET", body=None, key=None):
        url = urlsplit(path)
        self.calls.append((method, url.path))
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
        raise AssertionError(f"Unexpected API path {url.path}")


class DiagnosticTests(unittest.TestCase):
    def test_private_routes_are_rejected_before_transport(self):
        with patch.dict(os.environ, {"RUNPOD": "fake"}), patch.object(trial, "request") as send:
            for path in ("/account", "/account/limits", "/billing/balance", "/billing?lastN=1"):
                with self.subTest(path=path), self.assertRaises(trial.Error):
                    trial.api(path)
            send.assert_not_called()

    def test_invalid_methods_and_paths_never_reach_transport(self):
        with patch.dict(os.environ, {"RUNPOD": "fake"}), patch.object(trial, "request") as send:
            for method, path in [
                ("POST", "/catalog/cpus"), ("DELETE", "/catalog/datacenters"),
                ("DELETE", "/pods"), ("POST", "/pods/abc123"), ("PATCH", "/pods/abc123"),
                ("GET", "/pods/"), ("DELETE", "/pods/abc123/start"), ("GET", "/pods/../account"),
                ("DELETE", "/pods/abc123?force=true"),
            ]:
                with self.subTest(method=method, path=path), self.assertRaises(trial.Error):
                    trial.api(path, method)
            send.assert_not_called()

    def test_private_denial_has_fixed_labels_only(self):
        for path, stage in [
            ("/pods?cursor=private", "inventory"), ("/catalog/cpus", "cpu-catalog"),
            ("/catalog/datacenters", "disk-catalog"), ("/pods/private", "pod-status"),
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
        self.enterContext(patch.dict(os.environ, DISPATCH, clear=True))
        self.enterContext(patch.object(trial.signal, "alarm"))
        self.enterContext(patch.object(trial.signal, "signal"))
        old = os.umask(0o077)
        self.addCleanup(os.umask, old)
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

    def test_quote_reads_only_catalog_even_with_stale_limit(self):
        trial.quote(self.api)
        self.assertEqual(self.api.calls, CATALOG)

    def test_reject_cost_over_trial_cap(self):
        with patch.object(trial, "CAP", 0.015), self.assertRaisesRegex(trial.Error, "over-budget"):
            trial.quote(self.api)

    def test_preflight_reads_only_inventory_and_catalog(self):
        with patch.object(trial, "api", self.api), patch.object(trial, "emit"):
            trial.main("preflight")
        self.assertEqual(self.api.calls, [("GET", "/pods"), *CATALOG])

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

    def test_cleanup_verifies_success_after_fifth_delete(self):
        self.api.pods = [self.pod()]
        deletes = []

        def slow_delete(path, method="GET", body=None, key=None):
            if method == "DELETE":
                deletes.append(path)
                if len(deletes) < 5:
                    return {}
            return self.api(path, method, body, key)

        trial.cleanup(slow_delete, NAME, SHA, "pod12345")
        self.assertEqual(deletes, ["/pods/pod12345"] * 5)
        self.assertEqual(self.api.pods, [])
        self.assertEqual(self.api.calls[-2:], [("DELETE", "/pods/pod12345"), ("GET", "/pods")])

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

        with patch.object(trial, "emit"):
            with self.assertRaisesRegex(trial.Error, "transport"):
                trial.launch(lost_response, NAME, SHA, trial.quote(self.api), None)
        self.assertEqual(creates, [NAME])
        self.assertEqual(self.api.deleted, ["pod12345"])
        self.assertEqual(self.api.pods, [])

    def test_lost_create_appears_only_on_third_inventory(self):
        creates = []
        pending = []

        def delayed_inventory(path, method="GET", body=None, key=None):
            if method == "POST":
                creates.append((path, key))
                pending.append({**body, "id": "pod12345", "status": "PROVISIONING"})
                raise trial.Error("transport")
            if method == "GET" and path == "/pods" and len(self.api.pages) == 2:
                self.api.pods.append(pending.pop())
            return self.api(path, method, body, key)

        with patch.object(trial, "emit"), self.assertRaisesRegex(trial.Error, "transport"):
            trial.launch(delayed_inventory, NAME, SHA, trial.quote(self.api), None)
        self.assertEqual(creates, [("/pods", NAME)])
        self.assertGreaterEqual(len(self.api.pages), 4)
        self.assertEqual(self.api.deleted, ["pod12345"])
        self.assertEqual(self.api.pods, [])

    def test_startup_timeout_reports_validated_state_without_proxy_or_capture(self):
        offer = trial.quote(self.api)
        for state, dc in [("PROVISIONING", None), ("STARTING", DC), ("RUNNING", None)]:
            pod = {**self.pod(), "status": state, "dataCenterId": dc}
            self.api.pods = [pod]
            with (self.subTest(state=state), patch.object(trial, "emit") as output,
                  patch.object(trial, "request") as send,
                  patch.object(trial.time, "monotonic", side_effect=[0, 5])):
                with self.assertRaisesRegex(trial.Error, "startup-timeout"):
                    trial.collect(self.api, pod["id"], pod, offer, GRANT, 5, None)
                send.assert_not_called()
                output.assert_called_once_with(phase="readiness", polls=1, lastState=state,
                                               placed=dc == DC, healthChecks=0, lastHealth="not-attempted")

    def test_health_timeout_reports_only_safe_categories_and_never_posts(self):
        offer = trial.quote(self.api)
        pod = self.pod()
        self.api.pods = [pod]
        for response, category in [
            ((503, b"private"), "http-503"),
            ((200, b"private"), "invalid-json"),
            ((200, b'{"message":"private"}'), "unexpected-payload"),
            (trial.Error("private"), "transport"),
            (trial.Error("oversized"), "oversized"),
        ]:
            with (self.subTest(category=category), patch.object(trial, "emit") as output,
                  patch.object(trial, "request", side_effect=[(502, b"private"), response]) as send,
                  patch.object(trial.time, "monotonic", side_effect=[0, 5, 10])):
                with self.assertRaisesRegex(trial.Error, "startup-timeout"):
                    trial.collect(self.api, pod["id"], pod, offer, GRANT, 10, None)
                self.assertEqual([call.args[1:] for call in send.call_args_list], [("GET", {}), ("GET", {})])
                output.assert_called_once_with(phase="readiness", polls=2, lastState="RUNNING",
                                               placed=True, healthChecks=2, lastHealth=category)

    def test_interrupt_during_health_check_goes_straight_to_cleanup(self):
        offer = trial.quote(self.api)

        def simulated(path, method="GET", body=None, key=None):
            if method == "POST":
                self.api.pods = [{**body, "status": "RUNNING", "id": "pod123", "cost": 0.06, "dataCenterId": DC}]
                return self.api.pods[0]
            return self.api(path, method, body, key)

        with (patch.object(trial, "request", side_effect=lambda *a, **kw: trial.stop()) as send,
              patch.object(trial.time, "monotonic", side_effect=[0, 0, 1]),
              patch.object(trial, "emit") as output, self.assertRaisesRegex(trial.Error, "interrupted")):
            trial.launch(simulated, NAME, SHA, offer, None)
        send.assert_called_once()
        self.assertEqual(send.call_args.args[1:], ("GET", {}))
        self.assertEqual(self.api.deleted, ["pod123"])
        self.assertEqual([c.kwargs["phase"] for c in output.call_args_list], ["created", "cleanup"])

    def test_timeout_still_cleans_up_without_a_second_create(self):
        offer = trial.quote(self.api)
        creates = []

        def simulated(path, method="GET", body=None, key=None):
            if method == "POST":
                creates.append((path, key))
                pod = {**body, "status": "STARTING", "id": "pod123", "cost": 0.06, "dataCenterId": DC}
                self.api.pods = [pod]
                return pod
            return self.api(path, method, body, key)

        with (patch.object(trial.time, "monotonic", side_effect=[0, 0, 225, 270, 275]),
              patch.object(trial, "emit") as output, self.assertRaisesRegex(trial.Error, "startup-timeout")):
            trial.launch(simulated, NAME, SHA, offer, None)
        self.assertEqual(creates, [("/pods", NAME)])
        self.assertEqual(self.api.deleted, ["pod123"])
        self.assertEqual(self.api.pods, [])
        self.assertEqual([c.kwargs["phase"] for c in output.call_args_list], ["created", "readiness", "cleanup"])
        self.assertEqual(output.call_args_list[1].kwargs["polls"], 2)

    def test_worker_transfer_and_cleanup(self):
        calls = []

        def simulated(path, method="GET", body=None, key=None):
            if method == "POST":
                self.assertEqual(key, NAME)
                self.api.calls.append((method, path))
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

        with (TemporaryDirectory() as directory, patch.dict(os.environ, {"RUNNER_TEMP": directory}),
              patch.object(trial, "api", simulated),
              patch.object(trial, "request", local_request),
              patch.object(trial.secrets, "token_hex", return_value=GRANT),
              patch.object(trial, "emit") as output):
            trial.main("trial")
            self.assertEqual(self.api.calls, [
                ("GET", "/pods"), *CATALOG, ("POST", "/pods"), ("GET", "/pods/abc123"),
                ("GET", "/pods"), ("DELETE", "/pods/abc123"), ("GET", "/pods"),
            ])
            self.assertEqual(calls, ["GET", "POST"])
            private = Path(directory, "ratepro-private")
            self.assertEqual(os.stat(private / "input").st_mode & 0o777, 0o600)
            self.assertEqual(len((private / "bounds").read_text().splitlines()), 2)
            self.assertEqual(self.api.deleted, ["abc123"])
            self.assertNotIn(GRANT, str(output.call_args_list))
            self.assertNotIn("entries", str(output.call_args_list))

    def test_dispatch_fails_closed(self):
        with (patch.object(trial, "api", self.api), patch.object(trial, "launch") as launch,
              patch.object(trial, "emit")):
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
