import { useId } from 'react';
import { docomoLtv, propertyPriceYen } from '../lib/docomo-ltv';
import { LoanAmountInput } from './LoanAmountInput';
import { Input } from './ui/input';

export function DocomoLtvInputs({
  principal,
  price,
  setPrincipal,
  setPrice,
}: {
  principal: string;
  price: string;
  setPrincipal: (value: string) => void;
  setPrice: (value: string) => void;
}) {
  const id = useId();
  const yen = propertyPriceYen(price);
  const ltv = docomoLtv(Number(principal), yen);
  return (
    <fieldset className="refinance-ltv">
      <legend>Loan-to-value (LTV)</legend>
      <div className="ltv-amounts">
        <div>
          <label className="field-label" htmlFor={id + '-balance'}>
            Balance (JPY)
          </label>
          <LoanAmountInput id={id + '-balance'} value={principal} onValueChange={setPrincipal} />
        </div>
        <div>
          <label className="field-label" htmlFor={id + '-price'}>
            Property price (JPY)
          </label>
          <Input
            id={id + '-price'}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Enter price"
            aria-describedby={id + '-hint'}
            aria-invalid={price !== '' && (!Number.isSafeInteger(yen) || yen <= 0)}
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            data-property-input="jp"
            onBlur={(event) => {
              // Formatting both copies during focus transfer can undo a select-all edit.
              if (event.relatedTarget?.matches('[data-property-input="jp"]')) return;
              if (Number.isSafeInteger(yen) && yen > 0) setPrice(yen.toLocaleString('en-US'));
            }}
          />
        </div>
      </div>
      <output aria-live="polite">
        {ltv.ok ? 'LTV ' + ltv.display + ' · Balance ÷ property price' : ltv.reason}
      </output>
      <small id={id + '-hint'}>
        Use the purchase price plus eligible construction costs, excluding fees. Both calculators
        share the balance.
      </small>
    </fieldset>
  );
}
