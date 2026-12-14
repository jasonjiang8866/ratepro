import { useState } from 'react';
import { marketMoney } from '../lib/markets';
import { calculateSgBucSchedule, calculateSgTdsrMsr } from '../lib/sg-calculators';
import { Input } from './ui/input';

type Props = {
  principal: string;
  years: string;
  rate: string;
};

function parseNum(raw: string): number {
  if (raw.trim() === '') return Number.NaN;
  return Number(raw.replaceAll(',', ''));
}

export function SgBorrowingTools({ principal, years, rate }: Props) {
  const principalNum = parseNum(principal);
  const yearsNum = parseNum(years);
  const rateNum = parseNum(rate);

  const [income, setIncome] = useState('12000');
  const [otherDebt, setOtherDebt] = useState('0');
  const [cpfOa, setCpfOa] = useState('1500');
  const [stressFloor, setStressFloor] = useState('4.0');
  const [isHdbOrEc, setIsHdbOrEc] = useState(false);

  const buc = calculateSgBucSchedule(principalNum, yearsNum, rateNum);
  const tdsr = calculateSgTdsrMsr({
    loanAmount: principalNum,
    years: yearsNum,
    actualRatePct: rateNum,
    stressFloorPct: parseNum(stressFloor),
    grossMonthlyIncome: parseNum(income),
    otherMonthlyDebt: parseNum(otherDebt),
    monthlyCpfOa: parseNum(cpfOa),
    isHdbOrEc,
  });

  return (
    <div className="sg-native-tools">
      <section
        className="watch-card refinance-planner"
        aria-label="SGD BUC progressive payment simulator"
      >
        <details className="refi-details">
          <summary className="refi-summary">
            <span className="eyebrow">UNDER CONSTRUCTION · BUC</span>
            <strong>Progressive payment schedule</strong>
            <small>
              Estimate monthly instalments across Singapore NPS construction milestones (Foundation
              → TOP → CSC)
            </small>
          </summary>

          <div className="refi-body">
            <p className="calc-footnote">
              Uses your loan amount, tenure and assumed rate above. Illustrates an 80% LTV loan
              drawn progressively after the initial 20% downpayment.
            </p>
            {buc ? (
              <div
                className="refi-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="BUC progressive payment table"
              >
                <table className="refi-table">
                  <thead>
                    <tr>
                      <th scope="col">Stage</th>
                      <th scope="col">Drawn</th>
                      <th scope="col">Balance</th>
                      <th scope="col">Est. / mo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {buc.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">{row.label}</th>
                        <td data-label="Drawn">{row.loanDisbursedPct.toFixed(2)}%</td>
                        <td data-label="Balance">{marketMoney(row.disbursedAmount, 'SG')}</td>
                        <td data-label="Est. / mo">{marketMoney(row.estimatedMonthly, 'SG')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm" role="alert">
                Enter a valid loan amount, tenure (1–35 years) and rate above to model BUC stages.
              </p>
            )}
            <p className="calc-footnote">
              Indicative Normal Payment Scheme (NPS) illustration only. Actual bank billing notices
              and SORA resets vary during construction.
            </p>
          </div>
        </details>
      </section>

      <section
        className="watch-card refinance-planner"
        aria-label="SGD TDSR, MSR and CPF OA indicative checker"
      >
        <details className="refi-details">
          <summary className="refi-summary">
            <span className="eyebrow">MAS GUIDELINES · TDSR / MSR</span>
            <strong>TDSR (55%), MSR (30%) &amp; CPF check</strong>
            <small>
              Indicative affordability check using the MAS 4.0% medium-term stress-test floor
            </small>
          </summary>

          <div className="refi-body">
            <div className="refi-presets" role="group" aria-label="Property rule selection">
              <button type="button" aria-pressed={!isHdbOrEc} onClick={() => setIsHdbOrEc(false)}>
                Private property (TDSR 55%)
              </button>
              <button type="button" aria-pressed={isHdbOrEc} onClick={() => setIsHdbOrEc(true)}>
                HDB / EC (MSR 30% + TDSR)
              </button>
            </div>

            <div className="refi-grid">
              <div>
                <label htmlFor="sg-tdsr-income" className="field-label">
                  Gross monthly income (S$)
                </label>
                <Input
                  id="sg-tdsr-income"
                  type="number"
                  min="1"
                  step="500"
                  value={income}
                  onChange={(e) => setIncome(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="sg-tdsr-debt" className="field-label">
                  Other monthly debt (S$)
                </label>
                <Input
                  id="sg-tdsr-debt"
                  type="number"
                  min="0"
                  step="100"
                  value={otherDebt}
                  onChange={(e) => setOtherDebt(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="sg-tdsr-cpf" className="field-label">
                  Monthly CPF OA used (S$)
                </label>
                <Input
                  id="sg-tdsr-cpf"
                  type="number"
                  min="0"
                  step="100"
                  value={cpfOa}
                  onChange={(e) => setCpfOa(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="sg-tdsr-floor" className="field-label">
                  Stress-test rate floor (%)
                </label>
                <Input
                  id="sg-tdsr-floor"
                  type="number"
                  min="0"
                  max="15"
                  step="0.1"
                  value={stressFloor}
                  onChange={(e) => setStressFloor(e.target.value)}
                />
              </div>
            </div>

            {tdsr ? (
              <div className="refi-results" aria-live="polite">
                <div
                  className={
                    tdsr.tdsrPass && (tdsr.msrPass ?? true)
                      ? 'refi-verdict refi-verdict-positive'
                      : 'refi-verdict refi-verdict-negative'
                  }
                >
                  <span>
                    Stress-tested at {tdsr.stressRatePct.toFixed(2)}% (
                    {marketMoney(tdsr.stressMonthly, 'SG')}/mo)
                  </span>
                  <strong>
                    TDSR {tdsr.tdsrPct.toFixed(1)}% ({tdsr.tdsrPass ? 'Within 55%' : 'Exceeds 55%'})
                    {tdsr.msrPct !== null &&
                      ` · MSR ${tdsr.msrPct.toFixed(1)}% (${tdsr.msrPass ? 'Within 30%' : 'Exceeds 30%'})`}
                  </strong>
                  <small>
                    Indicative max loan at 55% TDSR: {marketMoney(tdsr.maxLoanAtTdsr, 'SG')}
                    {tdsr.maxLoanAtMsr !== null &&
                      ` · at 30% MSR: ${marketMoney(tdsr.maxLoanAtMsr, 'SG')}`}
                  </small>
                </div>

                <dl className="refi-kpis">
                  <div className="refi-kpi">
                    <dt>Actual monthly (entered rate)</dt>
                    <dd>{marketMoney(tdsr.actualMonthly, 'SG')}/mo</dd>
                  </div>
                  <div className="refi-kpi">
                    <dt>Est. cash top-up after CPF OA</dt>
                    <dd>{marketMoney(tdsr.monthlyCashTopUp, 'SG')}/mo</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p className="text-sm" role="alert">
                Enter valid income, loan amount, tenure and stress-test floor.
              </p>
            )}

            <p className="calc-footnote">
              Indicative formula check only — not an In-Principle Approval (IPA). Banks apply
              variable-income haircuts (typically 30%), age/tenure caps and credit bureau checks.
            </p>
          </div>
        </details>
      </section>
    </div>
  );
}
