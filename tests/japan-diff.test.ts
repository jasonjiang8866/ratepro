import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { AnalyticsIndexSchema, type AnalyticsIndex } from '../src/lib/history';
import {
  buildJapanRateDayDiffs,
  formatBps,
  formatJpRateDay,
  formatRatePercent,
  summarizeBankGroup,
} from '../src/lib/japan-diff';

// A newer change intentionally makes the old before/after pair unknowable.
const jpIndex = AnalyticsIndexSchema.parse(
  JSON.parse(readFileSync('tests/fixtures/open-data/jp-analytics.json', 'utf8')),
);
const published = AnalyticsIndexSchema.parse(
  JSON.parse(readFileSync('public/data/analytics/v1/JP/index.json', 'utf8')),
);

describe('Japan monthly rate-day diff', () => {
  it('groups real JP analytics events by Japan calendar date, bank and basis without mixing purposes', () => {
    const { days } = buildJapanRateDayDiffs(jpIndex, 'Purchase');
    expect(days.length).toBeGreaterThanOrEqual(1);
    const dec1 = days.find((d) => d.date === '2026-12-01')!;
    expect(dec1).toBeDefined();
    expect(dec1.upCount).toBe(2);
    expect(dec1.downCount).toBe(17);
    expect(dec1.groups.map((g) => g.sourceId)).toEqual(['jp-mufg', 'jp-smbc']);
    expect(dec1.groups.every((g) => g.rows.every((r) => r.purpose === 'Purchase'))).toBe(true);

    const mufgVar = dec1.groups[0].rows.find((r) => r.rateType === 'Variable')!;
    expect(mufgVar).toMatchObject({
      delta: 0.25,
      deltaBps: 25,
      before: 1.195,
      after: 1.445,
      kind: 'rate-up',
    });

    const mufgFixed10 = dec1.groups[0].rows.find((r) => r.label === '固定10年')!;
    expect(mufgFixed10).toMatchObject({
      delta: -0.3,
      deltaBps: -30,
      before: 3.89,
      after: 3.59,
      kind: 'rate-down',
    });

    expect(summarizeBankGroup(dec1.groups[0])).toBe(
      'Variable +25 bps (1.195% → 1.445%) · 7 fixed terms −30 bps to −16 bps',
    );
  });

  it('filters Refinance cleanly without leaking Purchase rows', () => {
    const { days } = buildJapanRateDayDiffs(jpIndex, 'Refinance');
    const dec1 = days.find((d) => d.date === '2026-12-01')!;
    expect(dec1.totalCount).toBe(20);
    expect(dec1.groups.every((g) => g.rows.every((r) => r.purpose === 'Refinance'))).toBe(true);
    const mufgRefiVar = dec1.groups[0].rows.find((r) => r.rateType === 'Variable')!;
    expect(mufgRefiVar).toMatchObject({ before: 1.245, after: 1.495, deltaBps: 25 });
  });

  it('does not fabricate before/after rates for older events superseded by a newer change', () => {
    const clone: AnalyticsIndex = structuredClone(jpIndex);
    const latestEvent = clone.recentEvents.find(
      (e) => e.productId === 'jp-mufg-purchase-variable-variable',
    )!;
    clone.recentEvents.push({
      ...latestEvent,
      id: 'a'.repeat(64),
      at: '2026-11-01T01:53:50.945Z',
      delta: 0.1,
    });
    const { days } = buildJapanRateDayDiffs(clone, 'Purchase');
    expect(days.map((d) => d.date)).toEqual(['2026-12-01', '2026-11-01']);
    const olderRow = days[1].groups[0].rows[0];
    expect(olderRow.deltaBps).toBe(10);
    expect(olderRow.before).toBeNull();
    expect(olderRow.after).toBeNull();
  });

  it('keeps the old delta but hides superseded values across the Tokyo year boundary', () => {
    const next = structuredClone(jpIndex);
    const productId = 'jp-mufg-purchase-initial-fixed-10';
    const event = next.recentEvents.find((e) => e.productId === productId)!;
    next.products.find((p) => p.productId === productId)!.latest = 3.43;
    next.recentEvents.push({
      ...event,
      id: 'b'.repeat(64),
      at: '2026-12-31T15:00:00Z',
      delta: -0.16,
    });
    const { days } = buildJapanRateDayDiffs(next, 'Purchase');
    expect(days.map((d) => d.date)).toEqual(['2027-01-01', '2026-12-01']);
    const [current, older] = days.map((day) =>
      day.groups.flatMap((g) => g.rows).find((r) => r.productId === productId),
    );
    expect(current).toMatchObject({ before: 3.59, after: 3.43, deltaBps: -16 });
    expect(older).toMatchObject({ before: null, after: null, deltaBps: -30 });
  });

  it('reports newly tracked sources with zero rate-change events as baseline sources', () => {
    const initialCoverage = {
      ...published,
      products: published.products.filter((p) => ['jp-flat35', 'jp-au-jibun'].includes(p.sourceId)),
      recentEvents: [],
    };
    const { baselineSources } = buildJapanRateDayDiffs(initialCoverage, 'Purchase');
    expect(baselineSources).toEqual([
      expect.objectContaining({
        sourceId: 'jp-flat35',
        bank: 'JHF Flat 35',
        basisLabel: 'Most-frequent rate · Shin-Kiko Danshin incl.',
        productCount: 8,
      }),
      expect.objectContaining({
        sourceId: 'jp-au-jibun',
        bank: 'au Jibun Bank',
        basisLabel: 'Applied rate',
        productCount: 2,
      }),
    ]);
  });

  it('formats basis points, percentages and JST rate days consistently', () => {
    expect(formatBps(25)).toBe('+25 bps');
    expect(formatBps(-30)).toBe('−30 bps');
    expect(formatBps(0)).toBe('0 bps');
    expect(formatRatePercent(1.445)).toBe('1.445%');
    expect(formatRatePercent(null)).toBe('—');
    expect(formatJpRateDay('2026-12-01')).toBe('1 Dec 2026');
  });
});
