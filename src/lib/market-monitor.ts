import { z } from 'zod';
import { AnalyticsIndexSchema } from './history';
import { buildChangeRows, OpenDataManifestSchema, type OpenDataset } from './open-data';
import type { MarketCode } from './markets';

const catalogUrl = '/data/open/v1/manifest.json';
const datasetHeader = {
  schemaVersion: z.literal(1),
  count: z.number().int().nonnegative(),
};
const institution = z.string().min(1);
const jpBasis = z.enum(['applied-rate', 'standard-rate', 'most-frequent-rate']);
const rates = z.discriminatedUnion('market', [
  z.object({
    ...datasetHeader,
    market: z.literal('SG'),
    currency: z.literal('SGD'),
    generatedAt: z.iso.datetime({ offset: true }),
    rows: z.array(z.object({ bank: institution })),
  }),
  z.object({
    ...datasetHeader,
    market: z.literal('JP'),
    currency: z.literal('JPY'),
    generatedAt: z.iso.datetime({ offset: true }),
    rows: z.array(z.object({ bank: institution, rate_basis: jpBasis })),
  }),
]);

const fixings = z.object({
  ...datasetHeader,
  market: z.literal('SG'),
  observedAt: z.iso.datetime({ offset: true }),
  source: z.object({ id: z.literal('mas-sora'), url: z.httpUrl() }),
  rows: z.array(
    z.object({
      value_date: z.iso.date(),
      publication_date: z.iso.date(),
      comp_1m_pct: z.number(),
      comp_3m_pct: z.number(),
    }),
  ),
});

export type Fixing = z.infer<typeof fixings>['rows'][number];
export type CoverageGroup = { bank: string; basis: string; count: number };

function verifySnapshot(entry: OpenDataset, updatedAt: string, rows: number) {
  if (entry.updatedAt !== updatedAt || entry.rows !== rows)
    throw Error('The catalog and its data are from different snapshots.');
}

export function readCoverage(raw: unknown, entry: OpenDataset) {
  const data = rates.parse(raw);
  if (data.market !== entry.market || data.count !== data.rows.length)
    throw Error('Unexpected rate directory.');
  verifySnapshot(entry, data.generatedAt, data.rows.length);
  const groups = new Map<string, CoverageGroup>();
  for (const row of data.rows) {
    const basis = 'rate_basis' in row ? row.rate_basis : '';
    const key = JSON.stringify([row.bank, basis]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { bank: row.bank, basis, count: 1 });
  }
  return {
    groups: [...groups.values()].sort((a, b) => b.count - a.count || a.bank.localeCompare(b.bank)),
    institutions: new Set(data.rows.map((row) => row.bank)).size,
    total: data.count,
    updatedAt: data.generatedAt,
    url: entry.path,
  };
}

export function readFixings(raw: unknown, entry: OpenDataset) {
  const data = fixings.parse(raw);
  if (entry.market !== 'SG' || data.count !== data.rows.length)
    throw Error('Unexpected SORA series.');
  verifySnapshot(entry, data.observedAt, data.rows.length);
  if (data.rows.some((r, i) => i > 0 && r.value_date <= data.rows[i - 1].value_date))
    throw Error('SORA value dates must be unique and ascending.');
  return { rows: data.rows, source: data.source.url };
}

export function readChanges(raw: unknown, entry: OpenDataset) {
  const index = AnalyticsIndexSchema.parse(raw);
  if (index.market !== entry.market || index.recentEvents.some((e) => e.market !== entry.market))
    throw Error('Unexpected observation market.');
  verifySnapshot(entry, index.generatedAt, index.recentEvents.length);
  // Use the exporter's exact projection, including historical basis and non-price events.
  return { rows: buildChangeRows(index), url: entry.path };
}

async function json(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(path, { signal });
  if (!response.ok) throw Error(`Unable to read snapshot (${response.status}).`);
  return response.json();
}

export type MonitorData = {
  coverage: ReturnType<typeof readCoverage>;
  changes: ReturnType<typeof readChanges>;
  sora: ReturnType<typeof readFixings>;
};

export async function loadMonitor(
  market: MarketCode,
  signal: AbortSignal,
  onResult: <K extends keyof MonitorData>(key: K, value: MonitorData[K] | null) => void,
) {
  const catalog = OpenDataManifestSchema.parse(await json(catalogUrl, signal));
  function dataset(suffix: string) {
    const id = `${market.toLowerCase()}-${suffix}`;
    const entry = catalog.datasets.find((d) => d.id === id && d.market === market);
    if (!entry) throw Error(`Missing ${id}.`);
    return entry;
  }
  async function load<K extends keyof MonitorData>(
    key: K,
    suffix: string,
    read: (raw: unknown, entry: OpenDataset) => MonitorData[K],
    path?: string,
  ) {
    let result: MonitorData[K] | null = null;
    try {
      const entry = dataset(suffix);
      result = read(await json(path ?? entry.path, signal), entry);
    } catch {
      // A failed dataset only affects its own panel. The journal loads independently.
    }
    if (!signal.aborted) onResult(key, result);
  }
  await Promise.all([
    load('coverage', 'rates-json', readCoverage),
    load('changes', 'changes-csv', readChanges, `/data/analytics/v1/${market}/index.json`),
    market === 'SG' && load('sora', 'sora-json', readFixings),
  ]);
}

export function latestJapanMoves(
  rows: MonitorData['changes']['rows'],
  coverage: CoverageGroup[] = [],
) {
  const moves = rows.filter(
    (r) =>
      r.market === 'JP' &&
      jpBasis.safeParse(r.basis).success &&
      ['rate-up', 'rate-down', 'rate-change'].includes(r.kind) &&
      r.delta_pct !== null &&
      r.delta_pct !== 0,
  );
  // buildChangeRows orders the export newest first; dates are market-local observation dates.
  const day = moves[0]?.calendar_date;
  const daily = moves.filter((r) => r.calendar_date === day);
  const groups = new Map<string, { bank: string; basis: string; up: number; down: number }>();
  function group(bank: string, basis: string) {
    const key = JSON.stringify([bank, basis]);
    let result = groups.get(key);
    if (!result) {
      result = { bank, basis, up: 0, down: 0 };
      groups.set(key, result);
    }
    return result;
  }
  for (const row of daily) {
    const item = group(row.bank, row.basis);
    if (row.delta_pct! > 0) item.up++;
    else item.down++;
  }
  for (const row of coverage) group(row.bank, row.basis);
  return { day, total: daily.length, groups: [...groups.values()] };
}
