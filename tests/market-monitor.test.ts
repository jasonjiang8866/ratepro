import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  latestJapanMoves,
  readChanges,
  readCoverage,
  readFixings,
} from '../src/lib/market-monitor';
import {
  CHANGE_HEADERS,
  OpenDataManifestSchema,
  toCsv,
  type OpenChangeRow,
} from '../src/lib/open-data';

const file = (path: string) => readFileSync(`public${path}`, 'utf8');
const manifest = OpenDataManifestSchema.parse(JSON.parse(file('/data/open/v1/manifest.json')));
const entry = (id: string) => manifest.datasets.find((d) => d.id === id)!;
const raw = (id: string) => JSON.parse(file(entry(id).path));

describe('market monitor data boundaries', () => {
  it.each(['SG', 'JP'] as const)('%s events match the published CSV byte for byte', (market) => {
    const meta = entry(`${market.toLowerCase()}-changes-csv`);
    const index = JSON.parse(file(`/data/analytics/v1/${market}/index.json`));
    const changes = readChanges(index, meta);
    expect(toCsv(CHANGE_HEADERS, changes.rows)).toBe(file(meta.path));
    expect(() => readChanges({ ...index, market: market === 'SG' ? 'JP' : 'SG' }, meta)).toThrow(
      /market/,
    );
  });

  it.each(['sg', 'jp'])('%s coverage counts published records independently of price', (market) => {
    const id = market + '-rates-json',
      rows = raw(id);
    const data = readCoverage(rows, entry(id));
    expect(data.total).toBe(entry(id).rows);
    expect(data.groups.reduce((n, g) => n + g.count, 0)).toBe(rows.count);
    // Input may include spread-only SG rows or JP before-discount rates. No prices enter the chart.
    expect(data.groups.every((g) => Object.keys(g).sort().join(',') === 'bank,basis,count')).toBe(
      true,
    );
    expect(data.institutions).toBe(new Set(rows.rows.map((r: { bank: string }) => r.bank)).size);
  });

  it('rejects swapped markets, incompatible pricing bases and mismatched catalog revisions', () => {
    const jp = raw('jp-rates-json'),
      meta = entry('jp-rates-json');
    expect(() => readCoverage(jp, entry('sg-rates-json'))).toThrow();
    expect(() =>
      readCoverage(
        { ...jp, rows: [{ bank: 'Bank', rate_basis: 'sora-spread' }], count: 1 },
        { ...meta, rows: 1 },
      ),
    ).toThrow();
    expect(() => readCoverage(jp, { ...meta, updatedAt: '2000-01-01T00:00:00.000Z' })).toThrow(
      /snapshot/,
    );
  });

  it('preserves missing SORA days, rejects duplicate dates and supports an empty series', () => {
    const id = 'sg-sora-json',
      source = raw(id),
      meta = entry(id);
    const row = { ...source.rows[0], value_date: '2026-10-02' };
    const later = { ...row, value_date: '2026-10-05' };
    const two = { ...source, count: 2, rows: [row, later] };
    expect(readFixings(two, { ...meta, rows: 2 }).rows.map((p) => p.value_date)).toEqual([
      row.value_date,
      later.value_date,
    ]);
    expect(() => readFixings({ ...two, rows: [row, row] }, { ...meta, rows: 2 })).toThrow(
      /ascending/,
    );
    expect(readFixings({ ...source, count: 0, rows: [] }, { ...meta, rows: 0 }).rows).toEqual([]);
  });

  it('groups the latest numeric rate day by institution AND basis and preserves unobserved groups', () => {
    const move = (part: Partial<OpenChangeRow>): OpenChangeRow => ({
      event_id: 'example',
      source_id: 'example',
      observed_at: '2026-12-01T01:00:00Z',
      product_id: 'sample',
      product_name: 'Sample product',
      rate_type: 'Variable',
      delta_bps: 25,
      latest_rate_pct: null,
      market: 'JP',
      bank: 'Bank A',
      calendar_date: '2026-12-01',
      basis: 'applied-rate',
      kind: 'rate-up',
      delta_pct: 0.25,
      ...part,
    });
    const values = [
      move({ kind: 'terms-change', delta_pct: null, calendar_date: '2026-12-02' }),
      move({}),
      move({ basis: 'standard-rate', kind: 'rate-down', delta_pct: -0.2 }),
      move({ market: 'SG', basis: 'sora-spread' }),
      move({ calendar_date: '2026-11-01' }),
    ];
    const groups = [{ bank: 'Flat 35', basis: 'most-frequent-rate', count: 1 }];
    const result = latestJapanMoves(values, groups);
    expect(result.day).toBe('2026-12-01');
    expect(result.total).toBe(2);
    expect(result.groups).toEqual([
      { bank: 'Bank A', basis: 'applied-rate', up: 1, down: 0 },
      { bank: 'Bank A', basis: 'standard-rate', up: 0, down: 1 },
      { bank: 'Flat 35', basis: 'most-frequent-rate', up: 0, down: 0 },
    ]);
    expect(latestJapanMoves([], groups).day).toBeUndefined();
  });
});
