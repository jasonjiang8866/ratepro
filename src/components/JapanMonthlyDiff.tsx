import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { AnalyticsIndexSchema, type AnalyticsIndex } from '../lib/history';
import {
  buildJapanRateDayDiffs,
  formatBps,
  formatJpRateDay,
  formatRatePercent,
  summarizeBankGroup,
  type JpDiffPurpose,
} from '../lib/japan-diff';

export function JapanMonthlyDiff({ mode = 'bulletin' }: { mode?: 'bulletin' | 'full' }) {
  const [index, setIndex] = useState<AnalyticsIndex>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [purpose, setPurpose] = useState<JpDiffPurpose>('Purchase');
  const [selectedDay, setSelectedDay] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    fetch('/data/analytics/v1/JP/index.json', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw Error(`Monthly diff data unavailable (${res.status})`);
        return res.json();
      })
      .then((raw) => {
        const parsed = AnalyticsIndexSchema.parse(raw);
        if (parsed.market !== 'JP') throw Error('Unexpected market in Japan analytics feed');
        if (!controller.signal.aborted) setIndex(parsed);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'Unable to load Japan monthly changes');
      });
    return () => controller.abort();
  }, [retry]);

  if (error) {
    return (
      <section className="jp-diff-bulletin" aria-label="Japan monthly rate-day changes">
        <div className="eyebrow">MONTHLY RATE-DAY DIFF</div>
        <h2>Monthly rate-day changes</h2>
        <p role="alert">
          {error}.{' '}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            Retry
          </button>
        </p>
      </section>
    );
  }

  if (!index) {
    return (
      <section className="jp-diff-bulletin" aria-label="Japan monthly rate-day changes">
        <div className="eyebrow">MONTHLY RATE-DAY DIFF</div>
        <h2>Monthly rate-day changes</h2>
        <p role="status">Loading Japan monthly rate-day observations…</p>
      </section>
    );
  }

  const { days, baselineSources } = buildJapanRateDayDiffs(index, purpose);
  const activeDay = days.find((d) => d.date === selectedDay) ?? days[0];

  return (
    <section className="jp-diff-bulletin" aria-label="Japan monthly rate-day changes">
      <div className="jp-diff-header">
        <div>
          <div className="eyebrow">MONTHLY RATE-DAY DIFF · JAPAN</div>
          {mode === 'full' ? (
            <h1>
              {activeDay
                ? `What changed on ${formatJpRateDay(activeDay.date)}.`
                : 'Japan’s monthly rate-day log.'}
            </h1>
          ) : (
            <h2>
              {activeDay
                ? `Latest rate-day moves · ${formatJpRateDay(activeDay.date)}`
                : 'Monthly rate-day moves'}
            </h2>
          )}
          <p className="calc-footnote">
            Japanese lenders typically announce monthly mortgage rates on the first business day.
            Changes are grouped strictly by institution and rate basis — never averaged across
            applied, standard, or Flat 35 schedules.
          </p>
        </div>
        <div className="jp-diff-controls">
          <div
            className="rate-view-toggle"
            role="group"
            aria-label="Monthly diff borrowing purpose"
          >
            {(['Purchase', 'Refinance'] as const).map((next) => (
              <button
                key={next}
                type="button"
                aria-pressed={purpose === next}
                onClick={() => setPurpose(next)}
              >
                {next}
              </button>
            ))}
          </div>
          {days.length > 1 && (
            <label className="jp-diff-date-picker">
              <span className="sr-only">Rate-day observation date</span>
              <select
                aria-label="Rate-day observation date"
                value={activeDay?.date ?? ''}
                onChange={(e) => setSelectedDay(e.target.value)}
              >
                {days.map((d) => (
                  <option key={d.date} value={d.date}>
                    {formatJpRateDay(d.date)} ({d.totalCount} moves)
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>

      {activeDay ? (
        <>
          <div className="jp-diff-summary-bar" role="status">
            <span className="jp-diff-chip jp-diff-chip-up">↗ {activeDay.upCount} higher</span>
            <span className="jp-diff-chip jp-diff-chip-down">↘ {activeDay.downCount} lower</span>
            <span className="jp-diff-meta">
              {purpose} · Observed {formatJpRateDay(activeDay.date)} JST
            </span>
          </div>

          <div className="jp-diff-groups">
            {activeDay.groups.map((group, idx) => {
              const captionId = `jp-diff-caption-${mode}-${group.sourceId}`;
              return (
                <article className="watch-card jp-diff-card" key={group.sourceId}>
                  <div className="jp-diff-card-head">
                    <div>
                      <div className="eyebrow">{group.bank}</div>
                      <h3>{group.basisLabel}</h3>
                    </div>
                    <p className="jp-diff-group-summary">{summarizeBankGroup(group)}</p>
                  </div>
                  <details open={mode === 'full' || idx === 0}>
                    <summary>
                      {group.rows.length} {purpose.toLowerCase()} rate{' '}
                      {group.rows.length === 1 ? 'change' : 'changes'}
                    </summary>
                    <div
                      className="jp-diff-table-wrap"
                      tabIndex={0}
                      role="region"
                      aria-labelledby={captionId}
                    >
                      <table className="jp-diff-table">
                        <caption id={captionId} className="sr-only">
                          {group.bank} {purpose} rate changes on {formatJpRateDay(activeDay.date)} (
                          {group.basisLabel})
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">Product</th>
                            <th scope="col">Structure</th>
                            <th scope="col">Previous</th>
                            <th scope="col">Current</th>
                            <th scope="col">Change</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.rows.map((row) => (
                            <tr key={row.id}>
                              <th scope="row" lang="ja">
                                {row.label}
                              </th>
                              <td data-label="Structure">{row.rateType}</td>
                              <td data-label="Previous" className="jp-diff-num">
                                {formatRatePercent(row.before)}
                              </td>
                              <td data-label="Current" className="jp-diff-num">
                                {formatRatePercent(row.after)}
                              </td>
                              <td data-label="Change" className="jp-diff-num">
                                <span
                                  className={
                                    row.kind === 'rate-up'
                                      ? 'jp-diff-pill jp-diff-pill-up'
                                      : row.kind === 'rate-down'
                                        ? 'jp-diff-pill jp-diff-pill-down'
                                        : 'jp-diff-pill'
                                  }
                                >
                                  {row.kind === 'rate-up'
                                    ? '↗ '
                                    : row.kind === 'rate-down'
                                      ? '↘ '
                                      : ''}
                                  {formatBps(row.deltaBps)}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                </article>
              );
            })}
          </div>
        </>
      ) : (
        <p className="calc-footnote">
          No numeric month-over-month rate changes have been recorded for {purpose.toLowerCase()}{' '}
          products yet.
        </p>
      )}

      {baselineSources.length > 0 && (
        <p className="jp-diff-baseline">
          {baselineSources.map((src) => (
            <span key={src.sourceId}>
              <strong>{src.bank}</strong> ({src.basisLabel}): baseline recorded on{' '}
              {formatJpRateDay(src.firstObservedAt.slice(0, 10))} ({src.productCount} tracked rows)
              — monthly diffs will appear on its next monthly update.
            </span>
          ))}
        </p>
      )}

      <div className="jp-diff-links">
        {mode === 'bulletin' ? (
          <a className="text-link" href="#/history">
            Open full monthly change log <ArrowRight size={15} aria-hidden="true" />
          </a>
        ) : (
          <a className="text-link" href="#/rates">
            Back to Compare rates <ArrowRight size={15} aria-hidden="true" />
          </a>
        )}
        <a className="text-link" href="#/trends">
          Explore interactive rate trends <ArrowRight size={15} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
