// QA Feed đối thủ v2. BASE=http://127.0.0.1:5273 (vite dev, proxy tới agent tạm). node shoot.cjs -> shots-*.png
const { chromium } = require('playwright');
const path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:5273';
const OUT = __dirname;
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const report = [];
  for (const [w, h] of [[1920, 1080], [1366, 768], [390, 844]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 800 ? 2 : 1, isMobile: w < 800, hasTouch: w < 800 });
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
    p.on('console', (m) => m.type() === 'error' && errs.push('console ' + m.text().slice(0, 140)));
    p.on('response', (r) => r.status() >= 400 && errs.push(`HTTP ${r.status()} ${r.url().slice(-80)}`));
    await p.goto(BASE + '/#al?tab=feed', { waitUntil: 'networkidle' });
    await p.waitForSelector('.af-card', { timeout: 15000 });
    await p.waitForTimeout(1500);
    await p.screenshot({ path: path.join(OUT, `${w}-grid.png`) });
    const lint = async (tag) => {
      const bad = await p.evaluate(() => {
        const r = [];
        const vis = (e) => { const s = e.getBoundingClientRect(); return s.width > 0 && s.height > 0 && s.bottom > 0 && s.top < innerHeight; };
        document.querySelectorAll('.af-score,.af-kind,.af-clone,.af-brand,.as-btn,.as-chip,.af-big span,.af-part').forEach((e) => {
          if (!vis(e)) return;
          const lh = parseFloat(getComputedStyle(e).lineHeight) || 16;
          if (e.getBoundingClientRect().height > Math.max(lh * 2.1, 44)) r.push('wrap:' + e.className.toString().split(' ')[0] + ':' + e.textContent.trim().slice(0, 30));
        });
        document.querySelectorAll('.af-card__b *, .af-info__scroll *').forEach((e) => { if (e.children.length === 0 && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'visible') r.push('overflow:' + e.textContent.trim().slice(0, 25)); });
        if (document.documentElement.scrollWidth > innerWidth + 1) r.push('hscroll ' + document.documentElement.scrollWidth);
        const cols = [...document.querySelectorAll('.af-col')].map((c) => Math.round(c.getBoundingClientRect().height));
        if (cols.length) r.push('colheights ' + cols.join(','));
        return r;
      });
      report.push([`${w}-${tag}`, bad.concat(errs.splice(0, 4))]);
    };
    await lint('grid');
    // popup ảnh
    await p.locator('.af-card').first().click();
    await p.waitForSelector('.af-dlg'); await p.waitForTimeout(800);
    await p.screenshot({ path: path.join(OUT, `${w}-popup-image.png`) });
    await lint('popup-image');
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    await p.locator('.af-card').nth(2).click();
    await p.waitForSelector('.af-dlg'); await p.waitForTimeout(1200);
    await p.screenshot({ path: path.join(OUT, `${w}-popup-image2.png`) });
    await lint('popup-image2');
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    // popup video: bật Video
    await p.evaluate(() => window.scrollTo(0, 0));
    if (w >= 768) { await p.getByRole('button', { name: /^Video\s*\d/ }).click(); await p.getByRole('button', { name: /^Ảnh\s*\d/ }).click(); }
    else { await p.locator('.as-fbtn').click(); await p.getByRole('button', { name: /^Video\s*\d/ }).click(); await p.getByRole('button', { name: /^Ảnh\s*\d/ }).click(); }
    await p.waitForTimeout(1200);
    await p.locator('.af-card').first().click();
    await p.waitForSelector('.af-dlg video', { timeout: 8000 }).catch(() => {});
    await p.waitForTimeout(1200);
    await p.screenshot({ path: path.join(OUT, `${w}-popup-video.png`) });
    await lint('popup-video');
    await p.keyboard.press('Escape');
    // dialog đối thủ
    await p.getByRole('button', { name: /Thêm đối thủ/ }).click();
    await p.fill('input[aria-label="Đối thủ mới"]', 'https://www.facebook.com/ads/library/?active_status=all&view_all_page_id=1234567890&q=dashing');
    await p.getByRole('button', { name: /^Thêm$/ }).click();
    await p.waitForTimeout(800);
    await p.fill('input[aria-label="Đối thủ mới"]', 'Dashing Diva Nails');
    await p.getByRole('button', { name: /^Thêm$/ }).click();
    await p.waitForTimeout(800);
    await p.screenshot({ path: path.join(OUT, `${w}-competitors.png`) });
    await lint('competitors');
    await ctx.close();
  }
  await b.close();
  for (const [k, v] of report) console.log(k, JSON.stringify(v));
})();
