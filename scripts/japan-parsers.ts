import { load } from 'cheerio';
import { JpObservationSchema, type JpObservation } from '../src/lib/japan-rates';
const clean = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
const compact = (s: string) => clean(s).replace(/\s/g, '');
function fail(message: string): never {
  throw new Error(`Japan source format: ${message}`);
}
const FLAT35_PRODUCTS = [
  {
    heading: '【フラット20】借入期間:20年以下',
    slug: 'flat20',
    name: 'Flat 20 (15-20y)',
    jpTitle: '【フラット20】20年以下',
    term: '15~20年',
    refinance: true,
  },
  {
    heading: '【フラット35】借入期間:21年以上35年以下',
    slug: 'flat35',
    name: 'Flat 35 (21-35y)',
    jpTitle: '【フラット35】21~35年',
    term: '21~35年',
    refinance: true,
  },
  {
    heading: '【フラット50】借入期間:36年以上50年以下',
    slug: 'flat50',
    name: 'Flat 50 (36-50y)',
    jpTitle: '【フラット50】36~50年',
    term: '36~50年',
    refinance: false,
  },
] as const;

function parseFlat35(bytes: Uint8Array, observedAt: string): JpObservation {
  const raw = new TextDecoder('euc-jp', { fatal: true }).decode(bytes);
  if (!/借換えの場合、融資率にかかわらず、融資率[9９]割以下の金利が適用されます。/.test(raw))
    fail('missing Flat 35 refinance LTV rule');
  const $ = load(raw);
  $('script,style,noscript').remove();
  const text = clean($('body').text());
  const month = (year: string, mon: string) => `${year}-${mon.padStart(2, '0')}`;
  const months = new Set<string>();
  const block = $('.itemBlockH2').first();
  const h2 = compact(block.find('h2').first().text());
  const h2Date = h2.match(
    /^新機構団信付きの【フラット35】等の借入金利水準\((20\d{2})年(\d{1,2})月\)/,
  );
  if (!h2Date) fail('missing Flat 35 heading publication month');
  months.add(month(h2Date[1], h2Date[2]));
  const intro = compact($('.itemBlock').first().text());
  const introDate = intro.match(
    /(20\d{2})年(\d{1,2})月資金受取分の新機構団信付きの【フラット35】等の借入金利です/,
  );
  if (!introDate) fail('missing Flat 35 intro publication month');
  months.add(month(introDate[1], introDate[2]));
  if (months.size !== 1) fail('conflicting Flat 35 publication months');

  type TierData = { mostFrequent: number; min: number; max: number };
  const parsed = new Map<string, { ltv90: TierData; ltv90plus: TierData }>();
  const danshin: { duet?: string; threeDiseases?: string } = {};

  block.find('table').each((_, tableEl) => {
    const table = $(tableEl);
    const header = compact(table.find('tr').first().text());
    if (header === '融資率金利の範囲最も多い金利') {
      const label = compact(table.prev('p').text());
      const product = FLAT35_PRODUCTS.find((p) => p.heading === label);
      if (!product) fail(`unknown Flat 35 table heading: ${label}`);
      if (parsed.has(product.slug)) fail(`duplicate Flat 35 table: ${product.slug}`);
      let ltv90: TierData | undefined;
      let ltv90plus: TierData | undefined;
      table.find('tr').each((__, row) => {
        if (!$(row).find('td').length) return;
        const cells = $(row)
          .children('th,td')
          .map((___, c) => compact($(c).text()))
          .get();
        if (cells.length !== 3) fail('Flat 35 cell count');
        const [ltv, rangeCell, modalCell] = cells;
        const range = rangeCell.match(/^年?(\d+(?:\.\d+)?)%[~〜～]年?(\d+(?:\.\d+)?)%$/);
        const modal = modalCell.match(/^年(\d+(?:\.\d+)?)%$/);
        if (!range || !modal) fail('ambiguous or missing Flat 35 percentage');
        const entry: TierData = {
          mostFrequent: Number(modal[1]),
          min: Number(range[1]),
          max: Number(range[2]),
        };
        if (entry.mostFrequent < entry.min || entry.mostFrequent > entry.max)
          fail('Flat 35 most-frequent rate outside published range');
        if (ltv === '9割以下') ltv90 = entry;
        else if (ltv === '9割超') ltv90plus = entry;
        else fail(`unknown Flat 35 LTV tier: ${ltv}`);
      });
      if (!ltv90 || !ltv90plus) fail(`incomplete Flat 35 LTV tiers for ${product.slug}`);
      parsed.set(product.slug, { ltv90, ltv90plus });
      return;
    }
    const rows = table
      .find('tr')
      .map((__, row) =>
        $(row)
          .children('th,td')
          .map((___, c) => compact($(c).text()))
          .get(),
      )
      .get();
    if (rows.length !== 4 || rows.some((v) => !v)) fail('unexpected Flat 35 table');
    for (let i = 0; i < rows.length; i += 2) {
      const [rider, addon] = [rows[i], rows[i + 1]];
      const pct = addon.match(/^掲載している借入金利\+(\d+(?:\.\d+)?)%$/);
      if (!pct) fail('missing Flat 35 Danshin add-on');
      if (rider === '新機構団信(デュエット(ペア連生団信))の場合') danshin.duet = `+${pct[1]}%`;
      else if (rider === '新3大疾病付機構団信の場合') danshin.threeDiseases = `+${pct[1]}%`;
      else fail(`unknown Flat 35 Danshin rider: ${rider}`);
    }
  });

  if (parsed.size !== FLAT35_PRODUCTS.length) fail('incomplete Flat 35 product tables');
  if (!danshin.duet || !danshin.threeDiseases) fail('missing Flat 35 Danshin riders');
  if (!text.includes('保証型') || !text.includes('毎月第1営業日'))
    fail('missing Flat 35 footnotes');

  const rates: JpObservation['rates'] = [];
  const rangeSummary: string[] = [];
  for (const product of FLAT35_PRODUCTS) {
    const data = parsed.get(product.slug)!;
    rangeSummary.push(
      `${product.name}: LTV <=90% ${data.ltv90.min.toFixed(3)}%-${data.ltv90.max.toFixed(3)}% (most frequent ${data.ltv90.mostFrequent.toFixed(3)}%), LTV >90% ${data.ltv90plus.min.toFixed(3)}%-${data.ltv90plus.max.toFixed(3)}% (most frequent ${data.ltv90plus.mostFrequent.toFixed(3)}%)`,
    );
    rates.push(
      {
        id: `jp-flat35-purchase-full-term-fixed-${product.slug}-ltv90`,
        purpose: 'Purchase',
        kind: 'Full-term fixed',
        term: `${product.term} · LTV ≤90%`,
        label: `${product.jpTitle} (融資率9割以下)`,
        annualRate: data.ltv90.mostFrequent,
        referenceRate: null,
      },
      {
        id: `jp-flat35-purchase-full-term-fixed-${product.slug}-ltv90plus`,
        purpose: 'Purchase',
        kind: 'Full-term fixed',
        term: `${product.term} · LTV >90%`,
        label: `${product.jpTitle} (融資率9割超)`,
        annualRate: data.ltv90plus.mostFrequent,
        referenceRate: null,
      },
    );
  }
  for (const product of FLAT35_PRODUCTS) {
    if (!product.refinance) continue;
    const data = parsed.get(product.slug)!;
    rates.push({
      id: `jp-flat35-refinance-full-term-fixed-${product.slug}-ltv90`,
      purpose: 'Refinance',
      kind: 'Full-term fixed',
      term: `${product.term} · LTV ≤90% rule`,
      label: `${product.jpTitle} (借換え・融資率9割以下金利適用)`,
      annualRate: data.ltv90.mostFrequent,
      referenceRate: null,
    });
  }

  const conditions =
    `Most-frequent rate (最も多い金利) across participating JHF lenders for Shin-Kiko Danshin loans (新機構団信付き; excludes Flat 35 guarantee-type / 保証型). ` +
    `Published lender rate ranges: ${rangeSummary.join('; ')}. ` +
    `Danshin riders: Duet pair ${danshin.duet}, 3 Major Diseases ${danshin.threeDiseases}. ` +
    `Refinance rule: LTV <=90% rate applies regardless of LTV (借換えの場合、融資率にかかわらず、融資率9割以下の金利が適用されます); Flat 50 applies to acquisition of certified Long-Term Quality Housing (長期優良住宅等). ` +
    `Updated around noon on the first business day of each month (毎月第1営業日の正午ごろ更新).`;

  return JpObservationSchema.parse({
    sourceId: 'jp-flat35',
    observedAt,
    publicationMonth: [...months][0],
    conditions,
    rates,
  });
}

export function parseJapan(
  sourceId: 'jp-mufg' | 'jp-smbc' | 'jp-flat35',
  bytes: Uint8Array,
  observedAt: string,
): JpObservation {
  if (sourceId === 'jp-flat35') return parseFlat35(bytes, observedAt);
  const $ = load(
    new TextDecoder(sourceId === 'jp-smbc' ? 'shift_jis' : 'utf-8', { fatal: true }).decode(bytes),
  );
  $('script,style,noscript').remove();
  const text = clean($('body').text());
  let purpose: 'Purchase' | 'Refinance' | undefined;
  const rates: JpObservation['rates'] = [];
  const months = new Set<string>();
  const counts = { Purchase: 0, Refinance: 0 };
  const month = (year: string, mon: string) => `${year}-${mon.padStart(2, '0')}`;
  if (sourceId === 'jp-smbc') {
    const date = text.match(/\((20\d{2})年\s*(\d{1,2})月\s*\d{1,2}日現在\)/);
    if (!date) fail('missing SMBC publication date');
    months.add(month(date[1], date[2]));
  }
  $('h2,table,img').each((_, element) => {
    const node = $(element);
    if (element.tagName === 'h2') {
      const heading = compact(node.text());
      purpose =
        sourceId === 'jp-mufg'
          ? heading === '新規お借り入れの金利'
            ? 'Purchase'
            : heading === 'お借り換えの金利'
              ? 'Refinance'
              : undefined
          : heading === 'WEB申込専用住宅ローン、WEB申込専用住み替えローン'
            ? 'Purchase'
            : heading === 'WEB申込専用借り換えローン'
              ? 'Refinance'
              : undefined;
      return;
    }
    if (!purpose) return;
    if (element.tagName === 'img' && sourceId === 'jp-mufg') {
      const date = (node.attr('alt') ?? '').match(/(20\d{2})年(\d{1,2})月にお借り入れの場合/);
      if (date) months.add(month(date[1], date[2]));
      return;
    }
    if (element.tagName !== 'table') return;
    const header = compact(node.find('tr').first().text());
    if (
      sourceId === 'jp-mufg' &&
      !/^【(ずーっと一律優遇|最初に大きな優遇|全期間固定)コース】適用金利$/.test(header)
    )
      fail('unknown MUFG table heading');
    if (sourceId === 'jp-smbc' && header !== '金利タイプご融資期間ご融資利率(保証料内枠方式)')
      fail('unknown SMBC table heading');
    let category = '';
    node.find('tr').each((__, row) => {
      const cells = $(row)
        .children('th,td')
        .map((___, c) => compact($(c).text()))
        .get();
      if (!$(row).find('td').length) return;
      let label: string, term: string, cell: string, kind: JpObservation['rates'][number]['kind'];
      if (sourceId === 'jp-mufg') {
        if (cells.length !== 2) fail('MUFG cell count');
        [label, cell] = cells;
        kind =
          label === '変動金利'
            ? 'Variable'
            : /^固定(3|10|20)年$/.test(label)
              ? 'Initial fixed'
              : /^全期間固定\d+[~〜～]\d+年$/.test(label)
                ? 'Full-term fixed'
                : fail('unknown MUFG product');
        term = kind === 'Variable' ? 'Variable' : label.replace(/全期間固定|固定/, '');
      } else {
        if (cells.length === 3) category = cells.shift()!;
        if (cells.length !== 2) fail('SMBC cell count');
        [term, cell] = cells;
        kind =
          category === '変動金利型'
            ? 'Variable'
            : category === '固定金利特約型'
              ? 'Initial fixed'
              : category === '超長期固定金利型'
                ? 'Full-term fixed'
                : fail('unknown SMBC product');
        if (kind === 'Variable' ? term !== '-' : !/^[\d年超以内ヵ月]+$/.test(term))
          fail('unknown SMBC tenor');
        label = category + (term === '-' ? '' : term);
        if (term === '-') term = 'Variable';
      }
      const value = cell.match(/^年(\d+(?:\.\d+)?)%(?:\(店頭表示金利年(\d+(?:\.\d+)?)%\))?$/);
      if (!value) fail('ambiguous or missing percentage');
      if (sourceId === 'jp-mufg' && (kind !== 'Full-term fixed') !== Boolean(value[2]))
        fail('missing reference rate');
      const key = `${kind}-${term}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/-$/, '');
      rates.push({
        id: `${sourceId}-${purpose!.toLowerCase()}-${key}`,
        purpose: purpose!,
        kind,
        term,
        label,
        annualRate: Number(value[1]),
        referenceRate: value[2] ? Number(value[2]) : null,
      });
      counts[purpose!]++;
    });
  });
  if (months.size !== 1) fail('missing or conflicting publication months');
  if (
    sourceId === 'jp-mufg'
      ? counts.Purchase !== 8 || counts.Refinance !== 8
      : counts.Purchase !== 11 || counts.Refinance !== 12
  )
    fail('incomplete rate tables');
  let conditions: string;
  if (sourceId === 'jp-mufg') {
    const start = text.indexOf('金利コースのご利用条件');
    const end = text.indexOf('住宅ローンシミュレーション', start);
    if (start < 0 || end < start) fail('missing MUFG conditions');
    conditions = text.slice(start, end).trim();
    if (!conditions.includes('日本国籍') || !conditions.includes('諸費用'))
      fail('missing eligibility / fees');
    // Include the actual post-fixed-period rules from the rate sections.
    const resets = [...text.matchAll(/当初固定期間終了後は、[^。]+。/g)].map((m) => m[0]);
    if (resets.length !== 2) fail('missing fixed-period reset terms');
    conditions = 'Purchase: ' + resets[0] + ' Refinance: ' + resets[1] + ' ' + conditions;
  } else {
    if (!text.includes('保証料内枠方式') || !text.includes('審査')) fail('missing SMBC conditions');
    conditions =
      'Standard schedule (保証料内枠方式). Individual discount plans, fees, insurance and borrower eligibility must be confirmed with SMBC. These are not discounted offers. ' +
      (text.match(/当行および当行の指定する保証会社の審査[^。]+。/)?.[0] ??
        fail('missing underwriting statement'));
  }
  return JpObservationSchema.parse({
    sourceId,
    observedAt,
    publicationMonth: [...months][0],
    conditions,
    rates,
  });
}
