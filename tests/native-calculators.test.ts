import { describe, expect, it } from 'vitest';
import {
  calculateJapanTaxDeduction,
  JAPAN_TAX_PRESETS,
  simulateJapanVariableRule,
} from '../src/lib/japan-calculators';
import {
  calculateSgBucSchedule,
  calculateSgTdsrMsr,
  SG_BUC_STAGES,
} from '../src/lib/sg-calculators';
import { filterGlossary, JP_GLOSSARY, SG_GLOSSARY } from '../src/lib/glossary';

describe('Japan 5-Year / 125% Rule & Unpaid Interest stress simulator', () => {
  it('keeps monthly payments fixed within each 5-year block and triggers no unpaid interest on mild hikes', () => {
    const res = simulateJapanVariableRule({
      principal: 30_000_000,
      years: 35,
      initialRate: 0.7,
      hikeBps: 100,
      hikeStartYear: 2,
    });
    expect(res).not.toBeNull();
    expect(res!.initialMonthly).toBeGreaterThan(70_000);
    expect(res!.maxMonthlyPayment).toBeGreaterThan(res!.initialMonthly);
    expect(res!.unpaidInterestTriggered).toBe(false);
    expect(res!.peakUnpaidInterest).toBe(0);
    expect(res!.periods[0].label).toBe('Yrs 1–5');
    expect(res!.periods[1].monthlyPayment).toBeLessThanOrEqual(
      res!.periods[0].monthlyPayment * 1.25 + 1,
    );
  });

  it('detects unpaid interest (未払利息), 125% capping, and maturity balloon under severe rate shocks', () => {
    const res = simulateJapanVariableRule({
      principal: 40_000_000,
      years: 35,
      initialRate: 0.5,
      hikeBps: 500,
      hikeStartYear: 2,
    });
    expect(res).not.toBeNull();
    expect(res!.unpaidInterestTriggered).toBe(true);
    expect(res!.peakUnpaidInterest).toBeGreaterThan(0);
    expect(res!.periods.some((p) => p.cappedBy125)).toBe(true);
    expect(res!.maturityBalloonBalance).toBeGreaterThan(0);
  });

  it('fails closed on invalid inputs', () => {
    expect(
      simulateJapanVariableRule({
        principal: 0,
        years: 35,
        initialRate: 0.7,
        hikeBps: 100,
        hikeStartYear: 2,
      }),
    ).toBeNull();
    expect(
      simulateJapanVariableRule({
        principal: 30_000_000,
        years: 10,
        initialRate: 0.7,
        hikeBps: 100,
        hikeStartYear: 11,
      }),
    ).toBeNull();
  });
});

describe('Japan Housing Loan Tax Deduction (0.7% credit) calculator', () => {
  it('computes statutory 0.7% annual credit capped by balance limit and annual tax ceiling', () => {
    const res = calculateJapanTaxDeduction({
      principal: 40_000_000,
      years: 35,
      annualRate: 0.7,
      balanceCap: JAPAN_TAX_PRESETS[1].cap, // ¥35M ZEH
      deductionYears: JAPAN_TAX_PRESETS[1].years,
      annualTaxCeiling: 250_000,
    });
    expect(res).not.toBeNull();
    expect(res!.qualifyingYears).toBe(13);
    // Year 1 ending balance > ¥35M -> capped at ¥35M -> 0.7% = ¥245,000 <= ¥250,000 ceiling
    expect(res!.firstYearCredit).toBe(245_000);
    expect(res!.totalTaxCredit).toBeGreaterThan(2_500_000);
    expect(res!.netInterestDuringWindow).toBeLessThan(res!.interestDuringWindow);
  });

  it('caps annual credit by the borrower’s annual tax ceiling when lower than 0.7%', () => {
    const res = calculateJapanTaxDeduction({
      principal: 50_000_000,
      years: 35,
      annualRate: 0.8,
      balanceCap: 45_000_000,
      deductionYears: 13,
      annualTaxCeiling: 150_000,
    });
    expect(res).not.toBeNull();
    expect(res!.firstYearCredit).toBe(150_000);
  });
});

describe('Singapore BUC Progressive Payment simulator', () => {
  it('covers all 8 Normal Payment Scheme milestones ending at 100% loan disbursement', () => {
    expect(SG_BUC_STAGES).toHaveLength(8);
    expect(SG_BUC_STAGES.at(-1)!.loanDisbursedPct).toBe(100);

    const rows = calculateSgBucSchedule(1_000_000, 30, 2.5);
    expect(rows).not.toBeNull();
    expect(rows).toHaveLength(8);
    expect(rows![0].disbursedAmount).toBe(125_000);
    expect(rows!.at(-1)!.disbursedAmount).toBe(1_000_000);
    for (let i = 1; i < rows!.length; i++) {
      expect(rows![i].estimatedMonthly).toBeGreaterThan(rows![i - 1].estimatedMonthly);
    }
    expect(calculateSgBucSchedule(0, 30, 2.5)).toBeNull();
  });
});

describe('Singapore MAS TDSR / MSR & CPF OA calculator', () => {
  it('enforces the MAS 4.0% stress floor and checks both MSR (30%) and TDSR (55%) for HDB/EC', () => {
    const res = calculateSgTdsrMsr({
      loanAmount: 600_000,
      years: 25,
      actualRatePct: 2.6,
      stressFloorPct: 4.0,
      grossMonthlyIncome: 10_000,
      otherMonthlyDebt: 500,
      monthlyCpfOa: 1_500,
      isHdbOrEc: true,
    });
    expect(res).not.toBeNull();
    expect(res!.stressRatePct).toBe(4.0);
    expect(res!.msrPct).not.toBeNull();
    expect(res!.msrPass).toBe(false);
    expect(res!.tdsrPass).toBe(true);
    expect(res!.maxLoanAtMsr).toBeLessThan(600_000);
    expect(res!.monthlyCashTopUp).toBeGreaterThan(0);
  });

  it('omits MSR for Private properties and uses actual rate when above 4.0% stress floor', () => {
    const res = calculateSgTdsrMsr({
      loanAmount: 900_000,
      years: 25,
      actualRatePct: 4.5,
      stressFloorPct: 4.0,
      grossMonthlyIncome: 15_000,
      otherMonthlyDebt: 1_000,
      monthlyCpfOa: 2_000,
      isHdbOrEc: false,
    });
    expect(res).not.toBeNull();
    expect(res!.stressRatePct).toBe(4.5);
    expect(res!.msrPct).toBeNull();
    expect(res!.msrPass).toBeNull();
    expect(res!.maxLoanAtMsr).toBeNull();
    expect(res!.tdsrPass).toBe(true);
    expect(res!.maxLoanAtTdsr).toBeGreaterThan(900_000);
  });
});

describe('Market-isolated SG and JP mortgage glossaries', () => {
  it('provides complete, distinct entries and bilingual search for JP', () => {
    expect(SG_GLOSSARY.length).toBeGreaterThanOrEqual(8);
    expect(JP_GLOSSARY.length).toBeGreaterThanOrEqual(10);
    for (const entry of JP_GLOSSARY) {
      expect(entry.termJa).toBeTruthy();
      expect(entry.definitionJa).toBeTruthy();
    }
    expect(filterGlossary(SG_GLOSSARY, 'TDSR').some((e) => e.id === 'tdsr')).toBe(true);
    expect(filterGlossary(JP_GLOSSARY, '団信').some((e) => e.id === 'danshin')).toBe(true);
    expect(
      filterGlossary(JP_GLOSSARY, 'unpaid interest').some((e) => e.id === 'five-year-125'),
    ).toBe(true);
    expect(filterGlossary(JP_GLOSSARY, 'SORA')).toHaveLength(0);
    expect(filterGlossary(SG_GLOSSARY, '団信')).toHaveLength(0);
  });
});
