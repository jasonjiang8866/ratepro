import { useEffect, useState } from 'react';
import { ArrowUpRight, Globe2, Terminal } from 'lucide-react';
import { SoraBenchmarkSchema } from '../lib/benchmarks';
import { JpBenchmarkSchema } from '../lib/japan-benchmarks';
import { JpFeedSchema } from '../lib/japan-rates';
import { FeedSchema } from '../lib/schema';
import { FUTURE_MARKET_CANDIDATES, MARKET_SPECS } from '../lib/market-spec';
import {
  buildCrossMarketComparison,
  summarizeJpMacro,
  summarizeSgMacro,
  type CrossMarketSnapshot,
  type RateBand,
} from '../lib/macro-explorer';
import type { MarketCode } from '../lib/markets';

function formatPct(rate: number | null | undefined): string {
  return rate == null ? '—' : rate.toFixed(3) + '%';
}

function formatBand(band: RateBand | null): string {
  if (!band) return '—';
  if (Math.abs(band.min - band.max) < 1e-6) return `${band.min.toFixed(3)}%`;
  return `${band.min.toFixed(3)}% – ${band.max.toFixed(3)}%`;
}

function formatBps(bps: number | null): string {
  if (bps === null) return '—';
  return `${bps >= 0 ? '+' : ''}${bps} bps`;
}

export default function MacroExplorer({
  onSelectMarket,
}: {
  onSelectMarket: (m: MarketCode) => void;
}) {
  const [snapshot, setSnapshot] = useState<CrossMarketSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const readJson = async (url: string) => {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
      return res.json();
    };

    Promise.all([
      readJson(MARKET_SPECS.SG.endpoints.benchmarks),
      readJson(MARKET_SPECS.SG.endpoints.rates),
      readJson(MARKET_SPECS.JP.endpoints.benchmarks),
      readJson(MARKET_SPECS.JP.endpoints.rates),
    ])
      .then(([rawSora, rawSgFeed, rawJpBench, rawJpFeed]) => {
        if (controller.signal.aborted) return;
        const sg = summarizeSgMacro(
          SoraBenchmarkSchema.parse(rawSora),
          FeedSchema.parse(rawSgFeed),
        );
        const jp = summarizeJpMacro(
          JpBenchmarkSchema.parse(rawJpBench),
          JpFeedSchema.parse(rawJpFeed),
        );
        setSnapshot(buildCrossMarketComparison(sg, jp));
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Macro comparison data unavailable');
        }
      });

    return () => controller.abort();
  }, []);

  return (
    <section className="macro-explorer" aria-label="Cross-market mortgage macro explorer">
      <div className="eyebrow">GLOBAL OPEN DATA · CROSS-MARKET MACRO</div>
      <h1>
        Compare interest rates <em>across markets.</em>
      </h1>
      <p className="reader-deck">
        Singapore (SGD) and Japan (JPY) publish different benchmarks and loan terms. The gaps below
        compare annual rates across tenors and currencies. They do not measure borrower savings.
      </p>

      {error && (
        <p role="alert" className="field-note">
          Cross-market data could not be loaded: {error}
        </p>
      )}

      {!snapshot && !error && <p role="status">Loading verified SG and JP macro snapshots…</p>}

      {snapshot && (
        <>
          <p className="calc-footnote">
            Mortgage snapshots as of {snapshot.sg.asOf} (SG) and {snapshot.jp.asOf} (JP). Ranges
            exclude failed sources and out-of-date or upcoming terms at each cutoff (
            {snapshot.sg.excludedCount} SG packages and {snapshot.jp.excludedCount} JP lender
            observations excluded). Confirm availability with each lender.
          </p>
          <div className="macro-gap-grid">
            <article className="watch-card macro-kpi-card">
              <span className="eyebrow">BENCHMARK GAP · SHORT-TERM</span>
              <strong>{formatBps(snapshot.gaps.sora3mMinusBojStBps)}</strong>
              <p>
                SG MAS 3M SORA ({snapshot.sg.sora3m.toFixed(3)}%) minus JP BOJ Short-Term Prime (
                {snapshot.jp.bojShortTermPrime !== null
                  ? `${snapshot.jp.bojShortTermPrime.toFixed(3)}%`
                  : '—'}
                )
              </p>
            </article>
            <article className="watch-card macro-kpi-card">
              <span className="eyebrow">3M SORA VS. 10Y JGB</span>
              <strong>{formatBps(snapshot.gaps.sora3mMinusJgb10yBps)}</strong>
              <p>
                SG MAS 3M SORA ({snapshot.sg.sora3m.toFixed(3)}%) minus JP MOF 10Y JGB (
                {snapshot.jp.jgb10y.toFixed(3)}%)
              </p>
            </article>
            <article className="watch-card macro-kpi-card">
              <span className="eyebrow">INITIAL FIXED VS. FLAT 35</span>
              <strong>{formatBps(snapshot.gaps.sgFixedMinMinusJpFlat35Bps)}</strong>
              <p>
                SG lowest initial fixed rate ({formatPct(snapshot.sg.fixedBankBand?.min)}) vs. JP
                JHF Flat 35 LTV ≤90% ({formatPct(snapshot.jp.flat35Ltv90)})
              </p>
            </article>
            <article className="watch-card macro-kpi-card">
              <span className="eyebrow">FIXED VS. JP APPLIED VARIABLE</span>
              <strong>{formatBps(snapshot.gaps.sgFixedMinMinusJpAppliedVarMinBps)}</strong>
              <p>
                SG lowest initial fixed rate vs. JP lowest applied variable (
                {formatPct(snapshot.jp.appliedVariableBand?.min)})
              </p>
            </article>
          </div>

          <section
            className="watch-card macro-chart-card"
            aria-label="Cross-market benchmark and mortgage range chart"
          >
            <div className="macro-chart-head">
              <div>
                <div className="eyebrow">VISUAL LANDSCAPE · NOMINAL LOCAL-CURRENCY RATES</div>
                <h2>Official benchmarks vs. verified mortgage schedules</h2>
              </div>
              <div className="macro-legend">
                <span>
                  <i className="macro-dot macro-dot-sg" /> Singapore (SGD)
                </span>
                <span>
                  <i className="macro-dot macro-dot-jp" /> Japan (JPY)
                </span>
              </div>
            </div>

            <div className="macro-bars">
              {snapshot.chartRows.map((row) => {
                const leftPct = (row.minPct / snapshot.chartMaxPct) * 100;
                const widthPct = Math.max(
                  ((row.maxPct - row.minPct) / snapshot.chartMaxPct) * 100,
                  1.5,
                );
                const valLabel =
                  Math.abs(row.maxPct - row.minPct) < 1e-6
                    ? `${row.minPct.toFixed(3)}%`
                    : `${row.minPct.toFixed(3)}%–${row.maxPct.toFixed(3)}%`;
                return (
                  <div className="macro-bar-row" key={row.id}>
                    <div className="macro-bar-label">
                      <strong>{row.label}</strong>
                      <small>{row.basisNote}</small>
                    </div>
                    <div className="macro-bar-track" aria-hidden="true">
                      <span
                        className={`macro-bar-fill macro-bar-${row.market.toLowerCase()} ${row.isBenchmark ? 'macro-bar-bench' : ''}`}
                        style={
                          Math.abs(row.maxPct - row.minPct) < 1e-6
                            ? { left: '0%', width: `${Math.min(100, leftPct)}%` }
                            : {
                                left: `${leftPct}%`,
                                width: `${Math.min(100 - leftPct, widthPct)}%`,
                              }
                        }
                      />
                    </div>
                    <div className="macro-bar-value">{valLabel}</div>
                  </div>
                );
              })}
            </div>

            <p className="calc-footnote">
              Nominal annual interest rates in each market’s own local currency (SGD vs. JPY).
              Comparing rates across currencies does not account for FX risk, hedging costs, tax
              treatment or upfront fee structures. Ranges cover different borrower profiles,
              purchase and refinance terms. Singapore floating SORA spreads are excluded from the
              chart and shown separately below.
            </p>
          </section>

          <div className="macro-market-grid">
            <article className="watch-card macro-market-card">
              <div className="macro-card-top">
                <div>
                  <span className="eyebrow">SG · SINGAPORE (SGD)</span>
                  <h2>{MARKET_SPECS.SG.name}</h2>
                </div>
                <button
                  type="button"
                  className="macro-jump-btn"
                  onClick={() => {
                    onSelectMarket('SG');
                    window.location.hash = '/rates';
                  }}
                >
                  Open SG rates <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              </div>
              <dl className="macro-dl">
                <div>
                  <dt>MAS 1M / 3M SORA ({snapshot.sg.soraDate})</dt>
                  <dd>
                    {snapshot.sg.sora1m.toFixed(3)}% / {snapshot.sg.sora3m.toFixed(3)}%
                  </dd>
                </div>
                <div>
                  <dt>Bank fixed rates (initial period)</dt>
                  <dd>{formatBand(snapshot.sg.fixedBankBand)}</dd>
                </div>
                <div>
                  <dt>Published SORA Spreads (spread only)</dt>
                  <dd>
                    {snapshot.sg.soraSpreadBand
                      ? `+${snapshot.sg.soraSpreadBand.min.toFixed(2)}% to +${snapshot.sg.soraSpreadBand.max.toFixed(2)}%`
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>HDB Concessionary</dt>
                  <dd>
                    {snapshot.sg.hdbConcessionary !== null
                      ? `${snapshot.sg.hdbConcessionary.toFixed(2)}%`
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>Included in snapshot</dt>
                  <dd>
                    {snapshot.sg.institutionCount} institutions · {snapshot.sg.packageCount}{' '}
                    packages
                  </dd>
                </div>
                <div>
                  <dt>Quote-only lenders (community track)</dt>
                  <dd>{MARKET_SPECS.SG.quoteOnlyInstitutions.join(', ')}</dd>
                </div>
              </dl>
              <div className="jp-benchmark-links">
                <a
                  className="sora-source-link"
                  href={snapshot.sg.soraSourceUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  MAS SORA source <ArrowUpRight size={14} aria-hidden="true" />
                </a>
                <a className="sora-source-link" href={MARKET_SPECS.SG.endpoints.openRatesCsv}>
                  SG CSV export <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
            </article>

            <article className="watch-card macro-market-card">
              <div className="macro-card-top">
                <div>
                  <span className="eyebrow">JP · JAPAN / 日本 (JPY)</span>
                  <h2>{MARKET_SPECS.JP.name}</h2>
                </div>
                <button
                  type="button"
                  className="macro-jump-btn"
                  onClick={() => {
                    onSelectMarket('JP');
                    window.location.hash = '/rates';
                  }}
                >
                  Open JP rates <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              </div>
              <dl className="macro-dl">
                <div>
                  <dt>BOJ Short-Term Prime ({snapshot.jp.bojShortTermDate})</dt>
                  <dd>
                    {snapshot.jp.bojShortTermPrime !== null
                      ? `${snapshot.jp.bojShortTermPrime.toFixed(3)}%`
                      : '—'}{' '}
                    (LT {snapshot.jp.bojLongTermDate} · {snapshot.jp.bojLongTermPrime.toFixed(3)}%)
                  </dd>
                </div>
                <div>
                  <dt>MOF 10Y / 20Y / 30Y JGB ({snapshot.jp.jgbDate})</dt>
                  <dd>
                    {snapshot.jp.jgb10y.toFixed(3)}% / {snapshot.jp.jgb20y.toFixed(2)}% /{' '}
                    {snapshot.jp.jgb30y.toFixed(2)}%
                  </dd>
                </div>
                <div>
                  <dt>Applied variable rates</dt>
                  <dd>{formatBand(snapshot.jp.appliedVariableBand)}</dd>
                </div>
                <div>
                  <dt>Applied 10Y Initial Fixed</dt>
                  <dd>{formatBand(snapshot.jp.appliedFixed10yBand)}</dd>
                </div>
                <div>
                  <dt>JHF Flat 35 (LTV ≤90%, most frequent)</dt>
                  <dd>
                    {snapshot.jp.flat35Ltv90 !== null
                      ? `${snapshot.jp.flat35Ltv90.toFixed(3)}%`
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>Standard Base Variable (pre-discount)</dt>
                  <dd>{formatBand(snapshot.jp.standardVariableBand)}</dd>
                </div>
                <div>
                  <dt>Included in snapshot</dt>
                  <dd>
                    {snapshot.jp.institutionCount} institutions · {snapshot.jp.packageCount} rates
                  </dd>
                </div>
              </dl>
              <div className="jp-benchmark-links">
                <a
                  className="sora-source-link"
                  href={snapshot.jp.bojSourceUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  BOJ Prime <ArrowUpRight size={14} aria-hidden="true" />
                </a>
                <a
                  className="sora-source-link"
                  href={snapshot.jp.jgbSourceUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  MOF JGB CSV <ArrowUpRight size={14} aria-hidden="true" />
                </a>
                <a className="sora-source-link" href={MARKET_SPECS.JP.endpoints.openRatesCsv}>
                  JP CSV export <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
            </article>
          </div>
        </>
      )}

      <section
        className="watch-card macro-roadmap-card"
        aria-label="Global market expansion roadmap"
      >
        <div className="eyebrow">
          <Globe2 size={14} aria-hidden="true" style={{ display: 'inline', marginRight: 6 }} />
          MARKET PLUGIN ARCHITECTURE · OPEN-SOURCE EXPANSION
        </div>
        <h2>Help bring RatePro to Market #3</h2>
        <p className="calc-footnote">
          Every market runs on the same static Git-versioned <code>MarketSpec</code> contract (
          <code>src/lib/market-spec.ts</code>) with zero backend servers. Contributors can scaffold
          a new official bank parser with saved fixtures and fail-closed tests in one command:
        </p>
        <pre className="macro-code-snippet">
          <code>
            <Terminal size={13} aria-hidden="true" style={{ display: 'inline', marginRight: 6 }} />
            npm run new:source -- --market MY --id my-maybank --name &quot;Maybank Malaysia&quot;
            --url &quot;https://...&quot;
          </code>
        </pre>
        <div className="macro-candidates-grid">
          {FUTURE_MARKET_CANDIDATES.map((m) => (
            <div className="macro-candidate" key={m.code}>
              <div className="macro-candidate-head">
                <strong>
                  {m.code} · {m.name}
                </strong>
                <span className="glossary-tag">{m.currency}</span>
              </div>
              <small>
                <strong>Benchmark:</strong> {m.primaryBenchmark}
              </small>
              <small>{m.uniqueRules}</small>
            </div>
          ))}
        </div>
        <div className="jp-benchmark-links">
          <a
            className="sora-source-link"
            href="https://github.com/jasonjiang8866/ratepro/blob/main/CONTRIBUTING_MARKETS.md"
            target="_blank"
            rel="noreferrer"
          >
            Read CONTRIBUTING_MARKETS.md <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </section>
    </section>
  );
}
