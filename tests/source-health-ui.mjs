// Run after npm run build with node tests/source-health-ui.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { preview } from 'vite';

const host = '127.0.0.1',
  port = 4197;
const base = 'http://' + host + ':' + port;
const dist = process.env.RATEPRO_AUDIT_DIST || 'dist';
const server = await preview({
  build: { outDir: dist },
  preview: { host, port, strictPort: true },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  });
  for (const market of ['SG', 'JP']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    const panel = page.getByRole('region', {
      name: /collector health and rate-sheet diff explorer/,
    });
    const path = market === 'SG' ? '/data/rates.json' : '/data/rates-jp.json';
    const other = market === 'SG' ? '/data/rates-jp.json' : '/data/rates.json';
    const requests = [],
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let unavailable = '';
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      requests.push(url.pathname);
      if (url.pathname === unavailable) return route.fulfill({ status: 503, body: '' });
      return route.continue();
    });
    page.setDefaultTimeout(8000);
    const visit = async () => {
      await page.goto('about:blank');
      await page.goto(base + '/?market=' + market + '#/sources');
      await panel.locator('.health-card').first().waitFor();
    };
    await visit();
    const health = JSON.parse(readFileSync(dist + '/data/open/v1/health.json')).markets[market];
    assert.equal(await panel.locator('.health-card').count(), health.sources.length);
    for (const source of health.sources) {
      const card = panel.locator('[data-source="' + source.sourceId + '"]');
      await card.locator('.health-badge-' + source.latestStatus).waitFor();
      if (source.lastAttempt)
        assert.equal(
          await card.locator('time').first().getAttribute('datetime'),
          source.lastAttempt,
        );
      assert.equal(await card.locator('.health-bar').count(), 30);
    }
    assert(!requests.some((path) => path.endsWith('-history.csv')));
    for (const width of [1440, 320]) {
      if (width === 320) {
        await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
        await page.setViewportSize({ width, height: 850 });
      }
      assert(
        await panel.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            Array.from(el.querySelectorAll('.health-card')).every(
              (card) => card.scrollWidth <= card.clientWidth,
            ),
        ),
      );
      if (process.env.RATEPRO_AUDIT_SHOTS)
        await panel.screenshot({
          path: process.env.RATEPRO_AUDIT_SHOTS + '/' + market + '-' + width + '.png',
        });
    }
    for (const missing of [path, '/data/open/v1/health.json']) {
      unavailable = missing;
      await visit();
      await panel.getByRole('alert').waitFor();
      if (missing === path) {
        assert.equal(
          await panel.locator('.audit-quote[data-state=unknown]').count(),
          health.sources.length,
        );
      } else {
        assert.equal(await panel.locator('.health-strip').count(), 0);
        assert((await panel.locator('.audit-quote time').count()) > 0);
      }
      unavailable = '';
      await panel.getByRole('button', { name: 'Retry' }).click();
      await panel.locator('.health-strip').first().waitFor();
      assert.equal(await panel.getByRole('alert').count(), 0);
    }
    assert(!requests.includes(other));
    assert(!requests.some((path) => path.endsWith('-history.csv')));
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      market +
        ' source audit · 1440px light, 320px dark, isolated feeds, lazy history, partial errors and retries passed',
    );
  }
} finally {
  await browser?.close();
  await server.close();
}
