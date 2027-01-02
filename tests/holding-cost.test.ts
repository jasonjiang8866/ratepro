import { describe, expect, it } from 'vitest';
import { calculateHoldingCosts, type ExitTerms } from '../src/lib/holding-cost';
import { defaultRefinanceDraft, type RefinanceInput } from '../src/lib/refinance';

const loan: RefinanceInput = {
  market: 'SG',
  principal: 120000,
  years: 10,
  horizonYears: 3,
  currentRate: 0,
  newInitialRate: 0,
  newThereafterRate: 0,
  initialPeriodYears: 0,
  rateAddonBps: 0,
  upfrontFees: 2500,
  cashRebate: 2000,
  clawbackOrPenalty: 100,
};
const exit: ExitTerms = {
  stay: { lockedMonths: 37, penaltyPct: 1 },
  reprice: { lockedMonths: 36, penaltyPct: 1.5 },
  refinance: { lockedMonths: 48, penaltyPct: 2 },
  rebateMonths: 37,
};

describe('Same-balance holding cost', () => {
  it('counts each cash charge once and excludes principal at 0%', () => {
    const { costs } = calculateHoldingCosts(loan, 0, 800);
    expect(costs?.stay).toMatchObject({ total: 0, endingBalance: 84000 });
    expect(costs?.reprice).toMatchObject({ total: 800, saved: -800 });
    expect(costs?.refinance).toMatchObject({
      total: 600,
      saved: -600,
      rebateReturned: 0,
      penalty: 0,
    });
  });

  it('compares against the cost of redeeming the existing loan, using residual debt', () => {
    const { plan, costs } = calculateHoldingCosts(loan, 0, 800, exit);
    expect(costs?.stay).toMatchObject({ total: 840, penalty: 840 });
    expect(costs?.reprice).toMatchObject({ total: 800, penalty: 0, saved: 40 });
    expect(costs?.refinance).toMatchObject({
      total: 4280,
      penalty: 1680,
      rebateReturned: 2000,
      saved: -3440,
    });
    expect(plan?.horizonNetEconomicSaving).toBe(-600);
    expect(plan?.monthly[0].cashFlowSaving).toBe(-600);
  });

  it('expires lock and rebate windows independently at the exact month boundary', () => {
    for (const [lockedMonths, rebateMonths, penalty, rebateReturned] of [
      [35, 35, 0, 0],
      [36, 36, 0, 0],
      [37, 36, 1680, 0],
      [36, 37, 0, 2000],
    ]) {
      const { costs } = calculateHoldingCosts(loan, 0, 0, {
        ...exit,
        refinance: { lockedMonths, penaltyPct: 2 },
        rebateMonths,
      });
      expect(costs?.refinance).toMatchObject({ penalty, rebateReturned });
    }
  });
  it('excludes early settlement charges at maturity and preserves a net credit', () => {
    const { costs } = calculateHoldingCosts({ ...loan, years: 3, upfrontFees: 0 }, 0, 0, exit);
    expect(costs?.refinance).toMatchObject({ total: -1900, saved: 1900, endingBalance: 0 });
  });
  it.each(['SG', 'JP'] as const)(
    'reconciles instalments plus balance and isolates the reset for %s',
    (market) => {
      const input = {
        ...loan,
        market,
        principal: market === 'SG' ? 500000 : 30000000,
        currentRate: 3.2,
        newInitialRate: 2.4,
        initialPeriodYears: 2,
        newThereafterRate: 4.8,
        rateAddonBps: 50,
      };
      expect(defaultRefinanceDraft(market, input.principal).horizonYears).toBe('3');
      const { plan, costs } = calculateHoldingCosts(input, 3.2, 800);
      expect(plan?.rateResetMonth).toBe(25);
      expect(costs?.reprice.saved).toBeCloseTo(-800, 6);
      expect(costs?.refinance.total).toBeCloseTo(
        plan!.next.horizonCashOutflow + plan!.next.endingBalance - input.principal + 600,
        6,
      );
      expect(costs?.refinance.saved).toBeCloseTo(plan!.horizonNetEconomicSaving, 6);
      expect(costs?.refinance.saved).not.toBeCloseTo(plan!.horizonCashFlowSaving, 2);
    },
  );
  it('suppresses invalid comparisons without dropping a valid two-loan plan', () => {
    for (const invalid of [
      { ...exit, rebateMonths: NaN },
      { ...exit, reprice: { lockedMonths: 36.1, penaltyPct: 2 } },
      { ...exit, stay: { lockedMonths: -1, penaltyPct: 3 } },
      { ...exit, refinance: { lockedMonths: 0, penaltyPct: 101 } },
    ]) {
      const result = calculateHoldingCosts(loan, 0, 0, invalid);
      expect(result.plan).toBeTruthy();
      expect(result.costs).toBeNull();
    }
    for (const [rate, fee] of [
      [NaN, 0],
      [31, 0],
      [1, -1],
      [2, Infinity],
    ]) {
      expect(calculateHoldingCosts(loan, rate, fee).costs).toBeNull();
    }
    expect(calculateHoldingCosts({ ...loan, horizonYears: 1.1 }, 0, 0)).toEqual({
      plan: null,
      costs: null,
    });
  });
});

describe('Published multi-period offers', () => {
  const staged: RefinanceInput = {
    ...loan,
    years: 6,
    horizonYears: 6,
    newInitialRate: 0,
    initialPeriodYears: 2,
    newThereafterRate: 6,
    additionalResets: [{ afterYears: 3, rate: 0 }],
  };

  it('recalculates payments on the outstanding balance at both boundaries', () => {
    const { plan, costs } = calculateHoldingCosts(staged, 0, 800);
    // 24 payments at 0%, then twelve at 6%. The final 36 payments have zero interest.
    const monthly = (80000 * 0.005) / (1 - 1.005 ** -48);
    const balance = 80000 * 1.005 ** 12 - (monthly * (1.005 ** 12 - 1)) / 0.005;
    expect(plan?.rateResets.map((r) => r.month)).toEqual([25, 37]);
    expect(plan?.rateResets[0].monthly).toBeCloseTo(monthly, 6);
    expect(plan?.rateResets[1].monthly).toBeCloseTo(balance / 36, 6);
    expect(plan?.monthly[24].netEconomicSaving).toBeCloseTo(-600, 6);
    expect(plan?.monthly[25].netEconomicSaving).toBeCloseTo(-1000, 6);
    expect(plan?.monthly[36].netEconomicSaving).toBeCloseTo(plan!.monthly[72].netEconomicSaving, 6);
    expect(costs?.refinance.interest).toBeCloseTo(12 * monthly + balance - 80000, 6);
    expect(costs?.refinance.endingBalance).toBe(0);
    expect(costs?.reprice.interest).toBe(0);
    expect(costs?.reprice.total).toBe(800);
  });

  it('applies extra stress once to each stage and skips unchanged rates', () => {
    const { plan } = calculateHoldingCosts({ ...staged, rateAddonBps: 50 }, 0, 0);
    expect(plan?.rateResets.map((r) => [r.fromRate, r.toRate])).toEqual([
      [0.5, 6.5],
      [6.5, 0.5],
    ]);
    const flat = calculateHoldingCosts({ ...staged, newInitialRate: 6 }, 0, 0).plan;
    expect(flat?.rateResetMonth).toBe(37);
    expect(flat?.rateResets).toHaveLength(1);
  });

  it('does not flatten invalid, unordered or out-of-term stages', () => {
    for (const additionalResets of [
      [{ afterYears: 2, rate: 2 }],
      [
        { afterYears: 3, rate: 2 },
        { afterYears: 3, rate: 3 },
      ],
      [
        { afterYears: 4, rate: 2 },
        { afterYears: 3, rate: 3 },
      ],
      [{ afterYears: 6, rate: 2 }],
      [{ afterYears: 3.5, rate: 2 }],
      [{ afterYears: 3, rate: NaN }],
      [{ afterYears: 3, rate: 31 }],
    ])
      expect(calculateHoldingCosts({ ...staged, additionalResets }, 0, 0).plan).toBeNull();
  });
});
