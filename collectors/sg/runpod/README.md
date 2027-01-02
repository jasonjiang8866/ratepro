# One-off Singapore source check on a RunPod CPU Pod

[RunPod CPU source trial](https://github.com/jasonjiang8866/ratepro/actions/workflows/runpod-cpu.yml)
is manual and owner-only. No schedule, repository write permission, data update
or automatic promotion is attached to this workflow.

| Target              | One anonymous request per listed page     | Output                                                               |
| ------------------- | ----------------------------------------- | -------------------------------------------------------------------- |
| `maybank` (default) | Maybank after an eligible primary failure | Diagnostic and, only on success, encrypted evidence for human review |
| `sbi`               | SBI home loans                            | Diagnostic only                                                      |
| `all`               | SBI, Maybank, DBS HDB and DBS Green       | Diagnostic only, subject to the same Maybank gate                    |

## Check eligibility

Run `/usr/bin/python3 -I collectors/sg/runpod/trial.py plan` on the reviewed
main checkout. This local snapshot check needs no credential or network.
`eligible` requires all of the following.

- The latest Maybank status records two attempts ending in a timeout, network
  error or HTTP 408, 500, 502, 503 or 504. Stop on other failures, including
  denials, challenges, 429, redirects and parser changes.
- The failure is less than 24 hours old and precedes or matches the snapshot
  time. All six expected products are present. No retained observation or
  recorded success reaches or postdates that failure.

The workflow also checks the current public main SHA and absence of open
same-repository `data/maybank-*` PRs before allocation and after cleanup.
An unavailable or truncated listing blocks recovery. If the base changes,
discard the attempt. The ordinary SG collector and standalone Maybank job keep
their existing behavior. There is no automatic retry or second dispatch.

## Run

1. Review the full commit on main and check CI. The existing Actions secret
   `RUNPOD` holds the provider API key. Preflight needs only `catalog:read`
   and `pods:read`. A paid trial also needs `pods:write` to create and delete
   the Pod. The controller checks only this run's cost. It does not read the
   account balance, monthly limits or billing history.
2. Choose main, the target and the reviewed 40-character `expected_sha`.
   The default `preflight` stops on an ineligible snapshot or checks
   availability and prices without reserving capacity. Read the decision in
   the log. The key is optional for a Maybank preflight.
3. For a Maybank trial, run the following locally from a trusted, clean
   Linux checkout with the lockfile dependencies installed. Keep the new
   `reviewer.pem` under the ignored `review-output/` directory. Copy only the
   printed `review_public_key` value to the input of that name. Treat workflow
   inputs as public. Never paste a private key or token. Leave this field
   empty for `sbi` and `all`.

   ```sh
   node --import tsx collectors/sg/runpod/review.ts keygen
   ```

4. Only with fresh spending authorization, select `trial` and check
   `confirm_paid`. All preflight checks repeat. A dispatch allows one creation
   request. Rerunning a job cannot create a Pod. Avoid a second dispatch
   after an uncertain result.
5. Check both cleanup logs and the JSON report. `ready` means every requested
   group validated. A partial result or denial fails the job. The sanitized
   summary is retained for three days. Neither a successful job nor a
   `pending-review` result approves any rates.

## Offline Maybank review

Only a successful `maybank` verification seals the original HTML, capture
time, document hash and snapshot hash to the reviewer's public key. The
credential-free verifier uses a new AES-256-GCM key, wrapped with RSA-OAEP
SHA-256. The authentication context includes the run ID and revision.
The Pod never receives the review key. Assume the encrypted artifact can be
copied even though GitHub retention is set to one day.

1. Confirm the exact successful owner dispatch and removal checks. From its
   verification log record `review.sha256` and the numeric run ID. This hash
   identifies `maybank.rp1` inside the ZIP. The ZIP digest, page hash and
   candidate approval hash serve different purposes. Anyone can encrypt
   to the public key, so obtain the expected hash independently of the download.
2. Extract only `maybank.rp1` from `maybank-review-<run id>` into a private
   location outside the web root. In the clean checkout at the exact run
   revision, use the locally held key.

   ```sh
   node --import tsx collectors/sg/runpod/review.ts open \
     '<keyFile from keygen>' '/private/path/maybank.rp1' \
     '<review.sha256 from the Actions log>' '<numeric run id>'
   ```

3. The command checks the digest, context, snapshot, freshness and all six
   schedules again. It writes only `official.html`, `candidate.json` and
   `review.md` to a new private directory. Inspect HTML as untrusted text
   without executing it. Verify the official source, observation time and
   each term independently. A valid package cannot authenticate the bank.
4. Follow [explicit human review and staging](../../../docs/REVIEW.md#explicit-review-and-staging)
   with the reviewed **candidate** hash and a separate `data/maybank-*` PR.
   Recheck the current base before staging. Never overwrite a newer snapshot.
   Keep collector failures visible. Keep keys, original HTML and encrypted
   packages out of Git and the published site. Retire the key and local
   evidence securely when the review retention period ends.

## SBI diagnostics

A response such as HTTP 403 is reported with its status and no body.
For rejected HTML the verifier reports a fixed reason. The optional
`detail` identifies the affected check.

- `private-or-restricted` distinguishes `private-fields`, `contact-or-id` and
  `restricted-page`. Stop and verify anonymous public availability. Keep
  privacy checks intact and never edit a response to make it pass.
- `parse` can identify `headings`, `minimum`, `table`, `sora-formula`,
  `fixed-minimum`, `fixed-rate` or `schema`. Check the public publication
  before proposing parser changes.
- Other reasons include `source-url`, `not-current` and `product-group`.
  Unknown errors remain `evidence-rejected`. No rejected value, page hash,
  HTML fragment or exception message is returned for a rejected page.

### Reading the SBI measurements

After the existing source and privacy checks, the runner adds `diagnostics`
to an SBI entry on success or a recognized parser failure (except `schema`).
`pageBytes` measures the returned HTML bytes before text decoding. `tableCount`
counts the HTML tables seen by the same page reader as the parser. Comments,
scripts, styles and noscript content are excluded from the text checks.

The six booleans in `diagnostics.rules` are evaluated independently, including
when several phrases are absent. They use the same case, punctuation and
whitespace normalization as the strict parser.

| Flag                   | Required wording covers                                             |
| ---------------------- | ------------------------------------------------------------------- |
| `propertyScope`        | Private and HDB properties                                          |
| `purchaseAndRefinance` | New purchases and refinancing                                       |
| `bucEligibility`       | Construction eligibility limited to the three-year floating package |
| `floating2y`           | Two-year floating heading                                           |
| `floating3y`           | Three-year floating heading                                         |
| `fixed2y`              | Two-year fixed heading                                              |

One false flag can indicate a wording change. Zero tables and no matching
phrases mean the expected product structure was absent from the parsed HTML.
These measurements alone cannot identify a challenge page or a bank policy.
The worker cannot supply its own diagnostics. The runner omits measurements
on transport failures, restricted pages, conflicting URLs and unclassified
errors. Never infer rates or relax validation from these flags. An
unvalidated result still fails the job and only the sanitized report survives.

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
   requested source set, observation times and parser evidence within the final two
   minutes before receipt, bounded by the run start. Only the separate Maybank
   review path can retain sealed evidence. No plaintext page enters an artifact.

## Local checks

Use Node 22.12 or later with the repository lockfile and Python 3.12 with
`cryptography`. Ubuntu runners use the system interpreter and its
`python3-cryptography` package. The offline launcher test substitutes a
synthetic fetch function and passes only the generated Pod environment.

```sh
/usr/bin/python3 -I -B -m unittest discover -s collectors/sg/runpod -p 'test_*.py'
npm test -- tests/runpod*.test.ts tests/review-file.test.ts tests/capture-sg.test.ts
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
