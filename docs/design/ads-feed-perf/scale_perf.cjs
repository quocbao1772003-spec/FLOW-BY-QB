// Đo tải tab Scale: BASE=... W=1366 H=900 node scale_perf.cjs
const { chromium } = require('E:/handora-final/node_modules/playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const BASE = process.env.BASE || 'https://flowboard.flowytb.app';
const W = +(process.env.W || 1366), H = +(process.env.H || 900);
const tok = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers.flowboard.env.FLOWBOARD_TOKEN;
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const prod = !/localhost/.test(BASE);
  if (prod) {
    await ctx.route(u => u.href.startsWith(BASE + '/api/'), r => {
      if (new URL(r.request().url()).pathname === '/api/session') return r.fulfill({ json: { auth_required: true, user: { id: 0, username: 'qa', display_name: 'QA', role: 'admin', disabled: false, created_at: '', last_login_at: null } } });
      return r.continue({ headers: { ...r.request().headers(), authorization: 'Bearer ' + tok } });
    });
  }
  const p = await ctx.newPage();
  const reqs = []; const t0 = Date.now();
  p.on('requestfinished', async r => { try { const s = await r.sizes(); reqs.push({ u: r.url(), t: Date.now() - t0, b: s.responseBodySize, type: r.resourceType() }); } catch {} });
  await p.goto(BASE + '/#al?tab=scale', { waitUntil: 'domcontentloaded' });
  const tCard = await p.waitForSelector('.as-jc', { timeout: 60000 }).then(() => Date.now() - t0);
  await p.waitForFunction(() => [...document.querySelectorAll('.as-jc img')].every(i => i.complete), null, { timeout: 90000 }).catch(() => {});
  const tImg = Date.now() - t0;
  await p.waitForTimeout(1500);
  const img = reqs.filter(r => r.type === 'image'), api = reqs.filter(r => /\/api\//.test(r.u));
  const kb = a => Math.round(a.reduce((s, r) => s + r.b, 0) / 1024);
  const out = { W, tCard, tImg, nImg: img.length, imgKB: kb(img), nApi: api.length, apiKB: kb(api), bigImg: img.sort((a, b) => b.b - a.b).slice(0, 5).map(r => [Math.round(r.b / 1024) + 'KB', r.u.slice(-70)]), api: api.map(r => [r.t + 'ms', Math.round(r.b / 1024) + 'KB', r.u.replace(BASE, '').slice(0, 60)]) };
  console.log(JSON.stringify(out, null, 1));
  await b.close();
})();
