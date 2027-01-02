import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sgRaw from '../public/data/rates.json';
import jpRaw from '../public/data/rates-jp.json';
import { FeedSchema, type Feed } from '../src/lib/schema';
import { analyze, generateAnalytics } from '../scripts/history/analytics';
import { bytesDigest, canonical, normalize, sourceUrls } from '../scripts/history/normalize';
import { backfill, git, ingestFile } from '../scripts/history';
import { Ledger, files, readRecords } from '../scripts/history/store';
import {
  chartSegments,
  comparable,
  filterPoints,
  rangeStart,
  type HistoryRecord,
  type Provenance,
  type TrendPoint,
} from '../src/lib/history';
import { collect } from '../scripts/collect';
const day1 = '2026-11-01T01:00:00.000Z',
  day2 = '2026-11-02T01:00:00.000Z',
  importedAt = '2026-11-16T12:00:00.000Z';
const sg = FeedSchema.parse(sgRaw);
const sgUrls = sourceUrls(await readFile('src/lib/schema.ts', 'utf8'));
const jpUrls = sourceUrls(await readFile('src/lib/japan-rates.ts', 'utf8'));
const provenance = (generatedAt = day1): Provenance => ({
  mode: 'git-backfill',
  importedAt,
  feedGeneratedAt: generatedAt,
  feedPath: 'public/data/rates.json',
  feedSha256: bytesDigest('fixture'),
  commit: 'a'.repeat(40),
  committedAt: importedAt,
  runUrl: null,
});
function feed(at = day1): Feed {
  return {
    version: 1,
    generatedAt: at,
    offers: [{ ...sg.offers.find((o) => o.id === 'dbs-hdb-cpf-oa')!, observedAt: at }],
    sources: [{ sourceId: 'dbs-hdb', status: 'ok', attemptedAt: at, successAt: at, message: 'ok' }],
  };
}
it('does not relabel retained UOB observations or mint new IDs after the URL migration', () => {
  const old = { ...sg.offers.find((o) => o.sourceId === 'uob-sora')! };
  delete old.evidenceSourceId;
  const raw = { ...sg, offers: [old], sources: [] };
  const legacy: Record<string, string> = { ...sgUrls, 'uob-sora': sgUrls['uob-sora-page'] };
  delete legacy['uob-sora-page'];
  const observation = (urls: Record<string, string>) =>
    normalize(raw, 'SG', provenance(sg.generatedAt), urls).find((r) => r.type === 'observation')!;
  expect(observation(sgUrls)).toEqual(observation(legacy));
  expect(observation(sgUrls).evidenceUrl).toMatch(/about-sora\.page$/);
  old.evidenceSourceId = 'uob-sora';
  expect(observation(sgUrls).evidenceUrl).toMatch(/about-sora\.html$/);
});

function records(...feeds: Feed[]) {
  return [
    ...new Map(
      feeds
        .flatMap((f) => normalize(f, 'SG', provenance(f.generatedAt), sgUrls))
        .map((r) => [r.id, r]),
    ).values(),
  ];
}
const dirs: string[] = [];
async function temp() {
  const dir = await mkdtemp(join(tmpdir(), 'ratepro-history-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});

describe('immutable observation ledger', () => {
  it('repeated collection and repeated backfill do not append duplicate rows or change original provenance', async () => {
    const root = await temp(),
      ledger = await Ledger.open(root);
    const r = records(feed());
    expect(await ledger.append(r)).toBe(4);
    const before = await Promise.all((await files(root)).map((p) => readFile(p, 'utf8')));
    expect(
      await ledger.append(
        normalize(
          feed(),
          'SG',
          { ...provenance(), importedAt: '2027-01-01T00:00:00.000Z' },
          sgUrls,
        ),
      ),
    ).toBe(0);
    expect(await Promise.all((await files(root)).map((p) => readFile(p, 'utf8')))).toEqual(before);
    expect(
      (await readRecords(root)).find((r) => r.type === 'observation')?.provenance.importedAt,
    ).toBe(importedAt);
  });
  it('keeps unchanged daily observations distinct from rate and terms events', () => {
    const first = feed(),
      second = feed(day2);
    const result = analyze(records(first, second), 'SG', importedAt);
    expect(result.index.products[0].observations).toBe(2);
    expect(result.events.map((e) => e.kind)).toEqual(['initial']);
    expect(result.index.products[0].min).toBe(first.offers[0].stages[0].rate);
    expect(result.index.products[0].durationDays).toBe(1);
  });
  it('distinguishes rate changes, terms changes and renames; retains stable product identity', () => {
    const first = feed(),
      second = feed(day2);
    second.offers[0].stages = structuredClone(second.offers[0].stages);
    second.offers[0].stages[0].rate! += 0.25;
    expect(analyze(records(first, second), 'SG', importedAt).events.map((e) => e.kind)).toEqual([
      'initial',
      'rate-up',
    ]);
    second.offers[0].stages[0].rate! -= 0.5;
    expect(
      analyze(records(first, second), 'SG', importedAt).events.find((e) => e.kind === 'rate-down')
        ?.delta,
    ).toBe(-0.25);
    second.offers[0].stages = first.offers[0].stages;
    second.offers[0].name = 'Renamed public package';
    second.offers[0].terms += ' Additional eligibility rule.';
    expect(analyze(records(first, second), 'SG', importedAt).events.map((e) => e.kind)).toEqual([
      'initial',
      'terms-change',
    ]);
    expect(analyze(records(first, second), 'SG', importedAt).index.products).toHaveLength(1);
  });
  it('retains all-failure diagnostics without renewing retained observation times', () => {
    const first = feed(),
      failure = feed(day2);
    failure.offers = first.offers;
    failure.sources[0] = {
      ...failure.sources[0],
      status: 'error',
      successAt: day1,
      message: 'HTTP 403',
      failureKind: 'http',
      httpStatus: 403,
    };
    const result = analyze(records(first, failure), 'SG', importedAt);
    expect(result.index.products[0].observations).toBe(1);
    expect(result.index.sources[0]).toMatchObject({
      attempts: 2,
      successes: 1,
      successRate: 0.5,
      lastSuccess: day1,
    });
    failure.offers = [{ ...first.offers[0], observedAt: day2, method: 'collector' }];
    expect(
      normalize(failure, 'SG', provenance(day2), sgUrls).filter((r) => r.type === 'observation'),
    ).toHaveLength(0);
  });
  it('accepts reviewed evidence independently of a scheduled collector failure', () => {
    const f = feed();
    f.sources[0].status = 'error';
    f.offers[0].method = 'browser';
    expect(
      normalize(f, 'SG', provenance(), sgUrls).filter((r) => r.type === 'observation'),
    ).toHaveLength(1);
  });
  it('records removal and resumed tracking without asserting lender withdrawal', () => {
    const removed = feed(day2);
    removed.offers = [];
    const resumed = feed('2026-11-03T01:00:00.000Z');
    const result = analyze(records(feed(), removed, resumed), 'SG', importedAt);
    expect(result.events.map((e) => e.kind)).toEqual([
      'initial',
      'not-tracked',
      'tracking-resumed',
    ]);
    expect(result.index.products[0].tracked).toBe(true);
  });
  it('rejects ambiguous observations and broken schema/version references', async () => {
    const f = feed(),
      other = feed();
    other.offers[0].terms += ' Conflicting same timestamp';
    expect(() => analyze(records(f, other), 'SG', importedAt)).toThrow('Conflicting observation');
    expect(() =>
      analyze(
        records(f).filter((r) => r.type !== 'product-version'),
        'SG',
        importedAt,
      ),
    ).toThrow('Broken product version');
    const ledger = await Ledger.open(await temp());
    await expect(
      ledger.append([{ ...records(f)[0], schemaVersion: 2 } as unknown as HistoryRecord]),
    ).rejects.toThrow();
  });
  it('uses historical evidence URLs and keeps all five timestamp concepts distinct', () => {
    const f = feed();
    f.offers[0].effectiveFrom = '2026-10-01';
    f.offers[0].effectiveUntil = '2026-12-31';
    const o = normalize(f, 'SG', provenance(), {
      'dbs-hdb': 'https://example.com/historical-bank-page',
    }).find((r) => r.type === 'observation')!;
    expect(o).toMatchObject({
      observedAt: day1,
      effectiveFrom: '2026-10-01',
      effectiveUntil: '2026-12-31',
      evidenceUrl: 'https://example.com/historical-bank-page',
      provenance: { feedGeneratedAt: day1, importedAt, committedAt: importedAt },
    });
  });
});

describe('Git replay and static analytics integration', () => {
  it.each([
    ['20261114T154922874Z', 4],
    ['20261127T040031219Z', 6],
  ] as const)('ingests only the certified Maybank group from %s', async (stamp, count) => {
    const repo = await temp();
    const dir = `docs/captures/maybank/${stamp}`;
    const evidence = JSON.parse(await readFile(join(dir, 'evidence.json'), 'utf8'));
    const body = await readFile(join(dir, 'official.html'));
    const snapshot = FeedSchema.parse({
      ...feed(evidence.observedAt),
      offers: evidence.changes.map((entry: { after: unknown }) => entry.after),
      sources: [{ sourceId: 'maybank', status: 'error', attemptedAt: day2, message: 'timeout' }],
    });
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'tests@example.com');
    git(repo, 'config', 'user.name', 'Tests');
    for (const path of ['public/data', 'src/lib', dir])
      await mkdir(join(repo, path), { recursive: true });
    const input = 'public/data/rates.json';
    await writeFile(join(repo, input), JSON.stringify(snapshot));
    await writeFile(join(repo, 'src/lib/schema.ts'), await readFile('src/lib/schema.ts'));
    // This repository has only the Maybank rows. Bind its receipt to these exact fixture bytes.
    evidence.candidateSha256 = bytesDigest(JSON.stringify(snapshot));
    await writeFile(join(repo, dir, 'evidence.json'), JSON.stringify(evidence));
    await writeFile(join(repo, dir, 'official.html'), body);
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'verified standalone capture');
    // Uncommitted edits to the evidence must never affect a committed snapshot.
    await writeFile(join(repo, dir, 'official.html'), 'edited');
    const ledger = await Ledger.open(await temp());
    await ingestFile(repo, ledger, 'SG', input, 'snapshot', importedAt);
    expect(
      ledger
        .records()
        .filter((r) => r.type === 'observation')
        .map((r) => r.observedAt),
    ).toEqual(Array(count).fill(evidence.observedAt));
    expect(ledger.records().filter((r) => r.type === 'attempt')).toMatchObject([
      { status: 'error' },
    ]);
    expect(await ingestFile(repo, ledger, 'SG', input, 'snapshot', importedAt)).toBe(0);
    expect((await backfill(repo, ledger, 'main', importedAt)).added).toBe(0);
    const fromCollection = await Ledger.open(await temp());
    await ingestFile(repo, fromCollection, 'SG', input, 'collection', importedAt);
    expect(fromCollection.records().filter((r) => r.type === 'observation')).toHaveLength(0);
    const normalizeWith = (meta: unknown, html: Buffer, f = snapshot) =>
      normalize(
        f,
        'SG',
        { ...provenance(f.generatedAt), feedSha256: bytesDigest(JSON.stringify(f)) },
        sgUrls,
        (path) => (path.endsWith('/official.html') ? html : Buffer.from(JSON.stringify(meta))),
      ).filter((r) => r.type === 'observation');
    expect(normalizeWith(evidence, body)).toHaveLength(count);
    expect(normalizeWith(null, body)).toHaveLength(0);
    expect(normalizeWith({ ...evidence, version: 99 }, body)).toHaveLength(0);
    expect(normalizeWith({ ...evidence, bytes: evidence.bytes + 1 }, body)).toHaveLength(0);
    expect(normalizeWith({ ...evidence, changes: evidence.changes.slice(1) }, body)).toHaveLength(
      0,
    );
    const forged = structuredClone(evidence);
    forged.changes[0].after.terms = 'Changed in receipt only';
    expect(normalizeWith(forged, body)).toHaveLength(0);
    if (count === 6) {
      const falseAddition = structuredClone(evidence);
      falseAddition.changes[0].before = null;
      expect(normalizeWith(falseAddition, body)).toHaveLength(0);
      expect(normalizeWith({ ...evidence, scheduledHealthPreserved: false }, body)).toHaveLength(0);
      expect(normalizeWith({ ...evidence, candidateSha256: '0'.repeat(64) }, body)).toHaveLength(0);
      const reduced = { ...snapshot, offers: snapshot.offers.slice(0, 4) };
      expect(
        normalizeWith(
          { ...evidence, candidateSha256: bytesDigest(JSON.stringify(reduced)) },
          body,
          reduced,
        ),
      ).toHaveLength(0);
      expect(normalizeWith({ ...evidence, version: 1 }, body, reduced)).toHaveLength(0);
    }
    expect(normalizeWith({ ...evidence, url: 'https://example.org' }, body)).toHaveLength(0);
    expect(normalizeWith({ ...evidence, observedAt: day1 }, body)).toHaveLength(0);
    expect(normalizeWith({ ...evidence, bodySha256: '0'.repeat(64) }, body)).toHaveLength(0);
    expect(normalizeWith(evidence, Buffer.from('modified'))).toHaveLength(0);
    const altered = structuredClone(snapshot);
    altered.offers[0].stages[0].rate = 10;
    expect(normalizeWith(evidence, body, altered)).toHaveLength(0);
    expect(
      normalizeWith(evidence, body, { ...snapshot, offers: snapshot.offers.slice(1) }),
    ).toHaveLength(0);
  });
  it('recovers an intermediate same-day Maybank capture when the latest is already ingested', async () => {
    const repo = await temp();
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'tests@example.com');
    git(repo, 'config', 'user.name', 'Tests');
    await mkdir(join(repo, 'src/lib'), { recursive: true });
    await mkdir(join(repo, 'public/data'), { recursive: true });
    await writeFile(join(repo, 'src/lib/schema.ts'), await readFile('src/lib/schema.ts'));
    // An SG-only replay must not load a JP snapshot or generate JP shards.
    await writeFile(join(repo, 'public/data/rates-jp.json'), '{}');
    const path = 'public/data/rates.json';
    const commits: string[] = [];
    for (const stamp of ['20261128T095233070Z', '20261128T100225917Z']) {
      const dir = `docs/captures/maybank/${stamp}`;
      const receipt = JSON.parse(await readFile(join(dir, 'evidence.json'), 'utf8'));
      const snapshot = JSON.stringify({
        version: 1,
        generatedAt: receipt.observedAt,
        sources: [{ sourceId: 'maybank', status: 'error', attemptedAt: day2, message: 'timeout' }],
        offers: receipt.changes.map((c: { after: unknown }) => c.after),
      });
      await mkdir(join(repo, dir), { recursive: true });
      await writeFile(join(repo, dir, 'official.html'), await readFile(join(dir, 'official.html')));
      await writeFile(
        join(repo, dir, 'evidence.json'),
        JSON.stringify({ ...receipt, candidateSha256: bytesDigest(snapshot) }),
      );
      await writeFile(join(repo, path), snapshot);
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', stamp);
      commits.push(git(repo, 'rev-parse', 'HEAD'));
    }
    const ledger = await Ledger.open(await temp());
    await ingestFile(repo, ledger, 'SG', path, 'snapshot', importedAt);
    const replay = () => backfill(repo, ledger, 'HEAD', importedAt, ['SG']);
    expect(await replay()).toMatchObject({ snapshots: 2, added: 7, rejected: [] });
    expect(ledger.records().filter((r) => r.type === 'attempt')).toMatchObject([
      { status: 'error' },
    ]);
    const points = ledger.records().filter((r) => r.type === 'observation');
    for (const commit of commits)
      expect(points.filter((r) => r.provenance.commit === commit)).toHaveLength(6);
    const output = await temp();
    await generateAnalytics(ledger.records(), output, importedAt, ['SG']);
    const series = JSON.parse(
      await readFile(join(output, 'SG/maybank-sora-1m-buc/2026.json'), 'utf8'),
    );
    expect(series.points.map((p: { observedAt: string }) => p.observedAt)).toEqual([
      '2026-11-28T09:52:33.070Z',
      '2026-11-28T10:02:25.917Z',
    ]);
    expect((await files(output)).every((p) => p.startsWith(join(output, 'SG') + '/'))).toBe(true);
    expect(await replay()).toMatchObject({ added: 0, rejected: [] });
  });
  it('replays only mainline snapshots, is byte-idempotent, and reports malformed revisions', async () => {
    const repo = await temp(),
      root = join(repo, 'ledger');
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'tests@example.com');
    git(repo, 'config', 'user.name', 'Tests');
    await mkdir(join(repo, 'src/lib'), { recursive: true });
    await mkdir(join(repo, 'public/data'), { recursive: true });
    await writeFile(join(repo, 'src/lib/schema.ts'), await readFile('src/lib/schema.ts', 'utf8'));
    const commit = async (value: unknown) => {
      await writeFile(join(repo, 'public/data/rates.json'), JSON.stringify(value) + '\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-m', 'fixture');
    };
    await commit(feed());
    await commit(feed(day2));
    const ledger = await Ledger.open(root),
      first = await backfill(repo, ledger, 'main', importedAt);
    expect(first.snapshots).toBe(2);
    expect(first.rejected).toEqual([]);
    const before = await Promise.all((await files(root)).map((p) => readFile(p, 'utf8')));
    expect((await backfill(repo, ledger, 'main', importedAt)).added).toBe(0);
    expect(await Promise.all((await files(root)).map((p) => readFile(p, 'utf8')))).toEqual(before);
    const obs = ledger.records().filter((r) => r.type === 'observation');
    expect(obs.map((o) => o.observedAt)).toEqual([day1, day2]);
    expect(obs[0].provenance.feedSha256).toBe(bytesDigest(JSON.stringify(feed()) + '\n'));
    expect(obs[0].provenance.commit).not.toBe(obs[1].provenance.commit);
    const out = join(repo, 'analytics');
    await generateAnalytics(ledger.records(), out, importedAt);
    const generated = await Promise.all((await files(out)).map((p) => readFile(p, 'utf8')));
    await generateAnalytics(ledger.records(), out, '2027-01-01T00:00:00.000Z');
    expect(await Promise.all((await files(out)).map((p) => readFile(p, 'utf8')))).toEqual(
      generated,
    );
    await commit({ version: 999 });
    expect((await backfill(repo, ledger, 'main', importedAt)).rejected).toHaveLength(1);
  });
  it('separates markets, SORA spread, JP applied/standard/reference rates and unknown effective dates', () => {
    const all = [
      ...normalize(sgRaw, 'SG', provenance(sgRaw.generatedAt), sgUrls),
      ...normalize(jpRaw, 'JP', provenance(jpRaw.generatedAt), jpUrls),
    ];
    const sgResult = analyze(all, 'SG', importedAt),
      jpResult = analyze(all, 'JP', importedAt);
    expect(sgResult.index.products.every((p) => !p.productId.startsWith('jp-'))).toBe(true);
    expect(jpResult.index.products.every((p) => p.productId.startsWith('jp-'))).toBe(true);
    const sora = all.find((r) => r.type === 'observation' && r.pricing.spread !== null);
    expect(sora?.type === 'observation' && sora.pricing.annualRate).toBeNull();
    const applied = jpResult.index.products.find((p) => p.basis === 'applied-rate')!,
      standard = jpResult.index.products.find((p) => p.basis === 'standard-rate')!;
    expect(comparable(applied, standard)).toBe(false);
    expect(
      [...jpResult.groups.values()]
        .flat()
        .every((o) => o.effectiveFrom === null && o.effectiveUntil === null),
    ).toBe(true);
    expect([...jpResult.groups.values()].flat().some((o) => o.pricing.referenceRate !== null)).toBe(
      true,
    );
  });
  it('orders offset timestamps by instant and deduplicates logical attempt instants', () => {
    const first = feed('2026-11-01T09:00:00+08:00');
    const later = feed('2026-11-01T02:00:00.000Z');
    const sameAttempt = feed('2026-11-01T01:00:00.000Z');
    sameAttempt.offers = [];
    const result = analyze(records(first, later, sameAttempt), 'SG', importedAt);
    expect(result.index.products[0].lastObservedAt).toBe(later.generatedAt);
    expect(result.index.sources[0]).toMatchObject({ attempts: 2, successes: 2 });
    expect(result.index.products[0].tracked).toBe(true);
    expect(result.index.lastSuccessfulCollection).toBe(later.generatedAt);
  });
  it('source collection replaces complete groups and preserves unrelated sources', async () => {
    const prior = feed();
    prior.offers = [
      { ...prior.offers[0], id: 'dbs-hdb-old-name' },
      sg.offers.find((o) => o.sourceId === 'hdb')!,
    ];
    const html = await readFile('tests/fixtures/dbs-hdb.html', 'utf8');
    const result = await collect(
      prior,
      async () => new Response(html),
      day2,
      ['dbs-hdb'],
      async () => {},
    );
    expect(result.sources[0].status).toBe('ok');
    expect(result.offers.some((o) => o.id === 'dbs-hdb-old-name')).toBe(false);
    expect(result.offers.some((o) => o.sourceId === 'hdb')).toBe(true);
  });
});

describe('chart windows and gaps', () => {
  const point = (at: string, value: number | null): TrendPoint => ({
    id: 'a'.repeat(64),
    observedAt: at,
    value,
    referenceRate: null,
    evidenceUrl: 'https://example.com',
    method: 'collector',
    effectiveFrom: null,
    effectiveUntil: null,
    publicationMonth: null,
    productVersionId: 'b'.repeat(64),
    comparisonKey: 'SG|published',
    provenance: provenance(at),
  });
  it('clamps calendar months and excludes future and outside-window points', () => {
    const now = Date.parse('2026-03-31T01:00:00.000Z');
    expect(new Date(rangeStart('1M', now)).toISOString()).toBe('2026-02-28T01:00:00.000Z');
    expect(
      filterPoints(
        [
          point('2026-02-27T00:00:00Z', 1),
          point('2026-03-01T00:00:00Z', 2),
          point('2026-04-01T00:00:00Z', 3),
        ],
        '1M',
        now,
      ).map((p) => p.value),
    ).toEqual([2]);
    expect(filterPoints([], 'All', now)).toEqual([]);
  });
  it('does not interpolate null values, missed dates or expired periods; zero is a real value', () => {
    const points = [
      point(day1, 0),
      point(day2, null),
      point('2026-11-03T01:00:00Z', 2),
      point('2026-11-06T01:00:00Z', 2),
    ];
    expect(chartSegments(points).map((s) => s.length)).toEqual([1, 1, 1]);
    expect(chartSegments([])).toEqual([]);
    expect(
      chartSegments([{ ...point(day1, 2), effectiveUntil: '2026-11-01' }, point(day2, 2)]),
    ).toHaveLength(2);
  });
});
