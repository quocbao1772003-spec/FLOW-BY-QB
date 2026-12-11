const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
// Owner 11/12: one Flow tab per profile. boqFindProjectTab reuses the tab on
// the project, else navigates the existing Flow tab (after its jobs finish),
// and opens a tab only when the profile has none.
const dir = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(dir, 'background.js'), 'utf8').replace(/\r\n/g, '\n');
const guard = fs.readFileSync(path.join(dir, 'tab-guard.js'), 'utf8');
const music = fs.readFileSync(path.join(dir, 'music-api.js'), 'utf8');
const pick = (name) => { const b = src.indexOf(name); return src.slice(b, src.indexOf('\n}\n', b) + 3); };

let tabs, nextId, created, removed, navs;
function reset(list) {
  tabs = list; nextId = 100; try { vm.runInContext('fbTabUse.clear()', context); } catch (e) {} created = []; removed = []; navs = [];
}
const chrome = {
  tabs: {
    query: async (q) => {
      const pats = [].concat(q.url || []).map((p) => new RegExp('^' + p.replace(/[.?]/g, '\\$&').replace(/\*/g, '.*') + '$'));
      return tabs.filter((t) => pats.some((r) => r.test(t.url))).map((t) => ({ ...t }));
    },
    get: async (id) => { const t = tabs.find((x) => x.id === id); if (!t) throw new Error('No tab with id'); return { ...t }; },
    create: async (o) => { await new Promise((r) => setTimeout(r, 20)); const t = { id: nextId++, url: o.url, status: 'complete' }; tabs.push(t); created.push(o.url); return { ...t }; },
    update: async (id, o) => { const t = tabs.find((x) => x.id === id); if (o.url) { t.url = o.url; navs.push(o.url); } return { ...t }; },
    reload: async (id) => { const t = tabs.find((x) => x.id === id); t.discarded = false; },
    remove: async (ids) => { for (const id of [].concat(ids)) { removed.push(id); tabs = tabs.filter((t) => t.id !== id); } },
    onUpdated: { addListener: (fn) => setTimeout(() => fn(nextId - 1, { status: 'complete' }), 5), removeListener: () => {} },
  },
  windows: { create: async () => { throw new Error('unexpected'); } },
};
const context = vm.createContext({ URL, console, chrome, setTimeout, Promise,
  FLOW_URL: 'https://labs.google/fx/tools/flow', boqKeepTabAlive: () => {} });
vm.runInContext(guard, context);
vm.runInContext(music.replace(/^const FM_ORIGIN/m, 'var FM_ORIGIN').replace(/await new Promise\(\(r\) => setTimeout\(r, (2500|4000)\)\);/g, ''), context);
vm.runInContext(pick('async function openFlowTabResilient('), context);
vm.runInContext(pick('async function boqFindProjectTab('), context);
const run = (code) => vm.runInContext(code, context);

(async () => {
  // 1. Tab already on the project -> reused, nothing opened or navigated.
  reset([{ id: 1, active: true, url: 'https://flow.google.com/project/other', status: 'complete' },
    { id: 2, url: 'https://flow.google.com/project/wanted?authuser=1', status: 'complete' }]);
  assert.equal((await run("boqFindProjectTab('wanted', {})")).id, 2);
  assert.deepEqual([created.length, navs.length], [0, 0]);

  // 2. Another project: the existing tab is navigated, no new tab.
  reset([{ id: 1, active: true, url: 'https://flow.google.com/project/other', status: 'complete' }]);
  assert.equal((await run("boqFindProjectTab('wanted', {})")).id, 1);
  assert.deepEqual([created.length, navs], [0, ['https://flow.google.com/project/wanted']]);

  // 3. No Flow tab, 3 image jobs at once -> exactly one tab opened.
  reset([]);
  const ids = await run(`Promise.all([1,2,3].map((i) => { const m = {}; return fbRunJob(m, () => boqFindProjectTab('p1', m)).then((t) => t.id); }))`);
  assert.deepEqual([created.length, new Set(ids).size], [1, 1]);
  assert.equal(run('fbTabUse.size'), 0, 'every job released its tab');

  // 4. A job on project A holds the tab; a job for project B waits, then navigates.
  reset([{ id: 1, url: 'https://flow.google.com/project/A', status: 'complete' }]);
  const order = [];
  context.order = order;
  await run(`(async () => {
    const a = {}, b = {};
    const jobA = fbRunJob(a, async () => { await boqFindProjectTab('A', a); order.push('A-start'); await new Promise(r => setTimeout(r, 300)); order.push('A-end'); });
    await new Promise(r => setTimeout(r, 20));
    const jobB = fbRunJob(b, async () => { const t = await boqFindProjectTab('B', b); order.push('B-on-' + new URL(t.url).pathname); });
    await Promise.all([jobA, jobB]);
  })()`);
  assert.deepEqual(order, ['A-start', 'A-end', 'B-on-/project/B']);
  assert.equal(created.length, 0);

  // 5. Discarded tab -> reloaded, not replaced.
  reset([{ id: 1, url: 'https://flow.google.com/project/X', status: 'complete', discarded: true }]);
  assert.equal((await run("boqFindProjectTab('X', {})")).id, 1);
  assert.equal(created.length, 0);

  // 6. Startup dedupe: 25 Flow tabs + 3 Flow Music tabs -> 1 + 1; active tab kept.
  const many = [];
  for (let i = 1; i <= 25; i++) many.push({ id: i, url: 'https://flow.google.com/project/s' + i, status: 'complete', lastAccessed: i });
  many[24].active = true;
  for (let i = 0; i < 3; i++) many.push({ id: 50 + i, url: 'https://www.flowmusic.app/', status: 'complete', lastAccessed: i });
  reset(many);
  await run('fbDedupeAll(true)');
  assert.deepEqual(tabs.map((t) => t.id), [25, 52]);

  // 7. Music: 3 concurrent calls with no tab -> one Flow Music tab.
  reset([]);
  await run('Promise.all([fmGetTab(), fmGetTab(), fmGetTab()])');
  assert.equal(created.filter((u) => u.includes('flowmusic')).length, 1);

  console.log('ALL PASS: one Flow tab reused/navigated/revived, jobs queue per tab, startup dedupe 25+3 -> 1+1, single Music tab');
})().catch((error) => { console.error(error); process.exitCode = 1; });
