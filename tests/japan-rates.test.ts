import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseJapan } from '../scripts/japan-parsers';
import { collectJapan } from '../scripts/collect-japan';
import { JpFeedSchema, japanMonth, jpFreshness, type JpFeed } from '../src/lib/japan-rates';
const at = '2026-11-03T06:00:00Z';
const decAt = '2026-12-02T03:00:00Z';
const mufg = readFileSync('tests/fixtures/japan/mufg.html');
const auJibun = readFileSync('tests/fixtures/japan/au-jibun.html', 'utf8');
const smbc = Buffer.from(readFileSync('tests/fixtures/japan/smbc.shift-jis.b64', 'utf8'), 'base64');
const flat35 = Buffer.from(
  readFileSync('tests/fixtures/japan/flat35.euc-jp.b64', 'utf8'),
  'base64',
);
const empty: JpFeed = {
  version: 1,
  market: 'JP',
  currency: 'JPY',
  generatedAt: at,
  observations: [],
  sources: [],
};
const fetcher: typeof fetch = async (url) => {
  const href = String(url);
  if (href.includes('jibunbank')) return new Response(auJibun);
  const body = href.includes('mufg') ? mufg : href.includes('flat35') ? flat35 : smbc;
  return new Response(new Uint8Array(body));
};
const edit = (from: string, to: string) =>
  new TextEncoder().encode(mufg.toString().replaceAll(from, to));
const editFlat35 = (from: string, to: string) => {
  const fromBytes = Buffer.from(from, 'ascii');
  const toBytes = Buffer.from(to, 'ascii');
  const index = flat35.indexOf(fromBytes);
  if (index < 0) throw Error(`Missing Flat 35 ASCII token: ${from}`);
  return Buffer.concat([
    flat35.subarray(0, index),
    toBytes,
    flat35.subarray(index + fromBytes.length),
  ]);
};
describe('Japan rate collection', () => {
  it('validates the published Japan snapshot', () => {
    expect(() =>
      JpFeedSchema.parse(JSON.parse(readFileSync('public/data/rates-jp.json', 'utf8'))),
    ).not.toThrow();
  });
  it('separates applied/reference rates, purchase/refinance and initial/full-term fixed periods', () => {
    const o = parseJapan('jp-mufg', mufg, at);
    expect(o.rates).toHaveLength(16);
    expect(o.publicationMonth).toBe('2026-11');
    expect(o.rates.find((r) => r.kind === 'Variable' && r.purpose === 'Purchase')).toMatchObject({
      annualRate: 1.195,
      referenceRate: 3.375,
    });
    expect(
      o.rates.find((r) => r.kind === 'Variable' && r.purpose === 'Refinance')?.annualRate,
    ).toBe(1.245);
    expect(o.rates.find((r) => r.kind === 'Initial fixed' && r.term === '10年')?.annualRate).toBe(
      3.89,
    );
    expect(o.conditions).toContain('当初固定期間終了後');
    expect(o.conditions).toContain('2.2');
  });
  it('decodes Shift-JIS and does not collect car loans or Flat35 as mortgage table rows', () => {
    const o = parseJapan('jp-smbc', smbc, at);
    expect(o.rates).toHaveLength(23);
    expect(o.rates.filter((r) => r.purpose === 'Purchase')).toHaveLength(11);
    expect(o.rates.find((r) => r.kind === 'Variable')?.annualRate).toBe(3.375);
    expect(o.rates.every((r) => !/マイカー|フラット/.test(r.label))).toBe(true);
    expect(o.conditions).toContain('not discounted offers');
  });
  it('reads au Jibun variable purchase and refinance rows with their own applied rates and conditions', () => {
    const o = parseJapan('jp-au-jibun', Buffer.from(auJibun), decAt);
    expect(o.publicationMonth).toBe('2026-12');
    expect(o.rates).toEqual([
      expect.objectContaining({
        purpose: 'Purchase',
        kind: 'Variable',
        term: 'LTV ≤80%',
        annualRate: 1.734,
        referenceRate: 3.741,
      }),
      expect.objectContaining({
        purpose: 'Refinance',
        kind: 'Variable',
        annualRate: 1.779,
        referenceRate: 3.741,
      }),
    ]);
    expect(o.conditions).toContain('0.045 percentage points');
    expect(o.conditions).toContain('2.20%');
    expect(o.conditions).toContain('0.1 percentage points');
  });
  it.each([
    ['1.734', '1.584'],
    ['1.779%', '1.700%～1.779%'],
    ['80％以下', '80％超'],
    ['年0.045％が上乗せ', '条件による'],
    ['当初期間引下幅', '別の金利'],
    ['2026年12月にお借り換え', '2026年11月にお借り換え'],
    ['全期間引下げプラン', '保証付金利プラン'],
  ])('rejects an incomplete or contradictory au Jibun schedule: %s', (from, to) => {
    expect(() =>
      parseJapan('jp-au-jibun', Buffer.from(auJibun.replace(from, to)), decAt),
    ).toThrow();
  });
  it('retains the complete previous au Jibun observation when the refinance table disappears', async () => {
    const prior = await collectJapan(empty, fetcher, decAt);
    const next = await collectJapan(
      prior,
      (url) =>
        String(url).includes('jibunbank')
          ? Promise.resolve(
              new Response(auJibun.replace('flg-homeloanRefinanceVariable', 'removed')),
            )
          : fetcher(url),
      '2026-12-03T03:00:00Z',
    );
    expect(next.sources.find((s) => s.sourceId === 'jp-au-jibun')).toMatchObject({
      status: 'error',
      successAt: decAt,
    });
    expect(next.observations.find((o) => o.sourceId === 'jp-au-jibun')).toEqual(
      prior.observations.find((o) => o.sourceId === 'jp-au-jibun'),
    );
  });
  it('decodes EUC-JP JHF Flat 35 most-frequent rates, LTV tiers, refinance rule and Danshin riders', () => {
    const o = parseJapan('jp-flat35', flat35, decAt);
    expect(o.publicationMonth).toBe('2026-12');
    expect(o.rates).toHaveLength(8);
    expect(o.rates.filter((r) => r.purpose === 'Purchase')).toHaveLength(6);
    expect(o.rates.filter((r) => r.purpose === 'Refinance')).toHaveLength(2);
    expect(o.rates.every((r) => r.kind === 'Full-term fixed' && r.referenceRate === null)).toBe(
      true,
    );
    expect(
      o.rates.find((r) => r.id === 'jp-flat35-purchase-full-term-fixed-flat20-ltv90')?.annualRate,
    ).toBe(3.53);
    expect(
      o.rates.find((r) => r.id === 'jp-flat35-purchase-full-term-fixed-flat35-ltv90')?.annualRate,
    ).toBe(3.85);
    expect(
      o.rates.find((r) => r.id === 'jp-flat35-purchase-full-term-fixed-flat35-ltv90plus')
        ?.annualRate,
    ).toBe(3.96);
    expect(
      o.rates.find((r) => r.id === 'jp-flat35-purchase-full-term-fixed-flat50-ltv90')?.annualRate,
    ).toBe(4.18);
    expect(
      o.rates.find((r) => r.id === 'jp-flat35-refinance-full-term-fixed-flat35-ltv90')?.annualRate,
    ).toBe(3.85);
    expect(o.conditions).toContain('+0.18%');
    expect(o.conditions).toContain('+0.24%');
    expect(o.conditions).toContain('3.850%-5.770%');
    expect(() => parseJapan('jp-flat35', flat35, at)).toThrow();
  });
  it.each([
    ['3.850', '9.999'],
    ['5.770', '3.000'],
    ['0.18', 'unknown'],
    ['2026', '2025'],
    ['21', '22'],
    ['itemBlockH2', 'otherBlock'],
  ])('fails closed on tampered Flat 35 source: %s', (from, to) => {
    expect(() => parseJapan('jp-flat35', editFlat35(from, to), decAt)).toThrow();
  });
  it.each([
    ['1.195', '1.195～1.495'],
    ['固定10年', '固定11年'],
    ['2026年11月にお借り入れの場合', '最新の金利'],
    ['2026年11月', '2026年12月'],
    ['日本国籍', 'UNKNOWN'],
    ['当初固定期間終了後は、', 'UNKNOWN'],
  ])('fails closed on ambiguous/changed source: %s', (from, to) => {
    expect(() => parseJapan('jp-mufg', edit(from, to), at)).toThrow();
  });
  it('preserves failed-source observation dates while updating a successful source', async () => {
    const previous = await collectJapan(empty, fetcher, decAt);
    const next = await collectJapan(
      previous,
      async (url) =>
        String(url).includes('mufg') ? new Response('denied', { status: 403 }) : fetcher(url),
      '2026-12-03T06:00:00Z',
    );
    expect(next.observations.find((o) => o.sourceId === 'jp-mufg')).toEqual(
      previous.observations[0],
    );
    expect(next.sources[0]).toMatchObject({ status: 'error', attempts: 1, successAt: decAt });
    expect(next.observations.find((o) => o.sourceId === 'jp-smbc')?.observedAt).toBe(
      next.generatedAt,
    );
    expect(next.observations.find((o) => o.sourceId === 'jp-flat35')?.observedAt).toBe(
      next.generatedAt,
    );
  });
  it('rejects regressions and keeps old observations on total failure', async () => {
    const previous = await collectJapan(empty, fetcher, decAt);
    const next = await collectJapan(
      previous,
      async () => new Response(edit('2026年11月', '2026年10月')),
      '2026-12-03T06:00:00Z',
    );
    expect(next.observations).toEqual(previous.observations);
    expect(next.sources.every((s) => s.status === 'error')).toBe(true);
  });
  it('does not mix markets, currencies, duplicate sources or future observations', () => {
    expect(() => JpFeedSchema.parse({ ...empty, market: 'SG' })).toThrow();
    expect(() => JpFeedSchema.parse({ ...empty, currency: 'SGD' })).toThrow();
    const o = parseJapan('jp-mufg', mufg, at);
    expect(() => JpFeedSchema.parse({ ...empty, observations: [o, o] })).toThrow();
    expect(() =>
      JpFeedSchema.parse({
        ...empty,
        observations: [{ ...o, observedAt: '2026-11-04T06:00:00Z' }],
      }),
    ).toThrow();
    expect(japanMonth(new Date('2026-11-30T15:00:00Z'))).toBe('2026-12');
    expect(jpFreshness(o, new Date('2026-12-01T00:00:00Z'))).toBe('Previous publication month');
    expect(jpFreshness(o, new Date('2026-11-06T00:00:00Z'))).toBe('Check overdue');
  });
});
