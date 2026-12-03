// QA v4: node shoot-v4.cjs  (BASE=http://127.0.0.1:5183). Chụp lưới + Top10 + chi tiết + Template win, lint.
const { chromium } = require('E:/handora-final/node_modules/playwright');
const path = require('path'), fs = require('fs');
const BASE = process.env.BASE || 'http://127.0.0.1:5183';
const OUT = path.join(__dirname, 'v4'); fs.mkdirSync(OUT, { recursive: true });
const SIZES = [[1366, 768], [1920, 1080], [390, 844]];
const KEY = 'i:ba804c9a10342df0842328b967e7b4ba';
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  for (const [w, h] of SIZES) {
    const mob = w < 800;
    const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob, deviceScaleFactor: mob ? 2 : 1 });
    await ctx.route('**/api/session', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ auth_required: false, user: { id: 0, username: 'qa', display_name: 'QA', role: 'admin', disabled: false, created_at: '', last_login_at: null } }) }));
    const p = await ctx.newPage(); const errs = [];
    p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
    p.on('response', (r) => r.status() >= 400 && errs.push(`HTTP ${r.status()} ${r.url().slice(-70)}`));
    const lint = (tag) => p.evaluate((tag) => {
      const r = [];
      const vis = (e) => { const s = e.getBoundingClientRect(); return s.width > 0 && s.height > 0 && s.bottom > 0 && s.top < innerHeight; };
      document.querySelectorAll('.as-btn, .al-vt button, .al-badge, .al-tw__t b').forEach((e) => {
        if (!vis(e)) return;
        if (e.scrollWidth > e.clientWidth + 1 && !e.matches('.al-tw__t b')) r.push('clip:' + e.textContent.trim().slice(0, 20));
        if (e.matches('.as-btn, .al-vt button') && e.getBoundingClientRect().height > 42) r.push('wrap:' + e.textContent.trim().slice(0, 20));
      });
      if (document.documentElement.scrollWidth > innerWidth + 1) r.push('hscroll ' + document.documentElement.scrollWidth);
      return tag + ': ' + (r.length ? [...new Set(r)].join(' | ') : 'ok');
    }, tag);
    const shot = async (name) => { await p.waitForTimeout(900); await p.screenshot({ path: path.join(OUT, `${w}-${name}.png`) }); console.log(w, name, await lint(name)); };
    await p.goto(BASE + '/#al', { waitUntil: 'networkidle' }); await p.waitForTimeout(1500);
    if (mob) await p.click('.dl-mtabs button:nth-child(1)').catch(() => {});
    await shot('lib');
    if (mob) { await p.click('.dl-mtabs button:nth-child(2)'); await shot('top7'); }
    else for (const d of [7, 14, 30]) { await p.click(`.al-tw__seg button:nth-child(${[7,14,30].indexOf(d)+1})`); await p.waitForTimeout(700); if (d !== 14) await shot('top' + d); }
    await p.goto(BASE + '/#al?k=' + encodeURIComponent(KEY), { waitUntil: 'networkidle' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(1200);
    await shot('detail');
    await p.goto(BASE + '/#al?v=tpl', { waitUntil: 'networkidle' }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(1500);
    await shot('tpl');
    await p.evaluate(() => document.querySelector('.al-ins')?.scrollTo(0, 99999)); await shot('tpl-end');
    console.log(w, 'errs', errs.slice(0, 5));
    await ctx.close();
  }
  await b.close();
})();
