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
import { scaffoldSource } from '../scripts/new-source';
import { SoraBenchmarkSchema } from '../src/lib/benchmarks';
import { JpBenchmarkSchema } from '../src/lib/japan-benchmarks';
import { JpFeedSchema } from '../src/lib/japan-rates';
import { FeedSchema } from '../src/lib/schema';
import {
  buildCrossMarketComparison,
  summarizeJpMacro,
  summarizeSgMacro,
} from '../src/lib/macro-explorer';
import {
  CommunityLedgerSchema,
  CommunitySubmissionSchema,
  communityIssueFormUrl,
  containsPii,
} from '../src/lib/community-submissions';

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
    expect(sg.institutionCount).toBeGreaterThanOrEqual(6);
    expect(sg.fixedBankBand).not.toBeNull();
    expect(sg.soraSpreadBand).not.toBeNull();
    expect(sg.hdbConcessionary).toBe(2.6);

    expect(jp.bojShortTermPrime).toBeGreaterThan(0);
    expect(jp.jgb10y).toBeGreaterThan(0);
    expect(jp.institutionCount).toBe(jpFeed.observations.length);
    expect(jp.appliedVariableBand).not.toBeNull();
    expect(jp.flat35Ltv90).toBeGreaterThan(0);

    expect(cross.chartRows.some((r) => r.market === 'SG')).toBe(true);
    expect(cross.chartRows.some((r) => r.market === 'JP')).toBe(true);
    expect(cross.chartMaxPct).toBeGreaterThan(Math.max(sg.sora3m, jp.jgb10y));
    expect(cross.gaps.sora3mMinusJgb10yBps).toBe(Math.round((sg.sora3m - jp.jgb10y) * 100));
  });
});

describe('Community-verified quote submissions schema & PII guard', () => {
  it('validates the committed content/community/submissions.json ledger', () => {
    const raw = JSON.parse(readFileSync('content/community/submissions.json', 'utf8'));
    const parsed = CommunityLedgerSchema.parse(raw);
    expect(parsed.version).toBe(1);
    expect(communityIssueFormUrl('SG')).toContain('community-rate-submission.yml');
  });

  it('accepts valid community-verified entries and rejects collector spoofing or PII', () => {
    const valid = {
      id: 'sg-ocbc-2026-12-fixed-2y',
      market: 'SG' as const,
      method: 'community-verified' as const,
      bank: 'OCBC',
      propertyType: 'Completed Private Condo',
      purpose: 'Refinance' as const,
      loanAmountBucket: 'S$500k–S$1M',
      quotedDate: '2026-12-10',
      rateStructure: 'Fixed' as const,
      rateSummary: 'Yr 1–2: 2.35% fixed; Yr 3+: 3M SORA + 0.75%',
      lockInMonths: 24,
      subsidyOrCashback: 'S$2,000 legal subsidy (3y clawback)',
      redactedEvidenceRef: 'https://github.com/jasonjiang8866/ratepro/issues/99',
      reviewerHandle: '@jasonjiang8866',
      reviewedAt: '2026-12-10T10:00:00Z',
      caveats: 'Illustrative borrower Letter of Offer; Premier tier not required.',
    };
    expect(CommunitySubmissionSchema.parse(valid).method).toBe('community-verified');

    // Must never allow spoofing official collector method
    expect(() => CommunitySubmissionSchema.parse({ ...valid, method: 'collector' })).toThrow();

    // Must block personal emails, NRIC/FIN, and phone numbers
    expect(containsPii('contact john.doe@example.com')).toBe(true);
    expect(containsPii('NRIC S1234567A')).toBe(true);
    expect(containsPii('call +65 9123 4567')).toBe(true);
    expect(() =>
      CommunitySubmissionSchema.parse({
        ...valid,
        caveats: 'Email banker@bank.com for details',
      }),
    ).toThrow(/personal contact/);
  });
});
