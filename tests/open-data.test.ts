import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateOpenDataBundle } from '../scripts/build-open-data';
import { OpenDataManifestSchema, escapeCsvCell, escapeXml, toCsv } from '../src/lib/open-data';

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

    // llms.txt references manifest, honesty rules, and both markets.
    const llms = readFileSync('public/llms.txt', 'utf8');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/manifest.json');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/sg-rates.csv');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/jp-rates.csv');
    expect(llms).toContain('https://isuperloan.com/data/open/v1/feeds/jp-changes.xml');
    expect(llms).toContain('Never average or rank across different pricing bases');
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
