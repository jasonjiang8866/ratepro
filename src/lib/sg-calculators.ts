import { monthlyPayment } from './refinance';

// Standard Singapore Normal Payment Scheme (NPS) construction milestones assuming
// 20% downpayment (cash/CPF) and 80% mortgage disbursed progressively from Foundation to CSC.
export const SG_BUC_STAGES = [
  { id: 'foundation', label: 'Foundation work', pricePct: 10, loanDisbursedPct: 12.5 },
  { id: 'concrete', label: 'Reinforced concrete framework', pricePct: 10, loanDisbursedPct: 25.0 },
  { id: 'brickwall', label: 'Partition / brickwall', pricePct: 5, loanDisbursedPct: 31.25 },
  { id: 'roofing', label: 'Roofing, ceiling & wiring', pricePct: 5, loanDisbursedPct: 37.5 },
  { id: 'doors', label: 'Doors, windows & plumbing', pricePct: 5, loanDisbursedPct: 43.75 },
  { id: 'carpark', label: 'Car park, roads & drains', pricePct: 5, loanDisbursedPct: 50.0 },
  { id: 'top', label: 'TOP (Temporary Occupation Permit)', pricePct: 25, loanDisbursedPct: 81.25 },
  {
    id: 'csc',
    label: 'CSC (Certificate of Statutory Completion)',
    pricePct: 15,
    loanDisbursedPct: 100.0,
  },
] as const;

export type SgBucStageRow = {
  id: string;
  label: string;
  loanDisbursedPct: number;
  disbursedAmount: number;
  estimatedMonthly: number;
};

export function calculateSgBucSchedule(
  loanAmount: number,
  years: number,
  annualRatePct: number,
): SgBucStageRow[] | null {
  if (
    ![loanAmount, years, annualRatePct].every((n) => Number.isFinite(n)) ||
    loanAmount <= 0 ||
    loanAmount > 100_000_000 ||
    !Number.isInteger(years) ||
    years < 1 ||
    years > 35 ||
    annualRatePct < 0 ||
    annualRatePct > 30
  ) {
    return null;
  }
  const totalMonths = years * 12;
  return SG_BUC_STAGES.map((stage) => {
    const disbursedAmount = (loanAmount * stage.loanDisbursedPct) / 100;
    return {
      id: stage.id,
      label: stage.label,
      loanDisbursedPct: stage.loanDisbursedPct,
      disbursedAmount,
      estimatedMonthly: monthlyPayment(disbursedAmount, annualRatePct, totalMonths),
    };
  });
}

export type SgTdsrInput = {
  loanAmount: number;
  years: number;
  actualRatePct: number;
  stressFloorPct: number;
  grossMonthlyIncome: number;
  otherMonthlyDebt: number;
  monthlyCpfOa: number;
  isHdbOrEc: boolean;
};

export type SgTdsrResult = {
  stressRatePct: number;
  actualMonthly: number;
  stressMonthly: number;
  tdsrPct: number;
  tdsrPass: boolean;
  msrPct: number | null;
  msrPass: boolean | null;
  maxLoanAtTdsr: number;
  maxLoanAtMsr: number | null;
  monthlyCashTopUp: number;
};

function maxPrincipalForPayment(maxMonthly: number, annualRatePct: number, months: number): number {
  if (maxMonthly <= 0 || months <= 0) return 0;
  const r = annualRatePct / 100 / 12;
  if (r === 0) return maxMonthly * months;
  return (maxMonthly * (1 - (1 + r) ** -months)) / r;
}

// Indicative MAS TDSR (55% cap) / MSR (30% cap for HDB & EC) formula check using
// MAS's medium-term interest rate floor (default 4.0% for residential properties).
export function calculateSgTdsrMsr(input: SgTdsrInput): SgTdsrResult | null {
  const {
    loanAmount,
    years,
    actualRatePct,
    stressFloorPct,
    grossMonthlyIncome,
    otherMonthlyDebt,
    monthlyCpfOa,
    isHdbOrEc,
  } = input;
  if (
    ![
      loanAmount,
      years,
      actualRatePct,
      stressFloorPct,
      grossMonthlyIncome,
      otherMonthlyDebt,
      monthlyCpfOa,
    ].every((n) => Number.isFinite(n)) ||
    loanAmount <= 0 ||
    loanAmount > 100_000_000 ||
    !Number.isInteger(years) ||
    years < 1 ||
    years > 35 ||
    actualRatePct < 0 ||
    actualRatePct > 30 ||
    stressFloorPct < 0 ||
    stressFloorPct > 15 ||
    grossMonthlyIncome <= 0 ||
    otherMonthlyDebt < 0 ||
    monthlyCpfOa < 0
  ) {
    return null;
  }

  const months = years * 12;
  const stressRatePct = Math.max(actualRatePct, stressFloorPct);
  const actualMonthly = monthlyPayment(loanAmount, actualRatePct, months);
  const stressMonthly = monthlyPayment(loanAmount, stressRatePct, months);

  const tdsrPct = ((stressMonthly + otherMonthlyDebt) / grossMonthlyIncome) * 100;
  const tdsrPass = tdsrPct <= 55.0001;
  const maxMortgageForTdsr = Math.max(0, grossMonthlyIncome * 0.55 - otherMonthlyDebt);
  const maxLoanAtTdsr = maxPrincipalForPayment(maxMortgageForTdsr, stressRatePct, months);

  const msrPct = isHdbOrEc ? (stressMonthly / grossMonthlyIncome) * 100 : null;
  const msrPass = msrPct !== null ? msrPct <= 30.0001 : null;
  const maxLoanAtMsr = isHdbOrEc
    ? maxPrincipalForPayment(grossMonthlyIncome * 0.3, stressRatePct, months)
    : null;

  const monthlyCashTopUp = Math.max(0, actualMonthly - monthlyCpfOa);

  return {
    stressRatePct,
    actualMonthly,
    stressMonthly,
    tdsrPct,
    tdsrPass,
    msrPct,
    msrPass,
    maxLoanAtTdsr,
    maxLoanAtMsr,
    monthlyCashTopUp,
  };
}
