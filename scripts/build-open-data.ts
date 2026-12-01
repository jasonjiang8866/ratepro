import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SoraBenchmarkSchema } from '../src/lib/benchmarks';
import { AnalyticsIndexSchema } from '../src/lib/history';
import { JpFeedSchema } from '../src/lib/japan-rates';
import {
  CHANGE_HEADERS,
  JP_RATE_HEADERS,
  OpenDataManifestSchema,
  SG_RATE_HEADERS,
  SG_SORA_HEADERS,
  SITE_URL,
  buildAtomFeed,
  buildChangeRows,
  buildJpRateRows,
  buildLlmsTxt,
  buildSgRateRows,
  buildSgSoraRows,
  toCsv,
  type OpenDataManifest,
  type OpenDataset,
} from '../src/lib/open-data';
import { FeedSchema } from '../src/lib/schema';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export type OpenDataBuildResult = {
  manifest: OpenDataManifest;
  files: Record<string, string>;
};

export function generateOpenDataBundle(inputs: {
  sgFeed: unknown;
  sgSora: unknown;
  jpFeed: unknown;
  sgAnalytics: unknown;
  jpAnalytics: unknown;
  siteUrl?: string;
}): OpenDataBuildResult {
  const siteUrl = inputs.siteUrl ?? SITE_URL;
  const sgFeed = FeedSchema.parse(inputs.sgFeed);
  const sgSora = SoraBenchmarkSchema.parse(inputs.sgSora);
  const jpFeed = JpFeedSchema.parse(inputs.jpFeed);
  const sgAnalytics = AnalyticsIndexSchema.parse(inputs.sgAnalytics);
  const jpAnalytics = AnalyticsIndexSchema.parse(inputs.jpAnalytics);

  if (sgAnalytics.market !== 'SG' || jpAnalytics.market !== 'JP') {
    throw new Error('Analytics market mismatch when generating Open Data exports');
  }

  const sgRateRows = buildSgRateRows(sgFeed);
  const sgSoraRows = buildSgSoraRows(sgSora);
  const jpRateRows = buildJpRateRows(jpFeed);
  const sgChangeRows = buildChangeRows(sgAnalytics);
  const jpChangeRows = buildChangeRows(jpAnalytics);

  const files: Record<string, string> = {};
  const datasets: OpenDataset[] = [];

  const register = (meta: Omit<OpenDataset, 'bytes' | 'sha256'>, content: string) => {
    const rel = meta.path.replace(/^\//, '');
    files[rel] = content;
    datasets.push({
      ...meta,
      bytes: Buffer.byteLength(content, 'utf8'),
      sha256: sha256(content),
    });
  };

  const sgRatesCsv = toCsv(SG_RATE_HEADERS, sgRateRows);
  register(
    {
      id: 'sg-rates-csv',
      market: 'SG',
      format: 'csv',
      title: 'Singapore published home loan rates (CSV)',
      description:
        'Flat table of validated Singapore bank and HDB observations. SORA spread-only packages keep initial_rate_pct empty so spreads are never mixed with all-in rates.',
      path: '/data/open/v1/sg-rates.csv',
      rows: sgRateRows.length,
      updatedAt: sgFeed.generatedAt,
    },
    sgRatesCsv,
  );

  const sgRatesJson =
    JSON.stringify(
      {
        schemaVersion: 1,
        market: 'SG',
        currency: 'SGD',
        generatedAt: sgFeed.generatedAt,
        count: sgRateRows.length,
        notes: [
          'SORA spread-only packages leave initial_rate_pct null and report benchmark_tenor + benchmark_spread_pct separately.',
          'Observation timestamps record when RatePro read the source, not when a bank changed pricing.',
        ],
        rows: sgRateRows,
      },
      null,
      2,
    ) + '\n';
  register(
    {
      id: 'sg-rates-json',
      market: 'SG',
      format: 'json',
      title: 'Singapore published home loan rates (JSON)',
      description:
        'Structured JSON export of validated Singapore mortgage packages with full stage summaries, lock-in, loan size, and official evidence URLs.',
      path: '/data/open/v1/sg-rates.json',
      rows: sgRateRows.length,
      updatedAt: sgFeed.generatedAt,
    },
    sgRatesJson,
  );

  const sgSoraCsv = toCsv(SG_SORA_HEADERS, sgSoraRows);
  register(
    {
      id: 'sg-sora-csv',
      market: 'SG',
      format: 'csv',
      title: 'MAS SORA benchmark fixings (CSV)',
      description:
        'Official Monetary Authority of Singapore daily Overnight SORA and 1M/3M/6M Compounded SORA fixings archived from MAS Domestic Interest Rates.',
      path: '/data/open/v1/sg-sora.csv',
      rows: sgSoraRows.length,
      updatedAt: sgSora.observedAt,
    },
    sgSoraCsv,
  );

  const sgSoraJson =
    JSON.stringify(
      {
        schemaVersion: 1,
        market: 'SG',
        source: sgSora.source,
        observedAt: sgSora.observedAt,
        csvSha256: sgSora.csvSha256,
        latest: sgSora.latest,
        count: sgSoraRows.length,
        rows: sgSoraRows,
      },
      null,
      2,
    ) + '\n';
  register(
    {
      id: 'sg-sora-json',
      market: 'SG',
      format: 'json',
      title: 'MAS SORA benchmark fixings (JSON)',
      description:
        'Structured MAS SORA benchmark time series with latest fixing metadata and raw MAS CSV SHA-256 checksum.',
      path: '/data/open/v1/sg-sora.json',
      rows: sgSoraRows.length,
      updatedAt: sgSora.observedAt,
    },
    sgSoraJson,
  );

  const sgChangesCsv = toCsv(CHANGE_HEADERS, sgChangeRows);
  register(
    {
      id: 'sg-changes-csv',
      market: 'SG',
      format: 'csv',
      title: 'Singapore observed rate changes (CSV)',
      description:
        'Recorded rate and spread change events derived from Singapore’s immutable observation ledger.',
      path: '/data/open/v1/sg-changes.csv',
      rows: sgChangeRows.length,
      updatedAt: sgAnalytics.generatedAt,
    },
    sgChangesCsv,
  );

  const sgChangesAtom = buildAtomFeed('SG', sgAnalytics, sgChangeRows, siteUrl);
  register(
    {
      id: 'sg-changes-atom',
      market: 'SG',
      format: 'atom',
      title: 'Singapore rate changes feed (Atom XML)',
      description:
        'Subscribe to observed Singapore mortgage rate and SORA spread changes in any RSS/Atom reader.',
      path: '/data/open/v1/feeds/sg-changes.xml',
      rows: Math.min(sgChangeRows.length, 50),
      updatedAt: sgChangeRows[0]?.observed_at ?? sgAnalytics.generatedAt,
    },
    sgChangesAtom,
  );

  const jpRatesCsv = toCsv(JP_RATE_HEADERS, jpRateRows);
  register(
    {
      id: 'jp-rates-csv',
      market: 'JP',
      format: 'csv',
      title: 'Japan published mortgage rates (CSV)',
      description:
        'Validated MUFG Bank (applied), SMBC (standard before discounts), and JHF Flat 35 (most-frequent with Shin-Kiko Danshin) schedules with explicit rate_basis column.',
      path: '/data/open/v1/jp-rates.csv',
      rows: jpRateRows.length,
      updatedAt: jpFeed.generatedAt,
    },
    jpRatesCsv,
  );

  const jpRatesJson =
    JSON.stringify(
      {
        schemaVersion: 1,
        market: 'JP',
        currency: 'JPY',
        generatedAt: jpFeed.generatedAt,
        count: jpRateRows.length,
        notes: [
          'Do not rank or average rows across different rate_basis values: applied-rate (MUFG), standard-rate (SMBC before discounts), and most-frequent-rate (JHF Flat 35 across lenders).',
          'Publication month (YYYY-MM) is recorded separately from observed_at timestamp.',
        ],
        rows: jpRateRows,
      },
      null,
      2,
    ) + '\n';
  register(
    {
      id: 'jp-rates-json',
      market: 'JP',
      format: 'json',
      title: 'Japan published mortgage rates (JSON)',
      description:
        'Structured JSON export of validated Japan Purchase and Refinance mortgage schedules across MUFG Bank, SMBC, and JHF Flat 35.',
      path: '/data/open/v1/jp-rates.json',
      rows: jpRateRows.length,
      updatedAt: jpFeed.generatedAt,
    },
    jpRatesJson,
  );

  const jpChangesCsv = toCsv(CHANGE_HEADERS, jpChangeRows);
  register(
    {
      id: 'jp-changes-csv',
      market: 'JP',
      format: 'csv',
      title: 'Japan monthly rate-day changes (CSV)',
      description:
        'Observed month-over-month Japan mortgage rate deltas in percentage points and basis points, tagged by institution and rate basis.',
      path: '/data/open/v1/jp-changes.csv',
      rows: jpChangeRows.length,
      updatedAt: jpAnalytics.generatedAt,
    },
    jpChangesCsv,
  );

  const jpChangesAtom = buildAtomFeed('JP', jpAnalytics, jpChangeRows, siteUrl);
  register(
    {
      id: 'jp-changes-atom',
      market: 'JP',
      format: 'atom',
      title: 'Japan rate-day changes feed (Atom XML)',
      description:
        'Subscribe to monthly Japan mortgage rate changes (1st-of-month resets) in any RSS/Atom reader.',
      path: '/data/open/v1/feeds/jp-changes.xml',
      rows: Math.min(jpChangeRows.length, 50),
      updatedAt: jpChangeRows[0]?.observed_at ?? jpAnalytics.generatedAt,
    },
    jpChangesAtom,
  );

  const timestamps = [
    sgFeed.generatedAt,
    sgSora.observedAt,
    jpFeed.generatedAt,
    sgAnalytics.generatedAt,
    jpAnalytics.generatedAt,
  ].sort((a, b) => Date.parse(a) - Date.parse(b));
  const generatedAt = timestamps.at(-1)!;

  const manifest = OpenDataManifestSchema.parse({
    schemaVersion: 1,
    siteUrl,
    generatedAt,
    license:
      'Public factual observations (CC0-1.0 for RatePro compilation; verify product terms with original official institutions)',
    llmsTxt: '/llms.txt',
    methodology: [
      'Markets (SG and JP) are strictly isolated with separate snapshots, schemas, and feeds.',
      'Never average or rank across different pricing bases: Singapore SORA spread-only packages stay separate from fixed rates; Japan MUFG applied rates, SMBC standard rates (before discounts), and JHF Flat 35 most-frequent rates are never mixed.',
      'Observation timestamps (observed_at) record when RatePro read an official source, never an inferred bank repricing date.',
      'Missing or ambiguous bank figures are rejected at collection time rather than guessed or interpolated.',
    ],
    datasets,
  });

  files['data/open/v1/manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';
  files['llms.txt'] = buildLlmsTxt(manifest, sgSora);

  return { manifest, files };
}

export async function writeOpenDataBundle(publicDir = 'public'): Promise<OpenDataManifest> {
  const readJson = async (rel: string) => JSON.parse(await readFile(join(publicDir, rel), 'utf8'));
  const { manifest, files } = generateOpenDataBundle({
    sgFeed: await readJson('data/rates.json'),
    sgSora: await readJson('data/benchmarks/v1/SG/sora.json'),
    jpFeed: await readJson('data/rates-jp.json'),
    sgAnalytics: await readJson('data/analytics/v1/SG/index.json'),
    jpAnalytics: await readJson('data/analytics/v1/JP/index.json'),
  });

  for (const [rel, content] of Object.entries(files)) {
    const dest = join(publicDir, rel);
    await mkdir(dirname(dest), { recursive: true });
    const existing = await readFile(dest, 'utf8').catch(() => null);
    if (existing !== content) {
      await writeFile(dest, content, 'utf8');
    }
  }
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = await writeOpenDataBundle('public');
  console.log(
    JSON.stringify({
      generatedAt: manifest.generatedAt,
      datasets: manifest.datasets.length,
      totalBytes: manifest.datasets.reduce((sum, d) => sum + d.bytes, 0),
    }),
  );
}
