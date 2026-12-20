import { z } from 'zod';
import { MARKET_CODES, marketInfo, type MarketCode } from './markets';

export const BenchmarkAnchorSpecSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    label: z.string().min(1).max(120),
    publisher: z.string().min(1).max(120),
    role: z.string().min(1).max(200),
    officialUrl: z.url(),
  })
  .strict();

export const MarketSpecSchema = z
  .object({
    code: z.enum(MARKET_CODES),
    name: z.string().min(1).max(80),
    nativeName: z.string().min(1).max(80),
    currency: z.string().regex(/^[A-Z]{3}$/),
    locale: z.string().min(2).max(20),
    timeZone: z.string().min(3).max(60),
    timeZoneLabel: z.string().min(2).max(10),
    languages: z.array(z.string().min(2).max(10)).min(1),
    coverageSummary: z.string().min(1).max(240),
    endpoints: z
      .object({
        rates: z.string().startsWith('/data/'),
        benchmarks: z.string().startsWith('/data/'),
        analyticsIndex: z.string().startsWith('/data/analytics/'),
        openRatesCsv: z.string().startsWith('/data/open/'),
        openRatesJson: z.string().startsWith('/data/open/'),
        openHistoryCsv: z.string().startsWith('/data/open/'),
        atomFeed: z.string().startsWith('/data/open/'),
        health: z.string().startsWith('/data/open/'),
      })
      .strict(),
    benchmarks: z.array(BenchmarkAnchorSpecSchema).min(1),
    capabilities: z
      .object({
        illustrativeBenchmarkStress: z.boolean(),
        monthlyRateDayDiff: z.boolean(),
        bilingualUi: z.boolean(),
        calculators: z.array(z.string().min(1)).min(1),
      })
      .strict(),
    quoteOnlyInstitutions: z.array(z.string().min(1)),
  })
  .strict();

export type BenchmarkAnchorSpec = z.infer<typeof BenchmarkAnchorSpecSchema>;
export type MarketSpec = z.infer<typeof MarketSpecSchema>;

export const MARKET_SPECS: Record<MarketCode, MarketSpec> = {
  SG: MarketSpecSchema.parse({
    code: 'SG',
    name: marketInfo('SG').name,
    nativeName: marketInfo('SG').nativeName,
    currency: marketInfo('SG').currency,
    locale: marketInfo('SG').locale,
    timeZone: marketInfo('SG').timeZone,
    timeZoneLabel: marketInfo('SG').timeZoneLabel,
    languages: ['en'],
    coverageSummary: marketInfo('SG').coverage,
    endpoints: {
      rates: '/data/rates.json',
      benchmarks: '/data/benchmarks/v1/SG/sora.json',
      analyticsIndex: '/data/analytics/v1/SG/index.json',
      openRatesCsv: '/data/open/v1/sg-rates.csv',
      openRatesJson: '/data/open/v1/sg-rates.json',
      openHistoryCsv: '/data/open/v1/sg-history.csv',
      atomFeed: '/data/open/v1/feeds/sg-changes.xml',
      health: '/data/open/v1/health.json',
    },
    benchmarks: [
      {
        id: 'mas-sora-1m',
        label: 'MAS 1M Compounded SORA',
        publisher: 'Monetary Authority of Singapore (MAS)',
        role: 'Short-reset floating mortgage reference index',
        officialUrl: 'https://eservices.mas.gov.sg/Statistics/dir/DomesticInterestRates.aspx',
      },
      {
        id: 'mas-sora-3m',
        label: 'MAS 3M Compounded SORA',
        publisher: 'Monetary Authority of Singapore (MAS)',
        role: 'Primary Singapore floating mortgage benchmark',
        officialUrl: 'https://eservices.mas.gov.sg/Statistics/dir/DomesticInterestRates.aspx',
      },
    ],
    capabilities: {
      illustrativeBenchmarkStress: true,
      monthlyRateDayDiff: false,
      bilingualUi: false,
      calculators: [
        'Constant-rate repayment',
        'Multi-stage refinance & reprice break-even',
        'BUC progressive payment (NPS)',
        'MAS TDSR (55%) / MSR (30%) & CPF OA check',
      ],
    },
    quoteOnlyInstitutions: ['OCBC', 'HSBC Singapore', 'UOB Fixed Packages', 'CIMB Singapore'],
  }),
  JP: MarketSpecSchema.parse({
    code: 'JP',
    name: marketInfo('JP').name,
    nativeName: marketInfo('JP').nativeName,
    currency: marketInfo('JP').currency,
    locale: marketInfo('JP').locale,
    timeZone: marketInfo('JP').timeZone,
    timeZoneLabel: marketInfo('JP').timeZoneLabel,
    languages: ['en', 'ja'],
    coverageSummary: marketInfo('JP').coverage,
    endpoints: {
      rates: '/data/rates-jp.json',
      benchmarks: '/data/benchmarks/v1/JP/benchmarks.json',
      analyticsIndex: '/data/analytics/v1/JP/index.json',
      openRatesCsv: '/data/open/v1/jp-rates.csv',
      openRatesJson: '/data/open/v1/jp-rates.json',
      openHistoryCsv: '/data/open/v1/jp-history.csv',
      atomFeed: '/data/open/v1/feeds/jp-changes.xml',
      health: '/data/open/v1/health.json',
    },
    benchmarks: [
      {
        id: 'boj-short-prime',
        label: 'BOJ Short-Term Prime Rate',
        publisher: 'Bank of Japan (BOJ)',
        role: 'Primary variable mortgage base-rate anchor (短期プライムレート)',
        officialUrl: 'https://www.boj.or.jp/en/statistics/dl/loan/prime/prime.htm',
      },
      {
        id: 'mof-jgb-10y',
        label: 'MOF 10-Year JGB Yield',
        publisher: 'Ministry of Finance Japan (MOF)',
        role: 'Long-term fixed & Flat 35 funding reference',
        officialUrl: 'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/jgbcme.csv',
      },
    ],
    capabilities: {
      illustrativeBenchmarkStress: false,
      monthlyRateDayDiff: true,
      bilingualUi: true,
      calculators: [
        'Constant-rate repayment',
        'Upfront fee (2.2%) vs. guarantee add-on (+0.2%) & step-up cliff',
        '5-Year / 125% Rule & unpaid interest (未払利息) stress tester',
        'Housing loan tax deduction (住宅ローン控除 0.7%) estimator',
      ],
    },
    quoteOnlyInstitutions: [
      'Mizuho Bank',
      'Resona Bank',
      'Sony Bank',
      'PayPay Bank',
      'Rakuten Bank',
    ],
  }),
};

export function getMarketSpec(code: MarketCode): MarketSpec {
  return MARKET_SPECS[code];
}

export function listMarketSpecs(): MarketSpec[] {
  return MARKET_CODES.map((code) => MARKET_SPECS[code]);
}

export interface FutureMarketCandidate {
  code: string;
  name: string;
  currency: string;
  primaryBenchmark: string;
  uniqueRules: string;
  status: 'proposed';
}

export const FUTURE_MARKET_CANDIDATES: readonly FutureMarketCandidate[] = [
  {
    code: 'MY',
    name: 'Malaysia',
    currency: 'MYR',
    primaryBenchmark: 'BNM OPR / Standardised Base Rate (SBR)',
    uniqueRules: 'SBR + spread disclosure, MRTA/MLTA comparison, lock-in clawback',
    status: 'proposed',
  },
  {
    code: 'HK',
    name: 'Hong Kong',
    currency: 'HKD',
    primaryBenchmark: '1M HIBOR + Prime Rate (P) Cap',
    uniqueRules: 'H-plan cap rate (P − x%), Mortgage Insurance Programme (MIP) LTV tiers',
    status: 'proposed',
  },
  {
    code: 'AU',
    name: 'Australia',
    currency: 'AUD',
    primaryBenchmark: 'RBA Cash Rate Target',
    uniqueRules: 'Statutory Comparison Rate, LVR bands, 100% offset account savings',
    status: 'proposed',
  },
  {
    code: 'UK',
    name: 'United Kingdom',
    currency: 'GBP',
    primaryBenchmark: 'Bank of England Bank Rate & SONIA swaps',
    uniqueRules: 'LTV tiers (60%–95%), product fee vs. rate break-even, SVR revert cliff',
    status: 'proposed',
  },
  {
    code: 'US',
    name: 'United States',
    currency: 'USD',
    primaryBenchmark: '10Y US Treasury & Freddie Mac PMMS',
    uniqueRules: '30Y/15Y fixed, discount points break-even, APR vs. note rate, PMI',
    status: 'proposed',
  },
];
