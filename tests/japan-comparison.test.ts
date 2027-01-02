import { describe, expect, it } from 'vitest';
import published from '../public/data/rates-jp.json';
import { JpFeedSchema } from '../src/lib/japan-rates';
import { japanComparisonItems, japanComparisonWarnings } from '../src/lib/japan-comparison';
import { defaultJapanScenario, scenarioFromJapanRate } from '../src/lib/japan-scenario';

// Isolate each warning from staggered publication dates in the daily feed.
const feed = JpFeedSchema.parse(published);
for (const observation of feed.observations) observation.publicationMonth = '2026-12';
const purchase = feed.observations.flatMap((o) => o.rates.filter((r) => r.purpose === 'Purchase'));
const mufg = purchase.find((r) => r.id.startsWith('jp-mufg') && r.kind === 'Variable')!;
const smbc = purchase.find((r) => r.id.startsWith('jp-smbc') && r.kind === 'Variable')!;

describe('Japan comparison contracts', () => {
  it('keeps selection order, deduplicates and bounds selection without sorting by headline price', () => {
    const ids = [smbc.id, mufg.id, smbc.id, ...purchase.map((r) => r.id)];
    const items = japanComparisonItems(feed, ids, 'Purchase');
    expect(items).toHaveLength(3);
    expect(items.slice(0, 2).map((i) => i.rate.id)).toEqual([smbc.id, mufg.id]);
    expect(new Set(items.map((i) => i.rate.id)).size).toBe(3);
  });

  it('rejects stale or foreign IDs and selections from the other borrowing purpose', () => {
    const refinance = feed.observations[0].rates.find((r) => r.purpose === 'Refinance')!;
    expect(
      japanComparisonItems(feed, ['removed', 'dbs-fixed', refinance.id, mufg.id], 'Purchase').map(
        (i) => i.rate.id,
      ),
    ).toEqual([mufg.id]);
    expect(japanComparisonItems(feed, [mufg.id], 'Refinance')).toEqual([]);
  });

  it('resolves current values and drops withdrawn rows after a feed update', () => {
    const next = structuredClone(feed);
    const row = next.observations[0].rates.find((r) => r.id === mufg.id)!;
    row.annualRate += 0.125;
    expect(japanComparisonItems(next, [mufg.id], 'Purchase')[0].rate.annualRate).toBe(
      mufg.annualRate + 0.125,
    );
    next.observations[0].rates = next.observations[0].rates.filter((r) => r.id !== mufg.id);
    expect(japanComparisonItems(next, [mufg.id], 'Purchase')).toEqual([]);
  });

  it('flags applied-versus-standard rates even when both rates are variable', () => {
    const items = japanComparisonItems(feed, [mufg.id, smbc.id], 'Purchase');
    expect(japanComparisonWarnings(items)).toEqual([
      expect.stringContaining('Different rate bases'),
    ]);
  });
  it('treats the au Jibun purchase LTV tier as an eligibility difference across applied rates', () => {
    const items = japanComparisonItems(
      feed,
      [mufg.id, 'jp-au-jibun-purchase-variable-ltv80'],
      'Purchase',
    );
    expect(japanComparisonWarnings(items)).toEqual([
      expect.stringContaining('Different borrowing conditions'),
    ]);
    expect(scenarioFromJapanRate(items[1])).toMatchObject({
      rate: items[1].rate.annualRate.toFixed(3),
      note: expect.stringContaining('LTV ≤80%'),
    });
  });

  it('distinguishes a headline illustration from a validated refinance estimate', () => {
    const [buy] = japanComparisonItems(
      feed,
      ['jp-docomo-smtb-purchase-variable-ltv80'],
      'Purchase',
    );
    const [refi] = japanComparisonItems(feed, ['jp-au-jibun-refinance-variable'], 'Refinance');
    expect(scenarioFromJapanRate(buy).note).toContain('Check LTV');
    expect(scenarioFromJapanRate(refi).note).toContain('longer-term surcharge');
  });
  it('labels the DOCOMO consultation minimum when comparing equal LTV tiers with au Jibun', () => {
    const items = japanComparisonItems(
      feed,
      ['jp-docomo-smtb-purchase-variable-ltv80', 'jp-au-jibun-purchase-variable-ltv80'],
      'Purchase',
    );
    expect(items).toHaveLength(2);
    expect(japanComparisonWarnings(items)).toEqual([
      expect.stringContaining('minimum for its consultation channel'),
    ]);
    expect(scenarioFromJapanRate(items[0]).note).toContain('LTV ≤80%');
  });

  it('keeps the basis warning when only one bank has crossed the JST year boundary', () => {
    const items = structuredClone(japanComparisonItems(feed, [mufg.id, smbc.id], 'Purchase'));
    items[0].observation.publicationMonth = '2027-01';
    expect(japanComparisonWarnings(items)).toEqual([
      expect.stringContaining('Different rate bases'),
      expect.stringContaining('Different publication months'),
    ]);
  });

  it('flags fixed-period and publication-month differences independently of rate basis', () => {
    const fixed = purchase.find((r) => r.id.startsWith('jp-mufg') && r.kind === 'Initial fixed')!;
    const items = structuredClone(japanComparisonItems(feed, [mufg.id, fixed.id], 'Purchase'));
    // Clone the second observation separately; both rows originally share one bank snapshot.
    items[1].observation = { ...items[1].observation, publicationMonth: '2026-10' };
    expect(japanComparisonWarnings(items)).toEqual([
      expect.stringContaining('Different rate types or fixed periods'),
      expect.stringContaining('Different publication months'),
    ]);
  });
});

describe('JPY starting scenario', () => {
  const flat = feed.observations.find((o) => o.sourceId === 'jp-flat35')!;
  const reference = flat.rates.find(
    (r) => r.id === 'jp-flat35-purchase-full-term-fixed-flat35-ltv90',
  )!;
  const now = new Date(flat.publicationMonth + '-15T03:00:00Z');
  const current = { ...feed, observations: [{ ...flat, observedAt: now.toISOString() }] };

  it('uses the 21–35 year full-term purchase rate and identifies the tier and funding month', () => {
    const scenario = defaultJapanScenario(current, now);
    expect(scenario.rate).toBe(reference.annualRate.toFixed(3));
    expect(scenario.note).toContain('JHF Flat 35');
    expect(scenario.note).toContain('LTV ≤90%');
    expect(scenario.note).toContain(flat.publicationMonth);
  });

  it('labels the illustrative fallback when the reference is absent, overdue, or from the previous JST month', () => {
    const fallback = { rate: '2.00', note: expect.stringContaining('Illustrative') };
    expect(defaultJapanScenario({ ...current, observations: [] }, now)).toEqual(fallback);
    expect(defaultJapanScenario(current, new Date(+now + 3 * 86400000))).toEqual(fallback);
    const nextMonth = new Date(now);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 1);
    const previousEvening = new Date(+nextMonth - 86400000).toISOString();
    expect(
      defaultJapanScenario(
        { ...feed, observations: [{ ...flat, observedAt: previousEvening }] },
        nextMonth,
      ),
    ).toEqual(fallback);
  });
});
