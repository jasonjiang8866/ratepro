# Comparing the cost of holding a mortgage

Open the SG or JP loan calculator, enter the outstanding balance and remaining
term, then expand **Will refinancing break even?** The three-year examples are
editable illustrations. The comparison runs in the browser and does not send
the new inputs to a server or add them to the official rate feeds.

## Start from a bank product

Select **Estimate refinancing** on a supported SG or JP refinance offer.
The planner opens with its source, observation date and rate schedule. It
keeps the current loan, repricing assumptions and fees. Selecting a product
clears extra rate stress and removes the sample SG rebate unless you edited
it. Review fees, rebates, eligibility and early-exit charges for each product.
Unknown lock-ins use your manual assumption (initially zero months). **Restore manual rates** detaches the
product and restores your previous rate fields and lock period.

- SG uses rows verified against a public snapshot or a direct source check.
  Imported and community rates cannot supply a linked quote. Enable a recent
  MAS fixing for SORA illustrations. Its selected stress is included once.
  The planner shows each published rate step separately from the lock period.
- JP uses current-month, recently observed refinance rates for matching
  terms. The calculation uses the applied rate and any supported long-term
  surcharge. Variable rates are held constant for illustration.
- Where a post-fixed rate is missing, enter your own **Thereafter rate** to
  see results. The planner labels this assumption separately. Future floating
  rates and savings are uncertain. If a quote expires, its terms change or
  your inputs no longer fit, the planner suppresses the linked estimate.

## Three choices on the same principal and term

- **Stay** uses the current rate throughout. Past origination fees are sunk.
- **Reprice** uses a constant new rate at the existing bank. Enter the total
  charges payable today for this choice, including any fee for changing early.
- **Refinance** uses the new rate, optional reset and rate add-on. Enter legal,
  valuation, registration and other cash fees together. Separately include
  penalties and subsidies repayable to the former lender today. A new rebate
  reduces the initial outlay. The illustrative JP percentage fee follows changes
  to the balance until it is edited or a flat-fee preset is selected.

Each month the model accrues interest on the outstanding balance and applies
the instalment. It recalculates the payment over the remaining term on a reset.
The horizon uses whole years, capped at loan maturity. The comparison uses
nominal costs without discounting. For a continuing loan, the following
expressions give the same cost.

- Interest accrued plus net initial charges.
- Instalments paid plus remaining balance minus original principal, plus net
  initial charges.

A smaller instalment can leave more debt outstanding. The residual balance is
shown separately for that reason. The comparison marks all lowest costs tied
at displayed currency precision. Differences are calculated before rounding.

## Optional full payoff

If you plan to sell or redeem the loan, select **Repay in full**. For each
choice, enter the remaining lock from today and the percentage due on early
repayment. The model adds a penalty on the outstanding balance immediately
after the last scheduled payment in the selected horizon. An independent
window controls full repayment of the new refinance rebate. A window of 36
months has ended after payment 36. Zero disables a charge. At maturity no
early repayment charges apply. Savings include the cost of exiting the stay
option too. The amortisation chart below still describes continuing the two
loans, without this hypothetical payoff.

For a synthetic check, a zero-interest loan of 120,000 over ten years has
84,000 outstanding after 36 payments. Refinancing fees of 2,500 plus 100 due
today minus a 2,000 rebate give 600 in net charges. With a 48-month lock at
2% and a 37-month clawback window, full payoff after payment 36 costs 4,280
in total charges, including 1,680 in penalty and 2,000 returned.

## Scope and verification

Check the actual contract for dates, waivers, rebate timing and fee bases.
This simplified comparison excludes financed fees, partial redemptions,
graduated clawbacks, tax relief, CPF interest and variable payment caps.
The [MoneySense overview](https://www.moneysense.gov.sg/how-home-loans-work/)
and [MUFG cost guide](https://www.bk.mufg.jp/kariru/jutaku/column/020/index.html)
provide background on the decisions and fees. Presets do not represent a live
offer or an eligibility determination.

Run `npm test -- tests/holding-cost.test.ts` for the cost identities and
boundary cases. Run `npm run build` and `npm run test:ui` for both market
journeys, including error recovery and the early-payoff controls.
