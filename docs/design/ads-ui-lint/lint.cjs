// Layout-lint cho module "Thư viện Ads" (Flowboard). Quy tắc: docs/design/ui-spacing.md
// Chạy: BASE=http://localhost:5290 SIZES=390x844,1280x800 OUT=out node lint.cjs
// Prod (BASE khác localhost): tự gắn Bearer token từ ~/.claude.json cho /api/* và giả /api/session.
const { chromium } = require('E:/handora-final/node_modules/playwright');
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');

const BASE = (process.env.BASE || 'http://localhost:5290').replace(/\/$/, '');
const SIZES = (process.env.SIZES || '390x844,768x1024,1280x800,1920x1080').split(',').map(s => s.split('x').map(Number));
const OUT = process.env.OUT || path.join(__dirname, 'out');
const REPORT = process.env.REPORT || path.join(OUT, 'report.json');
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)/.test(BASE);
fs.mkdirSync(OUT, { recursive: true });

const TABS = ['Insight', 'Chân dung khách hàng', 'Cấu trúc camp'];
const clickText = (t) => async (p) => { await p.locator('button', { hasText: t }).first().click(); };
const PAGES = [
  { name: 'thu-vien', hash: 'al' },
  { name: 'template-win', hash: 'al?v=tpl' },
  { name: 'insight', hash: 'al', prep: clickText('Insight') },
  { name: 'chan-dung-kh', hash: 'al', prep: clickText('Chân dung khách hàng') },
  { name: 'cau-truc-camp', hash: 'al', prep: clickText('Cấu trúc camp') },
  { name: 'feed', hash: 'al?tab=feed' },
  { name: 'scale', hash: 'al?tab=scale' },
  { name: 'job-ket-qua', hash: 'al?scale=badbd508b26b', scope: '.as-wiz' },
  { name: 'job-buoc3', hash: 'al?scale=f789b6ff9afa', scope: '.as-wiz' },
  { name: 'popup-clone-ngoai', hash: 'al?tab=scale', prep: clickText('Clone mẫu ngoài'), wait: '.as-cx', popup: true },
  { name: 'popup-feed-chi-tiet', hash: 'al?tab=feed', prep: async (p) => { await p.locator('.af-card').first().click(); }, popup: true },
  { name: 'popup-doi-thu', hash: 'al?tab=feed', prep: clickText('Thêm đối thủ'), popup: true },
  { name: 'lightbox', hash: 'al?scale=badbd508b26b', prep: async (p) => { await p.locator('.as-rc__zoom').first().click(); }, wait: '.as-lbx', popup: true },
];
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;

// ---------------- in-page checks ----------------
function inPage(arg) {
  const popup = arg.popup, scope = arg.scope;
  const ROOTS = '.al-page,.as-root,.as-wiz,.as-lbx,.as-cx,[role=dialog]';
  const roots = [...document.querySelectorAll(ROOTS)];
  let overlay = null;
  if (scope && document.querySelector(scope)) overlay = document.querySelector(scope);
  else if (popup) { let e = document.elementFromPoint(innerWidth / 2, innerHeight / 2); let top = null;
    for (; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') top = e;
    overlay = top; }
  const inMod = (el) => overlay ? overlay.contains(el) : roots.length ? roots.some(r => r.contains(el)) : true;
  const SKIP_TAG = /^(IMG|SVG|PATH|CIRCLE|RECT|G|LINE|POLYLINE|POLYGON|VIDEO|CANVAS|SCRIPT|STYLE|USE|DEFS)$/i;
  const cs = (e) => getComputedStyle(e);
  const num = (v) => parseFloat(v) || 0;
  const visible = (el) => {
    if (SKIP_TAG.test(el.tagName) || el.closest('.as-lbx__stage')) return false;
    const s = cs(el); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false;
    const r = el.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { // bị cắt bởi vùng cuộn/overflow tổ tiên
      const as = cs(a); if (as.overflowX === 'visible' && as.overflowY === 'visible') continue;
      const q = a.getBoundingClientRect(); if (cx < q.left || cx > q.right || cy < q.top || cy > q.bottom) return false;
    }
    return true;
  };
  const sel = (el) => {
    const parts = []; let e = el;
    for (let i = 0; e && e.nodeType === 1 && i < 4 && e !== document.body; i++, e = e.parentElement) {
      let p = e.tagName.toLowerCase();
      if (e.id) { parts.unshift(p + '#' + e.id); break; }
      const c = [...e.classList].slice(0, 2).join('.'); if (c) p += '.' + c;
      parts.unshift(p);
    }
    return parts.join(' > ');
  };
  const snip = (el) => ((el.value && el.tagName !== 'BUTTON' ? el.value : '') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const ellip = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const s = cs(e); if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' && s.webkitLineClamp) return true; if (e === el.closest('button,.chip,[class*=card]')) break; } return false; };
  const all = [...document.querySelectorAll('body *')].filter(e => inMod(e) && visible(e));
  const V = [];
  const add = (rule, sev, el, detail) => V.push({ rule, sev, sel: sel(el), text: snip(el), detail });
  const textRect = (el) => {
    const w = document.createDocumentFragment(); let l = 1e9, t = 1e9, r = -1e9, b = -1e9, n = 0;
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (tw.nextNode()) { const nd = tw.currentNode; if (!nd.textContent.trim()) continue; if (nd.parentElement.closest('svg')) continue;
      const rg = document.createRange(); rg.selectNodeContents(nd);
      for (const q of rg.getClientRects()) { if (q.width < 1) continue; l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); n++; } }
    return n ? { l, t, r, b } : null;
  };

  // a. padding trái của ô nhập cùng form
  const FIELD = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]),textarea,select';
  const fields = all.filter(e => e.matches(FIELD));
  const groups = new Map();
  for (const f of fields) {
    const g = f.closest('form,[role=dialog],.as-cx,.as-wiz,.as-lbx') || f.closest('.al-page,.as-root') || document.body;
    (groups.get(g) || groups.set(g, []).get(g)).push(f);
  }
  const leftOf = (f) => { const s = cs(f); return num(s.paddingLeft) + num(s.borderLeftWidth); };
  for (const [, list] of groups) {
    if (list.length >= 2) {
      const cnt = {}; list.forEach(f => { const k = Math.round(leftOf(f)); cnt[k] = (cnt[k] || 0) + 1; });
      const mode = +Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || a - b)[0];
      for (const f of list) { const d = leftOf(f) - mode; if (Math.abs(d) > 1) add('a', 'error', f, `padding-left+border=${leftOf(f)}px, phần lớn ô cùng form=${mode}px (lệch ${d.toFixed(1)}px)`); }
    }
  }
  for (const f of fields) if (f.tagName === 'TEXTAREA' && num(cs(f).paddingTop) < 8) add('a', 'error', f, `textarea padding-top=${cs(f).paddingTop} (<8px)`);

  // b. chữ chạm viền
  const B = 'button,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]),textarea,select,[role=tab],a,[class*=chip],[class*=badge],[class*=pill],[class*=tag],[class*=card],[class*=btn]';
  const hasBox = (s) => (num(s.borderLeftWidth) > 0 && s.borderLeftStyle !== 'none' && !/rgba\(.*,\s*0\)$/.test(s.borderLeftColor)) || !/rgba?\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor) || s.backgroundImage !== 'none';
  for (const el of all.filter(e => e.matches(B))) {
    const r = el.getBoundingClientRect(), s = cs(el); if (r.height < 20 || !hasBox(s) || s.display === 'inline') continue;
    if (el.matches('input,textarea,select')) { const pl = num(s.paddingLeft) + num(s.borderLeftWidth); if (pl < 6) add('b', 'error', el, `chữ cách mép trái ${pl}px (<6)`); continue; }
    if (ellip(el) || el.querySelector('img,video')) continue;
    const tr = textRect(el); if (!tr) continue;
    const bl = num(s.borderLeftWidth), brw = num(s.borderRightWidth), bt = num(s.borderTopWidth), bb = num(s.borderBottomWidth);
    const gl = tr.l - (r.left + bl), gr = (r.right - brw) - tr.r, gt = tr.t - (r.top + bt), gb = (r.bottom - bb) - tr.b;
    const bad = []; if (gl < 5.5) bad.push('trái ' + gl.toFixed(1)); if (gr < 5.5) bad.push('phải ' + gr.toFixed(1)); if (gt < 3.5) bad.push('trên ' + gt.toFixed(1)); if (gb < 3.5) bad.push('dưới ' + gb.toFixed(1));
    if (bad.length) add('b', 'error', el, `chữ sát mép: ${bad.join(', ')}px (h=${Math.round(r.height)}, w=${Math.round(r.width)})`);
  }

  // c. căn hàng
  const parents = new Set(all.map(e => e.parentElement).filter(p => p && inMod(p)));
  for (const p of parents) {
    const ps = cs(p); if (!/grid|flex/.test(ps.display)) continue; if (ps.display.includes('flex') && /column/.test(ps.flexDirection)) continue;
    const kids = [...p.children].filter(k => visible(k) && cs(k).position !== 'absolute' && cs(k).position !== 'fixed');
    if (kids.length < 2) continue;
    const rects = kids.map(k => ({ k, r: k.getBoundingClientRect() })).sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
    const lines = []; for (const it of rects) { const ln = lines.find(L => it.r.top < L.bot - 1 && it.r.bottom > L.top + 1); if (ln) { ln.items.push(it); ln.top = Math.min(ln.top, it.r.top); ln.bot = Math.max(ln.bot, it.r.bottom); } else lines.push({ items: [it], top: it.r.top, bot: it.r.bottom }); }
    for (const L of lines) {
      if (L.items.length < 2) continue;
      const big = L.items.filter(i => i.r.height >= 60), small = L.items.filter(i => i.r.height < 60 && i.r.height >= 8);
      if (big.length >= 2 && ps.alignItems !== 'center') { const tops = big.map(i => i.r.top), d = Math.max(...tops) - Math.min(...tops); if (d >= 1 && d <= 6) add('c', 'error', p, `thẻ cùng hàng lệch mép trên ${d.toFixed(1)}px (${big.length} thẻ)`); }
      const sameLine = (xs) => xs.every(a => xs.every(b => a.r.top < b.r.bottom && b.r.top < a.r.bottom));
      if (small.length >= 2 && big.length === 0 && sameLine(small)) { const cs2 = small.map(i => (i.r.top + i.r.bottom) / 2), d = Math.max(...cs2) - Math.min(...cs2); if (d > 2) add('c', 'error', p, `nút/badge cùng hàng lệch tâm dọc ${d.toFixed(1)}px (align-items:${ps.alignItems})`); }
    }
  }

  // d. tràn / đè chữ / cuộn ngang
  if (document.documentElement.scrollWidth > innerWidth + 1) add('d', 'error', document.documentElement, `cuộn ngang: scrollWidth=${document.documentElement.scrollWidth} > ${innerWidth}`);
  for (const el of all) {
    const s = cs(el); if (s.display === 'inline' || el.matches(FIELD)) continue;
    if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && /^(visible|hidden|clip)$/.test(s.overflowX)) {
      if (s.overflowX !== 'visible' && ellip(el)) continue;
      if (!textRect(el)) continue;
      if (s.overflowX === 'visible' && !/^(nowrap|pre)$/.test(s.whiteSpace)) { /* tràn do con rộng hơn */ }
      add('d', 'error', el, `scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}, overflow-x:${s.overflowX}`);
    }
  }
  const leaves = all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && !e.matches(FIELD)).slice(0, 700)
    .map(e => { const w = document.createRange(); let l = 1e9, t = 1e9, r = -1e9, b = -1e9; for (const n of e.childNodes) if (n.nodeType === 3 && n.textContent.trim()) { w.selectNodeContents(n); for (const q of w.getClientRects()) { l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); } } if (ellip(e)) { const c = e.closest('*'), bb = e.getBoundingClientRect(); for (let p = e; p && p !== document.body; p = p.parentElement) { if (cs(p).overflowX !== 'visible') { const k = p.getBoundingClientRect(); l = Math.max(l, k.left); r = Math.min(r, k.right); t = Math.max(t, k.top); b = Math.min(b, k.bottom); break; } } } return { e, l, t, r, b }; });
  for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
    const a = leaves[i], b = leaves[j]; if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
    const w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    if (w > 0 && h > 2 && w * h > 4) add('d', 'error', a.e, `chữ đè chữ với "${snip(b.e)}" [${sel(b.e)}] (${w.toFixed(0)}x${h.toFixed(0)}px)`);
  }

  // e. lề lệch thang (warn)
  const OK = new Set([0, 1, 2, 4, 8, 12, 16, 24, 32]);
  const warn = {};
  for (const el of all) {
    const s = cs(el), c = [...el.classList][0] || el.tagName.toLowerCase();
    const props = [['paddingTop', 'padding-top'], ['paddingRight', 'padding-right'], ['paddingBottom', 'padding-bottom'], ['paddingLeft', 'padding-left'], ['marginTop', 'margin-top'], ['marginBottom', 'margin-bottom'], ['rowGap', 'row-gap'], ['columnGap', 'column-gap']];
    if (num(s.marginLeft) !== num(s.marginRight)) props.push(['marginLeft', 'margin-left'], ['marginRight', 'margin-right']);
    for (const [k, nm] of props) {
      const v = s[k]; if (v === 'normal' || !v.endsWith('px')) continue; const n = Math.round(num(v) * 10) / 10;
      if (n < 0 || OK.has(n)) continue; if (el.tagName === 'TEXTAREA' && n === 10 && /top|bottom/i.test(nm)) continue;
      const key = `.${c} ${nm}:${n}px`; warn[key] = (warn[key] || 0) + 1;
    }
  }
  for (const [k, n] of Object.entries(warn)) V.push({ rule: 'e', sev: 'warn', sel: k.split(' ')[0], text: '', detail: `${k} x${n}`, count: n });
  return V;
}

// ---------------- runner ----------------
function guard() { try { execFileSync('python', ['C:/ProgramData/handora-ram/ram_guard.py', 'wait', '--need', '1', '--label', 'adslint'], { stdio: 'ignore', timeout: 600000 }); } catch (e) { /* fail-open */ } }
function token() { const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')); return j.mcpServers.flowboard.env.FLOWBOARD_TOKEN; }

(async () => {
  const tok = LOCAL ? null : token();
  const report = { base: BASE, date: new Date().toISOString(), results: {}, totals: {} };
  for (const [w, h] of SIZES) {
    guard();
    const browser = await chromium.launch({ channel: 'chrome' });
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    if (!LOCAL) {
      await ctx.route(u => u.href.startsWith(BASE + '/api/'), (route) => {
        const u = new URL(route.request().url());
        if (u.pathname === '/api/session') return route.fulfill({ json: { auth_required: true, user: { id: 0, username: 'qa', display_name: 'QA', role: 'admin', disabled: false, created_at: '', last_login_at: null } } });
        return route.continue({ headers: { ...route.request().headers(), authorization: 'Bearer ' + tok } });
      });
    }
    for (const pg of PAGES) {
      if (ONLY && !ONLY.includes(pg.name)) continue;
      const key = `${w}-${pg.name}`; const p = await ctx.newPage();
      try {
        await p.goto(`${BASE}/#${pg.hash}`, { waitUntil: 'load', timeout: 45000 });
        await p.waitForTimeout(2500);
        await p.waitForFunction(() => !/Đang tải|^\s*…\s*$/m.test(document.body.innerText) && !document.querySelector('.dl-col .dl-count')?.textContent?.trim()?.startsWith('…'), null, { timeout: 40000 }).catch(() => console.log('  (chưa tải xong dữ liệu sau 40s)'));
        await p.waitForTimeout(800);
        if (pg.prep) { await pg.prep(p); if (pg.wait) await p.waitForSelector(pg.wait, { timeout: 8000 }); await p.waitForTimeout(1200); }
        await p.screenshot({ path: path.join(OUT, `${key}.png`), fullPage: !pg.popup }).catch(() => {});
        const v = await p.evaluate(inPage, { popup: !!pg.popup, scope: pg.scope || null });
        const errs = v.filter(x => x.sev === 'error'), warns = v.filter(x => x.sev === 'warn');
        const by = { a: 0, b: 0, c: 0, d: 0, e: 0 }; v.forEach(x => { by[x.rule] += x.sev === 'warn' ? (x.count || 1) : 1; });
        const seen = new Set(), list = [];
        for (const x of v) { const k = x.rule + x.sel + x.detail; if (!seen.has(k)) { seen.add(k); list.push(x); } }
        report.results[key] = { counts: by, errors: errs.length, warnings: warns.reduce((s, x) => s + (x.count || 1), 0), violations: list };
        console.log(key.padEnd(36), JSON.stringify(by), 'errors=' + errs.length);
      } catch (e) {
        report.results[key] = { error: String(e.message).split('\n')[0], counts: {}, errors: 0, warnings: 0, violations: [] };
        console.log(key.padEnd(36), 'FAIL', report.results[key].error);
      }
      await p.close();
    }
    await browser.close();
  }
  const t = { a: 0, b: 0, c: 0, d: 0, e: 0, errors: 0, warnings: 0 };
  for (const r of Object.values(report.results)) { for (const k of 'abcde') t[k] += r.counts[k] || 0; t.errors += r.errors; t.warnings += r.warnings; }
  report.totals = t;
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
  console.log(JSON.stringify({ summary: t, report: REPORT }));
})();
