import { describe, expect, it } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  parseBojPrimeHtml,
  parseMofJgbCsv,
  writeJapanBenchmarkSnapshot,
} from '../scripts/collect-jp-benchmarks';
import {
  JpBenchmarkSchema,
  JP_BENCHMARK_SOURCES,
  latestShortTermMostFrequent,
} from '../src/lib/japan-benchmarks';

const BOJ_FIXTURE = readFileSync('tests/fixtures/japan/boj-prime.html', 'utf8');
const MOF_FIXTURE = readFileSync('tests/fixtures/japan/mof-jgb.csv', 'utf8');

describe('Japan official macro benchmark collectors', () => {
  it('parses the real BOJ prime lending rate HTML fixture with ditto marks carried forward', () => {
    const entries = parseBojPrimeHtml(BOJ_FIXTURE);
    expect(entries.length).toBeGreaterThan(100);
    const latest = entries.at(-1)!;
    expect(latest.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(latest.longTermPrime).toBeGreaterThan(0);

    for (let i = 1; i < entries.length; i++) {
      expect(entries[i].effectiveDate > entries[i - 1].effectiveDate).toBe(true);
    }
  });

  it('parses the real MOF JGB CSV fixture accurately', () => {
    const entries = parseMofJgbCsv(MOF_FIXTURE);
    expect(entries.length).toBeGreaterThan(0);
    const latest = entries.at(-1)!;
    expect(latest.valueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(latest.y2).toBeGreaterThan(0);
    expect(latest.y5).toBeGreaterThan(0);
    expect(latest.y10).toBeGreaterThan(0);
    expect(latest.y20).toBeGreaterThan(0);
    expect(latest.y30).toBeGreaterThan(0);
  });

  it('validates the committed public/data/benchmarks/v1/JP/benchmarks.json snapshot', () => {
    const raw = JSON.parse(readFileSync('public/data/benchmarks/v1/JP/benchmarks.json', 'utf8'));
    const parsed = JpBenchmarkSchema.parse(raw);
    expect(parsed.market).toBe('JP');
    expect(parsed.bojPrime.source.url).toBe(JP_BENCHMARK_SOURCES.bojPrime.url);
    expect(parsed.mofJgb.source.url).toBe(JP_BENCHMARK_SOURCES.mofJgb.url);
    expect(parsed.mofJgb.latest.y10).toBeGreaterThan(0);

    const latestSt = latestShortTermMostFrequent(parsed);
    expect(latestSt).not.toBeNull();
    expect(latestSt!.rate).toBeGreaterThan(0);
    expect(latestSt!.rate).toBeLessThan(15);
  });

  it('fails closed on tampered BOJ HTML or MOF CSV', () => {
    expect(() => parseBojPrimeHtml('<html><body>no prime table</body></html>')).toThrow();
    expect(() => parseMofJgbCsv('Date,2Y,5Y\n2026/12/1,1.0,1.5\n')).toThrow();
    expect(() =>
      parseMofJgbCsv('Date,1Y,2Y,5Y,10Y,20Y,30Y\n2099/01/01,1.0,1.1,1.5,2.5,3.0,3.2\n'),
    ).toThrow(/Future MOF JGB date/);
    expect(() =>
      parseMofJgbCsv('Date,1Y,2Y,5Y,10Y,20Y,30Y\n2026/12/1,1.0,1.1,1.5,99.5,3.0,3.2\n'),
    ).toThrow();
  });

  it('prevents date regression when writing snapshots', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ratepro-jp-bench-'));
    try {
      const target = join(dir, 'benchmarks.json');
      const live = JpBenchmarkSchema.parse(
        JSON.parse(readFileSync('public/data/benchmarks/v1/JP/benchmarks.json', 'utf8')),
      );
      await writeJapanBenchmarkSnapshot(target, live);

      const regressed = structuredClone(live);
      regressed.mofJgb.latest.valueDate = '2020-01-01';
      regressed.mofJgb.recent = [regressed.mofJgb.latest];
      await expect(writeJapanBenchmarkSnapshot(target, regressed)).rejects.toThrow();

      const regressedBoj = structuredClone(live);
      regressedBoj.bojPrime.latest.effectiveDate = '2020-01-01';
      regressedBoj.bojPrime.recent = [regressedBoj.bojPrime.latest];
      await expect(writeJapanBenchmarkSnapshot(target, regressedBoj)).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
