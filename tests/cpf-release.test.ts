import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { collect } from '../scripts/collect';
import { parseCpfRelease } from '../scripts/cpf-release';
import { sourceUrls } from '../scripts/history/normalize';
import {
  CPF_RELEASE,
  FeedSchema,
  cpfReleaseAt,
  evidenceFor,
  fallbackFor,
  isStale,
} from '../src/lib/schema';
import seed from './fixtures/feed.json';

const html = readFileSync(new URL('fixtures/cpf-release.html', import.meta.url), 'utf8');
const at = '2026-11-09T16:00:00.000Z';
// Replay against a fixed pre-release feed so the live publication date cannot regress in tests.
const previous = FeedSchema.parse(seed);
const pause = async () => {};

describe('dated CPF announcement fallback', () => {
  it('extracts explicit HDB rate, quarter and publication date with actual provenance', () => {
    const [offer] = parseCpfRelease(html, at);
    expect(offer).toMatchObject({
      id: 'hdb-concessionary',
      method: 'collector',
      evidenceSourceId: 'cpf-release',
      observedAt: at,
      documentDate: '2026-09-22',
      effectiveFrom: '2026-10-01',
      effectiveUntil: '2026-12-31',
      stages: [{ rate: 2.6, formula: 'CPF-OA + 0.10%' }],
    });
    expect(evidenceFor(offer).url).toBe(CPF_RELEASE.url);
    expect(isStale(offer, Date.parse('2026-12-31T16:00:00Z'))).toBe(true);
  });
  it.each([
    html.replaceAll('CPF Board', 'Unknown publisher'),
    html.replace('22 September 2026', '23 September 2026'),
    html.replace('concessionary interest rate for HDB housing loans', 'market interest rate'),
    html.replace('Remains unchanged at 2.6%', 'Remains unchanged at 2.7%'),
    html.replace('floor rate of 2.5%', 'floor rate of 2.4%'),
    html.replace('pegged at 0.1%', 'pegged at 0.2%'),
    html.replace(
      'from 1 October to 31 December 2026, as the OA',
      'from 1 July to 30 September 2026, as the OA',
    ),
    html + html,
    '<html><body><webruntime-app></webruntime-app></body></html>',
  ])('rejects absent, conflicting or ambiguous publication fields', (bad) => {
    expect(() => parseCpfRelease(bad, at)).toThrow();
  });
  it('expires at the Singapore quarter boundary, despite the title mentioning 2027', () => {
    expect(cpfReleaseAt(Date.parse('2026-12-31T15:59:59.999Z'))).toBe(CPF_RELEASE);
    expect(cpfReleaseAt(Date.parse('2026-12-31T16:00:00Z'))).not.toBe(CPF_RELEASE);
    expect(() => parseCpfRelease(html, '2026-12-31T16:00:00Z')).toThrow();
    expect(() => parseCpfRelease(html, '2026-09-30T15:59:59Z')).toThrow();
  });
  it('keeps both denials, then validates a separate public announcement without retrying 403s', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('denied', { status: 403 }))
      .mockResolvedValueOnce(new Response('challenge', { status: 403 }))
      .mockResolvedValueOnce(new Response(html));
    const feed = await collect(previous, fetcher, at, ['hdb'], pause);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[2][0]).toBe(CPF_RELEASE.url);
    expect(feed.sources[0]).toMatchObject({
      status: 'ok',
      successAt: at,
      fallbackSourceId: 'cpf-release',
      primaryFailure: { httpStatus: 403, attempts: 1 },
      fallbackFailures: [{ sourceId: 'cpf-askgov', httpStatus: 403, attempts: 1 }],
    });
    expect(feed.offers.find((o) => o.sourceId === 'hdb')).toEqual(parseCpfRelease(html, at)[0]);
    expect(feed.offers.filter((o) => o.sourceId !== 'hdb')).toEqual(
      previous.offers.filter((o) => o.sourceId !== 'hdb'),
    );
  });
  it('retains values, review provenance and last success when the release is only an app shell', async () => {
    const retained = {
      ...previous,
      sources: [
        {
          sourceId: 'hdb' as const,
          status: 'ok' as const,
          attemptedAt: '2026-10-30T01:50:00Z',
          successAt: '2026-10-30T01:50:00Z',
          message: 'prior success',
        },
      ],
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('denied', { status: 403 }))
      .mockResolvedValueOnce(new Response('denied', { status: 403 }))
      .mockResolvedValueOnce(new Response('<webruntime-app></webruntime-app>'));
    const feed = await collect(retained, fetcher, at, ['hdb'], pause);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(feed.offers).toEqual(previous.offers);
    expect(feed.sources[0]).toMatchObject({
      status: 'error',
      failureKind: 'parse',
      successAt: retained.sources[0].successAt,
      attemptedAt: at,
      fallbackSourceId: 'cpf-release',
    });
  });
});

// Synthetic quarter rollover using the reduced Q4 markup and published Q1 fields.
const q1 = html
  .replaceAll(
    CPF_RELEASE.title,
    'CPF interest rates from 1 January to 31 March 2027 and Basic Healthcare Sum for 2027',
  )
  .replace('22 September 2026', '15 December 2026')
  .replaceAll('1 October to 31 December 2026', '1 January to 31 March 2027');
const start = '2026-12-31T16:00:00.000Z';
const nextQuarter = '2027-03-31T16:00:00.000Z';

describe('HDB Q1 2027 quarterly fallback', () => {
  it('preserves old evidence and uses the new publication exactly within its Singapore quarter', () => {
    const urls = sourceUrls(readFileSync('src/lib/schema.ts', 'utf8'));
    expect(urls['cpf-release']).toBe(CPF_RELEASE.url);
    expect(urls['cpf-release-2027-q1']).toBe(
      'https://www.cpf.gov.sg/member/infohub/news/news-releases/cpf-interest-rates-from-1-january-to-31-march-2027-and-basic-healthcare-sum-for-2027',
    );
    expect(() => parseCpfRelease(q1, '2026-12-31T15:59:59.999Z')).toThrow();
    for (const observedAt of [start, '2027-03-31T15:59:59.999Z']) {
      const [offer] = parseCpfRelease(q1, observedAt);
      expect(offer).toMatchObject({
        evidenceSourceId: 'cpf-release-2027-q1',
        documentDate: '2026-12-15',
        effectiveFrom: '2027-01-01',
        effectiveUntil: '2027-03-31',
        observedAt,
        stages: [{ rate: 2.6, formula: 'CPF-OA + 0.10%' }],
      });
      expect(evidenceFor(offer).url).toBe(urls['cpf-release-2027-q1']);
      expect(isStale(offer, Date.parse(nextQuarter))).toBe(true);
    }
    expect(() => parseCpfRelease(q1, nextQuarter)).toThrow();
  });
  it('rejects the wrong date, missing rates, conflicts and mixed quarters', () => {
    for (const invalid of [
      q1.replace('15 December 2026', '16 December 2026'),
      q1.replace('floor rate of 2.5%', 'floor rate of 2.4%'),
      q1.replace('Remains unchanged at 2.6%', 'Remains unchanged at 2.7%'),
      q1.replace('will remain unchanged at 2.6%', 'unchanged'),
      q1.replace(
        'from 1 January to 31 March 2027, as the OA',
        'from 1 October to 31 December 2026, as the OA',
      ),
      q1 + q1,
    ])
      expect(() => parseCpfRelease(invalid, start)).toThrow();
  });
  it('selects only the current official release after HDB and AskGov denials', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('denied', { status: 403 }))
      .mockResolvedValueOnce(new Response('denied', { status: 403 }))
      .mockResolvedValueOnce(new Response(q1));
    const q4 = { ...previous, offers: parseCpfRelease(html, at) };
    const feed = await collect(q4, fetcher, start, ['hdb'], pause);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[2][0]).toBe(fallbackFor('cpf-release-2027-q1').url);
    expect(feed.sources[0]).toMatchObject({
      status: 'ok',
      fallbackSourceId: 'cpf-release-2027-q1',
      successAt: start,
      primaryFailure: { httpStatus: 403, attempts: 1 },
      fallbackFailures: [{ sourceId: 'cpf-askgov', httpStatus: 403, attempts: 1 }],
    });
    expect(feed.offers.find((o) => o.sourceId === 'hdb')).toEqual(parseCpfRelease(q1, start)[0]);
  });
});
