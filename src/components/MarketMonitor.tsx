import { useEffect, useState, type PointerEvent } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { formatBps } from '../lib/japan-diff';
import { marketDay, marketInfo, type MarketCode } from '../lib/markets';
import {
  latestJapanMoves,
  loadMonitor,
  type Fixing,
  type MonitorData,
} from '../lib/market-monitor';
import type { OpenChangeRow } from '../lib/open-data';
import './market-monitor.css';

const basisNames: Record<string, string> = {
  'applied-rate': 'Applied rate',
  'standard-rate': 'Standard rate before discounts',
  'most-frequent-rate': 'Most-frequent rate',
  'published-rate': 'Published rate',
  'sora-spread': 'SORA spread',
};
const dayLabel = (day: string, year = true) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(year ? ({ year: 'numeric' } as const) : {}),
    timeZone: 'UTC',
  }).format(new Date(day));
const count = (n: number) => n.toLocaleString('en-GB');
const DAY = 86_400_000;

function FixingChart({ rows, field }: { rows: Fixing[]; field: 'comp_1m_pct' | 'comp_3m_pct' }) {
  const first = rows[0],
    last = rows[rows.length - 1];
  const start = Date.parse(first.value_date),
    end = Date.parse(last.value_date);
  const values = rows.map((row) => row[field]);
  const min = Math.min(...values),
    max = Math.max(...values);
  const step = Math.max(0.01, 10 ** Math.floor(Math.log10(max - min || 0.01)));
  const lo = Math.floor(min / step) * step,
    hi = Math.max(lo + step, Math.ceil(max / step) * step);
  const points = rows.map((row) => ({
    date: row.value_date,
    value: row[field],
    x: end === start ? 50 : 1 + (98 * (Date.parse(row.value_date) - start)) / (end - start),
    y: 95 - (90 * (row[field] - lo)) / (hi - lo),
  }));
  const [selected, setSelected] = useState<number | null>(null);
  const index = Math.min(selected ?? points.length - 1, points.length - 1);
  const active = points[index];
  function inspect(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (100 * (event.clientX - bounds.left)) / bounds.width;
    setSelected(
      points.reduce(
        (nearest, point, i) =>
          Math.abs(point.x - x) < Math.abs(points[nearest].x - x) ? i : nearest,
        0,
      ),
    );
  }
  // Position by calendar date and lift the pen across missing days.
  const path = points
    .map((p, i) => {
      const gap = i === 0 || Date.parse(p.date) - Date.parse(points[i - 1].date) > DAY;
      return `${gap ? 'M' : 'L'} ${p.x} ${p.y}`;
    })
    .join(' ');
  return (
    <figure
      className="fixing-chart"
      aria-label={`Compounded SORA, ${rows.length} observed fixings`}
    >
      <div
        className="fixing-plot"
        role="slider"
        tabIndex={0}
        aria-label="Inspect SORA fixing"
        aria-valuemin={1}
        aria-valuemax={points.length}
        aria-valuenow={index + 1}
        aria-valuetext={`${dayLabel(active.date)}, ${active.value.toFixed(4)} percent`}
        onPointerDown={inspect}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse') inspect(e);
        }}
        onPointerLeave={() => setSelected(null)}
        onBlur={() => setSelected(null)}
        onFocus={() => setSelected((i) => i ?? points.length - 1)}
        onKeyDown={(e) => {
          switch (e.key) {
            case 'ArrowLeft':
            case 'ArrowDown':
              setSelected(Math.max(0, index - 1));
              break;
            case 'ArrowRight':
            case 'ArrowUp':
              setSelected(Math.min(points.length - 1, index + 1));
              break;
            case 'Home':
              setSelected(0);
              break;
            case 'End':
              setSelected(points.length - 1);
              break;
            default:
              return;
          }
          e.preventDefault();
        }}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[5, 50, 95].map((y) => (
            <line className="plot-rule" key={y} x1="0" x2="100" y1={y} y2={y} />
          ))}
          <path d={path} className="fixing-line" />
        </svg>
        {points.map((p, i) => (
          <span
            aria-hidden="true"
            key={p.date}
            className={i === points.length - 1 ? 'fixing-dot latest' : 'fixing-dot'}
            style={{ left: `${p.x}%`, top: `${p.y}%` }}
            title={`${dayLabel(p.date)} · ${p.value.toFixed(4)}%`}
          />
        ))}
        {selected !== null && (
          <span className="fixing-probe" aria-hidden="true" style={{ left: `${active.x}%` }}>
            <span className={active.x > 50 ? 'probe-left' : ''}>
              {dayLabel(active.date, false)} · {active.value.toFixed(4)}%
            </span>
          </span>
        )}
      </div>
      <div className="plot-scale" aria-hidden="true">
        {[hi, (lo + hi) / 2, lo].map((v, i) => (
          <span key={i}>{Number(v.toFixed(3))}%</span>
        ))}
      </div>
      <figcaption>
        <span>{dayLabel(first.value_date, false)}</span>
        {rows.length > 1 && <span>{dayLabel(last.value_date, false)}</span>}
      </figcaption>
    </figure>
  );
}

function SoraPanel({ data }: { data: MonitorData['sora'] }) {
  const [tenor, setTenor] = useState<'1M' | '3M'>('3M');
  const { rows } = data;
  const last = rows.at(-1),
    first = rows[0],
    field = tenor === '1M' ? 'comp_1m_pct' : 'comp_3m_pct';
  return (
    <>
      <div className="monitor-panel-heading">
        <div>
          <span className="monitor-kicker">MAS benchmark</span>
          <h2>Compounded SORA</h2>
        </div>
        <div className="tenor-picker" role="group" aria-label="SORA tenor">
          {(['1M', '3M'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTenor(t)}
              aria-pressed={tenor === t}
              aria-label={`${t} compounded SORA`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
      {last ? (
        <>
          <div className="monitor-value" aria-live="polite">
            {last[field].toFixed(4)}
            <small>%</small>
          </div>
          {rows.length > 1 && (
            <p className="monitor-delta">
              {formatBps(Number(((last[field] - first[field]) * 100).toFixed(2)))} since{' '}
              {dayLabel(first.value_date, false)}
            </p>
          )}
          <FixingChart rows={rows} field={field} />
          <div className="monitor-foot">
            <span>
              {count(rows.length)} fixings · Value {dayLabel(last.value_date, false)} · Published{' '}
              {dayLabel(last.publication_date)}
            </span>
            <a href={data.source} target="_blank" rel="noreferrer">
              MAS source <ArrowUpRight size={14} />
            </a>
          </div>
        </>
      ) : (
        <p className="monitor-empty">No SORA fixings in this snapshot.</p>
      )}
    </>
  );
}

function JapanPanel({
  data,
  coverage,
}: {
  data: MonitorData['changes'];
  coverage?: MonitorData['coverage'] | null;
}) {
  const { day, groups, total } = latestJapanMoves(data.rows, coverage?.groups);
  const maxCount = Math.max(1, ...groups.map((g) => g.up + g.down));
  return (
    <>
      <div className="monitor-panel-heading">
        <div>
          <span className="monitor-kicker">Latest rate day</span>
          <h2>Mortgage rate moves</h2>
        </div>
        {day && <time dateTime={day}>{dayLabel(day)}</time>}
      </div>
      {day ? (
        <>
          <div className="jp-move-head">
            <span className="monitor-value">{count(total)}</span>
            <span>observed moves</span>
          </div>
          <ul
            className="move-groups"
            aria-label="Rate move counts by institution and pricing basis"
          >
            {groups.map((g) => (
              <li key={g.bank + g.basis}>
                <div className="move-name">
                  <strong>{g.bank}</strong>
                  <span>{basisNames[g.basis] ?? g.basis}</span>
                </div>
                {g.up + g.down > 0 ? (
                  <div className="move-counts">
                    <div className="move-bar" aria-hidden="true">
                      <i style={{ width: `${(100 * g.down) / maxCount}%` }} />
                      <i style={{ width: `${(100 * g.up) / maxCount}%` }} />
                    </div>
                    <span>
                      {g.down} down · {g.up} up
                    </span>
                  </div>
                ) : (
                  <span className="move-none">No move recorded</span>
                )}
              </li>
            ))}
          </ul>
          <div className="monitor-foot">
            <span>Purchase and refinance records</span>
            <a href="#/history">
              Rate-day log <ArrowUpRight size={14} />
            </a>
          </div>
        </>
      ) : (
        <p className="monitor-empty">No numeric rate changes recorded in this feed.</p>
      )}
    </>
  );
}

function CoveragePanel({ data }: { data: MonitorData['coverage'] }) {
  const max = Math.max(1, ...data.groups.map((g) => g.count));
  return (
    <>
      <div className="monitor-panel-heading">
        <div>
          <span className="monitor-kicker">Directory coverage</span>
          <h2>Published records</h2>
        </div>
        <a
          className="monitor-source"
          href={data.url}
          target="_blank"
          rel="noreferrer"
          aria-label="Open published records JSON"
        >
          JSON <ArrowUpRight size={13} />
        </a>
      </div>
      <div className="coverage-head">
        <strong>{count(data.total)}</strong>
        <span>across {count(data.institutions)} institutions</span>
      </div>
      {data.total ? (
        <ul className="coverage-bars" aria-label="Published record counts">
          {data.groups.map((g) => (
            <li key={g.bank + g.basis}>
              <span>
                {g.bank}
                {g.basis && <small>{basisNames[g.basis]}</small>}
              </span>
              <span className="coverage-track" aria-hidden="true">
                <i style={{ width: `${(100 * g.count) / max}%` }} />
              </span>
              <b>{count(g.count)}</b>
            </li>
          ))}
        </ul>
      ) : (
        <p className="monitor-empty">No published records in this snapshot.</p>
      )}
    </>
  );
}

function changeLabel(row: OpenChangeRow) {
  switch (row.kind) {
    case 'terms-change':
      return 'Terms changed';
    case 'not-tracked':
      return 'Tracking paused';
    case 'tracking-resumed':
      return 'Tracking resumed';
    case 'initial':
      return 'First observation';
    default:
      return row.delta_bps === null ? 'Rate changed' : formatBps(row.delta_bps);
  }
}

function ObservationList({ data }: { data: MonitorData['changes'] }) {
  const seen = new Set<string>();
  const recent = data.rows
    .filter((row) => {
      const key = JSON.stringify([row.bank, row.basis]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 3);
  return (
    <>
      <div className="observation-heading">
        <h2>Recent observations</h2>
        <a className="monitor-source" href={data.url}>
          All {count(data.rows.length)} events · CSV <ArrowUpRight size={14} />
        </a>
      </div>
      {recent.length ? (
        <ul
          className="observation-list"
          aria-label="Latest examples by institution and pricing basis"
        >
          {recent.map((row) => (
            <li key={row.event_id}>
              <time dateTime={row.calendar_date}>{dayLabel(row.calendar_date)}</time>
              <span className="observed-product">
                <strong>{row.bank || 'Unspecified institution'}</strong> · {row.product_name}
                <small>{basisNames[row.basis] ?? 'Basis unavailable'}</small>
              </span>
              <span className="observed-move">{changeLabel(row)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="monitor-empty">No change events recorded.</p>
      )}
    </>
  );
}

type Panels = { [K in keyof MonitorData]?: MonitorData[K] | null };

function PanelStatus({
  name,
  failed,
  retry,
}: {
  name: string;
  failed: boolean;
  retry: () => void;
}) {
  return failed ? (
    <div className="monitor-status" role="alert">
      {name} unavailable. <button onClick={retry}>Retry data</button>
    </div>
  ) : (
    <div className="monitor-status" role="status">
      Loading {name.toLowerCase()}…
    </div>
  );
}

export default function MarketMonitor({ market }: { market: MarketCode }) {
  const [panels, setPanels] = useState<Panels>({});
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((n) => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    setPanels({});
    loadMonitor(market, controller.signal, (key, value) =>
      setPanels((p) => ({ ...p, [key]: value })),
    ).catch(() => {
      if (!controller.signal.aborted) setPanels({ coverage: null, changes: null, sora: null });
    });
    return () => controller.abort();
  }, [market, attempt]);
  const { coverage, changes, sora } = panels,
    { name, currency } = marketInfo(market);
  const primary = market === 'SG' ? sora : changes;
  return (
    <section className="market-monitor" aria-labelledby="monitor-title">
      <div className="edition-line">
        <span>THE {name.toUpperCase()} HOME LOAN JOURNAL</span>
        <span>
          {coverage && (
            <>Directory as of {dayLabel(marketDay(new Date(coverage.updatedAt), market))} · </>
          )}
          {currency}
        </span>
      </div>
      <div className="monitor-masthead">
        <h1 id="monitor-title">
          {name} <em>mortgage monitor</em>
        </h1>
        <a className="journal-button" href="#/rates">
          {market === 'SG' ? 'Compare home loans' : 'Explore Japan home loans'}{' '}
          <ArrowUpRight size={17} />
        </a>
      </div>
      <div className="monitor-grid">
        <section
          className="monitor-lead"
          aria-label={market === 'SG' ? 'Singapore benchmark trend' : 'Japan rate-day movements'}
        >
          {market === 'SG' && sora ? (
            <SoraPanel data={sora} />
          ) : market === 'JP' && changes ? (
            <JapanPanel data={changes} coverage={coverage} />
          ) : (
            <PanelStatus
              name={market === 'SG' ? 'SORA fixings' : 'Rate moves'}
              failed={primary === null}
              retry={retry}
            />
          )}
        </section>
        <section className="monitor-coverage" aria-label="Directory coverage">
          {coverage ? (
            <CoveragePanel data={coverage} />
          ) : (
            <PanelStatus name="Directory coverage" failed={coverage === null} retry={retry} />
          )}
        </section>
      </div>
      <section className="monitor-observations" aria-label="Recent market observations">
        {changes ? (
          <ObservationList data={changes} />
        ) : (
          <PanelStatus name="Recent observations" failed={changes === null} retry={retry} />
        )}
      </section>
    </section>
  );
}
