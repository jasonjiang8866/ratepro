import type { JpObservation } from './japan-rates';

// The collector publishes a rate for each band, already inclusive of any LTV premium.
// Bind both keys so a changed term or a partial schedule cannot select another row.
const first = { max: 80, term: 'LTV ≤80%', slug: 'ltv80' };
const current = [
  first,
  { max: 90, term: '80% < LTV ≤90%', slug: 'ltv80-90' },
  { max: 100, term: '90% < LTV ≤100%', slug: 'ltv90-100' },
  { max: Infinity, term: 'LTV >100%', slug: 'ltv-over100' },
];
const previous = [first, { max: Infinity, term: 'LTV >80%', slug: 'ltv-over80' }];

// Accept pasted, correctly grouped amounts. An invalid edit must clear eligibility
// instead of silently keeping the last valid price.
export function propertyPriceYen(raw: string) {
  const text = raw.trim();
  return /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text) ? Number(text.replaceAll(',', '')) : NaN;
}

export function docomoLtv(principal: number, price?: number) {
  if (!Number.isSafeInteger(principal) || principal <= 0 || principal > 1_000_000_000)
    return { ok: false, reason: 'Enter the outstanding balance in whole yen.' } as const;
  if (price === undefined || !Number.isSafeInteger(price) || price <= 0)
    return {
      ok: false,
      reason: 'Enter a positive property price in whole yen to check LTV.',
    } as const;

  // Display rounding must never move a loan across a boundary, even by one yen.
  const scaled = principal * 100;
  const rounded = Number((scaled / price).toFixed(2));
  let display = rounded === 0 ? '<0.01%' : rounded + '%';
  if (current.some(({ max }) => max === rounded) && scaled !== price * rounded)
    display = (scaled > price * rounded ? 'just above ' : 'just below ') + rounded + '%';
  return { ok: true, scaled, price, display } as const;
}

export function docomoRefinanceTier(observation: JpObservation, principal: number, price?: number) {
  const ltv = docomoLtv(principal, price);
  if (!ltv.ok) return ltv;
  const bands = observation.publicationMonth >= '2027-01' ? current : previous;
  const rows = observation.rates.filter((r) => r.purpose === 'Refinance');
  if (
    rows.length !== bands.length ||
    !bands.every(({ slug, term }) =>
      rows.some(
        (r) =>
          r.kind === 'Variable' &&
          r.id === 'jp-docomo-smtb-refinance-variable-' + slug &&
          r.term === term,
      ),
    )
  )
    return { ok: false, reason: 'Confirm the published DOCOMO refinance LTV bands.' } as const;

  const tier = bands.find(({ max }) => ltv.scaled <= ltv.price * max)!;
  return { ok: true, term: tier.term, display: ltv.display } as const;
}
