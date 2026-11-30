import { z } from 'zod';
import { payment } from './data';
import type { Offer } from './schema';

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v),
    'Invalid date',
  );
const iso = z.string().datetime({ offset: true });
const rate = z.number().min(0).max(30);

export const MAS_SORA_SOURCE = {
  id: 'mas-sora',
  name: 'Monetary Authority of Singapore · Domestic Interest Rates (SORA)',
  url: 'https://eservices.mas.gov.sg/statistics/dir/DomesticInterestRates.aspx',
  referenceUrl: 'https://www.mas.gov.sg/monetary-policy/sora',
} as const;

export const SoraFixingSchema = z
  .object({
    valueDate: day,
    publicationDate: day,
    sora: rate,
    comp1m: rate,
    comp3m: rate,
    comp6m: rate.nullable(),
  })
  .strict();

export type SoraFixing = z.infer<typeof SoraFixingSchema>;

export const SoraBenchmarkSchema = z
  .object({
    version: z.literal(1),
    market: z.literal('SG'),
    source: z
      .object({
        id: z.literal(MAS_SORA_SOURCE.id),
        name: z.string().min(1).max(200),
        url: z.string().url(),
        referenceUrl: z.string().url(),
      })
      .strict(),
    observedAt: iso,
    csvSha256: z.string().regex(/^[a-f0-9]{64}$/),
    latest: SoraFixingSchema,
    recent: z.array(SoraFixingSchema).min(1).max(120),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const last = doc.recent.at(-1);
    if (!last || last.valueDate !== doc.latest.valueDate || last.comp3m !== doc.latest.comp3m) {
      ctx.addIssue({
        code: 'custom',
        message: 'Latest SORA fixing must match the final entry in recent history',
      });
    }
    for (let i = 1; i < doc.recent.length; i++) {
      if (doc.recent[i].valueDate <= doc.recent[i - 1].valueDate) {
        ctx.addIssue({
          code: 'custom',
          message: 'Recent SORA history must be strictly ascending by valueDate',
        });
        break;
      }
    }
  });

export type SoraBenchmark = z.infer<typeof SoraBenchmarkSchema>;

export function soraRateForTenor(fixing: SoraFixing, tenor: '1M' | '3M'): number {
  return tenor === '1M' ? fixing.comp1m : fixing.comp3m;
}

export function isSoraStale(fixing: SoraFixing, now = Date.now()): boolean {
  const pub = Date.parse(`${fixing.publicationDate}T00:00:00+08:00`);
  return !Number.isFinite(pub) || now - pub > 7 * 86_400_000;
}

export type EffectiveRateResult = {
  rate: number | null;
  source: 'published' | 'illustrative-sora';
  floorApplied: boolean;
  benchmarkRate?: number;
  stressedBenchmarkRate?: number;
};

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function effectiveStageRate(
  stage: Offer['stages'][number],
  offer: Pick<Offer, 'rateFloor'>,
  fixing: SoraFixing | null,
  stressBps = 0,
): EffectiveRateResult {
  if (stage.rate !== null) {
    return { rate: stage.rate, source: 'published', floorApplied: false };
  }
  if (stage.benchmark?.name === 'SORA' && fixing) {
    const benchmarkRate = soraRateForTenor(fixing, stage.benchmark.tenor);
    const stressedBenchmarkRate = round4(Math.max(0, benchmarkRate + stressBps / 100));
    const raw = round4(stressedBenchmarkRate + stage.benchmark.spread);
    const floorApplied = offer.rateFloor !== undefined && raw < offer.rateFloor;
    const finalRate = floorApplied ? offer.rateFloor! : raw;
    return {
      rate: finalRate,
      source: 'illustrative-sora',
      floorApplied,
      benchmarkRate,
      stressedBenchmarkRate,
    };
  }
  return { rate: null, source: 'published', floorApplied: false };
}

export function compareRatesWithBenchmark(
  a: Offer,
  b: Offer,
  descending = false,
  fixing: SoraFixing | null = null,
  stressBps = 0,
): number {
  const left = effectiveStageRate(a.stages[0], a, fixing, stressBps).rate;
  const right = effectiveStageRate(b.stages[0], b, fixing, stressBps).rate;
  if (left === null) return right === null ? a.id.localeCompare(b.id) : 1;
  if (right === null) return -1;
  if (left === right) return a.id.localeCompare(b.id);
  return descending ? right - left : left - right;
}

export function offerPaymentWithBenchmark(
  offer: Offer,
  principal: number,
  years: number,
  fixing: SoraFixing | null = null,
  stressBps = 0,
): { monthly: number | null; illustrative: boolean; rate: number | null; floorApplied: boolean } {
  if (['Under construction', 'Confirm with lender'].includes(offer.construction)) {
    return { monthly: null, illustrative: false, rate: null, floorApplied: false };
  }
  const eff = effectiveStageRate(offer.stages[0], offer, fixing, stressBps);
  if (eff.rate === null) {
    return { monthly: null, illustrative: false, rate: null, floorApplied: false };
  }
  return {
    monthly: payment(principal, eff.rate, years),
    illustrative: eff.source === 'illustrative-sora',
    rate: eff.rate,
    floorApplied: eff.floorApplied,
  };
}
