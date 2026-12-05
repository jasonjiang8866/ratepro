import { describe, expect, it } from 'vitest';
import {
  calculateRefinancePlan,
  defaultRefinanceDraft,
  formatBreakEven,
  monthlyPayment,
  type RefinanceInput,
} from '../src/lib/refinance';

const sgBase: RefinanceInput = {
  market: 'SG',
  principal: 500_000,
  years: 25,
  horizonYears: 3,
  currentRate: 3.2,
  newInitialRate: 2.4,
  initialPeriodYears: 2,
  newThereafterRate: 2.8,
  rateAddonBps: 0,
  upfrontFees: 2_500,
  cashRebate: 2_000,
  clawbackOrPenalty: 0,
};

const jpBase: RefinanceInput = {
  market: 'JP',
  principal: 30_000_000,
  years: 35,
  horizonYears: 5,
  currentRate: 2.0,
  newInitialRate: 1.445,
  initialPeriodYears: 0,
  newThereafterRate: 1.445,
  rateAddonBps: 0,
  upfrontFees: 660_000,
  cashRebate: 0,
  clawbackOrPenalty: 0,
};

describe('Refinance break-even and horizon total-cost engine', () => {
  it('computes exact SG two-stage re-amortisation, interest savings, and break-even month', () => {
    const plan = calculateRefinancePlan(sgBase)!;
    expect(plan).not.toBeNull();
    expect(plan.netSwitchingCost).toBe(500);
    expect(plan.next.hasRateReset).toBe(true);
    expect(plan.next.initialMonthly).toBeCloseTo(monthlyPayment(500_000, 2.4, 300), 6);
    expect(plan.next.thereafterMonthly).toBeGreaterThan(plan.next.initialMonthly);
    expect(plan.initialMonthlyDelta).toBeLessThan(0);
    // ~80 bps on S$500k saves ~S$333/month in interest -> S$500 net fee breaks even in month 2.
    expect(plan.interestBreakEvenMonth).toBe(2);
    expect(plan.cashflowBreakEvenMonth).toBe(3);
    expect(plan.horizonNetEconomicSaving).toBeGreaterThan(8_500);
    expect(plan.yearly.map((r) => r.year)).toEqual([1, 2, 3]);
    // True economic identity: interest saved == cashflow saved + extra principal paid down.
    const extraPrincipalPaid = plan.next.horizonPrincipal - plan.current.horizonPrincipal;
    expect(
      plan.current.horizonCashOutflow - plan.next.horizonCashOutflow + extraPrincipalPaid,
    ).toBeCloseTo(plan.horizonInterestSaved, 4);
  });

  it('models Japan 2.2% upfront fee vs guarantee-in-rate / Danshin rider add-ons accurately', () => {
    const feePlan = calculateRefinancePlan(jpBase)!;
    expect(feePlan.netSwitchingCost).toBe(660_000);
    expect(feePlan.next.hasRateReset).toBe(false);
    // ~55.5 bps on ¥30M saves ~¥13,875/mo in interest -> ~¥660k breaks even around year 4 (month 50-54).
    expect(feePlan.interestBreakEvenMonth).toBeGreaterThan(45);
    expect(feePlan.interestBreakEvenMonth).toBeLessThan(60);
    expect(feePlan.horizonNetEconomicSaving).toBeGreaterThan(0);

    const duetPlan = calculateRefinancePlan({
      ...jpBase,
      rateAddonBps: 18,
    })!;
    expect(duetPlan.effectiveInitialRate).toBeCloseTo(1.625, 4);
    expect(duetPlan.horizonInterestSaved).toBeLessThan(feePlan.horizonInterestSaved);
    expect(duetPlan.interestBreakEvenMonth!).toBeGreaterThan(feePlan.interestBreakEvenMonth!);
  });

  it('returns null break-even when refinancing costs more than staying put', () => {
    const worse = calculateRefinancePlan({
      ...sgBase,
      newInitialRate: 3.5,
      newThereafterRate: 3.8,
      upfrontFees: 3_000,
      cashRebate: 0,
    })!;
    expect(worse.interestBreakEvenMonth).toBeNull();
    expect(worse.cashflowBreakEvenMonth).toBeNull();
    expect(worse.horizonNetEconomicSaving).toBeLessThan(0);
  });

  it('handles zero interest rate and rebate-exceeds-fees immediate break-even', () => {
    const zeroRate = calculateRefinancePlan({
      ...sgBase,
      currentRate: 1.0,
      newInitialRate: 0,
      initialPeriodYears: 0,
      newThereafterRate: 0,
      upfrontFees: 1_000,
      cashRebate: 1_500,
    })!;
    expect(zeroRate.netSwitchingCost).toBe(-500);
    expect(zeroRate.next.horizonInterest).toBe(0);
    expect(zeroRate.interestBreakEvenMonth).toBe(0);
    expect(zeroRate.cashflowBreakEvenMonth).toBe(0);
  });

  it('rejects out-of-range or NaN inputs fail-closed and formats break-even labels clearly', () => {
    expect(calculateRefinancePlan({ ...sgBase, principal: 0 })).toBeNull();
    expect(calculateRefinancePlan({ ...sgBase, years: 36 })).toBeNull();
    expect(calculateRefinancePlan({ ...jpBase, years: 50 })).not.toBeNull();
    expect(calculateRefinancePlan({ ...jpBase, years: 51 })).toBeNull();
    expect(calculateRefinancePlan({ ...sgBase, horizonYears: 30 })).toBeNull();
    expect(calculateRefinancePlan({ ...sgBase, currentRate: Number.NaN })).toBeNull();
    expect(calculateRefinancePlan({ ...sgBase, upfrontFees: -1 })).toBeNull();

    expect(formatBreakEven(null)).toMatch(/Does not break even/);
    expect(formatBreakEven(0)).toMatch(/Immediate/);
    expect(formatBreakEven(5)).toBe('Month 5 (5 months)');
    expect(formatBreakEven(24)).toBe('Month 24 (2 years)');
    expect(formatBreakEven(52)).toBe('Month 52 (4y 4m)');

    expect(defaultRefinanceDraft('SG', 500_000).upfrontFees).toBe('2500');
    expect(defaultRefinanceDraft('JP', 30_000_000).upfrontFees).toBe('660000');
  });
});
