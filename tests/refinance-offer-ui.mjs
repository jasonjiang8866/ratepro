import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const fixture = (name) => JSON.parse(readFileSync('public/data/' + name + '.json', 'utf8'));

export async function checkRefinanceOffers(browser, base) {
  const context = await browser.newContext({ viewport: { width: 320, height: 850 } });
  try {
    // Stamp in-memory copies so the live site's age or month never drives fixture eligibility.
    const sg = fixture('rates');
    const sora = fixture('benchmarks/v1/SG/sora');
    const jp = fixture('rates-jp');
    const at = new Date(Date.parse(jp.generatedAt) + 60000);
    const observedAt = at.toISOString();
    sg.generatedAt = observedAt;
    const stale = new Date(at.getTime() - 8 * 86400000).toISOString();
    for (const row of sg.offers) row.observedAt = row.sourceId === 'sbi' ? stale : observedAt;
    sora.observedAt = observedAt;
    sora.latest.valueDate = sora.latest.publicationDate = observedAt.slice(0, 10);
    sora.recent = [sora.latest];
    const mufg = jp.observations.find((o) => o.sourceId === 'jp-mufg');
    const smbc = jp.observations.find((o) => o.sourceId === 'jp-smbc');
    smbc.observedAt = stale;
    smbc.publicationMonth = stale.slice(0, 7);
    jp.generatedAt = mufg.observedAt = observedAt;
    mufg.publicationMonth = new Date(at.getTime() + 9 * 3600000).toISOString().slice(0, 7);
    const feeds = new Map([
      ['/data/rates.json', sg],
      ['/data/rates-jp.json', jp],
      ['/data/benchmarks/v1/SG/sora.json', sora],
    ]);
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      const json = feeds.get(url.pathname);
      return json ? route.fulfill({ json }) : route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.clock.setFixedTime(new Date(at.getTime() + 60000));
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const planner = page.getByRole('region', {
      name: /total-cost and refinance break-even planner/,
    });
    const linked = planner.locator('[data-linked-offer]');
    const noResults = async () => {
      await planner.getByRole('alert').waitFor();
      assert.equal(
        await planner.locator('.refi-results,.holding-result,.linked-saving').count(),
        0,
      );
    };
    const checkLayout = async (name) => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert(await linked.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await linked.screenshot({ path: 'test-results/homepage/' + name + '.png' });
    };
    await page.goto(base + '/?market=SG#/rates');
    const fixed = page.locator('[data-offer-id="maybank-fixed-2y"]');
    const uob = page.locator('[data-offer-id="uob-sora-3m"]');
    await fixed.locator('.offer-estimate').waitFor();
    assert.match(await uob.innerText(), /Enable the MAS/);
    const staleCard = page.locator('[data-offer-id="sbi-fixed-2y"]');
    assert.equal(await staleCard.locator('.offer-estimate').count(), 0);
    assert.match(await staleCard.innerText(), /outdated/);
    await planner.locator('summary').click();
    await page.locator('#sg-refi-new-init').fill('4.321');
    await page.locator('#sg-refi-current').fill('3.123');
    await page.locator('#sg-refi-addon').fill('12');
    await planner.locator('summary').click();
    await fixed.locator('.offer-estimate').click();
    assert(await planner.locator('summary').evaluate((el) => el === document.activeElement));
    assert.match(await linked.innerText(), /Maybank/);
    assert.equal(await page.locator('#sg-refi-thereafter').inputValue(), '');
    await noResults();
    await linked.getByRole('button', { name: 'Enter rate' }).click();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'sg-refi-thereafter');
    await page.locator('#sg-refi-thereafter').fill('3.45');
    assert.match(await linked.innerText(), /Assumed 3[.]45%/);
    await linked.locator('.linked-saving').click();
    assert(
      await planner.locator('.holding-result').evaluate((el) => el === document.activeElement),
    );
    await planner.locator('.holding-result').waitFor();
    await page.locator('#apply-mas-sora').check();
    await noResults();
    await uob.locator('.offer-estimate').click();
    await page.locator('#sg-refi-horizon').fill('5');
    assert.match(await linked.innerText(), /3M SORA/);
    const spread = sg.offers.find((o) => o.id === 'uob-sora-3m').stages[0].benchmark.spread;
    assert.equal(
      Number(await page.locator('#sg-refi-new-init').inputValue()),
      Number((sora.latest.comp3m + spread).toFixed(4)),
    );
    assert.equal(await page.locator('#sg-refi-addon').inputValue(), '0');
    assert.equal(await page.locator('#sg-refi-current').inputValue(), '3.123');
    assert.deepEqual(
      await planner
        .locator('[data-rate-reset-month]')
        .evaluateAll((els) => els.map((el) => el.dataset.rateResetMonth)),
      ['25', '37'],
    );
    await checkLayout('sg-linked-mobile');
    await page.locator('#sg-refi-addon').fill('100');
    assert.match(await linked.innerText(), /additional [＋+]100 bps/);
    await page.locator('#sora-stress-slider').press('ArrowRight');
    await noResults();
    await uob.locator('.offer-estimate').click();
    assert.match(await linked.innerText(), /25 bps/);
    assert.equal(
      Number(await page.locator('#sg-refi-new-init').inputValue()),
      Number((sora.latest.comp3m + spread + 0.25).toFixed(4)),
    );
    const balance = page.getByLabel('Loan amount (S$)', { exact: true });
    await balance.fill('100');
    await noResults();
    await balance.fill('500000');
    await planner.locator('.holding-result').waitFor();
    await planner.getByText('Restore manual rates').click();
    assert.equal(await page.locator('#sg-refi-new-init').inputValue(), '4.321');
    assert.equal(await page.locator('#sg-refi-addon').inputValue(), '12');

    // The ordinary cache retains withdrawn products. The planner must drop them.
    await uob.locator('.offer-estimate').click();
    feeds.set('/data/rates.json', {
      ...sg,
      offers: sg.offers.filter((o) => o.id !== 'uob-sora-3m'),
    });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await uob.getByText(/Refresh to verify/).waitFor();
    await noResults();
    assert.equal(await uob.locator('.offer-estimate').count(), 0);

    // A valid local row is not authenticated by its claimed method.
    await fixed.locator('.offer-estimate').click();
    const row = sg.offers.find((o) => o.id === 'maybank-fixed-2y');
    const newer = { ...row, observedAt: new Date(at.getTime() + 1000).toISOString() };
    await page.getByLabel('Import rate observations').setInputFiles({
      name: 'fixture.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...sg, offers: [newer] })),
    });
    await linked.getByRole('alert').waitFor();
    assert.equal(await fixed.locator('.offer-estimate').count(), 0);
    await page.evaluate(
      (original) => {
        const key = 'ratepro.cache.v1';
        const cache = JSON.parse(localStorage.getItem(key));
        const row = cache.offers.find((o) => o.id === 'maybank-fixed-2y');
        Object.assign(row, original);
        row.stages[0].rate = row.stages[0].rate === 0 ? 1 : 0;
        localStorage.setItem(key, JSON.stringify(cache));
      },
      fixture('rates').offers.find((o) => o.id === row.id),
    );
    await page.reload();
    await fixed.getByText(/Refresh to verify/).waitFor();
    assert.equal(await fixed.locator('.offer-estimate').count(), 0);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(base + '/?market=JP#/rates');
    const purpose = page.getByLabel('Japan borrowing purpose');
    await purpose.waitFor();
    assert.equal(await page.locator('.offer-estimate').count(), 0);
    await purpose.selectOption('Refinance');
    const variable = mufg.rates.find((r) => r.purpose === 'Refinance' && r.kind === 'Variable');
    const action = (rate) =>
      page.getByRole('button', {
        name: 'Estimate refinancing with MUFG Bank ' + rate.label + ' ' + rate.term,
        exact: true,
      });
    await planner.locator('summary').click();
    await planner.locator('.holding-toggle input').check();
    await page.locator('#JP-holding-refinanceMonths').fill('48');
    await action(variable).click();
    assert.equal(await page.locator('#JP-holding-refinanceMonths').inputValue(), '48');
    await planner.locator('.holding-toggle input').uncheck();
    await page
      .locator('.jp-bank-card')
      .filter({ hasText: 'SMBC' })
      .getByText(/Check the latest publication/)
      .first()
      .waitFor({ state: 'attached' });
    assert.equal(await linked.getAttribute('data-linked-offer'), variable.id);
    assert.equal(await page.locator('#jp-refi-new-init').inputValue(), String(variable.annualRate));
    assert.match(await linked.innerText(), /Applied rate/);
    await planner.locator('.holding-result').waitFor();
    await checkLayout('jp-linked-desktop');
    await page.getByRole('group', { name: 'Rate display' }).getByText('Table').click();
    await action(
      mufg.rates.find((r) => r.purpose === 'Refinance' && r.kind === 'Initial fixed'),
    ).click();
    await noResults();
    await page.locator('#jp-refi-thereafter').fill('3.25');
    assert.match(await linked.innerText(), /Assumed 3[.]25%/);
    await planner.locator('.holding-result').waitFor();
    await page.setViewportSize({ width: 320, height: 850 });
    await checkLayout('jp-linked-mobile');
    assert.deepEqual(errors, []);
    console.log('Refinance offers passed for SG and JP');
  } finally {
    await context.close();
  }
}
