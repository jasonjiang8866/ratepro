import { z } from 'zod';
export const JP_SOURCES = [
  {
    id: 'jp-mufg',
    name: 'MUFG Bank',
    url: 'https://www.bk.mufg.jp/kariru/jutaku/yuuguu/',
    basis: 'Applied rate',
    basisCode: 'applied-rate',
    seal: 'M',
    eligibility: 'Conditional discounts depend on borrower, account and insurance requirements.',
  },
  {
    id: 'jp-smbc',
    name: 'SMBC',
    url: 'https://www.smbc.co.jp/kojin/kinri/loan.html',
    basis: 'Standard rate · before individual discounts',
    basisCode: 'standard-rate',
    seal: 'S',
    eligibility: 'Confirm individual discount plans with SMBC.',
  },
  {
    id: 'jp-flat35',
    name: 'JHF Flat 35',
    url: 'https://www.simulation.jhf.go.jp/flat35/kinri/index.php/rates/top',
    basis: 'Most-frequent rate · Shin-Kiko Danshin incl.',
    basisCode: 'most-frequent-rate',
    seal: '35',
    eligibility: 'Property technical standards and Flat 35 S point discounts depend on eligibility.',
  },
  {
    id: 'jp-au-jibun',
    name: 'au Jibun Bank',
    url: 'https://www.jibunbank.co.jp/products/homeloan/rate/',
    basis: 'Applied rate · before optional bundle discounts',
    basisCode: 'applied-rate',
    seal: 'au',
    eligibility: 'Optional service-bundle discounts depend on your subscriptions.',
  },
  {
    id: 'jp-docomo-smtb',
    name: 'DOCOMO SMTB Net Bank',
    formerName: 'SBI Sumishin Net Bank (住信SBIネット銀行)',
    url: 'https://www.netbk.co.jp/contents/lineup/home-loan/real/kinri/',
    basis: 'Minimum applied rate · in-person consultation',
    basisCode: 'applied-rate',
    seal: 'd',
    eligibility:
      'Apply through a participating bank agent. The loan-to-value tier, underwriting, insurance and term affect the rate at drawdown.',
  },
] as const;
export const JpSourceId = z.enum(JP_SOURCES.map((source) => source.id));
const timestamp = z.string().datetime({ offset: true });
const rate = z.number().finite().min(0).max(20);
export const JpObservationSchema = z
  .object({
    sourceId: JpSourceId,
    observedAt: timestamp,
    publicationMonth: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/),
    conditions: z.string().min(20).max(6000),
    rates: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9-]+$/),
            purpose: z.enum(['Purchase', 'Refinance']),
            kind: z.enum(['Variable', 'Initial fixed', 'Full-term fixed']),
            term: z.string().min(1).max(80),
            label: z.string().min(1).max(120),
            annualRate: rate,
            referenceRate: rate.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(60),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (
      new Set(o.rates.map((r) => r.id)).size !== o.rates.length ||
      o.rates.some((r) => !r.id.startsWith(o.sourceId + '-'))
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate or mismatched Japan rate IDs' });
    if (o.publicationMonth > japanMonth(new Date(o.observedAt)))
      ctx.addIssue({ code: 'custom', message: 'Future publication month' });
  });
export const JpFeedSchema = z
  .object({
    version: z.literal(1),
    market: z.literal('JP'),
    currency: z.literal('JPY'),
    generatedAt: timestamp,
    observations: z.array(JpObservationSchema).max(JP_SOURCES.length),
    sources: z
      .array(
        z
          .object({
            sourceId: JpSourceId,
            attemptedAt: timestamp,
            successAt: timestamp.optional(),
            status: z.enum(['ok', 'error']),
            message: z.string().max(300),
            attempts: z.number().int().min(1).max(2),
          })
          .strict(),
      )
      .max(JP_SOURCES.length),
  })
  .strict()
  .superRefine((feed, ctx) => {
    for (const list of [feed.observations, feed.sources])
      if (new Set(list.map((s) => s.sourceId)).size !== list.length)
        ctx.addIssue({ code: 'custom', message: 'Duplicate Japan sources' });
    for (const observation of feed.observations)
      if (Date.parse(observation.observedAt) > Date.parse(feed.generatedAt))
        ctx.addIssue({ code: 'custom', message: 'Observation newer than feed' });
  });
export type JpFeed = z.infer<typeof JpFeedSchema>;
export type JpObservation = z.infer<typeof JpObservationSchema>;
export function japanMonth(now: Date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
  }).format(now);
}
export function jpFreshness(observation: JpObservation, now: Date) {
  if (observation.publicationMonth < japanMonth(now)) return 'Previous publication month';
  if (now.getTime() - Date.parse(observation.observedAt) > 48 * 60 * 60 * 1000)
    return 'Check overdue';
  return 'Observed this month';
}
