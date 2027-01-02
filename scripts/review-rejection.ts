import { z } from 'zod';

export class RestrictedPageError extends Error {
  constructor(readonly rule: 'private-fields' | 'contact-or-id' | 'restricted-page') {
    super('Possible private or restricted content; obtain a clean public source');
  }
}

// Only exact, known validation errors receive a more specific public code.
// Never forward thrown text, rejected fields, URL values or an HTML excerpt.
export function rejectionCode(error: unknown) {
  if (error instanceof z.ZodError) return 'parse';
  if (!(error instanceof Error)) return 'evidence-rejected';
  if (sbiDetail(error)) return 'parse';
  switch (error.message) {
    case 'Invalid URL':
    case 'Official page URL does not match the selected source':
      return 'source-url';
    case 'Possible private or restricted content; obtain a clean public source':
      return 'private-or-restricted';
    case 'Observation cannot be in the future':
    case 'Evidence is older than seven days; obtain a new observation':
    case 'Observation must be newer than the retained source':
    case 'Published period has expired before review':
    case 'Source document date regressed; retained previous observation':
      return 'not-current';
    case 'Product IDs changed; requires a separate parser/schema review':
    case 'Incomplete or inconsistent supported product group':
      return 'product-group';
    case 'Expected rate table changed; retained previous data':
    case 'Expected one unambiguous package table':
    case 'Unrecognised SORA formula; retained previous data':
    case 'Lock-in period changed':
    case 'Rate schedule changed':
    case 'SORA tenor or refresh period changed':
    case 'Maybank eligibility text changed':
    case 'Maybank minimum loan conditions missing or ambiguous':
    case 'Fixed rate missing or replaced by a formula':
    case 'Maybank BUC conversion terms changed':
      return 'parse';
    default:
      return 'evidence-rejected';
  }
}

// The public diagnostic may identify a failed rule, never a rejected value.
// Preserve the coarser reason used by the existing trusted-host receipt.
export function rejectionDiagnostic(source: string, error: unknown) {
  const reason = rejectionCode(error);
  if (source !== 'sbi' || !(error instanceof Error)) return { reason };
  if (error instanceof RestrictedPageError) {
    switch (error.rule) {
      case 'private-fields':
        return { reason, detail: 'private-fields' };
      case 'contact-or-id':
        return { reason, detail: 'contact-or-id' };
      case 'restricted-page':
        return { reason, detail: 'restricted-page' };
    }
  }
  const detail = sbiDetail(error);
  return detail ? { reason, detail } : { reason };
}

function sbiDetail(error: Error) {
  if (error instanceof z.ZodError) return 'schema';
  switch (error.message) {
    case 'SBI package scope or headings changed':
      return 'headings';
    case 'SBI minimum loan missing or ambiguous':
      return 'minimum';
    case 'SBI table missing, duplicated or changed':
      return 'table';
    case 'SBI SORA tenor or formula changed':
      return 'sora-formula';
    case 'SBI fixed minimum loan changed':
      return 'fixed-minimum';
    case 'SBI fixed rate missing':
      return 'fixed-rate';
  }
}
