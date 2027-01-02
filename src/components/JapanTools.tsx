import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { editorialClient } from '../lib/content';
import { type EditorialPage, type EditorialFilter } from '../lib/editorial-data';
import { articleHref } from '../lib/markets';
import { editorialStatus } from '../lib/editorial';
import { payment } from '../lib/data';
import { defaultJapanScenario, scenarioFromJapanRate } from '../lib/japan-scenario';
import { propertyPriceYen } from '../lib/docomo-ltv';
import { DocomoLtvInputs } from './DocomoLtvInputs';
import { ScenarioCalculator } from './ScenarioCalculator';
import { RefinancePlanner, type RefinanceActions } from './RefinancePlanner';
import { jpRefinanceOffer, type OfferResult } from '../lib/refinance-offer';
import { japanComparisonItems } from '../lib/japan-comparison';
import { JapanRates, useJapanFeed } from './JapanRates';
import { JapanMonthlyDiff } from './JapanMonthlyDiff';
import { JapanBenchmarkBar } from './JapanBenchmarkBar';
import { JapanBorrowingTools } from './JapanBorrowingTools';
import { GlossaryDrawer } from './GlossaryDrawer';
import { OpenDataPanel } from './OpenDataPanel';
import { DataTransparencyPanel } from './DataTransparencyPanel';
import { CommunitySubmissionsPanel } from './CommunitySubmissionsPanel';

const JP_LANG_KEY = 'ratepro.jp.lang';

function readInitialLang(): 'en' | 'ja' {
  try {
    return window.localStorage.getItem(JP_LANG_KEY) === 'ja' ? 'ja' : 'en';
  } catch {
    return 'en';
  }
}

export function JapanTools({ tab, now }: { tab: string; now: Date }) {
  const [principal, setPrincipal] = useState('30000000');
  const [price, setPrice] = useState('');
  const [years, setYears] = useState('35');
  const [lang, setLang] = useState<'en' | 'ja'>(readInitialLang);
  const bankData = useJapanFeed(tab !== 'History');
  const calculator = useRef<HTMLElement>(null);
  const planner = useRef<RefinanceActions>(null);
  const priceYen = propertyPriceYen(price);
  function refinanceOffer(id: string): OfferResult {
    const [item] = japanComparisonItems(bankData.feed, [id], 'Refinance');
    return item
      ? jpRefinanceOffer(item, Number(principal), Number(years), now, priceYen)
      : { ok: false, reason: 'This rate is no longer available.' };
  }
  const [scenario, setScenario] = useState<
    { rate: string; note?: string } | { docomoId: string }
  >();
  // Keep only the product ID for a tiered refinance. The payment calculator
  // revalidates it on edits until the user types a manual assumption.
  function paymentScenario() {
    if (!scenario) return defaultJapanScenario(bankData.feed, now);
    if ('rate' in scenario) return scenario;
    const linked = refinanceOffer(scenario.docomoId);
    if (!linked.ok)
      return {
        rate: '',
        note: 'DOCOMO refinance · ' + linked.reason + ' Select a matching rate or enter your own.',
      };
    return {
      rate: Number(linked.quote.fields.newInitialRate).toFixed(3),
      note: linked.quote.title + ' · Refinance · ' + linked.quote.note,
    };
  }
  const { rate, note } = paymentScenario();
  const docomoInputs = (
    <DocomoLtvInputs
      principal={principal}
      price={price}
      setPrincipal={setPrincipal}
      setPrice={setPrice}
    />
  );

  const selectLang = (next: 'en' | 'ja') => {
    setLang(next);
    try {
      window.localStorage.setItem(JP_LANG_KEY, next);
    } catch {
      // Ignore storage errors in private browsing contexts.
    }
  };

  const langToggle = (
    <div className="jp-lang-toggle" role="group" aria-label="Japan page language">
      <button type="button" aria-pressed={lang === 'en'} onClick={() => selectLang('en')}>
        EN
      </button>
      <button type="button" aria-pressed={lang === 'ja'} onClick={() => selectLang('ja')}>
        日本語
      </button>
    </div>
  );
  const valid =
    principal.trim() !== '' &&
    rate.trim() !== '' &&
    years.trim() !== '' &&
    [principal, rate, years].every((v) => Number.isFinite(Number(v))) &&
    Number(principal) > 0 &&
    Number(principal) <= 1000000000 &&
    Number(years) >= 1 &&
    Number(years) <= 50 &&
    Number(rate) >= 0 &&
    Number(rate) <= 30;
  const monthly = valid ? payment(Number(principal), Number(rate), Number(years)) : null;
  if (tab === 'Sources') {
    return (
      <section className="jp-tools" lang={lang}>
        <div className="jp-top-row">
          <div className="eyebrow">
            {lang === 'ja' ? '日本 · 公式公表データ' : 'JAPAN · OFFICIAL PUBLICATIONS'}
          </div>
          {langToggle}
        </div>
        <h1>{lang === 'ja' ? '日本の公式データ出典を確認する' : 'Follow Japan’s sources.'}</h1>
        <p className="reader-deck">
          {lang === 'ja'
            ? '各金融機関・日本銀行・財務省の一次公表資料と取得時刻をそのまま記録しています。'
            : 'Original Japanese publications, with dated English reading notes.'}
        </p>
        <p className="market-coverage">
          {lang === 'ja'
            ? '銀行金利・日銀/財務省指標・解説記事はそれぞれ独立したタイムスタンプで管理しています。日本市場のJPYデータのみを含みます。'
            : 'Automated bank observations and editorial evidence have separate timestamps. Japan uses its own JPY snapshot; no Singapore observations are included.'}
        </p>
        <JapanBenchmarkBar lang={lang} />
        <JapanRates now={now} {...bankData} sourcesOnly />
        <CommunitySubmissionsPanel market="JP" lang={lang} />
        <DataTransparencyPanel market="JP" />
        <OpenDataPanel market="JP" />
        <h2>{lang === 'ja' ? '解説・検証記事' : 'Editorial evidence'}</h2>
        <EditorialLinks category="all" now={now} />
      </section>
    );
  }
  if (tab === 'History')
    return (
      <section className="jp-tools" lang={lang}>
        <div className="jp-top-row">
          <div className="eyebrow">
            {lang === 'ja' ? '日本 · 金利推移と毎月1日改定' : 'JAPAN · RATE HISTORY'}
          </div>
          {langToggle}
        </div>
        <JapanMonthlyDiff mode="full" />
      </section>
    );
  return (
    <section className="jp-tools" lang={lang}>
      <div className="jp-top-row">
        <div className="eyebrow">JAPAN / 日本 · JPY</div>
        {langToggle}
      </div>
      <h1>
        {lang === 'ja' ? (
          <>
            日本の<em>住宅ローン金利を比較する</em>
          </>
        ) : (
          <>
            Compare <em>Japan’s home loans.</em>
          </>
        )}
      </h1>
      <p className="market-coverage">
        {lang === 'ja' ? (
          <>
            <strong>リサーチ版。</strong>
            主要銀行・フラット35の公表金利と日銀・財務省の公式基準指標を収録しています。適用条件・審査基準は各金融機関でご確認ください。
          </>
        ) : (
          <>
            <strong>Research edition.</strong> Selected official rates. Confirm terms and
            eligibility with the lender.
          </>
        )}
      </p>
      <div className="jp-layout">
        <div className="jp-sidebar">
          <ScenarioCalculator
            market="JP"
            sectionRef={calculator}
            principal={principal}
            years={years}
            rate={rate}
            rateNote={note}
            monthly={monthly}
            setPrincipal={setPrincipal}
            setYears={setYears}
            setRate={(value) => setScenario({ rate: value })}
          />
          <RefinancePlanner
            ref={planner}
            resolveOffer={refinanceOffer}
            offerInputs={(id) => (id.startsWith('jp-docomo-smtb-') ? docomoInputs : null)}
            market="JP"
            principal={principal}
            years={years}
          />
          <JapanBorrowingTools principal={principal} years={years} lang={lang} />
        </div>
        <div className="jp-rate-list">
          <JapanBenchmarkBar lang={lang} />
          <JapanRates
            now={now}
            {...bankData}
            resolveOffer={refinanceOffer}
            docomoInputs={docomoInputs}
            onRefinance={(quote) => planner.current?.select(quote)}
            onUseRate={(item) => {
              setScenario(
                item.source.id === 'jp-docomo-smtb' && item.rate.purpose === 'Refinance'
                  ? { docomoId: item.rate.id }
                  : scenarioFromJapanRate(item),
              );
              calculator.current?.focus({ preventScroll: true });
              calculator.current?.scrollIntoView({ block: 'start' });
            }}
          />
          <JapanMonthlyDiff mode="bulletin" />
          <GlossaryDrawer market="JP" lang={lang} />
          <h2>{lang === 'ja' ? '商品・金利の詳細観察' : 'Reviewed package observations'}</h2>
          <EditorialLinks category="package" now={now} />
          <div className="jp-reading">
            <h2>{lang === 'ja' ? '選ぶ前の基礎知識' : 'Before you choose'}</h2>
            <EditorialLinks category="guide" now={now} />
          </div>
        </div>
      </div>
    </section>
  );
}

function EditorialLinks({ category, now }: { category: EditorialFilter; now: Date }) {
  const [number, setNumber] = useState(1),
    [retry, setRetry] = useState(0);
  const [page, setPage] = useState<EditorialPage>(),
    [error, setError] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    setPage(undefined);
    setError(false);
    editorialClient
      .page('JP', category, number, c.signal)
      .then((p) => {
        if (!c.signal.aborted) setPage(p);
      })
      .catch(() => {
        if (!c.signal.aborted) setError(true);
      });
    return () => c.abort();
  }, [category, number, retry]);
  if (error)
    return (
      <p role="alert">
        Editorial evidence is unavailable.{' '}
        <button
          onClick={() => {
            editorialClient.clear();
            setRetry((r) => r + 1);
          }}
        >
          Retry content
        </button>
      </p>
    );
  if (!page) return <p role="status">Loading editorial evidence…</p>;
  return (
    <div className="jp-editorial-links">
      {page.items.map((a) => (
        <article className="watch-card" key={a.slug}>
          <span className="story-status">
            {a.supersededBy ? 'Superseded report' : editorialStatus(a, now)}
          </span>
          <h3>
            <a href={articleHref(a)}>{a.title}</a>
          </h3>
          <p>{a.summary}</p>
          <a className="text-link" href={articleHref(a)}>
            Read terms & evidence <ArrowRight size={16} />
          </a>
        </article>
      ))}
      {!page.total && <p>No reviewed reports in this category yet.</p>}
      <nav className="journal-pagination" aria-label={`${category} report pages`}>
        <button disabled={page.page === 1} onClick={() => setNumber((n) => n - 1)}>
          Previous page
        </button>
        <span>
          Page {page.page} of {Math.max(1, Math.ceil(page.total / 20))}
        </span>
        <button disabled={page.page * 20 >= page.total} onClick={() => setNumber((n) => n + 1)}>
          Next page
        </button>
      </nav>
    </div>
  );
}
