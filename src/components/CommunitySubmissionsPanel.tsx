import { ArrowUpRight, ShieldAlert, Users } from 'lucide-react';
import rawLedger from '../../content/community/submissions.json';
import { CommunityLedgerSchema, communityIssueFormUrl } from '../lib/community-submissions';
import { getMarketSpec } from '../lib/market-spec';
import type { MarketCode } from '../lib/markets';

const ledger = CommunityLedgerSchema.parse(rawLedger);

export function CommunitySubmissionsPanel({ market }: { market: MarketCode }) {
  const spec = getMarketSpec(market);
  const items = ledger.submissions.filter((item) => item.market === market);
  const issueUrl = communityIssueFormUrl(market);

  return (
    <section
      className="watch-card community-panel"
      aria-label={`${spec.name} community-verified quotes for quote-only banks`}
    >
      <div className="community-panel-head">
        <div>
          <div className="eyebrow">
            <Users size={13} aria-hidden="true" style={{ display: 'inline', marginRight: 5 }} />
            COMMUNITY-VERIFIED TRACK · QUOTE-ONLY LENDERS
          </div>
          <h2>Redacted quotes for quote-only banks</h2>
          <p className="calc-footnote">
            Some {spec.name} lenders (including{' '}
            <strong>{spec.quoteOnlyInstitutions.join(', ')}</strong>) do not publish full mortgage
            rate schedules on public web pages. Verified borrower Letters of Offer are stored in a
            separate <code>method: &quot;community-verified&quot;</code> registry and are never
            blended into automated official observations.
          </p>
        </div>
        <a className="sora-source-link" href={issueUrl} target="_blank" rel="noreferrer">
          Submit a redacted quote <ArrowUpRight size={14} aria-hidden="true" />
        </a>
      </div>

      {items.length === 0 ? (
        <div className="community-empty" role="status">
          <ShieldAlert size={17} aria-hidden="true" />
          <p>
            No reviewer-signed community quotes are published for {spec.name} yet. RatePro never
            publishes unverified forum rumours or broker teasers — every entry requires a redacted
            Letter of Offer or banker rate sheet, loan-size bucket, date, and maintainer sign-off.
          </p>
        </div>
      ) : (
        <div className="community-grid">
          {items.map((item) => (
            <article className="community-quote-card" key={item.id}>
              <div className="community-quote-head">
                <strong>{item.bank}</strong>
                <span className="glossary-tag">community-verified</span>
              </div>
              <p className="community-rate-line">{item.rateSummary}</p>
              <dl className="community-meta">
                <div>
                  <dt>Purpose / Property</dt>
                  <dd>
                    {item.purpose} · {item.propertyType}
                  </dd>
                </div>
                <div>
                  <dt>Loan bucket</dt>
                  <dd>{item.loanAmountBucket}</dd>
                </div>
                <div>
                  <dt>Quoted date</dt>
                  <dd>{item.quotedDate}</dd>
                </div>
                <div>
                  <dt>Reviewer</dt>
                  <dd>{item.reviewerHandle}</dd>
                </div>
              </dl>
              <p className="calc-footnote">{item.caveats}</p>
              <a
                className="sora-source-link"
                href={item.redactedEvidenceRef}
                target="_blank"
                rel="noreferrer"
              >
                Review audit trail <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
