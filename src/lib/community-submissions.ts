import { z } from 'zod';
import { LOAN_BUCKETS } from './community-bands';
import { getMarketSpec } from './market-spec';
import { marketDay } from './markets';

// An extra tripwire for the local check, never a way to make free text safe.
// Collapse common SG/JP separators, full-width forms and invisible formatting.
export function containsPii(text: string): boolean {
  const compact = text.normalize('NFKC').replace(/[\s\p{Cf}\p{Pd}()./・ー−]/gu, '');
  return (
    compact.includes('@') ||
    /[STFGM]\d{7}[A-Z]/i.test(compact) ||
    // SG local numbers and longer runs (country codes, JP landlines, mobiles, My Number).
    /(?:^|\D)(?:[3689]\d{7}|\d{9,})(?!\d)/.test(compact)
  );
}

const terms = {
  quotedMonth: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/),
  // Initial percentage or quoted SORA spread. Never infer an all-in floating rate.
  ratePct: z
    .number()
    .positive()
    .max(30)
    .refine((n) => Number(n.toFixed(3)) === n),
  lockInMonths: z.number().int().min(0).max(120).nullable(),
};

// Submitters cannot supply review fields, identity, URLs or attachments.
export const CommunityDraftSchema = z.discriminatedUnion('market', [
  z.strictObject({
    market: z.literal('SG'),
    bank: z.enum(getMarketSpec('SG').quoteOnlyInstitutions),
    loanAmountBucket: z.enum(LOAN_BUCKETS.SG),
    purpose: z.enum(['Purchase', 'Refinance', 'Reprice']),
    propertyType: z.enum(['HDB', 'Private']),
    rateStructure: z.enum(['Fixed', 'Initial fixed', '1M SORA spread', '3M SORA spread']),
    ...terms,
  }),
  z.strictObject({
    market: z.literal('JP'),
    bank: z.enum(getMarketSpec('JP').quoteOnlyInstitutions),
    loanAmountBucket: z.enum(LOAN_BUCKETS.JP),
    purpose: z.enum(['Purchase', 'Refinance']),
    propertyType: z.enum(['New build', 'Existing']),
    rateStructure: z.enum(['Fixed', 'Initial fixed', 'Variable']),
    ...terms,
  }),
]);

// The receipt identifies a maintainer decision, never a borrower or evidence URL.
// Repository review establishes who approved it. A schema cannot authenticate a reviewer.
export const CommunitySubmissionSchema = z
  .strictObject({
    id: z.string().regex(/^cq-[0-9]{6}$/),
    method: z.literal('community-verified'),
    quote: CommunityDraftSchema,
    review: z.strictObject({
      status: z.literal('approved'),
      reviewer: z.literal('ratepro-maintainer'),
      reviewedOn: z.iso.date(),
      termsConfirmed: z.literal(true),
      privacyChecked: z.literal(true),
      publicationConsent: z.literal(true),
    }),
  })
  .refine(
    ({ quote, review }) =>
      quote.quotedMonth <= review.reviewedOn.slice(0, 7) &&
      review.reviewedOn <= marketDay(new Date(), quote.market),
    'Review must be on or after the quote month and no later than today',
  );

export const CommunityLedgerSchema = z
  .strictObject({
    version: z.literal(2),
    submissions: z.array(CommunitySubmissionSchema),
  })
  .refine(
    ({ submissions }) => new Set(submissions.map((item) => item.id)).size === submissions.length,
    'Duplicate community review receipt',
  );

export type CommunitySubmission = z.infer<typeof CommunitySubmissionSchema>;
export type CommunityLedger = z.infer<typeof CommunityLedgerSchema>;

export function communitySummary({ id, method, quote, review }: CommunitySubmission) {
  return { id, method, quote, reviewedOn: review.reviewedOn };
}

export type CommunitySummary = ReturnType<typeof communitySummary>;
