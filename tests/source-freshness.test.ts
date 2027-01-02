import { describe, expect, it } from 'vitest';
import { FeedSchema } from '../src/lib/schema';
import { JpFeedSchema } from '../src/lib/japan-rates';
import type { DailyHealth, SourceHealth } from '../src/lib/open-data-health';
import { failureStreak, sourceAudits } from '../src/lib/source-freshness';
import sgData from './fixtures/feed.json';
import jpData from './fixtures/open-data/rates-jp.json';

const at = '2026-12-31T14:59:59Z';
const sg = FeedSchema.parse(sgData);
const jp = JpFeedSchema.parse(jpData);
function audit(...days: DailyHealth['status'][]): SourceHealth {
  const daily = days.map((status, i) => ({
    date: '2026-12-' + String(i + 1).padStart(2, '0'),
    status,
    attempts: status === 'no-run' ? 0 : 1,
    successes: status === 'ok' || status === 'fallback' ? 1 : 0,
    fallbackSourceId: null,
  }));
  return {
    sourceId: 'maybank',
    name: 'Maybank',
    url: 'https://example.com',
    lastAttempt: at,
    lastSuccess: null,
    lastObservationAt: '2026-12-15T12:00:00Z',
    latestStatus: 'error',
    latestFallbackSourceId: null,
    latestMessage: 'Timeout',
    daily,
    observations: 1,
    attempts: 30,
    successes: 0,
    successRate: 0,
    windowAttempts: daily.length,
    windowSuccesses: 0,
    windowErrors: daily.length,
    windowFallbacks: 0,
  };
}

describe('Consecutive failed collection attempts', () => {
  it('skips absent dates, counts each unsuccessful run, and stops at a fallback success', () => {
    const source = audit('error', 'fallback', 'error', 'no-run', 'error', 'no-run');
    source.daily[2].attempts = 2;
    expect(failureStreak(source)).toEqual({ count: 3, lowerBound: false });
    expect(failureStreak({ ...source, latestStatus: 'ok' })).toBeNull();
    expect(failureStreak(audit('no-run'))).toBeNull();
  });
  it('reports a lower bound for a truncated window or ambiguous same-day order', () => {
    expect(failureStreak(audit(...Array(30).fill('error')))).toEqual({
      count: 30,
      lowerBound: true,
    });
    const source = audit('ok', 'error', 'error');
    Object.assign(source.daily[1], { attempts: 3, successes: 1 });
    expect(failureStreak(source)).toEqual({ count: 2, lowerBound: true });
    source.daily[1].successes = 2;
    expect(failureStreak(source)).toEqual({ count: 2, lowerBound: false });
  });
});

describe('Public rate freshness independent of collector availability', () => {
  it('reports a newer independent capture without altering the scheduled record', () => {
    const source = audit('ok', 'error');
    const observedAt = '2026-12-31T15:00:01Z';
    const snapshot = FeedSchema.parse({
      ...sg,
      generatedAt: observedAt,
      sources: [],
      offers: [
        {
          ...sg.offers[1],
          sourceId: 'maybank',
          bank: 'Maybank',
          id: 'maybank-example',
          observedAt,
        },
      ],
    });
    const card = sourceAudits('SG', [source], snapshot, new Date('2027-01-01')).find(
      (c) => c.id === 'maybank',
    );
    expect(card).toMatchObject({
      attempt: at,
      outcome: 'error',
      observedAt,
      success: null,
      independent: true,
      failures: { count: 1 },
      freshness: { state: 'recent' },
    });
    expect(source.lastObservationAt).toBe('2026-12-15T12:00:00Z');
    const successful = { ...source, lastSuccess: at, latestStatus: 'ok' as const };
    expect(
      sourceAudits('SG', [successful], snapshot, new Date('2027-01-01')).find(
        (c) => c.id === 'maybank',
      ),
    ).toMatchObject({ independent: true, outcome: 'ok', failures: null });
  });
  it('labels a reviewed SBI file without crediting it to scheduled retrieval', () => {
    const source = { ...audit('ok', 'error'), sourceId: 'sbi' };
    const snapshot = FeedSchema.parse({
      ...sg,
      generatedAt: at,
      sources: [],
      offers: [
        {
          ...sg.offers[1],
          sourceId: 'sbi',
          bank: 'SBI',
          id: 'sbi-fixed-2y',
          method: 'reviewed',
          observedAt: at,
        },
      ],
    });
    const find = (lastObservationAt: string) =>
      sourceAudits('SG', [{ ...source, lastObservationAt }], snapshot, new Date('2027-01-01')).find(
        (c) => c.id === 'sbi',
      );
    expect(find(at)).toMatchObject({
      reviewed: true,
      outcome: 'error',
      failures: { count: 1 },
      freshness: { state: 'recent' },
    });
    expect(find('2026-12-31T15:00:01Z')).toMatchObject({
      reviewed: false,
      freshness: { state: 'unknown' },
    });
  });
  it('expires a retained official fallback after midnight in Singapore even after a successful read', () => {
    const source: SourceHealth = {
      ...audit('fallback'),
      sourceId: 'hdb',
      latestStatus: 'fallback',
      latestFallbackSourceId: 'cpf-release',
      lastSuccess: at,
      lastObservationAt: at,
    };
    const snapshot = FeedSchema.parse({
      ...sg,
      generatedAt: at,
      sources: [],
      offers: [{ ...sg.offers[0], observedAt: at, effectiveFrom: '2026-10-01' }],
    });
    const card = (when: string) =>
      sourceAudits('SG', [source], snapshot, new Date(when)).find((c) => c.id === 'hdb');
    expect(card('2026-12-31T15:59:59Z')?.freshness).toMatchObject({
      state: 'recent',
      detail: '1 Oct 2026 – 31 Dec 2026',
    });
    expect(card('2026-12-31T16:00:00Z')).toMatchObject({
      outcome: 'fallback',
      fallback: 'cpf-release',
      freshness: { label: 'Expired', state: 'review' },
    });
  });
  it('keeps a direct read separate from a publication that rolled into last month in Tokyo', () => {
    const snapshot = JpFeedSchema.parse({
      ...jp,
      generatedAt: at,
      observations: [{ ...jp.observations[0], publicationMonth: '2026-12', observedAt: at }],
      sources: [
        {
          sourceId: 'jp-mufg',
          attemptedAt: at,
          status: 'ok',
          successAt: at,
          message: 'Direct',
          attempts: 1,
        },
      ],
    });
    expect(sourceAudits('JP', undefined, snapshot, new Date(at))[0].freshness.state).toBe('recent');
    expect(
      sourceAudits('JP', undefined, snapshot, new Date('2026-12-31T15:00:00Z'))[0],
    ).toMatchObject({
      outcome: 'ok',
      freshness: {
        state: 'review',
        label: 'Previous publication month',
        detail: 'Published 2026-12',
      },
    });
  });
  it('flags an older SG package even if another package was just read', () => {
    const snapshot = FeedSchema.parse({
      ...sg,
      generatedAt: at,
      offers: [sg.offers[1], { ...sg.offers[1], id: 'dbs-hdb-new', observedAt: at }],
    });
    expect(sourceAudits('SG', undefined, snapshot, new Date(at))[0].freshness.label).toBe(
      '1 of 2 over 7 days old',
    );
  });
  it('respects the exact 48-hour and 7-day thresholds across equivalent timestamp formats', () => {
    const observedAt = '2026-12-10T09:00:00+09:00';
    const sgSnapshot = FeedSchema.parse({
      ...sg,
      generatedAt: observedAt,
      offers: [{ ...sg.offers[1], observedAt }],
    });
    const jpSnapshot = JpFeedSchema.parse({
      ...jp,
      generatedAt: observedAt,
      observations: [{ ...jp.observations[0], publicationMonth: '2026-12', observedAt }],
    });
    const day = 86_400_000;
    const ledger = {
      ...audit('ok'),
      latestStatus: 'ok' as const,
      lastObservationAt: '2026-12-10T00:00:00Z',
    };
    for (const [market, sourceId, snapshot, maxAge] of [
      ['SG', 'dbs-hdb', sgSnapshot, 7 * day],
      ['JP', 'jp-mufg', jpSnapshot, 2 * day],
    ] as const) {
      const state = (elapsed: number) =>
        sourceAudits(
          market,
          [{ ...ledger, sourceId }],
          snapshot,
          new Date(Date.parse(observedAt) + elapsed),
        )[0].freshness.state;
      expect(state(-1)).toBe('unknown');
      expect(state(maxAge)).toBe('recent');
      expect(state(maxAge + 1)).toBe('review');
    }
  });
  it('never borrows freshness from a missing or older snapshot', () => {
    const source = {
      ...audit('ok'),
      sourceId: 'dbs-hdb',
      lastObservationAt: at,
      latestStatus: 'ok' as const,
    };
    for (const snapshot of [undefined, sg]) {
      expect(sourceAudits('SG', [source], snapshot, new Date(at))[0]).toMatchObject({
        outcome: 'ok',
        observedAt: at,
        freshness: { state: 'unknown' },
      });
    }
  });
});
