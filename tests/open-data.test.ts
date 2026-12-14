import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateOpenDataBundle } from '../scripts/build-open-data';
import { OpenDataManifestSchema, escapeCsvCell, escapeXml, toCsv } from '../src/lib/open-data';
import {
  OpenArchiveManifestSchema,
  OpenHealthSchema,
  buildDateRangeDiff,
  historyDates,
  parseCsv,
} from '../src/lib/open-data-health';

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('Open Data v1 exports, Atom feeds and llms.txt', () => {
  it('escapes RFC-4180 CSV cells and XML entities safely', () => {
    expect(escapeCsvCell('plain')).toBe('plain');
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvCell(null)).toBe('');
    expect(toCsv(['a', 'b'], [{ a: 'x,y', b: 1 }])).toBe('a,b\n"x,y",1\n');
    expect(escapeXml(`<tag attr="a&b">'c'</tag>`)).toBe(
      '&lt;tag attr=&quot;a&amp;b&quot;&gt;&apos;c&apos;&lt;/tag&gt;',
    );
  });

  it('builds a deterministic, validated Open Data bundle matching published public/ files', () => {
    const bundle = generateOpenDataBundle({
      sgFeed: readJson('public/data/rates.json'),
      sgSora: readJson('public/data/benchmarks/v1/SG/sora.json'),
      jpFeed: readJson('public/data/rates-jp.json'),
      sgAnalytics: readJson('public/data/analytics/v1/SG/index.json'),
      jpAnalytics: readJson('public/data/analytics/v1/JP/index.json'),
    });

    const repeat = generateOpenDataBundle({
      sgFeed: readJson('public/data/rates.json'),
      sgSora: readJson('public/data/benchmarks/v1/SG/sora.json'),
      jpFeed: readJson('public/data/rates-jp.json'),
      sgAnalytics: readJson('public/data/analytics/v1/SG/index.json'),
      jpAnalytics: readJson('public/data/analytics/v1/JP/index.json'),
    });
    expect(repeat.files).toEqual(bundle.files);

    const publishedManifest = OpenDataManifestSchema.parse(
      readJson('public/data/open/v1/manifest.json'),
    );
    expect(publishedManifest).toEqual(bundle.manifest);

    // Every manifest dataset matches its published file bytes and SHA-256 digest.
    for (const dataset of publishedManifest.datasets) {
      const content = readFileSync(`public${dataset.path}`, 'utf8');
      expect(Buffer.byteLength(content, 'utf8')).toBe(dataset.bytes);
      const digest = createHash('sha256').update(content, 'utf8').digest('hex');
      expect(digest).toBe(dataset.sha256);
    }

    // SORA spread-only rows must never invent numeric initial_rate_pct in SG CSV/JSON.
    const sgJson = readJson('public/data/open/v1/sg-rates.json');
    const soraRows = sgJson.rows.filter(
      (r: { benchmark_name: string | null }) => r.benchmark_name === 'SORA',
    );
    expect(soraRows.length).toBeGreaterThan(0);
    expect(
      soraRows.every((r: { initial_rate_pct: number | null }) => r.initial_rate_pct === null),
    ).toBe(true);

    // JP export preserves all 3 distinct pricing bases (MUFG applied, SMBC standard, Flat 35 most-frequent).
    const jpJson = readJson('public/data/open/v1/jp-rates.json');
    const jpBases = new Set(jpJson.rows.map((r: { rate_basis: string }) => r.rate_basis));
    expect(jpBases).toEqual(new Set(['applied-rate', 'standard-rate', 'most-frequent-rate']));
    const auRows = jpJson.rows.filter((r: { source_id: string }) => r.source_id === 'jp-au-jibun');
    expect(auRows).toHaveLength(2);
    for (const row of auRows) {
      expect(row).toMatchObject({
        rate_basis: 'applied-rate',
        reference_rate_pct: expect.any(Number),
        source_url: 'https://www.jibunbank.co.jp/products/homeloan/rate/',
      });
      expect(row.annual_rate_pct).toBeLessThan(row.reference_rate_pct);
    }

    const docomoRows = jpJson.rows.filter(
      (r: { source_id: string }) => r.source_id === 'jp-docomo-smtb',
    );
    expect(new Set(docomoRows.map((r: { purpose: string }) => r.purpose))).toEqual(
      new Set(['Purchase', 'Refinance']),
    );
    for (const row of docomoRows) {
      expect(row).toMatchObject({
        bank: 'DOCOMO SMTB Net Bank',
        rate_basis: 'applied-rate',
        rate_basis_label: expect.stringContaining('Minimum'),
        term: expect.stringContaining('LTV'),
        source_url: 'https://www.netbk.co.jp/contents/lineup/home-loan/real/kinri/',
      });
      expect(row.annual_rate_pct).toBeLessThan(row.reference_rate_pct);
    }

    // Atom feeds are well-formed UTF-8 Atom 1.0 XML with strictly market-isolated entries.
    const sgAtom = readFileSync('public/data/open/v1/feeds/sg-changes.xml', 'utf8');
    const jpAtom = readFileSync('public/data/open/v1/feeds/jp-changes.xml', 'utf8');
    expect(sgAtom).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(sgAtom).toContain('urn:ratepro:event:SG:');
    expect(sgAtom).not.toContain('urn:ratepro:event:JP:');
    expect(jpAtom).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(jpAtom).toContain('urn:ratepro:event:JP:');
    expect(jpAtom).not.toContain('urn:ratepro:event:SG:');

    // llms.txt & llms-full.txt reference manifest, honesty rules, and both markets.
    const llms = readFileSync('public/llms.txt', 'utf8');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/manifest.json');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/datapackage.json');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/health.json');
    expect(llms).toContain('https://isuperloan.com/llms-full.txt');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/sg-rates.csv');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/jp-rates.csv');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/feeds/jp-changes.xml');
    expect(llms).toContain('Never average or rank across different pricing bases');

    const llmsFull = readFileSync('public/llms-full.txt', 'utf8');
    expect(llmsFull).toContain('MAS SORA');
    expect(llmsFull).toContain('Japan — Applied Rates');
    expect(llmsFull).toContain('Japan — Standard Rates');
    expect(llmsFull).toContain('Japan — Most-Frequent Rates');

    // Combined Atom feed merges SG and JP explicitly tagged.
    const allAtom = readFileSync('public/data/open/v1/feeds/all-changes.xml', 'utf8');
    expect(allAtom).toContain('[SG]');
    expect(allAtom).toContain('[JP]');

    // Frictionless Data Package and exported JSON Schemas are valid.
    const pkg = readJson('public/data/open/v1/datapackage.json');
    expect(pkg.profile).toBe('tabular-data-package');
    expect(pkg.resources).toHaveLength(publishedManifest.datasets.length);
    for (const schemaPath of publishedManifest.schemas) {
      const schemaDoc = readJson(`public${schemaPath}`);
      expect(schemaDoc.$id).toBe(`https://isuperloan.com${schemaPath}`);
      expect(schemaDoc.type).toBe('object');
    }
  });

  it('validates published archive-manifest, full history CSVs, 30-day collector health, and date-to-date diff engine', () => {
    const archive = OpenArchiveManifestSchema.parse(
      readJson('public/data/open/v1/archive-manifest.json'),
    );
    for (const dataset of archive.datasets) {
      const content = readFileSync(`public${dataset.path}`, 'utf8');
      expect(Buffer.byteLength(content, 'utf8')).toBe(dataset.bytes);
      const digest = createHash('sha256').update(content, 'utf8').digest('hex');
      expect(digest).toBe(dataset.sha256);
    }

    const health = OpenHealthSchema.parse(readJson('public/data/open/v1/health.json'));
    expect(health.windowDays).toBe(30);
    expect(health.markets.SG.sources.length).toBeGreaterThanOrEqual(8);
    expect(health.markets.JP.sources.length).toBeGreaterThanOrEqual(4);
    expect(health.markets.SG.sources.every((s) => s.daily.length === 30)).toBe(true);
    expect(health.markets.JP.sources.every((s) => s.daily.length === 30)).toBe(true);

    // Parse real JP history CSV and verify Dec 1 rate-day diff via buildDateRangeDiff.
    const jpHistory = parseCsv(readFileSync('public/data/open/v1/jp-history.csv', 'utf8'));
    const dates = historyDates(jpHistory);
    expect(dates.length).toBeGreaterThan(5);
    const diff = buildDateRangeDiff(jpHistory, dates[0], dates.at(-1)!);
    expect(diff.counts['rate-up']).toBeGreaterThan(0);
    expect(diff.counts['rate-down']).toBeGreaterThan(0);

    // Synthetic edge cases: added, removed, basis-changed, and quoted CSV fields.
    const synthetic = parseCsv(
      'observed_at,calendar_date,source_id,bank,product_id,product_name,rate_type,basis,value_pct\n' +
        '2026-11-01T01:00:00Z,2026-11-01,s1,"Bank, A",p1,Prod 1,Fixed,applied-rate,1.500\n' +
        '2026-11-01T01:00:00Z,2026-11-01,s1,"Bank, A",p2,Prod 2,Fixed,applied-rate,2.000\n' +
        '2026-11-01T01:00:00Z,2026-11-01,s1,"Bank, A",p3,Prod 3,Fixed,standard-rate,3.000\n' +
        '2026-12-01T01:00:00Z,2026-12-01,s1,"Bank, A",p1,Prod 1,Fixed,applied-rate,1.750\n' +
        '2026-12-01T01:00:00Z,2026-12-01,s1,"Bank, A",p3,Prod 3,Fixed,applied-rate,1.800\n' +
        '2026-12-01T01:00:00Z,2026-12-01,s1,"Bank, A",p4,Prod 4,Fixed,applied-rate,2.200\n',
    );
    const synDiff = buildDateRangeDiff(synthetic, '2026-11-01', '2026-12-01');
    expect(synDiff.counts).toEqual({
      'rate-up': 1,
      'rate-down': 0,
      unchanged: 0,
      added: 1,
      removed: 1,
      'basis-changed': 1,
    });
    const basisChangedRow = synDiff.groups
      .flatMap((g) => g.rows)
      .find((r) => r.productId === 'p3')!;
    expect(basisChangedRow.deltaBps).toBeNull();
  });

  it('rejects mismatched market analytics fail-closed', () => {
    expect(() =>
      generateOpenDataBundle({
        sgFeed: readJson('public/data/rates.json'),
        sgSora: readJson('public/data/benchmarks/v1/SG/sora.json'),
        jpFeed: readJson('public/data/rates-jp.json'),
        sgAnalytics: readJson('public/data/analytics/v1/JP/index.json'),
        jpAnalytics: readJson('public/data/analytics/v1/JP/index.json'),
      }),
    ).toThrow(/mismatch/i);
  });
});
