import { useId } from 'react';
import { dbsHdbLimits, parseDbsHdbInputs } from '../lib/dbs-hdb';
import { Input } from './ui/input';

type Profile = { age: string; valuation: string };

export function DbsHdbInputs({
  profile,
  setProfile,
  principal,
  years,
}: {
  profile: Profile;
  setProfile: (profile: Profile) => void;
  principal: number;
  years: number;
}) {
  const id = useId();
  const parsed = parseDbsHdbInputs(profile.age, profile.valuation);
  const check = dbsHdbLimits(principal, years, parsed);
  return (
    <fieldset className="refinance-ltv">
      <legend>DBS HDB · Age and LTV</legend>
      <div className="ltv-amounts">
        <div>
          <label className="field-label" htmlFor={id + '-age'}>
            Borrower age (years)
          </label>
          <Input
            id={id + '-age'}
            inputMode="numeric"
            autoComplete="off"
            placeholder="Current age"
            aria-describedby={id + '-hint'}
            aria-invalid={profile.age !== '' && !(parsed.age >= 18 && parsed.age <= 120)}
            value={profile.age}
            onChange={(e) => setProfile({ ...profile, age: e.target.value })}
          />
        </div>
        <div>
          <label className="field-label" htmlFor={id + '-valuation'}>
            HDB valuation (S$)
          </label>
          <Input
            id={id + '-valuation'}
            inputMode="decimal"
            autoComplete="off"
            placeholder="Enter valuation"
            aria-describedby={id + '-hint'}
            aria-invalid={profile.valuation !== '' && !(parsed.valuation > 0)}
            value={profile.valuation}
            onChange={(e) => setProfile({ ...profile, valuation: e.target.value })}
            data-property-input="sg"
            onBlur={(event) => {
              // Formatting both copies during focus transfer can undo a select-all edit.
              if (event.relatedTarget?.matches('[data-property-input="sg"]')) return;
              if (parsed.valuation > 0 && Number.isFinite(parsed.valuation))
                setProfile({
                  ...profile,
                  valuation: parsed.valuation.toLocaleString('en-SG', { maximumFractionDigits: 2 }),
                });
            }}
          />
        </div>
      </div>
      <output aria-live="polite">
        {check.summary ?? 'Up to age 65 at maturity · 75% / 25 years. Above 65 · 55% / 30 years.'}
      </output>
      <small id={id + '-hint'}>
        Uses the calculator’s balance and tenure. Enter the valuation accepted by DBS. For joint
        loans or refinancing exceptions, confirm with DBS.
      </small>
    </fieldset>
  );
}
