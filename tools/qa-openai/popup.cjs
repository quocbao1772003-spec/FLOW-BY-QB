// QA: popup "Set up your AI provider" không còn hiện khi tải lại trang.
// BASE=https://flowboard.flowytb.app FB_TOKEN=fbt_... node popup.cjs
// Bearer chỉ gắn cho request tới Flowboard; vai user giả lập qua /api/session.
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const BASE = process.env.BASE || 'https://flowboard.flowytb.app';
const TOKEN = process.env.FB_TOKEN;
const OUT = path.join(__dirname, 'shots-popup'); fs.mkdirSync(OUT, { recursive: true });

async function run(b, role, opts = {}) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route((u) => u.href.startsWith(BASE + '/api/') && !u.href.endsWith('/api/session')
      && !(opts.noProvider && u.href.includes('/api/llm/config')), (r) =>
    r.continue({ headers: { ...r.request().headers(), authorization: 'Bearer ' + TOKEN } }));
  await ctx.route('**/api/session', (r) => r.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ auth_required: true, user: { id: role === 'admin' ? 1 : 99, username: role, display_name: role,
      role, disabled: false, created_at: '', last_login_at: null } }) }));
  if (opts.noProvider) {
    await ctx.route('**/api/llm/config', (r) => r.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ auto_prompt: null, vision: null, planner: null, configured: false, auto: false, saved: {} }) }));
  }
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  const res = [];
  for (let i = 1; i <= 3; i++) {
    if (i === 1) await p.goto(BASE + '/', { waitUntil: 'networkidle' });
    else await p.reload({ waitUntil: 'networkidle' });
    await p.waitForTimeout(2500);
    const dlg = await p.locator('.ai-provider-dialog').count();
    const badge = (await p.locator('.ai-provider-badge').first().textContent().catch(() => '')) || '';
    const tag = `${opts.noProvider ? 'noprov-' : ''}${role}-reload${i}`;
    await p.screenshot({ path: path.join(OUT, tag + '.png') });
    res.push(`${tag}: popup=${dlg} badge="${badge.trim()}"`);
    if (opts.noProvider && dlg && i === 1) {
      await p.locator('.ai-provider-dialog__later').click();
      await p.waitForTimeout(500);
      res.push(`${tag}: clicked Để sau -> popup=${await p.locator('.ai-provider-dialog').count()}`);
    }
  }
  await ctx.close();
  return res.concat(errs.map((e) => `${role} pageerror ${e}`));
}

(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const out = [];
  out.push(...await run(b, 'admin'));
  out.push(...await run(b, 'staff'));
  out.push(...await run(b, 'admin', { noProvider: true }));
  out.push(...await run(b, 'staff', { noProvider: true }));
  await b.close();
  fs.writeFileSync(path.join(OUT, 'result.txt'), out.join('\n') + '\n');
  console.log(out.join('\n'));
})();
