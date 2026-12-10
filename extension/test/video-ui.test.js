const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const MP4 = Buffer.from('0000001866747970' + 'ab'.repeat(40), 'hex');

// Fake Flow tab: vuPage is replaced by a state machine so no DOM is needed.
function makeEnv(opts = {}) {
  const log = []; // ordered events
  const sent = [];
  const st = {
    agentPressed: opts.agentPressed !== false,
    cost: opts.cost === undefined ? 20 : opts.cost,
    approveButton: !!opts.approveButton,
    videos: [],
    generated: false,
  };
  const clicks = [];
  const FB_CDP = {
    moveTo: async () => {},
    attach: async (t) => { if (opts.busy) throw new Error('Another debugger is already attached'); log.push('attach'); },
    detach: async () => { log.push('detach'); },
    clickAt: async (t, x, y) => { clicks.push([x, y]); log.push('click@' + x + ',' + y); if (x === 10 && y === 10) st.agentPressed = false; },
    typeText: async (t, text) => { log.push('type:' + text); },
    pressKey: async (t, k) => { log.push('key:' + k); },
  };
  // Flow UI 10/12: icons/roles/classes, no UI text (works in any UI language).
  const RULES = [
    [(a) => a.sel && a.sel.includes('switch[aria-pressed]'), [10, 10], () => st.agentPressed],
    [(a) => a.text === '^videocam', [30, 30]],
    [(a) => a.text === '^crop_free', [31, 31]],
    [(a) => a.text === '^chrome_extension', [32, 32]],
    [(a) => a.text === '^crop_16_9', [33, 33]],
    [(a) => a.sel && a.sel.includes('aria-haspopup=menu') && a.text && a.text.includes('Veo'), [34, 34], null, 'Veo 3.1 - Lite arrow_drop_down'],
    [(a) => a.text === '^x1$', [35, 35]],
    [(a) => a.sel === '.frame-trigger', [36, 36]],
    [(a) => a.text === '^upload', [37, 37]],
    [(a) => a.sel === 'button[type=submit]', [38, 38]],
    [(a) => a.text && /Approve/.test(a.text) && st.approveButton, [39, 39]],
    [(a) => a.text === '^download$', [41, 41]],
    [(a) => a.text === '^1080p', [42, 42]],
    [(a) => a.text === '^settings_2$', [43, 43]],
    [(a) => a.sel && a.sel.includes('settings-trigger'), [20, 20]],
    [(a) => a.sel && a.sel.includes('ProseMirror'), [45, 45]],
  ];
  const rectFor = (a) => {
    const r = RULES.find(([m]) => m(a));
    if (!r) return { found: false };
    return { found: true, x: r[1][0], y: r[1][1], disabled: false, on: r[2] ? r[2]() : false, text: r[3] || '' };
  };
  const vuPage = (op, a) => {
    log.push('op:' + op);
    switch (op) {
      case 'identity': return { email: 'a@x.com', hasPrompt: true };
      case 'rect': return rectFor(a);
      case 'count': return 0;
      case 'numin': return st.cost == null ? { found: false } : { found: true, n: st.cost };
      case 'hasimg': return { found: true, img: !!st.slot };
      case 'iconswitch': return { found: true, x: 44, y: 44, on: false };
      case 'vtiles': return st.generated ? ['https://lh3/new-thumb'] : [];
      case 'vtilerect': return { found: true, x: 40, y: 40 };
      case 'videorect': return { found: true, x: 50, y: 50 };
      case 'assets': return [];
      case 'match':
        if (/credits\?/.test(a.text) && !/Approve/.test(a.text)) return { found: true, g1: '960' };
        return { found: false };
      case 'scanmodels': return { models: [{ label: 'Veo 3.1 - Fast', leaving: 'Leaving Dec 5' }] };
      case 'videos': return st.generated ? ['https://flow.google.com/asb/new'] : [];
      case 'setfile': st.slot = true; return { found: true };
      case 'hookfile': return true;
      case 'focus': return { found: true };
      case 'fetchb': return { ok: true, size: MP4.length };
      case 'slice': return { ok: true, b64: MP4.subarray(a.start, a.start + a.len).toString('base64') };
      case 'snapshot': return { buttons: [] };
      default: return true;
    }
  };
  const listeners = [];
  const chrome = {
    tabs: {
      query: async () => [{ id: 7, windowId: 1, url: 'https://flow.google.com/u/1/project/abc', active: false }],
      update: async () => ({}), get: async () => ({ id: 7 }), create: async () => ({ id: 8 }),
    },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async ({ args }) => {
      const [op, a] = args;
      if (op === 'videos' || op === 'count') { /* generation finishes once Start was clicked */ }
      if (log.includes('click@38,38') && op !== 'vtiles') st.generated = true;
      if (log.includes('click@38,38') && op === 'vtiles' && log.filter((x) => x === 'op:vtiles').length > 0) st.generated = true;
      return [{ result: vuPage(op, a) }];
    } },
    downloads: {
      onCreated: { addListener: (f) => { listeners.push(f); setTimeout(() => f({ id: 5, url: 'https://flow.google.com/asb/new.mp4', startTime: new Date().toISOString() }), 5); }, removeListener: () => {} },
      cancel: async () => {}, erase: async () => {},
    },
  };
  const ctx = vm.createContext({ chrome, FB_CDP, console, setTimeout, Promise, Date, Math, JSON, Array, Object, String, Number, RegExp, Set, Error, fetch: async () => ({}), URL });
  let src = read('video-ui.js');
  src = src.replace(/function vuPage\([\s\S]*?\n}\n\nasync function vuDo/, 'async function vuDo');
  src = src.replace('chrome.scripting.executeScript({ target: { tabId }, world: \'MAIN\', func: vuPage, args: [op, a || {}] })', 'chrome.scripting.executeScript({ target: { tabId }, args: [op, a || {}] })');
  src = src.replace(/const vuSleep = .*\n/, 'const vuSleep = () => new Promise((r) => setTimeout(r, 1));\n');
  vm.runInContext(src, ctx);
  return { ctx, log, sent, clicks, st };
}

const send = (env) => (m) => env.sent.push(m);

(async () => {
  // 1. happy path: 8 steps in order, manual mode toggled with a real mouse click, Frames, cost read, chunking
  {
    const env = makeEnv();
    const out = await vm.runInContext('vuRunJob', env.ctx)(
      { call: 'c1', prompt: 'hello', image: { b64: 'AAAA', name: 'a.png' }, model: 'veo_lite', aspect: '16:9', chunk_bytes: 16, silent: false, max_credits: 30 }, send(env));
    assert.equal(out.ok, true);
    assert.equal(out.cost, 20);
    const steps = env.sent.filter((m) => m.type === 'video_ui_progress').map((m) => m.step);
    assert.deepEqual(steps, ['open_tab', 'manual_mode', 'upload', 'ingredient', 'submit', 'approve', 'generating', 'download']);
    assert.deepEqual(steps, Array.from(vm.runInContext('VU_STEPS', env.ctx)));
    assert.ok(env.clicks.some(([x, y]) => x === 10 && y === 10), 'Flow Agent toggled with real mouse');
    assert.ok(env.log.includes('click@31,31'), 'Video type = Frames');
    assert.ok(env.log.includes('click@36,36'), 'Start frame slot clicked');
    assert.ok(env.log.includes('click@37,37'), 'picker Upload media (icon) clicked');
    assert.ok(env.log.includes('click@30,30'), 'Mode Video (icon)');
    assert.ok(env.log.includes('type:hello'));
    assert.ok(!env.log.includes('click@39,39'), 'no approve click when no approve button (manual mode)');
    assert.ok(env.log.includes('click@40,40'), 'new video tile opened');
    assert.ok(env.log.includes('click@41,41'), 'detail download (icon) menu');
    assert.ok(env.log.includes('click@42,42'), '1080p via real mouse');
    assert.ok(env.log.indexOf('click@38,38') > env.log.indexOf('type:hello'));
    const chunks = env.sent.filter((m) => m.type === 'video_ui_chunk');
    assert.ok(chunks.length > 1 && chunks[chunks.length - 1].last === true && chunks.slice(0, -1).every((c) => !c.last));
    assert.deepEqual(chunks.map((c) => c.seq), chunks.map((_, i) => i));
    assert.equal(Buffer.concat(chunks.map((c) => Buffer.from(c.b64, 'base64'))).equals(MP4), true);
    assert.equal(env.log[env.log.length - 1], 'detach');
  }
  // 2. approve uses CDP clickAt (never el.click) when Flow asks
  {
    const env = makeEnv({ approveButton: true });
    const out = await vm.runInContext('vuRunJob', env.ctx)({ call: 'c2', prompt: 'p', image: { b64: 'AAAA' }, silent: false }, send(env));
    assert.equal(out.ok, true);
    assert.ok(env.log.includes('click@39,39'), 'approve via FB_CDP.clickAt');
    assert.equal(env.st.agentPressed, false);
  }
  // 3. over budget: no Start click
  {
    const env = makeEnv({ cost: 50 });
    await assert.rejects(vm.runInContext('vuRunJob', env.ctx)({ call: 'c3', prompt: 'p', image: { b64: 'AAAA' }, max_credits: 10, silent: false }, send(env)),
      (e) => e.code === 'OVER_BUDGET');
    assert.ok(!env.log.includes('click@38,38'), 'did not submit');
    assert.equal(env.log[env.log.length - 1], 'detach');
  }
  // 4. error mapping through handleVideoUiCall
  {
    const env = makeEnv({ busy: true });
    const replies = [];
    await vm.runInContext('handleVideoUiCall', env.ctx)({ id: 'x', params: { call: 'c4', prompt: 'p', image: { b64: 'A' } } }, (m) => replies.push(m));
    assert.equal(replies.find((m) => m.id === 'x').data.ok, false);
    assert.equal(replies.find((m) => m.id === 'x').data.code, 'DEBUGGER_BUSY');
    const env2 = makeEnv({ cost: 99 });
    const r2 = [];
    await vm.runInContext('handleVideoUiCall', env2.ctx)({ id: 'y', params: { call: 'c5', prompt: 'p', image: { b64: 'A' }, max_credits: 1, silent: false } }, (m) => r2.push(m));
    assert.equal(r2.find((m) => m.id === 'y').data.code, 'OVER_BUDGET');
    const r3 = [];
    await vm.runInContext('handleVideoUiCall', env2.ctx)({ id: 'z', params: null }, (m) => r3.push(m));
    assert.equal(r3[0].error, 'VIDEO_UI_CALL_BAD_PARAMS');
  }
  // 5. probe returns models + leaving tags + cost line
  {
    const env = makeEnv();
    const replies = [];
    await vm.runInContext('handleVideoUiCall', env.ctx)({ id: 'p', params: { probe: true } }, (m) => replies.push(m));
    const d = replies[0].data;
    assert.equal(d.ok, true);
    assert.equal(d.tab_open, true);
    assert.deepEqual(JSON.parse(JSON.stringify(d.models)), [{ label: 'Veo 3.1 - Fast', leaving: 'Leaving Dec 5' }]);
    // explore: clicks + DOM survey
    const r2 = [];
    await vm.runInContext('handleVideoUiCall', env.ctx)({ id: 'e', params: { probe: true, explore: { actions: [{ click: { sel: '.frame-trigger' } }], dump: {} } } }, (m) => r2.push(m));
    assert.equal(r2[0].data.ok, true);
    assert.equal(r2[0].data.log[0].r.found, true);
    assert.equal(d.cost_line, 20);
  }
  // 6. wiring
  {
    const bg = read('background.js');
    assert.ok(bg.includes("importScripts('cdp-input.js', 'video-ui.js')"));
    assert.ok(bg.includes("msg.method === 'video_ui_call'"));
    const mf = JSON.parse(read('manifest.json'));
    assert.equal(mf.version, '0.2.13');
    assert.ok(mf.permissions.includes('debugger') && mf.permissions.includes('downloads'));
  }
  console.log('ALL PASS: video-ui steps, real-mouse approve, budget guard, errors, probe, wiring');
})().catch((e) => { console.error(e); process.exitCode = 1; });
