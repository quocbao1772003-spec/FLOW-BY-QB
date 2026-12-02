// QA Thư viện Ads trên Flowboard thật. BASE=http://127.0.0.1:8203 (dev) hoặc https://flowboard.flowytb.app + FB_TOKEN.
// node shoot.cjs -> shots/*.png + lint (chữ xuống dòng, tràn, cuộn ngang, lỗi console/API)
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const BASE = process.env.BASE || 'http://127.0.0.1:8203';
const OUT = path.join(__dirname, process.env.OUTDIR || 'shots'); fs.mkdirSync(OUT, { recursive: true });
const SIZES = [[1366, 768], [768, 1024], [390, 844]];
const STEPS = { lib: '#al', con: '#al?label=win&status=live', det: '#al?k='+encodeURIComponent('i:88721b18fc52043625b152ffeb9128f8'), tpl: '#al?v=tpl', ins: '#al?v=ins', aud: '#al?v=aud', cs: '#al?v=cs' };
const TOKEN = process.env.FB_TOKEN;
async function setup(ctx) {
  if (!TOKEN) return;
  // token chỉ gắn cho request tới chính Flowboard; /api/session giả lập (đủ username + display_name)
  await ctx.route((u) => u.href.startsWith(BASE + '/api/') && !u.href.endsWith('/api/session'), (r) =>
    r.continue({ headers: { ...r.request().headers(), authorization: 'Bearer ' + TOKEN } }));
  await ctx.route('**/api/session', (r) => r.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ auth_required: true, user: { id: 0, username: 'qa', display_name: 'QA', role: 'staff', disabled: false, created_at: '', last_login_at: null } }) }));
}
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const report = [];
  for (const [w, h] of SIZES) for (const [st, hash] of Object.entries(STEPS)) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 800 ? 2 : 1, isMobile: w < 800, hasTouch: w < 800 });
    await setup(ctx);
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
    p.on('console', (m) => m.type() === 'error' && errs.push('console ' + m.text().slice(0, 120)));
    p.on('response', (r) => r.status() >= 400 && errs.push(`HTTP ${r.status()} ${r.url().slice(-90)}`));
    await p.goto(BASE + '/' + hash, { waitUntil: 'networkidle' });
    if (w < 768 && st === 'con') await p.click('.dl-mtabs button:nth-child(2)').catch(() => {});
    await p.waitForTimeout(1200);
    const f = `${w}-${st}.png`;
    await p.screenshot({ path: path.join(OUT, f) });
    if (['ins','aud','cs'].includes(st) && (w === 1366 || w === 390)) { const hh = await p.evaluate(() => { const e = document.querySelector('.al-ins'); return e ? e.scrollHeight : 0; }); if (hh) { await p.setViewportSize({ width: w, height: Math.min(hh + 140, 16000) }); await p.waitForTimeout(500); await p.screenshot({ path: path.join(OUT, `${w}-${st}-full.png`) }); await p.setViewportSize({ width: w, height: h }); } }
    const bad = await p.evaluate(() => {
      const r = [];
      const vis = (e) => { const s = e.getBoundingClientRect(); return s.width > 0 && s.height > 0 && s.bottom > 0 && s.top < innerHeight && s.right > 0 && s.left < innerWidth; };
      const oneLine = '.al-badge, .dl-pill, .dl-sku, .dl-chip, .dl-btn, .dl-sort, .dl-mtabs button, .dl-opt, .al-lbb, .dl-kpi__v, .dl-kpi__l, .al-vt button, .al-tbl th, .app-sidebar__item';
      document.querySelectorAll(oneLine).forEach((e) => {
        if (!vis(e)) return;
        const lh = parseFloat(getComputedStyle(e).lineHeight) || 16;
        if (e.getBoundingClientRect().height > Math.max(lh * 1.9, 40)) r.push('wrap:' + e.className.split(' ')[0] + ':' + e.textContent.trim().slice(0, 30));
      });
      document.querySelectorAll('.dl-col, .al-ins').forEach((col) => {
        const cb = col.getBoundingClientRect();
        if (cb.width === 0) return;
        col.querySelectorAll('*').forEach((e) => {
          if (e.children.length || !e.textContent.trim() || !vis(e) || e.closest('.dl-strip,.al-tblw')) return;
          const bb = e.getBoundingClientRect();
          if (bb.right > cb.right + 2) r.push('outcol:' + e.textContent.trim().slice(0, 25));
        });
      });
      if (document.documentElement.scrollWidth > innerWidth + 1) r.push('hscroll ' + document.documentElement.scrollWidth);
      const imgs = [...document.querySelectorAll('.al-page img')].filter((i) => vis(i) && i.complete && i.naturalWidth === 0);
      if (imgs.length) r.push('broken-img ' + imgs.length);
      return [...new Set(r)].slice(0, 12);
    });
    report.push([f, [...bad, ...errs.slice(0, 4)]]);
    await ctx.close();
  }
  for (const [w, h] of [[768, 1024], [390, 844]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
    await setup(ctx);
    const p = await ctx.newPage();
    await p.goto(BASE + '/#al', { waitUntil: 'networkidle' });
    await p.click('.dl-btn--filters'); await p.waitForTimeout(500);
    await p.screenshot({ path: path.join(OUT, `${w}-filters.png`) });
    await ctx.close();
  }
  {
    const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
    await setup(ctx);
    const p = await ctx.newPage();
    await p.goto(BASE + '/#al', { waitUntil: 'networkidle' }); await p.waitForTimeout(1000);
    await p.goto(BASE + '/' + STEPS.det, { waitUntil: 'networkidle' }); await p.waitForTimeout(1000);
    await p.click('.al-ac__img'); await p.waitForTimeout(600);
    await p.screenshot({ path: path.join(OUT, 'lightbox.png') }); await p.keyboard.press('Escape');
    const card = await p.$('.dl-card');
    if (card) await card.screenshot({ path: path.join(OUT, 'card-full.png') });
    await ctx.close();
  }
  await b.close();
  let n = 0;
  for (const [f, bad] of report) { console.log(f, bad.length ? bad.join(' | ') : 'OK'); n += bad.length; }
  console.log('TOTAL', n);
})();
