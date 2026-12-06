import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  calculateRefinancePlan,
  isAtBreakEven,
  summarizeBreakEven,
  type RefinanceInput,
} from '../src/lib/refinance';

const sg: RefinanceInput = {
  market: 'SG',
  principal: 500_000,
  years: 25,
  horizonYears: 3,
  currentRate: 3.2,
  newInitialRate: 2.4,
  initialPeriodYears: 2,
  newThereafterRate: 5,
  rateAddonBps: 0,
  upfrontFees: 2_500,
  cashRebate: 2_000,
  clawbackOrPenalty: 0,
};
const jp: RefinanceInput = {
  ...sg,
  market: 'JP',
  principal: 30_000_000,
  years: 35,
  horizonYears: 6,
  currentRate: 2,
  newInitialRate: 1.445,
  initialPeriodYears: 5,
  newThereafterRate: 3.5,
  upfrontFees: 660_000,
  cashRebate: 0,
};
const event = (month: number, kind: 'break-even' | 'return-to-loss') => ({ month, kind });
const close = (actual: number, expected: number, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

function plan(input: RefinanceInput) {
  const result = calculateRefinancePlan(input);
  assert.ok(result);
  return result;
}

describe('Full-term refinance break-even transitions', () => {
  it('SG: reproduces the 2/35 and 3/34 reset-shock crossings', () => {
    const p = plan(sg);
    assert.equal(p.rateResetMonth, 25);
    assert.equal(p.interestBreakEvenMonth, 2);
    assert.equal(p.cashflowBreakEvenMonth, 3);
    assert.deepEqual(p.interestBreakEven.events, [event(2, 'break-even'), event(35, 'return-to-loss')]);
    assert.deepEqual(p.cashflowBreakEven.events, [event(3, 'break-even'), event(34, 'return-to-loss')]);
    assert.equal(p.interestBreakEven.sustainedBreakEvenMonth, null);
    assert.equal(p.cashflowBreakEven.sustainedBreakEvenMonth, null);
    assert.deepEqual(p.monthly[0], { month: 0, netEconomicSaving: -500, cashFlowSaving: -500 });
    close(p.monthly[24].netEconomicSaving, 7364.10);
    close(p.monthly[24].cashFlowSaving, 4429.81);
    close(p.monthly[34].netEconomicSaving, 423.29);
    close(p.monthly[35].netEconomicSaving, -266.71);
    close(p.monthly[33].cashFlowSaving, 415.46);
    close(p.monthly[34].cashFlowSaving, -30.58);
    close(p.horizonNetEconomicSaving, -955.93);
    close(p.horizonCashFlowSaving, -922.65);
  });

  it('keeps term events even when reset or reversal is beyond the evaluation horizon', () => {
    const full = plan(sg);
    const early = plan({ ...sg, horizonYears: 1 });
    assert.deepEqual(early.interestBreakEven, full.interestBreakEven);
    assert.deepEqual(early.cashflowBreakEven, full.cashflowBreakEven);
    assert.deepEqual(early.monthly, full.monthly);
    assert.equal(early.rateResetMonth, 25);
    assert.ok(early.horizonNetEconomicSaving > 0);
    assert.ok(early.horizonCashFlowSaving > 0);
    assert.ok(full.horizonNetEconomicSaving < 0);
  });

  it('JP: 2.2% fee, five-year initial fixed period and higher reset rate', () => {
    const p = plan(jp);
    assert.equal(p.netSwitchingCost, 660_000);
    assert.equal(p.rateResetMonth, 61);
    assert.deepEqual(p.interestBreakEven.events, [event(50, 'break-even'), event(65, 'return-to-loss')]);
    assert.deepEqual(p.cashflowBreakEven.events, []);
    assert.equal(p.interestBreakEven.sustainedBreakEvenMonth, null);
    assert.equal(p.cashflowBreakEvenMonth, null);
    close(p.monthly[60].netEconomicSaving, 141861.98);
    close(p.horizonNetEconomicSaving, -248770.11);
    close(p.horizonCashFlowSaving, -400204.75);
  });

  it('JP: fixed rate, fee and Danshin add-ons retain correct recovery ordering', () => {
    const base = plan({ ...jp, initialPeriodYears: 0, horizonYears: 5 });
    const duet = plan({ ...jp, initialPeriodYears: 0, horizonYears: 5, rateAddonBps: 18 });
    assert.equal(base.rateResetMonth, null);
    assert.equal(duet.rateResetMonth, null);
    assert.equal(base.interestBreakEvenMonth, 50);
    assert.equal(base.interestBreakEven.sustainedBreakEvenMonth, 50);
    assert.ok(duet.interestBreakEvenMonth! > base.interestBreakEvenMonth!);
    assert.equal(duet.interestBreakEven.sustainedBreakEvenMonth, duet.interestBreakEvenMonth);
    assert.ok(duet.horizonNetEconomicSaving < base.horizonNetEconomicSaving);
    close(duet.effectiveInitialRate, 1.625, 1e-9);
  });

  it('supports a rebate-funded month 0 recovery, loss and later durable recovery', () => {
    const p = plan({ ...sg, newInitialRate: 5, newThereafterRate: 1, upfrontFees: 0, cashRebate: 500 });
    for (const summary of [p.interestBreakEven, p.cashflowBreakEven]) {
      assert.equal(summary.firstBreakEvenMonth, 0);
      assert.deepEqual(summary.events.map((e) => e.kind), ['break-even', 'return-to-loss', 'break-even']);
      assert.equal(summary.sustainedBreakEvenMonth, summary.events[2].month);
      assert.ok(summary.sustainedBreakEvenMonth! > 25);
    }
  });

  it('distinguishes a zero-fee tie, never-recovery and a normal durable recovery', () => {
    const tie = plan({ ...sg, newInitialRate: 3.2, newThereafterRate: 3.2, upfrontFees: 0, cashRebate: 0 });
    assert.equal(tie.rateResetMonth, null);
    assert.deepEqual(tie.interestBreakEven.events, [event(0, 'break-even')]);
    assert.deepEqual(tie.cashflowBreakEven.events, [event(0, 'break-even')]);
    assert.equal(tie.interestBreakEven.sustainedBreakEvenMonth, 0);
    assert.ok(tie.monthly.every((point) => isAtBreakEven(point.netEconomicSaving)));
    const never = plan({ ...sg, newInitialRate: 5 });
    assert.equal(never.interestBreakEven.firstBreakEvenMonth, null);
    assert.equal(never.cashflowBreakEven.sustainedBreakEvenMonth, null);
    assert.deepEqual(never.interestBreakEven.events, []);
    const stable = plan({ ...sg, newThereafterRate: 2.8 });
    assert.equal(stable.interestBreakEven.sustainedBreakEvenMonth, 2);
    assert.equal(stable.cashflowBreakEven.sustainedBreakEvenMonth, 3);
  });

  it('handles zero plateaus, tolerance and repeated synthetic crossings deterministically', () => {
    const values = [-10, 0, -1e-8, -5, 0, 6, -8, 1, 0];
    const result = summarizeBreakEven(values.map((v, month) => ({ month, netEconomicSaving: v, cashFlowSaving: v })), 'netEconomicSaving');
    assert.deepEqual(result.events, [event(1, 'break-even'), event(3, 'return-to-loss'), event(4, 'break-even'), event(6, 'return-to-loss'), event(7, 'break-even')]);
    assert.equal(result.firstBreakEvenMonth, 1);
    assert.equal(result.sustainedBreakEvenMonth, 7);
  });

  it('keeps monthly, yearly, horizon and full-term accounting consistent in SG and JP', () => {
    for (const input of [sg, jp, { ...jp, years: 50, horizonYears: 50 }]) {
      const p = plan(input);
      assert.equal(p.monthly.length, input.years * 12 + 1);
      assert.ok(p.monthly.every((m, i) => m.month === i && Number.isFinite(m.netEconomicSaving) && Number.isFinite(m.cashFlowSaving)));
      for (const row of p.yearly) {
        assert.equal(row.netEconomicSaving, p.monthly[row.year * 12].netEconomicSaving);
        assert.equal(row.cashFlowSaving, p.monthly[row.year * 12].cashFlowSaving);
      }
      const horizon = p.monthly[p.horizonMonths];
      assert.equal(horizon.netEconomicSaving, p.horizonNetEconomicSaving);
      assert.equal(horizon.cashFlowSaving, p.horizonCashFlowSaving);
      close(horizon.netEconomicSaving, horizon.cashFlowSaving + p.next.horizonPrincipal - p.current.horizonPrincipal, 0.001);
      const last = p.monthly[p.totalMonths];
      close(last.netEconomicSaving, last.cashFlowSaving, 0.001);
    }
  });

  it('does not invent a reset when initial rate lasts the term or effective rates coincide', () => {
    assert.equal(plan({ ...sg, initialPeriodYears: sg.years }).rateResetMonth, null);
    assert.equal(plan({ ...sg, initialPeriodYears: 0 }).rateResetMonth, null);
    assert.equal(plan({ ...sg, newThereafterRate: 2.4 }).rateResetMonth, null);
    assert.equal(plan({ ...sg, newInitialRate: 1, newThereafterRate: 2, rateAddonBps: -500 }).rateResetMonth, null);
  });

  it('zero and near-zero rates stay finite; overflow and invalid inputs fail closed', () => {
    const zero = plan({ ...sg, currentRate: 1e-14, newInitialRate: 0, initialPeriodYears: 0 });
    assert.ok(zero.monthly.every((p) => Number.isFinite(p.netEconomicSaving) && Number.isFinite(p.cashFlowSaving)));
    assert.equal(calculateRefinancePlan({ ...sg, upfrontFees: Number.MAX_VALUE, clawbackOrPenalty: Number.MAX_VALUE }), null);
    assert.equal(calculateRefinancePlan({ ...jp, currentRate: Number.NaN }), null);
    assert.equal(calculateRefinancePlan({ ...sg, upfrontFees: -1 }), null);
  });
});
