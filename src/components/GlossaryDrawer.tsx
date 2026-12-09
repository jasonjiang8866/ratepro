import { useMemo, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { filterGlossary, JP_GLOSSARY, SG_GLOSSARY } from '../lib/glossary';

const CATEGORY_LABELS: Record<'rate' | 'cost' | 'rule' | 'process', { en: string; ja: string }> = {
  rate: { en: 'Rate', ja: '金利' },
  cost: { en: 'Cost', ja: '費用' },
  rule: { en: 'Rule', ja: '制度・ルール' },
  process: { en: 'Process', ja: '手続き' },
};

export function GlossaryDrawer({
  market,
  lang = 'en',
}: {
  market: 'SG' | 'JP';
  lang?: 'en' | 'ja';
}) {
  const [query, setQuery] = useState('');
  const isJa = market === 'JP' && lang === 'ja';
  const entries = market === 'JP' ? JP_GLOSSARY : SG_GLOSSARY;
  const filtered = useMemo(() => filterGlossary(entries, query), [entries, query]);

  return (
    <section
      className="glossary-card"
      aria-label={
        market === 'JP'
          ? isJa
            ? '日本の住宅ローン用語集'
            : 'Japan mortgage glossary'
          : 'Singapore mortgage glossary'
      }
    >
      <details className="refi-details">
        <summary className="refi-summary">
          <strong>
            <span className="glossary-title-inline">
              <BookOpen size={17} aria-hidden="true" />
              {market === 'JP'
                ? isJa
                  ? '住宅ローン用語集（日英対照）'
                  : 'Japan mortgage glossary (EN / 日本語)'
                : 'Singapore mortgage glossary'}
            </span>
          </strong>
          <small>
            {market === 'JP'
              ? isJa
                ? '適用金利・店頭金利・引き下げ幅・5年/125%ルール・団信・住宅ローン控除などの基礎用語。'
                : 'Plain-English & Japanese definitions for 適用金利, 店頭金利, 引き下げ幅, 団信, Flat 35, and 5Y/125% rules.'
              : 'Plain-language guide to SORA, spread vs. all-in rate, lock-in clawback, TDSR, MSR, and BUC milestones.'}
          </small>
        </summary>

        <div className="refi-body">
          <div className="field">
            <label htmlFor={`glossary-search-${market}`}>
              {isJa ? '用語を検索' : 'Filter terms'}
            </label>
            <input
              id={`glossary-search-${market}`}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                market === 'JP'
                  ? isJa
                    ? '例：団信、125%、フラット35、短プラ…'
                    : 'Search e.g. 団信, Danshin, 125%, Flat 35, JGB…'
                  : 'Search e.g. SORA, TDSR, MSR, BUC, clawback…'
              }
            />
          </div>

          {filtered.length === 0 ? (
            <p className="field-note">
              {isJa ? '該当する用語が見つかりませんでした。' : 'No matching glossary terms found.'}
            </p>
          ) : (
            <dl className="glossary-list">
              {filtered.map((entry) => (
                <div className="glossary-item" key={entry.id}>
                  <dt>
                    <span>{isJa && entry.termJa ? entry.termJa : entry.termEn}</span>
                    <span className="glossary-tag">
                      {isJa
                        ? CATEGORY_LABELS[entry.category].ja
                        : CATEGORY_LABELS[entry.category].en}
                    </span>
                  </dt>
                  <dd>
                    <p>{isJa && entry.definitionJa ? entry.definitionJa : entry.definitionEn}</p>
                    {market === 'JP' && !isJa && entry.termJa && (
                      <small className="glossary-sub">
                        日本語: {entry.termJa}
                        {entry.exampleEn ? ` · ${entry.exampleEn}` : ''}
                      </small>
                    )}
                    {market === 'JP' && isJa && (
                      <small className="glossary-sub">
                        EN: {entry.termEn}
                        {entry.exampleJa ? ` · ${entry.exampleJa}` : ''}
                      </small>
                    )}
                    {market === 'SG' && entry.exampleEn && (
                      <small className="glossary-sub">{entry.exampleEn}</small>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </details>
    </section>
  );
}
