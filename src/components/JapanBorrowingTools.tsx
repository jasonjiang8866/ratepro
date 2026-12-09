import { useState } from 'react';
import { marketMoney } from '../lib/markets';
import {
  JAPAN_TAX_PRESETS,
  calculateJapanTaxDeduction,
  simulateJapanVariableRule,
} from '../lib/japan-calculators';
import type { JpUiLang } from './JapanBenchmarkBar';
import { Input } from './ui/input';

type Props = {
  principal: string;
  years: string;
  lang?: JpUiLang;
};

function parseNum(raw: string): number {
  if (raw.trim() === '') return Number.NaN;
  return Number(raw.replaceAll(',', ''));
}

export function JapanBorrowingTools({ principal, years, lang = 'en' }: Props) {
  const ja = lang === 'ja';
  const principalNum = parseNum(principal);
  const yearsNum = parseNum(years);

  // 5-Year / 125% Rule stress tester state
  const [varRate, setVarRate] = useState('1.445');
  const [hikeBps, setHikeBps] = useState('200');
  const [hikeYear, setHikeYear] = useState('3');

  // Tax deduction (住宅ローン控除) state
  const [presetId, setPresetId] = useState<string>(JAPAN_TAX_PRESETS[0].id);
  const [taxRate, setTaxRate] = useState('1.445');
  const [taxCeiling, setTaxCeiling] = useState('400000');

  const stress = simulateJapanVariableRule({
    principal: principalNum,
    years: yearsNum,
    initialRate: parseNum(varRate),
    hikeBps: parseNum(hikeBps),
    hikeStartYear: parseNum(hikeYear),
  });

  const preset = JAPAN_TAX_PRESETS.find((p) => p.id === presetId) ?? JAPAN_TAX_PRESETS[0];
  const taxResult = calculateJapanTaxDeduction({
    principal: principalNum,
    years: yearsNum,
    annualRate: parseNum(taxRate),
    balanceCap: preset.cap,
    deductionYears: preset.years,
    annualTaxCeiling: parseNum(taxCeiling),
  });

  return (
    <div className="jp-native-tools">
      <section
        className="watch-card refinance-planner"
        aria-label={
          ja
            ? '5年ルール・125%ルール・未払利息ストレステスト'
            : 'Japan 5-Year / 125% Rule and unpaid interest stress tester'
        }
      >
        <details className="refi-details">
          <summary className="refi-summary">
            <span className="eyebrow">
              {ja ? '変動金利ストレス · JPY' : 'VARIABLE STRESS · 5Y / 125% RULE'}
            </span>
            <strong>
              {ja ? '5年・125%ルールと未払利息テスト' : '5-Year / 125% rule & unpaid interest'}
            </strong>
            <small>
              {ja
                ? '金利急上昇時に返済額上限（125%）と未払利息が発生するか試算'
                : 'Test BOJ rate hikes against the 5-year payment freeze, 125% cap & unpaid interest (未払利息)'}
            </small>
          </summary>

          <div className="refi-body">
            <div className="refi-presets" role="group" aria-label="Japan variable hike presets">
              {([50, 100, 200, 300] as const).map((bps) => (
                <button key={bps} type="button" onClick={() => setHikeBps(String(bps))}>
                  +{bps} bps
                </button>
              ))}
            </div>

            <div className="refi-grid">
              <div>
                <label htmlFor="jp-rule-rate" className="field-label">
                  {ja ? '当初変動金利 (%)' : 'Initial variable rate (%)'}
                </label>
                <Input
                  id="jp-rule-rate"
                  type="number"
                  min="0"
                  max="20"
                  step="0.005"
                  value={varRate}
                  onChange={(e) => setVarRate(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="jp-rule-hike" className="field-label">
                  {ja ? '金利上昇幅 (bps)' : 'Rate hike shock (bps)'}
                </label>
                <Input
                  id="jp-rule-hike"
                  type="number"
                  min="0"
                  max="800"
                  step="25"
                  value={hikeBps}
                  onChange={(e) => setHikeBps(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="jp-rule-year" className="field-label">
                  {ja ? '上昇開始年 (年目)' : 'Hike starts in Year'}
                </label>
                <Input
                  id="jp-rule-year"
                  type="number"
                  min="1"
                  max="50"
                  step="1"
                  value={hikeYear}
                  onChange={(e) => setHikeYear(e.target.value)}
                />
              </div>
            </div>

            {stress ? (
              <div className="refi-results" aria-live="polite">
                <div
                  className={
                    stress.unpaidInterestTriggered
                      ? 'refi-verdict refi-verdict-negative'
                      : 'refi-verdict refi-verdict-positive'
                  }
                >
                  <span>
                    {ja
                      ? `金利 ${stress.stressedRate.toFixed(3)}% への上昇シナリオ`
                      : `Scenario: rate jumps to ${stress.stressedRate.toFixed(3)}% from Year ${hikeYear}`}
                  </span>
                  <strong>
                    {stress.unpaidInterestTriggered
                      ? ja
                        ? `未払利息が発生（最大 ${marketMoney(stress.peakUnpaidInterest, 'JP')}）`
                        : `Unpaid interest triggered (peak ${marketMoney(stress.peakUnpaidInterest, 'JP')})`
                      : ja
                        ? '未払利息は発生しません'
                        : 'No unpaid interest triggered'}
                  </strong>
                  <small>
                    {stress.maturityBalloonBalance > 100
                      ? ja
                        ? `最終返済期日に残債 ${marketMoney(stress.maturityBalloonBalance, 'JP')} の一括精算が必要になります。`
                        : `Capped payments leave an estimated ${marketMoney(stress.maturityBalloonBalance, 'JP')} balloon balance at maturity.`
                      : ja
                        ? '5年ごとの見直し（125%上限）の範囲内で完済できる試算です。'
                        : 'Loan amortises fully within the 5-year / 125% payment adjustment schedule.'}
                  </small>
                </div>

                <div
                  className="refi-table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="5-year payment schedule under 125% cap"
                >
                  <table className="refi-table">
                    <thead>
                      <tr>
                        <th scope="col">{ja ? '期間' : 'Period'}</th>
                        <th scope="col">{ja ? '毎月返済額' : 'Monthly'}</th>
                        <th scope="col">{ja ? '125%上限' : '125% cap'}</th>
                        <th scope="col">{ja ? '期末残高' : 'Balance'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stress.periods.map((row) => (
                        <tr key={row.label}>
                          <th scope="row">{row.label}</th>
                          <td data-label={ja ? '毎月返済額' : 'Monthly'}>
                            {marketMoney(row.monthlyPayment, 'JP')}
                          </td>
                          <td data-label={ja ? '125%上限' : '125% cap'}>
                            {row.cappedBy125 ? (ja ? '適用' : 'Capped') : '—'}
                          </td>
                          <td data-label={ja ? '期末残高' : 'Balance'}>
                            {marketMoney(row.endingBalance, 'JP')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="text-sm" role="alert">
                {ja
                  ? '有効な借入額・年数・金利・上昇幅を入力してください。'
                  : 'Enter a valid loan amount, tenure, rate and hike shock.'}
              </p>
            )}

            <p className="calc-footnote">
              {ja
                ? '※元利均等返済の5年ルール・125%ルールを想定した試算です。一部ネット銀行は5年・125%ルールを採用していない場合があります。'
                : 'Illustrative model for equal-payment variable loans with the 5-year / 125% rule. Some online banks (e.g. Sony Bank, SBI Shinsei) do not apply the 5-year / 125% cap.'}
            </p>
          </div>
        </details>
      </section>

      <section
        className="watch-card refinance-planner"
        aria-label={
          ja
            ? '住宅ローン控除（0.7%）実質金利シミュレーター'
            : 'Japan Housing Loan Tax Deduction (0.7%) net cost estimator'
        }
      >
        <details className="refi-details">
          <summary className="refi-summary">
            <span className="eyebrow">
              {ja ? '住宅ローン控除 · 0.7%' : 'TAX CREDIT · 住宅ローン控除 (0.7%)'}
            </span>
            <strong>
              {ja ? '住宅ローン控除後の実質負担を試算' : 'Housing loan tax deduction (0.7%)'}
            </strong>
            <small>
              {ja
                ? '年末残高の0.7%控除（10〜13年）を差し引いた実質金利の目安'
                : 'Estimate 10–13 year tax credits vs. interest paid using official balance caps'}
            </small>
          </summary>

          <div className="refi-body">
            <label htmlFor="jp-tax-preset" className="field-label">
              {ja ? '住宅区分（借入限度額・控除期間）' : 'Property tier (balance cap & duration)'}
              <select
                id="jp-tax-preset"
                className="jp-purpose"
                value={presetId}
                onChange={(e) => setPresetId(e.target.value)}
              >
                {JAPAN_TAX_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {ja ? p.labelJa : p.labelEn}
                  </option>
                ))}
              </select>
            </label>

            <div className="refi-grid">
              <div>
                <label htmlFor="jp-tax-rate" className="field-label">
                  {ja ? '適用金利 (%)' : 'Assumed loan rate (%)'}
                </label>
                <Input
                  id="jp-tax-rate"
                  type="number"
                  min="0"
                  max="20"
                  step="0.005"
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="jp-tax-ceiling" className="field-label">
                  {ja ? '年間控除上限（所得税＋住民税目安, JPY）' : 'Annual tax ceiling (JPY)'}
                </label>
                <Input
                  id="jp-tax-ceiling"
                  type="number"
                  min="0"
                  step="10000"
                  value={taxCeiling}
                  onChange={(e) => setTaxCeiling(e.target.value)}
                />
              </div>
            </div>

            {taxResult ? (
              <div className="refi-results" aria-live="polite">
                <dl className="refi-kpis">
                  <div className="refi-kpi">
                    <dt>
                      {ja
                        ? `控除総額（${taxResult.qualifyingYears}年間）`
                        : `Est. tax credits (${taxResult.qualifyingYears}y)`}
                    </dt>
                    <dd>{marketMoney(taxResult.totalTaxCredit, 'JP')}</dd>
                  </div>
                  <div className="refi-kpi">
                    <dt>{ja ? '初年度控除目安' : 'Year 1 credit'}</dt>
                    <dd>{marketMoney(taxResult.firstYearCredit, 'JP')}</dd>
                  </div>
                  <div className="refi-kpi">
                    <dt>{ja ? '同期間の支払利息' : 'Interest in window'}</dt>
                    <dd>{marketMoney(taxResult.interestDuringWindow, 'JP')}</dd>
                  </div>
                  <div className="refi-kpi">
                    <dt>{ja ? '控除後の実質金利目安' : 'Net effective rate'}</dt>
                    <dd>{taxResult.effectiveAnnualRatePct.toFixed(3)}%</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p className="text-sm" role="alert">
                {ja
                  ? '有効な借入条件を入力してください。'
                  : 'Enter valid loan amount, tenure, rate and tax ceiling.'}
              </p>
            )}

            <p className="calc-footnote">
              {ja
                ? '※床面積要件・所得上限（合計所得金額2,000万円以下）・入居時期・子育て世帯特例等の適用可否は国税庁の最新要件をご確認ください。'
                : 'Indicative only. Actual eligibility depends on floor-area rules, income cap (≤¥20M), child-rearing household tiers, resident tax cap and NTA statutory rules.'}
            </p>
          </div>
        </details>
      </section>
    </div>
  );
}
