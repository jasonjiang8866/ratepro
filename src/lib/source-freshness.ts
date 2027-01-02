import { JP_SOURCES, jpFreshness, type JpFeed } from './japan-rates';
import { marketDay, type MarketCode } from './markets';
import type { SourceHealth } from './open-data-health';
import { SOURCES, isStale, type Feed, type Offer } from './schema';

type Snapshot = Feed | JpFeed;

// Daily rows retain totals and the final outcome, not the order of every run.
export function failureStreak(source: SourceHealth) {
  if (source.latestStatus !== 'error') return null;
  let count = 0;
  for (const day of [...source.daily].reverse()) {
    if (!day.attempts) continue;
    if (day.status !== 'error') return count ? { count, lowerBound: false } : null;
    if (day.successes) {
      // At least the last attempt failed. Other failures may precede the last success.
      return { count: count + 1, lowerBound: day.attempts - day.successes > 1 };
    }
    count += day.attempts;
  }
  return count ? { count, lowerBound: true } : null;
}

function dayLabel(day: string) {
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(day),
  );
}

type Freshness = { state: 'recent' | 'review' | 'unknown'; label: string; detail?: string };

function sgFreshness(offers: Offer[], now: Date): Freshness {
  const day = marketDay(now, 'SG');
  const expired = offers.filter((o) => o.effectiveUntil && o.effectiveUntil < day);
  const startsLater = offers.filter((o) => o.effectiveFrom && o.effectiveFrom > day);
  const stale = offers.filter((o) => isStale(o, now.getTime()));
  const from = new Set(offers.map((o) => o.effectiveFrom));
  const until = new Set(offers.map((o) => o.effectiveUntil));
  const { effectiveFrom: start, effectiveUntil: end } = offers[0];
  const detail =
    from.size > 1 || until.size > 1
      ? 'Validity varies by package'
      : start && end
        ? dayLabel(start) + ' – ' + dayLabel(end)
        : end
          ? 'Through ' + dayLabel(end)
          : start
            ? 'From ' + dayLabel(start)
            : 'No stated expiry';
  const describe = (count: number, label: string) =>
    count === offers.length ? label : count + ' of ' + offers.length + ' ' + label.toLowerCase();
  if (expired.length)
    return { state: 'review', label: describe(expired.length, 'Expired'), detail };
  if (startsLater.length)
    return { state: 'review', label: describe(startsLater.length, 'Not yet effective'), detail };
  if (stale.length)
    return { state: 'review', label: describe(stale.length, 'Over 7 days old'), detail };
  return { state: 'recent', label: 'Read within 7 days', detail };
}

function publication(
  snapshot: Snapshot | undefined,
  id: string,
  observedAt: string | null,
  now: Date,
): Freshness {
  if (!snapshot || !observedAt)
    return { state: 'unknown', label: snapshot ? 'No published rates' : 'Freshness unavailable' };
  if (Date.parse(observedAt) > now.getTime())
    return { state: 'unknown', label: 'Check observation time' };
  if ('offers' in snapshot) {
    const offers = snapshot.offers.filter((o) => o.sourceId === id);
    if (offers.some((o) => Date.parse(o.observedAt) === Date.parse(observedAt)))
      return sgFreshness(offers, now);
  } else {
    const observation = snapshot.observations.find(
      (o) => o.sourceId === id && Date.parse(o.observedAt) === Date.parse(observedAt),
    );
    if (observation) {
      const freshness = jpFreshness(observation, now);
      return {
        state: freshness === 'Observed this month' ? 'recent' : 'review',
        label: freshness,
        detail: 'Published ' + observation.publicationMonth,
      };
    }
  }
  return { state: 'unknown', label: 'No matching snapshot' };
}

function newer(a?: string | null, b?: string | null) {
  return a && (!b || Date.parse(a) > Date.parse(b)) ? a : (b ?? null);
}

// A separate Maybank capture updates observations only. Do not reset a failure
// streak or promote the scheduled run based on a newer observation timestamp.
export function sourceAudits(
  market: MarketCode,
  history: SourceHealth[] | undefined,
  snapshot: Snapshot | undefined,
  now: Date,
) {
  const registry = market === 'SG' ? SOURCES : JP_SOURCES;
  const records = snapshot ? ('offers' in snapshot ? snapshot.offers : snapshot.observations) : [];
  return registry.map(({ id, name }) => {
    const source = history?.find((s) => s.sourceId === id);
    const status = snapshot?.sources.find((s) => s.sourceId === id);
    const freshAttempt =
      status &&
      (!source?.lastAttempt || Date.parse(status.attemptedAt) > Date.parse(source.lastAttempt));
    const attempt = freshAttempt ? status.attemptedAt : source?.lastAttempt;
    const success = newer(status?.successAt, source?.lastSuccess);
    const fallback = freshAttempt
      ? 'fallbackSourceId' in status
        ? status.fallbackSourceId
        : null
      : source?.latestFallbackSourceId;
    const outcome = freshAttempt
      ? status.status === 'ok' && fallback
        ? 'fallback'
        : status.status
      : (source?.latestStatus ?? 'unknown');
    const lastRead = outcome === 'ok' || outcome === 'fallback' ? newer(attempt, success) : success;
    const observedAt = records.reduce<string | null>(
      (latest, r) => (r.sourceId === id ? newer(r.observedAt, latest) : latest),
      source?.lastObservationAt ?? null,
    );
    return {
      id,
      name,
      source,
      attempt,
      success,
      outcome,
      fallback,
      observedAt,
      message: freshAttempt ? status.message : source?.latestMessage,
      reviewed:
        !!observedAt &&
        records.some(
          (r) =>
            r.sourceId === id &&
            'method' in r &&
            r.method === 'reviewed' &&
            Date.parse(r.observedAt) === Date.parse(observedAt),
        ),
      independent:
        id === 'maybank' &&
        !!observedAt &&
        (lastRead ? Date.parse(observedAt) > Date.parse(lastRead) : outcome === 'error'),
      failures: source && !freshAttempt ? failureStreak(source) : null,
      freshness: publication(snapshot, id, observedAt, now),
    };
  });
}
