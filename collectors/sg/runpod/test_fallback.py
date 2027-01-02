"""Exercise the manual gate without bank, RunPod or GitHub access."""
import datetime as dt
import json
import os
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

if __package__:
    from . import trial
    from .return_channel import Receiver
    from .test_trial import DISPATCH, FakeApi, NAME, SHA
else:
    import trial
    from return_channel import Receiver
    from test_trial import DISPATCH, FakeApi, NAME, SHA

AT = dt.datetime.fromisoformat("2027-01-02T10:00:00Z")
ATTEMPT = "2027-01-02T09:00:00Z"
OLDER = "2027-01-01T09:00:00Z"
REPO = DISPATCH["GITHUB_REPOSITORY"]


def snapshot(**status):
    primary = dict(sourceId="maybank", status="error", attemptedAt=ATTEMPT,
                   successAt=OLDER, attempts=2, failureKind="timeout")
    offers = [dict(sourceId="maybank", observedAt=OLDER, id="maybank-" + suffix)
              for suffix in ("fixed-2y", "fixed-3y", "sora-1m", "sora-3m", "sora-1m-buc", "sora-3m-buc")]
    return dict(version=1, generatedAt=ATTEMPT, sources=[{**primary, **status}], offers=offers)


class GateTests(unittest.TestCase):
    def test_only_exhausted_transient_errors(self):
        for kind in ("timeout", "network"):
            self.assertEqual(trial.maybank_gate(snapshot(failureKind=kind), AT), "eligible")
        for code in (408, 500, 502, 503, 504):
            self.assertEqual(trial.maybank_gate(snapshot(failureKind="http", httpStatus=code), AT), "eligible")
        for values in ({"status": "ok"}, {"attempts": 1}, {"attempts": 3}, {"failureKind": "parse"},
                       {"failureKind": "response"}, {"failureKind": "http"}, {"httpStatus": 403},
                       {"attemptedAt": "bad date"}, {"successAt": ATTEMPT}, {"sourceId": "sbi"}):
            self.assertNotEqual(trial.maybank_gate(snapshot(**values), AT), "eligible")
        for code in (301, 401, 403, 429, 501):
            self.assertEqual(trial.maybank_gate(snapshot(failureKind="http", httpStatus=code), AT), "not-transient")

    def test_stale_or_ambiguous_base(self):
        for time in ("2027-01-02T08:59:59Z", "2027-01-03T09:00:00Z"):
            self.assertEqual(trial.maybank_gate(snapshot(), dt.datetime.fromisoformat(time)), "outside-window")
        feed = snapshot()
        feed["offers"][0]["observedAt"] = ATTEMPT
        self.assertEqual(trial.maybank_gate(feed, AT), "already-covered")
        feed["offers"].pop(0)
        self.assertEqual(trial.maybank_gate(feed, AT), "product-group")
        feed["offers"].append(feed["offers"][0])
        self.assertEqual(trial.maybank_gate(feed, AT), "product-group")
        feed["sources"] *= 2
        self.assertEqual(trial.maybank_gate(feed, AT), "invalid-snapshot")
        self.assertEqual(trial.plan(b"{"), "invalid-snapshot")


class DispatchTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeApi()
        self.enterContext(patch.object(trial, "api", self.api))
        self.enterContext(patch.object(trial.signal, "alarm"))
        self.enterContext(patch.object(trial.signal, "signal"))
        self.enterContext(patch.object(trial, "now", return_value=AT))
        self.read = self.enterContext(patch.object(trial.Path, "read_bytes", return_value=json.dumps(snapshot()).encode()))
        self.emit = self.enterContext(patch.object(trial, "emit"))
        self.launch = self.enterContext(patch.object(trial, "launch"))
        self.request = self.enterContext(patch.object(trial, "request", side_effect=AssertionError("network forbidden")))
        temp = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {**DISPATCH, "TARGET": "maybank", "RUNNER_TEMP": temp}, clear=True))
        self.addCleanup(os.umask, os.umask(0o077))

    def test_ineligible_or_missing_review_key_cannot_start(self):
        for key in ("", "not a key", "x" * 1025):
            with patch.dict(os.environ, REVIEW_PUBLIC_KEY=key), self.assertRaisesRegex(trial.Error, "review-public-key"):
                trial.main("trial")
        self.read.return_value = json.dumps(snapshot(status="ok")).encode()
        for target in ("maybank", "all"):
            with patch.dict(os.environ, TARGET=target):
                trial.main("preflight")
                with self.assertRaisesRegex(trial.Error, "ineligible-maybank"):
                    trial.main("trial")
        self.assertEqual(self.api.calls, [])
        self.request.assert_not_called()
        self.launch.assert_not_called()

    def test_block_pending_pr_stale_main_and_uncertain_metadata_before_spend(self):
        pending = {"head": {"ref": "data/maybank-recovery", "repo": {"full_name": REPO}}}
        for replies in ([(403, b"")], [(200, json.dumps([pending]))], [(200, json.dumps([{}] * 100))],
                        [(200, "[]"), (200, json.dumps({"object": {"sha": "a" * 40}}))]):
            self.request.side_effect = replies
            with patch.dict(os.environ, TARGET="all"), self.assertRaises(trial.Error):
                trial.main("trial")
        self.assertEqual(self.api.calls, [])
        self.launch.assert_not_called()

    def test_recheck_after_cleanup_and_never_send_reviewer_or_controller_key(self):
        public_key = Receiver(NAME, SHA, trial.WORKER_HASH).recipient
        replies = [(200, "[]"), (200, json.dumps({"object": {"sha": SHA}}))]
        self.request.side_effect = replies * 2
        with patch.dict(os.environ, REVIEW_PUBLIC_KEY=public_key):
            trial.main("trial")
        self.assertEqual(self.read.call_count, 2)
        self.launch.assert_called_once()
        self.assertEqual(self.launch.call_args.args[-1], "maybank")
        self.assertNotIn(public_key, str(self.launch.call_args))
        self.assertNotIn(public_key, str(self.emit.call_args_list))
        self.assertEqual([c.args[0] for c in self.request.call_args_list], [
            "https://api.github.com/repos/" + REPO + path
            for path in ("/pulls?state=open&per_page=100", "/git/ref/heads/main")
        ] * 2)
        for call in self.request.call_args_list:
            self.assertEqual(call.args[1], "GET")
            self.assertEqual(set(call.args[2]), {"Accept", "User-Agent"})

    def test_check_freshness_at_allocation_and_after_cleanup(self):
        self.request.side_effect = [(200, "[]"), (200, json.dumps({"object": {"sha": SHA}}))] * 3
        with (patch.dict(os.environ, TARGET="all"),
              patch.object(trial, "plan", side_effect=["eligible", "outside-window"]),
              self.assertRaisesRegex(trial.Error, "ineligible-maybank")):
            trial.main("trial")
        self.launch.assert_not_called()
        with (patch.dict(os.environ, TARGET="all"),
              patch.object(trial, "plan", side_effect=["eligible", "eligible", "outside-window"]),
              self.assertRaisesRegex(trial.Error, "base-changed")):
            trial.main("trial")
        self.launch.assert_called_once()

    def test_discard_on_main_change(self):
        self.request.side_effect = [(200, "[]"), (200, json.dumps({"object": {"sha": SHA}})),
                                    (200, "[]"), (200, json.dumps({"object": {"sha": "c" * 40}}))]
        with patch.dict(os.environ, TARGET="all"), self.assertRaisesRegex(trial.Error, "main-changed"):
            trial.main("trial")
        self.launch.assert_called_once()
