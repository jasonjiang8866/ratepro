import { describe, expect, it } from 'vitest';
import feed from './fixtures/feed.json';
import { dbsHdbLimits, parseDbsHdbInputs } from '../src/lib/dbs-hdb';
import type { SoraFixing } from '../src/lib/benchmarks';
import { docomoLtv, propertyPriceYen } from '../src/lib/docomo-ltv';
import { calculateRefinancePlan } from '../src/lib/refinance';
import { JP_SOURCES } from '../src/lib/japan-rates';
import type { JpComparisonItem } from '../src/lib/japan-comparison';
import { jpRefinanceOffer, sgRefinanceOffer, type OfferResult } from '../src/lib/refinance-offer';
import { OfferSchema, soraFormula, type Offer } from '../src/lib/schema';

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
const cpf = { ...OfferSchema.parse(feed.offers.find((o) => o.sourceId === 'dbs-hdb')), observedAt };
const dbsQuote = (balance: number, years: number, age: number, valuation: number, offer = cpf) =>
  sgRefinanceOffer(offer, balance, years, now, null, 0, { age, valuation });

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
    expect(quote(dbsQuote(200000, 25, 40, 400000)).resets).toEqual([
      { afterYears: 3, rate: 2.2 },
      { afterYears: 5, rate: 2.4 },
    ]);
    expect(quote(dbsQuote(200000, 5, 40, 400000)).resets).toBeUndefined();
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
    const term = (band: string) =>
      jp({ term: band, kind: 'Full-term fixed' }, band.includes('LTV') ? 'jp-flat35' : 'jp-mufg');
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
  it('keeps the JHF ≤90% refinance rate for every LTV and still checks maturity and freshness', () => {
    const fixed = { term: '21~35年 · LTV ≤90% rule', kind: 'Full-term fixed' } as const;
    const flat = jp(fixed, 'jp-flat35');
    for (const price of [undefined, 40000000, 30000000, 25000000]) {
      const result = quote(jpRefinanceOffer(flat, 30000000, 25, now, price));
      expect(result.fields.newInitialRate).toBe('1.5');
      expect(result.note).toMatch(/regardless of LTV/);
    }
    expect(map(flat, 20).ok).toBe(false);
    expect(map(flat, 36).ok).toBe(false);
    expect(map(jp(fixed, 'jp-mufg')).ok).toBe(false);
    flat.observation.publicationMonth = '2026-12';
    expect(map(flat).ok).toBe(false);
  });
  it('keeps purchase-only LTV surcharges out of au Jibun refinancing', () => {
    expect(map(jp({}, 'jp-au-jibun'), 36).ok).toBe(false);
    const au = jp(
      {},
      'jp-au-jibun',
      'The published purchase rate covers borrowing up to 80% of the property price. Above 80%, add 0.045 percentage points. Borrowing for 35 years and 1 month or longer adds 0.1 percentage points to the refinance rate.',
    );
    expect(quote(map(au, 36)).fields.newInitialRate).toBe('1.6');
    expect(quote(jpRefinanceOffer(au, 30000000, 35, now, 25000000)).fields.newInitialRate).toBe(
      '1.5',
    );
    expect(map(jp({ term: 'LTV ≤80%' }, 'jp-au-jibun')).ok).toBe(false);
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

const premiums =
  'Terms over 35 and up to 40 years add 0.07 percentage points. Terms over 40 and up to 50 years add 0.15 percentage points.';

function docomo(index: number, conditions = premiums) {
  const item = jp({}, 'jp-docomo-smtb', conditions);
  item.observation.rates = (
    [
      ['80', 'LTV ≤80%', 1.75],
      ['80-90', '80% < LTV ≤90%', 2],
      ['90-100', '90% < LTV ≤100%', 2.25],
      ['-over100', 'LTV >100%', 2.5],
    ] as const
  ).map(([slug, term, annualRate]) => ({
    ...item.rate,
    id: 'jp-docomo-smtb-refinance-variable-ltv' + slug,
    term,
    annualRate,
  }));
  item.rate = item.observation.rates[index];
  return item;
}

describe('DOCOMO refinance LTV', () => {
  const mapped = (balance: number, price?: number, years = 25) =>
    [0, 1, 2, 3].map((i) => jpRefinanceOffer(docomo(i), balance, years, now, price));
  it.each([
    [31999999, 0],
    [32000000, 0],
    [32000001, 1],
    [35999999, 1],
    [36000000, 1],
    [36000001, 2],
    [39999999, 2],
    [40000000, 2],
    [40000001, 3],
  ])('matches exactly one tier at ¥%i against ¥40m', (balance, index) => {
    const results = mapped(balance, 40000000);
    expect(results.map((r) => r.ok)).toEqual([0, 1, 2, 3].map((i) => i === index));
    expect(quote(results[index]).fields.newInitialRate).toBe(['1.75', '2', '2.25', '2.5'][index]);
  });
  it('distinguishes near-boundary display values and handles grouped yen without guessing', () => {
    expect(propertyPriceYen(' 32,000,000 ')).toBe(32000000);
    for (const raw of ['', '32,00,000', '￥32000000', '3.2e7', '-1', '1.5', 'Infinity'])
      expect(propertyPriceYen(raw)).toBeNaN();
    for (const percent of [80, 90, 100]) {
      const balance = 400000 * percent;
      expect(docomoLtv(balance - 1, 40000000)).toMatchObject({
        display: 'just below ' + percent + '%',
      });
      expect(docomoLtv(balance, 40000000)).toMatchObject({ display: percent + '%' });
      expect(docomoLtv(balance + 1, 40000000)).toMatchObject({
        display: 'just above ' + percent + '%',
      });
    }
  });
  it('blocks every band on absent, invalid or fractional yen inputs', () => {
    for (const price of [undefined, 0, -1, NaN, Infinity, 40000000.5, Number.MAX_SAFE_INTEGER + 1])
      expect(mapped(30000000, price).every((r) => !r.ok)).toBe(true);
    for (const balance of [0, -1, NaN, Infinity, 1e9 + 1, 32000000.1])
      expect(mapped(balance, 40000000).every((r) => !r.ok)).toBe(true);
  });
  it('keeps the quote stable within a band and invalidates it on either input crossing it', () => {
    const selected = quote(mapped(30000000, 32000000)[2]);
    expect(quote(mapped(31000000, 32000000)[2])).toEqual(selected);
    expect(quote(mapped(30000000, 31000000)[2])).toEqual(selected);
    expect(mapped(32000001, 32000000)[2]).toMatchObject({
      ok: false,
      reason: expect.stringContaining('LTV >100%'),
    });
    expect(mapped(30000000, 37500000)[2].ok).toBe(false);
    expect(mapped(30000000)[2].ok).toBe(false);
  });
  it.each([
    [35, 0],
    [36, 0.07],
    [40, 0.07],
    [41, 0.15],
    [50, 0.15],
  ])('applies the %i-year premium once, after choosing the published tier', (years, premium) => {
    for (const [index, price] of [40000000, 35000000, 32000000, 28000000].entries()) {
      const results = mapped(30000000, price, years);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const fields = quote(results[index]).fields;
      expect(Number(fields.newInitialRate)).toBeCloseTo(docomo(index).rate.annualRate + premium, 8);
      expect(fields.newThereafterRate).toBe(fields.newInitialRate);
      expect(fields.rateAddonBps).toBe('0');
    }
  });
  it('refuses unknown, incomplete or contradictory data and ambiguous premiums', () => {
    const resolve = (item: JpComparisonItem) => jpRefinanceOffer(item, 30000000, 36, now, 32000000);
    for (const conditions of ['No premium terms.', premiums + ' ' + premiums])
      expect(resolve(docomo(2, conditions))).toMatchObject({
        ok: false,
        reason: expect.stringContaining('long-term'),
      });
    expect(mapped(30000000, 32000000, 51).some((r) => r.ok)).toBe(false);
    for (const mutate of [
      (rows: JpRate[]) => rows.pop(),
      (rows: JpRate[]) => rows.push({ ...rows[2], id: rows[2].id + '-extra' }),
      (rows: JpRate[]) => (rows[2].term = 'LTV ≤100%'),
      (rows: JpRate[]) => (rows[1].term = rows[2].term),
      (rows: JpRate[]) => (rows[0].id = 'jp-docomo-smtb-unknown'),
      (rows: JpRate[]) => (rows[2].purpose = 'Purchase' as const),
    ]) {
      const item = docomo(2);
      mutate(item.observation.rates);
      expect(resolve(item).ok).toBe(false);
    }
    const item = docomo(2);
    item.rate.annualRate = 2.315;
    item.observation.rates.reverse();
    item.observation.rates.unshift({
      ...item.rate,
      id: 'jp-docomo-smtb-purchase-variable-ltv90-100',
      purpose: 'Purchase',
      annualRate: 1,
    });
    expect(quote(resolve(item)).fields.newInitialRate).toBe('2.385');
  });
  it('honours the two-band layout only for a current pre-January publication', () => {
    const item = docomo(3);
    Object.assign(item.rate, {
      term: 'LTV >80%',
      id: 'jp-docomo-smtb-refinance-variable-ltv-over80',
    });
    item.observation.rates = [item.observation.rates[0], item.rate];
    expect(jpRefinanceOffer(item, 30000000, 25, now, 32000000).ok).toBe(false);
    const dec = new Date('2026-12-04T00:00:00Z');
    Object.assign(item.observation, { publicationMonth: '2026-12', observedAt: dec.toISOString() });
    expect(jpRefinanceOffer(item, 30000000, 25, dec, 32000000).ok).toBe(true);
    expect(jpRefinanceOffer(item, 30000000, 25, dec, 37500000).ok).toBe(false);
    expect(jpRefinanceOffer(item, 30000000, 25, now, 32000000).ok).toBe(false);
  });
  it('reproduces the 36-payment interest gap using the two correctly matched quotes', () => {
    const initial = (price: number, index: number) =>
      Number(quote(mapped(30000000, price)[index]).fields.newInitialRate);
    const rate = initial(32000000, 2);
    const plan = calculateRefinancePlan({
      market: 'JP',
      principal: 30000000,
      years: 25,
      horizonYears: 3,
      currentRate: initial(40000000, 0),
      newInitialRate: rate,
      newThereafterRate: rate,
      initialPeriodYears: 0,
      rateAddonBps: 0,
      upfrontFees: 0,
      cashRebate: 0,
      clawbackOrPenalty: 0,
    });
    expect(plan?.current.horizonInterest).toBeCloseTo(1500469.67, 2);
    expect(plan?.next.horizonInterest).toBeCloseTo(1934989.88, 2);
    expect(plan?.horizonInterestSaved).toBeCloseTo(-434520.21, 2);
  });
});

describe('DBS HDB CPF-OA age, tenure and valuation', () => {
  it.each([
    [40, 25, 299999.99, true],
    [40, 25, 300000, true],
    [40, 25, 300000.01, false],
    [41, 25, 219999.99, true],
    [41, 25, 220000, true],
    [41, 25, 220000.01, false],
    [39, 26, 220000, false],
    [40, 26, 220000, true],
    [35, 30, 220000, false],
    [36, 30, 220000, true],
    [36, 30, 220000.01, false],
    [36, 31, 200000, false],
    [40, 25, 99999.99, false],
    [40, 25, 100000, true],
  ])('checks age %i plus %i years and S$%f on S$400k', (age, years, amount, accepted) => {
    expect(dbsQuote(amount, years, age, 400000).ok).toBe(accepted);
  });
  it('checks the exact cap before rounding and rechecks both amounts and age', () => {
    const mapped = (age: number, valuation: number) => dbsQuote(300000, 25, age, valuation);
    const first = quote(mapped(40, 400000));
    expect(first.note).toContain('Confirm refinancing eligibility');
    expect(quote(mapped(39, 400000.01))).toEqual(first);
    expect(mapped(40, 399999.99).ok).toBe(false);
    expect(mapped(41, 400000).ok).toBe(false);
    expect(quote(mapped(41, 600000))).toEqual(first);
    expect(dbsHdbLimits(300000.01, 25, { age: 40, valuation: 400000 }).summary).toContain(
      'just above 75%',
    );
    expect(dbsHdbLimits(219999.99, 25, { age: 41, valuation: 400000 }).summary).toContain(
      'just below 55%',
    );
    expect(dbsQuote(300000.001, 25, 40, 400000).ok).toBe(false);
    expect(dbsQuote(300000, 25.1, 40, 600000).ok).toBe(false);
  });
  it('never guesses missing, malformed or unsafe personal inputs', () => {
    expect(sgRefinanceOffer(cpf, 200000, 25, now).ok).toBe(false);
    expect(parseDbsHdbInputs(' 40 ', ' 400,000.01 ')).toEqual({ age: 40, valuation: 400000.01 });
    for (const age of [NaN, Infinity, -1, 0, 17, 40.5, 121])
      expect(dbsQuote(200000, 25, age, 400000).ok).toBe(false);
    for (const valuation of [NaN, Infinity, -1, 0, 400000.001, Number.MAX_SAFE_INTEGER])
      expect(dbsQuote(200000, 25, 40, valuation).ok).toBe(false);
    for (const raw of ['', '4e1', '40.0', '-40', '+40'])
      expect(parseDbsHdbInputs(raw, '400000').age).toBeNaN();
    for (const raw of ['', '-400000', '400,00', '4e5', '400000.001', 'S$400000'])
      expect(parseDbsHdbInputs('40', raw).valuation).toBeNaN();
  });
  it('cannot borrow these limits from an unknown, changed, stale or imported row', () => {
    for (const patch of [
      { terms: 'CPF-OA' },
      { terms: cpf.terms.replace('75%', '80%') },
      { terms: cpf.terms.replace('> 65', '≥ 65') },
      { terms: cpf.terms + ' ' + cpf.terms },
      { id: 'dbs-hdb-unverified' },
      { property: 'Private' as const },
      { sourceId: 'dbs-green' as const },
      { observedAt: '2026-12-01T00:00:00Z' },
      { method: 'imported' as const },
    ])
      expect(dbsQuote(200000, 25, 40, 400000, { ...cpf, ...patch }).ok).toBe(false);
    expect(sgRefinanceOffer(sg, 200000, 25, now, fixing, 0, { age: NaN, valuation: 0 })).toEqual(
      sgRefinanceOffer(sg, 200000, 25, now, fixing),
    );
  });
});
