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
    const docomo = jp.observations.find((o) => o.sourceId === 'jp-docomo-smtb');
    const flat = jp.observations.find((o) => o.sourceId === 'jp-flat35');
    for (const row of [docomo, flat]) {
      row.observedAt = observedAt;
      row.publicationMonth = mufg.publicationMonth;
    }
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

    await checkDbsHdb(page, planner, linked, checkLayout, noResults);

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
    const dbs = page.locator('[data-offer-id="dbs-hdb-cpf-oa"]');
    assert.equal(await dbs.getByLabel('Borrower age (years)').inputValue(), '');
    assert.equal(await dbs.getByLabel('HDB valuation (S$)').inputValue(), '');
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
    await checkDocomoLtv(page, docomo, planner, linked, checkLayout, noResults);
    assert.deepEqual(errors, []);
    console.log('Refinance offers passed for SG and JP');
  } finally {
    await context.close();
  }
}

// Start in table mode at 320 px and finish in card mode at 1440 px.
async function checkDocomoLtv(page, docomo, planner, linked, checkLayout, noResults) {
  await linked.getByText('Restore manual rates').click();
  await page.locator('#jp-refi-new-init').fill('3.14');
  const bank = (name) =>
    page.locator('.jp-bank-card').filter({ has: page.getByText(name, { exact: true }) });
  const openRates = async (card) =>
    card
      .locator('summary')
      .filter({ hasText: /^Refinance ·/ })
      .click();
  const card = bank('DOCOMO SMTB Net Bank');
  await openRates(card);
  const price = card.getByLabel('Property price (JPY)');
  const amount = page.locator('#jp-principal');
  const years = page.locator('#jp-years');
  const initial = page.locator('#jp-refi-new-init');
  const scenario = page.locator('#jp-rate');
  const estimate = card.locator('.offer-estimate');
  const use = card.locator('.jp-scenario-action');
  const rows = docomo.rates.filter((r) => r.purpose === 'Refinance');
  const checkMatch = async (index) => {
    const count = index === null ? 0 : 1;
    assert.equal(await estimate.count(), count);
    assert.equal(await use.count(), count);
    assert.equal(await card.locator('.docomo-match').count(), count);
    if (count) assert((await estimate.getAttribute('aria-label')).endsWith(rows[index].term));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await years.fill('25');
  await checkMatch(null);
  assert.match(await card.locator('output').innerText(), /property price/);
  await price.fill('40,000,000');
  for (const [balance, index] of [
    [32000000, 0],
    [32000001, 1],
    [36000000, 1],
    [36000001, 2],
    [40000000, 2],
    [40000001, 3],
  ]) {
    await amount.fill(String(balance));
    await checkMatch(index);
  }
  await amount.fill('30000000');
  await price.fill('32,000,000');
  await checkMatch(2);
  await use.click();
  assert.equal(await scenario.inputValue(), rows[2].annualRate.toFixed(3));
  await estimate.click();
  assert.match(await linked.innerText(), /LTV 93.75%/);
  assert.equal(await initial.inputValue(), String(rows[2].annualRate));
  await checkLayout('docomo-mobile');
  const interest = planner.locator('[data-choice="refinance"] p');
  const before = await interest.innerText();
  await linked.getByLabel('Balance (JPY)').fill('31000000');
  assert.equal(await amount.inputValue(), '31,000,000');
  assert.notEqual(await interest.innerText(), before);
  assert.equal(await page.locator('#jp-refi-fees').inputValue(), '682000');
  await amount.fill('32000001');
  await noResults();
  assert.match(await linked.getByRole('alert').innerText(), /LTV >100%/);
  assert.equal(await initial.inputValue(), '');
  assert.equal(await scenario.inputValue(), '');
  assert.equal(await page.locator('.scenario-calculator .payment strong').innerText(), '—');
  await checkLayout('docomo-crossed-mobile');
  await checkMatch(3);
  await amount.fill('30000000');
  assert.equal(await interest.innerText(), before);
  for (const raw of ['', '0', '-1', '32,00,000', '32000000.5']) {
    await linked.getByLabel('Property price (JPY)').fill(raw);
    await noResults();
    await checkMatch(null);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('group', { name: 'Rate display' }).getByText('Cards').click();
  await price.fill('37500000');
  await noResults();
  await checkMatch(0);
  await price.fill('32000000');
  await price.blur();
  await checkMatch(2);
  assert.equal(await interest.innerText(), before);
  await card.screenshot({ path: 'test-results/homepage/docomo-cards-desktop.png' });
  await checkLayout('docomo-desktop');
  await years.fill('36');
  await noResults();
  await estimate.click();
  const premium = docomo.conditions.match(
    /Terms over 35 and up to 40 years add ([0-9.]+) percentage points/,
  );
  const rate = rows[2].annualRate + Number(premium[1]);
  assert.equal(await initial.inputValue(), String(Number(rate.toFixed(6))));
  assert.equal(await scenario.inputValue(), rate.toFixed(3));
  assert.equal(await page.locator('#jp-refi-addon').inputValue(), '0');
  await checkLayout('docomo-premium-desktop');
  await linked.getByText('Restore manual rates').click();
  assert.equal(await initial.inputValue(), '3.14');
  await scenario.fill('2.7');
  await years.fill('25');
  await price.fill('25000000');
  assert.equal(await scenario.inputValue(), '2.7');
  const jhf = bank('JHF Flat 35');
  await openRates(jhf);
  await jhf.locator('.offer-estimate').click();
  assert.match(await linked.innerText(), /regardless of LTV/);
  await price.clear();
  await planner.locator('.holding-result').waitFor();
  await checkLayout('flat35-refinance-desktop');
}

async function checkDbsHdb(page, planner, linked, checkLayout, noResults) {
  const card = page.locator('[data-offer-id="dbs-hdb-cpf-oa"]');
  const action = card.locator('.offer-estimate');
  const age = card.getByLabel('Borrower age (years)');
  const value = card.getByLabel('HDB valuation (S$)');
  const balance = page.locator('#loan');
  const term = page.locator('#tenure');
  const initial = page.locator('#sg-refi-new-init');
  const checkComparison = async (pattern) => {
    await card.getByRole('checkbox', { name: 'Compare' }).check();
    await page.getByRole('button', { name: 'Compare packages' }).click();
    const monthly = page.getByRole('dialog').getByRole('row', { name: /Monthly estimate/ });
    assert.match(await monthly.innerText(), pattern);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Clear comparison' }).click();
  };
  const blocked = async (pattern) => {
    await noResults();
    assert.equal(await action.count(), 0);
    assert.equal(await initial.inputValue(), '');
    assert.match(await linked.getByRole('alert').innerText(), pattern);
  };
  const active = async (pattern) => {
    await planner.locator('.holding-result').waitFor();
    assert.equal(await action.count(), 1);
    assert.match(await linked.locator('output').innerText(), pattern);
    assert.equal(await linked.locator('.linked-steps b').count(), 3);
  };
  await balance.fill('300000');
  assert.equal(await action.count(), 0);
  await age.fill('40');
  assert.equal(await action.count(), 0);
  await value.fill('400,000');
  await action.click();
  await active(/Age 65 at maturity .* LTV 75%/);
  await checkLayout('dbs-hdb-mobile');
  await balance.fill('300000.01');
  await blocked(/75% limit/);
  assert.match(await linked.innerText(), /just above 75%/);
  await balance.fill('300000');
  await linked.getByLabel('Borrower age (years)').fill('41');
  assert.equal(await age.inputValue(), '41');
  await blocked(/55% limit/);
  await checkLayout('dbs-hdb-ineligible-mobile');
  await checkComparison(/55% limit/);
  await balance.fill('220000');
  await active(/Age 66 at maturity .* LTV 55%/);
  await balance.fill('220000.01');
  await blocked(/55% limit/);
  await balance.fill('220000');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await term.fill('30');
  await age.fill('35');
  await blocked(/up to 25 years/);
  await age.fill('36');
  await active(/Age 66 at maturity .* LTV 55%/);
  await checkComparison(/\$[0-9]/);
  await checkLayout('dbs-hdb-desktop');
  await term.fill('31');
  await blocked(/30 years/);
  await term.fill('25');
  await age.fill('41');
  await linked.getByLabel('HDB valuation (S$)').fill('399999.99');
  assert.equal(await value.inputValue(), '399999.99');
  await blocked(/55% limit/);
  for (const raw of ['', '0', '-1', '4e5', '4,00,000', '400000.001']) {
    await value.fill(raw);
    await blocked(/valuation/);
  }
  await value.fill('412345.67');
  await value.blur();
  await active(/Age 66 at maturity/);
  assert.equal(await value.inputValue(), '412,345.67');
  assert(
    !(await page.evaluate(() =>
      /412,?345[.]67/.test(JSON.stringify([localStorage, sessionStorage, location.href])),
    )),
  );
  await age.clear();
  await blocked(/borrower age/);
  await linked.getByText('Restore manual rates').click();
  assert.equal(await initial.inputValue(), '4.321');
  await balance.fill('500000');
  await page.setViewportSize({ width: 320, height: 850 });
}
