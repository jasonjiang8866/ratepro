import type { SoraBenchmark } from './benchmarks';
import { latestShortTermMostFrequent, type JpBenchmark } from './japan-benchmarks';
import { JP_SOURCES, jpFreshness, type JpFeed } from './japan-rates';
import { marketDay } from './markets';
import { isStale, singaporeDay, type Feed } from './schema';

export interface RateBand {
  min: number;
  max: number;
  count: number;
}

export interface SgMacroSummary {
  market: 'SG';
  currency: 'SGD';
  sora1m: number;
  sora3m: number;
  soraDate: string;
  soraSourceUrl: string;
  asOf: string;
  excludedCount: number;
  institutionCount: number;
  packageCount: number;
  fixedBankBand: RateBand | null;
  hdbConcessionary: number | null;
  soraSpreadBand: RateBand | null;
  latestObservedAt: string | null;
}

export interface JpMacroSummary {
  market: 'JP';
  currency: 'JPY';
  bojShortTermPrime: number | null;
  bojShortTermDate: string;
  bojLongTermPrime: number;
  bojLongTermDate: string;
  bojSourceUrl: string;
  jgb10y: number;
  jgb20y: number;
  jgb30y: number;
  jgbDate: string;
  jgbSourceUrl: string;
  asOf: string;
  excludedCount: number;
  institutionCount: number;
  packageCount: number;
  appliedVariableBand: RateBand | null;
  appliedFixed10yBand: RateBand | null;
  flat35Ltv90: number | null;
  standardVariableBand: RateBand | null;
  latestObservedAt: string | null;
}

export interface MacroChartRow {
  id: string;
  market: 'SG' | 'JP';
  label: string;
  basisNote: string;
  minPct: number;
  maxPct: number;
  isBenchmark: boolean;
  isSpreadOnly?: boolean;
}

export interface CrossMarketSnapshot {
  sg: SgMacroSummary;
  jp: JpMacroSummary;
  gaps: {
    sora3mMinusBojStBps: number | null;
    sora3mMinusJgb10yBps: number;
    sgFixedMinMinusJpAppliedVarMinBps: number | null;
    sgFixedMinMinusJpFlat35Bps: number | null;
  };
  chartRows: MacroChartRow[];
  chartMaxPct: number;
}

function bandFrom(values: number[]): RateBand | null {
  const valid = values.filter((n) => Number.isFinite(n));
  if (!valid.length) return null;
  return {
    min: Math.min(...valid),
    max: Math.max(...valid),
    count: valid.length,
  };
}

export function summarizeSgMacro(sora: SoraBenchmark, feed: Feed): SgMacroSummary {
  const bankFixedRates: number[] = [];
  const soraSpreads: number[] = [];
  let hdbConcessionary: number | null = null;
  const institutions = new Set<string>();
  let latestObservedAt: string | null = null;

  // Summarise each published snapshot at its own cutoff. The feed also stores
  // last-known records after a failed collection. Keep those out of rate ranges.
  const cutoff = Date.parse(feed.generatedAt);
  const asOf = singaporeDay(cutoff);
  const healthy = new Set(feed.sources.filter((s) => s.status === 'ok').map((s) => s.sourceId));
  const eligible = feed.offers.filter(
    (o) =>
      healthy.has(o.sourceId) &&
      Date.parse(o.observedAt) <= cutoff &&
      !isStale(o, cutoff) &&
      (!o.effectiveFrom || o.effectiveFrom <= asOf),
  );
  for (const offer of eligible) {
    institutions.add(offer.bank);
    if (!latestObservedAt || offer.observedAt > latestObservedAt) {
      latestObservedAt = offer.observedAt;
    }
    const stage0 = offer.stages[0];
    if (offer.bank === 'HDB' && stage0?.rate !== null && stage0?.rate !== undefined) {
      hdbConcessionary = stage0.rate;
      continue;
    }
    if (offer.kind === 'Fixed' && stage0?.rate !== null && stage0?.rate !== undefined) {
      bankFixedRates.push(stage0.rate);
    } else if (offer.kind === 'Floating' && stage0?.benchmark?.name === 'SORA') {
      soraSpreads.push(stage0.benchmark.spread);
    }
  }

  return {
    market: 'SG',
    currency: 'SGD',
    sora1m: sora.latest.comp1m,
    sora3m: sora.latest.comp3m,
    soraDate: sora.latest.valueDate,
    soraSourceUrl: sora.source.url,
    institutionCount: institutions.size,
    asOf,
    excludedCount: feed.offers.length - eligible.length,
    packageCount: eligible.length,
    fixedBankBand: bandFrom(bankFixedRates),
    hdbConcessionary,
    soraSpreadBand: bandFrom(soraSpreads),
    latestObservedAt,
  };
}

export function summarizeJpMacro(bench: JpBenchmark, feed: JpFeed): JpMacroSummary {
  const stPrime = latestShortTermMostFrequent(bench);
  const appliedVar: number[] = [];
  const applied10y: number[] = [];
  const standardVar: number[] = [];
  let flat35Ltv90: number | null = null;
  let packageCount = 0;
  let latestObservedAt: string | null = null;

  const cutoff = new Date(feed.generatedAt);
  const healthy = new Set(feed.sources.filter((s) => s.status === 'ok').map((s) => s.sourceId));
  const eligible = feed.observations.filter(
    (obs) => healthy.has(obs.sourceId) && jpFreshness(obs, cutoff) === 'Observed this month',
  );
  for (const obs of eligible) {
    if (!latestObservedAt || obs.observedAt > latestObservedAt) {
      latestObservedAt = obs.observedAt;
    }
    const basisCode = JP_SOURCES.find((s) => s.id === obs.sourceId)?.basisCode;
    for (const rate of obs.rates) {
      packageCount++;
      if (obs.sourceId === 'jp-flat35') {
        if (rate.id === 'jp-flat35-purchase-full-term-fixed-flat35-ltv90') {
          flat35Ltv90 = rate.annualRate;
        }
        continue;
      }
      if (basisCode === 'standard-rate') {
        if (rate.kind === 'Variable') standardVar.push(rate.annualRate);
        continue;
      }
      if (rate.kind === 'Variable') {
        appliedVar.push(rate.annualRate);
      } else if (rate.kind === 'Initial fixed' && rate.term === '10年') {
        applied10y.push(rate.annualRate);
      }
    }
  }

  return {
    market: 'JP',
    currency: 'JPY',
    bojShortTermPrime: stPrime?.rate ?? null,
    bojShortTermDate: stPrime?.effectiveDate ?? bench.bojPrime.latest.effectiveDate,
    bojLongTermPrime: bench.bojPrime.latest.longTermPrime,
    bojLongTermDate: bench.bojPrime.latest.effectiveDate,
    bojSourceUrl: bench.bojPrime.source.url,
    jgb10y: bench.mofJgb.latest.y10,
    jgb20y: bench.mofJgb.latest.y20,
    jgb30y: bench.mofJgb.latest.y30,
    jgbDate: bench.mofJgb.latest.valueDate,
    jgbSourceUrl: bench.mofJgb.source.url,
    asOf: marketDay(cutoff, 'JP'),
    excludedCount: feed.observations.length - eligible.length,
    institutionCount: eligible.length,
    packageCount,
    appliedVariableBand: bandFrom(appliedVar),
    appliedFixed10yBand: bandFrom(applied10y),
    flat35Ltv90,
    standardVariableBand: bandFrom(standardVar),
    latestObservedAt,
  };
}

export function buildCrossMarketComparison(
  sg: SgMacroSummary,
  jp: JpMacroSummary,
): CrossMarketSnapshot {
  const bps = (a: number, b: number) => Math.round((a - b) * 100);
  const chartRows: MacroChartRow[] = [
    {
      id: 'sg-sora-3m',
      market: 'SG',
      label: 'SG · MAS 3M SORA',
      basisNote: 'Official benchmark',
      minPct: sg.sora3m,
      maxPct: sg.sora3m,
      isBenchmark: true,
    },
  ];
  if (sg.fixedBankBand) {
    chartRows.push({
      id: 'sg-bank-fixed',
      market: 'SG',
      label: 'SG · Published Bank Fixed',
      basisNote: `Initial fixed rates (${sg.fixedBankBand.count} pkgs)`,
      minPct: sg.fixedBankBand.min,
      maxPct: sg.fixedBankBand.max,
      isBenchmark: false,
    });
  }
  if (sg.hdbConcessionary !== null) {
    chartRows.push({
      id: 'sg-hdb',
      market: 'SG',
      label: 'SG · HDB Concessionary',
      basisNote: 'CPF OA + 0.1%',
      minPct: sg.hdbConcessionary,
      maxPct: sg.hdbConcessionary,
      isBenchmark: false,
    });
  }
  if (jp.bojShortTermPrime !== null) {
    chartRows.push({
      id: 'jp-boj-st',
      market: 'JP',
      label: 'JP · BOJ Short-Term Prime',
      basisNote: 'Official variable anchor',
      minPct: jp.bojShortTermPrime,
      maxPct: jp.bojShortTermPrime,
      isBenchmark: true,
    });
  }
  chartRows.push({
    id: 'jp-jgb-10y',
    market: 'JP',
    label: 'JP · MOF 10Y JGB Yield',
    basisNote: 'Official long-term anchor',
    minPct: jp.jgb10y,
    maxPct: jp.jgb10y,
    isBenchmark: true,
  });
  if (jp.appliedVariableBand) {
    chartRows.push({
      id: 'jp-applied-var',
      market: 'JP',
      label: 'JP · Applied Variable',
      basisNote: `Published applied rates (${jp.appliedVariableBand.count} rates)`,
      minPct: jp.appliedVariableBand.min,
      maxPct: jp.appliedVariableBand.max,
      isBenchmark: false,
    });
  }
  if (jp.flat35Ltv90 !== null) {
    chartRows.push({
      id: 'jp-flat35',
      market: 'JP',
      label: 'JP · Flat 35 (LTV ≤90%)',
      basisNote: 'Most-frequent full-term fixed',
      minPct: jp.flat35Ltv90,
      maxPct: jp.flat35Ltv90,
      isBenchmark: false,
    });
  }

  const maxObserved = Math.max(...chartRows.map((r) => r.maxPct), 3.0);
  const chartMaxPct = Math.ceil((maxObserved + 0.4) * 2) / 2;

  return {
    sg,
    jp,
    gaps: {
      sora3mMinusBojStBps:
        jp.bojShortTermPrime !== null ? bps(sg.sora3m, jp.bojShortTermPrime) : null,
      sora3mMinusJgb10yBps: bps(sg.sora3m, jp.jgb10y),
      sgFixedMinMinusJpAppliedVarMinBps:
        sg.fixedBankBand && jp.appliedVariableBand
          ? bps(sg.fixedBankBand.min, jp.appliedVariableBand.min)
          : null,
      sgFixedMinMinusJpFlat35Bps:
        sg.fixedBankBand && jp.flat35Ltv90 !== null
          ? bps(sg.fixedBankBand.min, jp.flat35Ltv90)
          : null,
    },
    chartRows,
    chartMaxPct,
  };
}
