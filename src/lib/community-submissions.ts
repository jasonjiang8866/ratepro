import { z } from 'zod';
import { MARKET_CODES, type MarketCode } from './markets';

const ISO_DAY = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine(
    (v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v),
    'Invalid calendar date',
  );

const PII_PATTERNS = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, // email
  /\b[STFGM]\d{7}[A-Z]\b/i, // SG NRIC/FIN
  /(?:\+65|\+81)[\s-]?\d{4}[\s-]?\d{4}/, // SG/JP phone numbers
];

export function containsPii(text: string): boolean {
  return PII_PATTERNS.some((re) => re.test(text));
}

const safeText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !containsPii(v), 'Submission text must not contain personal contact or ID data');

export const CommunitySubmissionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{3,60}$/),
    market: z.enum(MARKET_CODES),
    method: z.literal('community-verified'),
    bank: safeText(80),
    propertyType: safeText(80),
    purpose: z.enum(['Purchase', 'Refinance', 'Reprice']),
    loanAmountBucket: safeText(40),
    quotedDate: ISO_DAY,
    rateStructure: z.enum(['Fixed', 'SORA-linked', 'Variable', 'Initial fixed', 'Board / Hybrid']),
    rateSummary: safeText(160),
    lockInMonths: z.number().int().min(0).max(120).nullable(),
    subsidyOrCashback: safeText(120).nullable(),
    redactedEvidenceRef: z
      .string()
      .regex(
        /^https:\/\/github\.com\/jasonjiang8866\/ratepro\/(issues|pull)\/\d+$/,
        'Evidence reference must link to a reviewed GitHub issue or PR',
      ),
    reviewerHandle: z.string().regex(/^@[A-Za-z0-9-]+$/, 'Reviewer handle must start with @'),
    reviewedAt: z.string().datetime({ offset: true }),
    caveats: safeText(280),
  })
  .strict();

export const CommunityLedgerSchema = z
  .object({
    version: z.literal(1),
    policyNote: z.string().min(10).max(320),
    submissions: z.array(CommunitySubmissionSchema),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    for (const item of doc.submissions) {
      if (seen.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate community submission id: ${item.id}`,
        });
      }
      seen.add(item.id);
    }
  });

export type CommunitySubmission = z.infer<typeof CommunitySubmissionSchema>;
export type CommunityLedger = z.infer<typeof CommunityLedgerSchema>;

export function communityIssueFormUrl(market: MarketCode): string {
  const params = new URLSearchParams({
    template: 'community-rate-submission.yml',
    title: `[Community Quote · ${market}] <Bank> — <Package Summary>`,
  });
  return `https://github.com/jasonjiang8866/ratepro/issues/new?${params.toString()}`;
}
