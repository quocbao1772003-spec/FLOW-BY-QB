// Tab guard (Owner 11/12): one Flow tab + at most one Flow Music tab per
// Chrome profile. Before 0.2.15 every new Flow project ("Flowboard Session
// <time>") opened one more tab and racing music calls opened duplicate Flow
// Music tabs, ~25 tabs per window -> RAM.
//
// Rules:
//  - find an existing tab first (chrome.tabs.query); a discarded/crashed tab
//    is reloaded, never replaced by a new one;
//  - a job that needs another Flow project waits until the shared tab has no
//    job running (FIFO through fbSerial), then the tab is navigated there;
//  - opening is single-flight: concurrent callers share one chrome.tabs.create;
//  - on startup (and every few minutes) duplicates are closed, keeping the tab
//    with a running job / the active one.
// Loaded with importScripts by background.js (classic script, shared globals).

const FB_FLOW_PATTERNS = [
  'https://flow.google.com/*',
  'https://labs.google/fx/tools/flow*',
  'https://labs.google/fx/*/tools/flow*',
];
const FB_MUSIC_PATTERNS = ['https://www.flowmusic.app/*'];

// tabId -> number of jobs currently using that tab.
const fbTabUse = new Map();
// Jobs that drive the Flow UI (video_ui_call) without a known tab id: while
// any runs, no Flow tab may be navigated or closed.
let fbUiJobs = 0;

function fbTabBusy(tabId) {
  return fbUiJobs > 0 || (fbTabUse.get(tabId) || 0) > 0;
}

/** Mark `tabId` as used by the job `holder` (the agent message). Released by
 *  fbReleaseJob(holder) when the job ends, whatever path it returns by. */
function fbHoldTab(holder, tabId) {
  if (tabId == null) return;
  if (holder) {
    if (holder.__fbTab === tabId) return;
    if (holder.__fbTab != null) fbReleaseJob(holder);
    holder.__fbTab = tabId;
  }
  fbTabUse.set(tabId, (fbTabUse.get(tabId) || 0) + 1);
}

function fbReleaseJob(holder) {
  if (!holder || holder.__fbTab == null) return;
  const id = holder.__fbTab;
  holder.__fbTab = null;
  const n = (fbTabUse.get(id) || 0) - 1;
  if (n > 0) fbTabUse.set(id, n); else fbTabUse.delete(id);
}

/** Run an agent job; whatever tab it held is released afterwards. */
async function fbRunJob(msg, fn, ui) {
  if (ui) fbUiJobs++;
  try {
    return await fn();
  } finally {
    if (ui) fbUiJobs = Math.max(0, fbUiJobs - 1);
    fbReleaseJob(msg);
  }
}

// FIFO lock: tab choice / navigation / opening happen one at a time.
let fbLock = Promise.resolve();
function fbSerial(fn) {
  const run = fbLock.then(fn, fn);
  fbLock = run.catch(() => {});
  return run;
}

function fbSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function fbPath(url) {
  try { return new URL(url).pathname; } catch (e) { return ''; }
}

/** Which tab to keep: running a job > active > on a project page > newest. */
function fbRank(tabs) {
  const score = (t) => (fbTabBusy(t.id) && fbTabUse.has(t.id) ? 8 : 0)
    + (t.active ? 4 : 0)
    + (fbPath(t.url || t.pendingUrl).startsWith('/project/') ? 2 : 0)
    + (t.discarded ? 0 : 1);
  return tabs.slice().sort((a, b) => (score(b) - score(a))
    || ((b.lastAccessed || 0) - (a.lastAccessed || 0)) || (a.id - b.id));
}

function fbPickFlowTab(tabs) { return fbRank(tabs)[0] || null; }

/** Wait until the tab finished loading (optionally on `path`). */
async function fbWaitLoaded(tabId, path, timeoutMs = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return null;
    if (t.status === 'complete' && !t.pendingUrl && (!path || fbPath(t.url) === path)) return t;
    await fbSleep(400);
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

/** A discarded / crashed / never-loaded tab is reloaded in place. */
async function fbReviveTab(tab) {
  if (!tab) return null;
  if (!tab.discarded && tab.status !== 'unloaded') return tab;
  try {
    await chrome.tabs.reload(tab.id);
    return (await fbWaitLoaded(tab.id, null, 30000)) || null;
  } catch (e) {
    return null;
  }
}

async function fbWaitIdle(tabId, timeoutMs = 15 * 60000) {
  const t0 = Date.now();
  while (fbTabBusy(tabId) && Date.now() - t0 < timeoutMs) await fbSleep(500);
}

// Single-flight open, so two callers racing never create two tabs.
let fbOpening = null;
function fbOpenOnce(open) {
  if (!fbOpening) fbOpening = Promise.resolve().then(open).finally(() => { fbOpening = null; });
  return fbOpening;
}

/** The one Flow tab of this profile, opened (once) when there is none. */
async function fbGetFlowTab(openUrl) {
  const tabs = await chrome.tabs.query({ url: FB_FLOW_PATTERNS });
  const tab = fbPickFlowTab(tabs);
  if (tab) return (await fbReviveTab(tab)) || tab;
  return fbOpenOnce(() => openFlowTabResilient(false, openUrl || FLOW_URL));
}

/** The Flow tab, showing project `projectId`, held for `holder`'s job.
 *  Reuses (navigates) the existing tab instead of opening one per project. */
function fbProjectTab(projectId, holder) {
  const projectUrl = 'https://flow.google.com/project/' + encodeURIComponent(projectId);
  const want = fbPath(projectUrl);
  return fbSerial(async () => {
    const tabs = await chrome.tabs.query({ url: FB_FLOW_PATTERNS });
    // Already on this project: jobs of the same project share the tab.
    const same = fbRank(tabs.filter((t) => fbPath(t.url) === want))[0];
    if (same) {
      const live = await fbReviveTab(same);
      if (live) { fbHoldTab(holder, live.id); return live; }
    }
    const main = fbPickFlowTab(tabs);
    if (main) {
      // Never pull the page from under another project's running job.
      await fbWaitIdle(main.id);
      try {
        await chrome.tabs.update(main.id, { url: projectUrl });
        const loaded = await fbWaitLoaded(main.id, want);
        if (loaded) { fbHoldTab(holder, loaded.id); return loaded; }
      } catch (e) {
        console.warn('[Flowboard] could not reuse Flow tab, opening one:', e && e.message);
      }
    }
    const created = await fbOpenOnce(() => openFlowTabResilient(false, projectUrl));
    if (created) fbHoldTab(holder, created.id);
    return created;
  });
}

/** Close duplicate tabs of one kind, keeping one. Tabs with a running job or
 *  active in their window are never closed. Returns the number closed. */
async function fbDedupe(patterns) {
  const tabs = await chrome.tabs.query({ url: patterns });
  if (tabs.length < 2) return 0;
  const [keep, ...rest] = fbRank(tabs);
  const close = rest.filter((t) => !t.active && !fbTabBusy(t.id) && t.id !== keep.id);
  if (!close.length) return 0;
  await chrome.tabs.remove(close.map((t) => t.id)).catch(() => {});
  console.log('[Flowboard] closed ' + close.length + ' duplicate tab(s), kept ' + keep.id);
  return close.length;
}

let fbLastDedupe = 0;
async function fbDedupeAll(force) {
  if (!force && Date.now() - fbLastDedupe < 3 * 60000) return;
  fbLastDedupe = Date.now();
  try {
    await fbSerial(async () => {
      if (fbUiJobs > 0) return; // video UI job in flight: leave tabs alone
      await fbDedupe(FB_FLOW_PATTERNS);
      if (!fbMusicBusy) await fbDedupe(FB_MUSIC_PATTERNS);
    });
  } catch (e) {
    console.warn('[Flowboard] dedupe failed:', e && e.message);
  }
}

// Flow Music jobs in flight (their tab must not be closed by dedupe).
let fbMusicBusy = 0;
