import type { AnalyticsIndex, ChangeEvent, ProductSummary } from './history';
import { JP_SOURCES } from './japan-rates';

export type JpDiffPurpose = 'Purchase' | 'Refinance';

export type JpDiffRow = {
  id: string;
  productId: string;
  label: string;
  purpose: JpDiffPurpose;
  rateType: string;
  kind: 'rate-up' | 'rate-down' | 'rate-change';
  delta: number;
  deltaBps: number;
  before: number | null;
  after: number | null;
};

export type JpDiffBankGroup = {
  sourceId: string;
  bank: string;
  basis: ProductSummary['basis'];
  basisLabel: string;
  rows: JpDiffRow[];
  upCount: number;
  downCount: number;
};

export type JpRateDayDiff = {
  date: string;
  observedAt: string;
  totalCount: number;
  upCount: number;
  downCount: number;
  groups: JpDiffBankGroup[];
};

export type JpBaselineSource = {
  sourceId: string;
  bank: string;
  basisLabel: string;
  firstObservedAt: string;
  productCount: number;
};

const BASIS_LABELS: Record<ProductSummary['basis'], string> = {
  'applied-rate': 'Applied rate',
  'standard-rate': 'Standard rate before discounts',
  'most-frequent-rate': 'Most-frequent rate · Shin-Kiko Danshin incl.',
  'published-rate': 'Published rate',
  'sora-spread': 'SORA spread',
};

const RATE_TYPE_ORDER: Record<string, number> = {
  Variable: 0,
  'Initial fixed': 1,
  'Full-term fixed': 2,
};

const SOURCE_ORDER = new Map<string, number>(JP_SOURCES.map((s, idx) => [s.id, idx]));

export function japanCalendarDate(iso: string): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

export function formatJpRateDay(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function formatBps(bps: number): string {
  if (bps > 0) return `+${bps} bps`;
  if (bps < 0) return `−${Math.abs(bps)} bps`;
  return '0 bps';
}

export function formatRatePercent(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(3)}%`;
}

function parsePurpose(product: ProductSummary): JpDiffPurpose {
  if (product.name.endsWith('· Refinance') || product.productId.includes('-refinance-'))
    return 'Refinance';
  return 'Purchase';
}

function cleanProductLabel(name: string): string {
  return name.replace(/\s*·\s*(Purchase|Refinance)$/, '').trim();
}

function firstNumber(text: string): number {
  const match = text.match(/\d+/);
  return match ? Number(match[0]) : Number.MAX_SAFE_INTEGER;
}

function isNumericRateEvent(
  event: ChangeEvent,
): event is ChangeEvent & { kind: 'rate-up' | 'rate-down' | 'rate-change'; delta: number } {
  return (
    (event.kind === 'rate-up' || event.kind === 'rate-down' || event.kind === 'rate-change') &&
    event.delta !== null &&
    Number.isFinite(event.delta)
  );
}

export function buildJapanRateDayDiffs(
  index: AnalyticsIndex,
  purposeFilter: JpDiffPurpose | 'All' = 'All',
): { days: JpRateDayDiff[]; baselineSources: JpBaselineSource[] } {
  if (index.market !== 'JP') return { days: [], baselineSources: [] };

  const productsById = new Map(index.products.map((p) => [p.productId, p]));
  const rateEvents = index.recentEvents.filter(isNumericRateEvent);

  // Track the latest recorded rate-change timestamp per product so we only compute
  // before -> after from product.latest when no newer change exists.
  const latestRateEventAt = new Map<string, number>();
  for (const event of rateEvents) {
    const t = Date.parse(event.at);
    const prev = latestRateEventAt.get(event.productId);
    if (prev === undefined || t > prev) latestRateEventAt.set(event.productId, t);
  }

  const byDay = new Map<string, { observedAt: string; events: typeof rateEvents }>();
  for (const event of rateEvents) {
    const product = productsById.get(event.productId);
    if (!product) continue;
    const purpose = parsePurpose(product);
    if (purposeFilter !== 'All' && purpose !== purposeFilter) continue;
    const day = japanCalendarDate(event.at);
    const bucket = byDay.get(day);
    if (!bucket) {
      byDay.set(day, { observedAt: event.at, events: [event] });
    } else {
      bucket.events.push(event);
      if (Date.parse(event.at) > Date.parse(bucket.observedAt)) bucket.observedAt = event.at;
    }
  }

  const days: JpRateDayDiff[] = [...byDay.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, bucket]) => {
      const groupMap = new Map<string, JpDiffBankGroup>();
      let upCount = 0;
      let downCount = 0;

      for (const event of bucket.events) {
        const product = productsById.get(event.productId);
        if (!product) continue;
        const purpose = parsePurpose(product);
        const isLatestForProduct = Date.parse(event.at) === latestRateEventAt.get(event.productId);
        const after = isLatestForProduct ? product.latest : null;
        const before = after !== null ? Number((after - event.delta).toFixed(6)) : null;
        const deltaBps = Math.round(event.delta * 100);
        if (event.kind === 'rate-up') upCount++;
        if (event.kind === 'rate-down') downCount++;

        const row: JpDiffRow = {
          id: event.id,
          productId: event.productId,
          label: cleanProductLabel(product.name),
          purpose,
          rateType: product.rateType,
          kind: event.kind,
          delta: event.delta,
          deltaBps,
          before,
          after,
        };

        const existing = groupMap.get(product.sourceId);
        if (existing) {
          existing.rows.push(row);
          if (row.kind === 'rate-up') existing.upCount++;
          if (row.kind === 'rate-down') existing.downCount++;
        } else {
          groupMap.set(product.sourceId, {
            sourceId: product.sourceId,
            bank: product.bank,
            basis: product.basis,
            basisLabel: BASIS_LABELS[product.basis],
            rows: [row],
            upCount: row.kind === 'rate-up' ? 1 : 0,
            downCount: row.kind === 'rate-down' ? 1 : 0,
          });
        }
      }

      const groups = [...groupMap.values()]
        .sort(
          (a, b) =>
            (SOURCE_ORDER.get(a.sourceId) ?? 99) - (SOURCE_ORDER.get(b.sourceId) ?? 99) ||
            a.bank.localeCompare(b.bank),
        )
        .map((group) => ({
          ...group,
          rows: [...group.rows].sort(
            (a, b) =>
              (RATE_TYPE_ORDER[a.rateType] ?? 9) - (RATE_TYPE_ORDER[b.rateType] ?? 9) ||
              firstNumber(a.label) - firstNumber(b.label) ||
              a.label.localeCompare(b.label) ||
              a.purpose.localeCompare(b.purpose),
          ),
        }));

      return {
        date,
        observedAt: bucket.observedAt,
        totalCount: bucket.events.length,
        upCount,
        downCount,
        groups,
      };
    });

  // Identify tracked sources that have baseline products recorded but no rate changes yet.
  const sourcesWithChanges = new Set(
    rateEvents
      .map((e) => productsById.get(e.productId)?.sourceId)
      .filter((s): s is string => Boolean(s)),
  );
  const productsBySource = new Map<string, ProductSummary[]>();
  for (const product of index.products) {
    if (!product.tracked) continue;
    productsBySource.set(product.sourceId, [
      ...(productsBySource.get(product.sourceId) ?? []),
      product,
    ]);
  }
  const baselineSources: JpBaselineSource[] = [...productsBySource.entries()]
    .filter(([sourceId]) => !sourcesWithChanges.has(sourceId))
    .sort(([a], [b]) => (SOURCE_ORDER.get(a) ?? 99) - (SOURCE_ORDER.get(b) ?? 99))
    .map(([sourceId, list]) => ({
      sourceId,
      bank: list[0].bank,
      basisLabel: BASIS_LABELS[list[0].basis],
      firstObservedAt: list
        .map((p) => p.firstObservedAt)
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0],
      productCount: list.length,
    }));

  return { days, baselineSources };
}

export function summarizeBankGroup(group: JpDiffBankGroup): string {
  const parts: string[] = [];
  const variable = group.rows.filter((r) => r.rateType === 'Variable');
  if (variable.length === 1) {
    const v = variable[0];
    parts.push(
      v.before !== null && v.after !== null
        ? `Variable ${formatBps(v.deltaBps)} (${v.before.toFixed(3)}% → ${v.after.toFixed(3)}%)`
        : `Variable ${formatBps(v.deltaBps)}`,
    );
  } else if (variable.length > 1) {
    const bps = variable.map((r) => r.deltaBps);
    const lo = Math.min(...bps),
      hi = Math.max(...bps);
    parts.push(
      lo === hi ? `Variable ${formatBps(lo)}` : `Variable ${formatBps(lo)} to ${formatBps(hi)}`,
    );
  }
  const fixed = group.rows.filter((r) => r.rateType !== 'Variable');
  if (fixed.length) {
    const bps = fixed.map((r) => r.deltaBps);
    const lo = Math.min(...bps),
      hi = Math.max(...bps);
    const range = lo === hi ? formatBps(lo) : `${formatBps(lo)} to ${formatBps(hi)}`;
    parts.push(`${fixed.length} fixed ${fixed.length === 1 ? 'term' : 'terms'} ${range}`);
  }
  return parts.join(' · ');
}
