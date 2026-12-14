import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import {
  BojPrimeEntrySchema,
  JP_BENCHMARK_SOURCES,
  JpBenchmarkSchema,
  MofJgbEntrySchema,
  type BojPrimeEntry,
  type JpBenchmark,
  type MofJgbEntry,
} from '../src/lib/japan-benchmarks';
import { curlFetch } from './curl-fetch';
import { retrieve } from './retrieval';

const BOJ_MONTHS: Record<string, string> = {
  jan: '01',
  'jan.': '01',
  feb: '02',
  'feb.': '02',
  mar: '03',
  'mar.': '03',
  apr: '04',
  'apr.': '04',
  may: '05',
  jun: '06',
  'jun.': '06',
  june: '06',
  jul: '07',
  'jul.': '07',
  july: '07',
  aug: '08',
  'aug.': '08',
  sep: '09',
  'sep.': '09',
  sept: '09',
  'sept.': '09',
  oct: '10',
  'oct.': '10',
  nov: '11',
  'nov.': '11',
  dec: '12',
  'dec.': '12',
};

function cleanCell(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function validIsoDate(iso: string, label: string): string {
  if (Number.isNaN(Date.parse(iso)) || !new Date(iso).toISOString().startsWith(iso)) {
    throw Error(`Calendar-invalid ${label} date: ${iso}`);
  }
  return iso;
}

function parseBojRate(raw: string, prev: number | null, nullable: boolean): number | null {
  const text = cleanCell(raw);
  if (text === '↓') {
    if (prev === null && !nullable) throw Error('BOJ ditto mark without prior numeric rate');
    return prev;
  }
  if (/^not applicable\b/i.test(text) || text === '-' || text === '—') {
    if (!nullable) throw Error(`Unexpected non-numeric BOJ rate: ${text}`);
    return null;
  }
  // BOJ cells can include historical parenthetical date notes like "1.500(2000 Aug. 24) 4".
  const match = text.match(/^(-?\d+(?:\.\d+)?)(?:\s|\(|$)/);
  if (!match) throw Error(`Unrecognized BOJ rate cell: ${text}`);
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < -5 || value > 30) {
    throw Error(`Out-of-range BOJ rate: ${text}`);
  }
  return value;
}

export function parseBojPrimeHtml(
  html: string,
  nowIso = new Date().toISOString(),
): BojPrimeEntry[] {
  const $ = load(html);
  const table = $('table').first();
  if (!table.length) throw Error('Missing BOJ Prime Lending Rates table');

  const headerText = cleanCell(table.find('tr').slice(0, 2).text());
  if (
    !headerText.includes('Short-Term Prime Lending Rates') ||
    !headerText.includes('Long-Term Prime Lending Rates') ||
    !headerText.includes('Most Frequent')
  ) {
    throw Error('Unexpected BOJ Prime Lending Rates table header');
  }

  const maxDay = new Date(Date.parse(nowIso) + 24 * 3600_000).toISOString().slice(0, 10);
  let currentYear = '';
  let prevMostFreq: number | null = null;
  let prevHighest: number | null = null;
  let prevLowest: number | null = null;
  let prevLongTerm: number | null = null;

  const byDate = new Map<string, BojPrimeEntry>();

  table.find('tr').each((_, tr) => {
    const cells = $(tr)
      .children('th,td')
      .toArray()
      .map((c) => cleanCell($(c).text()));
    if (cells.length !== 5) return;
    const [dateCell, mostFreqCell, highCell, lowCell, longCell] = cells;
    if (/^effective/i.test(dateCell) || /^most frequent/i.test(dateCell)) return;

    const match = dateCell.match(/^(?:(20\d{2})\s+)?([A-Za-z]+\.?)\s*(\d{1,2})$/);
    if (!match) throw Error(`Malformed BOJ effective date: ${dateCell}`);
    if (match[1]) currentYear = match[1];
    const month = BOJ_MONTHS[match[2].toLowerCase()];
    if (!currentYear || !month) throw Error(`Unknown BOJ year/month: ${dateCell}`);

    const effectiveDate = validIsoDate(
      `${currentYear}-${month}-${match[3].padStart(2, '0')}`,
      'BOJ',
    );
    if (effectiveDate > maxDay) throw Error(`Future BOJ effective date rejected: ${effectiveDate}`);

    const shortTermMostFrequent = parseBojRate(mostFreqCell, prevMostFreq, true);
    const shortTermHighest = parseBojRate(highCell, prevHighest, false)!;
    const shortTermLowest = parseBojRate(lowCell, prevLowest, false)!;
    const longTermPrime = parseBojRate(longCell, prevLongTerm, false)!;

    prevMostFreq = shortTermMostFrequent;
    prevHighest = shortTermHighest;
    prevLowest = shortTermLowest;
    prevLongTerm = longTermPrime;

    byDate.set(
      effectiveDate,
      BojPrimeEntrySchema.parse({
        effectiveDate,
        shortTermMostFrequent,
        shortTermHighest,
        shortTermLowest,
        longTermPrime,
      }),
    );
  });

  const sorted = [...byDate.values()].sort((a, b) =>
    a.effectiveDate.localeCompare(b.effectiveDate),
  );
  if (sorted.length < 5) throw Error('Too few BOJ Prime Lending Rate entries parsed');
  return sorted;
}

function parseJgbCell(raw: string, tenor: string): number {
  const clean = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(clean)) throw Error(`Invalid MOF JGB ${tenor} yield: ${clean}`);
  const value = Number(clean);
  if (!Number.isFinite(value) || value < -5 || value > 30) {
    throw Error(`Out-of-range MOF JGB ${tenor} yield: ${clean}`);
  }
  return value;
}

export function parseMofJgbCsv(csvText: string, nowIso = new Date().toISOString()): MofJgbEntry[] {
  const lines = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const headerIdx = lines.findIndex((line) => line.startsWith('Date,1Y,2Y,'));
  if (headerIdx < 0) throw Error('Missing expected MOF JGB CSV column header');

  const cols = lines[headerIdx].split(',').map((c) => c.trim());
  const idx2 = cols.indexOf('2Y');
  const idx5 = cols.indexOf('5Y');
  const idx10 = cols.indexOf('10Y');
  const idx20 = cols.indexOf('20Y');
  const idx30 = cols.indexOf('30Y');
  if ([idx2, idx5, idx10, idx20, idx30].some((i) => i < 0)) {
    throw Error('Incomplete MOF JGB CSV tenor columns');
  }

  const maxDay = new Date(Date.parse(nowIso) + 24 * 3600_000).toISOString().slice(0, 10);
  const byDate = new Map<string, MofJgbEntry>();

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith(',') || line.startsWith('"')) {
      if (byDate.size > 0) break;
      continue;
    }
    const cells = lines[i].split(',');
    const dateMatch = cells[0].trim().match(/^(20\d{2})\/(\d{1,2})\/(\d{1,2})$/);
    if (!dateMatch) throw Error(`Malformed MOF JGB date at line ${i + 1}: ${cells[0]}`);
    const valueDate = validIsoDate(
      `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`,
      'MOF JGB',
    );
    if (valueDate > maxDay) throw Error(`Future MOF JGB date rejected: ${valueDate}`);
    if (byDate.has(valueDate)) throw Error(`Duplicate MOF JGB date: ${valueDate}`);

    byDate.set(
      valueDate,
      MofJgbEntrySchema.parse({
        valueDate,
        y2: parseJgbCell(cells[idx2] ?? '', '2Y'),
        y5: parseJgbCell(cells[idx5] ?? '', '5Y'),
        y10: parseJgbCell(cells[idx10] ?? '', '10Y'),
        y20: parseJgbCell(cells[idx20] ?? '', '20Y'),
        y30: parseJgbCell(cells[idx30] ?? '', '30Y'),
      }),
    );
  }

  const sorted = [...byDate.values()].sort((a, b) => a.valueDate.localeCompare(b.valueDate));
  if (!sorted.length) throw Error('No JGB observations found in MOF CSV');
  return sorted;
}

export async function collectJapanBenchmarks(
  fetcher: typeof fetch = curlFetch,
  now = new Date(),
): Promise<JpBenchmark> {
  const observedAt = now.toISOString();
  const bojBytes = await retrieve(JP_BENCHMARK_SOURCES.bojPrime.url, fetcher, 20_000, () => {});
  const jgbBytes = await retrieve(JP_BENCHMARK_SOURCES.mofJgb.url, fetcher, 20_000, () => {});

  const bojHtml = new TextDecoder('utf-8', { fatal: true }).decode(bojBytes);
  const jgbCsv = new TextDecoder('utf-8').decode(jgbBytes);

  const primeEntries = parseBojPrimeHtml(bojHtml, observedAt);
  const jgbEntries = parseMofJgbCsv(jgbCsv, observedAt);

  const recentPrime = primeEntries.slice(-24);
  const recentJgb = jgbEntries.slice(-31);

  return JpBenchmarkSchema.parse({
    version: 1,
    market: 'JP',
    observedAt,
    bojPrime: {
      source: { ...JP_BENCHMARK_SOURCES.bojPrime },
      htmlSha256: createHash('sha256').update(bojBytes).digest('hex'),
      latest: recentPrime.at(-1)!,
      recent: recentPrime,
    },
    mofJgb: {
      source: { ...JP_BENCHMARK_SOURCES.mofJgb },
      csvSha256: createHash('sha256').update(jgbBytes).digest('hex'),
      latest: recentJgb.at(-1)!,
      recent: recentJgb,
    },
  });
}

export async function writeJapanBenchmarkSnapshot(path: string, snapshot: JpBenchmark) {
  const validated = JpBenchmarkSchema.parse(snapshot);
  try {
    const existing = JpBenchmarkSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    if (
      validated.bojPrime.latest.effectiveDate < existing.bojPrime.latest.effectiveDate ||
      validated.mofJgb.latest.valueDate < existing.mofJgb.latest.valueDate
    ) {
      throw Error('Japan benchmark date regressed; retained previous snapshot');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path + '.tmp', JSON.stringify(validated, null, 2) + '\n');
  await rename(path + '.tmp', path);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes('--check');
  const outPath = 'public/data/benchmarks/v1/JP/benchmarks.json';
  const snapshot = await collectJapanBenchmarks();
  console.log(
    `jp-benchmarks: ok — BOJ ST Prime ${snapshot.bojPrime.latest.shortTermMostFrequent ?? snapshot.bojPrime.latest.shortTermLowest}% / LT Prime ${snapshot.bojPrime.latest.longTermPrime}% (${snapshot.bojPrime.latest.effectiveDate}); MOF 10Y JGB ${snapshot.mofJgb.latest.y10.toFixed(3)}% (${snapshot.mofJgb.latest.valueDate})`,
  );
  if (!checkOnly) {
    await writeJapanBenchmarkSnapshot(outPath, snapshot);
    console.log(`Wrote ${outPath}`);
  }
}
