// Flow Video qua tab Flow (ext 0.2.4): drives the real Flow UI for the agent's
// `video_ui_call` command. Loaded into the service worker with importScripts
// (needs cdp-input.js first). Every click that Flow Agent / Polymer cares about
// is a REAL mouse event through chrome.debugger (FB_CDP.clickAt); a DOM .click()
// makes the Flow Agent cancel its own "Approve credits" request.
//
// Selectors / regex live in VU_DEFAULT and are overridden by params.selectors
// (the server sends GET /api/video-ui/selectors content with every call).
// vuPage is serialised into the tab (world MAIN) and must stay self-contained.
//
// 8 steps: open_tab, manual_mode, upload, ingredient (frames), submit, approve,
// generating, download. Manual Mode = Flow Agent toggle off, so normally no
// "Approve credits" button appears (approve step is then skipped after 5 s).

// Flow UI 10/12/2026 (Flow Agent side panel). Selectors avoid UI text: Material
// icon ligatures (videocam, crop_free, upload...), roles, classes. Model names are
// not translated. The few text regexes match English + Vietnamese.
const VU_DEFAULT = {
  composer_anchor: 'button[class*=settings-trigger]',
  prompt_box: 'div.ProseMirror[role=textbox],div.ProseMirror',
  start_button: 'button[type=submit]',
  add_ingredients: 'button[aria-haspopup=true]',
  add_ingredients_text: '^add$',
  side_panel_close: 'button',
  side_panel_close_text: '^right_panel_close$',
  agent_switch: 'button.switch[aria-pressed]',
  settings_button: 'button[aria-haspopup=menu]',
  settings_button_text: '^settings_2$',
  settings_trigger: 'button[class*=settings-trigger]',
  silent_icon: 'mic',
  popover: '.cdk-overlay-container',
  radio_sel: '.cdk-overlay-container button[role=radio]',
  mode_video_text: '^videocam',
  video_type_frames_text: '^crop_free',
  video_type_ingredients_text: '^chrome_extension',
  aspect_text: { '16:9': '^crop_16_9', '9:16': '^crop_9_16' },
  model_family_sel: '.cdk-overlay-container button[aria-haspopup=menu]',
  model_family_text: 'Veo|Omni|Banana|Imagen',
  model_item_sel: '.cdk-overlay-container [role=menuitem],.cdk-overlay-container [role=menuitemradio],.cdk-overlay-container [role=option]',
  model_text: {
    veo_lite: 'Veo 3\\.1 - Lite(?! \\[)',
    veo_lite_lowprio: 'Veo 3\\.1 - Lite \\[',
    omni_flash: 'Omni 1\\.2 Flash',
    veo_fast: 'Veo 3\\.1 - Fast',
    veo_quality: 'Veo 3\\.1 - Quality',
  },
  model_scan_text: 'Veo 3\\.1 - [A-Za-z]+(?: \\[[^\\]]+\\])?|Omni [\\d.]+ Flash',
  leaving_text: '(Leaving|Ngừng|Sẽ bị gỡ)[^\\n]*',
  resolution_text: '^{res}',
  duration_text: '^{n} ?(s|giây)',
  count_text: '^x1$',
  cost_sel: '.credit-cost-label',
  frame_slot: '.frame-trigger',
  frame_chip: '.chip-container',
  picker_upload: '.cdk-overlay-container button',
  picker_upload_text: '^upload',
  agree_button: '.agree-actions-group button',
  picker_add: '.cdk-overlay-container button[class*=detail-add-to-prompt]',
  asset_item: '.cdk-overlay-container .asset-item',
  file_input: 'input[type="file"]',
  more_text: '^more_vert$',
  video_tile_img: 'flow-video-tile img',
  detail_download: 'button[aria-haspopup=menu]',
  detail_download_text: '^download$',
  quality_item_sel: '.cdk-overlay-container [role=menuitem]',
  menu_sel: 'button,[role=button],[role=option],[role=menuitem],[role=menuitemradio],[role=radio],[role=tab],[role=switch],li',
  approve_text: '^(Approve|Phê duyệt|Duyệt)( \\d+)? (credits?|tín dụng)',
  always_approve_text: 'Always approve in project|Luôn phê duyệt',
  no_credits_text: 'not enough credits|insufficient|không đủ (tín dụng|credit)',
  rejected_text: "couldn.t generate|violat|không thể tạo|vi phạm",
  credits_text: '([\\d,.]+)\\s*(credits?|tín dụng)',
  download_menu_text: '^(download\\s*)?(Download|Tải xuống)$',
  download_1080: '^1080p',
  download_720: '^720p',
  approve_timeout_s: 5,
  generate_timeout_s: 480,
};

const VU_STEPS = ['open_tab', 'manual_mode', 'upload', 'ingredient', 'submit', 'approve', 'generating', 'download'];
const vuSilentDone = new Set(); // tabIds whose "Return silent videos" was verified
const vuCancelled = new Set(); // call ids

class VuError extends Error {
  constructor(code, detail) {
    super(code + (detail ? ': ' + detail : ''));
    this.code = code;
    this.detail = detail || '';
  }
}

const vuSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── in-tab helper (self-contained) ────────────────────────────────────────
function vuPage(op, a) {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const txt = (el) => ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
  const ctr = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const find = (sel, text, nth, near) => {
    const re = text ? new RegExp(text, 'i') : null;
    let list = Array.from(document.querySelectorAll(sel || 'button,[role=button],[role=option],[role=switch],[role=checkbox],[role=menuitem],a'));
    list = list.filter((el) => vis(el) && (!re || re.test((el.innerText || '').trim()) || re.test(el.getAttribute('aria-label') || '')));
    if (near) { // closest to an anchor (e.g. the manual composer, not the Flow Agent panel)
      const n = Array.from(document.querySelectorAll(near)).find(vis);
      if (n) {
        const [cx, cy] = ctr(n);
        const d = (el) => { const [x, y] = ctr(el); return (x - cx) ** 2 + (y - cy) ** 2; };
        list.sort((p, q) => d(p) - d(q));
      }
    }
    return list[nth || 0] || null;
  };
  const rectOf = (el) => {
    if (!el) return { found: false };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return {
      found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
      w: Math.round(r.width), h: Math.round(r.height),
      disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      text: txt(el).slice(0, 120),
      on: el.getAttribute('aria-checked') === 'true' || el.checked === true || el.getAttribute('aria-pressed') === 'true',
    };
  };
  if (op === 'identity') {
    const W = window.WIZ_global_data || {};
    return { email: typeof W.oPEP7c === 'string' ? W.oPEP7c.toLowerCase() : null, hasPrompt: !!document.querySelector(a.prompt_box) };
  }
  if (op === 'rect') return rectOf(find(a.sel, a.text, a.nth, a.near));
  if (op === 'pressed') {
    const el = find(a.sel, a.text, 0, a.near);
    if (!el) return { found: false };
    const v = el.getAttribute('aria-pressed');
    return { found: true, pressed: v === 'true' ? true : v === 'false' ? false : null };
  }
  if (op === 'count') return document.querySelectorAll(a.sel).length;
  if (op === 'match') {
    const m = new RegExp(a.text, 'i').exec(document.body.innerText || '');
    return m ? { found: true, text: m[0], g1: m[1] || null } : { found: false };
  }
  if (op === 'scanmodels') {
    const lines = (document.body.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const re = new RegExp(a.scan, 'i');
    const lv = new RegExp(a.leaving, 'i');
    const models = [];
    for (let i = 0; i < lines.length; i++) {
      const m = re.exec(lines[i]);
      if (!m) continue;
      const near = [lines[i], lines[i + 1] || '', lines[i + 2] || ''].join(' ');
      const l = lv.exec(near);
      if (!models.some((x) => x.label === m[0])) models.push({ label: m[0], leaving: l ? l[0] : null });
    }
    return { models };
  }
  if (op === 'iconswitch') {
    // the [role=switch] in the same row as a Material icon (e.g. 'mic' = Return silent videos)
    const root = (a.root && document.querySelector(a.root)) || document;
    const icon = Array.from(root.querySelectorAll('mat-icon,i,.google-symbols,.material-symbols-outlined'))
      .find((el) => vis(el) && (el.innerText || '').trim() === a.icon);
    let up = icon;
    for (let i = 0; up && i < 6; i++) {
      up = up.parentElement;
      const sw = up && up.querySelector(a.sel || '[role=switch]');
      if (sw && vis(sw)) return rectOf(sw);
    }
    return { found: false };
  }
  if (op === 'numin') {
    const el = find(a.sel, a.text, a.nth || 0, a.near);
    if (!el) return { found: false };
    const m = /(\d[\d.,]*)/.exec(el.innerText || '');
    return { found: true, n: m ? Number(m[1].replace(/[.,]/g, '')) : null, text: (el.innerText || '').trim().slice(0, 80) };
  }
  if (op === 'hasimg') {
    const el = find(a.sel, null, a.nth || 0, a.near);
    return { found: !!el, img: !!(el && el.querySelector('img')) };
  }
  if (op === 'hookblob') {
    // Flow downloads through a blob: URL that it revokes at once: keep the Blob itself.
    if (!window.__fbBlobHooked) {
      window.__fbBlobHooked = true;
      const orig = URL.createObjectURL;
      URL.createObjectURL = function (obj) {
        try { if (obj instanceof Blob && (/^video\//.test(obj.type) || obj.size > 200000)) window.__fbLastBlob = obj; } catch (e) { /* ignore */ }
        return orig.apply(this, arguments);
      };
    }
    window.__fbLastBlob = null;
    return true;
  }
  if (op === 'takeblob') {
    const b = window.__fbLastBlob;
    if (!b) return { ok: false };
    window.__fbVid = b;
    window.__fbLastBlob = null;
    return { ok: true, size: b.size, type: b.type };
  }
  if (op === 'vtiles') {
    // generated videos in the grid (thumbnails; no <video> until opened), newest first
    return Array.from(document.querySelectorAll(a.sel || 'flow-video-tile img')).filter(vis)
      .map((im) => im.currentSrc || im.src || '').filter(Boolean);
  }
  if (op === 'vtilerect') {
    const im = Array.from(document.querySelectorAll(a.sel || 'flow-video-tile img')).find((x) => (x.currentSrc || x.src) === a.src);
    return im ? rectOf(im) : { found: false };
  }
  if (op === 'videorect') {
    const v = Array.from(document.querySelectorAll('video')).find((x) => (x.currentSrc || x.src) === a.src);
    return v ? rectOf(v) : { found: false };
  }
  if (op === 'tilemore') {
    // the tile's own "more_vert" button (the header has one too)
    let up = Array.from(document.querySelectorAll('video')).find((x) => (x.currentSrc || x.src) === a.src);
    const re = new RegExp(a.text || '^more_vert$');
    for (let i = 0; up && i < 8; i++) {
      up = up.parentElement;
      const b = up && Array.from(up.querySelectorAll('button')).find((el) => vis(el) && re.test((el.innerText || '').trim()));
      if (b) return rectOf(b);
    }
    return { found: false };
  }
  if (op === 'focus') {
    const el = a.near ? find(a.sel, null, 0, a.near) : document.querySelector(a.sel);
    if (!el) return { found: false };
    el.focus();
    const sel = getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    return { found: true, text: (el.innerText || '').trim().slice(0, 40) };
  }
  if (op === 'assets') {
    const items = Array.from(document.querySelectorAll(a.sel)).filter(vis);
    return items.map((el) => (el.innerText || '').trim().slice(0, 80));
  }
  if (op === 'videos') {
    return Array.from(document.querySelectorAll('video')).map((v) => v.currentSrc || v.src || '').filter(Boolean);
  }
  if (op === 'hookfile') {
    // a programmatic click on a file input would open the OS chooser; capture the input instead.
    if (!window.__fbHooked) {
      window.__fbHooked = true;
      const orig = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function () {
        if (this.type === 'file') { window.__fbInput = this; return; }
        return orig.apply(this, arguments);
      };
    }
    window.__fbInput = null;
    return true;
  }
  if (op === 'setfile') {
    const bin = atob(a.b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const file = new File([u8], a.name, { type: a.mime || 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    let input = window.__fbInput || document.querySelector(a.inputSel);
    if (!input) return { found: false };
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { found: true };
  }
  if (op === 'snapshot') {
    const buttons = Array.from(document.querySelectorAll('button,[role=button],[role=option],[role=switch],input,[contenteditable=true]'))
      .filter(vis).slice(0, 200).map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), aria: el.getAttribute('aria-label'), text: (el.innerText || '').trim().slice(0, 60),
          cls: String(el.className || '').slice(0, 60), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
      });
    return { url: location.href, title: document.title, buttons, visibility: document.visibilityState };
  }
  if (op === 'fetchb') {
    return fetch(a.url, { credentials: 'include' }).then(async (res) => {
      if (!res.ok) return { ok: false, status: res.status };
      const blob = await res.blob();
      window.__fbVid = blob;
      return { ok: true, size: blob.size, type: blob.type };
    }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
  }
  if (op === 'slice') {
    const blob = window.__fbVid;
    if (!blob) return { ok: false };
    const part = blob.slice(a.start, Math.min(blob.size, a.start + a.len));
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve({ ok: true, b64: String(fr.result).split(',')[1] || '', n: part.size });
      fr.onerror = () => resolve({ ok: false });
      fr.readAsDataURL(part);
    });
  }
  if (op === 'release') { window.__fbVid = null; return true; }
  if (op === 'dump') {
    // Language-independent DOM survey for selector mapping (probe.explore).
    const q = a.sel || 'button,[role],input,textarea,[contenteditable=true],video,img,[aria-label],mat-icon,i,li,label';
    const root = a.root ? document.querySelector(a.root) : document;
    if (!root) return { found: false };
    const seen = new Set();
    return Array.from(root.querySelectorAll(q)).filter(vis).slice(0, a.max || 400).map((el) => {
      const r = el.getBoundingClientRect();
      const data = {};
      for (const at of el.attributes) if (at.name.startsWith('data-') || at.name === 'role' || at.name.startsWith('aria-') || at.name === 'type' || at.name === 'jsname' || at.name === 'id') data[at.name] = String(at.value).slice(0, 60);
      const icon = el.querySelector('i,mat-icon,.google-symbols,.material-symbols-outlined,.material-icons');
      return { tag: el.tagName.toLowerCase(), t: (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 50),
        icon: icon ? (icon.innerText || '').trim().slice(0, 30) : null, cls: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').slice(0, 50),
        a: data, r: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
    }).filter((x) => { const k = x.tag + x.t + x.r.join(','); if (seen.has(k)) return false; seen.add(k); return true; });
  }
  return null;
}

async function vuDo(tabId, op, a) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: vuPage, args: [op, a || {}] });
  return res ? res.result : null;
}

function vuCfg(params) {
  return Object.assign({}, VU_DEFAULT, (params && params.selectors) || {});
}

// ── tab handling ──────────────────────────────────────────────────────────
async function vuFindTab(cfg, account) {
  const tabs = (await chrome.tabs.query({ url: 'https://flow.google.com/*' }))
    .filter((t) => { try { return new URL(t.url).pathname.includes('/project/'); } catch (e) { return false; } });
  const live = tabs.filter((t) => !t.discarded);
  for (const t of (live.length ? live : tabs)) {
    let ident = null;
    try { ident = await vuDo(t.id, 'identity', { prompt_box: cfg.prompt_box }); } catch (e) { /* tab not ready */ }
    if (!ident) continue;
    if (!account || !ident.email || ident.email === String(account).toLowerCase()) return t;
  }
  return null;
}

async function vuOpenTab(cfg, params) {
  let tab = await vuFindTab(cfg, params.account);
  if (!tab) {
    // Owner 11/12: reuse the profile's Flow tab (reload/navigate it) instead
    // of opening one more tab per video job.
    let created = null;
    const existing = typeof fbPickFlowTab === 'function'
      ? fbPickFlowTab(await chrome.tabs.query({ url: FB_FLOW_PATTERNS })) : null;
    if (existing) {
      const onProject = (() => { try { return new URL(existing.url).pathname.includes('/project/'); } catch (e) { return false; } })();
      if (!onProject) await chrome.tabs.update(existing.id, { url: 'https://flow.google.com/' });
      else if (existing.discarded) await chrome.tabs.reload(existing.id);
      created = existing;
    } else if (typeof fbOpenOnce === 'function') {
      created = await fbOpenOnce(() => chrome.tabs.create({ url: 'https://flow.google.com/', active: false }));
    } else {
      created = await chrome.tabs.create({ url: 'https://flow.google.com/', active: false });
    }
    tab = created;
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      await vuSleep(1500);
      const cur = await chrome.tabs.get(created.id).catch(() => null);
      if (!cur) break;
      tab = cur;
      let ident = null;
      try { ident = await vuDo(cur.id, 'identity', { prompt_box: cfg.prompt_box }); } catch (e) { /* loading */ }
      if (ident && ident.hasPrompt) break;
    }
  }
  if (!tab || tab.id == null) throw new VuError('UI_NOT_FOUND', 'không có tab project Flow');
  chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  return tab;
}

async function vuRaise(tab) {
  // bring the Flow window + tab to the front for the UI phase; return a restore fn.
  let prev = null;
  try {
    const act = await chrome.tabs.query({ windowId: tab.windowId, active: true });
    prev = { tabId: act[0] && act[0].id };
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch (e) { /* best effort */ }
  return async () => {
    try {
      if (prev && prev.tabId != null && prev.tabId !== tab.id) await chrome.tabs.update(prev.tabId, { active: true });
    } catch (e) { /* tab gone */ }
  };
}

// ── primitives ────────────────────────────────────────────────────────────
function vuCheck(call) {
  if (vuCancelled.has(call)) throw new VuError('canceled', 'cancelled');
}

async function vuRect(tabId, a) { return vuDo(tabId, 'rect', a); }

async function vuWaitRect(tabId, a, timeoutMs, call, what) {
  const t0 = Date.now();
  for (;;) {
    vuCheck(call);
    const r = await vuRect(tabId, a);
    if (r && r.found && !r.disabled) return r;
    if (Date.now() - t0 > timeoutMs) throw new VuError('UI_NOT_FOUND', what + ' (' + JSON.stringify(a) + ')');
    await vuSleep(400);
  }
}

// real mouse click on the first visible match
async function vuClick(tabId, a, call, what, timeoutMs) {
  const r = await vuWaitRect(tabId, a, timeoutMs || 10000, call, what);
  await FB_CDP.clickAt(tabId, r.x, r.y);
  await vuSleep(300);
  return r;
}

async function vuCheckErrors(tabId, cfg) {
  const nc = await vuDo(tabId, 'match', { text: cfg.no_credits_text });
  if (nc && nc.found) throw new VuError('NO_CREDITS', nc.text);
  const rj = await vuDo(tabId, 'match', { text: cfg.rejected_text });
  if (rj && rj.found) throw new VuError('FLOW_REJECTED', rj.text);
}

async function vuEnsureSilent(tabId, cfg, call) {
  if (vuSilentDone.has(tabId)) return true;
  await vuClick(tabId, { sel: cfg.settings_button, text: cfg.settings_button_text }, call, 'nút Settings');
  await vuSleep(700);
  const sw = await vuDo(tabId, 'iconswitch', { icon: cfg.silent_icon, root: cfg.popover });
  if (sw && sw.found && !sw.on) {
    await FB_CDP.clickAt(tabId, sw.x, sw.y);
    await vuSleep(500);
  }
  await FB_CDP.pressKey(tabId, 'Escape');
  await vuSleep(300);
  // Not fatal when Flow drops the toggle: the video just keeps its audio.
  if (sw && sw.found) vuSilentDone.add(tabId);
  return !!(sw && sw.found);
}

function vuB64Mime(name) {
  return /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.webp$/i.test(name) ? 'image/webp' : 'image/png';
}

async function vuImageB64(image) {
  if (image.b64) return image.b64;
  if (image.url) {
    const res = await fetch(image.url);
    if (!res.ok) throw new VuError('UI_NOT_FOUND', 'tải ảnh nguồn lỗi ' + res.status);
    const buf = new Uint8Array(await res.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }
  throw new VuError('UI_NOT_FOUND', 'không có ảnh nguồn');
}

// ── manual mode + Settings popover + cost ─────────────────────────────────
// Manual composer = Flow Agent side panel closed + Flow Agent switch off.
async function vuManualMode(tabId, cfg, call) {
  let sw = await vuRect(tabId, { sel: cfg.agent_switch });
  if (!sw || !sw.found) {
    const sp = await vuRect(tabId, { sel: cfg.side_panel_close, text: cfg.side_panel_close_text });
    if (sp && sp.found) {
      await FB_CDP.clickAt(tabId, sp.x, sp.y);
      await vuSleep(1200);
    }
    sw = await vuRect(tabId, { sel: cfg.agent_switch });
  }
  let state = 'absent';
  if (sw && sw.found && sw.on) {
    await FB_CDP.clickAt(tabId, sw.x, sw.y);
    await vuSleep(800);
    const after = await vuRect(tabId, { sel: cfg.agent_switch });
    if (after && after.found && after.on) throw new VuError('UI_NOT_FOUND', 'không tắt được Flow Agent (Manual Mode)');
    state = 'turned_off';
  } else if (sw && sw.found) {
    state = 'already';
  }
  await vuWaitRect(tabId, { sel: cfg.settings_trigger }, 8000, call, 'Settings trigger (ô soạn tay)');
  return state;
}

async function vuPick(tabId, sel, text, call, what, optional) {
  try {
    return await vuClick(tabId, { sel, text }, call, what, optional ? 2500 : 8000);
  } catch (e) {
    if (optional && e && e.code === 'UI_NOT_FOUND') return null;
    throw e;
  }
}

async function vuOpenSettings(tabId, cfg, call) {
  for (let i = 0; i < 3; i++) {
    await vuClick(tabId, { sel: cfg.settings_trigger }, call, 'Settings trigger');
    const t0 = Date.now();
    while (Date.now() - t0 < 4000) {
      const r = await vuRect(tabId, { sel: cfg.radio_sel, text: cfg.mode_video_text }); // header Settings menu has radios too
      if (r && r.found) { await vuSleep(300); return; }
      await vuSleep(300);
    }
    await FB_CDP.pressKey(tabId, 'Escape').catch(() => {}); // another menu was open: close, retry
    await vuSleep(500);
  }
  throw new VuError('UI_NOT_FOUND', 'popover Settings trigger không mở');
}

async function vuCloseSettings(tabId) {
  await FB_CDP.pressKey(tabId, 'Escape').catch(() => {});
  await vuSleep(300);
}

async function vuSelectModel(tabId, cfg, model, call) {
  const mt = (cfg.model_text || {})[model || 'veo_lite'];
  if (!mt) return;
  const fam = await vuWaitRect(tabId, { sel: cfg.model_family_sel, text: cfg.model_family_text }, 8000, call, 'chọn model');
  if (new RegExp(mt, 'i').test(fam.text || '')) return;
  await FB_CDP.clickAt(tabId, fam.x, fam.y);
  await vuSleep(700);
  await vuClick(tabId, { sel: cfg.model_item_sel, text: mt }, call, 'model ' + model, 6000);
  await vuSleep(600);
}

// Settings trigger popover: Video -> Frames|Ingredients -> aspect -> model -> resolution/duration -> x1
async function vuConfigure(tabId, cfg, params, call, hasRefs, costRef) {
  await vuOpenSettings(tabId, cfg, call);
  await vuPick(tabId, cfg.radio_sel, cfg.mode_video_text, call, 'Mode Video');
  await vuSleep(500);
  await vuPick(tabId, cfg.radio_sel, hasRefs ? cfg.video_type_ingredients_text : cfg.video_type_frames_text, call, 'Video type');
  const asp = (cfg.aspect_text || {})[params.aspect || '16:9'];
  if (asp) await vuPick(tabId, cfg.radio_sel, asp, call, 'tỉ lệ ' + params.aspect, true);
  await vuSelectModel(tabId, cfg, params.model, call);
  if (params.resolution) {
    await vuPick(tabId, cfg.radio_sel, String(cfg.resolution_text).replace('{res}', params.resolution), call, 'độ phân giải', true);
  }
  if (params.model === 'omni_flash' && params.duration_s) {
    await vuPick(tabId, cfg.radio_sel, String(cfg.duration_text).replace('{n}', String(params.duration_s)), call, 'thời lượng', true);
  }
  await vuPick(tabId, cfg.radio_sel, cfg.count_text, call, 'số lượng x1', true);
  await vuSleep(500);
  if (costRef) costRef.cost = await vuReadCost(tabId, cfg);
}

async function vuReadCost(tabId, cfg) {
  const m = await vuDo(tabId, 'numin', { sel: cfg.cost_sel });
  return m && m.found && m.n != null ? m.n : null;
}

async function vuUploadFile(tabId, cfg, image, trigger) {
  const name = image.name || 'frame.png';
  const b64 = await vuImageB64(image);
  await vuDo(tabId, 'hookfile', {});
  await trigger();
  await vuSleep(500);
  const r = await vuDo(tabId, 'setfile', { b64, name, mime: vuB64Mime(name), inputSel: cfg.file_input });
  if (!r || !r.found) throw new VuError('UI_NOT_FOUND', 'không thấy ô tải file');
  await vuSleep(2500);
}

// Shared asset picker (opened from the Start frame slot or the composer "add" button):
// Upload media -> rights dialog -> uploaded asset is selected -> Add to prompt.
async function vuPickerAdd(tabId, cfg, image, call, isDone) {
  const name = image.name || 'frame.png';
  const bare = name.replace(/\.[A-Za-z0-9]+$/, '');
  await vuUploadFile(tabId, cfg, image, async () => {
    await vuClick(tabId, { sel: cfg.picker_upload, text: cfg.picker_upload_text }, call, 'nút Upload media');
  });
  const t0 = Date.now();
  let picked = false;
  while (Date.now() - t0 < 90000) {
    vuCheck(call);
    if (isDone && await isDone()) return; // Flow may fill the slot and close the picker itself
    const ag = await vuRect(tabId, { sel: cfg.agree_button });
    if (ag && ag.found && !ag.disabled) {
      await FB_CDP.clickAt(tabId, ag.x, ag.y);
      await vuSleep(1200);
      continue;
    }
    const items = (await vuDo(tabId, 'assets', { sel: cfg.asset_item })) || [];
    const i = items.findIndex((t) => t.startsWith(name) || t.startsWith(bare));
    if (i >= 0) {
      if (!picked) {
        await vuClick(tabId, { sel: cfg.asset_item, nth: i }, call, 'asset ' + name);
        picked = true;
        await vuSleep(800);
      }
      const add = await vuRect(tabId, { sel: cfg.picker_add });
      if (add && add.found && !add.disabled) {
        await FB_CDP.clickAt(tabId, add.x, add.y);
        await vuSleep(1200);
        return;
      }
    }
    await vuSleep(1500);
  }
  throw new VuError('UI_NOT_FOUND', 'ảnh ' + name + ' chưa vào được prompt (Asset list / Add to prompt)');
}

// Frames mode: Start slot (first .frame-trigger) -> picker. Clears an old chip first.
async function vuUpload(tabId, cfg, image, call) {
  const has = await vuDo(tabId, 'hasimg', { sel: cfg.frame_slot, nth: 0 });
  if (has && has.img) {
    const chip = await vuRect(tabId, { sel: cfg.frame_slot + ' ' + cfg.frame_chip, nth: 0 });
    if (chip && chip.found) { await FB_CDP.clickAt(tabId, chip.x, chip.y); await vuSleep(900); }
  }
  await vuClick(tabId, { sel: cfg.frame_slot, nth: 0 }, call, 'khung Start');
  await vuSleep(900);
  const filled = async () => { const r = await vuDo(tabId, 'hasimg', { sel: cfg.frame_slot, nth: 0 }); return !!(r && r.img); };
  await vuPickerAdd(tabId, cfg, image, call, filled);
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    const ok = await vuDo(tabId, 'hasimg', { sel: cfg.frame_slot, nth: 0 });
    if (ok && ok.img) return;
    await vuSleep(800);
  }
  throw new VuError('UI_NOT_FOUND', 'ảnh chưa vào khung Start');
}

// Ingredients mode (request has ref_images): composer "add" -> picker, per image.
async function vuUploadRefs(tabId, cfg, refs, call) {
  for (const img of refs) {
    await vuClick(tabId, { sel: cfg.add_ingredients, text: cfg.add_ingredients_text, near: cfg.composer_anchor }, call, 'nút Add ingredients');
    await vuSleep(900);
    const n0 = (await vuDo(tabId, 'count', { sel: cfg.frame_chip })) || 0;
    await vuPickerAdd(tabId, cfg, img, call, async () => ((await vuDo(tabId, 'count', { sel: cfg.frame_chip })) || 0) > n0);
  }
}

async function vuSubmit(tabId, cfg, prompt, call, maxCredits, costRef) {
  const near = cfg.composer_anchor;
  const box = await vuWaitRect(tabId, { sel: cfg.prompt_box, near }, 10000, call, 'ô prompt');
  await FB_CDP.clickAt(tabId, box.x, box.y);
  await vuDo(tabId, 'focus', { sel: cfg.prompt_box, near });
  await FB_CDP.typeText(tabId, prompt);
  await vuSleep(500);
  if (costRef.cost == null) {
    await vuOpenSettings(tabId, cfg, call);
    costRef.cost = await vuReadCost(tabId, cfg);
    await vuCloseSettings(tabId);
  }
  if (maxCredits != null && costRef.cost != null && costRef.cost > maxCredits) {
    throw new VuError('OVER_BUDGET', costRef.cost + ' > ' + maxCredits);
  }
  await vuClick(tabId, { sel: cfg.start_button, near }, call, 'nút Start generation', 15000);
}


async function vuApprove(tabId, cfg, call) {
  const t0 = Date.now();
  const limit = (cfg.approve_timeout_s || 5) * 1000;
  while (Date.now() - t0 < limit) {
    vuCheck(call);
    await vuCheckErrors(tabId, cfg);
    const r = await vuRect(tabId, { text: cfg.approve_text });
    if (r && r.found && !r.disabled) {
      await FB_CDP.clickAt(tabId, r.x, r.y); // real mouse: DOM click makes Flow Agent cancel
      return 'approved';
    }
    await vuSleep(1000);
  }
  return 'skipped'; // Manual Mode / "Always approve in project": Flow did not ask
}

async function vuWaitGenerated(tabId, cfg, before, call) {
  const t0 = Date.now();
  const limit = (cfg.generate_timeout_s || 480) * 1000;
  while (Date.now() - t0 < limit) {
    vuCheck(call);
    await vuCheckErrors(tabId, cfg);
    const tiles = (await vuDo(tabId, 'vtiles', { sel: cfg.video_tile_img })) || [];
    // Newest result sits first in the grid; a lazily-loaded old tile is never first.
    if (tiles.length && !(before.tiles || []).includes(tiles[0])) return tiles[0];
    await vuSleep(4000);
  }
  throw new VuError('TIMEOUT', 'Flow chưa tạo xong video');
}

function vuWatchDownload() {
  let resolveFn;
  const p = new Promise((r) => { resolveFn = r; });
  const startedAt = Date.now();
  const onCreated = (item) => {
    if (new Date(item.startTime || Date.now()).getTime() < startedAt - 2000) return;
    resolveFn(item);
  };
  chrome.downloads.onCreated.addListener(onCreated);
  return {
    wait: (ms) => Promise.race([p, vuSleep(ms).then(() => null)]),
    stop: () => chrome.downloads.onCreated.removeListener(onCreated),
  };
}

async function vuDownload(tabId, cfg, tileSrc, call, send, chunkBytes, quality) {
  const watch = vuWatchDownload();
  let url = null;
  let blobMeta = null;
  const freshSrc = null;
  try {
    // open the tile -> detail view -> "download" (icon) menu -> 1080p|720p, real mouse.
    const t = await vuDo(tabId, 'vtilerect', { sel: cfg.video_tile_img, src: tileSrc });
    if (!t || !t.found) throw new VuError('DOWNLOAD_FAILED', 'không thấy tile video mới');
    await FB_CDP.clickAt(tabId, t.x, t.y);
    await vuSleep(1500);
    await vuClick(tabId, { sel: cfg.detail_download, text: cfg.detail_download_text }, call, 'nút tải video', 10000);
    await vuSleep(800);
    await vuDo(tabId, 'hookblob', {});
    const order = quality === '720p' ? [cfg.download_720] : [cfg.download_1080, cfg.download_720];
    let used = false;
    for (const q of order) {
      const r = await vuRect(tabId, { sel: cfg.quality_item_sel, text: q });
      if (r && r.found && !r.disabled) { await FB_CDP.clickAt(tabId, r.x, r.y); used = true; break; }
    }
    if (!used) throw new VuError('DOWNLOAD_FAILED', 'menu chất lượng không có 1080p/720p');
    const t0 = Date.now(); // 1080p upscale can take a while
    while (Date.now() - t0 < 180000) {
      vuCheck(call);
      const b = await vuDo(tabId, 'takeblob', {});
      if (b && b.ok) { blobMeta = b; break; }
      const item = await watch.wait(1500);
      if (item) {
        const u = item.finalUrl || item.url || '';
        try { await chrome.downloads.cancel(item.id); } catch (e) { /* done already */ }
        try { await chrome.downloads.erase({ id: item.id }); } catch (e) { /* ignore */ }
        if (/^https?:/.test(u)) { url = u; break; }
        await vuSleep(500); // blob: download -> the hooked Blob arrives with it
        const b2 = await vuDo(tabId, 'takeblob', {});
        if (b2 && b2.ok) { blobMeta = b2; break; }
      }
    }
  } finally {
    watch.stop();
    await FB_CDP.pressKey(tabId, 'Escape').catch(() => {}); // close menu / detail view
    await vuSleep(400);
    await FB_CDP.pressKey(tabId, 'Escape').catch(() => {});
  }
  let meta = blobMeta;
  if (!meta) {
    if (!url) throw new VuError('DOWNLOAD_FAILED', 'không lấy được URL/Blob video');
    meta = await vuDo(tabId, 'fetchb', { url });
    if (!meta || !meta.ok) return vuSendFromWorker(url, call, send, chunkBytes);
  }
  const size = meta.size;
  let seq = 0;
  for (let start = 0; start < size || seq === 0; start += chunkBytes) {
    vuCheck(call);
    const sl = await vuDo(tabId, 'slice', { start, len: chunkBytes });
    if (!sl || !sl.ok) throw new VuError('DOWNLOAD_FAILED', 'đọc mảnh ' + seq + ' lỗi');
    send({ type: 'video_ui_chunk', call, seq, last: start + chunkBytes >= size, b64: sl.b64 });
    seq += 1;
    if (start + chunkBytes >= size) break;
  }
  await vuDo(tabId, 'release', {});
  return size;
}

// Page fetch blocked (CORS): fetch from the service worker instead.
async function vuSendFromWorker(url, call, send, chunkBytes) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new VuError('DOWNLOAD_FAILED', 'HTTP ' + res.status);
  const u8 = new Uint8Array(await res.arrayBuffer());
  let seq = 0;
  for (let start = 0; start < u8.length || seq === 0; start += chunkBytes) {
    vuCheck(call);
    const part = u8.subarray(start, Math.min(u8.length, start + chunkBytes));
    let bin = '';
    for (let i = 0; i < part.length; i += 0x8000) bin += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
    send({ type: 'video_ui_chunk', call, seq, last: start + chunkBytes >= u8.length, b64: btoa(bin) });
    seq += 1;
    if (start + chunkBytes >= u8.length) break;
  }
  return u8.length;
}

// ── probe + job ───────────────────────────────────────────────────────────
// probe.explore = {actions:[{click:{sel,text,nth}}|{key}|{sleep}], dump:{sel,root,max}}:
// real CDP clicks then a DOM survey. Used to re-map selectors when Flow changes UI.
async function vuExplore(tab, ex) {
  const log = [];
  await FB_CDP.attach(tab.id);
  try {
    for (const act of (ex.actions || [])) {
      if (act.sleep) { await vuSleep(act.sleep); continue; }
      if (act.key) { await FB_CDP.pressKey(tab.id, act.key).catch(() => {}); log.push({ key: act.key }); continue; }
      if (act.op) { log.push({ op: act.op, r: await vuDo(tab.id, act.op, act.a || {}) }); await vuSleep(act.wait || 300); continue; }
      if (act.type) { await FB_CDP.typeText(tab.id, act.type); log.push({ typed: act.type.length }); continue; }
      if (act.click) {
        const r = await vuDo(tab.id, 'rect', act.click);
        log.push({ click: act.click, r });
        if (r && r.found) { await FB_CDP.clickAt(tab.id, r.x, r.y); await vuSleep(act.wait || 700); }
        else if (act.required !== false) break;
      }
    }
    const dump = await vuDo(tab.id, 'dump', ex.dump || {});
    return { ok: true, tab_open: true, log, dump };
  } finally {
    await FB_CDP.detach(tab.id);
  }
}

async function vuProbe(params) {
  const cfg = vuCfg(params);
  const tab = await vuFindTab(cfg, params.account);
  if (!tab) return { ok: true, tab_open: false };
  if (params.explore) return vuExplore(tab, params.explore);
  const snap = await vuDo(tab.id, 'snapshot', {});
  const ident = await vuDo(tab.id, 'identity', { prompt_box: cfg.prompt_box });
  const aa = await vuDo(tab.id, 'match', { text: cfg.always_approve_text });
  const cr = await vuDo(tab.id, 'match', { text: cfg.credits_text });
  let models = [];
  let cost = null;
  try {
    await FB_CDP.attach(tab.id);
    try {
      await vuOpenSettings(tab.id, cfg, 'probe');
      cost = await vuReadCost(tab.id, cfg);
      const fam = await vuRect(tab.id, { sel: cfg.model_family_sel, text: cfg.model_family_text });
      if (fam && fam.found) { await FB_CDP.clickAt(tab.id, fam.x, fam.y); await vuSleep(700); }
      const scan = await vuDo(tab.id, 'scanmodels', { scan: cfg.model_scan_text, leaving: cfg.leaving_text });
      models = (scan && scan.models) || [];
      await vuCloseSettings(tab.id);
      await vuCloseSettings(tab.id);
    } finally {
      await FB_CDP.detach(tab.id);
    }
  } catch (e) { /* popover not reachable: still return the snapshot */ }
  return {
    ok: true, tab_open: true, tab_id: tab.id, email: ident && ident.email, has_prompt_box: !!(ident && ident.hasPrompt),
    models, cost_line: cost,
    silent_on: vuSilentDone.has(tab.id) ? true : null, always_approve: !!(aa && aa.found),
    credits: cr && cr.found && cr.g1 ? Number(String(cr.g1).replace(/,/g, '')) : null, snapshot: snap,
  };
}

async function vuRunJob(params, send) {
  const cfg = vuCfg(params);
  const call = params.call;
  const report = (step, ok) => send({ type: 'video_ui_progress', call, step, ok: ok !== false });
  const image = params.image || {};
  const refs = Array.isArray(params.ref_images) && params.ref_images.length ? params.ref_images : null;
  const costRef = { cost: null };
  const t = await vuOpenTab(cfg, params);
  const tabId = t.id;
  const restore = await vuRaise(t);
  try {
    try { await FB_CDP.attach(tabId); } catch (e) {
      throw new VuError('DEBUGGER_BUSY', String((e && e.message) || e));
    }
    report('open_tab');
    if (params.download_only) { // recover the newest finished video without generating
      const tiles = (await vuDo(tabId, 'vtiles', { sel: cfg.video_tile_img })) || [];
      if (!tiles.length) throw new VuError('DOWNLOAD_FAILED', 'không có video nào trong project');
      ['manual_mode', 'upload', 'ingredient', 'submit', 'approve', 'generating'].forEach((k) => report(k));
      const size = await vuDownload(tabId, cfg, tiles[0], call, send, params.chunk_bytes || 8 * 1024 * 1024, params.download_quality);
      report('download');
      return { ok: true, size, cost: 0 };
    }
    await vuManualMode(tabId, cfg, call);
    report('manual_mode');
    if (params.silent !== false) await vuEnsureSilent(tabId, cfg, call);
    await vuConfigure(tabId, cfg, params, call, !!refs, costRef);
    await vuCloseSettings(tabId);
    const before = { tiles: (await vuDo(tabId, 'vtiles', { sel: cfg.video_tile_img })) || [] };
    if (refs) await vuUploadRefs(tabId, cfg, refs, call); else await vuUpload(tabId, cfg, image, call);
    report('upload');
    report('ingredient');
    await vuSubmit(tabId, cfg, params.prompt, call, params.max_credits, costRef);
    report('submit');
    await vuApprove(tabId, cfg, call);
    report('approve');
    const tile = await vuWaitGenerated(tabId, cfg, before, call);
    report('generating');
    const size = await vuDownload(tabId, cfg, tile, call, send, params.chunk_bytes || 8 * 1024 * 1024, params.download_quality);
    report('download');
    const cr = await vuDo(tabId, 'match', { text: cfg.credits_text });
    return {
      ok: true, size, cost: costRef.cost, silent_on: vuSilentDone.has(tabId),
      credits_after: cr && cr.found && cr.g1 ? Number(String(cr.g1).replace(/,/g, '')) : null,
    };
  } finally {
    await FB_CDP.detach(tabId);
    await restore();
    vuCancelled.delete(call);
  }
}

function vuErr(e) {
  if (e instanceof VuError) return { ok: false, code: e.code, detail: e.detail };
  const msg = String((e && e.message) || e);
  if (/already attached|another debugger/i.test(msg)) return { ok: false, code: 'DEBUGGER_BUSY', detail: msg };
  return { ok: false, code: 'UI_NOT_FOUND', detail: msg };
}

// Handler for the agent's WS command {id, method:'video_ui_call', params}.
async function handleVideoUiCall(msg, sendToAgent) {
  const { id, params } = msg;
  if (!params || typeof params !== 'object') {
    sendToAgent({ id, error: 'VIDEO_UI_CALL_BAD_PARAMS' });
    return;
  }
  try {
    if (params.cancel) {
      vuCancelled.add(params.cancel);
      sendToAgent({ id, status: 200, data: { ok: true } });
      return;
    }
    const out = params.probe ? await vuProbe(params) : await vuRunJob(params, sendToAgent);
    sendToAgent({ id, status: 200, data: out });
  } catch (e) {
    sendToAgent({ id, status: 200, data: vuErr(e) });
  }
}
