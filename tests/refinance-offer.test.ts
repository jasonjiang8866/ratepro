import { describe, expect, it } from 'vitest';
import type { SoraFixing } from '../src/lib/benchmarks';
import { JP_SOURCES } from '../src/lib/japan-rates';
import type { JpComparisonItem } from '../src/lib/japan-comparison';
import { jpRefinanceOffer, sgRefinanceOffer, type OfferResult } from '../src/lib/refinance-offer';
import { soraFormula, type Offer } from '../src/lib/schema';

const now = new Date('2027-01-02T00:00:00Z');
const observedAt = now.toISOString();
function quote(r: OfferResult) {
  if (!r.ok) throw Error(r.reason);
  return r.quote;
}
const fixing: SoraFixing = {
  valueDate: '2026-12-30',
  publicationDate: '2026-12-31',
  sora: 1.25,
  comp1m: 1.5,
  comp3m: 2,
  comp6m: null,
};
const sora = (label: string, spread: number, tenor: '1M' | '3M' = '3M') => ({
  label,
  rate: null,
  formula: soraFormula(tenor, spread),
  benchmark: { name: 'SORA' as const, tenor, spread },
});
const sg: Offer = {
  id: 'maybank-test',
  sourceId: 'maybank',
  bank: 'Maybank',
  name: 'Synthetic loan',
  purpose: ['Refinance'],
  property: 'Private',
  construction: 'Completed',
  kind: 'Floating',
  lockYears: 2,
  minLoan: 100000,
  maxLoanExclusive: 500000,
  method: 'collector',
  observedAt,
  terms: 'Minimum tenure 5 years.',
  stages: [sora('Year 1 to Year 3', 0.7), sora('Thereafter', 1)],
};
describe('SG refinance offer mapping', () => {
  it('requires opt-in, matches tenor, applies the stress and floor once, and separates lock from repricing', () => {
    expect(sgRefinanceOffer(sg, 100000, 25, now).ok).toBe(false);
    const result = quote(sgRefinanceOffer({ ...sg, rateFloor: 2.5 }, 100000, 25, now, fixing, -25));
    expect(result.lockMonths).toBe(24);
    expect(result.fields).toEqual({
      newInitialRate: '2.5',
      initialPeriodYears: '3',
      newThereafterRate: '2.75',
      rateAddonBps: '0',
    });
    expect(result.note).toMatch(/3M SORA 2%.*-25 bps.*floor/);
    expect(sg.stages[0].rate).toBeNull();
  });
  it('leaves a fixed-to-SORA reset blank until a fixing or an explicit assumption is available', () => {
    const fixed: Offer = {
      ...sg,
      kind: 'Fixed',
      stages: [
        { label: 'Year 1', rate: 2, formula: 'Fixed' },
        { label: 'Year 2', rate: 2, formula: 'Fixed' },
        sora('Thereafter', 1, '1M'),
      ],
    };
    const map = (f: SoraFixing | null) => quote(sgRefinanceOffer(fixed, 300000, 25, now, f, 25));
    expect(map(null).fields).toMatchObject({
      newInitialRate: '2',
      initialPeriodYears: '2',
      newThereafterRate: '',
    });
    expect(map(fixing).fields).toMatchObject({ newInitialRate: '2', newThereafterRate: '2.75' });
  });
  it('retains every applicable rate change for SORA and CPF-OA schedules', () => {
    const multi = {
      ...sg,
      stages: [
        sora('Year 1', 0.7),
        sora('Year 2', 0.7),
        sora('Year 3', 0.8),
        sora('Year 4 and thereafter', 1),
      ],
    };
    expect(quote(sgRefinanceOffer(multi, 200000, 20, now, fixing)).resets).toEqual([
      { afterYears: 2, rate: 2.8 },
      { afterYears: 3, rate: 3 },
    ]);
    const cpf: Offer = {
      ...sg,
      bank: 'DBS',
      sourceId: 'dbs-hdb',
      terms: 'CPF-OA',
      stages: [
        { label: 'Years 1–3', rate: 1.88, formula: 'A' },
        { label: 'Years 4–5', rate: 2.2, formula: 'B' },
        { label: 'Thereafter', rate: 2.4, formula: 'C' },
      ],
    };
    expect(quote(sgRefinanceOffer(cpf, 200000, 25, now)).resets).toEqual([
      { afterYears: 3, rate: 2.2 },
      { afterYears: 5, rate: 2.4 },
    ]);
    expect(quote(sgRefinanceOffer(cpf, 200000, 5, now)).resets).toBeUndefined();
  });
  it('rejects unknown coverage, gaps, partial schedules, unverified, future, expired or out-of-tier inputs', () => {
    const patches: Partial<Offer>[] = [
      { method: 'imported' },
      { purpose: ['Purchase'] },
      { purpose: ['Confirm with lender'] },
      { construction: 'Under construction' },
      { effectiveFrom: '2027-01-03' },
      { effectiveUntil: '2027-01-01' },
      { observedAt: '2027-01-02T00:00:01Z' },
      { observedAt: '2026-12-25T23:59:59Z' },
      { stages: [sora('Year 1', 0.5)] },
      { stages: [sora('Year 1', 1), sora('Year 3 onwards', 1.2)] },
    ];
    for (const patch of patches)
      expect(sgRefinanceOffer({ ...sg, ...patch }, 100000, 20, now, fixing).ok).toBe(false);
    for (const [amount, years] of [
      [99999, 5],
      [500000, 25],
      [100000, 4],
      [NaN, 35],
      [100000, 25.5],
    ])
      expect(sgRefinanceOffer(sg, amount, years, now, fixing).ok).toBe(false);
    for (const publicationDate of ['2026-12-24', '2027-01-03'])
      expect(sgRefinanceOffer(sg, 100000, 25, now, { ...fixing, publicationDate }).ok).toBe(false);
  });
});
type JpRate = JpComparisonItem['rate'];
function jp(
  patch: Partial<JpRate> = {},
  id: JpComparisonItem['source']['id'] = 'jp-mufg',
  conditions = 'Synthetic refinance example',
): JpComparisonItem {
  const source = JP_SOURCES.find((s) => s.id === id)!;
  const rate: JpRate = {
    id: id + '-test',
    purpose: 'Refinance',
    label: 'Test loan',
    term: 'Variable',
    kind: 'Variable',
    annualRate: 1.5,
    referenceRate: 5,
    ...patch,
  };
  return {
    source,
    rate,
    observation: {
      sourceId: id,
      conditions,
      observedAt,
      publicationMonth: '2027-01',
      rates: [rate],
    },
  };
}
describe('JP refinance offer mapping', () => {
  const map = (item: JpComparisonItem, years = 35) => jpRefinanceOffer(item, 30000000, years, now);
  it('never uses the reference rate as the initial rate or the rate after a fixed period', () => {
    expect(quote(map(jp())).fields.newInitialRate).toBe('1.5');
    const fixed = jp({ term: '3年', kind: 'Initial fixed' });
    expect(quote(map(fixed)).fields).toEqual({
      newInitialRate: '1.5',
      initialPeriodYears: '3',
      newThereafterRate: '',
      rateAddonBps: '0',
    });
    expect(map(fixed, 2).ok).toBe(false);
  });
  it('checks both inclusive and exclusive boundaries for Japanese full-term rates', () => {
    const term = (band: string) => jp({ term: band, kind: 'Full-term fixed' });
    for (const [band, low, high] of [
      ['21~25年', 21, 25],
      ['10年超15年以内', 11, 15],
      ['15~20年 · LTV ≤90% rule', 15, 20],
    ] as const) {
      expect([low - 1, low, high, high + 1].map((y) => map(term(band), y).ok)).toEqual([
        false,
        true,
        true,
        false,
      ]);
    }
  });
  it('checks amount increments and term limits where quoted in the MUFG conditions', () => {
    const item = jp(
      {},
      'jp-mufg',
      '借入期間 2年以上40年以内 借入金額 500万円以上3億円以内(10万円単位)',
    );
    expect(map(item, 41).ok).toBe(false);
    expect(jpRefinanceOffer(item, 5000001, 25, now).ok).toBe(false);
    expect(jpRefinanceOffer(item, 5000000, 25, now).ok).toBe(true);
  });
  it('uses only unambiguous refinance premiums for longer terms', () => {
    const item = jp(
      {},
      'jp-docomo-smtb',
      'Terms over 35 and up to 40 years add 0.07 percentage points. Terms over 40 and up to 50 years add 0.15 percentage points.',
    );
    expect([35, 36, 40, 41].map((y) => quote(map(item, y)).fields.newInitialRate)).toEqual([
      '1.5',
      '1.57',
      '1.57',
      '1.65',
    ]);
    expect(map(jp({}, 'jp-au-jibun'), 36).ok).toBe(false);
    const au = jp(
      {},
      'jp-au-jibun',
      'Borrowing for 35 years and 1 month or longer adds 0.1 percentage points to the refinance rate.',
    );
    expect(quote(map(au, 36)).fields.newInitialRate).toBe('1.6');
  });
  it('rejects a purchase, changed row, mismatched source, prior month, future or overdue publication', () => {
    expect(map(jp({ purpose: 'Purchase' })).ok).toBe(false);
    const item = jp();
    expect(map({ ...item, rate: { ...item.rate, annualRate: 0.5 } }).ok).toBe(false);
    expect(map({ ...item, source: JP_SOURCES[1] }).ok).toBe(false);
    for (const patch of [
      { publicationMonth: '2026-12' },
      { publicationMonth: '2027-02' },
      { observedAt: '2026-12-30T00:00:00Z' },
      { observedAt: '2027-01-02T00:00:01Z' },
    ]) {
      expect(map({ ...item, observation: { ...item.observation, ...patch } }).ok).toBe(false);
    }
  });
});
