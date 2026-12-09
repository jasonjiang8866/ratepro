import { monthlyPayment } from './refinance';

export type JapanVariableStressInput = {
  principal: number;
  years: number;
  initialRate: number;
  hikeBps: number;
  hikeStartYear: number;
};

export type JapanRulePeriodRow = {
  label: string;
  ratePct: number;
  monthlyPayment: number;
  cappedBy125: boolean;
  endingBalance: number;
  endingUnpaidInterest: number;
};

export type JapanVariableStressResult = {
  initialMonthly: number;
  stressedRate: number;
  maxMonthlyPayment: number;
  unpaidInterestTriggered: boolean;
  peakUnpaidInterest: number;
  maturityBalloonBalance: number;
  totalInterestCharged: number;
  periods: JapanRulePeriodRow[];
};

// Models Japan's standard 5-Year / 125% Rule (5年ルール・125%ルール) for equal-payment
// variable mortgages: interest recalculates immediately upon a rate hike, monthly payment
// resets only every 5 years and is capped at 125% of the previous payment. If monthly
// interest exceeds the capped payment, the shortfall accrues as unpaid interest (未払利息).
export function simulateJapanVariableRule(
  input: JapanVariableStressInput,
): JapanVariableStressResult | null {
  const { principal, years, initialRate, hikeBps, hikeStartYear } = input;
  if (
    ![principal, years, initialRate, hikeBps, hikeStartYear].every((n) => Number.isFinite(n)) ||
    principal <= 0 ||
    principal > 1_000_000_000 ||
    !Number.isInteger(years) ||
    years < 1 ||
    years > 50 ||
    initialRate < 0 ||
    initialRate > 20 ||
    hikeBps < 0 ||
    hikeBps > 800 ||
    !Number.isInteger(hikeStartYear) ||
    hikeStartYear < 1 ||
    hikeStartYear > years
  ) {
    return null;
  }

  const totalMonths = years * 12;
  const hikeStartMonth = (hikeStartYear - 1) * 12 + 1;
  const stressedRate = Math.min(25, initialRate + hikeBps / 100);

  let balance = principal;
  let unpaidInterest = 0;
  let peakUnpaidInterest = 0;
  let totalInterestCharged = 0;
  let currentPayment = monthlyPayment(principal, initialRate, totalMonths);
  const initialMonthly = currentPayment;
  let maxMonthlyPayment = currentPayment;
  let cappedCurrentBlock = false;
  const periods: JapanRulePeriodRow[] = [];

  for (let m = 1; m <= totalMonths; m++) {
    const activeRate = m >= hikeStartMonth ? stressedRate : initialRate;
    const isFiveYearReset = m > 1 && (m - 1) % 60 === 0;
    if (isFiveYearReset) {
      const remainingMonths = totalMonths - m + 1;
      const uncapped = monthlyPayment(balance, activeRate, remainingMonths);
      const cap = currentPayment * 1.25;
      if (uncapped > cap + 1e-6) {
        currentPayment = cap;
        cappedCurrentBlock = true;
      } else {
        currentPayment = uncapped;
        cappedCurrentBlock = false;
      }
      if (currentPayment > maxMonthlyPayment) maxMonthlyPayment = currentPayment;
    }

    const r = activeRate / 100 / 12;
    const monthlyInterest = balance * r;
    totalInterestCharged += monthlyInterest;

    if (monthlyInterest > currentPayment) {
      // Payment does not even cover interest: principal does not decrease, shortfall accrues.
      unpaidInterest += monthlyInterest - currentPayment;
      if (unpaidInterest > peakUnpaidInterest) peakUnpaidInterest = unpaidInterest;
    } else {
      let leftover = currentPayment - monthlyInterest;
      // Repay accrued unpaid interest before reducing principal.
      if (unpaidInterest > 0) {
        const payUnpaid = Math.min(unpaidInterest, leftover);
        unpaidInterest -= payUnpaid;
        leftover -= payUnpaid;
      }
      const principalPaid = Math.min(balance, leftover);
      balance = Math.max(0, balance - principalPaid);
    }

    if (m % 60 === 0 || m === totalMonths) {
      const blockStartYr = Math.floor((m - 1) / 60) * 5 + 1;
      const blockEndYr = Math.ceil(m / 12);
      periods.push({
        label:
          blockStartYr === blockEndYr ? `Yr ${blockEndYr}` : `Yrs ${blockStartYr}–${blockEndYr}`,
        ratePct: activeRate,
        monthlyPayment: currentPayment,
        cappedBy125: cappedCurrentBlock,
        endingBalance: balance,
        endingUnpaidInterest: unpaidInterest,
      });
    }
  }

  return {
    initialMonthly,
    stressedRate,
    maxMonthlyPayment,
    unpaidInterestTriggered: peakUnpaidInterest > 1,
    peakUnpaidInterest,
    maturityBalloonBalance: balance + unpaidInterest,
    totalInterestCharged,
    periods,
  };
}

export const JAPAN_TAX_PRESETS = [
  {
    id: 'long-term-new',
    labelEn: 'Certified Long-Term Quality / Low-Carbon (New · ¥45M, 13y)',
    labelJa: '長期優良・低炭素住宅（新築・上限4,500万円・13年）',
    cap: 45_000_000,
    years: 13,
  },
  {
    id: 'zeh-new',
    labelEn: 'ZEH-Level Energy-Saving (New · ¥35M, 13y)',
    labelJa: 'ZEH水準省エネ住宅（新築・上限3,500万円・13年）',
    cap: 35_000_000,
    years: 13,
  },
  {
    id: 'energy-new',
    labelEn: 'Energy-Saving Standard (New · ¥30M, 13y)',
    labelJa: '省エネ基準適合住宅（新築・上限3,000万円・13年）',
    cap: 30_000_000,
    years: 13,
  },
  {
    id: 'resale-energy',
    labelEn: 'Existing / Resale Energy-Saving (¥30M, 10y)',
    labelJa: '既存（中古）省エネ住宅（上限3,000万円・10年）',
    cap: 30_000_000,
    years: 10,
  },
] as const;

export type JapanTaxDeductionInput = {
  principal: number;
  years: number;
  annualRate: number;
  balanceCap: number;
  deductionYears: number;
  annualTaxCeiling: number;
};

export type JapanTaxDeductionResult = {
  qualifyingYears: number;
  totalTaxCredit: number;
  interestDuringWindow: number;
  netInterestDuringWindow: number;
  firstYearCredit: number;
  effectiveAnnualRatePct: number;
};

// Models Japan's 0.7% year-end balance Housing Loan Tax Deduction (住宅ローン控除).
export function calculateJapanTaxDeduction(
  input: JapanTaxDeductionInput,
): JapanTaxDeductionResult | null {
  const { principal, years, annualRate, balanceCap, deductionYears, annualTaxCeiling } = input;
  if (
    ![principal, years, annualRate, balanceCap, deductionYears, annualTaxCeiling].every((n) =>
      Number.isFinite(n),
    ) ||
    principal <= 0 ||
    principal > 1_000_000_000 ||
    !Number.isInteger(years) ||
    years < 1 ||
    years > 50 ||
    annualRate < 0 ||
    annualRate > 20 ||
    balanceCap <= 0 ||
    !Number.isInteger(deductionYears) ||
    deductionYears < 1 ||
    deductionYears > 15 ||
    annualTaxCeiling < 0
  ) {
    return null;
  }

  const totalMonths = years * 12;
  const qualifyingYears = Math.min(years, deductionYears);
  const pmt = monthlyPayment(principal, annualRate, totalMonths);
  const r = annualRate / 100 / 12;

  let balance = principal;
  let totalTaxCredit = 0;
  let interestDuringWindow = 0;
  let firstYearCredit = 0;
  let avgBalanceSum = 0;

  for (let y = 1; y <= qualifyingYears; y++) {
    const startBal = balance;
    for (let m = 1; m <= 12; m++) {
      const interest = balance * r;
      interestDuringWindow += interest;
      const principalPaid = Math.min(balance, pmt - interest);
      balance = Math.max(0, balance - principalPaid);
    }
    avgBalanceSum += (startBal + balance) / 2;
    const eligibleBalance = Math.min(balance, balanceCap);
    const rawCredit = Math.floor(eligibleBalance * 0.007);
    const credit = Math.min(annualTaxCeiling, rawCredit);
    if (y === 1) firstYearCredit = credit;
    totalTaxCredit += credit;
  }

  const netInterestDuringWindow = interestDuringWindow - totalTaxCredit;
  const avgBalance = avgBalanceSum / qualifyingYears;
  const effectiveAnnualRatePct =
    avgBalance > 0 ? (netInterestDuringWindow / qualifyingYears / avgBalance) * 100 : 0;

  return {
    qualifyingYears,
    totalTaxCredit,
    interestDuringWindow,
    netInterestDuringWindow,
    firstYearCredit,
    effectiveAnnualRatePct,
  };
}
