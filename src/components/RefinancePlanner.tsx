import { useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import type { OfferResult, RefinanceQuote } from '../lib/refinance-offer';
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

export type RefinanceActions = { select: (quote: RefinanceQuote) => void };
type Props = {
  ref: Ref<RefinanceActions>;
  resolveOffer: (id: string) => OfferResult;
  offerInputs?: (id: string) => ReactNode;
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

export function RefinancePlanner({
  market,
  principal,
  years,
  ref,
  resolveOffer,
  offerInputs,
}: Props) {
  const currency = marketInfo(market).currency;
  const principalNum = parseField(principal);
  const yearsNum = parseField(years);
  const [draft, setDraft] = useState<MarketRefinanceDefaults>(() =>
    defaultRefinanceDraft(market, principalNum),
  );

  const rebateEdited = useRef(false);
  function setField(key: keyof MarketRefinanceDefaults, value: string) {
    if (key === 'cashRebate') rebateEdited.current = true;
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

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
  const disclosure = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<{
    quote: RefinanceQuote;
    manual: RefinanceQuote['fields'];
    manualLock: string;
    manualRebate: string;
  }>();
  const quote = selected?.quote;
  const latest = quote && resolveOffer(quote.id);
  const invalid = latest && (!latest.ok || JSON.stringify(latest.quote) !== JSON.stringify(quote));

  useImperativeHandle(ref, () => ({
    select(next) {
      if (next.market !== market || !disclosure.current) return;
      const { newInitialRate, initialPeriodYears, newThereafterRate, rateAddonBps } = draft;
      setSelected({
        quote: next,
        manual: selected?.manual ?? {
          newInitialRate,
          initialPeriodYears,
          newThereafterRate,
          rateAddonBps,
        },
        manualLock: selected?.manualLock ?? terms.refinanceMonths,
        manualRebate: selected?.manualRebate ?? draft.cashRebate,
      });
      setDraft((d) => ({
        ...d,
        ...next.fields,
        cashRebate: rebateEdited.current ? d.cashRebate : '0',
      }));
      setTerms((t) => ({
        ...t,
        refinanceMonths:
          next.lockMonths !== null
            ? String(next.lockMonths)
            : selected && selected.quote.lockMonths !== null
              ? selected.manualLock
              : t.refinanceMonths,
      }));
      disclosure.current.open = true;
      summary.current?.focus({ preventScroll: true });
      summary.current?.scrollIntoView({ block: 'start' });
    },
  }));

  function detach() {
    if (!selected) return;
    setDraft((d) => ({
      ...d,
      ...selected.manual,
      cashRebate: rebateEdited.current ? d.cashRebate : selected.manualRebate,
    }));
    setTerms((t) => ({ ...t, refinanceMonths: selected.manualLock }));
    setSelected(undefined);
    summary.current?.focus({ preventScroll: true });
  }

  const { plan, costs } = invalid
    ? { plan: null, costs: null }
    : calculateHoldingCosts(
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
          additionalResets: quote?.resets?.slice(1),
          upfrontFees: parseField(upfrontFees),
          cashRebate: parseField(draft.cashRebate),
          clawbackOrPenalty: parseField(draft.clawbackOrPenalty),
        },
        parseField(terms.repriceRate),
        parseField(terms.repriceFee),
        exitTerms(terms),
      );

  const prefix = market === 'SG' ? 'sg-refi' : 'jp-refi';
  const assumption = parseField(draft.newThereafterRate);
  const validAssumption = assumption >= 0 && assumption <= 30;
  const showThereafter = parseField(draft.initialPeriodYears) > 0;

  return (
    <section
      className="watch-card refinance-planner"
      aria-label={`${currency} total-cost and refinance break-even planner`}
    >
      <details ref={disclosure} className="refi-details">
        <summary ref={summary} className="refi-summary">
          <span className="eyebrow">TOTAL COST &amp; REFINANCE · {currency}</span>
          <strong>Will refinancing break even?</strong>
          <small>
            {market === 'SG'
              ? 'Compare staying, repricing and refinancing with fees, rebates and lock-ins'
              : 'Compare borrowing costs, Danshin riders and a rate reset with staying or repricing'}
          </small>
        </summary>

        <div className="refi-body">
          {quote && (
            <div className="linked-rate" data-linked-offer={quote.id}>
              <div className="eyebrow">Refinance scenario · {currency}</div>
              <strong>{quote.title}</strong>
              {offerInputs?.(quote.id)}
              {invalid ? (
                <p role="alert">
                  {latest && !latest.ok ? latest.reason : 'The terms or benchmark changed.'} Select
                  a current offer to recalculate.
                </p>
              ) : (
                <>
                  {plan && costs && (
                    <button
                      type="button"
                      className="linked-saving"
                      onClick={() => {
                        const result =
                          disclosure.current?.querySelector<HTMLElement>('.holding-result');
                        result?.focus({ preventScroll: true });
                        result?.scrollIntoView({ block: 'center' });
                      }}
                    >
                      <b>{signedMoney(costs.refinance.saved, market)}</b>
                      <span>
                        Estimated savings vs staying · {plan.horizonMonths / 12} yr
                        {terms.payOff ? ' · full payoff' : ''}
                      </span>
                      <u>Compare all three options ↓</u>
                    </button>
                  )}
                  <p>{quote.note}</p>
                  {plan && Number(draft.rateAddonBps) !== 0 && (
                    <p>
                      Calculation applies an additional {Number(draft.rateAddonBps) > 0 ? '+' : ''}
                      {Number(draft.rateAddonBps)} bps to each rate below (0–30% range).
                    </p>
                  )}
                  <div className="linked-steps">
                    <span>
                      Start <b>{quote.fields.newInitialRate}%</b>
                    </span>
                    {(
                      quote.resets ??
                      (showThereafter
                        ? [
                            {
                              afterYears: Number(quote.fields.initialPeriodYears),
                              rate: quote.fields.newThereafterRate,
                            },
                          ]
                        : [])
                    ).map((step) => (
                      <span key={step.afterYears}>
                        Year {step.afterYears + 1}{' '}
                        {step.rate !== '' ? (
                          <b>{step.rate}%</b>
                        ) : validAssumption ? (
                          <b>Assumed {assumption}%</b>
                        ) : (
                          <button
                            type="button"
                            onClick={() => document.getElementById(prefix + '-thereafter')?.focus()}
                          >
                            Enter rate
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  <p>
                    {quote.lockMonths === null
                      ? 'Lock-in is a scenario input. Confirm it with the bank.'
                      : 'Published lock-in · ' + quote.lockMonths + ' months.'}{' '}
                    Fees, rebates, penalties and any extra stress below are scenario inputs. Check
                    eligibility with the bank.
                  </p>
                </>
              )}
              <div className="linked-actions">
                <a href={quote.url} target="_blank" rel="noreferrer">
                  Source ↗
                </a>
                <button type="button" onClick={detach}>
                  Restore manual rates
                </button>
              </div>
            </div>
          )}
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
                  onClick={() => {
                    rebateEdited.current = true;
                    setDraft((d) => ({
                      ...d,
                      upfrontFees: '2500',
                      cashRebate: '2000',
                    }));
                  }}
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
                readOnly={!!quote}
                value={invalid ? '' : draft.newInitialRate}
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
                readOnly={!!quote}
                value={draft.initialPeriodYears}
                onChange={(e) => setField('initialPeriodYears', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-thereafter`} className="field-label">
                {quote?.resets ? 'First reset rate (%)' : 'Thereafter rate (%)'}
              </label>
              <Input
                id={`${prefix}-thereafter`}
                type="number"
                min="0"
                max="30"
                step="0.01"
                readOnly={!!quote?.fields.newThereafterRate}
                disabled={!showThereafter}
                placeholder={quote?.fields.newThereafterRate === '' ? 'Required' : undefined}
                value={invalid && quote?.fields.newThereafterRate ? '' : draft.newThereafterRate}
                onChange={(e) => setField('newThereafterRate', e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-addon`} className="field-label">
                {quote ? 'Additional stress (bps)' : 'Rate add-on / stress (bps)'}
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
                    {plan.rateResets.map((reset) => (
                      <small key={reset.month}>
                        Month {reset.month} · {marketMoney(reset.monthly, market)}/mo (
                        {signedMoney(reset.monthly - plan.current.initialMonthly, market)})
                      </small>
                    ))}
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
          ) : invalid ? null : quote && showThereafter && !draft.newThereafterRate ? (
            <p role="alert" className="text-sm">
              Enter the assumed thereafter rate to see your costs. The initial rate ends after year{' '}
              {draft.initialPeriodYears}.
            </p>
          ) : (
            <p className="text-sm" role="alert">
              Enter valid loan amount, tenure, horizon (whole years up to tenure), rates (0–30%) and
              non-negative fees to calculate break-even.
            </p>
          )}

          <p className="calc-footnote">
            {market === 'SG'
              ? 'Illustrative amortisation model. Re-amortises at each rate reset. Excludes CPF OA accrued interest, partial prepayments and partial rebate clawbacks. Confirm actual fees and subsidies with your lender.'
              : 'Illustrative amortisation model. Re-amortises after any initial fixed period. Excludes Japanese mortgage tax credit (住宅ローン控除), bonus repayments and the 5-year / 125% variable payment rule. Confirm exact origination fees, registration taxes and Danshin terms with your lender.'}
          </p>
        </div>
      </details>
    </section>
  );
}
