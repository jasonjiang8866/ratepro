import type { MarketCode } from './markets';

export type RefinanceInput = {
  market: MarketCode;
  principal: number;
  years: number;
  horizonYears: number;
  currentRate: number;
  newInitialRate: number;
  initialPeriodYears: number;
  newThereafterRate: number;
  // Later changes after the first reset, measured from loan origination.
  additionalResets?: { afterYears: number; rate: number }[];
  rateAddonBps: number;
  upfrontFees: number;
  cashRebate: number;
  clawbackOrPenalty: number;
};

export type LoanHorizonMetrics = {
  initialMonthly: number;
  thereafterMonthly: number;
  hasRateReset: boolean;
  horizonInterest: number;
  horizonPrincipal: number;
  horizonCashOutflow: number;
  endingBalance: number;
  fullTermInterest: number;
};

export type YearlyBreakdownRow = {
  year: number;
  currentInterest: number;
  newInterest: number;
  interestSaved: number;
  netEconomicSaving: number;
  cashFlowSaving: number;
  newEndingBalance: number;
};

export type MonthlySavingPoint = {
  month: number;
  netEconomicSaving: number;
  cashFlowSaving: number;
};

export type BreakEvenEvent = {
  month: number;
  kind: 'break-even' | 'return-to-loss';
};

export type BreakEvenSummary = {
  firstBreakEvenMonth: number | null;
  // First month of the final non-negative run, through the modeled loan term.
  sustainedBreakEvenMonth: number | null;
  events: BreakEvenEvent[];
};

const BREAK_EVEN_EPSILON = 1e-6;

export function isAtBreakEven(saving: number): boolean {
  return saving >= -BREAK_EVEN_EPSILON;
}

// Input must contain month 0 and every subsequent month in chronological order.
export function summarizeBreakEven(
  monthly: readonly MonthlySavingPoint[],
  metric: 'netEconomicSaving' | 'cashFlowSaving',
): BreakEvenSummary {
  const events: BreakEvenEvent[] = [];
  let firstBreakEvenMonth: number | null = null;
  let sustainedBreakEvenMonth: number | null = null;
  let wasNonNegative = false;
  for (const point of monthly) {
    const nonNegative = isAtBreakEven(point[metric]);
    if (nonNegative && !wasNonNegative) {
      events.push({ month: point.month, kind: 'break-even' });
      firstBreakEvenMonth ??= point.month;
      sustainedBreakEvenMonth = point.month;
    } else if (!nonNegative && wasNonNegative) {
      events.push({ month: point.month, kind: 'return-to-loss' });
      sustainedBreakEvenMonth = null;
    }
    wasNonNegative = nonNegative;
  }
  return { firstBreakEvenMonth, sustainedBreakEvenMonth, events };
}

export type RefinanceResult = {
  horizonYears: number;
  horizonMonths: number;
  totalMonths: number;
  netSwitchingCost: number;
  effectiveInitialRate: number;
  effectiveThereafterRate: number;
  current: LoanHorizonMetrics;
  next: LoanHorizonMetrics;
  initialMonthlyDelta: number;
  thereafterMonthlyDelta: number;
  horizonInterestSaved: number;
  horizonNetEconomicSaving: number;
  horizonCashFlowSaving: number;
  interestBreakEvenMonth: number | null;
  cashflowBreakEvenMonth: number | null;
  interestBreakEven: BreakEvenSummary;
  cashflowBreakEven: BreakEvenSummary;
  // First payment at the new effective rate; null if no actual reset.
  rateResetMonth: number | null;
  rateResets: { month: number; fromRate: number; toRate: number; monthly: number }[];
  monthly: MonthlySavingPoint[];
  yearly: YearlyBreakdownRow[];
};

export function monthlyPayment(balance: number, annualRatePct: number, months: number): number {
  if (months <= 0 || balance <= 0) return 0;
  const r = annualRatePct / 100 / 12;
  if (r === 0) return balance / months;
  return (balance * r) / -Math.expm1(-months * Math.log1p(r));
}

type MonthPoint = {
  month: number;
  payment: number;
  cumulativeInterest: number;
  cumulativePrincipal: number;
  cumulativeCashOutflow: number;
  endingBalance: number;
};

function simulateSchedule(
  principal: number,
  totalMonths: number,
  initialRatePct: number,
  schedule: { month: number; rate: number }[] = [],
) {
  const changes: RefinanceResult['rateResets'] = [];
  let index = 0;
  let balance = principal;
  let activeRate = initialRatePct;
  let pmt = monthlyPayment(balance, activeRate, totalMonths);
  const initialMonthly = pmt;
  let cumulativeInterest = 0;
  let cumulativePrincipal = 0;
  let cumulativeCashOutflow = 0;
  const points: MonthPoint[] = [];

  for (let m = 1; m <= totalMonths; m++) {
    if (schedule[index]?.month === m) {
      const rate = schedule[index++].rate;
      if (Math.abs(rate - activeRate) > 1e-9) {
        pmt = monthlyPayment(balance, rate, totalMonths - m + 1);
        changes.push({ month: m, fromRate: activeRate, toRate: rate, monthly: pmt });
        activeRate = rate;
      }
    }
    const r = activeRate / 100 / 12;
    const interest = balance * r;
    const principalPaid = m === totalMonths ? balance : Math.min(balance, pmt - interest);
    const actualPayment = m === totalMonths ? principalPaid + interest : pmt;
    balance = Math.max(0, balance - principalPaid);
    cumulativeInterest += interest;
    cumulativePrincipal += principalPaid;
    cumulativeCashOutflow += actualPayment;
    points.push({
      month: m,
      payment: actualPayment,
      cumulativeInterest,
      cumulativePrincipal,
      cumulativeCashOutflow,
      endingBalance: balance,
    });
  }

  return {
    initialMonthly,
    thereafterMonthly: changes[0]?.monthly ?? initialMonthly,
    hasRateReset: changes.length > 0,
    changes,
    points,
  };
}

export function validateRefinanceInput(input: RefinanceInput): boolean {
  const maxPrincipal = input.market === 'SG' ? 100_000_000 : 1_000_000_000;
  const maxYears = input.market === 'SG' ? 35 : 50;
  const values = [
    input.principal,
    input.years,
    input.horizonYears,
    input.currentRate,
    input.newInitialRate,
    input.initialPeriodYears,
    input.newThereafterRate,
    input.rateAddonBps,
    input.upfrontFees,
    input.cashRebate,
    input.clawbackOrPenalty,
  ];
  if (!values.every((v) => Number.isFinite(v))) return false;
  if (input.principal <= 0 || input.principal > maxPrincipal) return false;
  if (!Number.isInteger(input.years) || input.years < 1 || input.years > maxYears) return false;
  if (input.horizonYears < 1 || input.horizonYears > input.years) return false;
  if (input.initialPeriodYears < 0 || input.initialPeriodYears > input.years) return false;
  if (input.additionalResets?.length) {
    let after = input.initialPeriodYears;
    if (!Number.isInteger(after) || after <= 0) return false;
    for (const { afterYears, rate } of input.additionalResets) {
      if (!Number.isInteger(afterYears) || afterYears <= after || afterYears >= input.years)
        return false;
      if (!Number.isFinite(rate) || rate < 0 || rate > 30) return false;
      after = afterYears;
    }
  }
  if (input.currentRate < 0 || input.currentRate > 30) return false;
  if (input.newInitialRate < 0 || input.newInitialRate > 30) return false;
  if (input.newThereafterRate < 0 || input.newThereafterRate > 30) return false;
  if (input.rateAddonBps < -500 || input.rateAddonBps > 500) return false;
  if (input.upfrontFees < 0 || input.cashRebate < 0 || input.clawbackOrPenalty < 0) return false;
  return true;
}

export function calculateRefinancePlan(input: RefinanceInput): RefinanceResult | null {
  if (!validateRefinanceInput(input)) return null;

  const totalMonths = input.years * 12;
  const horizonYears = Math.min(input.years, Math.round(input.horizonYears));
  const horizonMonths = horizonYears * 12;
  const resetAfterMonths =
    input.initialPeriodYears > 0 && input.initialPeriodYears < input.years
      ? Math.round(input.initialPeriodYears * 12)
      : 0;

  const addonPct = input.rateAddonBps / 100;
  const stressed = (rate: number) => Math.max(0, Math.min(30, rate + addonPct));
  const effectiveInitialRate = stressed(input.newInitialRate);
  const effectiveThereafterRate =
    resetAfterMonths > 0 ? stressed(input.newThereafterRate) : effectiveInitialRate;
  const schedule = resetAfterMonths
    ? [{ month: resetAfterMonths + 1, rate: effectiveThereafterRate }]
    : [];
  for (const reset of input.additionalResets ?? []) {
    schedule.push({ month: reset.afterYears * 12 + 1, rate: stressed(reset.rate) });
  }

  const currentSim = simulateSchedule(input.principal, totalMonths, input.currentRate);
  const nextSim = simulateSchedule(input.principal, totalMonths, effectiveInitialRate, schedule);

  const netSwitchingCost = input.upfrontFees + input.clawbackOrPenalty - input.cashRebate;

  if (!Number.isFinite(netSwitchingCost)) return null;

  // Month 0 is the actual upfront outflow (or rebate), not an artificial zero.
  const monthly: MonthlySavingPoint[] = [
    { month: 0, netEconomicSaving: -netSwitchingCost, cashFlowSaving: -netSwitchingCost },
    ...currentSim.points.map((cur, i) => {
      const nxt = nextSim.points[i];
      return {
        month: cur.month,
        netEconomicSaving: cur.cumulativeInterest - nxt.cumulativeInterest - netSwitchingCost,
        cashFlowSaving: cur.cumulativeCashOutflow - nxt.cumulativeCashOutflow - netSwitchingCost,
      };
    }),
  ];
  if (
    !monthly.every((p) => Number.isFinite(p.netEconomicSaving) && Number.isFinite(p.cashFlowSaving))
  ) {
    return null;
  }
  const interestBreakEven = summarizeBreakEven(monthly, 'netEconomicSaving');
  const cashflowBreakEven = summarizeBreakEven(monthly, 'cashFlowSaving');

  const curHorizon = currentSim.points[horizonMonths - 1];
  const nxtHorizon = nextSim.points[horizonMonths - 1];
  const curEnd = currentSim.points[totalMonths - 1];
  const nxtEnd = nextSim.points[totalMonths - 1];

  const milestoneYears = new Set<number>();
  for (let y = 1; y <= horizonYears; y++) {
    if (y <= 5 || y === horizonYears || y % 5 === 0) milestoneYears.add(y);
  }
  const yearly: YearlyBreakdownRow[] = [...milestoneYears]
    .sort((a, b) => a - b)
    .map((year) => {
      const idx = year * 12 - 1;
      const c = currentSim.points[idx];
      const n = nextSim.points[idx];
      const interestSaved = c.cumulativeInterest - n.cumulativeInterest;
      return {
        year,
        currentInterest: c.cumulativeInterest,
        newInterest: n.cumulativeInterest,
        interestSaved,
        netEconomicSaving: monthly[year * 12].netEconomicSaving,
        cashFlowSaving: monthly[year * 12].cashFlowSaving,
        newEndingBalance: n.endingBalance,
      };
    });

  const horizonInterestSaved = curHorizon.cumulativeInterest - nxtHorizon.cumulativeInterest;

  return {
    horizonYears,
    horizonMonths,
    totalMonths,
    netSwitchingCost,
    effectiveInitialRate,
    effectiveThereafterRate,
    current: {
      initialMonthly: currentSim.initialMonthly,
      thereafterMonthly: currentSim.thereafterMonthly,
      hasRateReset: false,
      horizonInterest: curHorizon.cumulativeInterest,
      horizonPrincipal: curHorizon.cumulativePrincipal,
      horizonCashOutflow: curHorizon.cumulativeCashOutflow,
      endingBalance: curHorizon.endingBalance,
      fullTermInterest: curEnd.cumulativeInterest,
    },
    next: {
      initialMonthly: nextSim.initialMonthly,
      thereafterMonthly: nextSim.thereafterMonthly,
      hasRateReset: nextSim.hasRateReset,
      horizonInterest: nxtHorizon.cumulativeInterest,
      horizonPrincipal: nxtHorizon.cumulativePrincipal,
      horizonCashOutflow: nxtHorizon.cumulativeCashOutflow,
      endingBalance: nxtHorizon.endingBalance,
      fullTermInterest: nxtEnd.cumulativeInterest,
    },
    initialMonthlyDelta: nextSim.initialMonthly - currentSim.initialMonthly,
    thereafterMonthlyDelta: nextSim.thereafterMonthly - currentSim.thereafterMonthly,
    horizonInterestSaved,
    horizonNetEconomicSaving: monthly[horizonMonths].netEconomicSaving,
    horizonCashFlowSaving: monthly[horizonMonths].cashFlowSaving,
    interestBreakEvenMonth: interestBreakEven.firstBreakEvenMonth,
    cashflowBreakEvenMonth: cashflowBreakEven.firstBreakEvenMonth,
    interestBreakEven,
    cashflowBreakEven,
    rateResetMonth: nextSim.changes[0]?.month ?? null,
    rateResets: nextSim.changes,
    monthly,
    yearly,
  };
}

export function formatBreakEven(month: number | null): string {
  if (month === null) return 'Does not break even over loan term';
  if (month === 0) return 'Immediate (rebate covers upfront cost)';
  if (month < 12) return `Month ${month} (${month} ${month === 1 ? 'month' : 'months'})`;
  const years = Math.floor(month / 12);
  const rem = month % 12;
  if (rem === 0) return `Month ${month} (${years} ${years === 1 ? 'year' : 'years'})`;
  return `Month ${month} (${years}y ${rem}m)`;
}

export type MarketRefinanceDefaults = {
  horizonYears: string;
  currentRate: string;
  newInitialRate: string;
  initialPeriodYears: string;
  newThereafterRate: string;
  rateAddonBps: string;
  upfrontFees: string;
  cashRebate: string;
  clawbackOrPenalty: string;
};

export function defaultRefinanceDraft(
  market: MarketCode,
  principal: number,
): MarketRefinanceDefaults {
  if (market === 'SG') {
    return {
      horizonYears: '3',
      currentRate: '3.20',
      newInitialRate: '2.40',
      initialPeriodYears: '2',
      newThereafterRate: '2.80',
      rateAddonBps: '0',
      upfrontFees: '2500',
      cashRebate: '2000',
      clawbackOrPenalty: '0',
    };
  }
  const safePrincipal = Number.isFinite(principal) && principal > 0 ? principal : 30_000_000;
  return {
    horizonYears: '3',
    currentRate: '2.00',
    newInitialRate: '1.445',
    initialPeriodYears: '0',
    newThereafterRate: '1.445',
    rateAddonBps: '0',
    upfrontFees: String(Math.round(safePrincipal * 0.022)),
    cashRebate: '0',
    clawbackOrPenalty: '0',
  };
}
