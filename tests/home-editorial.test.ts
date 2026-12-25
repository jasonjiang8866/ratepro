import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { load } from 'cheerio';
import { readFileSync, readdirSync } from 'node:fs';
import {
  ArticleSchema,
  editorialPeriod,
  editorialStatus,
  selectFeaturedArticle,
  selectUpcomingDeadlines,
  validateArticles,
  type Article,
} from '../src/lib/editorial';
import { articleHref, type MarketCode } from '../src/lib/markets';
import btoRecord from '../content/insights/2026-11-bto-launch-application-deadline.json';
import baselineRecord from '../content/insights/2026-11-market-initial-observation.json';
import japanRecord from '../content/insights/jp-mortgage-first-look.json';

const content = { articles: [] as Article[] };
import { JournalView, Failure } from '../src/components/Home';
import Reader from '../src/components/ArticleReader';
import { ContentError } from '../src/lib/content';
import { homeData } from '../scripts/build-editorial';
import { summarize, HomeDataSchema } from '../src/lib/editorial-data';

const bto = ArticleSchema.parse(btoRecord);
const baseline = ArticleSchema.parse(baselineRecord);
const japan = ArticleSchema.parse(japanRecord);
const after = new Date('2026-11-12T04:00:00Z');
const corpus = ['insights', 'promotions']
  .flatMap((folder) =>
    readdirSync(`content/${folder}`)
      .filter((file) => file.endsWith('.json'))
      .map((file) =>
        ArticleSchema.parse(JSON.parse(readFileSync(`content/${folder}/${file}`, 'utf8'))),
      ),
  )
  .sort((a, b) => b.reportDate.localeCompare(a.reportDate) || a.slug.localeCompare(b.slug));
const render = (now: Date, market: MarketCode = 'SG', slug?: string) => {
  const revision = 'a'.repeat(64);
  if (slug) {
    const article = content.articles.find((a) => a.slug === slug && a.market === market);
    return load(
      renderToStaticMarkup(
        article
          ? createElement(Reader, { article, meta: summarize(article, content.articles), now })
          : createElement(Failure, { error: new ContentError('Not found', 404), retry: () => {} }),
      ),
    );
  }
  const selected = content.articles.filter((a) => a.market === market);
  return load(
    renderToStaticMarkup(
      createElement(JournalView, {
        now,
        market,
        category: 'all',
        onCategory: () => {},
        onPage: () => {},
        data: homeData(content.articles, market, now, revision),
        page: {
          schemaVersion: 1,
          revision,
          market,
          category: 'all',
          page: 1,
          total: selected.length,
          items: selected.slice(0, 20).map((a) => summarize(a, content.articles)),
        },
      }),
    ),
  );
};

beforeEach(() => {
  content.articles = [...corpus];
});

describe('action deadlines independent of the briefing', () => {
  const update = corpus.find(
    (a) => a.slug === 'jp-docomo-smtb-january-2027-variable-rates-update',
  )!;
  const old = corpus.find((a) => a.slug === update.supersedes)!;
  const review = corpus.find((a) => a.slug === 'jp-weekly-2026-12-21')!;
  const cpi = corpus.find((a) => a.slug === 'sg-november-cpi-december-2026-release')!;
  const notice = update.sources.find((s) => s.id === 'notice')!;
  const due = update.actionDeadline!;
  beforeEach(() => {
    content.articles = [update, cpi, review, old];
  });

  it.each([
    ['2026-12-23T15:00:00Z', 'Due by'],
    ['2026-12-31T14:59:59.999Z', 'Due today'],
  ])('links to the correction and bank separately at %s', (at, label) => {
    const now = new Date(at);
    const $ = render(now, 'JP');
    expect($('.journal-deadlines article')).toHaveLength(1);
    expect($('.journal-deadlines time').attr('datetime')).toBe('2026-12-31');
    expect($('.journal-deadlines time').text()).toBe('31 Dec 2026 JST');
    expect($('.deadline-date span').text()).toBe(label);
    expect($('.deadline-links a').first().attr('href')).toBe(articleHref(update));
    expect($('.deadline-links a').last().attr('href')).toBe(notice.url);
    expect($('.briefing h2 a').attr('href')).toBe(articleHref(review));
    expect(
      $('.story-status')
        .toArray()
        .map((n) => $(n).text()),
    ).toEqual(expect.arrayContaining(['Upcoming period', 'Superseded report']));
    expect($('.package-watch').text()).not.toContain('DOCOMO');
    const sg = render(now, 'SG');
    expect(sg('.journal-deadlines')).toHaveLength(0);
    expect(sg('.briefing h2 a').attr('href')).toBe(articleHref(cpi));
  });

  it('retires the reminder at Tokyo midnight, preserves age and never revives the old report', () => {
    for (const [at, expected] of [
      ['2026-12-31T15:00:00Z', update],
      ['2027-01-31T14:59:59.999Z', update],
      ['2027-01-31T15:00:00Z', review],
    ] as const) {
      const $ = render(new Date(at), 'JP');
      expect($('.journal-deadlines')).toHaveLength(0);
      expect($('.briefing h2 a').attr('href')).toBe(articleHref(expected));
      expect($('.briefing .story-status').text()).toBe('Recheck needed');
    }
  });

  it('works without a briefing and rejects a mixed-market home payload', () => {
    const now = new Date('2026-12-24T09:00:00Z');
    content.articles = [update, old];
    const $ = render(now, 'JP');
    expect($('.journal-deadlines h2').text()).toBe(due.title);
    expect($('.briefing')).toHaveLength(0);
    const home = homeData(content.articles, 'JP', now, 'a'.repeat(64));
    expect(HomeDataSchema.safeParse({ ...home, market: 'SG' }).success).toBe(false);
    expect(HomeDataSchema.parse({ ...home, deadlines: undefined }).deadlines).toEqual([]);
  });

  it('orders by local date then slug, caps results and respects publication and replacement', () => {
    const dated = (slug: string, date: string) => ({
      ...update,
      slug,
      supersedes: null,
      reportDate: '2026-12-09',
      actionDeadline: { ...due, date },
    });
    const records = Object.freeze([
      dated('z', '2026-12-31'),
      dated('b', '2026-12-30'),
      dated('a', '2026-12-30'),
      dated('c', '2026-12-29'),
      { ...dated('future', '2026-12-29'), reportDate: '2026-12-26' },
      { ...dated('other', '2026-12-29'), market: 'SG' as const, supersedes: 'a' },
      { ...dated('retired', '2026-12-29'), slug: old.slug },
      update,
      review,
    ]);
    const select = (at: string) =>
      selectUpcomingDeadlines(records, 'JP', new Date(at)).map((d) => d.slug);
    expect(select('2026-12-21T14:59:59.999Z')).toEqual([]);
    expect(select('2026-12-21T15:00:00Z')).toEqual(['c', old.slug]);
    expect(select('2026-12-24T09:00:00Z')).toEqual(['c', 'a', 'b']);
  });

  it('requires a valid sourced market deadline within publication and event bounds', () => {
    for (const patch of [
      { date: '2026-12-32' },
      { date: '2026-12-23' },
      { date: '2027-02-01' },
      { sourceId: 'unknown' },
      { title: ' ' },
      { url: notice.url },
    ]) {
      expect(() =>
        validateArticles([old, { ...update, actionDeadline: { ...due, ...patch } }]),
      ).toThrow();
    }
    expect(() => validateArticles([old, { ...update, category: 'guide' }])).toThrow(/deadline/);
  });
});

describe('deadline-aware briefing selection', () => {
  it.each([
    ['SG', '2026-12-06T16:00:00Z'],
    ['JP', '2026-12-06T15:00:00Z'],
  ] as const)('features the %s December weekly review from its local report date', (market, at) => {
    const slug = `${market.toLowerCase()}-weekly-2026-12-07`;
    content.articles = corpus.filter((a) => a.reportDate <= '2026-12-07');
    const review = content.articles.find((a) => a.slug === slug)!;
    const reportDay = new Date(at);
    const before = new Date(reportDay.getTime() - 1);
    expect(selectFeaturedArticle(content.articles, market, before)?.slug).not.toBe(slug);
    const $ = render(reportDay, market);
    expect($('.briefing h2 a').attr('href')).toBe(articleHref(review));
    expect($('.briefing .story-status').text()).toBe('Weekly review');
    const reader = render(reportDay, market, slug);
    expect(reader('.reader-sources').text()).toContain('Review covers: 30 Nov 2026 – 6 Dec 2026');
    expect(reader('.reader-header .story-status').text()).toBe('Weekly review');
    expect(editorialStatus(review, new Date('2026-12-15T04:00:00Z'))).toBe('Recheck needed');
  });

  it.each([
    ['2026-11-10T16:00:00Z', true], // 11 Nov 00:00 SGT
    ['2026-11-11T15:58:59Z', true],
    ['2026-11-11T15:59:00Z', true], // stated deadline minute
    ['2026-11-11T15:59:59.999Z', true], // inclusive date, immediately before midnight
    ['2026-11-11T16:00:00Z', false], // 12 Nov 00:00 SGT, still 11 Nov UTC
    ['2026-11-12T04:00:00Z', false], // 12 Nov noon SGT
  ])('uses the SG deadline at %s (eligible: %s)', (instant, eligible) => {
    content.articles = [bto, baseline, japan];
    const now = new Date(instant);
    expect(selectFeaturedArticle([bto], 'SG', now)).toBe(eligible ? bto : undefined);
    expect(editorialPeriod(bto, now)).toBe(eligible ? 'current' : 'ended');
    expect(editorialStatus(bto, now) === 'Period ended').toBe(!eligible);
    const $ = render(now);
    expect($('.briefing h2 a').attr('href')).toBe(articleHref(eligible ? bto : baseline));
  });

  it('falls back to an older eligible report without renewing its source checks', () => {
    content.articles = [bto, baseline, japan];
    expect(selectFeaturedArticle([bto, baseline], 'SG', after)).toBe(baseline);
    const $ = render(after);
    expect($('.briefing .story-status').text()).toBe('Recheck needed');
    expect($('.briefing .story-meta').text()).toContain('3 Nov 2026');
  });

  it('orders eligible reports by report date then slug, without mutating inputs', () => {
    const z = { ...baseline, slug: 'z-report' };
    const a = { ...baseline, slug: 'a-report' };
    const newer = { ...baseline, slug: 'new-report', reportDate: '2026-11-06' };
    const input = Object.freeze([z, bto, newer, a]);
    const before = JSON.stringify(input);
    expect(selectFeaturedArticle(input, 'SG', after)).toBe(newer);
    expect(selectFeaturedArticle([z, a], 'SG', after)).toBe(a);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('does not feature an upcoming report, and includes it when its local start arrives', () => {
    const upcoming = { ...bto, effectiveFrom: '2026-11-13', effectiveUntil: null };
    expect(selectFeaturedArticle([upcoming, baseline], 'SG', after)).toBe(baseline);
    expect(editorialStatus(upcoming, after)).toBe('Upcoming period');
    expect(selectFeaturedArticle([upcoming], 'SG', new Date('2026-11-12T16:00:00Z'))).toBe(
      upcoming,
    );
  });

  it('never resurrects a superseded report when its correction expires', () => {
    const correction = { ...bto, supersedes: baseline.slug };
    expect(selectFeaturedArticle([baseline, correction], 'SG', after)).toBeUndefined();
    expect(
      selectFeaturedArticle([baseline, correction], 'SG', new Date('2026-11-11T15:59:00Z')),
    ).toBe(correction);
  });

  it('uses the earliest known end for period labels, including package expiry', () => {
    const promotion = corpus.find((a) => a.category === 'package')!;
    for (const [effectiveUntil, expiry] of [
      ['2026-11-30', '2026-11-11'],
      ['2026-11-11', '2026-11-30'],
    ]) {
      const article = { ...promotion, effectiveUntil, package: { ...promotion.package!, expiry } };
      expect(editorialStatus(article, after)).toBe('Period ended');
      expect(editorialPeriod(article, after)).toBe('ended');
      expect(editorialPeriod({ ...article, edition: 'weekly' }, after)).toBe('ended');
    }
  });

  it('keeps market selection, supersedes and local expiry boundaries isolated', () => {
    // Even an invalid cross-market replacement cannot suppress an SG candidate.
    const jp = { ...japan, supersedes: bto.slug, effectiveUntil: '2026-11-11' };
    const now = new Date('2026-11-11T15:00:00Z'); // JP has reached 12 Nov; SG has not
    expect(selectFeaturedArticle([jp, bto], 'SG', now)).toBe(bto);
    expect(selectFeaturedArticle([jp, bto], 'JP', now)).toBeUndefined();
    expect(selectFeaturedArticle([jp], 'JP', new Date('2026-11-11T14:59:59.999Z'))).toBe(jp);
    expect(selectFeaturedArticle([bto, japan], 'JP', after)).toBe(japan);
    expect(selectFeaturedArticle([japan], 'SG', after)).toBeUndefined();
  });
});

describe('homepage archive and reader regression', () => {
  it.each(['ended', 'upcoming', 'empty'] as const)(
    'renders an honest empty briefing with %s candidates',
    (scenario) => {
      content.articles =
        scenario === 'ended'
          ? [bto, japan]
          : scenario === 'upcoming'
            ? [{ ...bto, effectiveFrom: '2026-11-13', effectiveUntil: null }, japan]
            : [];
      const $ = render(after);
      expect($('.briefing').length).toBe(0);
      expect($('.journal-empty h2').text()).toBe('No current briefing is available.');
      expect($('.journal-empty').text()).toContain('reading room');
      expect($('.story-row').length).toBe(scenario === 'empty' ? 0 : 1);
    },
  );

  it('keeps expired BTO in the reading room and at its original URL with full evidence', () => {
    const before = JSON.stringify(content.articles);
    const $ = render(after);
    const row = $('.story-row').filter(
      (_, el) => $(el).find('h3 a').attr('href') === articleHref(bto),
    );
    expect(row.length).toBe(1);
    expect(row.find('.story-status').text()).toBe('Period ended');
    expect(
      $('.story-row h3 a')
        .map((_, el) => $(el).attr('href'))
        .get(),
    ).toEqual(corpus.filter((a) => a.market === 'SG').map(articleHref));
    const reader = render(after, 'SG', bto.slug);
    expect(reader('.reader h1').text()).toBe(bto.title);
    expect(reader('.reader-header .story-status').text()).toBe('Period ended');
    expect(reader('.reader-sources').text()).toContain('11 Nov 2026');
    expect(reader('.reader-sources').text()).toContain('5 Nov 2026');
    expect(
      reader('.reader-sources .source-note a')
        .map((_, el) => reader(el).attr('href'))
        .get(),
    ).toEqual(bto.sources.map((s) => s.url));
    expect(JSON.stringify(content.articles)).toBe(before);
  });

  it('retains correction history and both original reader links', () => {
    const correction = { ...bto, supersedes: baseline.slug };
    content.articles = [correction, baseline];
    const $ = render(after);
    expect($('.briefing').length).toBe(0);
    expect($('.story-row').length).toBe(2);
    expect(
      $('.story-status')
        .map((_, el) => $(el).text())
        .get(),
    ).toEqual(['Period ended', 'Superseded report']);
    const older = render(after, 'SG', baseline.slug);
    expect(older('.correction-notice a').attr('href')).toBe(articleHref(correction));
    const updated = render(after, 'SG', correction.slug);
    expect(updated('.reader-sources > a').attr('href')).toBe(articleHref(baseline));
  });

  it('keeps JP briefing and archive identical across the SG BTO expiry', () => {
    // Isolate SG expiry from later editorial additions with their own JP expiry.
    content.articles = [bto, japan];
    const jpFeatured = japan;
    for (const now of [new Date('2026-11-11T15:59:59Z'), after]) {
      const $ = render(now, 'JP');
      expect($('.briefing h2 a').attr('href')).toBe(articleHref(jpFeatured));
      expect(
        $('.story-row h3 a')
          .map((_, el) => $(el).attr('href'))
          .get(),
      ).toEqual([articleHref(japan)]);
      expect($('.journal').text()).not.toMatch(/BTO|HDB|SORA/);
    }
    expect(render(after, 'JP', bto.slug)('h1').text()).toBe('We couldn’t find that report.');
  });

  it('does not change the package-watchlist ordering or expiry labels', () => {
    const $ = render(new Date('2026-12-01T04:00:00Z'), 'JP');
    const packages = corpus
      .filter(
        (a) =>
          a.market === 'JP' &&
          a.category === 'package' &&
          !corpus.some((b) => b.supersedes === a.slug),
      )
      .slice(0, 3);
    expect(
      $('.watch-card h3 a')
        .map((_, el) => $(el).attr('href'))
        .get(),
    ).toEqual(packages.map(articleHref));
    expect($('.watch-card .story-status').first().text()).toBe('Period ended');
  });
});
