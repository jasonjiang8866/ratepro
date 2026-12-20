import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const ScaffoldOptionsSchema = z
  .object({
    market: z
      .string()
      .regex(/^[A-Z]{2}$/, 'Market must be a 2-letter uppercase ISO code (e.g. SG, JP, MY)'),
    id: z
      .string()
      .regex(
        /^(?=.{3,41}$)[a-z0-9]+(?:-[a-z0-9]+)*$/,
        'Source ID must be kebab-case (e.g. jp-sony-bank, my-maybank)',
      ),
    name: z.string().trim().min(2).max(80),
    url: z
      .url({ protocol: /^https$/, error: 'Official source URL must use https://' })
      .refine((u) => {
        const url = URL.parse(u);
        return url !== null && !url.username && !url.password;
      }, 'Official source URLs cannot contain credentials'),
    outDir: z.string().min(1).default('.'),
    force: z.boolean().default(false),
  })
  .strict();

export type ScaffoldOptions = z.infer<typeof ScaffoldOptionsSchema>;

export interface ScaffoldResult {
  files: string[];
  exportName: string;
}

function toCamel(id: string): string {
  return id.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function toPascal(id: string): string {
  const c = toCamel(id);
  return c.charAt(0).toUpperCase() + c.slice(1);
}

export function scaffoldSource(rawOptions: ScaffoldOptions): ScaffoldResult {
  const opts = ScaffoldOptionsSchema.parse(rawOptions);
  const marketLower = opts.market.toLowerCase();
  const fnName = `parse${toPascal(opts.id)}`;
  const root = resolve(opts.outDir);

  const parserRel = join('scripts', 'sources', marketLower, `${opts.id}.ts`);
  const fixtureRel = join('tests', 'fixtures', marketLower, `${opts.id}.html`);
  const testRel = join('tests', `${opts.id}.test.ts`);

  const targets = [parserRel, fixtureRel, testRel].map((rel) => ({
    rel,
    abs: join(root, rel),
  }));

  if (!opts.force) {
    for (const t of targets) {
      if (existsSync(t.abs)) {
        throw new Error(`Refusing to overwrite existing file: ${t.rel} (pass --force to replace)`);
      }
    }
  }

  const htmlName = opts.name
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  const parserSource = `import { load } from 'cheerio';

export const SOURCE_META = {
  id: '${opts.id}',
  market: '${opts.market}',
  name: ${JSON.stringify(opts.name)},
  url: ${JSON.stringify(opts.url)},
} as const;

export interface ParsedRateRow {
  id: string;
  label: string;
  annualRatePct: number | null;
  spreadNote?: string;
}

export interface ParsedSourceObservation {
  sourceId: typeof SOURCE_META.id;
  market: typeof SOURCE_META.market;
  sourceUrl: typeof SOURCE_META.url;
  observedAt: string;
  rates: ParsedRateRow[];
}

/**
 * Fail-closed parser for ${opts.id} (${opts.market}).
 * Rules:
 * 1. Never guess or interpolate missing numeric rates.
 * 2. Keep spreads separate from live benchmark fixings.
 * 3. Throw an explicit Error if expected table headings, units, or structure change.
 */
export function ${fnName}(bytes: Uint8Array, observedAt: string): ParsedSourceObservation {
  const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const $ = load(html);

  const title = $('title').text().trim();
  if (!title) {
    throw new Error('${opts.id}: missing HTML title — page structure may have changed');
  }

  // TODO: Replace this placeholder selector with strict table/heading assertions for ${opts.id}.
  const rates: ParsedRateRow[] = [];
  $('[data-rate-id]').each((_, el) => {
    const id = $(el).attr('data-rate-id')?.trim();
    const label = $(el).attr('data-rate-label')?.trim();
    const rawPct = $(el).text().trim();
    if (!/^[0-9]+(?:[.][0-9]+)?%$/.test(rawPct)) {
      throw new Error('${opts.id}: missing or invalid percentage');
    }
    const parsed = Number(rawPct.slice(0, -1));
    if (!id || !label || !Number.isFinite(parsed) || parsed < 0 || parsed > 30) {
      throw new Error(\`${opts.id}: malformed rate row (\${id ?? 'unknown'})\`);
    }
    rates.push({ id, label, annualRatePct: parsed });
  });

  if (rates.length === 0) {
    throw new Error('${opts.id}: no verified rate rows parsed (fail closed)');
  }

  return {
    sourceId: SOURCE_META.id,
    market: SOURCE_META.market,
    sourceUrl: SOURCE_META.url,
    observedAt,
    rates,
  };
}
`;

  const fixtureSource = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${htmlName} — synthetic parser example</title>
  </head>
  <body>
    <!-- Replace this placeholder with a real verbatim HTML/CSV snapshot for ${opts.id} -->
    <main>
      <div data-rate-id="${opts.id}-sample-fixed" data-rate-label="Sample 2Y Fixed">2.500%</div>
    </main>
  </body>
</html>
`;

  const testSource = `import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ${fnName}, SOURCE_META } from '../scripts/sources/${marketLower}/${opts.id}';

const FIXTURE = readFileSync('tests/fixtures/${marketLower}/${opts.id}.html');

describe(SOURCE_META.name + ' (${opts.id}) parser', () => {
  it('parses the saved official fixture with strict provenance', () => {
    const observedAt = '2026-12-15T00:00:00.000Z';
    const result = ${fnName}(FIXTURE, observedAt);
    expect(result.sourceId).toBe(SOURCE_META.id);
    expect(result.market).toBe('${opts.market}');
    expect(result.observedAt).toBe(observedAt);
    expect(result.rates.length).toBeGreaterThan(0);
  });

  it('fails closed when the official page markup is missing or tampered', () => {
    const observedAt = '2026-12-15T00:00:00.000Z';
    expect(() => ${fnName}(Buffer.from('<html><body>empty</body></html>'), observedAt)).toThrow();
    for (const value of ['', '%', '2.50', '2%5']) {
      const html = '<title>Bad</title><div data-rate-id="x" data-rate-label="Bad">' + value + '</div>';
      expect(() => ${fnName}(Buffer.from(html), observedAt)).toThrow();
    }
    expect(() =>
      ${fnName}(
        Buffer.from(
          '<html><head><title>Bad</title></head><body><div data-rate-id="x" data-rate-label="Bad">99.9%</div></body></html>',
        ),
        observedAt,
      ),
    ).toThrow();
  });
});
`;

  const contents = [parserSource, fixtureSource, testSource];
  for (let i = 0; i < targets.length; i++) {
    mkdirSync(join(targets[i].abs, '..'), { recursive: true });
    writeFileSync(targets[i].abs, contents[i], 'utf8');
  }

  return {
    files: targets.map((t) => t.rel),
    exportName: fnName,
  };
}

function parseCliArgs(argv: string[]): ScaffoldOptions {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--force') {
      args.force = true;
      continue;
    }
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error(`Missing value for flag --${key}`);
      }
      args[key] = val;
      i++;
    }
  }
  return ScaffoldOptionsSchema.parse({
    market: typeof args.market === 'string' ? args.market.toUpperCase() : '',
    id: typeof args.id === 'string' ? args.id : '',
    name: typeof args.name === 'string' ? args.name : '',
    url: typeof args.url === 'string' ? args.url : '',
    outDir: typeof args['out-dir'] === 'string' ? args['out-dir'] : '.',
    force: Boolean(args.force),
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = scaffoldSource(opts);
    console.log(`Scaffolded ${opts.id} (${opts.market}) -> ${result.exportName}:`);
    for (const file of result.files) {
      console.log(`  - ${file}`);
    }
    console.log(
      '\nNext steps: see CONTRIBUTING_MARKETS.md to wire the parser into your market collector and replace the placeholder fixture with a real official capture.',
    );
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    console.error(
      '\nUsage: npm run new:source -- --market JP --id jp-sony-bank --name "Sony Bank" --url "https://moneykit.net/..."',
    );
    process.exit(1);
  }
}
