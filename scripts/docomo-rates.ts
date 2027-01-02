import { load, type CheerioAPI } from 'cheerio';
import { z } from 'zod';
import { JpObservationSchema, type JpObservation } from '../src/lib/japan-rates';
import { marketDay } from '../src/lib/markets';

// These are the three public assets loaded by the consultation rate page itself.
const assets = {
  applied: '/contents/data/csv/kinri_hl_real.js?callback=callbackHLReal',
  reference: '/contents/data/csv/kinri_hl_kijyun.js?callback=callbackHLKijyun',
  date: '/contents/data/js/text.js',
};
const columns = z.array(z.number().finite().nullable());
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
function invalid(message: string): never {
  throw Error('DOCOMO SMTB rate schedule: ' + message);
}

function callbackData(bytes: Uint8Array, callback: string): unknown {
  const literal = decode(bytes)
    .trim()
    .match(new RegExp('^' + callback + '\\s*\\(\\s*(\\{[\\s\\S]*\\})\\s*\\)\\s*;?$'))?.[1];
  if (!literal) invalid('unexpected data callback');
  // Unused columns in the bank's numeric arrays are empty JS slots. Preserve their
  // indexes as null, then parse as JSON without executing downloaded JavaScript.
  return JSON.parse(
    literal.replace(/\[([\s\d.,-]*)\]/g, (_, fields: string) => {
      if (!fields.trim()) return '[]';
      const cells = fields.split(',').map((field) => field.trim());
      if (cells.at(-1) === '') cells.pop();
      return '[' + cells.map((field) => field || 'null').join(',') + ']';
    }),
  );
}

function publicationMonth(bytes: Uint8Array, at: string) {
  const text = decode(bytes);
  const dates = [
    ...text.matchAll(
      /^\s*\$\("\.hlkinriyymmdd"\)\.text\("(20\d\d)年(\d{1,2})月(\d{1,2})日"\);\s*$/gm,
    ),
  ];
  const months = [
    ...text.matchAll(/^\s*\$\("\.hlkinriyymm"\)\.text\("(20\d\d)年(\d{1,2})月"\);\s*$/gm),
  ];
  if (dates.length !== 1 || months.length !== 1) invalid('missing or ambiguous publication date');
  const [, year, month, day] = dates[0];
  const date = z.iso.date().parse([year, month.padStart(2, '0'), day.padStart(2, '0')].join('-'));
  if (
    year !== months[0][1] ||
    Number(month) !== Number(months[0][2]) ||
    date > marketDay(new Date(at), 'JP')
  )
    invalid('conflicting or future publication date');
  return date.slice(0, 7);
}

// From January 2027 the consultation page binds only the two endpoints to
// callbacks. Each purpose has its own table of percentage-point surcharges.
function surchargeTiers(
  $: CheerioAPI,
  sectionId: string,
  purchase: boolean,
  applied: (key: string) => number,
) {
  const section = $(sectionId);
  const key = purchase ? 'float' : 'floatRe';
  const verb = purchase ? 'お借入れ' : 'お借換え';
  const cards = section.find('.hl-rate > .hl-rate_item');
  const references = section.find('.hl-rate_text');
  const bindings = (container: typeof section) =>
    container
      .find('span')
      .map((_, el) => $(el).attr('class') ?? '')
      .get()
      .flatMap((classes) => classes.split(/\s+/).filter((c) => /^hl(?:Real|Kijyun)_/.test(c)))
      .join(' ');
  if (
    section.find('.hl-comparison').length ||
    section.find('.hl-rate').length !== 1 ||
    cards.length !== 2 ||
    compact(cards.eq(0).children('.hl-rate_title').text()) !==
      '物件価格の80%以下で' + verb + 'の場合' ||
    compact(cards.eq(1).children('.hl-rate_title').text()) !==
      '物件価格100%超で' + verb + 'の場合' ||
    bindings(cards.eq(0).children('.hl-rate_num')) !== 'hlReal_full_' + key + 'Cp_1' ||
    bindings(cards.eq(1).children('.hl-rate_num')) !== 'hlReal_full_' + key + '_1' ||
    references.length !== 2 ||
    bindings(references.eq(0)) !== 'hlKijyun_float_1' ||
    bindings(references.eq(1)) !== 'hlReal_full_' + key + 'Cp_2 hlReal_full_' + key + '_2'
  )
    invalid('inconsistent LTV endpoints or discounts');

  const plan = section
    .find('h3')
    .filter((_, el) => compact($(el).text()) === '通期引下げプラン')
    .closest('section');
  const variable = plan
    .find('tbody tr')
    .filter((_, el) => compact($(el).children('th').text()) === '変動金利');
  const cells = variable.children('td');
  if (
    plan.length !== 1 ||
    variable.length !== 1 ||
    bindings(cells.eq(0)) !== 'hlReal_full_' + key + 'Cp_1' ||
    bindings(cells.eq(1)) !== 'hlKijyun_float_1' ||
    bindings(cells.eq(2)) !== 'hlReal_full_' + key + 'Cp_2' ||
    !compact(plan.find('.hl-list_text').text()).includes('最下限金利')
  )
    invalid('missing or ambiguous full-period variable schedule');

  const table = section
    .find('table')
    .filter((_, el) => compact($(el).find('thead').text()) === 'お借入金額の割合上乗せ金利');
  const rows = table.children('tbody').children('tr');
  const tiers = [
    [0, 80, '80%以下'],
    [80, 90, '80%超~90%以下'],
    [90, 100, '90%超~100%以下'],
    [100, Infinity, '100%超'],
  ] as const;
  if (
    compact(section.find('.hl-text_item').text()) !==
      '物件価格の80%以下でお借入れの場合の適用金利を基準に、お借入金額の割合に応じて以下の金利を上乗せします。' ||
    table.length !== 1 ||
    rows.length !== tiers.length
  )
    invalid('missing or ambiguous LTV surcharge table');

  const floor = applied(key + 'Cp');
  const ceiling = applied(key);
  let previous = -1;
  return tiers.map(([lower, upper, label], i) => {
    const cols = rows.eq(i).children();
    if (cols.length !== 2 || compact(cols.eq(0).text()).replace('〜', '~') !== label)
      invalid('unexpected LTV tier');
    const charge = compact(cols.eq(1).text());
    if (!i && charge !== 'なし') invalid('unexpected floor surcharge');
    const points = !i ? 0 : Number(charge.match(/^年(\d+(?:\.\d{1,3})?)%$/)?.[1]);
    if (!Number.isFinite(points) || points <= previous) invalid('invalid LTV surcharge');
    previous = points;
    const rate = floor + points / 100;
    if (upper === Infinity && Math.abs(rate - ceiling) > 1e-9)
      invalid('LTV surcharges disagree with published endpoint');
    return { lower, upper, label, rate };
  });
}

export async function collectDocomoRates(
  html: Uint8Array,
  observedAt: string,
  read: (url: string) => Promise<Uint8Array>,
): Promise<JpObservation> {
  const $ = load(decode(html));
  if (!compact($('title').text()).includes('金利|対面相談コース|'))
    invalid('wrong application channel');
  for (const path of Object.values(assets)) {
    if ($('script[src]').filter((_, el) => $(el).attr('src') === path).length !== 1)
      invalid('missing or ambiguous rate-page asset');
  }
  const readAsset = (path: string) => read(new URL(path, 'https://www.netbk.co.jp').href);
  const [applied, reference, date] = await Promise.all([
    readAsset(assets.applied),
    readAsset(assets.reference),
    readAsset(assets.date),
  ]);
  const { full } = z
    .object({ full: z.record(z.string(), columns) })
    .parse(callbackData(applied, 'callbackHLReal'));
  const {
    float: [base],
  } = z
    .object({ float: z.tuple([z.number().positive()]) })
    .parse(callbackData(reference, 'callbackHLKijyun'));
  const month = publicationMonth(date, observedAt);
  const revised = month >= '2027-01';
  const rates: JpObservation['rates'] = [];
  const qualifications: string[] = [];
  const usedKeys = new Set<string>();
  const percent = (fraction: number) => Math.round(fraction * 100000) / 1000;

  const appliedRate = (key: string) => {
    if (usedKeys.has(key)) invalid('duplicated applied-rate field');
    usedKeys.add(key);
    const [rate, discount] = full[key] ?? [];
    if (
      typeof rate !== 'number' ||
      typeof discount !== 'number' ||
      discount > 0 ||
      Math.abs(base + discount - rate) > 1e-9
    )
      invalid('missing or inconsistent applied rate, benchmark or discount');
    return rate;
  };

  for (const [purpose, sectionId, heading, verb] of [
    ['Purchase', '#anc01', '新規お借入れ', 'お借入れ'],
    ['Refinance', '#anc02', 'お借換え', 'お借換'],
  ] as const) {
    const section = $(sectionId);
    if (section.length !== 1 || compact(section.find('h2 .hl-heading_main-em').text()) !== heading)
      invalid('wrong borrowing purpose');
    const stamps = section
      .find('.hl-list_text .hlkinriyymmdd')
      .filter((_, el) => compact($(el).parent().text()).endsWith('現在の適用金利'));
    if (stamps.length !== 1) invalid('missing schedule date binding');
    let tiers;
    if (revised) {
      tiers = surchargeTiers($, sectionId, purpose === 'Purchase', appliedRate);
    } else {
      const group = section
        .find('.hl-comparison')
        .filter((_, el) =>
          compact($(el).children('.hl-comparison_title-sub').text()).endsWith(
            '「通期引下げプラン」変動金利',
          ),
        );
      if (group.length !== 1) invalid('missing or ambiguous full-period variable schedule');

      let previousUpper = 0;
      tiers = group
        .children('.hl-comparison_unit')
        .get()
        .map((el) => {
          const card = $(el);
          const label = compact(card.children('.hl-comparison_title').text());
          const tier = label.match(
            /^物件価格の(?:(\d+)%超)?(?:(\d+)%以下)?で(お借入れ|お借換)の場合$/,
          );
          if (!tier || (!tier[1] && !tier[2]) || tier[3] !== verb)
            invalid('unrecognized LTV tier or purpose');
          const lower = Number(tier[1] ?? 0);
          const upper = tier[2] ? Number(tier[2]) : Infinity;
          if (lower !== previousUpper || lower >= upper) invalid('overlapping or missing LTV tier');
          previousUpper = upper;
          const binding = card
            .find('.hl-rate_num span')
            .map((__, span) => $(span).attr('class') ?? '')
            .get()
            .join(' ');
          const fields = [...binding.matchAll(/\bhlReal_full_(float\w*)_1\b/g)];
          if (fields.length !== 1) invalid('ambiguous applied-rate field');
          const key = fields[0][1];
          const refs = card.find('.hl-rate_text span');
          if (
            key.startsWith('floatRe') !== (purpose === 'Refinance') ||
            refs.length !== 2 ||
            !refs.eq(0).hasClass('hlKijyun_float_1') ||
            !refs.eq(1).hasClass('hlReal_full_' + key + '_2')
          )
            invalid('inconsistent rate, reference or discount binding');
          return {
            lower,
            upper,
            label: label.slice('物件価格の'.length, label.indexOf('で')),
            rate: appliedRate(key),
          };
        });
      if (previousUpper !== Infinity) invalid('incomplete LTV coverage');
    }
    for (const { lower, upper, label, rate } of tiers) {
      const slug = !lower
        ? 'ltv' + upper
        : upper === Infinity
          ? 'ltv-over' + lower
          : 'ltv' + lower + '-' + upper;
      const term = !lower
        ? 'LTV ≤' + upper + '%'
        : upper === Infinity
          ? 'LTV >' + lower + '%'
          : lower + '% < LTV ≤' + upper + '%';
      rates.push({
        id: 'jp-docomo-smtb-' + purpose.toLowerCase() + '-variable-' + slug,
        purpose,
        kind: 'Variable',
        term,
        label: '変動金利（通期引下げ・' + label + '）',
        annualRate: percent(rate),
        referenceRate: percent(base),
      });
    }
    const terms = compact(section.find('.hl-list_text').text());
    const insurance = terms.match(
      /住宅ローン金利に年(\d+(?:\.\d+)?)%[~〜](\d+(?:\.\d+)?)%が上乗せ/,
    );
    const screening = terms.match(
      /審査結果によっては、表示金利に年(\d+(?:\.\d+)?)%[~〜](\d+(?:\.\d+)?)%上乗せ/,
    );
    if (
      !terms.includes('最下限金利') ||
      !terms.includes('お借入日(お借入実行日)の金利が適用') ||
      !insurance ||
      !screening
    )
      invalid('missing minimum-rate or eligibility terms');
    qualifications.push(
      `Optional insurance adds ${insurance[1]}–${insurance[2]} percentage points depending on cover. ` +
        `Underwriting may add ${screening[1]}–${screening[2]} points.`,
    );
  }
  const termRows = $('#kinri_topup table tbody tr');
  let termBoundary = 35;
  const termPremiums = termRows
    .map((_, row) => {
      const band = compact($(row).children('th').text()).match(/^(\d+)年超[~〜](\d+)年以内$/);
      const premium = compact($(row).children('td').text()).match(/^年(\d+(?:\.\d+)?)%$/);
      if (!band || !premium || Number(band[1]) !== termBoundary || Number(band[2]) <= termBoundary)
        invalid('unrecognized longer-term surcharge');
      termBoundary = Number(band[2]);
      return `Terms over ${band[1]} and up to ${band[2]} years add ${premium[1]} percentage points.`;
    })
    .get();
  if (termBoundary !== 50) invalid('incomplete longer-term surcharges');
  const qualification =
    qualifications[0] === qualifications[1]
      ? qualifications[0]
      : 'For purchase, ' + qualifications[0] + ' For refinance, ' + qualifications[1];
  return JpObservationSchema.parse({
    sourceId: 'jp-docomo-smtb',
    observedAt,
    publicationMonth: month,
    rates,
    conditions: [
      'Minimum variable rates under the full-period discount plan, through a participating bank agent. The rate at drawdown depends on the loan as a share of the property price.',
      ...(revised
        ? ['The middle LTV bands include the published surcharges on the rate for LTV up to 80%.']
        : []),
      qualification,
      ...termPremiums,
    ].join(' '),
  });
}
