import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CommunityDraftSchema,
  CommunityLedgerSchema,
  CommunitySubmissionSchema,
  communitySummary,
  containsPii,
} from '../src/lib/community-submissions';
import { LOAN_BUCKETS } from '../src/lib/community-bands';
import { FeedSchema } from '../src/lib/schema';
import { JpFeedSchema } from '../src/lib/japan-rates';

// Invented terms and dummy digit patterns, never copied from a borrower.
const sg = {
  market: 'SG',
  bank: 'OCBC',
  propertyType: 'Private',
  purpose: 'Refinance',
  loanAmountBucket: 'S$500k–S$1M',
  quotedMonth: '2025-01',
  rateStructure: '3M SORA spread',
  ratePct: 0.75,
  lockInMonths: 24,
} as const;
const jp = {
  market: 'JP',
  bank: 'Mizuho Bank',
  propertyType: 'New build',
  purpose: 'Purchase',
  loanAmountBucket: '¥30M–¥50M',
  quotedMonth: '2025-01',
  rateStructure: 'Variable',
  ratePct: 0.875,
  lockInMonths: null,
} as const;
const review = {
  status: 'approved',
  reviewer: 'ratepro-maintainer',
  reviewedOn: '2025-01-31',
  termsConfirmed: true,
  privacyChecked: true,
  publicationConsent: true,
};
const approved = { id: 'cq-000001', method: 'community-verified', quote: sg, review };
const approvedJp = { ...approved, id: 'cq-000002', quote: jp };
const ledger = { version: 2, submissions: [approved, approvedJp] };

describe('Synthetic privacy tripwires', () => {
  it.each([
    '9000 0000',
    '80000000',
    '6000-0000',
    '3000.0000',
    '+65 9000 0000',
    '＋６５　９０００　００００',
    '８０００\u200b００００',
    '電話：090-0000-0000',
    '08000000000',
    '070 0000 0000',
    '050-0000-0000',
    '03 0000 0000',
    '(06)0000-0000',
    '011-000-0000',
    '０９０－００００－００００',
    '０３（００００）００００',
    '+81 90 0000 0000',
    '+81 (0)3-0000-0000',
    '＋８１ー８０ー００００ー００００',
    'S0000000A',
    'Ｆ０００００００Ｚ',
    'My Number 0000 0000 0000',
    'test@example.invalid',
    'test＠example.invalid',
  ])('detects synthetic case %#', (text) => {
    expect(containsPii(text)).toBe(true);
    expect(CommunityDraftSchema.safeParse({ ...sg, bank: text }).success).toBe(false);
  });

  it('preserves dates, market bands and rate language', () => {
    for (const value of [
      '2026-12-10',
      'Yr 1–2: 2.35% fixed; Yr 3+: 3M SORA + 0.75%',
      'S$2,000 legal subsidy (3y clawback)',
      ...LOAN_BUCKETS.SG,
      ...LOAN_BUCKETS.JP,
    ])
      expect(containsPii(value)).toBe(false);
  });
});

describe('Local draft and publication contracts', () => {
  it('allows only coarse, market-specific choices for either market', () => {
    for (const draft of [sg, jp]) {
      for (const loanAmountBucket of LOAN_BUCKETS[draft.market]) {
        expect(CommunityDraftSchema.parse({ ...draft, loanAmountBucket }).loanAmountBucket).toBe(
          loanAmountBucket,
        );
      }
      for (const loanAmountBucket of [
        'S$543,210',
        '¥42,000,001',
        543210,
        'S$500k–S$501k',
        '500000',
        'other',
        ...LOAN_BUCKETS[draft.market === 'SG' ? 'JP' : 'SG'],
      ]) {
        const quote = { ...draft, loanAmountBucket };
        expect(CommunityDraftSchema.safeParse(quote).success).toBe(false);
        expect(CommunitySubmissionSchema.safeParse({ ...approved, quote }).success).toBe(false);
      }
    }
    expect(CommunityLedgerSchema.parse(ledger)).toEqual(ledger);
  });

  it('rejects free text, cross-market terms, excess precision and review fields at intake', () => {
    for (const extra of [
      { bank: jp.bank },
      { bank: 'DBS' },
      { propertyType: 'Unit 00-00' },
      { purpose: 'unknown' },
      { quotedMonth: '2025-13' },
      { quotedMonth: '2025-01-01' },
      { ratePct: 2.12345 },
      { ratePct: 31 },
      { ratePct: 0 },
      { ratePct: '1.25' },
      { lockInMonths: 3.5 },
      { rateSummary: 'free text' },
      { caveats: 'test@example.invalid' },
      { subsidyOrCashback: 'text' },
      { attachment: 'data:application/pdf;base64,AAAA' },
      { url: 'https://example.invalid/' },
      { review },
      { id: approved.id },
      { method: approved.method },
    ]) {
      const quote = { ...sg, ...extra };
      expect(CommunityDraftSchema.safeParse(quote).success).toBe(false);
      expect(CommunitySubmissionSchema.safeParse({ ...approved, quote }).success).toBe(false);
    }
    expect(CommunityDraftSchema.safeParse({ ...jp, rateStructure: sg.rateStructure }).success).toBe(
      false,
    );
    expect(CommunityDraftSchema.safeParse({ ...jp, bank: sg.bank }).success).toBe(false);
  });

  it('fails closed on missing or premature review, personal handles, links and spoofing', () => {
    for (const fields of [
      { status: 'pending' },
      { status: 'rejected' },
      { reviewer: '@test' },
      { reviewedOn: '2024-12-31' },
      { reviewedOn: '2025-02-29' },
      { reviewedOn: '9999-01-01' },
      { publicationConsent: false },
      { termsConfirmed: false },
      { privacyChecked: undefined },
      { evidence: 'https://example.invalid/quote.pdf' },
    ]) {
      expect(
        CommunitySubmissionSchema.safeParse({ ...approved, review: { ...review, ...fields } })
          .success,
      ).toBe(false);
    }
    for (const entry of [
      sg,
      { ...approved, review: undefined },
      { ...approved, method: 'collector' },
      { ...approved, id: 'cq-90000000' },
      { ...approved, reviewerHandle: '@example' },
      { ...approved, redactedEvidenceRef: 'https://github.com/jasonjiang8866/ratepro/issues/1' },
    ])
      expect(CommunityLedgerSchema.safeParse({ version: 2, submissions: [entry] }).success).toBe(
        false,
      );
    expect(CommunityLedgerSchema.safeParse({ ...ledger, policyNote: 'text' }).success).toBe(false);
    expect(
      CommunityLedgerSchema.safeParse({ ...ledger, submissions: [approved, approved] }).success,
    ).toBe(false);
    expect(CommunityLedgerSchema.safeParse({ ...ledger, version: 1 }).success).toBe(false);
  });

  it('sends only display fields to the client', () => {
    const parsed = CommunityLedgerSchema.parse(ledger);
    expect(parsed.submissions.map(communitySummary)).toEqual(
      [approved, approvedJp].map(({ id, method, quote }) => ({
        id,
        method,
        quote,
        reviewedOn: review.reviewedOn,
      })),
    );
  });

  it('never accepts a community record as an official SG or JP observation', () => {
    const sgFeed = JSON.parse(readFileSync('public/data/rates.json', 'utf8'));
    const jpFeed = JSON.parse(readFileSync('public/data/rates-jp.json', 'utf8'));
    expect(FeedSchema.safeParse({ ...sgFeed, offers: [approved] }).success).toBe(false);
    expect(JpFeedSchema.safeParse({ ...jpFeed, observations: [approvedJp] }).success).toBe(false);
    expect(
      FeedSchema.safeParse({
        ...sgFeed,
        offers: [{ ...sgFeed.offers[0], method: approved.method }],
      }).success,
    ).toBe(false);
    expect(
      JpFeedSchema.safeParse({
        ...jpFeed,
        observations: [{ ...jpFeed.observations[0], method: approved.method }],
      }).success,
    ).toBe(false);
  });
});

describe('Offline stdin checks', () => {
  function check(mode: string, input: string) {
    return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/check-community.ts', mode], {
      input,
      encoding: 'utf8',
    });
  }

  it.each([
    ['--draft', sg, 0],
    ['--review', approvedJp, 0],
    ['--review', sg, 1],
    ['--draft', approvedJp, 1],
  ] as const)('keeps drafts and review records separate (%#)', (mode, value, status) => {
    const result = check(mode, JSON.stringify(value));
    expect(result.status).toBe(status);
    expect(result.stdout + result.stderr).not.toMatch(/OCBC|Mizuho|cq-000002/);
  });

  it.each([
    '{"private-marker":',
    JSON.stringify({ ...jp, 'private-marker': true }),
    '{"bank":"private-marker",' + JSON.stringify(sg).slice(1),
  ])('rejects malformed, unknown and shadowed fields without leaking them (%#)', (input) => {
    const result = check('--draft', input);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('rejected');
    expect(result.stdout + result.stderr).not.toMatch(/private-marker|OCBC|Mizuho/);
  });
});
