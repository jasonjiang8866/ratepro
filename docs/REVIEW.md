# Review official files when automated retrieval is unavailable

The offline `review:file` workflow prepares a candidate, presents every before/after record, and stages
a human-reviewed snapshot for a separate data PR. It never fetches a URL, modifies
`public/data/rates.json`, commits, opens a PR, merges or deploys by itself.
An inaccessible source remains inaccessible; a reviewed file does not turn its
collector health green.

## Supported evidence

| Source argument                                                        | Format                    | Required publication                                                              |
| ---------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------- |
| `dbs-hdb`, `dbs-green`, `hdb`, `maybank`, `sbi`, `sc-sora`, `uob-sora` | `html`                    | Complete saved official page matching the existing strict parser                  |
| `cpf-askgov`                                                           | `html`                    | CPF-published AskGov question, explicit full current quarter and HDB/OA/fee table |
| `cpf-board`                                                            | `html` or `rendered-json` | CPF Board article and the same explicit quarterly facts                           |
| `citi`                                                                 | `pdf`                     | Original two-page official pricing PDF; Poppler `pdftotext` must be installed     |

URLs come from the repository allowlist. `rendered-json` is the `{text,tables}`
DOM capture emitted by `research:cpf`; its presence alone does not mean the live
experiment succeeded. Generic PDFs, screenshots, search snippets, OCR/LLM guesses,
partial tables and arbitrary new bank sources are not accepted. New publications
need their own parser and tests before use.

The operator must obtain the document through permitted ordinary access and
record when its rate content was actually observed. Do not use the file mtime,
publication/print date, page update date, prepare time or staging time as that
observation. Do not re-date an old saved file. Stop on denial/challenge; request
an authorised export/feed or keep the old observation instead.

A local file and a matching heading cannot authenticate the publisher. The human
reviewer must verify the official URL, complete original file and capture time.
Hashes prevent accidental replacement between preparation and staging; they are
not publisher signatures or reviewer authentication.

## SBI and Maybank recovery

For SBI, use the [official home-loan page](https://sg.statebank/en/home-loans)
with `--source sbi --format html`. For Maybank, the existing `npm run job:maybank`
is still the route for a fresh automated collection. Use this offline procedure
only for an independently reviewed [official file](https://www.maybank2u.com.sg/en/rates/rates-sora.page).
A saved file cannot be used to claim a successful automated capture.

Keep anonymous public HTML outside Git and the public site. Never supply a
personalised page, saved logged-in session, HAR, headers, cookies or application
form. Check the entire input including hidden fields. The CLI checks both sources
for conflicting canonical URLs, common private fields and contact details. It
permits exact SBI service contacts listed on the [loan page](https://sg.statebank/en/home-loans),
[contact page](https://sg.statebank/contact-us) and [mortgage FAQ](https://sg.statebank/mortgage-faq).
These checks cannot guarantee that a file is public. If a page is flagged,
stop and review the source. Do not edit its contents to pass the checks.

### Manual Maybank fallback after a transient failure

The [CPU fallback](../collectors/sg/runpod/README.md#check-eligibility) is
owner-dispatched after a recent exhausted primary failure. It cannot publish
rates. Follow the [offline handoff](../collectors/sg/runpod/README.md#offline-maybank-review)
to verify and open a sealed file locally. Read the original and the before/after
review, then use the explicit staging step below with the reviewed candidate
hash. Use a separate `data/maybank-*` branch for the data PR so other
recovery checks can detect it. A diagnostic-only run provides no evidence file.

### Daily capture on a trusted Linux host

Run `npm run --silent capture:sg` from a dedicated checkout with Node 22.12+,
`npm ci`, util-linux `flock`, and ordinary public access. Use an unprivileged
account and persistent local storage. No token or arguments are needed. Use one
host and avoid overlapping an existing Maybank schedule. The job reads the
public GitHub main commit, obtains its SG snapshot, and makes one anonymous
request to each bank. It uses 12 seconds for SBI and 30 seconds for Maybank,
2 MB each, with no retry or redirect. A changed main invalidates the batch.

For daily operation, this optional user crontab entry assumes the host uses
Singapore time and Node and npm are on cron's PATH. Adjust the checkout path.
Use `15 5` for the same time on a UTC host. Installation is manual.

```cron
15 13 * * * cd /opt/ratepro && umask 077 && npm run --silent capture:sg
```

For a Mac, use the [launchd template](../collectors/sg/com.ratepro.sg-capture.plist)
instead of cron. In a local copy set the absolute checkout and Node 22.12+
executable paths. Run `npm ci` first. The template runs the same Node entry
point directly at 13:15 in the host's time zone. The atomic Singapore-day
directory guard applies on both platforms. The additional `flock` guard and
exit code 75 are specific to the Linux npm wrapper. Validate the copy with
`plutil -lint` before installing it as a user LaunchAgent. Follow Apple's
[launchd guide](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/ScheduledJobs.html).
Use only one scheduler. Nothing installs or enables itself.

For a completed run the JSON result on stdout is also in
`review-output/sg-YYYY-MM-DD/run.json`. The date is the Singapore start day.

| Exit | Result                                                                        |
| ---- | ----------------------------------------------------------------------------- |
| 0    | Both banks prepared for review.                                               |
| 2    | One bank prepared. The other has a failure category and optional HTTP status. |
| 1    | No usable batch, a previous attempt that day, or a setup error.               |
| 75   | Another run holds the checkout lock. No requests made.                        |

A failed bank has a fixed code. For `source-url`, check the bank's canonical
public URL. For `private-or-restricted`, stop and confirm anonymous public
availability. Never remove a challenge or edit the response to pass. For
`parse` or `product-group`, review the current table format or product set
before changing the parser. For `not-current`, verify the clock, observation
time and document validity against main. Other validation errors use
`evidence-rejected`. Transport errors use `http`, `timeout`, `network` or
`response`. Leave the retained rates unchanged and avoid automatic retries.

Only process a completed receipt with `pending-review` entries. Review each
bank's `official.html`, `candidate.json` and `review.md` in its `sbi/` or
`maybank/` subdirectory. Follow the stage procedure below on a clean checkout
whose SG feed matches `baseSha256`. Keep candidates separate. If one bank is
published first or the feed changes, prepare and review the other again with
the original evidence and time. Never copy an old staged snapshot over a newer one.

An interrupted run can leave a directory without a receipt. Ignore it. The
directory reserves that day even after a crash. The next Singapore day gets a
new directory. Keep the current day intact and retire older evidence according
to local retention requirements. No files are uploaded or automatically deleted.

### One-shot SBI capture in a trusted environment

Run `npm run capture:sbi` without arguments from a clean checkout where ordinary
public access is permitted. It makes one anonymous GET to the configured SBI
URL, rejects redirects, and requires HTTP 200 HTML within 12 seconds and 2 MB.
It timestamps completion and validates the entire group against the current
snapshot. A denial or failed check stops the operation without a retry.

On success, inspect `official.html` and `review.md` in the new private,
Git-ignored `review-output/sbi-…/` directory. Keep the original there. Skip
the manual prepare step and use the stage command below with that directory's
`official.html` and `candidate.json`, the reviewed hash and a new output path.
The command has no publication mode. Never commit the local capture directory.

## Prepare and inspect

Use an up-to-date checkout of the intended data PR base, after this tooling is
available on that base. Keep evidence files outside tracked production data.
The following values are placeholders, not dates to copy into a real observation:

```sh
npm run review:file -- prepare \
  --source maybank --format html --file /path/to/official.html \
  --observed-at '<actual ISO-8601 capture time with timezone>' \
  --out review-output/maybank-candidate
```

Read `review-output/maybank-candidate/review.md` beside the original publication.
It includes every field before and after, and the evidence, base and candidate
SHA-256 values. Check all stages, eligibility, minimum/maximum loan, commitment,
customer tier and effective period, including unchanged values. A SORA spread
must remain a formula with a null all-in rate. Do not approve by copying a hash
without reviewing the corresponding candidate.

Preparation rejects future observations, evidence older than seven days,
observations no newer than the retained source, expired periods and changed
product IDs. All three SBI schedules and all six Maybank schedules must pass
the same group checks as a scheduled collection. Use a separate parser/schema PR for a product ID change.

## Explicit review and staging

After a real review, bind the approval to the displayed candidate hash:

```sh
npm run review:file -- stage \
  --file /path/to/official.html \
  --candidate review-output/maybank-candidate/candidate.json \
  --approve-sha '<reviewed candidate SHA-256>' \
  --reviewer '<non-personal reviewer handle>' --with-exports \
  --out review-output/maybank-staged
```

The command checks the current base hash, original evidence hash, candidate hash,
time/expiry constraints and a fresh strict extraction of the file. If the daily
collector has changed the base, prepare and review again. It writes only new files
inside ignored `review-output/` directories and refuses overwrites and symlinked
output paths. Use a new directory for a new attempt.

The staged records use `method: reviewed` and retain the supplied observation
time. `generatedAt` is only staging time. Other sources and all automatic
collector statuses, including errors, remain unchanged. CPF Board and AskGov
evidence have distinct source links; neither is relabelled as the HDB main page.

With `--with-exports`, staging also writes `open-data/` under the chosen output
directory. It uses the regular export generator with the staged SG feed and
existing SG benchmark, JP feed and analytics inputs. The receipt records
`stagedFeedSha256` for the exact bytes of the generated `rates.json`. Confirm
the command completed successfully and compare these outputs with a clean
build before publication. The raw HTML is never copied to the output.

## Create a data PR after review

On a separate branch from the reviewed base, copy the staged `rates.json` to
`public/data/rates.json`. Preserve the non-personal review receipt and candidate
diff in a dated record under `docs/reviews/`. Keep the original publication in a
private evidence archive, out of Git. Run `npm run build:open-data` and compare
the generated files against the staged `open-data/` paths relative to `public/`.
Run `npm test` and `npm run build`, inspect the data diff, then commit and open
a draft data PR for repository review.

The next scheduled SG backfill replays the committed snapshot as `reviewed`
observations at their original times. It deduplicates retained attempts. The
health archive can lag until this backfill and keeps the scheduled error.
Never insert synthetic attempts or change the observation method to `collector`.

The second repository review must check that the snapshot still matches the
staged candidate and that the recorded base has not changed. If it has, repeat
preparation and staging against the new base. These CLI checks are local review
guardrails, not a server-enforced approval system. No current rates are published
by the development PR that introduces this workflow.

## Read-only experiments

```sh
npx playwright install --with-deps chromium
npm run test:browser
npm run research:cpf
npm run research:maybank
```

The separate `Read-only retrieval research` Actions workflow installs Chromium
and runs the same commands. Its permissions are read-only. CPF uses one fresh
default browser context, runs the public page's own JavaScript and reads visible
DOM, including open shadow roots. It does not reverse engineer or directly call
undocumented data endpoints. Main-document redirects, observed access denials and
challenge responses stop the experiment. There is no proxy/client spoofing,
stored session, challenge solving or retry. A validated candidate is still not an
enabled collector or a published observation.

The Maybank diagnostic uses a separate ordinary curl HTTP/1.1 request.
It records only bounded timing fields and the exit/status code, not IP addresses,
cookies, raw headers or response bodies. The last completed milestone narrows the
observed failure stage but does not prove the cause. Both experiments save
short-lived Actions artifacts and never write the production snapshot.
