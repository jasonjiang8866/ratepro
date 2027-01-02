import { nodePage } from '../../../scripts/collect';
import type { rejectionDiagnostic } from '../../../scripts/review-rejection';

// Only these specific failures come from parseSbi after checkOfficialPage.
// Generic schema and freshness errors can occur before the privacy checks.
const parserFailures = new Set([
  'headings',
  'minimum',
  'table',
  'sora-formula',
  'fixed-minimum',
  'fixed-rate',
]);

// This is a read-only projection of the six literal checks at the start of
// parseSbi. It cannot approve a capture or change the production parser.
// tests/runpod-verify.test.ts checks all 64 combinations against that parser.
export function sbiDiagnostics(
  source: string,
  document: Buffer,
  outcome: 'validated' | ReturnType<typeof rejectionDiagnostic>,
) {
  if (source !== 'sbi') return {};
  if (
    outcome !== 'validated' &&
    (outcome.reason !== 'parse' || !outcome.detail || !parserFailures.has(outcome.detail))
  )
    return {};

  const page = nodePage(new TextDecoder('utf-8', { fatal: true }).decode(document));
  const text = page.text.replace(/\s+/g, ' ').trim();
  return {
    diagnostics: {
      pageBytes: document.byteLength,
      tableCount: page.tables.length,
      rules: {
        propertyScope: text.includes('Applicable for both private and HDB properties'),
        purchaseAndRefinance: text.includes(
          'Promotional packages available for new purchases and refinancing',
        ),
        bucEligibility: text.includes(
          'Building under Construction are only eligible for the 3years lock-in floating package.',
        ),
        floating2y: text.includes('1.1) Floating Rate : 2years lock-in floating package :'),
        floating3y: text.includes('1.2) Floating Rate : 3years lock-in floating package :'),
        fixed2y: text.includes('2) FixedRate Package : 2 year lock-in fixed rate package :'),
      },
    },
  };
}
