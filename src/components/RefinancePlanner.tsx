import { useState } from 'react';
import { marketInfo, marketMoney, type MarketCode } from '../lib/markets';
import {
  defaultRefinanceDraft,
  isAtBreakEven,
  type MarketRefinanceDefaults,
} from '../lib/refinance';
import { calculateHoldingCosts } from '../lib/holding-cost';
import { defaultTerms, exitTerms, HoldingCostComparison } from './HoldingCostComparison';
import { Input } from './ui/input';
import { BreakEvenDetails, RefinanceSavings } from './RefinanceSavings';

type Props = {
  market: MarketCode;
  principal: string;
  years: string;
};

function signedMoney(value: number, market: MarketCode): string {
  const abs = marketMoney(Math.abs(value), market);
  if (Math.abs(value) < 0.5) return abs;
  return value > 0 ? `+${abs}` : `−${abs}`;
}

function parseField(raw: string): number {
  if (raw.trim() === '') return Number.NaN;
  return Number(raw.replaceAll(',', ''));
}

export function RefinancePlanner({ market, principal, years }: Props) {
  const currency = marketInfo(market).currency;
  const principalNum = parseField(principal);
  const yearsNum = parseField(years);
  const [draft, setDraft] = useState<MarketRefinanceDefaults>(() =>
    defaultRefinanceDraft(market, principalNum),
  );

  const setField = (key: keyof MarketRefinanceDefaults, value: string) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const clampedHorizon =
    Number.isFinite(yearsNum) && yearsNum >= 1
      ? Math.min(yearsNum, parseField(draft.horizonYears))
      : parseField(draft.horizonYears);

  const [usePercentageFee, setUsePercentageFee] = useState(market === 'JP');
  const upfrontFees =
    usePercentageFee && Number.isFinite(principalNum) && principalNum > 0
      ? defaultRefinanceDraft('JP', principalNum).upfrontFees
      : draft.upfrontFees;
  const [terms, setTerms] = useState(() => defaultTerms(market));
  const { plan, costs } = calculateHoldingCosts(
    {
      market,
      principal: principalNum,
      years: yearsNum,
      horizonYears: clampedHorizon,
      currentRate: parseField(draft.currentRate),
      newInitialRate: parseField(draft.newInitialRate),
      initialPeriodYears: parseField(draft.initialPeriodYears),
      newThereafterRate: parseField(draft.newThereafterRate),
      rateAddonBps: parseField(draft.rateAddonBps),
      upfrontFees: parseField(upfrontFees),
      cashRebate: parseField(draft.cashRebate),
      clawbackOrPenalty: parseField(draft.clawbackOrPenalty),
    },
    parseField(terms.repriceRate),
    parseField(terms.repriceFee),
    exitTerms(terms),
  );

  const prefix = market === 'SG' ? 'sg-refi' : 'jp-refi';
  const showThereafter = parseField(draft.initialPeriodYears) > 0;

  return (
    <section
      className="watch-card refinance-planner"
      aria-label={`${currency} total-cost and refinance break-even planner`}
    >
      <details className="refi-details">
        <summary className="refi-summary">
          <span className="eyebrow">TOTAL COST &amp; REFINANCE · {currency}</span>
          <strong>Will refinancing break even?</strong>
          <small>
            {market === 'SG'
              ? 'Compare staying, repricing and refinancing with fees, rebates and lock-ins'
              : 'Compare borrowing costs, Danshin riders and a rate reset with staying or repricing'}
          </small>
        </summary>

        <div className="refi-body">
          <p className="calc-footnote">
            Use your outstanding balance and remaining term above. These examples are editable.
            Include legal and valuation costs in refinance fees. Enter any penalty and subsidy
            repayment due for switching today under “Old loan exit today”. Fees added to the loan
            are outside this model.
          </p>

          <div
            className="refi-presets"
            role="group"
            aria-label={`${currency} illustrative presets`}
          >
            {market === 'SG' ? (
              <>
                <button
                  type="button"
                  onClick={() => setTerms((t) => ({ ...t, repriceFee: '800' }))}
                >
                  Reprice (S$800 fee)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      upfrontFees: '2500',
                      cashRebate: '2000',
                    }))
                  }
                >
                  Refinance (S$2.5k · S$2k rebate)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      rateAddonBps: d.rateAddonBps === '100' ? '0' : '100',
                    }))
                  }
                >
                  {draft.rateAddonBps === '100' ? 'Clear +100 bps stress' : 'Stress +100 bps'}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  aria-pressed={usePercentageFee}
                  onClick={() => {
                    setUsePercentageFee(true);
                    setField('rateAddonBps', '0');
                  }}
                >
                  2.2% upfront fee
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUsePercentageFee(false);
                    setDraft((d) => ({ ...d, upfrontFees: '55000', rateAddonBps: '20' }));
                  }}
                >
                  Guarantee-in-rate (+20 bps)
                </button>
                <button type="button" onClick={() => setField('rateAddonBps', '18')}>
                  Flat 35 Duet (+18 bps)
                </button>
                <button type="button" onClick={() => setField('rateAddonBps', '24')}>
                  3-Disease Danshin (+24 bps)
                </button>
              </>
            )}
          </div>

          <div className="refi-grid">
            <div>
              <label htmlFor={`${prefix}-current`} className="field-label">
                Current annual rate (%)
              </label>
              <Input
                id={`${prefix}-current`}
                type="number"
                min="0"
                max="30"
                step="0.01"
                value={draft.currentRate}
                onChange={(e) => setField('currentRate', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-new-init`} className="field-label">
                New initial rate (%)
              </label>
              <Input
                id={`${prefix}-new-init`}
                type="number"
                min="0"
                max="30"
                step="0.01"
                value={draft.newInitialRate}
                onChange={(e) => setField('newInitialRate', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-init-yrs`} className="field-label">
                Initial period (years)
              </label>
              <Input
                id={`${prefix}-init-yrs`}
                type="number"
                min="0"
                max={market === 'SG' ? 35 : 50}
                step="1"
                value={draft.initialPeriodYears}
                onChange={(e) => setField('initialPeriodYears', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-thereafter`} className="field-label">
                Thereafter rate (%)
              </label>
              <Input
                id={`${prefix}-thereafter`}
                type="number"
                min="0"
                max="30"
                step="0.01"
                disabled={!showThereafter}
                value={draft.newThereafterRate}
                onChange={(e) => setField('newThereafterRate', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-addon`} className="field-label">
                Rate add-on / stress (bps)
              </label>
              <Input
                id={`${prefix}-addon`}
                type="number"
                min="-500"
                max="500"
                step="1"
                value={draft.rateAddonBps}
                onChange={(e) => setField('rateAddonBps', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-horizon`} className="field-label">
                Evaluation horizon (years)
              </label>
              <Input
                id={`${prefix}-horizon`}
                type="number"
                min="1"
                max={market === 'SG' ? 35 : 50}
                step="1"
                value={draft.horizonYears}
                onChange={(e) => setField('horizonYears', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-fees`} className="field-label">
                Refinance fees ({currency})
              </label>
              <Input
                id={`${prefix}-fees`}
                type="number"
                min="0"
                step={market === 'SG' ? '100' : '10000'}
                value={upfrontFees}
                onChange={(e) => {
                  setUsePercentageFee(false);
                  setField('upfrontFees', e.target.value);
                }}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-rebate`} className="field-label">
                Cash rebate / subsidy ({currency})
              </label>
              <Input
                id={`${prefix}-rebate`}
                type="number"
                min="0"
                step={market === 'SG' ? '100' : '10000'}
                value={draft.cashRebate}
                onChange={(e) => setField('cashRebate', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-penalty`} className="field-label">
                Old loan exit today ({currency})
              </label>
              <Input
                id={`${prefix}-penalty`}
                type="number"
                min="0"
                step={market === 'SG' ? '100' : '10000'}
                value={draft.clawbackOrPenalty}
                onChange={(e) => setField('clawbackOrPenalty', e.target.value)}
              />
            </div>
          </div>

          {plan && (
            <HoldingCostComparison
              market={market}
              months={plan.horizonMonths}
              terms={terms}
              setTerms={setTerms}
              costs={costs}
            />
          )}
          {plan ? (
            <div className="refi-results" aria-live="polite">
              <span className="eyebrow">Refinance vs stay · without early payoff</span>
              <div
                className={
                  isAtBreakEven(plan.horizonNetEconomicSaving)
                    ? 'refi-verdict refi-verdict-positive'
                    : 'refi-verdict refi-verdict-negative'
                }
              >
                <span>
                  Net economic saving over {plan.horizonYears}{' '}
                  {plan.horizonYears === 1 ? 'year' : 'years'} (interest saved − net fees)
                </span>
                <strong>{signedMoney(plan.horizonNetEconomicSaving, market)}</strong>
                <small>
                  {isAtBreakEven(plan.horizonNetEconomicSaving) &&
                  isAtBreakEven(-plan.horizonNetEconomicSaving)
                    ? 'Interest savings match the net switching cost over the evaluation horizon.'
                    : plan.horizonNetEconomicSaving > 0
                      ? `Interest saved (${marketMoney(plan.horizonInterestSaved, market)}) exceeds net switching cost (${marketMoney(plan.netSwitchingCost, market)}).`
                      : `Switching cost or higher rate outweighs interest savings over ${plan.horizonYears} ${plan.horizonYears === 1 ? 'year' : 'years'}.`}
                </small>
              </div>

              <dl className="refi-kpis">
                <div className="refi-kpi">
                  <dt>Economic break-even (loan term)</dt>
                  <dd>
                    <BreakEvenDetails
                      summary={plan.interestBreakEven}
                      horizonMonths={plan.horizonMonths}
                    />
                  </dd>
                </div>
                <div className="refi-kpi">
                  <dt>Cash-flow break-even (loan term)</dt>
                  <dd>
                    <BreakEvenDetails
                      summary={plan.cashflowBreakEven}
                      horizonMonths={plan.horizonMonths}
                    />
                  </dd>
                </div>
                <div className="refi-kpi">
                  <dt>Monthly payment change</dt>
                  <dd>
                    {signedMoney(plan.initialMonthlyDelta, market)}/mo
                    {plan.next.hasRateReset && (
                      <small>
                        After Yr {draft.initialPeriodYears}:{' '}
                        {marketMoney(plan.next.thereafterMonthly, market)}/mo (
                        {signedMoney(plan.thereafterMonthlyDelta, market)})
                      </small>
                    )}
                  </dd>
                </div>
                <div className="refi-kpi">
                  <dt>Net switching cost</dt>
                  <dd>{marketMoney(plan.netSwitchingCost, market)}</dd>
                </div>
              </dl>

              <RefinanceSavings plan={plan} market={market} />

              <div
                className="refi-table-wrap"
                tabIndex={0}
                role="region"
                aria-label={`${currency} refinance cumulative breakdown`}
              >
                <table className="refi-table">
                  <caption className="sr-only">
                    Cumulative interest savings, net economic saving, and ending balance by year
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Year</th>
                      <th scope="col">Interest saved</th>
                      <th scope="col">Net saving</th>
                      <th scope="col">New balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.yearly.map((row) => (
                      <tr key={row.year}>
                        <th scope="row">Yr {row.year}</th>
                        <td data-label="Interest saved">
                          {signedMoney(row.interestSaved, market)}
                        </td>
                        <td data-label="Net saving">
                          {signedMoney(row.netEconomicSaving, market)}
                        </td>
                        <td data-label="New balance">
                          {marketMoney(row.newEndingBalance, market)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <p className="text-sm" role="alert">
              Enter valid loan amount, tenure, horizon (whole years up to tenure), rates (0–30%) and
              non-negative fees to calculate break-even.
            </p>
          )}

          <p className="calc-footnote">
            {market === 'SG'
              ? 'Illustrative amortisation model. Re-amortises after the initial period. Excludes CPF OA accrued interest, partial prepayments and partial rebate clawbacks. Confirm actual fees and subsidies with your lender.'
              : 'Illustrative amortisation model. Re-amortises after any initial fixed period. Excludes Japanese mortgage tax credit (住宅ローン控除), bonus repayments and the 5-year / 125% variable payment rule. Confirm exact origination fees, registration taxes and Danshin terms with your lender.'}
          </p>
        </div>
      </details>
    </section>
  );
}
