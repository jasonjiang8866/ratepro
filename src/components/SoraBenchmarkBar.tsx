import type { CSSProperties } from 'react';
import { ArrowUpRight, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { isSoraStale, type SoraBenchmark } from '@/lib/benchmarks';

const formatDay = (isoDay: string) =>
  new Intl.DateTimeFormat('en-SG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Singapore',
  }).format(new Date(`${isoDay}T00:00:00+08:00`));

const formatBps = (bps: number) => {
  if (bps === 0) return '0.00%';
  const sign = bps > 0 ? '+' : '−';
  return `${sign}${(Math.abs(bps) / 100).toFixed(2)}%`;
};

const deltaBpsText = (current: number, previous?: number) => {
  if (previous === undefined) return null;
  const diff = Math.round((current - previous) * 10000) / 100;
  if (Math.abs(diff) < 0.05) return 'unchanged';
  return `${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)} bps`;
};

type Props = {
  benchmark: SoraBenchmark;
  applySora: boolean;
  stressBps: number;
  clock: number;
  onToggle: (next: boolean) => void;
  onStressChange: (bps: number) => void;
};

export function SoraBenchmarkBar({
  benchmark,
  applySora,
  stressBps,
  clock,
  onToggle,
  onStressChange,
}: Props) {
  const { latest, recent, source } = benchmark;
  const prev = recent.length >= 2 ? recent.at(-2) : undefined;
  const stale = isSoraStale(latest, clock);
  const sliderVars = {
    '--attr-min': -100,
    '--attr-max': 200,
    '--control-value': stressBps,
  } as CSSProperties;

  return (
    <section className="sora-panel" aria-label="MAS SORA benchmark">
      <div className="sora-header">
        <div>
          <div className="eyebrow">MAS BENCHMARK · OFFICIAL FIXING</div>
          <div className="sora-meta">
            <span>Published {formatDay(latest.publicationDate)}</span>
            {stale && (
              <Badge variant="outline" className="stale">
                Benchmark needs recheck
              </Badge>
            )}
          </div>
        </div>
        <a className="sora-source-link" href={source.referenceUrl} target="_blank" rel="noreferrer">
          MAS SORA <ArrowUpRight size={14} />
        </a>
      </div>

      <div className="sora-grid">
        <div className="sora-stat">
          <span>1M Compounded SORA</span>
          <strong>{latest.comp1m.toFixed(2)}%</strong>
          <small>
            {latest.comp1m.toFixed(4)}%
            {prev ? ` · ${deltaBpsText(latest.comp1m, prev.comp1m)}` : ''}
          </small>
        </div>
        <div className="sora-stat">
          <span>3M Compounded SORA</span>
          <strong>{latest.comp3m.toFixed(2)}%</strong>
          <small>
            {latest.comp3m.toFixed(4)}%
            {prev ? ` · ${deltaBpsText(latest.comp3m, prev.comp3m)}` : ''}
          </small>
        </div>
        <div className="sora-stat">
          <span>Overnight SORA</span>
          <strong>{latest.sora.toFixed(2)}%</strong>
          <small>Value {formatDay(latest.valueDate)}</small>
        </div>
      </div>

      <div className="sora-controls">
        <label className="sora-toggle" htmlFor="apply-mas-sora">
          <input
            id="apply-mas-sora"
            type="checkbox"
            checked={applySora}
            onChange={(e) => onToggle(e.target.checked)}
            {...({ switch: '' } as Record<string, string>)}
          />
          <span>
            <strong>Illustrate SORA packages with MAS fixing</strong>
            <small>
              Opt-in estimate only. Raw bank spreads stay unchanged and are shown on every card.
            </small>
          </span>
        </label>

        {applySora && (
          <div className="sora-stress">
            <div className="sora-stress-head">
              <label htmlFor="sora-stress-slider">
                SORA stress test: <strong>{formatBps(stressBps)}</strong>
              </label>
              {stressBps !== 0 && (
                <button type="button" className="sora-reset" onClick={() => onStressChange(0)}>
                  <RotateCcw size={12} /> Reset
                </button>
              )}
            </div>
            <input
              id="sora-stress-slider"
              className="sora-range"
              type="range"
              min={-100}
              max={200}
              step={25}
              value={stressBps}
              style={sliderVars}
              aria-valuetext={`${formatBps(stressBps)} shift to MAS Compounded SORA`}
              onChange={(e) => onStressChange(Number(e.target.value))}
            />
            <div className="sora-scale" aria-hidden="true">
              <span>−1.00%</span>
              <span>0.00% (MAS latest)</span>
              <span>+2.00%</span>
            </div>
            <p className="sora-footnote">
              Illustrative all-in rate = max(0%, MAS Compounded SORA {formatBps(stressBps)}) + bank
              spread, subject to any published bank rate floor. Excludes BUC progressive drawdowns
              and unconfirmed construction stages.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
