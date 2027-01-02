import { japanComparisonItems, type JpComparisonItem } from './japan-comparison';
import { jpFreshness, type JpFeed } from './japan-rates';

export function scenarioFromJapanRate({ source, rate, observation }: JpComparisonItem) {
  const term = rate.term === 'Variable' ? rate.kind : `${rate.kind} · ${rate.term}`;
  const caution =
    rate.purpose === 'Purchase' && rate.term.includes('LTV')
      ? ' · Purchase illustration only. Check LTV and applicable surcharges.'
      : source.id === 'jp-au-jibun' && rate.purpose === 'Refinance'
        ? ' · Base rate only. Use Estimate refinancing for the longer-term surcharge.'
        : '';
  return {
    rate: rate.annualRate.toFixed(3),
    note:
      `${source.name} · ${rate.purpose} · ${term} · ${source.basis} · ${observation.publicationMonth}` +
      caution,
  };
}

export function defaultJapanScenario(feed: JpFeed, now: Date) {
  const [reference] = japanComparisonItems(
    feed,
    ['jp-flat35-purchase-full-term-fixed-flat35-ltv90'],
    'Purchase',
  );
  if (
    reference &&
    Date.parse(reference.observation.observedAt) <= now.getTime() &&
    jpFreshness(reference.observation, now) === 'Observed this month'
  )
    return scenarioFromJapanRate(reference);
  return { rate: '2.00', note: 'Illustrative starting rate. Enter your own assumption.' };
}
