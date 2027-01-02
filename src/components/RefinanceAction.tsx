import { Calculator } from 'lucide-react';
import type { OfferResult, RefinanceQuote } from '../lib/refinance-offer';
import './refinance-offer.css';

export function RefinanceAction({
  label,
  result,
  onUse,
}: {
  label: string;
  result: OfferResult;
  onUse: (quote: RefinanceQuote) => void;
}) {
  if (!result.ok) return <small className="offer-unavailable">Refinancing · {result.reason}</small>;
  return (
    <button
      type="button"
      className="offer-estimate"
      aria-label={'Estimate refinancing with ' + label}
      onClick={() => onUse(result.quote)}
    >
      <Calculator size={15} aria-hidden="true" /> Estimate refinancing
    </button>
  );
}
