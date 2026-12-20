import { LockKeyhole } from 'lucide-react';
import { LOAN_BUCKETS } from '../lib/community-bands';
import type { CommunitySummary } from '../lib/community-submissions';
import { getMarketSpec } from '../lib/market-spec';
import type { MarketCode } from '../lib/markets';

// Injected only after the build-side ledger check. No browser intake or evidence links.
declare const __COMMUNITY_QUOTES__: readonly CommunitySummary[];

const japanese: Record<string, string> = {
  Fixed: '固定金利',
  'Initial fixed': '当初固定金利',
  Variable: '変動金利',
  Purchase: '購入',
  Refinance: '借り換え',
  'New build': '新築',
  Existing: '中古',
  'Under ¥30M': '3,000万円未満',
  '¥30M–¥50M': '3,000万～5,000万円',
  '¥50M–¥100M': '5,000万～1億円',
  '¥100M+': '1億円以上',
};
const label = (value: string, ja: boolean) => (ja ? (japanese[value] ?? value) : value);

function QuoteCard({ item, ja }: { item: CommunitySummary; ja: boolean }) {
  const { quote, reviewedOn, id } = item;
  const rate = quote.ratePct + '%';
  const spread = quote.rateStructure.endsWith(' SORA spread');
  return (
    <article className="community-quote-card">
      <div className="community-quote-head">
        <strong>{quote.bank}</strong>
        <span className="glossary-tag">{item.method}</span>
      </div>
      <p className="community-rate-line">
        {spread
          ? quote.rateStructure.replace(' spread', ' + ') + rate
          : label(quote.rateStructure, ja) + ' · ' + rate}
      </p>
      <dl className="community-meta">
        <div>
          <dt>{ja ? '目的・物件' : 'Purpose / property'}</dt>
          <dd>
            {label(quote.purpose, ja)} · {label(quote.propertyType, ja)}
          </dd>
        </div>
        <div>
          <dt>{ja ? '借入額の範囲' : 'Loan band'}</dt>
          <dd>{label(quote.loanAmountBucket, ja)}</dd>
        </div>
        <div>
          <dt>{ja ? '見積月' : 'Quote month'}</dt>
          <dd>{quote.quotedMonth}</dd>
        </div>
        <div>
          <dt>{ja ? 'ロックイン期間（月）' : 'Lock-in (months)'}</dt>
          <dd>{quote.lockInMonths ?? '—'}</dd>
        </div>
      </dl>
      <small>
        {ja ? '運営者確認済み' : 'Maintainer review'} · {reviewedOn} ·{' '}
        <span className="whitespace-nowrap">{id}</span>
      </small>
    </article>
  );
}

export function CommunitySubmissionsPanel({
  market,
  lang = 'en',
}: {
  market: MarketCode;
  lang?: 'en' | 'ja';
}) {
  const spec = getMarketSpec(market);
  const ja = lang === 'ja' && market === 'JP';
  const items = __COMMUNITY_QUOTES__.filter((item) => item.quote.market === market);

  return (
    <section
      className="watch-card community-panel"
      aria-label={ja ? '日本のコミュニティ見積もり' : spec.name + ' community quotes'}
    >
      <div className="community-panel-head">
        <div>
          <div className="eyebrow">
            {market} · {ja ? '個別見積もり' : 'QUOTE-ONLY LENDERS'}
          </div>
          <h2>{ja ? 'コミュニティ見積もり' : 'Community quotes'}</h2>
        </div>
        <span className="community-closed">
          <LockKeyhole size={14} aria-hidden="true" />
          {ja ? '受付停止中' : 'Submissions closed'}
        </span>
      </div>
      <div className="community-privacy">
        <strong>
          {ja ? '非公開の受付窓口はありません。' : 'No private submission channel is available.'}
        </strong>{' '}
        {ja
          ? 'GitHub の Issue やプルリクエストに見積書、画像、PDF、リンク、個人情報を投稿しないでください。'
          : 'Never post quotes, screenshots, PDFs, links or personal details in GitHub issues or pull requests.'}
      </div>
      <div>
        {ja
          ? '個別の参考情報です。銀行の公式データ、比較、履歴には含まれません。'
          : 'Indicative only. Community quotes stay separate from official feeds, comparisons and history.'}
      </div>
      {items.length === 0 ? (
        <strong role="status">
          {ja
            ? '日本の確認済み見積もりはまだありません。'
            : 'No reviewed quotes for ' + spec.name + ' yet.'}
        </strong>
      ) : (
        <div className="community-grid">
          {items.map((item) => (
            <QuoteCard key={item.id} item={item} ja={ja} />
          ))}
        </div>
      )}
      <details>
        <summary>{ja ? '審査方法と借入額の範囲' : 'Review rules and loan bands'}</summary>
        <p>
          {ja
            ? '運営者が条件、個人情報の除外、公開への同意を確認した要約のみを掲載します。金額は範囲で、日付は月単位で表示します。'
            : 'A maintainer must confirm the terms, check privacy and verify permission to publish. Summaries use a month and a broad loan band.'}
        </p>
        <ul className="community-bands">
          {LOAN_BUCKETS[market].map((band) => (
            <li key={band}>{label(band, ja)}</li>
          ))}
        </ul>
        <p>
          {ja ? '対象金融機関' : 'Eligible lenders'} · {spec.quoteOnlyInstitutions.join(', ')}
        </p>
      </details>
    </section>
  );
}
