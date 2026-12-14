import { JP_SOURCES, type JpFeed, type JpObservation } from './japan-rates';

export const JP_COMPARISON_LIMIT = 3;
export type JpPurpose = JpObservation['rates'][number]['purpose'];
export type JpComparisonItem = {
  source: (typeof JP_SOURCES)[number];
  observation: JpObservation;
  rate: JpObservation['rates'][number];
};

// Resolve IDs against the current feed. Removed rows and other borrowing purposes
// must never survive as stale comparison values after a snapshot refresh.
export function japanComparisonItems(feed: JpFeed, ids: string[], purpose: JpPurpose) {
  const available = feed.observations.flatMap((observation) => {
    const source = JP_SOURCES.find((s) => s.id === observation.sourceId)!;
    return observation.rates
      .filter((rate) => rate.purpose === purpose)
      .map((rate) => ({ source, observation, rate }));
  });
  return [...new Set(ids)]
    .map((id) => available.find((item) => item.rate.id === id))
    .filter((item): item is JpComparisonItem => !!item)
    .slice(0, JP_COMPARISON_LIMIT);
}

export function japanComparisonWarnings(items: JpComparisonItem[]) {
  const warnings: string[] = [];
  if (new Set(items.map((item) => item.source.basisCode)).size > 1)
    warnings.push(
      'Different rate bases: ' +
        [...new Set(items.map(({ source }) => `${source.name} (${source.basis})`))].join(', ') +
        '.',
    );
  if (
    items.some(({ source }) => source.id === 'jp-docomo-smtb') &&
    items.some(
      ({ source }) => source.id !== 'jp-docomo-smtb' && source.basisCode === 'applied-rate',
    )
  )
    warnings.push(
      'DOCOMO SMTB publishes a minimum for its consultation channel. Underwriting can increase the applied rate.',
    );
  if (
    new Set(
      items.map(({ rate }) => (rate.kind === 'Variable' ? rate.kind : `${rate.kind}:${rate.term}`)),
    ).size > 1
  )
    warnings.push(
      'Different rate types or fixed periods: the duration of rate certainty differs. Initial fixed rates apply only for the stated period; variable rates can change.',
    );
  if (
    new Set(items.filter(({ rate }) => rate.kind === 'Variable').map(({ rate }) => rate.term))
      .size > 1
  )
    warnings.push(
      'Different borrowing conditions: check the loan-to-value tier for each variable rate.',
    );
  if (new Set(items.map(({ observation }) => observation.publicationMonth)).size > 1)
    warnings.push('Different publication months: these observations are not from the same month.');
  return warnings;
}
