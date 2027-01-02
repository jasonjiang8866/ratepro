import { useEffect, useState } from 'react';
import { JpFeedSchema, type JpFeed } from '../lib/japan-rates';
import { getMarketSpec } from '../lib/market-spec';
import { FeedSchema, type Feed } from '../lib/schema';
import { sourceAudits } from '../lib/source-freshness';
import { fetchText } from '../lib/sync';
import './source-health.css';
import {
  OpenHealthSchema,
  buildDateRangeDiff,
  historyDates,
  parseCsv,
  type OpenHealth,
} from '../lib/open-data-health';

function fmtBps(bps: number): string {
  if (bps > 0) return `+${bps} bps`;
  if (bps < 0) return `−${Math.abs(bps)} bps`;
  return '0 bps';
}

const outcomes = {
  ok: 'Direct read',
  fallback: 'Official fallback',
  error: 'Read failed',
  unknown: 'No runs',
};

export function DataTransparencyPanel({ market }: { market: 'SG' | 'JP' }) {
  return <MarketAudit key={market} market={market} />;
}

function MarketAudit({ market }: { market: 'SG' | 'JP' }) {
  const { endpoints, timeZone, timeZoneLabel } = getMarketSpec(market);
  const format = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  });
  const timestamp = (iso?: string | null) =>
    iso ? <time dateTime={iso}>{format.format(new Date(iso))}</time> : 'Not recorded';
  const [audit, setAudit] = useState<{ health?: OpenHealth; snapshot?: Feed | JpFeed }>();
  const [retryHealth, setRetryHealth] = useState(0);
  const [diffOpen, setDiffOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState<Record<string, string>[]>();
  const [historyError, setHistoryError] = useState('');
  const [retryHistory, setRetryHistory] = useState(0);
  const [dateA, setDateA] = useState('');
  const [dateB, setDateB] = useState('');
  const [changedOnly, setChangedOnly] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const read = (path: string) =>
      fetchText(path, (url, options) =>
        fetch(url, {
          ...options,
          signal: options?.signal
            ? AbortSignal.any([controller.signal, options.signal])
            : controller.signal,
        }),
      ).then((text) => JSON.parse(text));
    Promise.allSettled([
      read(endpoints.health).then((data) => OpenHealthSchema.parse(data)),
      read(endpoints.rates).then((data) =>
        market === 'SG' ? FeedSchema.parse(data) : JpFeedSchema.parse(data),
      ),
    ]).then(([health, snapshot]) => {
      if (!controller.signal.aborted)
        setAudit({
          health: health.status === 'fulfilled' ? health.value : undefined,
          snapshot: snapshot.status === 'fulfilled' ? snapshot.value : undefined,
        });
    });
    return () => controller.abort();
  }, [market, endpoints, retryHealth]);

  useEffect(() => {
    if (!diffOpen || historyRows) return;
    const controller = new AbortController();
    setHistoryError('');
    fetch(endpoints.openHistoryCsv, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw Error(`Historical CSV unavailable (${res.status})`);
        return res.text();
      })
      .then((text) => {
        const rows = parseCsv(text);
        const dates = historyDates(rows);
        if (!controller.signal.aborted) {
          setHistoryRows(rows);
          if (dates.length >= 2) {
            setDateA(dates[0]);
            setDateB(dates[dates.length - 1]);
          } else if (dates.length === 1) {
            setDateA(dates[0]);
            setDateB(dates[0]);
          }
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setHistoryError(
            err instanceof Error ? err.message : 'Unable to load observation history',
          );
      });
    return () => controller.abort();
  }, [diffOpen, historyRows, endpoints, retryHistory]);

  const label = market === 'SG' ? 'Singapore' : 'Japan';
  const health = audit?.health;
  const cards = sourceAudits(market, health?.markets[market].sources, audit?.snapshot, new Date());
  const missingReads = cards.filter((c) => c.outcome === 'unknown').length;
  const reviews = cards.filter((c) => c.freshness.state === 'review').length;
  const unknown = cards.filter((c) => c.freshness.state === 'unknown').length;
  const dates = historyRows ? historyDates(historyRows) : [];
  const diff = historyRows && dateA && dateB ? buildDateRangeDiff(historyRows, dateA, dateB) : null;

  return (
    <section
      className="transparency-panel"
      aria-label={`${label} collector health and rate-sheet diff explorer`}
    >
      <div className="open-data-head">
        <div>
          <div className="eyebrow">DATA TRANSPARENCY · 30-DAY AUDIT</div>
          <h2>Source checks &amp; rate freshness</h2>
          <p className="calc-footnote">
            A successful read can still return older rates. Independent captures update observations
            only. All times in {timeZoneLabel}.
          </p>
        </div>
        <div className="open-data-meta-links">
          <a className="text-link" href={endpoints.health} target="_blank" rel="noreferrer">
            health.json ↗
          </a>
        </div>
      </div>
      {!audit && <p role="status">Loading source checks…</p>}
      {audit && (!health || !audit.snapshot) && (
        <p role="alert">
          {!health && '30-day audit unavailable. '}
          {!audit.snapshot && 'Rate snapshot unavailable. '}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              setAudit(undefined);
              setRetryHealth((n) => n + 1);
            }}
          >
            Retry
          </button>
        </p>
      )}

      {(health || audit?.snapshot) && (
        <>
          <div className="audit-overview">
            <div>
              <span>Latest scheduled reads</span>
              <strong>
                {cards.filter((c) => c.outcome === 'ok').length} direct ·{' '}
                {cards.filter((c) => c.outcome === 'fallback').length} fallback ·{' '}
                {cards.filter((c) => c.outcome === 'error').length} failed
                {missingReads > 0 && ' · ' + missingReads + ' unknown'}
              </strong>
            </div>
            <div>
              <span>Rates by source</span>
              <strong>
                {cards.length - reviews - unknown} recent · {reviews} to review
                {unknown > 0 && ' · ' + unknown + ' unknown'}
              </strong>
            </div>
          </div>
          {health && (
            <div className="health-legend" aria-label="Collector status legend">
              <span>
                <i className="health-dot health-dot-ok" aria-hidden="true" /> Direct
              </span>
              <span>
                <i className="health-dot health-dot-fallback" aria-hidden="true" /> Official
                fallback
              </span>
              <span>
                <i className="health-dot health-dot-error" aria-hidden="true" /> Failed
              </span>
              <span>
                <i className="health-dot health-dot-no-run" aria-hidden="true" /> No recorded run
              </span>
              <span className="health-window-label">
                {health.windowStart} – {health.windowEnd}
              </span>
            </div>
          )}
          <div className="health-grid">
            {cards.map(
              ({
                id,
                name,
                outcome,
                attempt,
                success,
                failures,
                fallback,
                source,
                observedAt,
                reviewed,
                independent,
                freshness,
                message,
              }) => (
                <article className="watch-card health-card" key={id} data-source={id}>
                  <div className="health-card-head">
                    <h3 title={id}>{name}</h3>
                    <span className={`health-badge health-badge-${outcome}`}>
                      {outcomes[outcome]}
                    </span>
                  </div>
                  <dl className="audit-dates">
                    <div>
                      <dt>Last attempt</dt>
                      <dd>{timestamp(attempt)}</dd>
                    </div>
                    {outcome === 'error' && (
                      <div>
                        <dt>Last success</dt>
                        <dd>{timestamp(success)}</dd>
                      </div>
                    )}
                    {fallback && outcome === 'fallback' && (
                      <div>
                        <dt>Via</dt>
                        <dd>
                          {fallback === 'cpf-askgov'
                            ? 'CPF / AskGov'
                            : fallback.startsWith('cpf-release')
                              ? 'CPF Board release'
                              : fallback}
                        </dd>
                      </div>
                    )}
                  </dl>
                  {source && (
                    <div>
                      <div
                        className="health-strip"
                        role="img"
                        aria-label={`${name}, ${source.windowSuccesses} of ${source.windowAttempts} scheduled runs succeeded in 30 days`}
                      >
                        {source.daily.map((day) => (
                          <span
                            key={day.date}
                            className={`health-bar health-bar-${day.status}`}
                            title={`${day.date} · ${day.status === 'no-run' ? 'No recorded run' : day.status + ' · ' + day.successes + '/' + day.attempts + ' successful'}`}
                          />
                        ))}
                      </div>
                      <div className="health-stats-row">
                        <span>
                          {source.windowAttempts
                            ? `${Math.round((100 * source.windowSuccesses) / source.windowAttempts)}% OK (${source.windowSuccesses}/${source.windowAttempts})`
                            : 'No runs in 30 days'}
                        </span>
                        {failures ? (
                          <strong className="audit-failures">
                            {failures.count}
                            {failures.lowerBound && '+'} failed in a row
                          </strong>
                        ) : (
                          <span>{source.observations.toLocaleString('en-GB')} observations</span>
                        )}
                      </div>
                    </div>
                  )}
                  <div className="audit-quote" data-state={freshness.state}>
                    <strong>{freshness.label}</strong>
                    {freshness.detail && <span>{freshness.detail}</span>}
                    <span>
                      {reviewed
                        ? 'Reviewed file'
                        : independent
                          ? 'Independent capture'
                          : 'Last observation'}{' '}
                      · {timestamp(observedAt)}
                    </span>
                  </div>
                  {message && outcome === 'error' && <p className="health-message">{message}</p>}
                </article>
              ),
            )}
          </div>
          {health && (
            <p className="calc-footnote">
              Each bar shows the last result that day. Streaks skip days without a run. A + marks a
              minimum count.
            </p>
          )}
        </>
      )}

      <details
        className="transparency-diff-details"
        onToggle={(e) => setDiffOpen(e.currentTarget.open)}
      >
        <summary>Visual rate-sheet diff explorer — compare any two recorded {label} dates</summary>
        <div className="transparency-diff-body">
          {historyError && (
            <p role="alert">
              {historyError}.{' '}
              <button
                type="button"
                onClick={() => {
                  setHistoryRows(undefined);
                  setRetryHistory((n) => n + 1);
                }}
              >
                Retry
              </button>
            </p>
          )}
          {diffOpen && !historyRows && !historyError && (
            <p role="status">Loading {label} observation history CSV…</p>
          )}
          {diff && dates.length > 0 && (
            <>
              <div className="diff-explorer-controls">
                <label>
                  <span>From date</span>
                  <select
                    aria-label={`${label} diff start date`}
                    value={dateA}
                    onChange={(e) => setDateA(e.target.value)}
                  >
                    {dates.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>To date</span>
                  <select
                    aria-label={`${label} diff end date`}
                    value={dateB}
                    onChange={(e) => setDateB(e.target.value)}
                  >
                    {dates.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="diff-changed-toggle">
                  <input
                    type="checkbox"
                    checked={changedOnly}
                    onChange={(e) => setChangedOnly(e.target.checked)}
                  />
                  <span>Show changed rows only</span>
                </label>
              </div>

              <div className="jp-diff-summary-bar" role="status">
                <span className="jp-diff-chip jp-diff-chip-up">
                  ↗ {diff.counts['rate-up']} higher
                </span>
                <span className="jp-diff-chip jp-diff-chip-down">
                  ↘ {diff.counts['rate-down']} lower
                </span>
                <span className="jp-diff-meta">
                  +{diff.counts.added} added · −{diff.counts.removed} absent ·{' '}
                  {diff.counts.unchanged} unchanged
                </span>
              </div>

              {diff.groups
                .map((group) => ({
                  ...group,
                  rows: changedOnly ? group.rows.filter((r) => r.kind !== 'unchanged') : group.rows,
                }))
                .filter((group) => group.rows.length > 0)
                .map((group) => (
                  <div className="diff-group-block" key={`${group.sourceId}-${group.basis}`}>
                    <h4>
                      {group.bank} <small>· {group.basis}</small>
                    </h4>
                    <div
                      className="jp-diff-table-wrap"
                      tabIndex={0}
                      role="region"
                      aria-label={`${group.bank} ${group.basis} diff from ${dateA} to ${dateB}`}
                    >
                      <table className="jp-diff-table">
                        <thead>
                          <tr>
                            <th scope="col">Product</th>
                            <th scope="col">{dateA}</th>
                            <th scope="col">{dateB}</th>
                            <th scope="col">Change</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.rows.map((row) => (
                            <tr key={row.productId}>
                              <th scope="row">{row.productName}</th>
                              <td data-label={dateA} className="jp-diff-num">
                                {row.rateA === null ? '—' : `${row.rateA.toFixed(3)}%`}
                              </td>
                              <td data-label={dateB} className="jp-diff-num">
                                {row.rateB === null ? '—' : `${row.rateB.toFixed(3)}%`}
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
                                    ? `↗ ${fmtBps(row.deltaBps!)}`
                                    : row.kind === 'rate-down'
                                      ? `↘ ${fmtBps(row.deltaBps!)}`
                                      : row.kind === 'added'
                                        ? '+ Added'
                                        : row.kind === 'removed'
                                          ? 'Absent'
                                          : row.kind === 'basis-changed'
                                            ? 'Basis changed'
                                            : '0 bps'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              {changedOnly &&
                diff.counts['rate-up'] === 0 &&
                diff.counts['rate-down'] === 0 &&
                diff.counts.added === 0 &&
                diff.counts.removed === 0 &&
                diff.counts['basis-changed'] === 0 && (
                  <p className="calc-footnote">
                    No rate or catalog differences recorded between {dateA} and {dateB}. Uncheck
                    “Show changed rows only” to inspect all matching rows.
                  </p>
                )}
            </>
          )}
        </div>
      </details>
    </section>
  );
}
