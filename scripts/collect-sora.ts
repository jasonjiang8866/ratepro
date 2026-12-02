import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { MAX_BYTES } from '../src/lib/data';
import {
  MAS_SORA_SOURCE,
  SoraBenchmarkSchema,
  SoraFixingSchema,
  type SoraBenchmark,
  type SoraFixing,
} from '../src/lib/benchmarks';
import { fetchBytes } from '../src/lib/sync';

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

const REQUIRED_COLUMNS = [
  'SORA',
  '1-month Compounded SORA',
  '3-month Compounded SORA',
  '6-month Compounded SORA',
] as const;

function parseDayMonthYear(text: string): string {
  const match = text.trim().match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
  if (!match) throw Error(`Invalid MAS publication date: ${text}`);
  const month = MONTHS[match[2].toLowerCase()];
  if (!month) throw Error(`Unknown MAS month: ${match[2]}`);
  const day = match[1].padStart(2, '0');
  const iso = `${match[3]}-${month}-${day}`;
  if (Number.isNaN(Date.parse(iso)) || !new Date(iso).toISOString().startsWith(iso)) {
    throw Error(`Calendar-invalid MAS date: ${iso}`);
  }
  return iso;
}

function parseRateCell(raw: string, label: string, nullable = false): number | null {
  const clean = raw.trim();
  if (!clean || clean === '-' || clean.toLowerCase() === 'na' || clean.toLowerCase() === 'n.a.') {
    if (nullable) return null;
    throw Error(`Missing MAS ${label} rate`);
  }
  if (!/^\d+(?:\.\d+)?$/.test(clean)) throw Error(`Invalid MAS ${label} rate: ${clean}`);
  const value = Number(clean);
  if (!Number.isFinite(value) || value < 0 || value > 30) {
    throw Error(`Out-of-range MAS ${label} rate: ${clean}`);
  }
  return value;
}

export function parseMasSoraCsv(csvText: string, nowIso = new Date().toISOString()): SoraFixing[] {
  const lines = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (!lines.some((line) => line.includes('MAS: Financial Database - Domestic Interest Rates'))) {
    throw Error('Missing MAS Domestic Interest Rates header');
  }
  const headerIdx = lines.findIndex(
    (line) =>
      line.startsWith('SORA Value Date,,,SORA Publication Date,SORA,') &&
      line.includes('Compound SORA - 1 month') &&
      line.includes('Compound SORA - 3 month'),
  );
  if (headerIdx < 0) throw Error('Missing expected MAS SORA CSV column header');

  const headerCells = lines[headerIdx].split(',').map((c) => c.trim());
  const pubIdx = headerCells.indexOf('SORA Publication Date');
  const soraIdx = headerCells.indexOf('SORA');
  const m1Idx = headerCells.indexOf('Compound SORA - 1 month');
  const m3Idx = headerCells.indexOf('Compound SORA - 3 month');
  const m6Idx = headerCells.indexOf('Compound SORA - 6 month');
  if ([pubIdx, soraIdx, m1Idx, m3Idx].some((idx) => idx < 0)) {
    throw Error('Incomplete MAS SORA CSV columns');
  }

  const maxDay = new Date(Date.parse(nowIso) + 24 * 3600_000).toISOString().slice(0, 10);
  let currentYear = '';
  let currentMonth = '';
  const byValueDate = new Map<string, SoraFixing>();

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) {
      if (byValueDate.size > 0) break;
      continue;
    }
    if (raw.startsWith('"')) break;
    const cols = lines[i].split(',');
    if (cols.length < Math.max(pubIdx, soraIdx, m1Idx, m3Idx) + 1) {
      throw Error(`Malformed MAS SORA CSV row at line ${i + 1}`);
    }
    const yCell = cols[0].trim();
    const mCell = cols[1].trim();
    const dCell = cols[2].trim();
    if (yCell) {
      if (!/^\d{4}$/.test(yCell)) throw Error(`Invalid MAS year: ${yCell}`);
      currentYear = yCell;
    }
    if (mCell) {
      const parsedMonth = MONTHS[mCell.toLowerCase()];
      if (!parsedMonth) throw Error(`Invalid MAS month: ${mCell}`);
      currentMonth = parsedMonth;
    }
    if (!currentYear || !currentMonth || !/^\d{1,2}$/.test(dCell)) {
      throw Error(`Incomplete MAS value date at line ${i + 1}`);
    }
    const valueDate = `${currentYear}-${currentMonth}-${dCell.padStart(2, '0')}`;
    if (
      Number.isNaN(Date.parse(valueDate)) ||
      !new Date(valueDate).toISOString().startsWith(valueDate)
    ) {
      throw Error(`Invalid MAS value date: ${valueDate}`);
    }
    const publicationDate = parseDayMonthYear(cols[pubIdx]);
    if (valueDate > maxDay || publicationDate > maxDay) {
      throw Error(`Future MAS SORA date rejected: ${valueDate} / ${publicationDate}`);
    }
    if (publicationDate < valueDate) {
      throw Error(`MAS publication date precedes value date: ${publicationDate} < ${valueDate}`);
    }
    const fixing = SoraFixingSchema.parse({
      valueDate,
      publicationDate,
      sora: parseRateCell(cols[soraIdx], 'SORA')!,
      comp1m: parseRateCell(cols[m1Idx], '1M Compounded SORA')!,
      comp3m: parseRateCell(cols[m3Idx], '3M Compounded SORA')!,
      comp6m: m6Idx >= 0 ? parseRateCell(cols[m6Idx] ?? '', '6M Compounded SORA', true) : null,
    });
    if (byValueDate.has(valueDate)) throw Error(`Duplicate MAS SORA value date: ${valueDate}`);
    byValueDate.set(valueDate, fixing);
  }

  const sorted = [...byValueDate.values()].sort((a, b) => a.valueDate.localeCompare(b.valueDate));
  if (!sorted.length) throw Error('No SORA observations found in MAS CSV');
  return sorted;
}

export function soraQueryWindow(now = new Date()): {
  startYear: string;
  startMonth: string;
  endYear: string;
  endMonth: string;
} {
  // Singapore time (UTC+8)
  const sgt = new Date(now.getTime() + 8 * 3600_000);
  const endYear = sgt.getUTCFullYear();
  const endMonth = sgt.getUTCMonth() + 1;
  // Query 3 calendar months (current month + prior 2 months) so we always capture ~60 business days.
  const totalMonths = endYear * 12 + (endMonth - 1) - 2;
  const startYear = Math.floor(totalMonths / 12);
  const startMonth = (totalMonths % 12) + 1;
  return {
    startYear: String(startYear),
    startMonth: String(startMonth),
    endYear: String(endYear),
    endMonth: String(endMonth),
  };
}

export function buildMasSoraForm(html: string, now = new Date()): URLSearchParams {
  const $ = load(html);
  const form = new URLSearchParams();
  for (const field of ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION']) {
    const val = $(`#${field}`).val();
    if (typeof val !== 'string' || !val) {
      throw Error(`Missing MAS form token: ${field}`);
    }
    form.set(field, val);
  }
  const win = soraQueryWindow(now);
  form.set('ctl00$ContentPlaceHolder1$StartYearDropDownList', win.startYear);
  form.set('ctl00$ContentPlaceHolder1$EndYearDropDownList', win.endYear);
  form.set('ctl00$ContentPlaceHolder1$StartMonthDropDownList', win.startMonth);
  form.set('ctl00$ContentPlaceHolder1$EndMonthDropDownList', win.endMonth);

  for (const labelText of REQUIRED_COLUMNS) {
    const label = $('label')
      .toArray()
      .find((el) => $(el).text().replace(/\s+/g, ' ').trim() === labelText);
    const inputId = label ? $(label).attr('for') : undefined;
    const inputName = inputId ? $(`#${inputId}`).attr('name') : undefined;
    if (!inputName) throw Error(`Missing MAS checkbox for ${labelText}`);
    form.set(inputName, 'on');
  }
  form.set('ctl00$ContentPlaceHolder1$Button2', 'Download');
  return form;
}

export async function collectMasSora(
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<SoraBenchmark> {
  const url = MAS_SORA_SOURCE.url;
  const r1 = await fetcher(url, {
    signal: AbortSignal.timeout(15_000),
    credentials: 'omit',
    cache: 'no-cache',
    redirect: 'error',
  });
  if (!r1.ok) {
    await r1.body?.cancel().catch(() => {});
    throw Error(`MAS form page returned HTTP ${r1.status}`);
  }
  const html = new TextDecoder().decode(await fetchBytes(url, async () => r1, 15_000));
  const cookie =
    typeof r1.headers.getSetCookie === 'function'
      ? r1.headers
          .getSetCookie()
          .map((c) => c.split(';')[0])
          .filter(Boolean)
          .join('; ')
      : '';
  const form = buildMasSoraForm(html, now);
  const r2 = await fetcher(url, {
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
    credentials: 'omit',
    cache: 'no-cache',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: form.toString(),
  });
  if (!r2.ok) {
    await r2.body?.cancel().catch(() => {});
    throw Error(`MAS CSV download returned HTTP ${r2.status}`);
  }
  const contentType = r2.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('text/csv')) {
    await r2.body?.cancel().catch(() => {});
    throw Error(`Expected text/csv from MAS, got ${contentType || 'unknown'}`);
  }
  const csvBytes = await fetchBytes(url, async () => r2, 15_000);
  if (!csvBytes.length) {
    throw Error('MAS CSV response size rejected');
  }
  const csvText = new TextDecoder().decode(csvBytes);
  const observedAt = now.toISOString();
  const parsed = parseMasSoraCsv(csvText, observedAt);
  const recent = parsed.slice(-60);
  const latest = recent.at(-1)!;
  return SoraBenchmarkSchema.parse({
    version: 1,
    market: 'SG',
    source: { ...MAS_SORA_SOURCE },
    observedAt,
    csvSha256: createHash('sha256').update(csvBytes).digest('hex'),
    latest,
    recent,
  });
}

export async function writeSoraSnapshot(path: string, snapshot: SoraBenchmark) {
  const validated = SoraBenchmarkSchema.parse(snapshot);
  // Reject valueDate regression against an existing published snapshot.
  try {
    const existing = SoraBenchmarkSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    if (validated.latest.valueDate < existing.latest.valueDate) {
      throw Error('MAS SORA value date regressed; retained previous benchmark snapshot');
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
  const outPath = 'public/data/benchmarks/v1/SG/sora.json';
  const snapshot = await collectMasSora();
  const { latest } = snapshot;
  console.log(
    `mas-sora: ok — value ${latest.valueDate} (published ${latest.publicationDate}): SORA ${latest.sora.toFixed(4)}%, 1M ${latest.comp1m.toFixed(4)}%, 3M ${latest.comp3m.toFixed(4)}% (${snapshot.recent.length} days)`,
  );
  if (!checkOnly) {
    await writeSoraSnapshot(outPath, snapshot);
    console.log(`Wrote ${outPath}`);
  }
}
