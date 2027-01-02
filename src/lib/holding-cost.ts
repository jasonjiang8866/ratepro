import { calculateRefinancePlan, type LoanHorizonMetrics, type RefinanceInput } from './refinance';

export type Option = 'stay' | 'reprice' | 'refinance';
export type ExitRule = { lockedMonths: number; penaltyPct: number };
export type ExitTerms = Record<Option, ExitRule> & { rebateMonths: number };

export type HoldingCosts = Record<
  Option,
  {
    interest: number;
    netUpfront: number;
    endingBalance: number;
    penalty: number;
    rebateReturned: number;
    total: number;
    saved: number;
  }
>;

function validRule(rule: ExitRule) {
  return (
    Number.isSafeInteger(rule.lockedMonths) &&
    rule.lockedMonths >= 0 &&
    Number.isFinite(rule.penaltyPct) &&
    rule.penaltyPct >= 0 &&
    rule.penaltyPct <= 100
  );
}

// Same balance and remaining term for all three choices. A payoff is modelled
// immediately after payment N. End-of-horizon charges never enter month zero
// or the continuing-loan break-even series.
export function calculateHoldingCosts(
  input: RefinanceInput,
  repriceRate: number,
  repriceFee: number,
  exit?: ExitTerms,
): { plan: ReturnType<typeof calculateRefinancePlan>; costs: HoldingCosts | null } {
  const plan = Number.isInteger(input.horizonYears) ? calculateRefinancePlan(input) : null;
  if (!plan) return { plan, costs: null };
  if (
    exit &&
    (!validRule(exit.stay) ||
      !validRule(exit.reprice) ||
      !validRule(exit.refinance) ||
      !Number.isSafeInteger(exit.rebateMonths) ||
      exit.rebateMonths < 0)
  ) {
    return { plan, costs: null };
  }

  const reprice = calculateRefinancePlan({
    ...input,
    newInitialRate: repriceRate,
    newThereafterRate: repriceRate,
    initialPeriodYears: 0,
    additionalResets: undefined,
    rateAddonBps: 0,
    upfrontFees: repriceFee,
    cashRebate: 0,
    clawbackOrPenalty: 0,
  });
  if (!reprice) return { plan, costs: null };

  const months = plan.horizonMonths;
  function cost(key: Option, loan: LoanHorizonMetrics, netUpfront: number) {
    const rule = exit?.[key];
    const balance = loan.endingBalance;
    const penalty = rule && months < rule.lockedMonths ? (balance * rule.penaltyPct) / 100 : 0;
    const rebateReturned =
      key === 'refinance' && exit && months < exit.rebateMonths && balance > 0
        ? input.cashRebate
        : 0;
    const interest = loan.horizonInterest;
    // Instalments + residual debt - initial debt = interest. Counting principal
    // as a cost would reward paying down the loan more slowly.
    const total = interest + netUpfront + penalty + rebateReturned;
    return { interest, netUpfront, endingBalance: balance, penalty, rebateReturned, total };
  }

  const stay = cost('stay', plan.current, 0);
  const repriced = cost('reprice', reprice.next, reprice.netSwitchingCost);
  const refinanced = cost('refinance', plan.next, plan.netSwitchingCost);
  const costs = {
    stay: { ...stay, saved: 0 },
    reprice: { ...repriced, saved: stay.total - repriced.total },
    refinance: { ...refinanced, saved: stay.total - refinanced.total },
  };
  return {
    plan,
    costs: Object.values(costs).every(
      (row) => Number.isFinite(row.total) && Number.isFinite(row.saved),
    )
      ? costs
      : null,
  };
}
