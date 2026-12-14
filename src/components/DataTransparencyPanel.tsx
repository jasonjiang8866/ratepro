import { useEffect, useState } from 'react';
import {
  OpenHealthSchema,
  buildDateRangeDiff,
  historyDates,
  parseCsv,
  type OpenHealth,
  type SourceHealth,
} from '../lib/open-data-health';

function fmtDate(iso: string | null, market: 'SG' | 'JP'): string {
  if (!iso) return 'Not recorded';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: market === 'JP' ? 'Asia/Tokyo' : 'Asia/Singapore',
  }).format(new Date(iso));
}

function fmtShortDay(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function fmtBps(bps: number): string {
  if (bps > 0) return `+${bps} bps`;
  if (bps < 0) return `−${Math.abs(bps)} bps`;
  return '0 bps';
}

function statusBadgeLabel(source: SourceHealth): string {
  if (source.latestStatus === 'ok') return 'Direct OK';
  if (source.latestStatus === 'fallback') return 'Official fallback';
  if (source.latestStatus === 'error') return 'Scheduled error';
  return 'No runs';
}

export function DataTransparencyPanel({ market }: { market: 'SG' | 'JP' }) {
  const [health, setHealth] = useState<OpenHealth>();
  const [healthError, setHealthError] = useState('');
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
    setHealthError('');
    fetch('/data/open/v1/health.json', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw Error(`Collector health unavailable (${res.status})`);
        return res.json();
      })
      .then((raw) => {
        const parsed = OpenHealthSchema.parse(raw);
        if (!controller.signal.aborted) setHealth(parsed);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setHealthError(err instanceof Error ? err.message : 'Unable to load collector health');
      });
    return () => controller.abort();
  }, [retryHealth]);

  useEffect(() => {
    if (!diffOpen || historyRows) return;
    const controller = new AbortController();
    setHistoryError('');
    const slug = market.toLowerCase();
    fetch(`/data/open/v1/${slug}-history.csv`, { signal: controller.signal })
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
  }, [diffOpen, historyRows, market, retryHistory]);

  const label = market === 'SG' ? 'Singapore' : 'Japan';
  const marketHealth = health?.markets[market];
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
          <h2>Collector health &amp; rate-sheet audit ({label})</h2>
          <p className="calc-footnote">
            Built directly from immutable collection attempt logs. Missing days are marked as no
            run, never interpolated; official fallbacks and external verified captures are shown
            separately from scheduled GitHub runs.
          </p>
        </div>
        <div className="open-data-meta-links">
          <a
            className="text-link"
            href="/data/open/v1/health.json"
            target="_blank"
            rel="noreferrer"
          >
            health.json ↗
          </a>
        </div>
      </div>

      {healthError && (
        <p role="alert">
          {healthError}.{' '}
          <button type="button" onClick={() => setRetryHealth((n) => n + 1)}>
            Retry
          </button>
        </p>
      )}

      {!marketHealth && !healthError && <p role="status">Loading 30-day collector audit…</p>}

      {marketHealth && health && (
        <>
          <div className="health-legend" aria-label="Collector status legend">
            <span>
              <i className="health-dot health-dot-ok" aria-hidden="true" /> Direct OK
            </span>
            <span>
              <i className="health-dot health-dot-fallback" aria-hidden="true" /> Official fallback
            </span>
            <span>
              <i className="health-dot health-dot-error" aria-hidden="true" /> Collector error
            </span>
            <span>
              <i className="health-dot health-dot-no-run" aria-hidden="true" /> No run recorded
            </span>
            <span className="health-window-label">
              Window: {fmtShortDay(health.windowStart)} – {fmtShortDay(health.windowEnd)}
            </span>
          </div>

          <div className="health-grid">
            {marketHealth.sources.map((source) => {
              const pct =
                source.windowAttempts > 0
                  ? Math.round((source.windowSuccesses / source.windowAttempts) * 100)
                  : null;
              const externalCaptureNewer =
                source.lastObservationAt &&
                (!source.lastSuccess ||
                  Date.parse(source.lastObservationAt) > Date.parse(source.lastSuccess));
              return (
                <article className="watch-card health-card" key={source.sourceId}>
                  <div className="health-card-head">
                    <div>
                      <h3>{source.name}</h3>
                      <span className="health-source-id">{source.sourceId}</span>
                    </div>
                    <span className={`health-badge health-badge-${source.latestStatus}`}>
                      {statusBadgeLabel(source)}
                    </span>
                  </div>

                  <div
                    className="health-strip"
                    role="img"
                    aria-label={`${source.name}: ${source.windowSuccesses} of ${source.windowAttempts} runs succeeded in the last 30 days (${source.windowFallbacks} via official fallback, ${source.windowErrors} failed)`}
                  >
                    {source.daily.map((day) => (
                      <span
                        key={day.date}
                        className={`health-bar health-bar-${day.status}`}
                        title={`${day.date}: ${day.status === 'no-run' ? 'No recorded run' : `${day.status} (${day.successes}/${day.attempts} ok${day.fallbackSourceId ? ` via ${day.fallbackSourceId}` : ''})`}`}
                      />
                    ))}
                  </div>

                  <div className="health-stats-row">
                    <span>
                      30d uptime:{' '}
                      <strong>
                        {pct === null
                          ? 'No runs'
                          : `${pct}% (${source.windowSuccesses}/${source.windowAttempts})`}
                      </strong>
                    </span>
                    <span>
                      Total obs: <strong>{source.observations.toLocaleString()}</strong>
                    </span>
                  </div>

                  <p className="health-meta-line">
                    Last observation: {fmtDate(source.lastObservationAt, market)}
                    {externalCaptureNewer && ' (verified external capture)'}
                    {source.latestFallbackSourceId &&
                      ` · Fallback: ${source.latestFallbackSourceId}`}
                  </p>
                  {source.latestMessage && <p className="health-message">{source.latestMessage}</p>}
                </article>
              );
            })}
          </div>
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
