# One-off Singapore source check on a RunPod CPU Pod

[RunPod CPU source trial](https://github.com/jasonjiang8866/ratepro/actions/workflows/runpod-cpu.yml)
is manual and owner-only. It tests one anonymous read per public page (SBI,
Maybank, DBS HDB and DBS Green). It has no schedule or repository write permission.
The existing collectors, snapshots and manual publication process are unchanged.

## Run

1. Review the full commit on main and check CI. Use the existing Actions secret
   `RUNPOD` for the RunPod API key. Never enter a key as an input.
   Preflight needs only `catalog:read` and `pods:read`. A paid trial also needs
   `pods:write` to create and delete the Pod. The controller does not read
   account limits, balances or billing history. It checks the cost of this run
   only. The previous monthly limit variable has no effect.
2. Choose main and paste the reviewed 40-character commit in `expected_sha`.
   The default `preflight` reads availability and prices without creating a Pod.
   It does not reserve capacity. A trial repeats all preflight checks.
3. Only with a fresh spending authorization, choose `trial` and check
   `confirm_paid`. A dispatch allows a single creation request. A rerun cannot
   create a Pod. Do not dispatch a second time to recover an uncertain result.
4. Inspect both cleanup logs, then the JSON summary and its checksum.
   `ready` requires all four source groups. A partial result or denial fails
   the job and keeps the sanitized per-source report available for three days.
   No raw documents, quote details, environment variables or tokens go into
   the artifact. This diagnostic cannot publish or refresh an observation.

## Boundaries

- Secure Cloud, two compute-optimized Gen 3 vCPUs, at least 4 GB memory,
  five GB disposable disk, no GPU, SSH, Jupyter, queue or volumes. Use a live
  eligible location, preferring US-CA-2. No second placement after a failure.
- Compute at most USD 0.06 per hour plus at most USD 0.10 per GB-month for
  the disk. With a conservative 28-day month this is at most USD 0.015187 for
  15 minutes. The trial ceiling is USD 0.10 including cleanup. This estimate
  is a guard in the controller, not a provider billing guarantee.
- The official Node 22 Bookworm slim Linux amd64 image is pinned by digest.
  The embedded worker starts once at boot. It has no inbound listener, exposed
  ports, GitHub token, RunPod key or upload credentials. Each request uses a
  fixed public URL with no cookies, redirects or retries. Collection can start
  before the runner observes placement and even if the create reply is lost.
- The process exits after six minutes with termination on exit and no restart.
  An independent provider stop is set for eight minutes after submission.
  The controller deletes on exit, including lost replies, and checks paginated
  inventory. If the creation response is lost, the controller checks for a
  delayed allocation three times without creating another Pod. An always-run
  cleanup step and a fresh runner check again.
  A stop is insufficient evidence of deletion. If interrupted, verify the
  exact `ratepro-sg-cpu-<run id>` Pod, revision and worker hash in the console.
  Delete only a confirmed leftover from this trial, then verify absence.
- The Pod is deleted before offline parsing. The runner deletes the transient
  private response file after validation. Rejected HTML and error messages
  are excluded from logs. [Review procedures](../../../docs/REVIEW.md) remain
  separate.

## Encrypted return

1. The controller generates an ephemeral RSA-2048 key pair in memory before
   creating the Pod. Only its public key goes to the worker.
2. The worker gzips one bounded JSON envelope and encrypts it with a fresh
   AES-256-GCM key. Associated data binds the run name, revision and worker
   digest. RSA-OAEP with SHA-256 wraps the AES key. Container stdout contains
   fixed status markers and numbered ciphertext chunks. Treat provider logs
   as retained even after Pod deletion. The private key is never persisted.
3. The runner validates ownership, price, image, placement, recipient and
   absence of exposed ports before reading the exact Pod's
   [container log stream](https://docs.runpod.io/api-reference-v2/pods/stream-pod-logs).
   Only this authenticated RunPod API endpoint receives the log request.
   Reconnecting reads the backlog and accepts identical duplicates. A missing
   chunk, conflicting frame, wrong context or invalid tag prevents validation.
4. The runner authenticates the envelope before bounded decompression. An
   encrypted document is still untrusted. The offline verifier checks the full
   source set, observation times and parser evidence within the final two
   minutes before receipt, bounded by the run start. It publishes only a
   diagnostic summary in the workflow. No plaintext page enters an artifact.

## Local checks

Use Node 22.12 or later with the repository lockfile and Python 3.12 with
`cryptography`. Ubuntu runners use the system interpreter and its
`python3-cryptography` package. The offline launcher test substitutes a
synthetic fetch function and passes only the generated Pod environment.

```sh
/usr/bin/python3 -I -B -m unittest discover -s collectors/sg/runpod -p 'test_*.py'
npm test -- tests/runpod-worker.test.ts tests/runpod-verify.test.ts
actionlint .github/workflows/checks.yml .github/workflows/runpod-cpu.yml
```

See the [RunPod API v2](https://docs.runpod.io/api-reference-v2/overview),
[CPU catalog](https://docs.runpod.io/api-reference-v2/catalog/list-cpu-types)
and [Pod creation schema](https://docs.runpod.io/api-reference-v2/pods/create-a-pod).

## Diagnosing a denied preflight

A refusal reports a fixed stage, HTTP status and response format. For example,
`inventory-http-403-json` identifies the Pod list request. Check the key's
existing access for the affected stage. The controller neither changes
permissions nor retries a denial.

| Stage                       | RunPod API v2 scope |
| --------------------------- | ------------------- |
| inventory, pod-status, logs | pods:read           |
| cpu-catalog, disk-catalog   | catalog:read        |
| create, delete              | pods:write          |

An HTML denial alone does not identify which permission is missing. A denied
preflight does not create a Pod.

## Diagnosing an incomplete return

The runner waits up to 270 seconds for the encrypted result. On timeout it
reports only the last validated Pod state, placement match, poll and stream
counts, worker start marker and received chunk count.

- Zero streams means the runner did not see a running Pod at the selected
  site. The worker may still have started.
- Zero chunks after opening the stream means no result frame was received.
  Inspect the start marker and stream count. Do not assume a bank failure.
- An interrupted or denied stream cannot trigger another bank read or Pod
  creation. A 401 or 403 stops the trial and starts cleanup.

The controller has a 350-second hard limit before cleanup and allows 90
seconds for deletion before the independent eight-minute provider stop.
Always verify the final inventory. A timeout does not authorize a second launch.
