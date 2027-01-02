import { marketDay } from './markets';
import { effectiveStageRate, isSoraStale, soraRateForTenor, type SoraFixing } from './benchmarks';
import { DBS_HDB_ID, dbsHdbLimits, knownDbsHdbTerms, type DbsHdbInputs } from './dbs-hdb';
import { docomoRefinanceTier } from './docomo-ltv';
import type { JpComparisonItem } from './japan-comparison';
import { JP_SOURCES, japanMonth, jpFreshness } from './japan-rates';
import type { MarketRefinanceDefaults } from './refinance';
import { evidenceFor, isStale, singaporeDay, type Offer } from './schema';

export type RefinanceQuote = {
  id: string;
  market: 'SG' | 'JP';
  title: string;
  note: string;
  url: string;
  observedAt: string;
  lockMonths: number | null;
  fields: Pick<
    MarketRefinanceDefaults,
    'newInitialRate' | 'initialPeriodYears' | 'newThereafterRate' | 'rateAddonBps'
  >;
  resets?: { afterYears: number; rate: number }[];
};
export type OfferResult = { ok: false; reason: string } | { ok: true; quote: RefinanceQuote };

const reject = (reason: string): OfferResult => ({ ok: false, reason });
const validRate = (n: number) => Number.isFinite(n) && n >= 0 && n <= 30;
const observed = (at: string, now: Date) => Date.parse(at) <= now.getTime();

function fields(rate: number, years = 0, next: number | null = rate) {
  return {
    newInitialRate: String(rate),
    initialPeriodYears: String(years),
    newThereafterRate: next === null ? '' : String(next),
    rateAddonBps: '0',
  };
}

// The lock is independent of the rate schedule (e.g. Maybank 3M). Reject
// missing years or tails rather than extending the introductory rate.
function startYears(stages: Offer['stages']) {
  const starts = [];
  let year = 1;
  for (const [i, stage] of stages.entries()) {
    starts.push(year);
    if (i === stages.length - 1) {
      const tail = stage.label.match(/^Year (\d+) (?:onwards|and thereafter)$/);
      if (year === 1 || (stage.label !== 'Thereafter' && Number(tail?.[1]) !== year)) return null;
    } else {
      const span = stage.label.match(/^Years? (\d+)(?:(?:–| to Year )(\d+))?$/);
      if (!span || Number(span[1]) !== year) return null;
      const end = Number(span[2] ?? span[1]);
      if (!Number.isSafeInteger(end) || end < year || end > 35) return null;
      year = end + 1;
    }
  }
  return starts;
}

export function sgRefinanceOffer(
  offer: Offer,
  principal: number,
  years: number,
  now: Date,
  fixing: SoraFixing | null = null,
  stressBps = 0,
  dbs?: DbsHdbInputs,
): OfferResult {
  if (offer.method === 'imported') return reject('Imported rate. Use a verified source.');
  if (!offer.purpose.includes('Refinance') || !['Completed', 'Any'].includes(offer.construction))
    return reject('Completed-property refinancing not confirmed.');
  if (!observed(offer.observedAt, now) || isStale(offer, now.getTime()))
    return reject('Rate outdated or unavailable.');
  const today = singaporeDay(now.getTime());
  if (offer.effectiveFrom && offer.effectiveFrom > today) return reject('Not yet effective.');
  if (
    !(principal > 0 && principal <= 100_000_000) ||
    !Number.isInteger(years) ||
    years < 1 ||
    years > 35
  )
    return reject('Check the loan amount and term.');
  if (offer.minLoan !== null && principal < offer.minLoan)
    return reject('Balance below loan minimum.');
  if (offer.maxLoanExclusive !== undefined && principal >= offer.maxLoanExclusive)
    return reject('Balance above this tier.');
  const minimum = offer.terms.match(/Minimum tenure (\d+) years\./);
  if (minimum && years < Number(minimum[1]))
    return reject('Minimum term is ' + minimum[1] + ' years.');
  if (offer.sourceId === 'dbs-hdb' || offer.id === DBS_HDB_ID) {
    if (!knownDbsHdbTerms(offer))
      return reject('Confirm the current DBS HDB age, tenure and LTV terms.');
    const check = dbsHdbLimits(principal, years, dbs);
    if (!check.ok) return reject(check.reason);
  }
  const starts = startYears(offer.stages);
  if (!starts?.length) return reject('Unsupported rate schedule.');
  const stages = offer.stages.filter((_, i) => starts[i] <= years);
  const tenors = [...new Set(stages.flatMap((s) => (s.benchmark ? [s.benchmark.tenor] : [])))];
  if (
    tenors.length &&
    fixing &&
    (isSoraStale(fixing, now.getTime()) ||
      fixing.publicationDate > today ||
      fixing.valueDate > fixing.publicationDate ||
      !Number.isFinite(stressBps) ||
      stressBps < -100 ||
      stressBps > 200)
  )
    return reject('Check the MAS fixing and stress.');
  const rates = stages.map((s) => effectiveStageRate(s, offer, fixing, stressBps));
  const first = rates[0].rate;
  if (first === null) return reject('Enable the MAS SORA illustration.');
  if (!validRate(first)) return reject('Rate outside the planner range.');
  const changes: NonNullable<RefinanceQuote['resets']> = [];
  let manualAfter = 0;
  for (let i = 1; i < rates.length; i++) {
    const rate = rates[i].rate;
    if (rate === null) {
      if (offer.kind !== 'Fixed' || i !== rates.length - 1 || changes.length)
        return reject('Enable the MAS SORA illustration.');
      manualAfter = starts[i] - 1;
    } else if (!validRate(rate)) return reject('Rate outside the planner range.');
    else if (rate !== rates[i - 1].rate || stages[i].formula !== stages[i - 1].formula)
      changes.push({ afterYears: starts[i] - 1, rate });
  }
  const note = ['Observed ' + singaporeDay(Date.parse(offer.observedAt)) + ' SGT'];
  if (offer.sourceId === 'dbs-hdb') {
    note.push('CPF-OA held constant for illustration');
    note.push(
      'Within the published age, tenure and LTV limits for this illustration. Confirm refinancing eligibility with DBS',
    );
  }
  if (manualAfter)
    note.push(
      'Your all-in assumption applies after year ' + manualAfter + ' for ' + stages.at(-1)!.formula,
    );
  else if (fixing && tenors.length) {
    note.push(
      'Illustrative MAS ' +
        tenors.map((t) => t + ' SORA ' + soraRateForTenor(fixing, t) + '%').join(' / ') +
        ' held constant from ' +
        fixing.valueDate +
        (stressBps
          ? ' with ' + (stressBps > 0 ? '+' : '') + stressBps + ' bps stress included'
          : ''),
    );
    if (rates.some((r) => r.floorApplied)) note.push('Rate floor applied');
  }
  if (tenors.length || offer.kind === 'Floating') note.push('Floating rates can change');
  const reset = changes[0];
  return {
    ok: true,
    quote: {
      id: offer.id,
      market: 'SG',
      title: offer.bank + ' · ' + offer.name,
      note: note.join('. ') + '.',
      url: evidenceFor(offer).url,
      observedAt: offer.observedAt,
      lockMonths: offer.lockYears === null ? null : offer.lockYears * 12,
      fields: manualAfter
        ? fields(first, manualAfter, null)
        : fields(first, reset?.afterYears, reset?.rate),
      ...(changes.length > 1 ? { resets: changes } : {}),
    },
  };
}

// MUFG and JHF quote inclusive bands. SMBC's lower boundary is exclusive.
function matchesTerm(term: string, years: number) {
  const inclusive = term.match(/^(\d+)~(\d+)年$/);
  if (inclusive) return years >= Number(inclusive[1]) && years <= Number(inclusive[2]);
  const exclusive = term.match(/^(\d+)年超(\d+)年以内$/);
  return !!exclusive && years > Number(exclusive[1]) && years <= Number(exclusive[2]);
}

export function jpRefinanceOffer(
  { source: selected, observation, rate }: JpComparisonItem,
  principal: number,
  years: number,
  now: Date,
  propertyPrice?: number,
): OfferResult {
  const source = JP_SOURCES.find((s) => s.id === observation.sourceId);
  if (
    !source ||
    selected.id !== observation.sourceId ||
    !observation.rates.some(
      (r) =>
        r.id === rate.id &&
        r.purpose === rate.purpose &&
        r.term === rate.term &&
        r.kind === rate.kind &&
        r.annualRate === rate.annualRate &&
        r.label === rate.label,
    )
  )
    return reject('Rate no longer matches the source.');
  if (rate.purpose !== 'Refinance') return reject('Purchase only.');
  if (
    !observed(observation.observedAt, now) ||
    observation.publicationMonth !== japanMonth(now) ||
    jpFreshness(observation, now) !== 'Observed this month'
  )
    return reject('Check the latest publication.');
  if (
    !(principal > 0 && principal <= 1_000_000_000) ||
    !Number.isInteger(years) ||
    years < 1 ||
    years > 50
  )
    return reject('Check the loan amount and term.');
  if (source.id === 'jp-mufg') {
    const term = observation.conditions.match(/借入期間 (\d+)年以上(\d+)年以内/);
    if (term && (years < Number(term[1]) || years > Number(term[2])))
      return reject('Outside the published loan term.');
    const amount = observation.conditions.match(
      /借入金額 (\d+)万円以上(\d+)億円以内\((\d+)万円単位\)/,
    );
    if (
      amount &&
      (principal < Number(amount[1]) * 10_000 ||
        principal > Number(amount[2]) * 1e8 ||
        principal % (Number(amount[3]) * 10_000) !== 0)
    )
      return reject('Check the published loan range and increment.');
  }
  const flat = source.id === 'jp-flat35';
  if (source.id === 'jp-docomo-smtb') {
    const tier = docomoRefinanceTier(observation, principal, propertyPrice);
    if (!tier.ok) return reject(tier.reason);
    if (rate.term !== tier.term)
      return reject('Outside this band. LTV ' + tier.display + ' matches ' + tier.term + '.');
  } else if (flat) {
    // JHF uses the ≤90% rate for refinancing regardless of the actual LTV.
    if (rate.kind !== 'Full-term fixed' || !rate.term.endsWith(' · LTV ≤90% rule'))
      return reject('Confirm the Flat 35 refinancing rule.');
  } else if (/LTV/i.test(rate.term)) return reject('Confirm this product’s LTV requirements.');
  const term = flat ? rate.term.replace(/ · LTV ≤90% rule$/, '') : rate.term;
  if (rate.kind === 'Full-term fixed' && !matchesTerm(term, years))
    return reject('Outside this term band.');
  const initial = rate.kind === 'Initial fixed' ? Number(rate.term.match(/^(\d+)年$/)?.[1]) : 0;
  if (rate.kind === 'Initial fixed' && (!initial || initial > years))
    return reject('Check the initial fixed term.');

  const note = [
    source.basis,
    'Published ' + observation.publicationMonth,
    'Observed ' + marketDay(new Date(observation.observedAt), 'JP') + ' JST',
  ];
  if (flat) note.push('Refinancing uses the ≤90% rate regardless of LTV');
  if (source.id === 'jp-docomo-smtb')
    note.push(
      'LTV band matched. Confirm the property price with DOCOMO. Insurance and underwriting may raise the rate at drawdown',
    );
  let applied = rate.annualRate;
  if (initial && initial < years) note.push('Your rate assumption applies after year ' + initial);
  if (rate.kind === 'Variable') note.push('Variable rate held constant for illustration');
  if (years > 35 && (source.id === 'jp-au-jibun' || source.id === 'jp-docomo-smtb')) {
    // Match the specific clauses emitted by the two source parsers. Do not
    // silently price a longer loan at the unadjusted rate if wording changes.
    const clauses =
      source.id === 'jp-au-jibun'
        ? [
            ...observation.conditions.matchAll(
              /Borrowing for 35 years and 1 month or longer adds (\d+(?:\.\d+)?) percentage points to the refinance rate\./g,
            ),
          ].map((m) => Number(m[1]))
        : [
            ...observation.conditions.matchAll(
              /Terms over (\d+) and up to (\d+) years add (\d+(?:\.\d+)?) percentage points\./g,
            ),
          ]
            .filter((m) => years > Number(m[1]) && years <= Number(m[2]))
            .map((m) => Number(m[3]));
    if (clauses.length !== 1) return reject('Confirm the long-term rate adjustment.');
    applied = Number((applied + clauses[0]).toFixed(6));
    note.push('Includes +' + clauses[0] + ' percentage points for the longer term');
  }
  if (!validRate(applied)) return reject('Rate outside the planner range.');
  return {
    ok: true,
    quote: {
      id: rate.id,
      market: 'JP',
      title: source.name + ' · ' + rate.label + ' · ' + rate.term,
      observedAt: observation.observedAt,
      note: note.join('. ') + '.',
      url: source.url,
      lockMonths: null,
      fields: initial && initial < years ? fields(applied, initial, null) : fields(applied),
    },
  };
}
