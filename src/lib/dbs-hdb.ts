import type { Offer } from './schema';

export const DBS_HDB_ID = 'dbs-hdb-cpf-oa';
export type DbsHdbInputs = { age: number; valuation: number };

// Guard the specific two rows currently published by DBS. If the source changes
// its limits or qualifiers, keep displaying its terms but stop applying this rule.
export function knownDbsHdbTerms(offer: Offer) {
  const terms = offer.terms.replace(/\s+/g, ' ').replaceAll('<=', '≤').trim();
  return (
    offer.id === DBS_HDB_ID &&
    offer.sourceId === 'dbs-hdb' &&
    offer.bank === 'DBS' &&
    offer.property === 'HDB' &&
    offer.construction === 'Completed' &&
    terms ===
      'CPF-OA-linked variable rate, not a fixed rate. ' +
        '75% LTV: 25 years max loan tenor (provided borrower age + tenure ≤ 65 years old) ' +
        '55% LTV: 30 years max loan tenor (provided borrower age + tenure > 65 years old). ' +
        'Confirm eligibility, fees and available package with DBS.'
  );
}

export function parseDbsHdbInputs(age: string, valuation: string): DbsHdbInputs {
  const value = valuation.trim();
  return {
    age: /^\d{1,3}$/.test(age.trim()) ? Number(age) : NaN,
    valuation: /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)
      ? Number(value.replaceAll(',', ''))
      : NaN,
  };
}

// Work in cents and keep both cross-products exact. Reject fractional cents
// instead of rounding a balance or valuation into a qualifying range.
function cents(amount: number) {
  const n = Math.round(amount * 100);
  return n > 0 && Number.isSafeInteger(n * 100) && n / 100 === amount ? n : NaN;
}

export function dbsHdbLimits(principal: number, years: number, inputs?: DbsHdbInputs) {
  const balance = cents(principal);
  if (!balance || !Number.isInteger(years) || years < 1)
    return { ok: false, reason: 'Check the balance in SGD and whole-year tenure.' } as const;
  if (years > 30)
    return { ok: false, reason: 'DBS HDB lists a maximum tenure of 30 years.' } as const;
  // Input sanity for this single-adult illustration, not DBS underwriting limits.
  if (!inputs || !Number.isInteger(inputs.age) || inputs.age < 18 || inputs.age > 120)
    return {
      ok: false,
      reason: 'Enter borrower age in whole years (18–120) for this illustration.',
    } as const;
  const value = cents(inputs.valuation);
  if (!value)
    return {
      ok: false,
      reason: 'Enter a positive HDB valuation in SGD, to the nearest cent.',
    } as const;

  const maturity = inputs.age + years;
  const cap = maturity <= 65 ? 75 : 55;
  const maxYears = maturity <= 65 ? 25 : 30;
  const scaled = 100 * balance;
  const limit = cap * value;
  const rounded = Number((scaled / value).toFixed(2));
  const ltv =
    rounded === cap && scaled !== limit
      ? (scaled > limit ? 'just above ' : 'just below ') + cap + '%'
      : rounded === 0
        ? '<0.01%'
        : rounded + '%';
  const summary =
    'Age ' +
    maturity +
    ' at maturity · LTV ' +
    ltv +
    ' · Limits ' +
    cap +
    '% / ' +
    maxYears +
    ' years';
  // The 30-year row expressly requires maturity above 65. Do not silently
  // promote a younger borrower with a 26–30 year term to that row.
  if (years > maxYears)
    return {
      ok: false,
      summary,
      reason:
        'For maturity at 65 or younger, DBS lists up to 25 years. Confirm a longer term with DBS.',
    } as const;
  if (scaled > limit)
    return {
      ok: false,
      summary,
      reason: 'LTV exceeds the ' + cap + '% limit for this maturity age.',
    } as const;
  return { ok: true, summary } as const;
}
