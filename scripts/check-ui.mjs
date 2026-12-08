import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const corpus = ['insights', 'promotions'].flatMap((folder) =>
  readdirSync(`content/${folder}`)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(`content/${folder}/${file}`, 'utf8'))),
);
const base = 'http://127.0.0.1:4173';
const server = spawn(
  process.execPath,
  [
    'node_modules/vite/bin/vite.js',
    'preview',
    '--host',
    '127.0.0.1',
    '--port',
    '4173',
    '--strictPort',
  ],
  { stdio: 'inherit' },
);
let browser;
try {
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) throw new Error('Preview server exited');
    if (
      await fetch(base)
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    if (i === 59) throw new Error('Preview not ready');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  mkdirSync('test-results/homepage', { recursive: true });
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'light',
  });
  // This suite tests the built UI, not external lender retrieval.
  await context.route('**/*', (route) =>
    route.request().url().startsWith(base) ? route.continue() : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fits = async () =>
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      `No horizontal overflow: ${JSON.stringify(
        await page.evaluate(() =>
          [...document.querySelectorAll('body *')]
            .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
            .map((el) => ({
              tag: el.tagName,
              className: el.className,
              width: el.getBoundingClientRect().width,
              right: el.getBoundingClientRect().right,
            }))
            .slice(0, 15),
        ),
      )}`,
    );
  await page.goto(base);
  await page.getByRole('heading', { name: 'Singapore mortgage monitor' }).waitFor();
  await page.getByRole('slider', { name: 'Inspect SORA fixing' }).waitFor();
  await page.getByRole('list', { name: 'Published record counts' }).waitFor();
  const openData = (name) => JSON.parse(readFileSync(`public/data/open/v1/${name}.json`, 'utf8'));
  const fixings = openData('sg-sora').rows;
  const fixingSlider = page.getByRole('slider', { name: 'Inspect SORA fixing' });
  assert.equal(
    await page.locator('.coverage-head strong').innerText(),
    String(openData('sg-rates').count),
  );
  for (const [tenor, field] of [
    ['1M', 'comp_1m_pct'],
    ['3M', 'comp_3m_pct'],
  ]) {
    await page.getByRole('button', { name: `${tenor} compounded SORA` }).click();
    assert.equal(
      await page.locator('.monitor-value').innerText(),
      fixings.at(-1)[field].toFixed(4) + '%',
    );
    await fixingSlider.press('Home');
    assert.match(
      await fixingSlider.getAttribute('aria-valuetext'),
      new RegExp(fixings[0][field].toFixed(4).replace('.', '\\.')),
    );
    await fixingSlider.press('End');
    assert.equal(await fixingSlider.getAttribute('aria-valuenow'), String(fixings.length));
  }
  await fixingSlider.blur();
  await page.locator('.story-list[data-market="SG"]').waitFor();
  await fits();
  assert.equal(await page.locator('h1').count(), 1);
  await page.screenshot({
    path: 'test-results/homepage/desktop-light.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.getByRole('button', { name: 'Buying & refinancing guides', exact: true }).click();
  await page.locator('.story-list[data-category="guide"]').waitFor();
  assert.equal(
    await page.locator('.story-row').count(),
    Math.min(
      20,
      corpus.filter((a) => (a.market ?? 'SG') === 'SG' && a.category === 'guide').length,
    ),
  );
  await page.getByRole('button', { name: 'All stories', exact: true }).click();
  await page.locator('.story-list[data-category="all"]').waitFor();
  assert.ok((await page.locator('.story-row').count()) >= 3);
  await page.getByRole('link', { name: 'Read the briefing', exact: true }).click();
  await page.getByRole('heading', { name: 'At a glance', exact: true }).waitFor();
  assert.match(page.url(), /#\/read\//);
  assert.equal(await page.locator('h1').count(), 1);
  assert.ok((await page.locator('.reader-sources a[href^="https://"]').count()) >= 1);
  await fits();
  await page.screenshot({
    path: 'test-results/homepage/article-desktop.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.reload();
  await page.getByRole('heading', { name: 'At a glance', exact: true }).waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: 'Singapore mortgage monitor' }).waitFor();
  await page.getByRole('link', { name: 'Compare home loans', exact: true }).click();
  await page.getByRole('heading', { name: 'Find your starting point' }).waitFor();
  // The skip link must not overwrite the hash route or send readers home.
  await page.getByRole('link', { name: 'Skip to content', exact: true }).focus();
  await page.keyboard.press('Enter');
  assert.match(page.url(), /#\/rates$/);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'main');
  await page.locator('.offer-card').first().waitFor();
  assert.equal(
    await page.locator('.offer-card').count(),
    JSON.parse(readFileSync('public/data/rates.json', 'utf8')).offers.length,
  );
  await page.getByLabel('Lender', { exact: true }).selectOption('Maybank');
  await page.getByLabel('Property stage', { exact: true }).selectOption('Under construction');
  const buc = page.locator('.offer-card');
  assert.equal(await buc.count(), 2);
  for (const tenor of ['1M', '3M']) {
    const card = buc.filter({
      has: page.getByRole('heading', { name: `${tenor} SORA · building under construction` }),
    });
    await card.locator('summary').click();
    const cardText = await card.innerText();
    assert.match(cardText, /No lock-in/);
    assert.match(cardText, /Formula only/);
    assert.ok(cardText.includes(`${tenor} Compounded SORA +`));
    assert.match(cardText, tenor === '1M' ? /1st drawdown to TOP/ : /One-time free conversion/);
    assert.match(cardText, /TOP to within 6 months from TOP/);
    assert.match(cardText, /Observed .*SGT/s);
    assert.equal(
      await card.getByRole('link', { name: 'View official source' }).getAttribute('href'),
      'https://www.maybank2u.com.sg/en/rates/rates-sora.page',
    );
    await card.getByRole('checkbox', { name: 'Compare' }).check();
  }
  await page.getByRole('button', { name: 'Compare packages' }).click();
  const payments = page.getByRole('dialog').getByRole('row', { name: /Monthly estimate/ });
  assert.deepEqual(
    await payments.locator('td').allTextContents(),
    Array(2).fill('Progressive drawdown; check source'),
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear comparison' }).click();
  await page.getByLabel('Property stage', { exact: true }).selectOption('All stages');
  // Expanded SG sources and unknown construction eligibility stay distinct.
  await page.getByLabel('Lender', { exact: true }).selectOption('SBI');
  assert.equal(await page.locator('.offer-card').count(), 3);
  await page.getByLabel('Property stage', { exact: true }).selectOption('Under construction');
  assert.equal(await page.locator('.offer-card').count(), 1);
  await page.getByLabel('Lender', { exact: true }).selectOption('All lenders');
  await page.getByLabel('Property stage', { exact: true }).selectOption('Confirm with lender');
  assert.equal(await page.locator('.offer-card').count(), 4);
  assert.ok(
    (await page.locator('.offer-card').allTextContents()).every((text) => text.includes('Citi')),
  );
  await page.getByLabel('Property stage', { exact: true }).selectOption('All stages');
  // Opt-in MAS SORA benchmark illustration & stress-test slider.
  const soraPanel = page.getByRole('region', { name: 'MAS SORA benchmark' });
  await soraPanel.waitFor();
  const soraToggle = soraPanel.getByRole('checkbox', {
    name: /Illustrate SORA packages with MAS fixing/,
  });
  assert.equal(await soraToggle.isChecked(), false, 'MAS SORA illustration starts off by default');
  await soraToggle.check();
  await soraPanel.getByRole('slider', { name: /SORA stress test/ }).waitFor();
  assert.match(await page.locator('.offer-card').first().innerText(), /Illustrative|observed rate/);
  await fits();
  await soraToggle.uncheck();
  await page.getByRole('heading', { name: 'Make the numbers real.' }).waitFor();
  // SG uses the same scenario card and ring as JP, with its own currency and limits.
  const sgCalculator = page.getByRole('region', { name: 'SGD repayment calculator' });
  const sgRing = sgCalculator.getByRole('img', { name: /Constant-rate illustration/ });
  assert.equal(await page.getByLabel('Loan amount (S$)', { exact: true }).inputValue(), '500,000');
  assert.match(await sgCalculator.locator('.payment strong').innerText(), /2,268/);
  assert.match(
    await sgRing.getAttribute('aria-label'),
    /principal \$500,000, total interest \$180,504/,
  );
  assert.equal(await sgRing.locator('span').innerText(), '25\nyears');
  assert.match(await sgCalculator.locator('.payment').innerText(), /SGD/);
  await sgCalculator.locator('summary').click();
  assert.match(await sgCalculator.locator('details').innerText(), /CPF effects/);
  assert.doesNotMatch(await sgCalculator.locator('details').innerText(), /Flat35/);
  await sgCalculator.locator('summary').click();
  await sgCalculator.screenshot({ path: 'test-results/homepage/sg-calculator-desktop-light.png' });
  await page.setViewportSize({ width: 320, height: 740 });
  await sgCalculator.screenshot({ path: 'test-results/homepage/sg-calculator-mobile-light.png' });
  await fits();
  await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
  await sgCalculator.screenshot({ path: 'test-results/homepage/sg-calculator-mobile-dark.png' });
  await fits();
  await page.getByRole('button', { name: 'Use light theme', exact: true }).click();
  await page.getByLabel('Your assumed annual rate (%)').fill('0');
  assert.match(await sgCalculator.locator('.payment strong').innerText(), /1,667/);
  assert.match(await sgRing.getAttribute('aria-label'), /total interest \$0$/);
  assert.match(await sgRing.getAttribute('style'), /100%/);
  for (const [label, invalid, restore] of [
    ['Your assumed annual rate (%)', '', '2.6'],
    ['Tenure (years)', '36', '25'],
    ['Loan amount (S$)', '0', '500000'],
  ]) {
    await page.getByLabel(label, { exact: true }).fill(invalid);
    assert.equal(await sgRing.count(), 0, 'Invalid scenarios must not retain a stale ring');
    assert.equal(await sgCalculator.locator('.payment strong').innerText(), '—');
    await page.getByLabel(label, { exact: true }).fill(restore);
    await sgRing.waitFor();
  }
  await page.getByLabel('Loan amount (S$)', { exact: true }).fill('750000');
  assert.match(await sgRing.getAttribute('aria-label'), /principal \$750,000/);
  await page.getByLabel('Loan amount (S$)', { exact: true }).fill('500000');
  // Verify SG total-cost & refinance break-even planner at 320px and 1440px.
  const sgRefi = page.getByRole('region', {
    name: 'SGD total-cost and refinance break-even planner',
  });
  await sgRefi.locator('summary').click();
  assert.match(await sgRefi.innerText(), /Month 2/);
  await sgRefi.getByLabel('Thereafter rate (%)', { exact: true }).fill('5');
  const sgSavings = sgRefi.getByRole('img', { name: 'SGD cumulative savings, months 0 to 36' });
  await sgSavings.waitFor();
  assert.equal(await sgSavings.locator('[data-rate-reset-month="25"]').count(), 1);
  for (const [metric, first, loss] of [['netEconomicSaving', 2, 35], ['cashFlowSaving', 3, 34]]) {
    assert.equal(await sgSavings.locator(`[data-metric="${metric}"][data-event="break-even"][data-month="${first}"]`).count(), 1);
    assert.equal(await sgSavings.locator(`[data-metric="${metric}"][data-event="return-to-loss"][data-month="${loss}"]`).count(), 1);
  }
  assert.match(await sgRefi.innerText(), /Return to loss: Month 35/);
  assert.match(await sgRefi.innerText(), /Return to loss: Month 34/);
  assert.match(await sgRefi.innerText(), /Sustained to loan end: None/);
  await fits();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await fits();
  await page.setViewportSize({ width: 320, height: 844 });
  await sgRefi.getByLabel('Evaluation horizon (years)', { exact: true }).fill('1');
  assert.equal(await sgRefi.locator('[data-rate-reset-month]').count(), 0);
  assert.match(await sgRefi.innerText(), /Month 35 \(beyond horizon\)/);
  await sgRefi.getByRole('button', { name: 'Full loan term', exact: true }).click();
  await sgRefi.getByRole('img', { name: 'SGD cumulative savings, months 0 to 300' }).waitFor();
  assert.equal(await sgRefi.locator('[data-rate-reset-month="25"]').count(), 1);
  await fits();
  await sgRefi.getByLabel('Evaluation horizon (years)', { exact: true }).fill('3');
  await sgRefi.getByRole('button', { name: '3y horizon', exact: true }).click();
  await sgRefi.getByLabel('Thereafter rate (%)', { exact: true }).fill('');
  assert.equal(await sgRefi.locator('.refi-savings').count(), 0);
  await sgRefi.getByLabel('Thereafter rate (%)', { exact: true }).fill('2.8');
  await sgRefi.getByRole('button', { name: 'Reprice (S$800 fee)', exact: true }).click();
  assert.match(await sgRefi.innerText(), /\$800/);
  await fits();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await fits();
  await sgRefi.locator('summary').click();
  await page.getByRole('link', { name: 'Our sources', exact: true }).click();
  await page.getByRole('heading', { name: 'Follow the information back.' }).waitFor();
  const sgOpenData = page.getByRole('region', { name: 'Singapore open data downloads and feeds' });
  await sgOpenData.getByText('Singapore published home loan rates (CSV)').waitFor();
  assert.equal(await sgOpenData.locator('.open-data-card').count(), 6);
  assert.equal(await sgOpenData.locator('a[href*="/jp-"]').count(), 0);
  await fits();
  await page.getByRole('link', { name: 'RatePro home', exact: true }).click();
  await page.getByRole('heading', { name: 'Singapore mortgage monitor' }).waitFor();
  await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('class'), 'dark');
  await page.screenshot({
    path: 'test-results/homepage/desktop-dark.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await fits();
  await page.screenshot({
    path: 'test-results/homepage/mobile-dark.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.getByRole('button', { name: 'Use light theme', exact: true }).click();
  await page.screenshot({
    path: 'test-results/homepage/mobile-light.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.getByRole('link', { name: 'Read terms & evidence', exact: true }).first().click();
  await page.getByRole('heading', { name: 'The eligibility & conditions' }).waitFor();
  await fits();
  await page.screenshot({
    path: 'test-results/homepage/article-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.goto(`${base}/#/read/does-not-exist`);
  await page.getByRole('heading', { name: 'We couldn’t find that report.' }).waitFor();
  await page.getByRole('link', { name: 'Back to the journal', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 740 });
  await fits();
  await page.keyboard.press('Tab');
  // Countries must isolate content, data retrieval, currency and shared links.
  const jpRequests = [];
  page.on('request', (request) => {
    if (request.url().includes('/data/rates.json')) jpRequests.push(request.url());
  });
  await page.getByLabel('Country / market').selectOption('JP');
  await page.getByText('THE JAPAN HOME LOAN JOURNAL', { exact: true }).waitFor();
  assert.equal(await page.locator('.brand-sg').innerText(), 'JP');
  await page.locator('.story-list[data-market="JP"]').waitFor();
  await page.getByRole('list', { name: 'Published record counts' }).waitFor();
  assert.equal(
    await page.locator('.coverage-head strong').innerText(),
    String(openData('jp-rates').count),
  );
  assert.equal(await page.locator('.market-monitor [aria-label="SORA tenor"]').count(), 0);
  assert.equal(
    await page.locator('.story-row').count(),
    Math.min(20, corpus.filter((a) => a.market === 'JP').length),
  );
  assert.equal(
    await page
      .locator('.journal')
      .innerText()
      .then((t) => /UOB|SORA|HDB/.test(t)),
    false,
  );
  await fits();
  await page.screenshot({ path: 'test-results/homepage/japan-mobile-light.png', fullPage: true });
  const jpFeed = JSON.parse(readFileSync('public/data/rates-jp.json', 'utf8'));
  const flat35 = jpFeed.observations.find((o) => o.sourceId === 'jp-flat35');
  await page.clock.setFixedTime(new Date(flat35.observedAt));
  await page.reload();
  await page.getByText('THE JAPAN HOME LOAN JOURNAL', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Compare rates', exact: true }).click();
  await page.getByRole('heading', { name: 'Published bank rates', exact: true }).waitFor();
  assert.equal(await page.locator('.jp-bank-card').count(), jpFeed.observations.length);
  const expectedRate = (purpose) =>
    jpFeed.observations
      .find((o) => o.sourceId === 'jp-mufg')
      .rates.find((r) => r.kind === 'Variable' && r.purpose === purpose)
      .annualRate.toFixed(3) + '%';
  const expectedFlat35 =
    jpFeed.observations
      .find((o) => o.sourceId === 'jp-flat35')
      .rates.find((r) => r.id === 'jp-flat35-purchase-full-term-fixed-flat35-ltv90')
      .annualRate.toFixed(3) + '%';
  const calculator = page.getByRole('region', { name: 'JPY repayment calculator' });
  const scenarioRate = calculator.getByLabel('Your assumed annual rate (%)');
  for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 740 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    const result = await calculator.locator('.payment strong').boundingBox();
    assert.ok(result && result.y >= 0 && result.y + result.height <= viewport.height, 'Initial payment fits in the first viewport');
    await page.screenshot({ path: `test-results/homepage/japan-initial-scenario-${viewport.width}.png` });
  }
  assert.equal((await scenarioRate.inputValue()) + '%', expectedFlat35);
  assert.match(
    await calculator.locator('.scenario-rate-note').innerText(),
    /JHF Flat 35.*LTV ≤90%/,
  );
  const monthlyYen = (amount, annualRate, years) => {
    const r = annualRate / 1200;
    return new Intl.NumberFormat('en-JP', { style: 'currency', currency: 'JPY' }).format(
      (amount * r) / (1 - (1 + r) ** (-years * 12)),
    );
  };
  assert.equal(
    await calculator.locator('.payment strong').innerText(),
    monthlyYen(30000000, parseFloat(expectedFlat35), 35),
  );
  const docomo = page
    .locator('.jp-bank-card')
    .filter({ has: page.getByText('DOCOMO SMTB Net Bank', { exact: true }) });
  assert.match(await docomo.innerText(), /SBI Sumishin Net Bank.*住信SBIネット銀行/);
  await docomo.locator('summary').first().click();
  const docomoRates = jpFeed.observations.find((o) => o.sourceId === 'jp-docomo-smtb').rates;
  const docomoPurchase = docomoRates.find((r) => r.purpose === 'Purchase' && r.term === 'LTV ≤80%');
  const docomoButton = (row) =>
    docomo.getByRole('button', {
      name: 'Use DOCOMO SMTB Net Bank ' + row.label + ' ' + row.purpose + ' in calculator',
      exact: true,
    });
  await docomoButton(docomoPurchase).click();
  assert.equal(await scenarioRate.inputValue(), docomoPurchase.annualRate.toFixed(3));
  assert.match(
    await calculator.locator('.scenario-rate-note').innerText(),
    /DOCOMO SMTB Net Bank.*LTV ≤80%.*Minimum applied rate/,
  );
  const au = page
    .locator('.jp-bank-card')
    .filter({ has: page.getByText('au Jibun Bank', { exact: true }) });
  const auRates = jpFeed.observations.find((o) => o.sourceId === 'jp-au-jibun').rates;
  await au.locator('summary').first().click();
  const useAu = au.getByRole('button', { name: /^Use au Jibun Bank/ });
  await useAu.click();
  const purchaseAu = auRates.find((r) => r.purpose === 'Purchase');
  assert.equal(await scenarioRate.inputValue(), purchaseAu.annualRate.toFixed(3));
  assert.equal(await scenarioRate.evaluate((input) => input.validity.valid), true);
  assert.equal(await calculator.evaluate((el) => el === document.activeElement), true);
  assert.equal(
    await calculator.locator('.payment strong').innerText(),
    monthlyYen(30000000, purchaseAu.annualRate, 35),
  );
  assert.equal(await page.locator('.jp-bank-card input:checked').count(), 0);
  assert.match(
    await page.locator('.jp-bank-card').first().innerText(),
    new RegExp(expectedRate('Purchase').replace('.', '\\.')),
  );
  await page.locator('.jp-bank-card').nth(2).locator('summary').first().click();
  assert.match(
    await page.locator('.jp-bank-card').nth(2).innerText(),
    new RegExp(expectedFlat35.replace('.', '\\.')),
  );
  await page.locator('.jp-bank-card').nth(2).locator('summary').first().click();
  await page.getByLabel('Japan borrowing purpose').selectOption('Refinance');
  await page.getByRole('button', { name: 'Variable rates', exact: true }).click();
  assert.equal(await page.locator('.jp-bank-card').first().getByRole('checkbox').count(), 1);
  await page.locator('.jp-bank-card').first().getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await page.getByRole('region', { name: 'MUFG Bank rate table', exact: true }).waitFor();
  const docomoRefinance = docomoRates.find(
    (r) => r.purpose === 'Refinance' && r.term === 'LTV ≤80%',
  );
  await docomoButton(docomoRefinance).click();
  assert.equal(await scenarioRate.inputValue(), docomoRefinance.annualRate.toFixed(3));
  assert.match(
    await calculator.locator('.scenario-rate-note').innerText(),
    /DOCOMO SMTB Net Bank.*Refinance/,
  );
  await calculator.getByLabel('Tenure (years)').fill('25');
  await scenarioRate.fill('2.7');
  assert.equal(await calculator.locator('.scenario-rate-note').count(), 0);
  await useAu.click();
  assert.equal(
    await scenarioRate.inputValue(),
    auRates.find((r) => r.purpose === 'Refinance').annualRate.toFixed(3),
  );
  assert.equal(await calculator.getByLabel('Tenure (years)').inputValue(), '25');
  assert.match(
    await calculator.locator('.scenario-rate-note').innerText(),
    /au Jibun Bank.*Refinance/,
  );
  await calculator.getByLabel('Tenure (years)').fill('35');
  assert.equal(
    await page.locator('.jp-bank-card input:checked').count(),
    1,
    'View changes preserve selection',
  );
  await page.getByRole('button', { name: 'Cards', exact: true }).click();
  assert.equal(await page.locator('.jp-bank-card input:checked').count(), 1);
  await page.getByRole('button', { name: 'Show all types', exact: true }).click();
  assert.equal(
    await page.locator('.jp-bank-card input:checked').count(),
    0,
    'Rate-type filters clear selection',
  );
  assert.ok(
    (await page.locator('.jp-bank-card').first().innerText()).includes(expectedRate('Refinance')),
  );
  assert.equal(await page.getByLabel('Loan amount (JPY)').inputValue(), '30,000,000');
  await fits();
  await page.screenshot({ path: 'test-results/homepage/japan-rates-mobile.png', fullPage: true });
  // Compare terms without silently ranking different rate bases or purposes.
  const jpChecks = page.locator('.jp-bank-card').first().getByRole('checkbox');
  await jpChecks.nth(0).check();
  assert.equal(
    await page.getByRole('button', { name: 'Compare terms', exact: true }).isEnabled(),
    false,
  );
  await jpChecks.nth(1).check();
  await page.locator('.jp-bank-card').nth(1).locator('summary').first().click();
  await page.locator('.jp-bank-card').nth(1).getByRole('checkbox').first().check();
  assert.equal(await jpChecks.nth(2).isEnabled(), false, 'Selection capped at three');
  await fits();
  await page.getByRole('button', { name: 'Compare terms', exact: true }).click();
  const jpDialog = page.getByRole('dialog', { name: 'Compare Japan loan terms' });
  await jpDialog.waitFor();
  assert.equal(await jpDialog.locator('.comparison-visual-card').count(), 3);
  assert.equal(
    await jpDialog.getByRole('link', { name: /official rates/ }).count(),
    0,
    'Full terms start collapsed',
  );
  await page.screenshot({ path: 'test-results/homepage/japan-comparison-cards-mobile.png' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: 'test-results/homepage/japan-comparison-cards-desktop.png' });
  await page.setViewportSize({ width: 320, height: 740 });
  await jpDialog.getByText('Full terms, fees & sources', { exact: true }).click();
  assert.match(await jpDialog.innerText(), /Different rate bases/);
  assert.match(await jpDialog.innerText(), /Different rate types or fixed periods/);
  assert.match(await jpDialog.innerText(), /To verify/);
  assert.equal(await jpDialog.getByRole('link', { name: /official rates/ }).count(), 3);
  assert.equal(
    await jpDialog
      .getByRole('row', { name: /Borrowing purpose/ })
      .innerText()
      .then((t) => (t.match(/Refinance/g) ?? []).length),
    3,
  );
  assert.ok(
    await jpDialog
      .getByRole('row', { name: /Published annual rate/ })
      .innerText()
      .then((t) => t.includes(expectedRate('Refinance'))),
  );
  await page.screenshot({ path: 'test-results/homepage/japan-comparison-mobile.png' });
  const jpMobileGeometry = await jpDialog.evaluate((el) => ({
    dialog: { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth },
    children: [...el.children].map((child) => ({
      tag: child.tagName,
      class: child.className,
      clientWidth: child.clientWidth,
      scrollWidth: child.scrollWidth,
    })),
  }));
  assert.equal(
    jpMobileGeometry.dialog.scrollWidth <= jpMobileGeometry.dialog.clientWidth,
    true,
    `Mobile dialog contains the table overflow: ${JSON.stringify(jpMobileGeometry)}`,
  );
  await fits();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: 'test-results/homepage/japan-comparison-desktop.png' });
  await jpDialog
    .getByRole('button', { name: /^Remove / })
    .last()
    .click();
  assert.equal(
    await jpDialog
      .getByRole('note', { name: 'Comparison differences' })
      .innerText()
      .then((t) => t.includes('Different rate bases')),
    false,
  );
  await page.keyboard.press('Escape');
  await jpDialog.waitFor({ state: 'hidden' });
  assert.equal(await jpDialog.count(), 0);
  assert.equal(
    await page
      .getByRole('button', { name: 'Compare terms', exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  assert.equal(await jpChecks.nth(2).isEnabled(), true);
  await page.getByLabel('Japan borrowing purpose').selectOption('Purchase');
  assert.equal(await page.getByLabel('Japan comparison selection').count(), 0);
  assert.equal(await page.locator('.jp-bank-card input:checked').count(), 0);
  await jpChecks.nth(0).check();
  await jpChecks.nth(1).check();
  await page.getByRole('button', { name: 'Compare terms', exact: true }).click();
  await jpDialog
    .getByRole('button', { name: /^Remove / })
    .first()
    .click();
  await jpDialog.waitFor({ state: 'hidden' });
  assert.equal(await jpDialog.count(), 0, 'Removing down to one closes comparison');
  await page.getByRole('button', { name: 'Clear Japan comparison', exact: true }).click();
  assert.equal(await page.locator('.jp-bank-card input:checked').count(), 0);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.getByLabel('Your assumed annual rate (%)').fill('2');
  await page.getByRole('img', { name: /Constant-rate illustration: principal/ }).waitFor();
  await page.screenshot({
    path: 'test-results/homepage/japan-repayment-ring-mobile.png',
    fullPage: true,
  });
  assert.match(await page.locator('.payment strong').innerText(), /[¥￥]/);
  assert.equal(await page.locator('.offer-card').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Refresh rates', exact: true }).count(), 0);
  await page.getByLabel('Your assumed annual rate (%)').fill('');
  assert.equal(
    await page.getByRole('img', { name: /Constant-rate illustration: principal/ }).count(),
    0,
  );
  assert.equal(await page.locator('.payment strong').innerText(), '—');
  await page.getByLabel('Your assumed annual rate (%)').fill('0');
  assert.match(await page.locator('.payment strong').innerText(), /71,429/);
  // Verify JP total-cost & refinance break-even planner at 320px.
  const jpRefi = page.getByRole('region', {
    name: 'JPY total-cost and refinance break-even planner',
  });
  await jpRefi.locator('summary').click();
  assert.match(await jpRefi.innerText(), /[¥￥]660,000/);
  await jpRefi.getByRole('button', { name: 'Flat 35 Duet (+18 bps)', exact: true }).click();
  assert.equal(await jpRefi.getByLabel('Rate add-on / stress (bps)').inputValue(), '18');
  await jpRefi.getByLabel('Rate add-on / stress (bps)', { exact: true }).fill('0');
  await jpRefi.getByLabel('Initial period (years)', { exact: true }).fill('5');
  await jpRefi.getByLabel('Thereafter rate (%)', { exact: true }).fill('3.5');
  await jpRefi.getByLabel('Evaluation horizon (years)', { exact: true }).fill('6');
  const jpSavings = jpRefi.getByRole('img', { name: 'JPY cumulative savings, months 0 to 72' });
  await jpSavings.waitFor();
  assert.equal(await jpSavings.locator('[data-rate-reset-month="61"]').count(), 1);
  assert.equal(await jpSavings.locator('[data-metric="netEconomicSaving"][data-event="break-even"][data-month="50"]').count(), 1);
  assert.equal(await jpSavings.locator('[data-metric="netEconomicSaving"][data-event="return-to-loss"][data-month="65"]').count(), 1);
  assert.equal(await jpSavings.locator('[data-metric="cashFlowSaving"]').count(), 0);
  assert.match(await jpRefi.innerText(), /Return to loss: Month 65/);
  await fits();
  await jpRefi.locator('summary').click();
  await fits();
  // Verify Japan monthly rate-day diff bulletin and full History route.
  const jpDiff = page.getByRole('region', { name: 'Japan monthly rate-day changes' });
  await jpDiff.getByText(/Latest rate-day moves/).waitFor();
  assert.match(await jpDiff.innerText(), /\+25 bps/);
  assert.match(await jpDiff.innerText(), /JHF Flat 35/);
  await jpDiff.getByRole('button', { name: 'Refinance', exact: true }).click();
  assert.match(await jpDiff.innerText(), /Refinance/);
  await fits();
  await jpDiff.getByRole('link', { name: /Open full monthly change log/ }).click();
  await page.getByRole('heading', { name: /What changed on/ }).waitFor();
  await fits();
  await page.getByRole('link', { name: 'Our sources', exact: true }).click();
  await page.getByRole('heading', { name: 'Follow Japan’s sources.' }).waitFor();
  const jpOpenData = page.getByRole('region', { name: 'Japan open data downloads and feeds' });
  await jpOpenData.getByText('Japan published mortgage rates (CSV)').waitFor();
  assert.equal(await jpOpenData.locator('.open-data-card').count(), 4);
  assert.equal(await jpOpenData.locator('a[href*="/sg-"]').count(), 0);
  await fits();
  assert.equal(await page.locator('.jp-tools a[href*=".sg"]').count(), 0);
  assert.deepEqual(jpRequests, [], 'Japan must not request the Singapore rate feed');
  const offline = await context.newPage();
  await offline.route('**/data/rates-jp.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ market: 'SG' }),
    }),
  );
  await offline.goto(`${base}/?market=JP#/rates`);
  await offline.getByRole('status').filter({ hasText: 'Published feed unavailable' }).waitFor();
  assert.equal(await offline.locator('.jp-bank-card').count(), jpFeed.observations.length);
  assert.ok(
    (await offline.locator('.jp-bank-card').first().innerText()).includes(expectedRate('Purchase')),
  );
  await offline.close();

  await page.getByRole('link', { name: 'RatePro home', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByText('THE JAPAN HOME LOAN JOURNAL', { exact: true }).waitFor();
  await page.screenshot({ path: 'test-results/homepage/japan-desktop-light.png', fullPage: true });
  await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
  await page.screenshot({ path: 'test-results/homepage/japan-desktop-dark.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/homepage/japan-mobile-dark.png', fullPage: true });
  await page.getByRole('link', { name: 'Read terms & evidence', exact: true }).first().click();
  await page.getByRole('heading', { name: 'The eligibility & conditions' }).waitFor();
  assert.match(await page.locator('.reader-sources').innerText(), /JST/);
  await page.reload();
  await page.getByRole('heading', { name: 'The eligibility & conditions' }).waitFor();
  await page.getByLabel('Country / market').selectOption('SG');
  await page.getByText('THE SINGAPORE HOME LOAN JOURNAL', { exact: true }).waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: 'The eligibility & conditions' }).waitFor();
  assert.equal(await page.locator('.brand-sg').innerText(), 'JP');
  await page.goForward();
  await page.getByText('THE SINGAPORE HOME LOAN JOURNAL', { exact: true }).waitFor();
  // Saved JP never changes the meaning of an old Singapore hash link.
  await page.getByLabel('Country / market').selectOption('JP');
  await page.goto(`${base}/#/read/2026-11-hdb-quarter`);
  await page.getByRole('heading', { name: 'At a glance', exact: true }).waitFor();
  assert.equal(await page.locator('.brand-sg').innerText(), 'SG');
  await page.goto(`${base}/?market=JP#/read/2026-11-hdb-quarter`);
  await page.getByRole('heading', { name: 'We couldn’t find that report.' }).waitFor();
  await page.goto(`${base}/?market=UNKNOWN#/home`);
  await page.getByText('THE SINGAPORE HOME LOAN JOURNAL', { exact: true }).waitFor();
  assert.deepEqual(errors, [], 'No runtime errors');
  console.log(
    'Homepage UI checks passed: navigation, filters, deep links, directory, sources, mobile, themes and overflow.',
  );
} finally {
  await browser?.close();
  server.kill();
}
