"""Exercise the real Node launcher and Python receiver entirely offline."""

import base64
import json
from pathlib import Path
import random
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest

if __package__:
    from . import trial
    from .return_channel import Receiver
else:
    import trial
    from return_channel import Receiver


PRELOAD = """
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers';

// Let Node exit after its final write instead of waiting for the Pod watchdog.
globalThis.setTimeout = (...args) => setTimeout(...args).unref();
const fixture = readFileSync(new URL('./fixture.html', import.meta.url));
const calls = [];
globalThis.fetch = async (url) => {
  calls.push(url);
  const response = new Response(fixture, { headers: { 'content-type': 'text/html' } });
  return Object.defineProperty(response, 'url', { value: url });
};
process.on('exit', () => {
  const expected = process.env.RATEPRO_TARGET === "all" ? 4 : 1;
  assert.equal(calls.length, expected);
  assert.equal(new Set(calls).size, expected);
});
"""


class InteropTests(unittest.TestCase):
    def test_boot_capture_and_decrypt_multiple_frames(self):
        for target in ("all", "maybank", "sbi"):
            with self.subTest(target=target):
                self.round_trip(target)

    def round_trip(self, target):
        name, sha = "ratepro-sg-cpu-12345", "b" * 40
        receiver = Receiver(name, sha, trial.WORKER_HASH)
        pod = trial.spec(name, sha, {"flavor": "cpu3c", "dc": "US-CA-2"}, receiver.recipient, target)
        # Enough deterministic, poorly compressible data to force multiple frames.
        body = b"<html>synthetic-only:" + base64.b64encode(random.Random(1).randbytes(6000)) + b"</html>"
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            worker = root / "worker.mjs"
            preload = root / "offline.mjs"
            preload.write_text(PRELOAD)
            (root / "fixture.html").write_bytes(body)
            flag, command = pod["cmd"]
            command = command.replace("'/tmp/worker.mjs'", json.dumps(str(worker)))
            command = command.replace("'file:///tmp/worker.mjs'", json.dumps(worker.as_uri()))
            self.assertNotIn("/tmp/worker.mjs", command)
            result = subprocess.run(
                [shutil.which("node"), "--import", preload.as_uri(), flag, command],
                cwd=root, env=pod["env"], capture_output=True, timeout=15, check=True,
            )
            self.assertEqual(worker.read_bytes(), trial.WORKER)

        self.assertEqual(result.stderr, b"")
        self.assertNotIn(b"synthetic-only", result.stdout)
        self.assertNotIn(base64.b64encode(body)[:64], result.stdout)
        lines = result.stdout.decode("ascii").splitlines()
        self.assertEqual((lines[0], lines[-1]), ("RP1-START", "RP1-DONE"))
        self.assertGreater(len(lines[1:-1]), 1)
        for line in lines[1:-1]:
            self.assertRegex(line, r"^RP1:\d+:\d+:[A-Za-z0-9+/]+=*$")
        payloads = [raw for line in lines if (raw := receiver.feed(line)) is not None]
        self.assertEqual(len(payloads), 1)
        entries = json.loads(payloads[0])["entries"]
        expected = ["sbi", "maybank", "dbs-hdb", "dbs-green"] if target == "all" else [target]
        self.assertEqual([item["source"] for item in entries], expected)
        for item in entries:
            self.assertEqual(base64.b64decode(item["documentBase64"], validate=True), body)
