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
