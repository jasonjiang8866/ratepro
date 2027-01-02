import { useState } from 'react';
import { marketInfo, marketMoney, type MarketCode } from '../lib/markets';
import {
  formatBreakEven,
  isAtBreakEven,
  type BreakEvenSummary,
  type RefinanceResult,
} from '../lib/refinance';
import './refinance-savings.css';

type Metric = 'netEconomicSaving' | 'cashFlowSaving';

function monthLabel(month: number): string {
  return month === 0 ? 'Month 0 (upfront)' : `Month ${month}`;
}

export function BreakEvenDetails({
  summary,
  horizonMonths,
}: {
  summary: BreakEvenSummary;
  horizonMonths: number;
}) {
  const first = summary.firstBreakEvenMonth;
  const sustained = summary.sustainedBreakEvenMonth;
  const outside = (month: number) => (month > horizonMonths ? ' (beyond horizon)' : '');
  const reversals = summary.events.filter((event) => event.kind === 'return-to-loss');
  return (
    <span className="refi-break-even-details">
      <span>First: {first === 0 ? 'Month 0 (upfront)' : formatBreakEven(first)}</span>
      {first !== null && first > horizonMonths && <small>First recovery is beyond horizon.</small>}
      {reversals.length > 0 ? (
        <small className="refi-loss-note">
          Return to loss: {reversals.map((e) => monthLabel(e.month) + outside(e.month)).join('; ')}
        </small>
      ) : first !== null ? (
        <small>No return to loss after recovery.</small>
      ) : null}
      <small>
        Sustained to loan end:{' '}
        {sustained === null ? 'None' : monthLabel(sustained) + outside(sustained)}
      </small>
    </span>
  );
}

function axisMoney(value: number): string {
  if (Math.abs(value) < 1e-6) return '0';
  return new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

const SERIES = [
  { metric: 'netEconomicSaving', label: 'Economic saving', className: 'refi-economic' },
  { metric: 'cashFlowSaving', label: 'Cash-flow saving', className: 'refi-cash' },
] as const;

export function RefinanceSavings({ plan, market }: { plan: RefinanceResult; market: MarketCode }) {
  const [fullTerm, setFullTerm] = useState(false);
  return (
    <RefinanceSavingsView
      plan={plan}
      market={market}
      fullTerm={fullTerm}
      setFullTerm={setFullTerm}
    />
  );
}

export function RefinanceSavingsView({
  plan,
  market,
  fullTerm,
  setFullTerm,
}: {
  plan: RefinanceResult;
  market: MarketCode;
  fullTerm: boolean;
  setFullTerm: (fullTerm: boolean) => void;
}) {
  const end = fullTerm ? plan.totalMonths : plan.horizonMonths;
  const points = plan.monthly.slice(0, end + 1);
  const currency = marketInfo(market).currency;
  const values = points.flatMap((point) => [point.netEconomicSaving, point.cashFlowSaving]);
  const rawMin = Math.min(0, ...values);
  const rawMax = Math.max(0, ...values);
  // Scale before subtracting to avoid overflow with unusually large finite fees.
  const scale = Math.max(1, Math.abs(rawMin), Math.abs(rawMax));
  const low = rawMin / scale;
  const high = rawMax / scale;
  const pad = (high - low || 1) * 0.08;
  const min = low - pad;
  const max = high + pad;
  const left = 54;
  const right = 326;
  const top = 16;
  const bottom = 170;
  const x = (month: number) => left + (month / end) * (right - left);
  const y = (value: number) => bottom - ((value / scale - min) / (max - min)) * (bottom - top);
  const line = (metric: Metric) =>
    points
      .map(
        (point, i) =>
          `${i === 0 ? 'M' : 'L'}${x(point.month).toFixed(2)},${y(point[metric]).toFixed(2)}`,
      )
      .join(' ');
  const summaries = [plan.interestBreakEven, plan.cashflowBreakEven];
  const resets = plan.rateResets;
  const events = SERIES.flatMap((series, index) =>
    summaries[index].events.map((event) => ({ ...event, ...series })),
  ).sort((a, b) => a.month - b.month);
  const displayedEvents = events.filter((event) => event.month <= end);
  const timeline = [
    ...events.map((event) => ({ month: event.month, type: 'crossing' as const, event })),
    ...resets.map((reset) => ({ ...reset, type: 'reset' as const })),
  ].sort((a, b) => a.month - b.month);
  const xTicks = [...new Set([0, Math.round(end / 3), Math.round((end * 2) / 3), end])];
  const yTicks = [0, ...[rawMax, rawMin].filter((value) => Math.abs(y(value) - y(0)) > 17)];
  for (const extreme of [rawMax, rawMin]) {
    if (Math.abs(y(extreme) - y(0)) > 60) yTicks.push(extreme / 2);
  }
  const endPoint = points[points.length - 1];
  const horizonPoint = plan.monthly[plan.horizonMonths];
  const cashStatus = isAtBreakEven(horizonPoint.cashFlowSaving)
    ? 'At or above break-even'
    : 'Below break-even';
  const economicStatus = isAtBreakEven(horizonPoint.netEconomicSaving)
    ? 'At or above break-even'
    : 'Below break-even';
  const formatSigned = (value: number) =>
    `${value < 0 ? '−' : value > 0 ? '+' : ''}${marketMoney(Math.abs(value), market)}`;

  return (
    <figure className="refi-savings" aria-label={`${currency} cumulative refinance savings`}>
      <figcaption>
        <strong>Cumulative savings</strong>
        <small>After switching costs · {currency} · month-end values</small>
      </figcaption>
      <div className="refi-chart-range" role="group" aria-label="Savings chart range">
        <button type="button" aria-pressed={!fullTerm} onClick={() => setFullTerm(false)}>
          {plan.horizonYears}y horizon
        </button>
        <button type="button" aria-pressed={fullTerm} onClick={() => setFullTerm(true)}>
          Full loan term
        </button>
      </div>
      <div className="refi-chart-legend">
        {SERIES.map((series) => (
          <span key={series.metric}>
            <i className={series.className} />
            {series.label}
          </span>
        ))}
        <span>○ Break-even</span>
        <span>× Return to loss</span>
        {resets.length > 0 && (
          <span>
            <i className="refi-reset" />
            Rate reset
          </span>
        )}
      </div>
      <svg
        className="refi-savings-svg"
        viewBox="0 0 340 200"
        role="img"
        aria-label={`${currency} cumulative savings, months 0 to ${end}`}
      >
        <title>Economic and cash-flow savings after switching costs</title>
        <desc>
          Solid line is economic saving; dashed line is cash-flow saving. Circles mark recovery,
          crosses mark return to loss, vertical dotted lines mark each change of rate. Exact events
          are listed below.
        </desc>
        {yTicks.map((value) => (
          <g key={value}>
            <line
              className={value === 0 ? 'refi-zero' : 'refi-gridline'}
              x1={left}
              x2={right}
              y1={y(value)}
              y2={y(value)}
            />
            <text x={left - 6} y={y(value) + 3} textAnchor="end">
              {axisMoney(value)}
            </text>
          </g>
        ))}
        {xTicks.map((month) => (
          <text key={month} x={x(month)} y={bottom + 16} textAnchor="middle">
            M{month}
          </text>
        ))}
        {resets
          .filter((r) => r.month <= end)
          .map(({ month: reset }) => (
            <line
              key={reset}
              className="refi-reset"
              data-rate-reset-month={reset}
              x1={x(reset)}
              x2={x(reset)}
              y1={top}
              y2={bottom}
            >
              <title>{`Rate reset: ${monthLabel(reset)}`}</title>
            </line>
          ))}
        {SERIES.map((series) => (
          <path
            key={series.metric}
            className={series.className}
            d={line(series.metric)}
            fill="none"
          />
        ))}
        {displayedEvents.map((event) => {
          const cx = x(event.month);
          const cy = y(points[event.month][event.metric]);
          const label = `${event.label}: ${event.kind === 'break-even' ? 'Break-even' : 'Return to loss'}, ${monthLabel(event.month)}`;
          return (
            <g
              key={`${event.metric}-${event.month}`}
              className={event.className}
              data-event={event.kind}
              data-month={event.month}
              data-metric={event.metric}
            >
              <title>{label}</title>
              {event.kind === 'break-even' ? (
                <circle className="refi-recovery" cx={cx} cy={cy} r={3.5} />
              ) : (
                <path
                  className="refi-reversal"
                  d={`M${cx - 4},${cy - 4} l8,8 M${cx - 4},${cy + 4} l8,-8`}
                  fill="none"
                />
              )}
            </g>
          );
        })}
      </svg>
      <div className="refi-chart-end">
        <span>
          At month {end} · Economic <strong>{formatSigned(endPoint.netEconomicSaving)}</strong>
        </span>
        <span>
          Cash flow <strong>{formatSigned(endPoint.cashFlowSaving)}</strong>
        </span>
      </div>
      <div className="refi-chart-horizon-status">
        Evaluation horizon (Month {plan.horizonMonths}): Economic — {economicStatus}; cash flow —{' '}
        {cashStatus}.
      </div>
      <ul className="refi-chart-events" aria-label="Loan-term savings events">
        {timeline.map((item) =>
          item.type === 'reset' ? (
            <li key={`rate-reset-${item.month}`}>
              <strong>{monthLabel(item.month)} · Rate reset</strong>{' '}
              {Number(item.fromRate.toFixed(4))}% → {Number(item.toRate.toFixed(4))}%
              {item.month > end ? ' (outside chart)' : ''}
            </li>
          ) : (
            <li
              key={`${item.event.metric}-${item.month}`}
              className={item.event.kind === 'return-to-loss' ? 'refi-loss-note' : undefined}
            >
              <strong>
                {monthLabel(item.month)} ·{' '}
                {item.event.kind === 'break-even' ? 'Break-even' : 'Return to loss'}
              </strong>{' '}
              — {item.event.label}
              {item.month > end ? ' (outside chart)' : ''}
            </li>
          ),
        )}
        {events.length === 0 && <li>No break-even during the modeled loan term.</li>}
      </ul>
      <small className="refi-chart-disclaimer">
        Amounts are rounded for display; events use unrounded monthly values. Sustained means
        non-negative through the modeled loan term, not a guarantee of future rates.
      </small>
    </figure>
  );
}
