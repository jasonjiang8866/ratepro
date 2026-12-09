import { z } from 'zod';
import type { SoraBenchmark } from './benchmarks';
import type { AnalyticsIndex, ChangeEvent, Market, ProductSummary } from './history';
import { JP_SOURCES, type JpFeed } from './japan-rates';
import { evidenceFor, type Feed } from './schema';

export const SITE_URL = 'https://isuperloan.com';

const timestamp = z.string().datetime({ offset: true });
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

export const OpenDatasetSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    market: z.enum(['SG', 'JP']),
    format: z.enum(['csv', 'json', 'atom']),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(300),
    path: z.string().startsWith('/data/open/v1/'),
    rows: z.number().int().min(0),
    bytes: z.number().int().positive(),
    sha256,
    updatedAt: timestamp,
  })
  .strict();

export const OpenDataManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    siteUrl: z.url(),
    generatedAt: timestamp,
    license: z.string().min(1),
    llmsTxt: z.literal('/llms.txt'),
    llmsFullTxt: z.literal('/llms-full.txt'),
    dataPackage: z.literal('/data/open/v1/datapackage.json'),
    healthFeed: z.literal('/data/open/v1/health.json'),
    archiveManifest: z.literal('/data/open/v1/archive-manifest.json'),
    combinedAtomFeed: z.literal('/data/open/v1/feeds/all-changes.xml'),
    schemas: z.array(z.string().startsWith('/data/open/v1/schemas/')).min(1),
    methodology: z.array(z.string().min(1)).min(1),
    datasets: z.array(OpenDatasetSchema).min(1),
  })
  .strict();

export type OpenDataset = z.infer<typeof OpenDatasetSchema>;
export type OpenDataManifest = z.infer<typeof OpenDataManifestSchema>;

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsv(headers: readonly string[], rows: Record<string, unknown>[]): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((header) => escapeCsvCell(row[header])).join(','));
  }
  return lines.join('\n') + '\n';
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export type SgOpenRateRow = {
  id: string;
  source_id: string;
  bank: string;
  name: string;
  kind: string;
  property: string;
  purpose: string;
  construction: string;
  initial_rate_pct: number | null;
  initial_formula: string;
  benchmark_name: string | null;
  benchmark_tenor: string | null;
  benchmark_spread_pct: number | null;
  rate_floor_pct: number | null;
  lock_years: number | null;
  min_loan_sgd: number | null;
  max_loan_exclusive_sgd: number | null;
  customer_tier: string | null;
  stage_count: number;
  stages_summary: string;
  effective_from: string | null;
  effective_until: string | null;
  observed_at: string;
  method: string;
  evidence_url: string;
};

export const SG_RATE_HEADERS = [
  'id',
  'source_id',
  'bank',
  'name',
  'kind',
  'property',
  'purpose',
  'construction',
  'initial_rate_pct',
  'initial_formula',
  'benchmark_name',
  'benchmark_tenor',
  'benchmark_spread_pct',
  'rate_floor_pct',
  'lock_years',
  'min_loan_sgd',
  'max_loan_exclusive_sgd',
  'customer_tier',
  'stage_count',
  'stages_summary',
  'effective_from',
  'effective_until',
  'observed_at',
  'method',
  'evidence_url',
] as const;

export function buildSgRateRows(feed: Feed): SgOpenRateRow[] {
  return [...feed.offers]
    .sort((a, b) => a.bank.localeCompare(b.bank) || a.id.localeCompare(b.id))
    .map((offer) => {
      const first = offer.stages[0];
      return {
        id: offer.id,
        source_id: offer.sourceId,
        bank: offer.bank,
        name: offer.name,
        kind: offer.kind,
        property: offer.property,
        purpose: offer.purpose.join('; '),
        construction: offer.construction,
        initial_rate_pct: first.rate,
        initial_formula: first.formula,
        benchmark_name: first.benchmark?.name ?? null,
        benchmark_tenor: first.benchmark?.tenor ?? null,
        benchmark_spread_pct: first.benchmark?.spread ?? null,
        rate_floor_pct: offer.rateFloor ?? null,
        lock_years: offer.lockYears,
        min_loan_sgd: offer.minLoan,
        max_loan_exclusive_sgd: offer.maxLoanExclusive ?? null,
        customer_tier: offer.customerTier ?? null,
        stage_count: offer.stages.length,
        stages_summary: offer.stages.map((s) => `${s.label}: ${s.formula}`).join(' | '),
        effective_from: offer.effectiveFrom ?? null,
        effective_until: offer.effectiveUntil ?? null,
        observed_at: offer.observedAt,
        method: offer.method,
        evidence_url: evidenceFor(offer).url,
      };
    });
}

export type SgSoraOpenRow = {
  value_date: string;
  publication_date: string;
  sora_pct: number;
  comp_1m_pct: number;
  comp_3m_pct: number;
  comp_6m_pct: number | null;
  source_url: string;
};

export const SG_SORA_HEADERS = [
  'value_date',
  'publication_date',
  'sora_pct',
  'comp_1m_pct',
  'comp_3m_pct',
  'comp_6m_pct',
  'source_url',
] as const;

export function buildSgSoraRows(sora: SoraBenchmark): SgSoraOpenRow[] {
  return sora.recent.map((fixing) => ({
    value_date: fixing.valueDate,
    publication_date: fixing.publicationDate,
    sora_pct: fixing.sora,
    comp_1m_pct: fixing.comp1m,
    comp_3m_pct: fixing.comp3m,
    comp_6m_pct: fixing.comp6m,
    source_url: sora.source.url,
  }));
}

export type JpOpenRateRow = {
  id: string;
  source_id: string;
  bank: string;
  rate_basis: 'applied-rate' | 'standard-rate' | 'most-frequent-rate';
  rate_basis_label: string;
  purpose: string;
  kind: string;
  term: string;
  label_ja: string;
  annual_rate_pct: number;
  reference_rate_pct: number | null;
  publication_month: string;
  observed_at: string;
  source_url: string;
};

export const JP_RATE_HEADERS = [
  'id',
  'source_id',
  'bank',
  'rate_basis',
  'rate_basis_label',
  'purpose',
  'kind',
  'term',
  'label_ja',
  'annual_rate_pct',
  'reference_rate_pct',
  'publication_month',
  'observed_at',
  'source_url',
] as const;

const JP_SOURCE_ORDER = new Map<string, number>(JP_SOURCES.map((s, idx) => [s.id, idx]));

export function buildJpRateRows(feed: JpFeed): JpOpenRateRow[] {
  const ordered = [...feed.observations].sort(
    (a, b) => (JP_SOURCE_ORDER.get(a.sourceId) ?? 99) - (JP_SOURCE_ORDER.get(b.sourceId) ?? 99),
  );
  const rows: JpOpenRateRow[] = [];
  for (const obs of ordered) {
    const source = JP_SOURCES.find((s) => s.id === obs.sourceId)!;
    const rates = [...obs.rates].sort(
      (a, b) => a.purpose.localeCompare(b.purpose) || a.id.localeCompare(b.id),
    );
    for (const rate of rates) {
      rows.push({
        id: rate.id,
        source_id: obs.sourceId,
        bank: source.name,
        rate_basis: source.basisCode,
        rate_basis_label: source.basis,
        purpose: rate.purpose,
        kind: rate.kind,
        term: rate.term,
        label_ja: rate.label,
        annual_rate_pct: rate.annualRate,
        reference_rate_pct: rate.referenceRate,
        publication_month: obs.publicationMonth,
        observed_at: obs.observedAt,
        source_url: source.url,
      });
    }
  }
  return rows;
}

export type OpenChangeRow = {
  event_id: string;
  market: Market;
  observed_at: string;
  calendar_date: string;
  source_id: string;
  bank: string;
  product_id: string;
  product_name: string;
  rate_type: string;
  basis: string;
  kind: ChangeEvent['kind'];
  delta_pct: number | null;
  delta_bps: number | null;
  latest_rate_pct: number | null;
};

export const CHANGE_HEADERS = [
  'event_id',
  'market',
  'observed_at',
  'calendar_date',
  'source_id',
  'bank',
  'product_id',
  'product_name',
  'rate_type',
  'basis',
  'kind',
  'delta_pct',
  'delta_bps',
  'latest_rate_pct',
] as const;

function localCalendarDate(iso: string, market: Market): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: market === 'JP' ? 'Asia/Tokyo' : 'Asia/Singapore',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

export function buildChangeRows(index: AnalyticsIndex): OpenChangeRow[] {
  const byId = new Map<string, ProductSummary>(index.products.map((p) => [p.productId, p]));
  return [...index.recentEvents]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.productId.localeCompare(b.productId))
    .map((event) => {
      const product = byId.get(event.productId);
      return {
        event_id: event.id,
        market: index.market,
        observed_at: event.at,
        calendar_date: localCalendarDate(event.at, index.market),
        source_id: product?.sourceId ?? '',
        bank: product?.bank ?? '',
        product_id: event.productId,
        product_name: product?.name ?? event.productId,
        rate_type: product?.rateType ?? '',
        basis: event.basis ?? product?.basis ?? '',
        kind: event.kind,
        delta_pct: event.delta,
        delta_bps: event.delta === null ? null : Math.round(event.delta * 100),
        latest_rate_pct: product?.latest ?? null,
      };
    });
}

function signedBps(bps: number): string {
  if (bps > 0) return `+${bps} bps`;
  if (bps < 0) return `-${Math.abs(bps)} bps`;
  return '0 bps';
}

export function buildAtomFeed(
  market: Market,
  index: AnalyticsIndex,
  rows: OpenChangeRow[],
  siteUrl = SITE_URL,
): string {
  const slug = market.toLowerCase();
  const selfUrl = `${siteUrl}/data/open/v1/feeds/${slug}-changes.xml`;
  const altUrl =
    market === 'JP' ? `${siteUrl}/?market=JP#/history` : `${siteUrl}/?market=SG#/trends`;
  const title =
    market === 'JP'
      ? 'RatePro Japan — Observed Mortgage Rate Changes'
      : 'RatePro Singapore — Observed Home Loan Rate Changes';
  const subtitle =
    market === 'JP'
      ? 'Publicly observed Japan mortgage rate changes grouped by institution and rate basis (applied, standard or most-frequent).'
      : 'Publicly observed Singapore home loan rate and SORA spread changes from official bank and statutory sources.';
  const updated = rows[0]?.observed_at ?? index.generatedAt;
  const entries = rows.slice(0, 50).map((row) => {
    const move =
      row.delta_bps !== null
        ? signedBps(row.delta_bps)
        : row.kind === 'terms-change'
          ? 'terms updated'
          : row.kind;
    const entryTitle = `${row.bank ? `${row.bank} · ` : ''}${row.product_name}: ${move}`;
    const summaryParts = [
      `Market: ${market}`,
      `Kind: ${row.kind}`,
      row.basis ? `Rate basis: ${row.basis}` : null,
      row.delta_pct !== null
        ? `Delta: ${row.delta_pct > 0 ? '+' : ''}${row.delta_pct.toFixed(3)} percentage points (${signedBps(row.delta_bps!)})`
        : null,
      row.latest_rate_pct !== null
        ? `Latest observed rate: ${row.latest_rate_pct.toFixed(3)}%`
        : null,
      `Observed: ${row.observed_at}`,
    ].filter(Boolean);
    return [
      '  <entry>',
      `    <id>urn:ratepro:event:${market}:${escapeXml(row.event_id)}</id>`,
      `    <title>${escapeXml(entryTitle)}</title>`,
      `    <updated>${escapeXml(row.observed_at)}</updated>`,
      `    <link rel="alternate" type="text/html" href="${escapeXml(altUrl)}"/>`,
      `    <summary type="text">${escapeXml(summaryParts.join(' · '))}</summary>`,
      '  </entry>',
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escapeXml(selfUrl)}</id>`,
    `  <title>${escapeXml(title)}</title>`,
    `  <subtitle>${escapeXml(subtitle)}</subtitle>`,
    `  <updated>${escapeXml(updated)}</updated>`,
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(selfUrl)}"/>`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(altUrl)}"/>`,
    '  <author><name>RatePro Open Data</name></author>',
    ...entries,
    '</feed>',
    '',
  ].join('\n');
}

export function buildCombinedAtomFeed(
  sgIndex: AnalyticsIndex,
  jpIndex: AnalyticsIndex,
  sgRows: OpenChangeRow[],
  jpRows: OpenChangeRow[],
  siteUrl = SITE_URL,
): string {
  const selfUrl = `${siteUrl}/data/open/v1/feeds/all-changes.xml`;
  const altUrl = `${siteUrl}/#/home`;
  const merged = [...sgRows, ...jpRows].sort(
    (a, b) =>
      Date.parse(b.observed_at) - Date.parse(a.observed_at) ||
      a.market.localeCompare(b.market) ||
      a.product_id.localeCompare(b.product_id),
  );
  const updated =
    merged[0]?.observed_at ??
    [sgIndex.generatedAt, jpIndex.generatedAt]
      .sort((a, b) => Date.parse(a) - Date.parse(b))
      .at(-1)!;

  const entries = merged.slice(0, 60).map((row) => {
    const move =
      row.delta_bps !== null
        ? signedBps(row.delta_bps)
        : row.kind === 'terms-change'
          ? 'terms updated'
          : row.kind;
    const entryAlt =
      row.market === 'JP' ? `${siteUrl}/?market=JP#/history` : `${siteUrl}/?market=SG#/trends`;
    const entryTitle = `[${row.market}] ${row.bank ? `${row.bank} · ` : ''}${row.product_name}: ${move}`;
    const summaryParts = [
      `Market: ${row.market}`,
      `Kind: ${row.kind}`,
      row.basis ? `Rate basis: ${row.basis}` : null,
      row.delta_pct !== null
        ? `Delta: ${row.delta_pct > 0 ? '+' : ''}${row.delta_pct.toFixed(3)} percentage points (${signedBps(row.delta_bps!)})`
        : null,
      row.latest_rate_pct !== null
        ? `Latest observed rate: ${row.latest_rate_pct.toFixed(3)}%`
        : null,
      `Observed: ${row.observed_at}`,
    ].filter(Boolean);
    return [
      '  <entry>',
      `    <id>urn:ratepro:event:${row.market}:${escapeXml(row.event_id)}</id>`,
      `    <title>${escapeXml(entryTitle)}</title>`,
      `    <updated>${escapeXml(row.observed_at)}</updated>`,
      `    <link rel="alternate" type="text/html" href="${escapeXml(entryAlt)}"/>`,
      `    <summary type="text">${escapeXml(summaryParts.join(' · '))}</summary>`,
      '  </entry>',
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escapeXml(selfUrl)}</id>`,
    '  <title>RatePro — Observed Home Loan Rate Changes (SG &amp; JP)</title>',
    '  <subtitle>Combined chronological feed of publicly observed Singapore and Japan mortgage rate changes. Every entry is explicitly tagged with market and pricing basis.</subtitle>',
    `  <updated>${escapeXml(updated)}</updated>`,
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(selfUrl)}"/>`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(altUrl)}"/>`,
    '  <author><name>RatePro Open Data</name></author>',
    ...entries,
    '</feed>',
    '',
  ].join('\n');
}

const NUMERIC_CSV_FIELDS = new Set([
  'initial_rate_pct',
  'benchmark_spread_pct',
  'rate_floor_pct',
  'lock_years',
  'min_loan_sgd',
  'max_loan_exclusive_sgd',
  'stage_count',
  'sora_pct',
  'comp_1m_pct',
  'comp_3m_pct',
  'comp_6m_pct',
  'annual_rate_pct',
  'reference_rate_pct',
  'delta_pct',
  'delta_bps',
  'latest_rate_pct',
  'value_pct',
]);

const CSV_FIELDS_BY_ID: Record<string, readonly string[]> = {
  'sg-rates-csv': SG_RATE_HEADERS,
  'sg-sora-csv': SG_SORA_HEADERS,
  'jp-rates-csv': JP_RATE_HEADERS,
  'sg-changes-csv': CHANGE_HEADERS,
  'jp-changes-csv': CHANGE_HEADERS,
};

export function buildFrictionlessDataPackage(manifest: OpenDataManifest) {
  const site = manifest.siteUrl.replace(/\/$/, '');
  return {
    profile: 'tabular-data-package',
    name: 'ratepro-open-mortgage-data',
    title: 'RatePro Open Home Loan Rate Data (Singapore & Japan)',
    description:
      'Publicly observed residential mortgage rate schedules, official benchmark fixings, and change events for Singapore (SGD) and Japan (JPY).',
    homepage: site,
    version: '1.0.0',
    created: manifest.generatedAt,
    licenses: [
      {
        name: 'CC0-1.0',
        title: 'Creative Commons Zero v1.0 Universal',
        path: 'https://creativecommons.org/publicdomain/zero/1.0/',
      },
    ],
    sources: [
      {
        title: 'RatePro Open Data Manifest',
        path: `${site}/data/open/v1/manifest.json`,
      },
      {
        title: 'RatePro Collector Health & 30-Day Audit',
        path: `${site}/data/open/v1/health.json`,
      },
    ],
    resources: manifest.datasets.map((dataset) => {
      const fields = CSV_FIELDS_BY_ID[dataset.id];
      const mediatype =
        dataset.format === 'csv'
          ? 'text/csv'
          : dataset.format === 'atom'
            ? 'application/atom+xml'
            : 'application/json';
      return {
        name: dataset.id,
        title: dataset.title,
        description: dataset.description,
        path: dataset.path.replace(/^\/data\/open\/v1\//, ''),
        format: dataset.format,
        mediatype,
        encoding: 'utf-8',
        bytes: dataset.bytes,
        hash: `sha256:${dataset.sha256}`,
        ...(fields
          ? {
              schema: {
                fields: fields.map((name) => ({
                  name,
                  type: NUMERIC_CSV_FIELDS.has(name) ? 'number' : 'string',
                })),
              },
            }
          : {}),
      };
    }),
  };
}

export function buildLlmsTxt(manifest: OpenDataManifest, sora: SoraBenchmark): string {
  const site = manifest.siteUrl.replace(/\/$/, '');
  const sg = manifest.datasets.filter((d) => d.market === 'SG');
  const jp = manifest.datasets.filter((d) => d.market === 'JP');
  const formatLine = (d: OpenDataset) =>
    `- [${d.title}](${site}${d.path}) (${d.format.toUpperCase()}, ${d.rows} rows, updated ${d.updatedAt}): ${d.description}`;

  return [
    '# RatePro — Open Home Loan Rate Data (Singapore & Japan)',
    '',
    '> Independent, zero-backend open data platform tracking publicly published residential mortgage rates, official benchmark fixings, and immutable rate-change history in Singapore (SGD) and Japan (JPY).',
    '',
    `Last dataset update: ${manifest.generatedAt}`,
    `Full inline snapshot for AI agents: ${site}/llms-full.txt`,
    `Catalog manifest: ${site}/data/open/v1/manifest.json`,
    `Frictionless Data Package: ${site}/data/open/v1/datapackage.json`,
    `Collector health & 30-day audit: ${site}/data/open/v1/health.json`,
    `Combined SG+JP Atom feed: ${site}/data/open/v1/feeds/all-changes.xml`,
    '',
    '## Data Honesty & Interpretation Rules',
    '',
    ...manifest.methodology.map((rule) => `- ${rule}`),
    '',
    '## Singapore (SG · SGD)',
    '',
    `- Latest MAS SORA fixing (${sora.latest.valueDate}, published ${sora.latest.publicationDate}): Overnight ${sora.latest.sora.toFixed(4)}%, 1M Compounded ${sora.latest.comp1m.toFixed(4)}%, 3M Compounded ${sora.latest.comp3m.toFixed(4)}%`,
    ...sg.map(formatLine),
    `- [Singapore full historical observations (CSV)](${site}/data/open/v1/sg-history.csv)`,
    `- [SG raw live snapshot JSON](${site}/data/rates.json)`,
    `- [SG historical analytics index JSON](${site}/data/analytics/v1/SG/index.json)`,
    '',
    '## Japan (JP · JPY)',
    '',
    ...jp.map(formatLine),
    `- [Japan full historical observations (CSV)](${site}/data/open/v1/jp-history.csv)`,
    `- [JP raw live snapshot JSON](${site}/data/rates-jp.json)`,
    `- [JP historical analytics index JSON](${site}/data/analytics/v1/JP/index.json)`,
    '',
    '## JSON Schemas (Draft 2020-12)',
    '',
    ...manifest.schemas.map((path) => `- ${site}${path}`),
    '',
    '## Interactive Web Views',
    '',
    `- [Compare rates in Singapore](${site}/?market=SG#/rates)`,
    `- [Singapore sources, collector health & Open Data](${site}/?market=SG#/sources)`,
    `- [Compare rates in Japan & view monthly changes](${site}/?market=JP#/rates)`,
    `- [Japan full monthly change log](${site}/?market=JP#/history)`,
    `- [Japan sources, collector health & Open Data](${site}/?market=JP#/sources)`,
    `- [Interactive rate trends](${site}/?market=SG#/trends)`,
    '',
  ].join('\n');
}

export function buildLlmsFullTxt(inputs: {
  manifest: OpenDataManifest;
  sgRates: SgOpenRateRow[];
  sgSora: SoraBenchmark;
  jpRates: JpOpenRateRow[];
  sgChanges: OpenChangeRow[];
  jpChanges: OpenChangeRow[];
}): string {
  const { manifest, sgRates, sgSora, jpRates, sgChanges, jpChanges } = inputs;
  const site = manifest.siteUrl.replace(/\/$/, '');
  const cell = (v: string | number | null | undefined) =>
    v === null || v === undefined || v === '' ? '—' : String(v).replaceAll('|', '\\|');

  const sgTable = [
    '| Bank | Package | Kind | Initial rate / formula | Lock-in | Min loan (SGD) | Observed |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...sgRates.map(
      (r) =>
        `| ${cell(r.bank)} | ${cell(r.name)} | ${cell(r.kind)} | ${cell(r.initial_rate_pct !== null ? `${r.initial_rate_pct.toFixed(2)}%` : r.initial_formula)} | ${cell(r.lock_years !== null ? `${r.lock_years}y` : 'Check')} | ${cell(r.min_loan_sgd !== null ? r.min_loan_sgd.toLocaleString('en-US') : '—')} | ${r.observed_at.slice(0, 10)} |`,
    ),
  ];

  const jpBasisOrder = ['applied-rate', 'standard-rate', 'most-frequent-rate'] as const;
  const jpBasisTitles: Record<(typeof jpBasisOrder)[number], string> = {
    'applied-rate': 'Japan — Applied Rates (Conditional discounts apply)',
    'standard-rate': 'Japan — Standard Rates (Before individual discounts)',
    'most-frequent-rate': 'Japan — Most-Frequent Rates (JHF Flat 35 across participating lenders)',
  };

  const jpSections = jpBasisOrder.flatMap((basis) => {
    const subset = jpRates.filter((r) => r.rate_basis === basis);
    if (!subset.length) return [];
    return [
      `### ${jpBasisTitles[basis]}`,
      '',
      '| Institution | Purpose | Type | Term | Annual rate | Reference rate | Month | Observed |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      ...subset.map(
        (r) =>
          `| ${cell(r.bank)} | ${cell(r.purpose)} | ${cell(r.kind)} | ${cell(r.term)} | ${r.annual_rate_pct.toFixed(3)}% | ${cell(r.reference_rate_pct !== null ? `${r.reference_rate_pct.toFixed(3)}%` : null)} | ${r.publication_month} | ${r.observed_at.slice(0, 10)} |`,
      ),
      '',
    ];
  });

  const formatChanges = (rows: OpenChangeRow[]) =>
    rows.length
      ? rows.slice(0, 15).map((r) => {
          const move = r.delta_bps !== null ? signedBps(r.delta_bps) : r.kind;
          return `- ${r.calendar_date} · ${r.bank} · ${r.product_name} (${r.basis}): ${move}${r.latest_rate_pct !== null ? ` (latest ${r.latest_rate_pct.toFixed(3)}%)` : ''}`;
        })
      : ['- No recent rate changes recorded.'];

  return [
    '# RatePro — Complete Open Data Snapshot (llms-full.txt)',
    '',
    `> Zero-hop machine-readable summary of RatePro’s verified Singapore (SGD) and Japan (JPY) home loan datasets. Updated ${manifest.generatedAt}.`,
    '',
    '## Mandatory Interpretation Rules',
    '',
    ...manifest.methodology.map((rule) => `- ${rule}`),
    '',
    '## Singapore — Official MAS SORA Benchmark',
    '',
    `- Value date: ${sgSora.latest.valueDate} (MAS published ${sgSora.latest.publicationDate}, observed ${sgSora.observedAt})`,
    `- Overnight SORA: ${sgSora.latest.sora.toFixed(4)}%`,
    `- 1M Compounded SORA: ${sgSora.latest.comp1m.toFixed(4)}%`,
    `- 3M Compounded SORA: ${sgSora.latest.comp3m.toFixed(4)}%`,
    sgSora.latest.comp6m !== null
      ? `- 6M Compounded SORA: ${sgSora.latest.comp6m.toFixed(4)}%`
      : '- 6M Compounded SORA: —',
    '',
    '## Singapore — Published Home Loan Packages',
    '',
    ...sgTable,
    '',
    '### Recent Singapore Rate Changes',
    '',
    ...formatChanges(sgChanges),
    '',
    '## Japan — Published Mortgage Schedules (Separated Strictly by Rate Basis)',
    '',
    ...jpSections,
    '### Recent Japan Monthly Rate-Day Changes (Top 15)',
    '',
    ...formatChanges(jpChanges),
    '',
    '## Canonical Open Data Endpoints',
    '',
    `- Manifest: ${site}/data/open/v1/manifest.json`,
    `- Frictionless Data Package: ${site}/data/open/v1/datapackage.json`,
    `- Collector Health (30-day audit): ${site}/data/open/v1/health.json`,
    `- Full History CSVs: ${site}/data/open/v1/sg-history.csv · ${site}/data/open/v1/jp-history.csv`,
    `- Combined Atom Feed: ${site}/data/open/v1/feeds/all-changes.xml`,
    `- Compact index: ${site}/llms.txt`,
    '',
  ].join('\n');
}
