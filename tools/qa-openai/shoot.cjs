// QA màn Cài đặt › OpenAI API + ô chọn model (dev local hoặc domain public).
// BASE=http://127.0.0.1:8195 node shoot.cjs
// BASE=https://flowboard.flowytb.app FB_TOKEN=fbt_... node shoot.cjs   (chỉ đọc, không thêm key)
// Bearer fbt_ CHỈ gắn cho request tới chính Flowboard; /api/session giả lập.
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const BASE = process.env.BASE || 'http://127.0.0.1:8195';
const OUT = path.join(__dirname, process.env.OUTDIR || 'shots'); fs.mkdirSync(OUT, { recursive: true });
const TOKEN = process.env.FB_TOKEN;
const ADD_KEYS = process.env.ADD_KEYS === '1';

(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  if (TOKEN) {
    await ctx.route((u) => u.href.startsWith(BASE + '/api/') && !u.href.endsWith('/api/session'), (r) =>
      r.continue({ headers: { ...r.request().headers(), authorization: 'Bearer ' + TOKEN } }));
    await ctx.route('**/api/session', (r) => r.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ auth_required: true, user: { id: 0, username: 'qa', display_name: 'QA', role: 'staff', disabled: false, created_at: '', last_login_at: null } }) }));
  }
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && errs.push('console ' + m.text().slice(0, 160)));

  // 1) Image Gen page — model picker (locked OpenAI rows when no key)
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  await p.waitForTimeout(800);
  const nav = p.locator('.app-sidebar__item', { hasText: 'Image Gen' });
  if (await nav.count()) await nav.first().click();
  await p.waitForTimeout(1200);
  const picker = p.locator('.imagegen-form .chip-select--field').first();
  if (await picker.count()) {
    await picker.click();
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(OUT, '1-picker-before.png') });
    await p.keyboard.press('Escape');
  }

  // 2) Settings panel (gear in the account panel)
  const openSettings = async () => {
    const gear = p.locator('[aria-label="Open settings"]').first();
    if (await gear.count()) await gear.click();
    await p.waitForTimeout(700);
  };
  await openSettings();
  const panel = p.locator('.settings-panel');
  if (await panel.count()) {
    if (ADD_KEYS) {
      for (const k of ['sk-proj-QA-mock-key-000000000000ab12', 'sk-proj-QA-mock-key-00000000000dead']) {
        await p.fill('.openai-keys__input', k);
        await p.click('.openai-keys__add-btn');
        await p.waitForTimeout(1200);
      }
    }
    await p.locator('.openai-keys__add').scrollIntoViewIfNeeded().catch(() => {});
    await panel.screenshot({ path: path.join(OUT, '2-settings-openai.png') });
    await p.evaluate(() => { const el = document.querySelector('.settings-panel'); if (el) el.scrollTop = 0; });
    await p.locator('.settings-panel__section', { hasText: 'Image model' }).first().scrollIntoViewIfNeeded().catch(() => {});
    await panel.screenshot({ path: path.join(OUT, '3-settings-image-model.png') });
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
  } else errs.push('settings panel not found');

  // 3) Picker after keys
  if (await picker.count()) {
    await picker.click();
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(OUT, '4-picker-after.png') });
    await p.keyboard.press('Escape');
  }
  fs.writeFileSync(path.join(OUT, 'errors.txt'), errs.join('\n'));
  console.log('errors:', errs.length, errs.slice(0, 5));
  await b.close();
})();
