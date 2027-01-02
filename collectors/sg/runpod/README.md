# One-off Singapore source check on a RunPod CPU Pod

[RunPod CPU source trial](https://github.com/jasonjiang8866/ratepro/actions/workflows/runpod-cpu.yml)
is manual and owner-only. It tests one anonymous read per public page (SBI,
Maybank, DBS HDB and DBS Green). It has no schedule or write permission.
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
- The controller allows 270 seconds for readiness. It sends a random
  one-use bearer grant to the Pod over HTTPS. Only its digest is in the Pod.
  The official Node 22 Bookworm slim Linux amd64 image is pinned by digest.
  Only the reviewed worker is embedded. Bank requests never follow redirects
  or repeat. A blocked response is recorded as a failure.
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

## Local checks

Use Python 3.12 and Node 22.12 or later with the repository lockfile.

```sh
python3 -B -m unittest discover -s collectors/sg/runpod -p 'test_*.py'
npm test -- tests/runpod-worker.test.ts tests/runpod-verify.test.ts
actionlint .github/workflows/runpod-cpu.yml
```

See the [RunPod API v2](https://docs.runpod.io/api-reference-v2/overview),
[CPU catalog](https://docs.runpod.io/api-reference-v2/catalog/list-cpu-types)
and [Pod creation schema](https://docs.runpod.io/api-reference-v2/pods/create-a-pod).

## Diagnosing a denied preflight

A refusal reports a fixed stage, HTTP status and response format. For example,
`inventory-http-403-json` identifies the Pod list request. Check the key's
existing access for the affected stage. The controller neither changes
permissions nor retries a denial.

| Stage                     | RunPod API v2 scope |
| ------------------------- | ------------------- |
| inventory, pod-status     | pods:read           |
| cpu-catalog, disk-catalog | catalog:read        |
| create, delete            | pods:write          |

An HTML denial alone does not identify which permission is missing. A denied
preflight does not create a Pod.

## Diagnosing a startup timeout

If the 270-second readiness window expires the controller emits a single
`readiness` event before cleanup. `lastState` and `placed` describe the last
validated Pod response. `healthChecks` counts requests to the worker.

- Zero checks means the controller never observed a running Pod at the
  requested location. Check `polls` and `lastState` before investigating HTTP.
- A positive count means the controller tried the HTTP proxy. `lastHealth`
  reports only the final HTTP status or a fixed error category. A failure
  here occurs before any bank request.

An interruption during a health check triggers cleanup immediately. The
controller allows up to 350 seconds for startup and capture together, then
reserves 90 seconds for cleanup before the eight-minute provider stop.
Review both inventory checks even after a timeout. A timeout does not
authorize a second launch.
