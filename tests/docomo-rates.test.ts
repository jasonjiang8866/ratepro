import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collectDocomoRates } from '../scripts/docomo-rates';
import { collectJapan } from '../scripts/collect-japan';

// Reduced January consultation layout. Reuse the existing common terms, asset
// tags and term premiums, but deliberately give refinancing different values.
const december = readFileSync('tests/fixtures/japan/docomo-smtb.html', 'utf8');
function schedule(key: string, verb: string) {
  return `<div class="hl-rate">
    <div class="hl-rate_item"><p class="hl-rate_title">物件価格の80％以下で${verb}の場合</p>
      <p class="hl-rate_num"><span class="hlReal_full_${key}Cp_1"></span></p></div>
    <div class="hl-rate_item"><p class="hl-rate_title">物件価格100％超で${verb}の場合</p>
      <p class="hl-rate_num"><span class="hlReal_full_${key}_1"></span></p></div>
  </div>
  <p class="hl-rate_text"><span class="hlKijyun_float_1"></span></p>
  <p class="hl-rate_text"><span class="hlReal_full_${key}Cp_2"></span><span class="hlReal_full_${key}_2"></span></p>
  <p class="hl-text_item">物件価格の80％以下でお借入れの場合の適用金利を基準に、お借入金額の割合に応じて以下の金利を上乗せします。</p>
  <table><thead><tr><th>お借入金額の割合</th><th>上乗せ金利</th></tr></thead><tbody>
    <tr><td>80％以下</td><td>なし</td></tr>
    <tr><td>80％超～90％以下</td><td>年0.25％</td></tr>
    <tr><td>90％超～100％以下</td><td>年0.50％</td></tr>
    <tr><td>100％超</td><td>年0.75％</td></tr>
  </tbody></table>
  <section><h3>通期引下げプラン</h3>
    <table><tbody><tr><th>変動金利</th>
      <td><span class="hlReal_full_${key}Cp_1"></span></td>
      <td><span class="hlKijyun_float_1"></span></td>
      <td><span class="hlReal_full_${key}Cp_2"></span></td>
    </tr></tbody></table>
    <p class="hl-list_text">表示金利は、最下限金利となります。</p>
  </section>`;
}

const january = december.replace(
  /<div class="hl-comparison">[\s\S]*?(?=<p class="hl-list_text">)/g,
  (old) =>
    old.includes('floatRe') ? schedule('floatRe', 'お借換え') : schedule('float', 'お借入れ'),
);
const at = '2026-12-31T15:00:00Z';
const assets: Record<string, string> = {
  'kinri_hl_real.js':
    'callbackHLReal({"full":{"floatCp":[0.0175,-0.02525],"float":[0.025,-0.01775],"floatReCp":[0.018,-0.02475],"floatRe":[0.0255,-0.01725]}});',
  'kinri_hl_kijyun.js': 'callbackHLKijyun({"float":[0.04275]});',
  'text.js': '$(".hlkinriyymmdd").text("2027年1月1日");\n$(".hlkinriyymm").text("2027年1月");',
};
const read = (page = january, when = at) =>
  collectDocomoRates(Buffer.from(page), when, async (url) =>
    Buffer.from(assets[new URL(url).pathname.split('/').at(-1)!]),
  );

describe('DOCOMO consultation schedule from January 2027', () => {
  it('checks both endpoints and derives each purpose’s middle bands from its own table', async () => {
    const observation = await read(january.replace('年0.25％', '年0.20％'));
    expect(observation.publicationMonth).toBe('2027-01');
    expect(observation.rates.map((r) => r.annualRate)).toEqual([
      1.75, 1.95, 2.25, 2.5, 1.8, 2.05, 2.3, 2.55,
    ]);
    expect(observation.rates.every((r) => r.referenceRate === 4.275)).toBe(true);
    for (const purpose of ['Purchase', 'Refinance']) {
      const rows = observation.rates.filter((r) => r.purpose === purpose);
      expect(rows.map((r) => r.term)).toEqual([
        'LTV ≤80%',
        '80% < LTV ≤90%',
        '90% < LTV ≤100%',
        'LTV >100%',
      ]);
      expect(rows.map((r) => r.id)).toEqual(
        ['80', '80-90', '90-100', '-over100'].map(
          (s) => 'jp-docomo-smtb-' + purpose.toLowerCase() + '-variable-ltv' + s,
        ),
      );
    }
  });
  it('rejects a future publication in Tokyo and stale markup with new assets', async () => {
    await expect(read(january, '2026-12-31T14:59:59Z')).rejects.toThrow('future publication');
    await expect(read(december)).rejects.toThrow('LTV endpoints');
  });
  it.each([
    ['通期引下げプラン', '当初引下げプラン'],
    ['hlReal_full_floatReCp_1', 'hlReal_full_floatCp_1'],
    ['hlReal_full_floatRe_2', 'hlReal_full_floatReCp_2'],
    ['hlKijyun_float_1', 'hlKijyun_fixed2_1'],
    ['hlkinriyymmdd', 'wrongdate'],
    ['80％以下でお借入れの場合の適用金利', '90％以下でお借入れの場合の適用金利'],
    ['80％超～90％以下', '85％超～90％以下'],
    ['<tr><td>90％超～100％以下</td><td>年0.50％</td></tr>', ''],
    ['なし', '年0.10％'],
    ['年0.25％', '年0.50％'],
    ['年0.50％', '不明'],
    ['年0.75％', '年0.80％'],
  ])('rejects ambiguous or inconsistent terms (%s)', async (from, to) => {
    expect(january).toContain(from);
    await expect(read(january.replace(from, to))).rejects.toThrow();
  });
  it('retains all eight prior rows when the refinance schedule alone breaks', async () => {
    const prior = await read();
    const broken = january.replace('物件価格100％超でお借換え', '物件価格90％超でお借換え');
    const next = await collectJapan(
      {
        version: 1,
        market: 'JP',
        currency: 'JPY',
        generatedAt: at,
        observations: [prior],
        sources: [
          {
            sourceId: prior.sourceId,
            attemptedAt: at,
            successAt: at,
            status: 'ok',
            message: 'previous',
            attempts: 1,
          },
        ],
      },
      async (url) => {
        const { hostname, pathname } = new URL(String(url));
        if (hostname !== 'www.netbk.co.jp') return new Response(null, { status: 404 });
        return new Response(
          pathname.endsWith('/kinri/') ? broken : assets[pathname.split('/').at(-1)!],
        );
      },
      '2027-01-02T00:00:00Z',
    );
    expect(next.observations).toEqual([prior]);
    expect(next.sources.find((s) => s.sourceId === prior.sourceId)).toMatchObject({
      status: 'error',
      successAt: at,
      message: expect.stringContaining('LTV endpoints'),
    });
  });
});
