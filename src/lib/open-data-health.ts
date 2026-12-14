import { z } from 'zod';
import type { AnalyticsIndex, Attempt, Market, ProductSummary, TrendPoint } from './history';
import { JP_SOURCES } from './japan-rates';
import { SOURCES } from './schema';
import { OpenDatasetSchema, type OpenDataset } from './open-data';

const timestamp = z.string().datetime({ offset: true });
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const DailyHealthSchema = z
  .object({
    date: ymd,
    status: z.enum(['ok', 'fallback', 'error', 'no-run']),
    attempts: z.number().int().min(0),
    successes: z.number().int().min(0),
    fallbackSourceId: z.string().nullable(),
  })
  .strict();

export const SourceHealthSchema = z
  .object({
    sourceId: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    url: z.url(),
    observations: z.number().int().min(0),
    attempts: z.number().int().min(0),
    successes: z.number().int().min(0),
    successRate: z.number().min(0).max(1).nullable(),
    windowAttempts: z.number().int().min(0),
    windowSuccesses: z.number().int().min(0),
    windowFallbacks: z.number().int().min(0),
    windowErrors: z.number().int().min(0),
    lastAttempt: timestamp.nullable(),
    lastSuccess: timestamp.nullable(),
    lastObservationAt: timestamp.nullable(),
    latestStatus: z.enum(['ok', 'fallback', 'error', 'unknown']),
    latestFallbackSourceId: z.string().nullable(),
    latestMessage: z.string(),
    daily: z.array(DailyHealthSchema).length(30),
  })
  .strict();

export const MarketHealthSchema = z
  .object({
    market: z.enum(['SG', 'JP']),
    lastSuccessfulCollection: timestamp.nullable(),
    totalObservations: z.number().int().min(0),
    sources: z.array(SourceHealthSchema),
  })
  .strict();

export const OpenHealthSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: timestamp,
    windowDays: z.literal(30),
    windowStart: ymd,
    windowEnd: ymd,
    notes: z.array(z.string().min(1)).min(1),
    markets: z
      .object({
        SG: MarketHealthSchema,
        JP: MarketHealthSchema,
      })
      .strict(),
  })
  .strict();

export const OpenArchiveManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: timestamp,
    datasets: z.array(OpenDatasetSchema).min(1),
  })
  .strict();

export type DailyHealth = z.infer<typeof DailyHealthSchema>;
export type SourceHealth = z.infer<typeof SourceHealthSchema>;
export type MarketHealth = z.infer<typeof MarketHealthSchema>;
export type OpenHealth = z.infer<typeof OpenHealthSchema>;
export type OpenArchiveManifest = z.infer<typeof OpenArchiveManifestSchema>;

export const HISTORY_CSV_HEADERS = [
  'observed_at',
  'calendar_date',
  'source_id',
  'bank',
  'product_id',
  'product_name',
  'rate_type',
  'basis',
  'value_pct',
  'reference_rate_pct',
  'publication_month',
  'effective_from',
  'effective_until',
  'method',
  'evidence_url',
] as const;

export type HistoryCsvRow = {
  observed_at: string;
  calendar_date: string;
  source_id: string;
  bank: string;
  product_id: string;
  product_name: string;
  rate_type: string;
  basis: string;
  value_pct: number | null;
  reference_rate_pct: number | null;
  publication_month: string | null;
  effective_from: string | null;
  effective_until: string | null;
  method: string;
  evidence_url: string;
};

function calendarDate(iso: string, market: Market): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: market === 'JP' ? 'Asia/Tokyo' : 'Asia/Singapore',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

function shiftDate(ymdStr: string, offsetDays: number): string {
  const [y, m, d] = ymdStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return dt.toISOString().slice(0, 10);
}

export function buildHistoryRows(
  index: AnalyticsIndex,
  seriesByProduct: Map<string, TrendPoint[]>,
): HistoryCsvRow[] {
  const rows: HistoryCsvRow[] = [];
  for (const product of index.products) {
    const points = seriesByProduct.get(product.productId) ?? [];
    for (const point of points) {
      rows.push({
        observed_at: point.observedAt,
        calendar_date: calendarDate(point.observedAt, index.market),
        source_id: product.sourceId,
        bank: product.bank,
        product_id: product.productId,
        product_name: product.name,
        rate_type: product.rateType,
        basis: product.basis,
        value_pct: point.value,
        reference_rate_pct: point.referenceRate,
        publication_month: point.publicationMonth,
        effective_from: point.effectiveFrom,
        effective_until: point.effectiveUntil,
        method: point.method,
        evidence_url: point.evidenceUrl,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      Date.parse(a.observed_at) - Date.parse(b.observed_at) ||
      a.source_id.localeCompare(b.source_id) ||
      a.product_id.localeCompare(b.product_id),
  );
}

function sourceMetadata(
  market: Market,
  sourceId: string,
): { name: string; url: string; order: number } {
  if (market === 'SG') {
    const idx = SOURCES.findIndex((s) => s.id === sourceId);
    if (idx >= 0) return { name: SOURCES[idx].name, url: SOURCES[idx].url, order: idx };
  } else {
    const idx = JP_SOURCES.findIndex((s) => s.id === sourceId);
    if (idx >= 0) return { name: JP_SOURCES[idx].name, url: JP_SOURCES[idx].url, order: idx };
  }
  return { name: sourceId, url: 'https://isuperloan.com', order: 999 };
}

function attemptFallback(attempt: Attempt): string | null {
  const raw = attempt.details?.fallbackSourceId;
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null;
}

function attemptMessage(attempt: Attempt): string {
  const raw = attempt.details?.message;
  return typeof raw === 'string' ? raw : '';
}

function buildMarketHealth(
  market: Market,
  index: AnalyticsIndex,
  attempts: Attempt[],
  windowDates: string[],
): MarketHealth {
  const productsBySource = new Map<string, ProductSummary[]>();
  for (const product of index.products) {
    productsBySource.set(product.sourceId, [
      ...(productsBySource.get(product.sourceId) ?? []),
      product,
    ]);
  }
  const summaryBySource = new Map(index.sources.map((s) => [s.sourceId, s]));
  const knownIds = market === 'SG' ? SOURCES.map((s) => s.id) : JP_SOURCES.map((s) => s.id);
  const allSourceIds = [
    ...new Set([
      ...knownIds,
      ...index.sources.map((s) => s.sourceId),
      ...attempts.map((a) => a.sourceId),
    ]),
  ].sort(
    (a, b) =>
      sourceMetadata(market, a).order - sourceMetadata(market, b).order || a.localeCompare(b),
  );

  const sources: SourceHealth[] = allSourceIds.map((sourceId) => {
    const meta = sourceMetadata(market, sourceId);
    const summary = summaryBySource.get(sourceId);
    const sourceAttempts = attempts
      .filter((a) => a.sourceId === sourceId)
      .sort((a, b) => Date.parse(a.attemptedAt) - Date.parse(b.attemptedAt));

    // Deduplicate identical attemptedAt timestamps (matching analytics.ts logical attempt rule).
    const byInstant = new Map<string, Attempt[]>();
    for (const a of sourceAttempts) {
      const key = new Date(a.attemptedAt).toISOString();
      byInstant.set(key, [...(byInstant.get(key) ?? []), a]);
    }
    const logicalAttempts = [...byInstant.entries()]
      .sort(([a], [b]) => Date.parse(a) - Date.parse(b))
      .map(([instant, group]) => ({
        instant,
        date: calendarDate(instant, market),
        ok: group.every((x) => x.status === 'ok'),
        fallbackSourceId: group.map(attemptFallback).find(Boolean) ?? null,
        message: group.map(attemptMessage).find(Boolean) ?? '',
        url: group[0].evidenceUrl,
      }));

    const byDay = new Map<string, typeof logicalAttempts>();
    for (const item of logicalAttempts) {
      byDay.set(item.date, [...(byDay.get(item.date) ?? []), item]);
    }

    let windowAttempts = 0;
    let windowSuccesses = 0;
    let windowFallbacks = 0;
    let windowErrors = 0;

    const daily: DailyHealth[] = windowDates.map((date) => {
      const list = byDay.get(date) ?? [];
      if (!list.length) {
        return { date, status: 'no-run', attempts: 0, successes: 0, fallbackSourceId: null };
      }
      const successes = list.filter((x) => x.ok).length;
      const latest = list.at(-1)!;
      windowAttempts += list.length;
      windowSuccesses += successes;
      if (latest.ok && latest.fallbackSourceId) windowFallbacks++;
      else if (!latest.ok) windowErrors++;
      return {
        date,
        status: latest.ok ? (latest.fallbackSourceId ? 'fallback' : 'ok') : 'error',
        attempts: list.length,
        successes,
        fallbackSourceId: latest.fallbackSourceId,
      };
    });

    const latest = logicalAttempts.at(-1);
    const sourceProducts = productsBySource.get(sourceId) ?? [];
    const lastObservationAt =
      sourceProducts
        .map((p) => p.lastObservedAt)
        .sort((a, b) => Date.parse(a) - Date.parse(b))
        .at(-1) ?? null;

    return {
      sourceId,
      name: meta.name,
      url: latest?.url ?? meta.url,
      observations: summary?.observations ?? 0,
      attempts: summary?.attempts ?? logicalAttempts.length,
      successes: summary?.successes ?? logicalAttempts.filter((x) => x.ok).length,
      successRate:
        summary?.successRate ??
        (logicalAttempts.length
          ? logicalAttempts.filter((x) => x.ok).length / logicalAttempts.length
          : null),
      windowAttempts,
      windowSuccesses,
      windowFallbacks,
      windowErrors,
      lastAttempt: summary?.lastAttempt ?? latest?.instant ?? null,
      lastSuccess: summary?.lastSuccess ?? null,
      lastObservationAt,
      latestStatus: !latest
        ? 'unknown'
        : latest.ok
          ? latest.fallbackSourceId
            ? 'fallback'
            : 'ok'
          : 'error',
      latestFallbackSourceId: latest?.fallbackSourceId ?? null,
      latestMessage: latest?.message ?? '',
      daily,
    };
  });

  return {
    market,
    lastSuccessfulCollection: index.lastSuccessfulCollection,
    totalObservations: index.sources.reduce((sum, s) => sum + s.observations, 0),
    sources,
  };
}

export function buildOpenHealth(inputs: {
  sgAnalytics: AnalyticsIndex;
  jpAnalytics: AnalyticsIndex;
  sgAttempts: Attempt[];
  jpAttempts: Attempt[];
}): OpenHealth {
  const generatedAt = [inputs.sgAnalytics.generatedAt, inputs.jpAnalytics.generatedAt]
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1)!;
  const windowEnd = generatedAt.slice(0, 10);
  const windowDates = Array.from({ length: 30 }, (_, idx) => shiftDate(windowEnd, idx - 29));
  const windowStart = windowDates[0];

  return OpenHealthSchema.parse({
    schemaVersion: 1,
    generatedAt,
    windowDays: 30,
    windowStart,
    windowEnd,
    notes: [
      'Each day reflects recorded automated collection attempts in the immutable ledger; days with no recorded run are marked no-run rather than filled.',
      'Fallback status indicates the primary source was unreachable and RatePro verified rates via a pre-approved official fallback (for example, CPF official quarterly releases for HDB).',
      'External verified captures (such as residential Maybank captures) update lastObservationAt without falsifying scheduled GitHub Actions attempt logs.',
    ],
    markets: {
      SG: buildMarketHealth('SG', inputs.sgAnalytics, inputs.sgAttempts, windowDates),
      JP: buildMarketHealth('JP', inputs.jpAnalytics, inputs.jpAttempts, windowDates),
    },
  });
}

// Strict RFC-4180 CSV parser (browser-safe, zero dependencies).
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0];
  return rows
    .slice(1)
    .filter((cells) => cells.length === headers.length && cells.some((c) => c !== ''))
    .map((cells) => {
      const obj: Record<string, string> = {};
      for (let i = 0; i < headers.length; i++) obj[headers[i]] = cells[i] ?? '';
      return obj;
    });
}

export type DateDiffKind =
  | 'rate-up'
  | 'rate-down'
  | 'unchanged'
  | 'added'
  | 'removed'
  | 'basis-changed';

export type DateDiffRow = {
  productId: string;
  productName: string;
  sourceId: string;
  bank: string;
  rateType: string;
  basis: string;
  rateA: number | null;
  rateB: number | null;
  deltaPct: number | null;
  deltaBps: number | null;
  kind: DateDiffKind;
};

export type DateDiffGroup = {
  sourceId: string;
  bank: string;
  basis: string;
  rows: DateDiffRow[];
};

export type DateDiffSummary = {
  dateA: string;
  dateB: string;
  counts: Record<DateDiffKind, number>;
  groups: DateDiffGroup[];
};

export function historyDates(records: Record<string, string>[]): string[] {
  return [...new Set(records.map((r) => r.calendar_date).filter(Boolean))].sort();
}

export function buildDateRangeDiff(
  records: Record<string, string>[],
  dateA: string,
  dateB: string,
): DateDiffSummary {
  const latestOnDate = (target: string) => {
    const map = new Map<string, Record<string, string>>();
    for (const r of records) {
      if (r.calendar_date !== target) continue;
      const prev = map.get(r.product_id);
      if (!prev || Date.parse(r.observed_at) >= Date.parse(prev.observed_at)) {
        map.set(r.product_id, r);
      }
    }
    return map;
  };

  const mapA = latestOnDate(dateA);
  const mapB = latestOnDate(dateB);
  const allIds = [...new Set([...mapA.keys(), ...mapB.keys()])].sort();

  const counts: Record<DateDiffKind, number> = {
    'rate-up': 0,
    'rate-down': 0,
    unchanged: 0,
    added: 0,
    removed: 0,
    'basis-changed': 0,
  };

  const toNum = (v: string | undefined) =>
    v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null;

  const groupMap = new Map<string, DateDiffGroup>();

  for (const productId of allIds) {
    const a = mapA.get(productId);
    const b = mapB.get(productId);
    const ref = b ?? a!;
    const rateA = toNum(a?.value_pct);
    const rateB = toNum(b?.value_pct);

    let kind: DateDiffKind;
    let deltaPct: number | null = null;
    let deltaBps: number | null = null;

    if (!a && b) {
      kind = 'added';
    } else if (a && !b) {
      kind = 'removed';
    } else if (a!.basis !== b!.basis) {
      kind = 'basis-changed';
    } else if (rateA !== null && rateB !== null) {
      const diff = Number((rateB - rateA).toFixed(6));
      deltaPct = diff;
      deltaBps = Math.round(diff * 100);
      kind = diff > 1e-6 ? 'rate-up' : diff < -1e-6 ? 'rate-down' : 'unchanged';
    } else {
      kind = 'unchanged';
    }

    counts[kind]++;

    const groupKey = `${ref.source_id}|${ref.basis}`;
    const row: DateDiffRow = {
      productId,
      productName: ref.product_name,
      sourceId: ref.source_id,
      bank: ref.bank,
      rateType: ref.rate_type,
      basis: ref.basis,
      rateA,
      rateB,
      deltaPct,
      deltaBps,
      kind,
    };

    const group = groupMap.get(groupKey);
    if (group) group.rows.push(row);
    else {
      groupMap.set(groupKey, {
        sourceId: ref.source_id,
        bank: ref.bank,
        basis: ref.basis,
        rows: [row],
      });
    }
  }

  const groups = [...groupMap.values()]
    .sort((a, b) => a.bank.localeCompare(b.bank) || a.basis.localeCompare(b.basis))
    .map((g) => ({
      ...g,
      rows: [...g.rows].sort((a, b) => a.productName.localeCompare(b.productName)),
    }));

  return { dateA, dateB, counts, groups };
}
