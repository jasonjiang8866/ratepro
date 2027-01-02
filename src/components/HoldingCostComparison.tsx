import type { Dispatch, SetStateAction } from 'react';
import type { ExitTerms, HoldingCosts, Option } from '../lib/holding-cost';
import { marketInfo, marketMoney, type MarketCode } from '../lib/markets';
import { Input } from './ui/input';
import './holding-cost.css';

const choices = ['stay', 'reprice', 'refinance'] as const;
const labels = { stay: 'Stay', reprice: 'Reprice', refinance: 'Refinance' };

export function defaultTerms(market: MarketCode) {
  return {
    repriceRate: market === 'SG' ? '2.65' : '1.75',
    repriceFee: market === 'SG' ? '800' : '0',
    payOff: false,
    stayMonths: '0',
    stayPct: '0',
    repriceMonths: '0',
    repricePct: '0',
    refinanceMonths: '0',
    refinancePct: '0',
    rebateMonths: '0',
  };
}

type Terms = ReturnType<typeof defaultTerms>;

export function exitTerms(terms: Terms): ExitTerms | undefined {
  if (!terms.payOff) return undefined;
  const rule = (key: Option) => ({
    lockedMonths: parseFloat(terms[`${key}Months`]),
    penaltyPct: parseFloat(terms[`${key}Pct`]),
  });
  return {
    stay: rule('stay'),
    reprice: rule('reprice'),
    refinance: rule('refinance'),
    rebateMonths: parseFloat(terms.rebateMonths),
  };
}

type Props = {
  market: MarketCode;
  months: number;
  terms: Terms;
  setTerms: Dispatch<SetStateAction<Terms>>;
  costs: HoldingCosts | null;
};

export function HoldingCostComparison({ market, months, terms, setTerms, costs }: Props) {
  const money = (n: number) => marketMoney(n, market);
  const currency = marketInfo(market).currency;
  const totals = costs ? choices.map((key) => costs[key].total) : [];
  const best = Math.min(...totals.map((n) => Math.round(n)));
  const scale = Math.max(1, ...totals.map(Math.abs));

  function field(key: Exclude<keyof Terms, 'payOff'>, label: string, max?: number) {
    const id = market + '-holding-' + key;
    return (
      <div>
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        <Input
          id={id}
          type="number"
          min="0"
          max={max}
          step={key.endsWith('Months') ? 1 : 'any'}
          value={terms[key]}
          onChange={(event) => {
            const value = event.target.value;
            setTerms((previous) => ({ ...previous, [key]: value }));
          }}
        />
      </div>
    );
  }

  return (
    <section aria-label={currency + ' holding costs'} className="holding">
      <h3>Stay, reprice or refinance?</h3>
      <div className="refi-grid">
        {field('repriceRate', 'Reprice rate (%)', 30)}
        {field('repriceFee', 'Reprice fees (' + currency + ')')}
      </div>
      <p>
        Stay and reprice use constant rates. Include all same-bank charges in reprice fees. The new
        rate, reset, stress and rebate above apply only to refinancing.
      </p>
      <label className="holding-toggle">
        <input
          type="checkbox"
          checked={terms.payOff}
          onChange={(event) => {
            const payOff = event.target.checked;
            setTerms((previous) => ({ ...previous, payOff }));
          }}
        />
        Repay in full after month {months}
      </label>
      {terms.payOff && (
        <div className="holding-exit">
          <p>
            Enter months from today. Before the lock ends, the penalty applies to the remaining
            balance. The refinance rebate is returned in full if you exit early within its separate
            window. Zero means no charge.
          </p>
          <div className="refi-grid">
            {choices.map((key) => (
              <div key={key} className="holding-pair">
                {field(`${key}Months`, labels[key] + ' lock (months)')}
                {field(`${key}Pct`, labels[key] + ' penalty (%)', 100)}
              </div>
            ))}
            {field('rebateMonths', 'Rebate clawback (months)')}
          </div>
        </div>
      )}
      {costs ? (
        <div className="holding-result" tabIndex={-1} aria-live="polite">
          <span className="eyebrow">
            {months / 12}-YEAR COST · {terms.payOff ? 'FULL PAYOFF' : 'CONTINUE PAYMENTS'}
          </span>
          {choices.map((key) => {
            const row = costs[key];
            const lowest = Math.round(row.total) === best;
            const saving =
              Math.abs(row.saved) < 0.5
                ? 'Even with stay'
                : money(Math.abs(row.saved)) +
                  (row.saved > 0 ? ' less' : ' more') +
                  ' than staying';
            return (
              <div key={key} data-choice={key} className="holding-row" data-lowest={lowest}>
                <div className="holding-label">
                  <strong>{labels[key]}</strong>
                  {lowest && <span>Lowest</span>}
                  <b>{money(row.total)}</b>
                </div>
                {row.total >= 0 && (
                  <div className="holding-track" aria-hidden="true">
                    <div style={{ width: (row.total / scale) * 100 + '%' }} />
                  </div>
                )}
                {key !== 'stay' && <strong className="holding-delta">{saving}</strong>}
                <p>
                  Interest {money(row.interest)} · Net upfront {money(row.netUpfront)}
                  {terms.payOff && (
                    <>
                      {' '}
                      · Exit fee {money(row.penalty)}
                      {key === 'refinance' && <> · Rebate returned {money(row.rebateReturned)}</>}
                    </>
                  )}{' '}
                  · {terms.payOff ? 'Payoff balance' : 'Balance'} {money(row.endingBalance)}
                </p>
              </div>
            );
          })}
          <p>
            Cost includes interest and net charges. Repaying principal reduces debt, so it is
            excluded. Rounded to whole {currency}.
          </p>
        </div>
      ) : (
        <p role="alert">
          Enter a reprice rate of 0–30%, non-negative fees, whole months and penalties of 0–100%.
        </p>
      )}
    </section>
  );
}
