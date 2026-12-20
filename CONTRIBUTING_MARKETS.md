# Contributing Sources & New Markets to RatePro

RatePro is a **zero-backend, Git-versioned, provenance-first open data platform** for home loan rates worldwide. Every official rate shown in the UI and exported under `/data/open/v1/` traces back to an official publication, an immutable observation timestamp, and a fail-closed parser verified by saved fixtures.

---

## Non-Negotiable Provenance Rules

Before opening a pull request, make sure your source or market follows all five rules:

1. **Never guess or interpolate rates.** If a lender only publishes a spread (for example, `3M SORA + 0.65%`) or hides fixed rates behind a banker quote form, record `rate: null` / spread-only metadata — never invent an all-in percentage.
2. **Separate bank schedules from macro benchmarks.** Official reference indices (MAS SORA, BOJ Prime, MOF JGB, BNM OPR/SBR, HIBOR, RBA Cash Rate) live in `public/data/benchmarks/v1/<MARKET>/` with their own fixing date and SHA-256 hash. Never silently overwrite published bank spreads with live fixings.
3. **Fail closed on layout changes.** Parsers must assert expected headings, units, currency, and sane bounds (`0%–30%`), and throw an explicit error when the upstream page changes rather than emitting partial or zeroed numbers.
4. **Preserve historical timestamps & immutable history.** Never bump `observedAt` when a fetch fails; retain the previous verified observation and record the failure in `public/data/history/v1/<MARKET>/attempt/`.
5. **Strict market isolation.** Each market has its own snapshot, history ledger, Open Data exports, and editorial articles. Cross-market comparisons belong exclusively in the explicit Cross-Market Macro Explorer (`#/macro`).

---

## Quick Start: Scaffold a New Bank Source

Use the built-in scaffolder to generate a fail-closed parser stub, fixture file, and Vitest test suite:

```bash
npm run new:source -- \
  --market JP \
  --id jp-sony-bank \
  --name "Sony Bank" \
  --url "https://moneykit.net/visitor/hl/hl03.html"
```

This creates:

- `scripts/sources/<market>/<id>.ts` — fail-closed parser template with provenance metadata
- `tests/fixtures/<market>/<id>.html` — replace with a verbatim saved capture from the official bank URL
- `tests/<id>.test.ts` — unit test covering fixture parsing and fail-closed tampering checks

### Wiring a New Source into an Existing Market (`SG` or `JP`)

1. Replace the placeholder fixture with a real verbatim capture of the official rate page (never execute downloaded JavaScript; parse static HTML/CSV/JSON payloads safely).
2. Implement the parser and register the source metadata in:
   - **Singapore:** `src/lib/schema.ts` + `scripts/collect.ts`
   - **Japan:** `src/lib/japan-rates.ts` + `scripts/collect-japan.ts`
3. Run verification locally:
   ```bash
   npm run build
   npm test
   npm run history:validate
   ```
4. Open a PR with the parser, fixture, unit tests, and a clear note on rate basis (`applied-rate`, `standard-rate`, `published-rate`, `sora-spread`, or `most-frequent-rate`).

---

## Adding a New Country / Market (Market #3+)

RatePro defines every active market through the unified **`MarketSpec`** contract in `src/lib/market-spec.ts` backed by `config/markets.json`.

### Step-by-Step Checklist for a New Market (e.g. `MY`, `HK`, `AU`, `UK`, `US`)

1. **Register the Market Contract:**
   - Add the country entry to `config/markets.json` (`code`, `name`, `nativeName`, `currency`, `locale`, `timeZone`, `timeZoneLabel`, `coverage`).
   - Add the market code to `MARKET_CODES` in `src/lib/markets.ts`.
   - Define the typed `MarketSpec` entry in `src/lib/market-spec.ts` (official benchmark anchors, static endpoints, supported calculators, and quote-only institutions).
2. **Collect an Official Benchmark Feed First:**
   - Add a verified collector under `scripts/` writing to `public/data/benchmarks/v1/<CODE>/benchmarks.json` with a SHA-256 hash and date-regression guard.
   - Priority benchmarks by candidate market:
     - **Malaysia (`MY`):** BNM OPR & Standardised Base Rate (SBR)
     - **Hong Kong (`HK`):** HKAB 1M HIBOR & Prime Rate (P)
     - **Australia (`AU`):** RBA Cash Rate Target
     - **United Kingdom (`UK`):** Bank of England Bank Rate
     - **United States (`US`):** US Treasury 10Y / Freddie Mac PMMS
3. **Add 2–3 Official Lender Parsers:**
   - Scaffold each lender with `npm run new:source` and commit real saved fixtures + fail-closed tests.
   - Write snapshots to `public/data/rates-<code-lower>.json` and ingest them into `public/data/history/v1/<CODE>/`.
4. **Extend Open Data & Macro Explorer:**
   - Export `<code-lower>-rates.csv`, `<code-lower>-rates.json`, `<code-lower>-history.csv`, and an Atom change feed in `scripts/build-open-data.ts`.
   - Add a summary adapter in `src/lib/macro-explorer.ts` so the new market automatically appears in `#/macro`.
5. **Add a GitHub Actions Verification Workflow:**
   - Verify live source parsing (`--check`) on PRs and schedule daily snapshots with `history:ingest`, `history:build`, and `history:validate`.

---

## Community Submissions for Quote-Only Banks

**Intake is closed.** RatePro has no private receiver. Never put quotes, contact details,
documents, screenshots, PDFs or evidence links in issues, comments, pull requests or commits.
[GitHub uploads attachments immediately](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files).
A local check or a later CI failure cannot prevent that exposure. If anything sensitive
appears publicly, do not copy it, quote it or fetch attachments. Request removal through
the hosting platform. Never import it into the ledger.

### Local rehearsal

Use synthetic values only. Run the following from the repository root after `npm ci`.
The command reads one JSON object from stdin. It reports validity without writing,
submitting, approving or echoing the input.

```sh
npm run check:community -- --draft <<'JSON'
{
  "market": "SG",
  "bank": "OCBC",
  "propertyType": "Private",
  "purpose": "Refinance",
  "loanAmountBucket": "S$500k–S$1M",
  "quotedMonth": "2025-01",
  "rateStructure": "3M SORA spread",
  "ratePct": 0.75,
  "lockInMonths": 24
}
JSON
```

Use the exact [market choices](src/lib/community-submissions.ts), [bands](src/lib/community-bands.ts) and a
[quote-only lender](src/lib/market-spec.ts) for that market. A band includes its lower
bound and excludes its upper bound. Supply the initial annual percentage or the spread
alone for a SORA quote. Use up to three decimal places and an integer lock-in in months
or `null` if unknown. Use plain UTF-8 JSON with unique keys and numbers as written by
`JSON.stringify`. Exact amounts, day-level quote dates, free text, URLs and extra fields
are rejected. Phone and ID checks are secondary safeguards.

### Maintainer review

1. Keep real intake closed until a restricted, consent-based channel with deletion controls
   exists. Accept only the structured draft there. Never request or retain borrower documents.
   Revalidate locally outside the checkout. Reject unsupported terms, unclear provenance or
   any combination that could identify someone.
2. Independently confirm the terms with the lender without sharing borrower information.
   Confirm permission to publish the specific summary, including its persistence in public Git
   history. Discard failed or withdrawn drafts. Never store a queue of pending records in Git.
3. Only a maintainer may create a record. Wrap the unchanged draft as `quote`, assign a unique
   sequential `id` such as `cq-000001` unrelated to any account, and set `method` to
   `community-verified`. The `review` object requires `status` of `approved`, `reviewer` of
   `ratepro-maintainer`, an ISO day in `reviewedOn`, and true values for `termsConfirmed`,
   `privacyChecked` and `publicationConsent`. Check one record locally with
   `npm run check:community -- --review < /path/outside/checkout/record.json`. Delete
   temporary copies once the review is complete.
4. Inspect the exact public diff before any push. Only approved summaries belong in
   `config/community-submissions.json` (v2). Run `npm run check:community`, `npm test`,
   `npm run history:validate`, `npm run build` and `npm run test:ui`. Review the final
   diff independently through the repository's maintainer review process. The role and
   flags cannot authenticate a reviewer or establish consent on their own. Recheck
   any changed terms. A receipt can be traced through the ledger's Git history.

The original v1 ledger was empty. Never migrate unreviewed entries. Restart the dev server
after a ledger change. Only the display fields are bundled for Sources. Keep this data out
of official collectors, rate feeds, comparisons, benchmarks, history and Open Data exports.
