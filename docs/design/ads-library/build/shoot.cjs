// node shoot.cjs -> ../shots/*.png + lint (tràn chữ, nút xuống dòng, cuộn ngang)
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const url = (q) => 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/') + '?' + q;
const SIZES = [[1366, 768], [768, 1024], [390, 844]];
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const out = [];
  for (const [w, h] of SIZES) for (const [tag, qs] of [['lib', 'v=lib'], ['ins', 'v=ins'], ['con', 'v=lib&m=con'], ['flt', 'v=lib&filters=1']]) {
    if (w > 800 && (tag === 'con')) continue;
    if (w > 1300 && tag === 'flt') continue;
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: w < 800 ? 2 : 1 });
    await p.goto(url(qs)); await p.waitForTimeout(600);
    const f = `${w}-${tag}.png`;
    await p.screenshot({ path: path.join(OUT, f) });
    const bad = await p.evaluate(() => {
      const r = [];
      const vis = e => { const s = e.getBoundingClientRect(); return s.width > 0 && s.height > 0 && s.bottom > 0 && s.top < innerHeight; };
      document.querySelectorAll('button,.pill,.badge,.kpi__v,.kpi__l,.kpi__s,.opt__lb,.tile__t,.sku,.lk').forEach(e => {
        if (!vis(e)) return;
        const lh = parseFloat(getComputedStyle(e).lineHeight) || 16;
        if (e.matches('.pill,.badge,.lk,.sku,.shop,.btn2,.vt button,.seg2 button,.lbb') && e.getBoundingClientRect().height > lh * 1.9 + 12) r.push('wrap:' + e.textContent.trim().slice(0, 30));
        if (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).textOverflow !== 'ellipsis' && !e.closest('.strip,.tblw')) r.push('overflow:' + e.className + ':' + e.textContent.trim().slice(0, 30));
      });
      if (document.documentElement.scrollWidth > innerWidth + 1) r.push('hscroll ' + document.documentElement.scrollWidth);
      return r;
    });
    out.push([f, bad]);
    if (tag !== 'flt') { // full page
      await p.evaluate(() => { document.querySelector('.app').style.height = 'auto'; document.querySelectorAll('.col:not(.col--f),.ins,.dl').forEach(c => { c.style.overflow = 'visible'; }); if (innerWidth < 1280) document.querySelector('.col--f').style.display='none'; });
      await p.screenshot({ path: path.join(OUT, `${w}-${tag}-full.png`), fullPage: true });
    }
    await p.close();
  }
  await b.close();
  for (const [f, bad] of out) console.log(f, bad.length ? bad.join(' | ') : 'OK');
})();
