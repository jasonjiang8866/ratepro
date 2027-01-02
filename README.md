# RatePro

An independent Singapore / Japan home-loan directory and public observation archive built with **React + TypeScript + Vite + Tailwind CSS + shadcn/ui**. The deployed application is static: no Django, API server, database, accounts, Worker functions, or secret keys. Cloudflare Pages serves `dist/`.

## Run

Node 22.12+ (Node 22 LTS recommended).

```sh
npm ci
npm run dev
npm test
npm run build
```

## Community quotes

**Submissions are closed.** Keep quotes, links, personal details and attachments out of
GitHub issues, comments and pull requests. There is no private intake channel.
See the [offline validation and review process](CONTRIBUTING_MARKETS.md#community-submissions-for-quote-only-banks)
for a synthetic example. Community summaries appear only on the relevant Sources page.

## Public historical trends

Open **Trends** for SG/JP product histories, compatible bank overlays, observed
high/low/latest rates, recent movement and source coverage. Records live in Git,
independently of browser storage. SORA spreads and Japan applied/standard pricing
stay distinct; missing dates are not filled or interpolated.

```sh
npm run history:backfill -- --ref origin/main # one-time replay, full Git clone
npm run history:ingest                       # incremental, idempotent snapshots
npm run history:validate                     # schema and relationship checks
npm run history:build                        # static product/year analytics
```

The daily collection workflows preserve observations and failures, then generate
analytics alongside the compatible latest feeds. See the [historical data contract](docs/HISTORICAL_DATA.md)
for schema/versioning, original timestamps, immutable evidence, migrations, backfill
statistics, loading limits and verification. Browser-local history remains a separate
personal convenience; imports do not write to the public archive.

## Editorial journal

The homepage combines source-linked market briefings, dated package observations
and a reading room with the existing loan comparison tools. Articles live in
`content/insights/` and `content/promotions/`; `npm run build` validates them before
bundling. See [the editorial contract](docs/editorial-policy.md) for scheduled-task
permissions, JSON examples, date semantics, deduplication and draft-PR review.
Editorial checks never renew rate observation timestamps or modify the rate feed.

## SG collection recovery

HDB tries its primary page, CPF / AskGov and then the CPF Board announcement
for the observation's Singapore calendar quarter. The [2026 Q4 investigation](docs/SG_RECOVERY_20261110.md)
uses `cpf-release`. The [2027 Q1 announcement](https://www.cpf.gov.sg/member/infohub/news/news-releases/cpf-interest-rates-from-1-january-to-31-march-2027-and-basic-healthcare-sum-for-2027)
uses `cpf-release-2027-q1` through 31 March 2027. Only one matching release
may be selected. Missing, expired or inconsistent publications cannot refresh
an offer. Failures and the original evidence remain available.

UOB now uses its direct [SORA schedule](https://www.uob.com.sg/personal/borrow/property-loans/about-sora.html).
The collector rejects redirects. Older observations keep their original `.page` evidence.
The current `.html` parser marks new observations with `evidenceSourceId: uob-sora`.

## Retrieval recovery tools (draft)

Read-only CPF browser and Maybank timing experiments are separate from the daily
collector. The [SG Playwright experiment](docs/PLAYWRIGHT_SG_EXPERIMENT_20261110.md)
also tests Maybank with a fresh default Chromium session, without changing
published observations or bypassing access challenges. Run `npm run test:browser`
for isolated browser tests and `npm run research:maybank-browser` for one live probe.
Official HTML/PDF files can be prepared as candidates, reviewed and
staged for a separate data PR using `npm run review:file`. See
[the review workflow](docs/REVIEW.md) and [live retrieval evidence](docs/RETRIEVAL.md).
These tools do not publish data; the existing production snapshot remains unchanged.

For Maybank, `npm run capture:maybank` now performs one fresh official-page read
and saves a complete six-product candidate with original bytes and before/after
evidence. `npm run capture:maybank -- --apply` can atomically update the local
checkout after that live validation. It preserves every other product and the
scheduled collector's failure status; it does not commit, push or deploy.
See [the verified capture workflow and remaining GitHub blocker](docs/MAYBANK_CAPTURE_20261114.md).

`npm run job:maybank` prepares a fresh capture against the latest GitHub main;
`--submit` creates a draft data PR with original HTML and full evidence. A portable
container is available for a trusted execution environment. It preserves scheduled
failure status and never merges or deploys. See [standalone Maybank job](collectors/maybank/README.md).

## What it does

- Source-backed rate schedules, minimum loan and commitment information, with official links and per-observation timestamps.
- Property, purpose, construction stage, lender and rate-type filters; sorting, saved packages and up to three-way comparison.
- A simple fully drawn loan repayment calculator (constant-rate estimate, not affordability advice).
- Automatic refresh on page load, six-hour request throttling, manual refresh and reconnect recovery.
- Browser-local persistence, incremental merging and a bounded history of changed rates **and terms**. Newer observations win; failed sources cannot overwrite good data.
- JSON export/import for sharing observations without accounts. Data is local to the browser/device/origin; it is not a shared online database. Clearing site data deletes the local copy. Imports merge current observations, not the sender's historical ledger.
- Dark mode, responsive layout, keyboard-accessible controls, and a Radix-backed comparison dialog.

## How backend-free collection actually works

A browser cannot read arbitrary bank pages unless those servers allow cross-origin reads (CORS). `no-cors` would return an unreadable opaque response; a public CORS proxy would introduce another service dependency. Neither is used.

There are two supported paths:

1. **On load:** show locally cached observations; if the six-hour window has elapsed, fetch same-origin `/data/rates.json`, then attempt a single bounded GET to each allowlisted official source. Merge by stable package ID and observation time. Render failures without changing the original observation timestamps.
2. **Publication:** `.github/workflows/refresh-rates.yml` runs once daily at 09:23 Singapore time (01:23 UTC) after it is merged into `main`, or manually via Actions. A Node build-time collector extracts known public tables and commits the validated static JSON snapshot. Cloudflare Pages Git integration can build/deploy the updated snapshot. The scheduled collector runs on GitHub Actions; browser refreshes are a separate best-effort path.

Thus loading the page can collect **CORS-permitted** sources directly and pick up the most recently published static feed; it cannot force real-time access to CORS-blocked pages. It does not search or crawl the entire web, bypass access restrictions, or use an LLM to guess financial values.

The scheduled collector requires GitHub Actions to be enabled and repository rules that permit its `GITHUB_TOKEN` to push `public/data/rates.json` to `main`. If branch protection blocks this, maintain the feed through reviewed PRs or run `npm run collect` locally; do not disable protection just to accommodate it. Actions-created commits do not trigger other GitHub Actions workflows, so the collector runs tests and the production build itself before pushing. Verify the first scheduled commit triggers your external Cloudflare Git integration; otherwise build/deploy that commit from Cloudflare's dashboard. A static deployment does not refresh itself without a later build/deploy.

### Current source coverage

| Source             | Supported observations                  | Coverage                                                                                      |
| ------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------- |
| DBS HDB / Green    | CPF-OA and FHR6 stage schedules         | Two public products                                                                           |
| HDB                | Concessionary quarter                   | HDB primary, CPF / AskGov, then dated CPF announcement; retain prior observation if all fail  |
| Maybank            | 2-year / 3-year fixed, 1M / 3M SORA     | Four completed-property schedules and two BUC SORA formulas with conversion windows           |
| Standard Chartered | Published 3M SORA schedule              | Formula only; source effective date is displayed separately                                   |
| UOB                | Published completed-property SORA       | New direct-to-bank customers; fixed-rate enquiries remain quote-only                          |
| Citi               | Nine variable, fixed and BUC schedules  | Separate Citigold/Citibanking and loan bands; property/purpose eligibility needs confirmation |
| SBI Singapore      | Two floating schedules + two-year fixed | Three full published schedules; BUC only for three-year floating lock-in                      |
| OCBC / HSBC        | Official research links                 | Quote required; no headline-only rate records                                                 |

RatePro supports **23 SG products across eight official source URLs**. Both Maybank
BUC tables were already present in the November 14 archive. Their first included
observations are from the [November 27 independent capture](docs/captures/maybank/20261127T040031219Z/evidence.json).
The tables publish no lock-in and different free conversion windows. BUC property
type, loan purpose, minimum loan and tenure need lender confirmation.

The November 14 expansion covered 21 SG products.
Citi now includes four fixed packages and one Citigold BUC package in addition to
its four completed-variable schedules; SBI adds three packages. Citi fixed
construction eligibility is explicitly unconfirmed and does not produce an
automatic monthly estimate. This count includes retained observations; it does
not mean every source refreshed successfully. Daily collection now publishes a
coverage/freshness summary and diagnostics artifact, with explicit partial-failure
warnings. Total failure leaves the snapshot bytes unchanged even outside CI.
See [SG expansion and recovery evidence](docs/SG_EXPANSION_20261114.md).

See [source investigation and validation](docs/SOURCE_COVERAGE.md) for URLs,
fixture provenance, known limitations and live retrieval results.

SORA stages store `rate: null` plus a structured `benchmark` (name, tenor and
spread). No current benchmark fixing is collected, so the UI displays the formula,
places these observations after numerical initial rates in either rate sort, and
does not calculate their monthly payment. Fixed-period packages retain their
floating thereafter formula. `effectiveFrom` is the bank's stated terms date;
`observedAt` is when the page was successfully read. Neither is the feed download
time. A current observation does not imply a newly launched or available offer.

HDB uses the primary page when valid, then the official CPF / AskGov fallback,
then the dated CPF announcement described above.
The fallback requires an explicit current quarter and a published HDB rate, with
the matching CPF OA rate and administration spread checked for consistency.
It preserves `hdb-concessionary` as the single product ID and records
`evidenceSourceId: cpf-askgov`; its card links to the actual evidence page. Primary
failure and fallback outcome remain separate in Sources. If all applicable endpoints fail, the last
observation (including an original `method: reviewed` snapshot) is retained unchanged. No synthetic
bank offers or benchmark-as-mortgage-rate shortcuts are used. Existing numeric-only
exports/caches remain valid; new exports include nullable SORA rates and require
this updated application to read them. History records spread and term changes.

Sources can change page structure, stop publishing a package, block automation, or return different content by location. Parsers fail closed when expected fields disappear. Old observations are retained with their original date; they are **not proof that a package remains on sale**. Data older than seven days or past its published effective end is marked stale. Feed download time is never treated as source observation time. Source dates are retrieval dates unless an effective period is explicitly provided. There is no claim of full market coverage.

Cards show observation age and flag records older than seven days or past their
published period (ending at Singapore midnight). This is a directory recheck
policy, not a bank guarantee. Sources separates the published collector attempt
and success from browser-direct attempts and successes. A browser CORS failure
does not change the displayed collector outcome. Snapshot generation, local
download, bank observation and terms-effective dates remain distinct. Reviewed
and imported observations retain their provenance; no successful extraction is
inferred from a reviewed snapshot. Existing caches migrate on their next refresh;
unknown channel-specific timestamps display “Not recorded”.

Source health CI has independent `stable` (DBS/SC), `experimental`
(Maybank), `expanded` (UOB/Citi/SBI) and `hdb` (primary plus fallback) jobs, with separate artifacts and genuine failure results. No
`continue-on-error` is used. `npm run verify:sources -- stable` or `-- experimental`
runs one group; the default checks all sources including HDB. The daily collector
still attempts all sources and retains failed-source observations. Use
`npm run verify:sources -- hdb` for the read-only HDB recovery check. AskGov
extraction runs only in the collector; it adds no browser request or client dependency.
The HDB health job also retains bounded HTTP diagnostics and makes one read-only
probe of the independent CPF article. AskGov returns a Cloudflare challenge on the
runner; the CPF article returns HTTP 200 with an empty JavaScript app shell.
That candidate is not enabled for collection
and cannot turn HDB health green. See [access research and next steps](docs/RETRIEVAL.md).
The research record below is historical; successful tests or previews do not establish live recovery.

The Citi collector needs `pdftotext` (`sudo apt-get install poppler-utils` on Ubuntu/Debian,
`brew install poppler` on macOS). GitHub collection jobs install it; Cloudflare
only builds the static app and does not need it. Citi PDF data uses the published
snapshot in browsers. UOB uses standard `curl`, available on GitHub Ubuntu. Maybank uses Node fetch with the Singapore English locale. External captures do not change scheduled health.

### Source freshness and review

In **Sources**, compare the latest scheduled result with the latest published
observation and its effective dates (SG) or publication month (JP). The 30-day
strip counts collector runs. A lower bound is shown when daily totals cannot
resolve an exact failure streak. A new independently reviewed observation
does not erase scheduled failures. Missing feeds are reported independently.
Run `npm run test:ui` after building to exercise both markets and retry paths.

For SBI and Maybank, [local review](docs/REVIEW.md) accepts complete evidence
from the public page only. On a network with ordinary access, `npm run capture:sbi`
can prepare the three SBI schedules for review from a single fresh request.
For a trusted Linux host, [`npm run capture:sg`](docs/REVIEW.md#daily-capture-on-a-trusted-linux-host)
prepares both banks against public main, once per Singapore day, with an
optional cron schedule and private per-bank review packages. After review,
`stage --with-exports` also produces a candidate data bundle under
`review-output/`. Neither command updates the live feed.

### Extend sources

1. Add an exact official URL and source ID to `src/lib/schema.ts` and the CSP allowlist in `public/_headers`.
2. Add a source-specific parser in `src/lib/parsers.ts`, reading semantic table rows rather than unrelated headline percentages. All-in rates and benchmark spreads must remain separate.
3. Add small representative fixtures plus malformed-page and rate-change tests. Check usage terms and extraction feasibility for the source before enabling it.
4. Run `npm run verify:sources` for a read-only live check, then `npm run collect` to update a local snapshot. Review JSON against the original page before publishing. The separate official-source CI job records live observations without pushing or deploying.

The collector reads sequentially with a 12-second default timeout (30 seconds for Maybank and the independent AskGov fallback) and a 2 MB cap. Transient network/timeouts and HTTP 408/500/502/503/504 permit at most one retry per endpoint after two seconds. HTTP 401/403/404/429, redirects, oversized responses and parser failures do not retry the same endpoint. A failed HDB primary can select the separate official AskGov publication. Failure categories and endpoint attempt counts are recorded. Partial failure retains prior observations; total failure exits nonzero. No third-party proxy, authentication, spoofed browser identity or TLS override is used. See [retrieval investigation](docs/RETRIEVAL.md).

## Deploy directly to Cloudflare Pages

Production is available at **https://isuperloan.com**, with the Git-connected
Pages endpoint **https://ratepro.pages.dev**. See [the deployment record](docs/DEPLOYMENT.md)
for verified checks, automatic-update verification status, and rollback steps.

### Git integration (recommended)

1. In Cloudflare **Workers & Pages → Create → Pages → Connect to Git**, connect `jasonjiang8866/ratepro` and grant Cloudflare access to it.
2. Choose `main` as the production branch.
3. Set build command **`npm run build`**, output directory **`dist`**, project root **repository root**, and build environment **`NODE_VERSION=22`**.
4. Deploy. No environment secrets, database bindings or backend configuration are needed. Set a custom domain in Pages if desired.

Cloudflare Pages supports this SPA with its default fallback. `public/_headers` is copied into the output to set a CSP and revalidation for the rate feed. No router/API fallback should be configured for `/data/rates.json`: it is a real static asset.

### Direct Upload

```sh
npm ci
npm run build
npx wrangler login
npx wrangler pages project create ratepro --production-branch main
npx wrangler pages deploy dist --project-name ratepro
```

For an existing project, `npm run deploy` builds and deploys it. Wrangler uses your local Cloudflare login; do not put API tokens in frontend variables. Direct Upload is a manual deployment path: the scheduled GitHub collection alone does not upload a new build to Cloudflare.

## Data and privacy

`ratepro.cache.v1` in localStorage stores schema-versioned observations, source status and at most 500 prior revisions. Saved package IDs/theme are stored separately. localStorage is intentionally sufficient for this small directory; unavailable/quota-limited/corrupt storage is surfaced to the user. Export before clearing site data or changing domains. The browser contacts only its own origin and the allowlisted source hosts; lenders see ordinary network requests but no calculator inputs. No analytics or remote fonts are used.

JSON imports are schema/size/date validated and never execute HTML. They are **untrusted shared observations**, not cryptographic proof of bank verification. Do not import files from unknown sources and assume their rates are genuine; follow the official link. No contact details, borrower documents or loan applications are collected.

The calculator estimates `P × r / (1 − (1 + r)^−n)` for a constant rate and monthly repayments (and `P/n` at zero interest). Future variable rates, progressive drawdowns, fees, CPF treatment, TDSR/MSR, LTV and eligibility are not modelled. Packages for different borrower/property circumstances may not be directly comparable.

## Repository origin

RatePro starts from the current React application snapshot at source commit
`cc1ae9e2547eb54b9091083d8471b99a8e5d4a2b` on 31 October 2026.
The legacy Angular/AWS Git history is not included in this repository.
The existing RatePro LICENSE and third-party component notices are retained.

The application name, browser storage keys, export filename and Cloudflare Pages
project name are now `ratepro`. Browser storage is origin-specific: export JSON
from the previous site and import it here to transfer current observations.
Saved packages, preferences and historical revisions are not transferred by that import.

Connect Cloudflare Pages to **jasonjiang8866/ratepro**, production branch **main**,
build command **npm run build**, output directory **dist**, and **NODE_VERSION=22**.
The GitHub workflows are included, but Cloudflare Git integration is configured
separately in the Cloudflare dashboard. A repository migration does not move an
existing Pages project, custom domain or deployment history.

`src/components/ui/` contains shadcn/ui registry components with local utility and
individual Radix imports. See `THIRD_PARTY_NOTICES.md`.

## Country editions: SG and JP

The journal uses country-specific home illustrations and category covers. Japan's
explorer offers visual rate-type filters, card/table views and comparison summaries
with expandable full terms. Rate-structure drawings are schematic, not forecasts;
the repayment ring uses only the visitor's constant-rate scenario and shows no
result until valid inputs are supplied. Source dates and rate bases remain explicit.

RatePro keeps one visual identity with country-specific content. Use the header
selector to switch **ratepro SG / ratepro JP**. Shared URLs carry `?market=SG` or
`?market=JP`; old Singapore hash links keep their meaning. A browser remembers the
last selected market for visits without a deep link. Selection is independent of
interface language; the first two editions are in English.

- **SG:** existing automatic observations, comparison, browser cache and history.
- **JP:** official-source explainers, dated Flat35 package research, a Japanese
  source directory and a JPY repayment scenario calculator. The daily JPY feed
  covers MUFG, SMBC, JHF Flat 35, au Jibun Bank and DOCOMO SMTB Net Bank (formerly SBI Sumishin).
  Select 2–3 rows for a side-by-side terms comparison. Changing purchase/refinance
  clears the selection. Mixed rate bases, fixed periods and publication months are
  flagged; unstructured fees, insurance and eligibility details stay marked
  **To verify**, with original conditions and official links. This is not a price
  ranking or a total-cost calculation; SMBC individual discount plans remain uncollected.
- **Research:** `config/markets.json` lists supported countries. The ChatGPT task
  researches SG and JP and submits reviewed-content Draft PRs; it does not publish
  or modify rate observations. See [editorial policy](docs/editorial-policy.md).

Japan’s initial records were checked on 3 November 2026. They are baselines, not
claims that every fact or product is newly launched. Japanese record expiry uses
Asia/Tokyo; Singapore uses Asia/Singapore. UTC evidence timestamps remain distinct.

Validation: `npm test`, `npm run build`, and `npm run test:ui`. The UI suite covers
country switching, share links, Back/Forward, isolated SG feed access, yen scenarios,
mobile layout and light/dark themes, as well as the original Singapore journeys.

## Japan bank-rate collection

`npm run collect:jp` reads the five official sources below and atomically updates
`public/data/rates-jp.json`. `npm run verify:jp` checks live sources without changing
the published snapshot and fails if any source is unavailable. Both write the
ignored `japan-source-check.json` diagnostic artifact.

| Source | Scope                                                                            | Interpretation                                                                                                                                  |
| ------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| MUFG   | Purchase/refinance; variable, initial fixed 3/10/20 years, full-term fixed bands | Applied rates and separately published reference rates. Original eligibility, fees and post-fixed reset terms accompany each observation.       |
| SMBC   | WEB purchase/relocation and refinance; variable, initial fixed, full-term fixed  | Standard schedule under the guarantee-fee-in-rate method. Individual discounts are not collected; these are **not comparable headline offers**. |
| JHF Flat 35 | Flat 20, 35 and 50 purchase tiers and the published refinance tiers | Most-frequent rates across participating lenders, including Shin-Kiko Danshin. |
| au Jibun Bank | Variable purchase (up to 80% LTV) and refinance | Applied rate and benchmark from the official monthly table, before optional bundle discounts. The published conditions include the fee and any surcharges for higher LTV or a longer term. |
| DOCOMO SMTB Net Bank (formerly SBI Sumishin Net Bank) | Variable purchase and refinance by LTV tier, full-period discount plan, consultation through a bank agent | Published minimum applied rate and separate benchmark. Underwriting, insurance and longer-term surcharges accompany the observation. |

The [consultation rate page](https://www.netbk.co.jp/contents/lineup/home-loan/real/kinri/) binds each purpose and LTV band to the bank’s public rate, benchmark and publication-date files. The collector reads those fields as data and checks the benchmark plus discount against each applied rate. Coverage follows the current table at drawdown. The former WEB course closed to new applications on 30 October 2026. The bank’s [7 December notice](https://www.netbk.co.jp/contents/company/info/2026/1207_003047.html) gives conditional January illustrations separately from the December schedule.

Japan bank rates runs daily at **01:43 UTC / 09:43 Singapore / 10:43 Japan**,
20 minutes after the existing Singapore schedule. GitHub schedules may be delayed.
The workflows share a concurrency group to avoid overlapping snapshot pushes.
Each country can succeed independently. PR runs only verify; scheduled/manual runs
on main validate, build and commit the Japan feed, triggering the existing Pages
integration. No additional service, credentials or paid infrastructure is required.

Parsers decode MUFG, au Jibun and DOCOMO SMTB as UTF-8, SMBC as Shift-JIS and JHF as EUC-JP. Missing/ambiguous rows, changed
headings, conflicting/future publication months and regressed months fail closed.
Successful collection replaces that source's entire validated table;
failure retains its previous data and **observation timestamp**. Total failure
leaves the published file untouched, fails the workflow, and retains diagnostics
as an artifact. Partial failure publishes explicit per-source error status.
Publication-month expiry uses Japan time; a successful HTTP read of an old month
never makes that month current. Observations over 48 hours old show an overdue label.

The browser fetches only the same-origin JP snapshot, with a schema-validated
bundled fallback if offline/invalid. It does not scrape banks from the visitor's
browser or mix SG data/cache with JP data. The calculator starts from the current
JHF Flat 35 purchase observation for 21–35 years and up to 90% LTV. An absent or
overdue reference gives a labelled illustrative 2% assumption. Users can edit the rate
or take a published rate from a card or table. The repayment illustration holds the
chosen rate constant and identifies the source and publication month of a selected rate.

Fixtures under `tests/fixtures/japan/` include the original November MUFG and SMBC
observations, the JHF schedule and reduced December variable-rate fixtures for au Jibun and DOCOMO SMTB.
The initial snapshot was generated by the actual collector, not search snippets.

### Historical editorial loading

News remains authored in `content/insights/` and `content/promotions/`. Builds generate SG/JP category pages (20 reports each), bounded home summaries and separately fetched article JSON. Historical slugs and correction chains remain readable; bodies use a 5-entry / 512 KiB LRU cache instead of entering the application bundle. No database or manual index is required.

See [editorial loading architecture and validation](docs/editorial-loading.md). Run `npm run test:editorial:ui` for the isolated 1,000-report production-build benchmark and Chromium checks; its fixture content is never published.
