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

function jpBasisFor(sourceId: JpFeed['observations'][number]['sourceId']) {
  if (sourceId === 'jp-mufg') return 'applied-rate' as const;
  if (sourceId === 'jp-flat35') return 'most-frequent-rate' as const;
  return 'standard-rate' as const;
}

export function buildJpRateRows(feed: JpFeed): JpOpenRateRow[] {
  const ordered = [...feed.observations].sort(
    (a, b) => (JP_SOURCE_ORDER.get(a.sourceId) ?? 99) - (JP_SOURCE_ORDER.get(b.sourceId) ?? 99),
  );
  const rows: JpOpenRateRow[] = [];
  for (const obs of ordered) {
    const source = JP_SOURCES.find((s) => s.id === obs.sourceId)!;
    const basis = jpBasisFor(obs.sourceId);
    const rates = [...obs.rates].sort(
      (a, b) => a.purpose.localeCompare(b.purpose) || a.id.localeCompare(b.id),
    );
    for (const rate of rates) {
      rows.push({
        id: rate.id,
        source_id: obs.sourceId,
        bank: source.name,
        rate_basis: basis,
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
      ? 'Publicly observed Japan mortgage rate changes grouped by institution and rate basis (MUFG applied, SMBC standard, JHF Flat 35 most-frequent).'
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
    `Catalog manifest: ${site}/data/open/v1/manifest.json`,
    '',
    '## Data Honesty & Interpretation Rules',
    '',
    ...manifest.methodology.map((rule) => `- ${rule}`),
    '',
    '## Singapore (SG · SGD)',
    '',
    `- Latest MAS SORA fixing (${sora.latest.valueDate}, published ${sora.latest.publicationDate}): Overnight ${sora.latest.sora.toFixed(4)}%, 1M Compounded ${sora.latest.comp1m.toFixed(4)}%, 3M Compounded ${sora.latest.comp3m.toFixed(4)}%`,
    ...sg.map(formatLine),
    `- [SG raw live snapshot JSON](${site}/data/rates.json)`,
    `- [SG historical analytics index JSON](${site}/data/analytics/v1/SG/index.json)`,
    '',
    '## Japan (JP · JPY)',
    '',
    ...jp.map(formatLine),
    `- [JP raw live snapshot JSON](${site}/data/rates-jp.json)`,
    `- [JP historical analytics index JSON](${site}/data/analytics/v1/JP/index.json)`,
    '',
    '## Interactive Web Views',
    '',
    `- [Singapore rate explorer](${site}/?market=SG#/rates)`,
    `- [Singapore sources & Open Data downloads](${site}/?market=SG#/sources)`,
    `- [Japan loan explorer & monthly rate-day diff](${site}/?market=JP#/rates)`,
    `- [Japan full monthly change log](${site}/?market=JP#/history)`,
    `- [Japan sources & Open Data downloads](${site}/?market=JP#/sources)`,
    `- [Interactive rate trends](${site}/?market=SG#/trends)`,
    '',
  ].join('\n');
}
