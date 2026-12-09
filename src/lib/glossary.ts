export interface GlossaryEntry {
  id: string;
  termEn: string;
  termJa?: string;
  category: 'rate' | 'cost' | 'rule' | 'process';
  definitionEn: string;
  definitionJa?: string;
  exampleEn?: string;
  exampleJa?: string;
}

export const SG_GLOSSARY: readonly GlossaryEntry[] = [
  {
    id: 'sora',
    termEn: 'SORA (1M / 3M Compounded)',
    category: 'rate',
    definitionEn:
      'Singapore Overnight Rate Average published by MAS. Floating mortgages quote a bank spread on top of 1-Month or 3-Month Compounded SORA; 1M resets faster while 3M smooths short-term moves.',
    exampleEn: 'If 3M SORA is 1.50% and the spread is +0.65%, the illustrative rate is 2.15%.',
  },
  {
    id: 'spread',
    termEn: 'Spread vs. All-in Rate',
    category: 'rate',
    definitionEn:
      'The spread is the fixed bank margin added to a reference index (such as 3M SORA). A spread alone is not an all-in interest rate until combined with a live benchmark fixing.',
    exampleEn: 'RatePro stores published spreads separately from MAS SORA fixings.',
  },
  {
    id: 'lock-in',
    termEn: 'Lock-in Period & Subsidy Clawback',
    category: 'cost',
    definitionEn:
      'A commitment period (often 2–3 years) where early full redemption triggers a penalty (typically 1.5%). Legal or valuation subsidies may carry a separate 3-year clawback even after a 2-year lock-in ends.',
  },
  {
    id: 'reprice-vs-refi',
    termEn: 'Repricing vs. Refinancing',
    category: 'process',
    definitionEn:
      'Repricing switches packages with your existing bank (usually lower admin fee, faster, no fresh conveyancing). Refinancing moves the loan to a new bank (involves legal/valuation fees, often offset by cash rebates or subsidies).',
  },
  {
    id: 'tdsr',
    termEn: 'TDSR (55% Total Debt Servicing Ratio)',
    category: 'rule',
    definitionEn:
      'MAS macroprudential cap limiting total monthly debt obligations (mortgage plus car, student, credit card, and personal loans) to 55% of gross monthly income, tested at a stress-test interest floor of at least 4.0% p.a. for residential loans.',
  },
  {
    id: 'msr',
    termEn: 'MSR (30% Mortgage Servicing Ratio)',
    category: 'rule',
    definitionEn:
      'Additional MAS cap for HDB flats and Executive Condominiums (ECs) bought directly from developers, limiting gross monthly mortgage payments to 30% of gross monthly income.',
  },
  {
    id: 'buc-top-csc',
    termEn: 'BUC / Progressive Payment (TOP & CSC)',
    category: 'process',
    definitionEn:
      'Building Under Construction (BUC) loans disburse in milestones under the Normal Payment Scheme (Foundation → Reinforced Concrete → Brickwall → Roofing → TOP → CSC). Monthly payments rise as each tranche is drawn.',
  },
  {
    id: 'fhr-board',
    termEn: 'FHR & Board Rates',
    category: 'rate',
    definitionEn:
      'Bank-administered reference rates such as DBS Fixed Deposit Home Rate (FHR) or internal Mortgage Board Rates. Unlike MAS SORA, the lender sets and revises these rates at its own discretion with notice.',
  },
];

export const JP_GLOSSARY: readonly GlossaryEntry[] = [
  {
    id: 'hendo',
    termEn: 'Variable Rate (変動金利)',
    termJa: '変動金利（へんどうきんり）',
    category: 'rate',
    definitionEn:
      'Floating rate usually linked to each bank’s Short-Term Prime Rate (短期プライムレート) and reviewed twice a year (April and October). Lowest headline rate, but carries rate-rise risk.',
    definitionJa:
      '多くの銀行で短期プライムレート等に連動し、原則年2回（4月・10月）見直される金利タイプです。当初の適用金利は低めですが、金利上昇リスクがあります。',
  },
  {
    id: 'tekiyo-vs-tento',
    termEn: 'Applied Rate vs. Standard Base Rate (適用金利 / 店頭表示金利)',
    termJa: '適用金利・店頭表示金利（基準金利）',
    category: 'rate',
    definitionEn:
      'Japanese banks publish a high standard base rate (店頭表示金利 / 基準金利) and subtract a contract discount (引き下げ幅) to arrive at the borrower’s actual applied rate (適用金利).',
    definitionJa:
      '銀行が掲げる「店頭表示金利（基準金利）」から、契約条件に応じた「引き下げ幅」を差し引いたものが、実際に返済計算へ使われる「適用金利」です。',
    exampleEn: 'Standard 3.125% − Discount 2.250% = Applied 0.875%.',
    exampleJa: '例：店頭金利 3.125% − 引き下げ幅 2.250% ＝ 適用金利 0.875%。',
  },
  {
    id: 'hikisage',
    termEn: 'Discount Margin — Full-Term vs. Initial-Period (全期間 / 当初引き下げ)',
    termJa: '引き下げ幅（全期間引下げ型・当初期間引下げ型）',
    category: 'rate',
    definitionEn:
      'Initial-period plans give a larger discount during the first 3–10 years, then step down to a smaller discount afterward—causing a payment jump even if base rates stay flat. Full-term plans keep the same discount until maturity.',
    definitionJa:
      '「当初期間引下げ型」は最初の固定期間だけ大きく割り引き、期間終了後に割引幅が縮小します。「全期間引下げ型」は完済まで同じ引き下げ幅が続きます。',
  },
  {
    id: 'five-year-125',
    termEn: '5-Year Rule, 125% Cap & Unpaid Interest (5年・125%ルール / 未払利息)',
    termJa: '5年ルール・125%ルール・未払利息',
    category: 'rule',
    definitionEn:
      'On equal-principal-and-interest (元利均等) variable loans at many banks, monthly instalments only reset every 5 years and cannot jump by more than 25% per reset. If rates spike sharply, unpaid interest (未払利息) accrues and can become due at maturity.',
    definitionJa:
      '元利均等返済の変動金利では、返済額の見直しを5年ごと・増額上限を直前の125%までとする銀行が多くあります。急激な金利上昇時は利息が返済額を上回り「未払利息」が発生する場合があります。',
  },
  {
    id: 'danshin',
    termEn: 'Danshin Credit Life Insurance (団体信用生命保険 / 団信)',
    termJa: '団体信用生命保険（団信）',
    category: 'cost',
    definitionEn:
      'Group credit life insurance that pays off the remaining mortgage balance if the borrower passes away or suffers severe disability. Basic Danshin is usually bundled into bank rates; cancer or 3-/8-disease riders typically add +0.1% to +0.3%.',
    definitionJa:
      '契約者に万一のことがあった場合に住宅ローン残高が弁済される保険です。一般団信は金利込みが一般的ですが、がん団信・三大疾病特約などは+0.1%〜+0.3%程度上乗せされます。',
  },
  {
    id: 'flat35',
    termEn: 'Flat 35 (フラット35)',
    termJa: 'フラット35（住宅金融支援機構）',
    category: 'rate',
    definitionEn:
      'Long-term fixed-rate mortgage backed by Japan Housing Finance Agency (JHF). Rates stay fixed for up to 35 years and differ by loan-to-value tier (≤90% vs >90%) and energy/seismic quality discounts (Flat 35S).',
    definitionJa:
      '住宅金融支援機構と民間金融機関が提携する全期間固定金利の住宅ローンです。融資率（9割以下／9割超）や省エネ性能（フラット35S）で適用金利が変わります。',
  },
  {
    id: 'jimu-vs-hosho',
    termEn: 'Upfront Admin Fee vs. Guarantee-Fee Rate Add-on (事務手数料型 / 保証料内枠)',
    termJa: '融資事務手数料型 vs 保証料内枠方式',
    category: 'cost',
    definitionEn:
      'Most online and megabank plans charge ~2.2% (tax-incl.) upfront admin fee (事務手数料). Traditional guarantee-fee add-on plans (保証料内枠) waive the large cash upfront fee in exchange for +0.2% p.a. on the interest rate.',
    definitionJa:
      '借入額の2.2%（税込）を最初に支払う「事務手数料型」と、初期費用を抑える代わりに金利へ年+0.2%程度上乗せする「保証料内枠方式」があります。保有年数で総コストが変わります。',
  },
  {
    id: 'tax-credit',
    termEn: 'Housing Loan Tax Deduction (住宅ローン控除)',
    termJa: '住宅ローン控除（住宅借入金等特別控除）',
    category: 'rule',
    definitionEn:
      'Annual income and resident tax credit equal to 0.7% of year-end loan balance (up to statutory balance caps by housing performance tier) for 13 years on eligible new homes or 10 years on existing homes.',
    definitionJa:
      '年末ローン残高の0.7%を所得税・住民税から控除できる制度です。省エネ基準など住宅区分ごとの借入限度額と、新築最大13年・中古10年などの期間上限があります。',
  },
  {
    id: 'short-prime',
    termEn: 'Short-Term Prime Rate (短期プライムレート)',
    termJa: '短期プライムレート（短プラ）',
    category: 'rate',
    definitionEn:
      'Benchmark lending rate for prime corporate borrowers tracked by the Bank of Japan. Most Japanese banks link variable mortgage base rates to their Short-Term Prime Rate following BOJ policy rate hikes.',
    definitionJa:
      '銀行が最優良企業向けに貸し出す短期金利で、日本銀行が最頻値等を公表しています。日銀の政策金利引き上げ後、多くの銀行で変動金利の基準連動指標となります。',
  },
  {
    id: 'jgb-10y',
    termEn: '10-Year JGB Yield (新発10年国債利回り)',
    termJa: '10年国債利回り（長期金利）',
    category: 'rate',
    definitionEn:
      'Ministry of Finance benchmark yield for 10-year Japanese Government Bonds. Long-term fixed mortgage rates (10Y fixed and Flat 35) closely track 10Y–20Y JGB movements on the 1st of each month.',
    definitionJa:
      '財務省が毎営業日公表する10年物国債の金利です。10年固定やフラット35など固定型住宅ローンの毎月1日の改定動向を読む代表的な指標です。',
  },
];

export function filterGlossary(entries: readonly GlossaryEntry[], query: string): GlossaryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...entries];
  return entries.filter((entry) => {
    const haystack = [
      entry.termEn,
      entry.termJa ?? '',
      entry.definitionEn,
      entry.definitionJa ?? '',
      entry.exampleEn ?? '',
      entry.exampleJa ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}
