// Chụp prod trước/sau: OUT=<thư mục> node prod_shot.cjs  (token lấy từ ~/.claude.json mcpServers.flowboard)
const { chromium } = require('E:/handora-final/node_modules/playwright');
const fs = require('fs'), path = require('path'), os = require('os');
const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers.flowboard.env;
const BASE = (process.env.BASE || 'https://flowboard.flowytb.app').replace(/\/$/, '');
const TOKEN = cfg.FLOWBOARD_TOKEN;
const OUT = process.env.OUT || path.join(__dirname, 'before'); fs.mkdirSync(OUT, { recursive: true });
const STEPS = { feed: '#al?tab=feed', lib: '#al', tpl: '#al?v=tpl' };
const SIZES = (process.env.SIZES || '1920x1080,1366x768,390x844').split(',').map((s) => s.split('x').map(Number));
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  for (const [w, h] of SIZES) for (const [st, hash] of Object.entries(STEPS)) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: w < 800, hasTouch: w < 800 });
    await ctx.route((u) => u.href.startsWith(BASE + '/api/') && !u.href.endsWith('/api/session'), (r) =>
      r.continue({ headers: { ...r.request().headers(), authorization: 'Bearer ' + TOKEN } }));
    await ctx.route('**/api/session', (r) => r.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ auth_required: true, user: { id: 0, username: 'qa', display_name: 'QA', role: 'admin', disabled: false, created_at: '', last_login_at: null } }) }));
    const p = await ctx.newPage();
    await p.goto(BASE + '/' + hash, { waitUntil: 'networkidle', timeout: 90000 }).catch(() => {});
    await p.waitForTimeout(2500);
    await p.screenshot({ path: path.join(OUT, `${w}-${st}.png`) });
    if (st === 'feed' && process.env.DETAIL) {
      const c = await p.$('.af-card, .as-fc'); if (c) { await c.click(); await p.waitForTimeout(1500); await p.screenshot({ path: path.join(OUT, `${w}-feed-detail.png`) }); }
    }
    await ctx.close();
  }
  await b.close(); console.log('ok', OUT);
})();
