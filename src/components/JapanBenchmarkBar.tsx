import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  JpBenchmarkSchema,
  latestShortTermMostFrequent,
  type JpBenchmark,
} from '../lib/japan-benchmarks';

export type JpUiLang = 'en' | 'ja';

function formatYmd(ymd: string, lang: JpUiLang): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(lang === 'ja' ? 'ja-JP' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function JapanBenchmarkBar({ lang = 'en' }: { lang?: JpUiLang }) {
  const [data, setData] = useState<JpBenchmark>();

  useEffect(() => {
    const controller = new AbortController();
    fetch('/data/benchmarks/v1/JP/benchmarks.json', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw) => {
        if (!raw || controller.signal.aborted) return;
        setData(JpBenchmarkSchema.parse(raw));
      })
      .catch(() => {
        /* Keep benchmark bar hidden if snapshot is unavailable. */
      });
    return () => controller.abort();
  }, []);

  if (!data) return null;

  const stMostFreq = latestShortTermMostFrequent(data);
  const { bojPrime, mofJgb } = data;
  const ja = lang === 'ja';

  return (
    <section
      className="sora-panel jp-benchmark-panel"
      aria-label={
        ja
          ? '日本銀行・財務省の公式基準金利'
          : 'Official Japan macro benchmarks (BOJ Prime & MOF JGB)'
      }
    >
      <div className="sora-header">
        <div>
          <div className="eyebrow">
            {ja ? '公式基準金利 · 日本銀行 & 財務省' : 'OFFICIAL BENCHMARKS · BOJ & MOF'}
          </div>
          <p className="sora-meta">
            {ja
              ? `短プラ基準日 ${formatYmd(bojPrime.latest.effectiveDate, 'ja')} · 国債金利基準日 ${formatYmd(mofJgb.latest.valueDate, 'ja')}`
              : `BOJ Prime effective ${formatYmd(bojPrime.latest.effectiveDate, 'en')} · MOF JGB value date ${formatYmd(mofJgb.latest.valueDate, 'en')}`}
          </p>
        </div>
        <div className="jp-benchmark-links">
          <a
            className="sora-source-link"
            href={bojPrime.source.url}
            target="_blank"
            rel="noreferrer"
          >
            {ja ? '日本銀行 プライムレート' : 'BOJ Prime Rates'}{' '}
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
          <a className="sora-source-link" href={mofJgb.source.url} target="_blank" rel="noreferrer">
            {ja ? '財務省 国債金利CSV' : 'MOF JGB CSV'}{' '}
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </div>

      <div className="sora-grid">
        <div className="sora-stat">
          <span>{ja ? '短期プライムレート（最頻値）' : 'BOJ Short-Term Prime'}</span>
          <strong>
            {stMostFreq
              ? `${stMostFreq.rate.toFixed(3)}%`
              : `${bojPrime.latest.shortTermLowest.toFixed(3)}%`}
          </strong>
          <small>
            {ja
              ? `変動金利の基準 · レンジ ${bojPrime.latest.shortTermLowest.toFixed(3)}–${bojPrime.latest.shortTermHighest.toFixed(3)}%`
              : `Variable loan anchor · range ${bojPrime.latest.shortTermLowest.toFixed(3)}–${bojPrime.latest.shortTermHighest.toFixed(3)}%`}
          </small>
        </div>
        <div className="sora-stat">
          <span>{ja ? '長期プライムレート' : 'BOJ Long-Term Prime'}</span>
          <strong>{bojPrime.latest.longTermPrime.toFixed(3)}%</strong>
          <small>{ja ? '主要銀行ベース' : 'Principal banks'}</small>
        </div>
        <div className="sora-stat">
          <span>{ja ? '新発10年国債利回り' : '10-Year JGB Yield'}</span>
          <strong>{mofJgb.latest.y10.toFixed(3)}%</strong>
          <small>{ja ? '10年固定・フラット35の指標' : '10Y Fixed & Flat 35 driver'}</small>
        </div>
        <div className="sora-stat">
          <span>{ja ? '20年 / 30年国債' : '20Y / 30Y JGB'}</span>
          <strong>
            {mofJgb.latest.y20.toFixed(2)}% / {mofJgb.latest.y30.toFixed(2)}%
          </strong>
          <small>{ja ? '超長期固定の参考指標' : 'Ultra-long fixed reference'}</small>
        </div>
      </div>

      <p className="sora-footnote">
        {ja
          ? '基準金利は個別金融機関の提示金利とは独立した公式統計です。多くの銀行の変動金利（店頭表示）は短期プライムレートに連動し、固定金利・フラット35は長期国債利回りの影響を受けます。'
          : 'Independent official statistics — never blended into bank quotes. Major banks’ standard variable schedules typically track BOJ Short-Term Prime, while 10-year fixed and Flat 35 rates respond to 10Y+ JGB yields.'}
      </p>
    </section>
  );
}
