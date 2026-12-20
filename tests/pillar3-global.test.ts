import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MARKET_CODES, markets } from '../src/lib/markets';
import {
  FUTURE_MARKET_CANDIDATES,
  getMarketSpec,
  listMarketSpecs,
  MarketSpecSchema,
} from '../src/lib/market-spec';
import { scaffoldSource, ScaffoldOptionsSchema } from '../scripts/new-source';
import { SoraBenchmarkSchema } from '../src/lib/benchmarks';
import { JpBenchmarkSchema } from '../src/lib/japan-benchmarks';
import { JpFeedSchema } from '../src/lib/japan-rates';
import { FeedSchema } from '../src/lib/schema';
import {
  buildCrossMarketComparison,
  summarizeJpMacro,
  summarizeSgMacro,
} from '../src/lib/macro-explorer';
import { CommunityLedgerSchema } from '../src/lib/community-submissions';

describe('Unified MarketSpec plugin contract', () => {
  it('defines a validated MarketSpec for every market in config/markets.json', () => {
    const specs = listMarketSpecs();
    expect(specs.map((s) => s.code)).toEqual([...MARKET_CODES]);
    for (const cfg of markets) {
      const spec = getMarketSpec(cfg.code);
      expect(MarketSpecSchema.parse(spec).currency).toBe(cfg.currency);
      expect(spec.timeZone).toBe(cfg.timeZone);
      expect(spec.benchmarks.length).toBeGreaterThan(0);
      expect(spec.capabilities.calculators.length).toBeGreaterThan(0);
    }
    expect(FUTURE_MARKET_CANDIDATES.map((c) => c.code)).toEqual(['MY', 'HK', 'AU', 'UK', 'US']);
  });
});

describe('npm run new:source scaffolder', () => {
  it('rejects malformed identifiers and credential-bearing URLs', () => {
    const options = {
      market: 'JP',
      id: 'jp-test',
      name: "O'Brien Bank",
      url: 'https://example.org/rates',
    };
    for (const id of ['jp--test', 'jp-test-', '-test'])
      expect(ScaffoldOptionsSchema.safeParse({ ...options, id }).success).toBe(false);
    for (const url of ['https://user@example.org/', 'https://', 'invalid'])
      expect(ScaffoldOptionsSchema.safeParse({ ...options, url }).success).toBe(false);
  });

  it('scaffolds parser, fixture, and fail-closed test files and refuses accidental overwrites', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ratepro-scaffold-'));
    try {
      const res = scaffoldSource({
        market: 'MY',
        id: 'my-maybank',
        name: 'Maybank Malaysia',
        url: 'https://www.maybank2u.com.my/home-loans',
        outDir: dir,
        force: false,
      });
      expect(res.exportName).toBe('parseMyMaybank');
      expect(res.files).toHaveLength(3);
      for (const rel of res.files) {
        expect(existsSync(join(dir, rel))).toBe(true);
      }
      const parserText = readFileSync(join(dir, 'scripts/sources/my/my-maybank.ts'), 'utf8');
      expect(parserText).toContain('export function parseMyMaybank');
      expect(parserText).toContain('fail closed');

      // Refuses overwrite without --force
      expect(() =>
        scaffoldSource({
          market: 'MY',
          id: 'my-maybank',
          name: 'Maybank Malaysia',
          url: 'https://www.maybank2u.com.my/home-loans',
          outDir: dir,
          force: false,
        }),
      ).toThrow(/Refusing to overwrite/);

      // Rejects insecure HTTP URLs and bad IDs
      expect(() =>
        scaffoldSource({
          market: 'MY',
          id: 'BAD ID',
          name: 'Test',
          url: 'https://example.com',
          outDir: dir,
          force: false,
        }),
      ).toThrow();
      expect(() =>
        scaffoldSource({
          market: 'MY',
          id: 'my-test',
          name: 'Test',
          url: 'http://insecure.example.com',
          outDir: dir,
          force: false,
        }),
      ).toThrow(/https:\/\//);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Cross-Market Macro Explorer summaries', () => {
  it('excludes retained, stale, expired and upcoming quotes from snapshot ranges and gaps', () => {
    const sora = SoraBenchmarkSchema.parse(
      JSON.parse(readFileSync('public/data/benchmarks/v1/SG/sora.json', 'utf8')),
    );
    const sgFeed = FeedSchema.parse(JSON.parse(readFileSync('public/data/rates.json', 'utf8')));
    const jpBench = JpBenchmarkSchema.parse(
      JSON.parse(readFileSync('public/data/benchmarks/v1/JP/benchmarks.json', 'utf8')),
    );
    const jpFeed = JpFeedSchema.parse(
      JSON.parse(readFileSync('public/data/rates-jp.json', 'utf8')),
    );
    const hdbFeed = FeedSchema.parse(JSON.parse(readFileSync('tests/fixtures/feed.json', 'utf8')));
    expect(summarizeSgMacro(sora, hdbFeed).hdbConcessionary).toBeNull();
    const recovered = {
      ...hdbFeed,
      sources: hdbFeed.sources.map((s) => ({ ...s, status: 'ok' as const })),
    };
    expect(summarizeSgMacro(sora, recovered).hdbConcessionary).toBe(2.6);
    const source = sgFeed.offers.find((o) => o.kind === 'Fixed')!;
    const fixed = {
      ...source,
      observedAt: sgFeed.generatedAt,
      effectiveFrom: undefined,
      effectiveUntil: undefined,
    };
    const control = {
      ...sgFeed,
      offers: [fixed],
      sources: sgFeed.sources.map((s) => ({ ...s, status: 'ok' as const })),
    };
    const sg = summarizeSgMacro(sora, control);
    expect(sg.fixedBankBand).toEqual({
      min: fixed.stages[0].rate,
      max: fixed.stages[0].rate,
      count: 1,
    });
    for (const offer of [
      { ...fixed, observedAt: '2000-01-01T00:00:00Z' },
      { ...fixed, effectiveUntil: '2000-01-01' },
      { ...fixed, effectiveFrom: '2099-01-01' },
    ]) {
      expect(summarizeSgMacro(sora, { ...control, offers: [offer] }).fixedBankBand).toBeNull();
    }
    const failed = summarizeSgMacro(sora, {
      ...control,
      sources: control.sources.map((s) => ({ ...s, status: 'error' })),
    });
    expect(failed.fixedBankBand).toBeNull();
    expect(failed.excludedCount).toBe(1);
    const jp = summarizeJpMacro(jpBench, {
      ...jpFeed,
      sources: jpFeed.sources.map((s) => ({ ...s, status: 'error' })),
    });
    expect(jp.excludedCount).toBe(jpFeed.observations.length);
    expect(jp.flat35Ltv90).toBeNull();
    expect(jp.appliedVariableBand).toBeNull();
    expect(buildCrossMarketComparison(sg, jp).gaps.sgFixedMinMinusJpFlat35Bps).toBeNull();
  });

  it('computes honest SG vs JP benchmarks and ranges from live snapshots without blending bases', () => {
    const sora = SoraBenchmarkSchema.parse(
      JSON.parse(readFileSync('public/data/benchmarks/v1/SG/sora.json', 'utf8')),
    );
    const sgFeed = FeedSchema.parse(JSON.parse(readFileSync('public/data/rates.json', 'utf8')));
    const jpBench = JpBenchmarkSchema.parse(
      JSON.parse(readFileSync('public/data/benchmarks/v1/JP/benchmarks.json', 'utf8')),
    );
    const jpFeed = JpFeedSchema.parse(
      JSON.parse(readFileSync('public/data/rates-jp.json', 'utf8')),
    );

    const sg = summarizeSgMacro(sora, sgFeed);
    const jp = summarizeJpMacro(jpBench, jpFeed);
    const cross = buildCrossMarketComparison(sg, jp);

    expect(sg.sora3m).toBeGreaterThan(0);
    expect(new Set(sgFeed.offers.map((o) => o.bank)).size).toBeGreaterThanOrEqual(6);
    expect(sg.excludedCount + sg.packageCount).toBe(sgFeed.offers.length);
    expect(sg.institutionCount).toBeGreaterThan(0);
    // Collection failures on unrelated days must not break daily publication.
    const eligible = sgFeed.offers.filter(
      (o) =>
        sgFeed.sources.some((s) => s.sourceId === o.sourceId && s.status === 'ok') &&
        Date.parse(o.observedAt) <= Date.parse(sgFeed.generatedAt) &&
        Date.parse(sgFeed.generatedAt) - Date.parse(o.observedAt) <= 7 * 86400000 &&
        (!o.effectiveFrom || o.effectiveFrom <= sg.asOf) &&
        (!o.effectiveUntil || o.effectiveUntil >= sg.asOf),
    );
    expect(sg.institutionCount).toEqual(new Set(eligible.map((o) => o.bank)).size);
    expect(sg.packageCount).toBe(eligible.length);
    expect(sg.fixedBankBand?.count ?? 0).toBe(
      eligible.filter((o) => o.kind === 'Fixed' && o.stages[0].rate !== null).length,
    );
    expect(sg.soraSpreadBand?.count ?? 0).toBe(
      eligible.filter((o) => o.kind === 'Floating' && o.stages[0].benchmark?.name === 'SORA')
        .length,
    );
    expect(sg.hdbConcessionary).toBe(
      eligible.find((o) => o.bank === 'HDB')?.stages[0].rate ?? null,
    );

    expect(jp.bojShortTermPrime).toBeGreaterThan(0);
    expect(jp.jgb10y).toBeGreaterThan(0);
    expect(jp.institutionCount + jp.excludedCount).toBe(jpFeed.observations.length);
    const sampleJp = JpFeedSchema.parse(
      JSON.parse(readFileSync('tests/fixtures/open-data/rates-jp.json', 'utf8')),
    );
    const known = summarizeJpMacro(jpBench, sampleJp);
    expect(known.appliedVariableBand).not.toBeNull();
    expect(known.flat35Ltv90).toBeGreaterThan(0);
    expect(known.standardVariableBand).not.toBeNull();
    const jhf = jpFeed.sources.find((s) => s.sourceId === 'jp-flat35');
    if (jhf?.status !== 'ok') expect(jp.flat35Ltv90).toBeNull();

    expect(cross.chartRows.some((r) => r.market === 'SG')).toBe(true);
    expect(cross.chartRows.some((r) => r.market === 'JP')).toBe(true);
    expect(cross.chartMaxPct).toBeGreaterThan(Math.max(sg.sora3m, jp.jgb10y));
    expect(cross.gaps.sora3mMinusJgb10yBps).toBe(Math.round((sg.sora3m - jp.jgb10y) * 100));
  });
});

describe('Community publication boundary', () => {
  it('validates the committed v2 ledger and keeps the public upload form retired', () => {
    const raw = JSON.parse(readFileSync('config/community-submissions.json', 'utf8'));
    expect(CommunityLedgerSchema.parse(raw).version).toBe(2);
    expect(existsSync('.github/ISSUE_TEMPLATE/community-rate-submission.yml')).toBe(false);
  });
});
