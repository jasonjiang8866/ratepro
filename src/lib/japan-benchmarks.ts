import { z } from 'zod';

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v),
    'Invalid date',
  );
const iso = z.string().datetime({ offset: true });
const rate = z.number().finite().min(-5).max(30);
const hash = z.string().regex(/^[a-f0-9]{64}$/);

export const JP_BENCHMARK_SOURCES = {
  bojPrime: {
    id: 'boj-prime',
    name: 'Bank of Japan · Prime Lending Rates (Principal Banks)',
    url: 'https://www.boj.or.jp/en/statistics/dl/loan/prime/prime.htm',
  },
  mofJgb: {
    id: 'mof-jgb',
    name: 'Ministry of Finance Japan · JGB Interest Rates',
    url: 'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/jgbcme.csv',
  },
} as const;

export const BojPrimeEntrySchema = z
  .object({
    effectiveDate: day,
    shortTermMostFrequent: rate.nullable(),
    shortTermHighest: rate,
    shortTermLowest: rate,
    longTermPrime: rate,
  })
  .strict();

export const MofJgbEntrySchema = z
  .object({
    valueDate: day,
    y2: rate,
    y5: rate,
    y10: rate,
    y20: rate,
    y30: rate,
  })
  .strict();

export const JpBenchmarkSchema = z
  .object({
    version: z.literal(1),
    market: z.literal('JP'),
    observedAt: iso,
    bojPrime: z
      .object({
        source: z
          .object({
            id: z.literal(JP_BENCHMARK_SOURCES.bojPrime.id),
            name: z.string().min(1).max(200),
            url: z.url(),
          })
          .strict(),
        htmlSha256: hash,
        latest: BojPrimeEntrySchema,
        recent: z.array(BojPrimeEntrySchema).min(1).max(60),
      })
      .strict(),
    mofJgb: z
      .object({
        source: z
          .object({
            id: z.literal(JP_BENCHMARK_SOURCES.mofJgb.id),
            name: z.string().min(1).max(200),
            url: z.url(),
          })
          .strict(),
        csvSha256: hash,
        latest: MofJgbEntrySchema,
        recent: z.array(MofJgbEntrySchema).min(1).max(60),
      })
      .strict(),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const lastPrime = doc.bojPrime.recent.at(-1);
    if (!lastPrime || lastPrime.effectiveDate !== doc.bojPrime.latest.effectiveDate) {
      ctx.addIssue({
        code: 'custom',
        message: 'Latest BOJ prime entry must match the end of recent history',
      });
    }
    for (let i = 1; i < doc.bojPrime.recent.length; i++) {
      if (doc.bojPrime.recent[i].effectiveDate <= doc.bojPrime.recent[i - 1].effectiveDate) {
        ctx.addIssue({
          code: 'custom',
          message: 'BOJ prime recent history must be strictly ascending by effectiveDate',
        });
        break;
      }
    }
    const lastJgb = doc.mofJgb.recent.at(-1);
    if (!lastJgb || lastJgb.valueDate !== doc.mofJgb.latest.valueDate) {
      ctx.addIssue({
        code: 'custom',
        message: 'Latest MOF JGB entry must match the end of recent history',
      });
    }
    for (let i = 1; i < doc.mofJgb.recent.length; i++) {
      if (doc.mofJgb.recent[i].valueDate <= doc.mofJgb.recent[i - 1].valueDate) {
        ctx.addIssue({
          code: 'custom',
          message: 'MOF JGB recent history must be strictly ascending by valueDate',
        });
        break;
      }
    }
  });

export type BojPrimeEntry = z.infer<typeof BojPrimeEntrySchema>;
export type MofJgbEntry = z.infer<typeof MofJgbEntrySchema>;
export type JpBenchmark = z.infer<typeof JpBenchmarkSchema>;

export function latestShortTermMostFrequent(doc: JpBenchmark): {
  rate: number;
  effectiveDate: string;
} | null {
  for (let i = doc.bojPrime.recent.length - 1; i >= 0; i--) {
    const entry = doc.bojPrime.recent[i];
    if (entry.shortTermMostFrequent !== null) {
      return { rate: entry.shortTermMostFrequent, effectiveDate: entry.effectiveDate };
    }
  }
  return null;
}
