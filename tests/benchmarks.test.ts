import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  MAS_SORA_SOURCE,
  SoraBenchmarkSchema,
  compareRatesWithBenchmark,
  effectiveStageRate,
  isSoraStale,
  offerPaymentWithBenchmark,
  type SoraFixing,
} from '../src/lib/benchmarks';
import { FeedSchema, type Offer } from '../src/lib/schema';
import {
  buildMasSoraForm,
  collectMasSora,
  parseMasSoraCsv,
  soraQueryWindow,
  writeSoraSnapshot,
} from '../scripts/collect-sora';

const masCsv = readFileSync(new URL('fixtures/mas-sora.csv', import.meta.url), 'utf8');
const publishedFeed = FeedSchema.parse(
  JSON.parse(readFileSync(new URL('../public/data/rates.json', import.meta.url), 'utf8')),
);

const sampleFixing: SoraFixing = {
  valueDate: '2026-11-27',
  publicationDate: '2026-11-30',
  sora: 1.4045,
  comp1m: 1.5851,
  comp3m: 1.3909,
  comp6m: 1.285,
};

const minimalFormHtml = `<!doctype html><html><body>
<input type="hidden" id="__VIEWSTATE" value="vs-token" />
<input type="hidden" id="__VIEWSTATEGENERATOR" value="A969171E" />
<input type="hidden" id="__EVENTVALIDATION" value="ev-token" />
<input id="cb13" name="ctl00$ContentPlaceHolder1$ColumnsCheckBoxList$13" type="checkbox" /><label for="cb13">SORA</label>
<input id="cb15" name="ctl00$ContentPlaceHolder1$ColumnsCheckBoxList$15" type="checkbox" /><label for="cb15">1-month Compounded SORA</label>
<input id="cb16" name="ctl00$ContentPlaceHolder1$ColumnsCheckBoxList$16" type="checkbox" /><label for="cb16">3-month Compounded SORA</label>
<input id="cb17" name="ctl00$ContentPlaceHolder1$ColumnsCheckBoxList$17" type="checkbox" /><label for="cb17">6-month Compounded SORA</label>
</body></html>`;

describe('MAS SORA CSV parser & collector', () => {
  it('parses official MAS Domestic Interest Rates CSV with carry-forward dates and footnotes', () => {
    const rows = parseMasSoraCsv(masCsv, '2026-12-01T00:00:00Z');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      valueDate: '2026-10-29',
      publicationDate: '2026-10-30',
      sora: 1.507,
      comp1m: 1.329,
      comp3m: 1.2748,
      comp6m: 1.217,
    });
    expect(rows.at(-1)).toEqual(sampleFixing);
  });

  it('fails closed on maintenance HTML, missing columns, future dates, duplicates, and out-of-range values', () => {
    expect(() => parseMasSoraCsv('<html>This site is under maintenance</html>')).toThrow();
    expect(() =>
      parseMasSoraCsv(
        masCsv.replace('Compound SORA - 3 month', 'Other Rate'),
        '2026-12-01T00:00:00Z',
      ),
    ).toThrow();
    expect(() => parseMasSoraCsv(masCsv, '2026-11-01T00:00:00Z')).toThrow(/Future/);
    expect(() =>
      parseMasSoraCsv(masCsv.replace('1.5851', '-0.5'), '2026-12-01T00:00:00Z'),
    ).toThrow();
    expect(() =>
      parseMasSoraCsv(
        masCsv.replace(',,27,30 Nov 2026', ',,26,27 Nov 2026'),
        '2026-12-01T00:00:00Z',
      ),
    ).toThrow(/Duplicate/);
  });

  it('computes a 3-month SGT lookback window cleanly across year boundaries', () => {
    expect(soraQueryWindow(new Date('2026-01-15T01:00:00Z'))).toEqual({
      startYear: '2025',
      startMonth: '11',
      endYear: '2026',
      endMonth: '1',
    });
    expect(soraQueryWindow(new Date('2026-12-01T01:00:00Z'))).toEqual({
      startYear: '2026',
      startMonth: '10',
      endYear: '2026',
      endMonth: '12',
    });
  });

  it('resolves form fields by label text and rejects missing form tokens', () => {
    const form = buildMasSoraForm(minimalFormHtml, new Date('2026-12-01T01:00:00Z'));
    expect(form.get('__VIEWSTATE')).toBe('vs-token');
    expect(form.get('ctl00$ContentPlaceHolder1$ColumnsCheckBoxList$15')).toBe('on');
    expect(form.get('ctl00$ContentPlaceHolder1$ColumnsCheckBoxList$16')).toBe('on');
    expect(form.get('ctl00$ContentPlaceHolder1$Button2')).toBe('Download');
    expect(() => buildMasSoraForm('<html>Maintenance</html>')).toThrow(/Missing MAS form token/);
  });

  it('executes bounded two-step collection and rejects non-CSV responses', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(minimalFormHtml, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(masCsv, {
          status: 200,
          headers: { 'content-type': 'text/csv; charset=utf-8' },
        }),
      );
    const snapshot = await collectMasSora(fetcher, new Date('2026-12-01T01:00:00Z'));
    expect(snapshot.latest).toEqual(sampleFixing);
    expect(snapshot.recent).toHaveLength(4);
    expect(snapshot.source.url).toBe(MAS_SORA_SOURCE.url);
    expect(fetcher).toHaveBeenCalledTimes(2);

    const htmlErrorFetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(minimalFormHtml, { status: 200 }))
      .mockResolvedValueOnce(
        new Response('<html>Maintenance</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      );
    await expect(
      collectMasSora(htmlErrorFetcher, new Date('2026-12-01T01:00:00Z')),
    ).rejects.toThrow(/text\/csv/);
  });

  it('writes atomically and rejects value-date regressions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratepro-sora-'));
    const path = join(dir, 'sora.json');
    try {
      const newer = SoraBenchmarkSchema.parse({
        version: 1,
        market: 'SG',
        source: { ...MAS_SORA_SOURCE },
        observedAt: '2026-12-01T01:00:00.000Z',
        csvSha256: 'a'.repeat(64),
        latest: sampleFixing,
        recent: [sampleFixing],
      });
      await writeSoraSnapshot(path, newer);
      expect(JSON.parse(await readFile(path, 'utf8')).latest.valueDate).toBe('2026-11-27');

      const olderFixing: SoraFixing = {
        ...sampleFixing,
        valueDate: '2026-11-26',
        publicationDate: '2026-11-27',
      };
      const older = SoraBenchmarkSchema.parse({
        ...newer,
        latest: olderFixing,
        recent: [olderFixing],
      });
      await expect(writeSoraSnapshot(path, older)).rejects.toThrow(/regressed/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Illustrative SORA rate & payment calculation', () => {
  const sbi2y = publishedFeed.offers.find((o) => o.id === 'sbi-sora-2y')!;
  const citiLarge = publishedFeed.offers.find((o) => o.id === 'citi-citigold-sora-large')!;
  const maybankFixed = publishedFeed.offers.find((o) => o.id === 'maybank-fixed-2y')!;
  const maybankBuc = publishedFeed.offers.find((o) => o.id === 'maybank-sora-1m-buc')!;

  it('keeps formula-only behavior unchanged when fixing is null', () => {
    expect(effectiveStageRate(sbi2y.stages[0], sbi2y, null)).toEqual({
      rate: null,
      source: 'published',
      floorApplied: false,
    });
    expect(offerPaymentWithBenchmark(sbi2y, 500_000, 25, null).monthly).toBeNull();
  });

  it('computes illustrative all-in rates with stress shift and respects bank rateFloor', () => {
    // 3M SORA 1.3909% + 0.50% spread = 1.8909%
    expect(effectiveStageRate(sbi2y.stages[0], sbi2y, sampleFixing, 0)).toMatchObject({
      rate: 1.8909,
      source: 'illustrative-sora',
      floorApplied: false,
    });
    // Stress +100 bps -> 2.3909% + 0.50% = 2.8909%
    expect(effectiveStageRate(sbi2y.stages[0], sbi2y, sampleFixing, 100).rate).toBe(2.8909);
    // Fixed packages are untouched by SORA stress
    expect(effectiveStageRate(maybankFixed.stages[0], maybankFixed, sampleFixing, 200)).toEqual({
      rate: 3.3,
      source: 'published',
      floorApplied: false,
    });
    // Citi rate floor (0.85%) kicks in when stressed SORA drops to 0% and spread is 0.45%
    const floored = effectiveStageRate(citiLarge.stages[0], citiLarge, sampleFixing, -200);
    expect(floored.floorApplied).toBe(true);
    expect(floored.rate).toBe(0.85);
  });

  it('sorts SORA and fixed offers together only when fixing is provided, and still blocks BUC payment estimates', () => {
    // Without fixing: fixed (3.30%) sorts before formula-only (null)
    expect(compareRatesWithBenchmark(maybankFixed, sbi2y, false, null)).toBeLessThan(0);
    // With fixing: SBI 1.8909% sorts before Maybank fixed 3.30%
    expect(compareRatesWithBenchmark(maybankFixed, sbi2y, false, sampleFixing)).toBeGreaterThan(0);
    // Completed SORA offer gets illustrative payment; BUC SORA stays null
    const completedPay = offerPaymentWithBenchmark(sbi2y, 500_000, 25, sampleFixing, 0);
    expect(completedPay.illustrative).toBe(true);
    expect(completedPay.monthly).toBeGreaterThan(2000);
    expect(offerPaymentWithBenchmark(maybankBuc, 500_000, 25, sampleFixing, 0).monthly).toBeNull();
  });

  it('flags SORA fixings older than 7 days as stale', () => {
    expect(isSoraStale(sampleFixing, Date.parse('2026-12-01T09:00:00+08:00'))).toBe(false);
    expect(isSoraStale(sampleFixing, Date.parse('2026-12-10T09:00:00+08:00'))).toBe(true);
  });
});
