/**
 * Flowboard Bridge — Chrome Extension Background Service Worker
 *
 * Connects to local Python agent via WebSocket (agent runs WS server).
 * Captures Bearer token and proxies API calls through the browser context.
 */

// Local app by default. For a Flowboard server (e.g. https://flow.example.com)
// the popup stores serverUrl + the pairing code from the "Tài khoản Flow" page.
importScripts('tab-guard.js'); // one Flow tab + one Flow Music tab per profile
importScripts('music-api.js'); // Flow Music: flowMusicCall / handleMusicCall
importScripts('cdp-input.js', 'video-ui.js'); // Flow Video via tab: FB_CDP / handleVideoUiCall

const LOCAL_WS_URL       = 'ws://127.0.0.1:9223';
const LOCAL_CALLBACK_URL = 'http://127.0.0.1:8101/api/ext/callback';
let AGENT_WS_URL  = LOCAL_WS_URL;
let CALLBACK_URL  = LOCAL_CALLBACK_URL;
let bridgeConfig  = { serverUrl: '', pairToken: '' };
// Default server for a fresh install; the popup pre-fills it until the user
// saves something (an empty saved value still means "app on this machine").
const DEFAULT_SERVER_URL = 'https://flowboard.flowytb.app';
let bridgeConfigSaved = false;

function normalizeServerUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try {
    const url = new URL(u);
    return url.origin;
  } catch (e) {
    return '';
  }
}

function applyBridgeConfig(cfg) {
  bridgeConfig = { serverUrl: normalizeServerUrl(cfg && cfg.serverUrl), pairToken: String((cfg && cfg.pairToken) || '').trim() };
  if (bridgeConfig.serverUrl) {
    AGENT_WS_URL = bridgeConfig.serverUrl.replace(/^http/i, 'ws') + '/ws/bridge';
    CALLBACK_URL = bridgeConfig.serverUrl + '/api/ext/callback';
  } else {
    AGENT_WS_URL = LOCAL_WS_URL;
    CALLBACK_URL = LOCAL_CALLBACK_URL;
  }
}

const bridgeConfigReady = chrome.storage.local.get(['serverUrl', 'pairToken'])
  .then((cfg) => { bridgeConfigSaved = !!cfg && 'serverUrl' in cfg; applyBridgeConfig(cfg); })
  .catch(() => applyBridgeConfig({}));

let ws               = null;
let flowKey          = null;
let callbackSecret   = null; // Auth secret received from agent on WS connect
let state            = 'off'; // off | idle | running
let manualDisconnect = false;
let reconnectAttempts = 0;
let reconnectAt = 0;
let bridgeInstanceId = null;
let bridgeAccepted = false;
let bridgeInstancePromise = null;
function getBridgeInstanceId() {
  if (!bridgeInstancePromise) bridgeInstancePromise = (async () => {
    const data = await chrome.storage.local.get('bridgeInstanceId');
    bridgeInstanceId = data.bridgeInstanceId || crypto.randomUUID();
    await chrome.storage.local.set({ bridgeInstanceId });
    return bridgeInstanceId;
  })().catch(error => { bridgeInstancePromise = null; throw error; });
  return bridgeInstancePromise;
}
let metrics = {
  tokenCapturedAt: null,
  requestCount:    0,
  successCount:    0,
  failedCount:     0,
  lastError:       null,
};

// Every URL shape a live Google Flow app tab can have. Flow moved off
// labs.google onto its own flow.google.com domain in 2026 — a signed-in
// visit to labs.google/fx/tools/flow now redirects there, which is what
// silently broke captcha solving (the redirected tab stopped matching
// this list, so every generate ended in CAPTCHA_FAILED: NO_FLOW_TAB).
// Both domains stay listed: labs.google still serves the tool page (and
// still loads reCAPTCHA Enterprise) and is the safe fallback.
const flowUrls = [
  'https://flow.google.com/*',
  'https://labs.google/fx/tools/flow*',
  'https://labs.google/fx/*/tools/flow*',
];

// ─── URL → Log Type Classifier ─────────────────────────────

function classifyUrl(url) {
  if (url.includes('batchGenerateImages'))     return 'GEN_IMG';
  if (url.includes('batchAsyncGenerateVideo')) return 'GEN_VID';
  if (url.includes('batchCheckAsync'))         return 'POLL';
  return 'API';
}

// ─── Request Log (last 50 entries) ─────────────────────────

let requestLog = [];

function addRequestLog(entry) {
  requestLog.unshift(entry);
  if (requestLog.length > 50) requestLog.pop();
  broadcastRequestLog();
}

function updateRequestLog(id, updates) {
  const entry = requestLog.find((e) => e.id === id);
  if (entry) Object.assign(entry, updates);
  broadcastRequestLog();
}

function broadcastRequestLog() {
  chrome.runtime.sendMessage({ type: 'REQUEST_LOG_UPDATE', log: requestLog }).catch(() => {});
}

// ─── Startup ────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

chrome.alarms.onAlarm.addListener((alarm) => {
  // The server address is read from storage asynchronously; wait for it so a
  // woken worker never dials the local default by mistake.
  if (alarm.name === 'reconnect') bridgeConfigReady.then(() => connectToAgent());
  if (alarm.name === 'keepAlive') { bridgeConfigReady.then(() => keepAlive()); fbDedupeAll(false); }
});

async function init() {
  // Note: deliberately not restoring `userInfo` from storage. We used
  // to persist it here, but Google profile fields (name + email) are
  // PII and chrome.storage.local is plaintext + readable by other
  // extensions on the profile that hold the `storage` permission.
  // The agent replays user_info on every WS reconnect anyway via
  // fetchAndPushUserInfo(token), so persistence buys nothing.
  const data = await chrome.storage.local.get(['flowKey', 'metrics']);
  await bridgeConfigReady;
  await getBridgeInstanceId();
  if (data.flowKey)        flowKey        = data.flowKey;
  if (data.metrics)        Object.assign(metrics, data.metrics);
  connectToAgent();
  chrome.alarms.create('keepAlive', { periodInMinutes: 0.4 });
  // Close duplicate Flow / Flow Music tabs left by older versions.
  fbDedupeAll(true);
}

// ─── Token Capture ──────────────────────────────────────────

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    if (!details?.requestHeaders?.length) return;
    const authHeader = details.requestHeaders.find(
      (h) => h.name?.toLowerCase() === 'authorization',
    );
    const value = authHeader?.value || '';
    if (!value.startsWith('Bearer ya29.')) return;

    const token = value.replace(/^Bearer\s+/i, '').trim();
    if (!token) return;

    // Always update — even if same token string, refresh the timestamp
    const tokenChanged = flowKey !== token;
    flowKey = token;
    metrics.tokenCapturedAt = Date.now();
    chrome.storage.local.set({ flowKey, metrics });

    // Only emit on the WS when the token actually rotated. The listener
    // fires on EVERY outbound aisandbox-pa request — and the agent's
    // own poll loops generate dozens per minute. Re-sending the same
    // string each time pushed the agent into an effective infinite
    // /v1/credits refresh loop (one credits GET per poll). The agent
    // side has a defensive dedupe too, but quiet at the source first.
    if (tokenChanged) {
      console.log('[Flowboard] Bearer token captured');
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'token_captured', flowKey }));
      }
      // Resolve the user's identity (email/name/picture) once per token —
      // saves the popup + AccountPanel from showing "Connected via
      // extension" placeholders. The token already has the userinfo.email
      // + userinfo.profile scopes Flow needs anyway, so this is a free
      // call. Errors are non-fatal and silent.
      fetchAndPushUserInfo(token);
    }
  },
  { urls: ['https://aisandbox-pa.googleapis.com/*', 'https://labs.google/*', 'https://flow.google.com/*'] },
  ['requestHeaders', 'extraHeaders'],
);

let cachedUserInfo = null;

async function fetchAndPushUserInfo(token) {
  try {
    const resp = await fetch(
      'https://www.googleapis.com/oauth2/v2/userinfo',
      { headers: { authorization: `Bearer ${token}` } },
    );
    if (!resp.ok) {
      console.warn('[Flowboard] userinfo fetch returned', resp.status);
      return;
    }
    const info = await resp.json();
    // In-memory only — DO NOT persist to chrome.storage.local. PII
    // there is plaintext on disk and readable by other extensions
    // with the `storage` permission. Lifetime = service-worker
    // lifetime; rebuilt on next token rotation if the SW recycles.
    cachedUserInfo = info;
    console.log('[Flowboard] userinfo captured for', info?.email || '<no email>');
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'user_info', userInfo: info }));
    }
  } catch (e) {
    console.warn('[Flowboard] userinfo fetch failed:', e?.message || e);
  }
}

// ─── WebSocket to Agent ─────────────────────────────────────

function connectToAgent(force = false) {
  if (manualDisconnect) return;
  if (!force && Date.now() < reconnectAt) return;
  if (ws?.readyState === WebSocket.CONNECTING) return;
  if (ws?.readyState === WebSocket.OPEN) return;

  try {
    ws = new WebSocket(AGENT_WS_URL);
  } catch (e) {
    metrics.lastError = AGENT_WS_URL.startsWith('ws://127.0.0.1')
      ? 'Không kết nối được app local. Hãy mở MO-APP.bat (cổng 9223).'
      : 'Không kết nối được server Flowboard ' + AGENT_WS_URL;
    setState('off');
    scheduleReconnect();
    return;
  }

  ws.onopen = async () => {
    // The agent must choose this profile before receiving identity or jobs.
    bridgeAccepted = false;
    callbackSecret = null;
    const socket = ws;
    try {
      // A suspended MV3 worker may wake on an alarm, without onStartup/init.
      const instanceId = await getBridgeInstanceId();
      if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
      const hello = { type: 'bridge_hello', protocol: 2,
        instanceId, version: chrome.runtime.getManifest().version };
      if (typeof bridgeConfig !== 'undefined' && bridgeConfig.pairToken) hello.pairToken = bridgeConfig.pairToken;
      socket.send(JSON.stringify(hello));
    } catch (error) {
      metrics.lastError = 'Không đọc được mã profile extension. Hãy reload extension.';
      socket.close();
    }
    setState('off');
  };

  const announceAcceptedProfile = async () => {
    console.log('[Flowboard] Profile accepted by agent');
    reconnectAttempts = 0;
    reconnectAt = 0;
    if (metrics.lastError === 'WS_ERROR' || metrics.lastError?.includes('app local')) {
      metrics.lastError = null;
      chrome.storage.local.set({ metrics });
    }
    chrome.alarms.clear('reconnect');
    setState('idle');
    await pushIdentityFromFlowTab(true);
    if (ws?.readyState !== WebSocket.OPEN) return;

    const tokenAge = flowKey && metrics.tokenCapturedAt
      ? Date.now() - metrics.tokenCapturedAt
      : null;

    ws.send(JSON.stringify({
      type: 'extension_ready',
      flowKeyPresent: !!flowKey,
      tokenAge,
    }));

    // Resend token immediately so agent can start without waiting for a capture
    if (flowKey) {
      ws.send(JSON.stringify({ type: 'token_captured', flowKey }));
    }
    // Replay cached userinfo so the agent's AccountPanel populates on
    // reconnect without waiting for the next token rotation. If we
    // never resolved one yet but a token IS present, kick off a fetch.
    if (cachedUserInfo) {
      ws.send(JSON.stringify({ type: 'user_info', userInfo: cachedUserInfo }));
    } else if (flowKey) {
      fetchAndPushUserInfo(flowKey);
    }
  };

  const thisSocket = ws;
  ws.onmessage = async ({ data }) => {
    if (ws !== thisSocket) return;
    try {
      const msg = JSON.parse(data);

      if (msg.type === 'bridge_rejected') {
        bridgeAccepted = false;
        callbackSecret = null;
        metrics.lastError = msg.error === 'PAIRING_REQUIRED'
          ? 'Server cần mã ghép nối. Vào Flowboard > Tài khoản Flow > Kết nối Chrome, lấy mã rồi dán vào ô Mã ghép nối ở đây.'
          : msg.error === 'ANOTHER_PROFILE_SELECTED'
            ? 'App đang dùng profile Chrome khác. Muốn đổi profile: Disconnect profile cũ, khởi động lại agent rồi Reconnect ở đây.'
            : 'Cần cập nhật Flowboard Bridge trong profile Chrome này lên bản mới.';
        chrome.storage.local.set({ metrics });
        setState('off');
      } else if (msg.type === 'callback_secret') {
        callbackSecret = msg.secret;
        bridgeAccepted = true;
        metrics.lastError = null;
        console.log('[Flowboard] Received callback secret');
        await announceAcceptedProfile();
      } else if (msg.type === 'pong') {
        // keepalive response — no-op
      } else if (msg.type === 'logout') {
        // Agent's /api/auth/logout invoked — drop in-memory identity
        // so the next reconnect picks up fresh credentials. Don't
        // touch chrome.storage (we don't persist identity there
        // anyway, but be explicit). The WS stays open; agent will
        // re-greet when the user logs back in.
        console.log('[Flowboard] logout requested by agent');
        cachedUserInfo = null;
        flowKey = null;
      } else if (msg.type === 'please_resend_userinfo') {
        if (await pushIdentityFromFlowTab(true)) return;
        // No Bearer token means the userinfo endpoint is unreachable; the Flow
        // page still knows who is signed in.
        if (!flowKey) { pushIdentityFromFlowTab(true); return; }
        // Agent's /api/auth/scan asks us to re-fetch userinfo when
        // its own cache is empty (e.g. agent restarted, or user
        // clicked "Scan extension" before WS finished its first
        // round-trip). If we have a cached profile, replay it
        // immediately; otherwise refetch from Google's userinfo
        // endpoint with whatever Bearer token we currently hold.
        if (cachedUserInfo) {
          ws.send(JSON.stringify({ type: 'user_info', userInfo: cachedUserInfo }));
        } else if (flowKey) {
          fetchAndPushUserInfo(flowKey);
        } else {
          console.log('[Flowboard] please_resend_userinfo: no token captured yet');
        }
      } else if (msg.method === 'api_request') {
        await fbRunJob(msg, () => handleApiRequest(msg));
      } else if (msg.method === 'music_call') {
        fbMusicBusy++;
        try { await handleMusicCall(msg, sendToAgent); } finally { fbMusicBusy--; }
      } else if (msg.method === 'video_ui_call') {
        await fbRunJob(msg, () => handleVideoUiCall(msg, sendToAgent), true);
      } else if (msg.method === 'trpc_request') {
        await fbRunJob(msg, () => handleTrpcRequest(msg));
      } else if (msg.method === 'reload_extension') {
        // Lets the server pick up a freshly copied unpacked build without
        // anyone clicking Reload on chrome://extensions.
        sendToAgent({ id: msg.id, status: 200, data: { ok: true, version: chrome.runtime.getManifest().version } });
        setTimeout(() => chrome.runtime.reload(), 300);
      } else if (msg.method === 'get_status') {
        sendToAgent({
          id: msg.id,
          result: {
            state,
            flowKeyPresent: !!flowKey,
            manualDisconnect,
            tokenAge: metrics.tokenCapturedAt ? Date.now() - metrics.tokenCapturedAt : null,
            metrics,
          },
        });
      }
    } catch (e) {
      console.error('[Flowboard] Message error:', e);
    }
  };

  ws.onclose = () => {
    // A socket replaced by SET_SERVER closes late: it must not mark the new,
    // already-accepted socket offline or schedule a second reconnect.
    if (ws !== thisSocket) return;
    bridgeAccepted = false;
    callbackSecret = null;
    setState('off');
    if (!manualDisconnect) scheduleReconnect();
  };

  ws.onerror = () => {
    if (ws !== thisSocket) return;
    // Chrome reports the transport failure itself; don't duplicate it with
    // an opaque Event object in the extension error list.
    metrics.lastError = (typeof bridgeConfig !== 'undefined' && bridgeConfig.serverUrl)
      ? 'Không kết nối được server Flowboard ' + bridgeConfig.serverUrl + ' (kiểm tra mã ghép nối / mạng).'
      : 'Không kết nối được app local. Hãy mở MO-APP.bat (cổng 9223).';
    chrome.storage.local.set({ metrics });
    setState('off');
  };
}

function scheduleReconnect() {
  if (manualDisconnect) return;
  // Fast retry (2s, 4s, 8s, then every 15s): a restarted local agent is back
  // within seconds, and every second waiting here stalls the whole job queue.
  const delayMs = Math.min(2000 * 2 ** Math.min(reconnectAttempts++, 3), 15000);
  reconnectAt = Date.now() + delayMs;
  chrome.alarms.create('reconnect', { when: reconnectAt });
}

function keepAlive() {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'ping' }));
  } else {
    connectToAgent();
  }
}

// ─── Send to Agent ──────────────────────────────────────────

/**
 * Route a message to the agent.
 * Responses (msg.id present) go via HTTP callback — immune to WS drops.
 * Falls back to WS on HTTP failure. Non-response messages use WS directly.
 */
function sendToAgent(msg) {
  if (!bridgeAccepted) return;
  if (msg.id) {
    fetch(CALLBACK_URL, {
      method:  'POST',
      headers: {
        'Content-Type':      'application/json',
        'X-Callback-Secret': callbackSecret || '',
      },
      body: JSON.stringify(msg),
    }).catch(() => {
      // HTTP failed — fall back to WS
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    });
    return;
  }
  // Non-response messages (ping, status, token_captured)
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

// ─── API Request Proxy ──────────────────────────────────────

async function handleApiRequest(msg) {
  const { id, params } = msg;
  const { url, method, headers, body, captchaAction } = params || {};

  // Image generation no longer exists on aisandbox-pa. Route it to the boq
  // shim before the bearer-token gate below — that token is never issued
  // any more, so the old path can only fail with NO_FLOW_KEY.
  if (typeof url === 'string' && url.indexOf(':batchGenerateImages') !== -1) {
    return handleBatchGenerateImagesViaBoq(msg);
  }
  if (typeof url === 'string' && url.indexOf('/v1/flow/uploadImage') !== -1) {
    return handleUploadImageViaBoq(msg);
  }
  if (typeof url === 'string' && url.indexOf('/v1/flow/upsampleImage') !== -1) {
    return handleUpsampleImageViaBoq(msg);
  }
  if (typeof url === 'string' && url.indexOf('/v1/flow/boqRaw') !== -1) {
    return handleBoqRawViaBoq(msg);
  }

  if (!url || !url.startsWith('https://aisandbox-pa.googleapis.com/')) {
    sendToAgent({ id, status: 400, error: 'INVALID_URL' });
    return;
  }

  setState('running');
  const hasCaptcha = !!captchaAction;
  if (hasCaptcha) metrics.requestCount++;

  addRequestLog({
    id,
    type:   classifyUrl(url),
    time:   new Date().toISOString(),
    status: 'processing',
    url,
  });

  try {
    // Step 0: Fail fast if we have no bearer token. Avoids burning a reCAPTCHA
    // solve (rate-limited + single-use) only to discover later that we can't
    // send the request.
    if (!flowKey) {
      sendToAgent({ id, status: 503, error: 'NO_FLOW_KEY' });
      if (hasCaptcha) { metrics.failedCount++; metrics.lastError = 'NO_FLOW_KEY'; }
      chrome.storage.local.set({ metrics });
      updateRequestLog(id, { status: 'failed', error: 'NO_FLOW_KEY' });
      setState('idle');
      return;
    }

    // Step 1: Solve captcha if needed
    let captchaToken = null;
    if (captchaAction) {
      const captchaResult = await solveCaptcha(id, captchaAction);
      captchaToken = captchaResult?.token || null;
      if (!captchaToken) {
        const err = captchaResult?.error || 'CAPTCHA_FAILED';
        console.error(`[Flowboard] Captcha failed for ${captchaAction}: ${err}`);
        sendToAgent({ id, status: 403, error: `CAPTCHA_FAILED: ${err}` });
        if (hasCaptcha) { metrics.failedCount++; metrics.lastError = `CAPTCHA_FAILED: ${err}`; }
        chrome.storage.local.set({ metrics });
        updateRequestLog(id, { status: 'failed', error: `CAPTCHA_FAILED: ${err}` });
        setState('idle');
        return;
      }
    }

    // Step 2: Inject captcha token into body clone if present
    let finalBody = body;
    if (captchaToken && finalBody) {
      finalBody = JSON.parse(JSON.stringify(finalBody)); // deep clone
      if (finalBody.clientContext?.recaptchaContext) {
        finalBody.clientContext.recaptchaContext.token = captchaToken;
      }
      if (finalBody.requests && Array.isArray(finalBody.requests)) {
        for (const req of finalBody.requests) {
          if (req.clientContext?.recaptchaContext) {
            req.clientContext.recaptchaContext.token = captchaToken;
          }
        }
      }
    }

    const fetchHeaders = { ...(headers || {}), authorization: `Bearer ${flowKey}` };

    const response = await fetch(url, {
      method:      method || 'POST',
      headers:     fetchHeaders,
      credentials: 'include',
      body:        method === 'GET' ? undefined : JSON.stringify(finalBody),
    });

    const responseText = await response.text();
    let responseData;
    try {
      responseData = JSON.parse(responseText);
    } catch {
      responseData = responseText;
    }

    sendToAgent({ id, status: response.status, data: responseData });

    if (response.ok) {
      if (hasCaptcha) { metrics.successCount++; metrics.lastError = null; }
      updateRequestLog(id, { status: 'success', httpStatus: response.status });
    } else {
      if (hasCaptcha) { metrics.failedCount++; metrics.lastError = `API_${response.status}`; }
      updateRequestLog(id, { status: 'failed', httpStatus: response.status, error: `API_${response.status}` });
    }
  } catch (e) {
    sendToAgent({ id, status: 500, error: e.message || 'API_REQUEST_FAILED' });
    if (hasCaptcha) { metrics.failedCount++; metrics.lastError = e.message || 'API_REQUEST_FAILED'; }
    updateRequestLog(id, { status: 'failed', error: e.message || 'API_REQUEST_FAILED' });
  }

  chrome.storage.local.set({ metrics });
  setState('idle');
}

// ─── Token Refresh (minimal) ────────────────────────────────

let _openingFlowTab = false;

const FLOW_URL = 'https://labs.google/fx/tools/flow';

/**
 * Open a Flow tab even when Chrome has zero windows. `chrome.tabs.create`
 * throws "No current window" in that state because it needs a window
 * context to attach to; `chrome.windows.create` spawns a fresh window
 * and tab in one call. Falls back through both paths so we recover from
 * "all-windows-closed but service-worker-still-alive" silently.
 */
async function openFlowTabResilient(active = false, url = FLOW_URL) {
  try {
    return await chrome.tabs.create({ url, active });
  } catch (e) {
    const msg = e?.message || '';
    if (!msg.includes('No current window')) throw e;
    console.log('[Flowboard] No Chrome window — spawning a fresh one for Flow');
    const win = await chrome.windows.create({
      url,
      focused: false,
      state: 'minimized',
    });
    return win.tabs?.[0] ?? null;
  }
}

async function captureTokenFromFlowTab() {
  const tabs = await chrome.tabs.query({ url: flowUrls });

  if (!tabs.length) {
    if (_openingFlowTab) return;
    _openingFlowTab = true;
    try {
      console.log('[Flowboard] No Flow tab — opening in background');
      await fbOpenOnce(() => openFlowTabResilient(false));
    } catch (e) {
      console.error('[Flowboard] Failed to open Flow tab:', e);
    } finally {
      _openingFlowTab = false;
    }
    return;
  }

  try {
    // Trigger a credentialed request so the page re-issues an Authorization header
    await chrome.scripting.executeScript({
      target: { tabId: tabs[0].id },
      // Re-fetch whatever the tab is already showing — the path differs
      // between flow.google.com and labs.google/fx/tools/flow.
      func:   () => fetch(location.href, { credentials: 'include' }),
    });
    console.log('[Flowboard] Token refresh triggered on Flow tab');
  } catch (e) {
    console.error('[Flowboard] Token refresh failed:', e);
  }
}

// ─── reCAPTCHA Solving ──────────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function requestCaptchaFromTab(tabId, requestId, pageAction) {
  try {
    return await chrome.tabs.sendMessage(tabId, {
      type: 'GET_CAPTCHA',
      requestId,
      pageAction,
    });
  } catch (error) {
    const msg = error?.message || '';
    const shouldInject =
      msg.includes('Receiving end does not exist') ||
      msg.includes('Could not establish connection');
    if (!shouldInject) throw error;

    // Inject content script and retry. Both the inject + re-send can
    // throw "No current window" / "No tab with id" if the tab dies in
    // between (Chrome aggressively discards background tabs). Surface
    // those verbatim so solveCaptcha's loop can move to the next
    // candidate instead of bubbling a confusing message to the user.
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
    await sleep(200);
    return await chrome.tabs.sendMessage(tabId, {
      type: 'GET_CAPTCHA',
      requestId,
      pageAction,
    });
  }
}

/** Try to wake a discarded Flow tab so `sendMessage` can reach it.
 *  Chrome auto-discards backgrounded tabs to save memory; the tab still
 *  shows up in `chrome.tabs.query` but cross-context calls fail with
 *  "No current window" / "No tab with id". A reload re-hydrates it. */
async function reviveTabIfNeeded(tab) {
  if (!tab?.discarded) return tab;
  try {
    await chrome.tabs.reload(tab.id);
    await sleep(2500);
    const fresh = await chrome.tabs.get(tab.id);
    return fresh;
  } catch {
    return null;
  }
}

async function solveCaptcha(requestId, captchaAction) {
  const tabs = await chrome.tabs.query({ url: flowUrls });

  // No Flow tab at all — spawn one (handles "no Chrome window" via the
  // resilient helper).
  if (!tabs.length) {
    try {
      await fbOpenOnce(() => openFlowTabResilient(false));
      await sleep(3000);
    } catch (e) {
      return { error: e.message || 'NO_FLOW_TAB' };
    }
  }

  // Try each Flow tab in turn — gracefully skip dead/discarded ones
  // instead of bubbling "No current window" up to the user. Re-query
  // because we might have just spawned a new one above.
  const candidates = await chrome.tabs.query({ url: flowUrls });
  const errors = [];
  for (const tab of candidates) {
    const live = await reviveTabIfNeeded(tab);
    if (!live) continue;
    try {
      const resp = await Promise.race([
        requestCaptchaFromTab(live.id, requestId, captchaAction),
        new Promise((_, rej) => setTimeout(() => rej(new Error('CAPTCHA_TIMEOUT')), 30000)),
      ]);
      if (resp?.token) return resp;
      // Soft failure — this tab answered, but couldn't produce a token
      // (page still booting, or a Flow surface that doesn't load
      // reCAPTCHA Enterprise at all). Keep the reason and try the next
      // candidate rather than failing the whole generation on it.
      errors.push(resp?.error || 'EMPTY_CAPTCHA_RESPONSE');
      continue;
    } catch (e) {
      const msg = e?.message || '';
      errors.push(msg);
      // Tab evaporated mid-call (window closed, tab discarded again,
      // or page navigated away). Move on to the next candidate.
      if (
        msg.includes('No current window') ||
        msg.includes('No tab with id') ||
        msg.includes('Receiving end does not exist')
      ) {
        continue;
      }
      return { error: msg };
    }
  }

  // All candidates failed — last-ditch: spawn a fresh Flow tab and try
  // it once. This handles the case where every existing Flow tab was
  // in a closed window we couldn't recover from.
  // Owner 11/12: reload the existing Flow tab instead of opening another one.
  try {
    const existing = fbPickFlowTab(await chrome.tabs.query({ url: flowUrls }));
    if (existing && !fbTabBusy(existing.id)) {
      await chrome.tabs.reload(existing.id).catch(() => {});
      await fbWaitLoaded(existing.id, null, 30000);
    } else if (!existing) {
      await fbOpenOnce(() => openFlowTabResilient(false));
    }
    await sleep(3000);
    const fresh = await chrome.tabs.query({ url: flowUrls });
    const target = fbPickFlowTab(fresh.filter((t) => !t.discarded)) || fresh[0];
    if (!target) return { error: 'NO_FLOW_TAB' };
    const resp = await Promise.race([
      requestCaptchaFromTab(target.id, requestId, captchaAction),
      new Promise((_, rej) => setTimeout(() => rej(new Error('CAPTCHA_TIMEOUT')), 30000)),
    ]);
    if (resp?.token) return resp;
    return { error: resp?.error || errors[0] || 'NO_FLOW_TAB' };
  } catch (e) {
    const msg = e?.message || (errors[0] ?? 'NO_FLOW_TAB');
    return { error: msg };
  }
}

// ─── Self-healing payload template ──────────────────────────────────────
//
// The shim builds boq payloads from hard-coded slot positions (seed at 3,
// INPUTS at 2, captcha at […,[token,1]]). Google reshuffles those without
// notice, and a shifted slot is the most common way this breaks.
//
// So: rather than hard-code, LEARN. Watch the Flow app make one successful
// generate of its own, then locate our known values inside the payload it
// sent — the prompt text, the project id, the captcha token, the seed, the
// reference media ids. Where each value sits IS the template. Future requests
// clone the captured skeleton and write our values into those same paths, so
// an inserted slot, a renamed rpcid or a new constant field all come along for
// free.
//
// What this cannot learn: a field that must vary per request by a rule we
// can't see, or a change of auth scheme. Those still need a human.
//
// Nothing secret is persisted: once the paths are known, every located value
// is blanked out of the stored skeleton — captcha token, project id and the
// user's prompt included.

const BOQ_UUID_UPPER_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

/** Every index path at which `value` occurs (strict equality). */
function boqFindPaths(tree, value, path, out) {
  path = path || [];
  out = out || [];
  if (Array.isArray(tree)) {
    for (let i = 0; i < tree.length; i++) boqFindPaths(tree[i], value, path.concat(i), out);
    return out;
  }
  if (tree === value) out.push(path.slice());
  return out;
}

/** Every path holding a string that satisfies `pred`. */
function boqFindPathsBy(tree, pred, path, out) {
  path = path || [];
  out = out || [];
  if (Array.isArray(tree)) {
    for (let i = 0; i < tree.length; i++) boqFindPathsBy(tree[i], pred, path.concat(i), out);
    return out;
  }
  if (typeof tree === 'string' && pred(tree)) out.push(path.slice());
  return out;
}

function boqGetAt(tree, path) {
  let n = tree;
  for (let i = 0; i < path.length; i++) {
    if (!Array.isArray(n)) return undefined;
    n = n[path[i]];
  }
  return n;
}

function boqSetAt(tree, path, value) {
  if (!path || !path.length) return false;
  let n = tree;
  for (let i = 0; i < path.length - 1; i++) {
    if (!Array.isArray(n)) return false;
    n = n[path[i]];
  }
  if (!Array.isArray(n)) return false;
  n[path[path.length - 1]] = value;
  return true;
}

function boqClone(x) { return JSON.parse(JSON.stringify(x)); }

/**
 * Derive a template from one observed request.
 *
 * `sample` = { rpcId, bl, endpoint, inner, values } where `values` holds the
 * actual strings/numbers that request used. Returns `{ template }` or
 * `{ error }` — a missing anchor means the payload no longer looks like
 * anything we understand, and guessing would be worse than failing.
 */
function boqLearnTemplate(sample) {
  const inner = sample.inner;
  const v = sample.values || {};
  if (!Array.isArray(inner)) return { error: 'INNER_NOT_ARRAY' };

  const paths = {};

  const promptPaths = boqFindPaths(inner, v.prompt);
  if (!promptPaths.length) return { error: 'PROMPT_NOT_FOUND' };
  paths.prompt = promptPaths[0];

  paths.project = boqFindPaths(inner, v.projectId);
  if (!paths.project.length) return { error: 'PROJECT_NOT_FOUND' };

  paths.token = boqFindPaths(inner, v.token);
  if (!paths.token.length) return { error: 'TOKEN_NOT_FOUND' };

  const seedPaths = boqFindPaths(inner, v.seed);
  if (!seedPaths.length) return { error: 'SEED_NOT_FOUND' };
  paths.seed = seedPaths[0];

  // Reference images, when the observed call had any. The id sits inside a
  // per-input entry; the entry's parent is the container we rewrite.
  paths.inputs = null;
  paths.inputEntry = null;
  paths.inputIdIndex = 0;
  const firstMedia = (v.mediaIds && v.mediaIds.length) ? v.mediaIds[0] : null;
  if (firstMedia) {
    const mp = boqFindPaths(inner, firstMedia);
    if (!mp.length) return { error: 'MEDIA_NOT_FOUND' };
    const idPath = mp[0];
    if (idPath.length < 2) return { error: 'MEDIA_PATH_TOO_SHALLOW' };
    paths.inputIdIndex = idPath[idPath.length - 1];
    const entryPath = idPath.slice(0, -1);
    paths.inputs = entryPath.slice(0, -1);
    const entry = boqGetAt(inner, entryPath);
    if (!Array.isArray(entry)) return { error: 'MEDIA_ENTRY_NOT_ARRAY' };
    paths.inputEntry = boqClone(entry);
    paths.inputEntry[paths.inputIdIndex] = null;
  }

  // Client-generated UUIDs. The batch id is the one the response echoes; the
  // rest are per-item and get fresh values every request.
  const uuidPaths = boqFindPathsBy(inner, (x) => BOQ_UUID_UPPER_RE.test(x));
  paths.group = [];
  paths.uuids = [];
  for (const up of uuidPaths) {
    const val = boqGetAt(inner, up);
    if (v.groupId && val === v.groupId) paths.group.push(up);
    else paths.uuids.push(up);
  }

  // Blank every located value before this is persisted.
  const skeleton = boqClone(inner);
  boqSetAt(skeleton, paths.prompt, null);
  for (const p of paths.project) boqSetAt(skeleton, p, null);
  for (const p of paths.token) boqSetAt(skeleton, p, null);
  boqSetAt(skeleton, paths.seed, null);
  for (const p of paths.group) boqSetAt(skeleton, p, null);
  for (const p of paths.uuids) boqSetAt(skeleton, p, null);
  if (paths.inputs) boqSetAt(skeleton, paths.inputs, null);

  return {
    template: {
      rpcId: sample.rpcId,
      bl: sample.bl,
      endpoint: sample.endpoint,
      learnedAt: Date.now(),
      hadInputs: !!paths.inputs,
      paths,
      skeleton,
    },
  };
}

/** Rebuild a payload from a template. `values.uuids` is an optional queue of
 *  UUIDs to consume in path order — used by the verifier to reproduce the
 *  original byte-for-byte. */
function boqBuildFromTemplate(tpl, values) {
  const inner = boqClone(tpl.skeleton);
  const P = tpl.paths;
  const queue = values.uuids ? values.uuids.slice() : null;
  const nextUuid = () => (queue && queue.length ? queue.shift() : values.newUuid());

  boqSetAt(inner, P.prompt, values.prompt);
  for (const p of P.project) boqSetAt(inner, p, values.projectId);
  for (const p of P.token) boqSetAt(inner, p, values.token);
  boqSetAt(inner, P.seed, values.seed);
  for (const p of P.group) boqSetAt(inner, p, values.groupId);
  for (const p of P.uuids) boqSetAt(inner, p, nextUuid());

  if (P.inputs) {
    const ids = values.mediaIds || [];
    const entries = ids.map((id) => {
      const e = boqClone(P.inputEntry);
      e[P.inputIdIndex] = id;
      return e;
    });
    boqSetAt(inner, P.inputs, entries.length ? entries : null);
  }
  return inner;
}

/**
 * Round-trip check: rebuild the very request the template was learned from and
 * require an exact match. Costs nothing, spends no credits, and is the gate
 * that keeps a mislearned template from ever reaching Google.
 */
function boqVerifyTemplate(tpl, sample) {
  const v = sample.values || {};
  const originalUuids = (tpl.paths.uuids || []).map((p) => boqGetAt(sample.inner, p));
  let rebuilt;
  try {
    rebuilt = boqBuildFromTemplate(tpl, {
      prompt: v.prompt,
      projectId: v.projectId,
      token: v.token,
      seed: v.seed,
      groupId: v.groupId,
      mediaIds: v.mediaIds || [],
      uuids: originalUuids,
      newUuid: () => 'X',
    });
  } catch (e) {
    return { ok: false, reason: 'REBUILD_THREW: ' + ((e && e.message) || 'unknown') };
  }
  const a = JSON.stringify(rebuilt);
  const b = JSON.stringify(sample.inner);
  if (a !== b) return { ok: false, reason: 'ROUND_TRIP_MISMATCH' };
  return { ok: true };
}

/**
 * Pull the values out of a captured request so it can be learned from. The
 * captcha token is the long opaque string; the seed is the integer that is not
 * a timestamp-sized number; media ids are lowercase uuids that are not the
 * project id.
 */
function boqExtractSampleValues(inner, projectId) {
  const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  let token = null, prompt = null, seed = null, groupId = null;
  const mediaIds = [];

  const walk = (n, path) => {
    if (Array.isArray(n)) {
      for (let i = 0; i < n.length; i++) walk(n[i], path.concat(i));
      return;
    }
    if (typeof n === 'string') {
      if (n.length > 500) { if (!token || n.length > token.length) token = n; return; }
      if (LOWER_UUID.test(n)) { if (n !== projectId && mediaIds.indexOf(n) === -1) mediaIds.push(n); return; }
      if (BOQ_UUID_UPPER_RE.test(n)) return;
      if (n && n !== projectId && (prompt === null || n.length > prompt.length)) prompt = n;
      return;
    }
    if (typeof n === 'number' && n > 1000 && Number.isInteger(n)) {
      if (seed === null) seed = n;
    }
  };
  walk(inner, []);

  // Prefer ids that sit in a reference-input entry — [id, null, …, <type>] —
  // so an unrelated lowercase uuid Google adds to the payload (a workflow or
  // scene id, say) is never mistaken for the reference slot.
  if (mediaIds.length) {
    const shaped = [];
    const scan = (n) => {
      if (!Array.isArray(n)) return;
      if (n.length >= 2 && typeof n[0] === 'string' && LOWER_UUID.test(n[0]) && n[0] !== projectId
          && typeof n[n.length - 1] === 'number'
          && n.slice(1, -1).every((x) => x === null)) {
        if (shaped.indexOf(n[0]) === -1) shaped.push(n[0]);
        return;
      }
      for (let i = 0; i < n.length; i++) scan(n[i]);
    };
    scan(inner);
    if (shaped.length) {
      mediaIds.length = 0;
      for (const id of shaped) mediaIds.push(id);
    }
  }

  // The batch id is the uppercase uuid sitting outside the per-item block —
  // in every capture it is the last top-level element.
  const tail = inner[inner.length - 1];
  if (Array.isArray(tail) && typeof tail[0] === 'string' && BOQ_UUID_UPPER_RE.test(tail[0])) {
    groupId = tail[0];
  }

  return { prompt, token, seed, groupId, projectId, mediaIds };
}

// ─── Template lifecycle: detect → learn → verify ────────────────────────

const BOQ_STALE_AFTER_FAILURES = 2;

let boqTemplate = null;                       // in memory; mirrored to storage
let boqHealth = { failures: 0, stale: false, reason: null, lastLearnError: null };

async function boqLoadTemplate() {
  try {
    const got = await chrome.storage.local.get(['boqTemplate', 'boqHealth']);
    if (got && got.boqTemplate) boqTemplate = got.boqTemplate;
    if (got && got.boqHealth) boqHealth = got.boqHealth;
  } catch (e) { /* first run */ }
}
boqLoadTemplate();

function boqSaveTemplate() {
  chrome.storage.local.set({ boqTemplate, boqHealth }).catch(() => {});
  chrome.runtime.sendMessage({ type: 'BOQ_TEMPLATE_UPDATE', template: boqTemplateStatus() }).catch(() => {});
  // The agent folds this into its failure report — "was the template already
  // stale when this broke?" is the first thing worth knowing.
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify({ type: 'boq_template', status: boqTemplateStatus() }));
    } catch (e) { /* socket closing */ }
  }
}

function boqTemplateStatus() {
  return {
    learned: !!boqTemplate,
    rpcId: boqTemplate ? boqTemplate.rpcId : null,
    bl: boqTemplate ? boqTemplate.bl : null,
    learnedAt: boqTemplate ? boqTemplate.learnedAt : null,
    hadInputs: boqTemplate ? boqTemplate.hadInputs : false,
    stale: boqHealth.stale,
    reason: boqHealth.reason,
    failures: boqHealth.failures,
    lastLearnError: boqHealth.lastLearnError,
  };
}

function boqMarkFailure(reason) {
  boqHealth.failures = (boqHealth.failures || 0) + 1;
  if (boqHealth.failures >= BOQ_STALE_AFTER_FAILURES && !boqHealth.stale) {
    boqHealth.stale = true;
    boqHealth.reason = 'repeated failures: ' + reason;
    console.warn('[Flowboard] payload template marked stale —', boqHealth.reason);
  }
  boqSaveTemplate();
}

function boqMarkSuccess() {
  if (boqHealth.failures || boqHealth.stale) {
    boqHealth = { failures: 0, stale: false, reason: null, lastLearnError: boqHealth.lastLearnError };
    boqSaveTemplate();
  }
}

/**
 * A sample arrived from the page monitor. Learn from it only when there is a
 * reason to: nothing stored yet, Google shipped a new frontend build, or the
 * current template has been failing. Adoption is gated on a byte-exact
 * round-trip so a misread sample can never reach Google.
 */
function boqOnSample(sample) {
  let url, body;
  try {
    url = new URL(sample.url, 'https://flow.google.com');
    body = new URLSearchParams(sample.body);
  } catch (e) { return; }

  const rpcId = url.searchParams.get('rpcids');
  const bl = url.searchParams.get('bl');
  const sourcePath = url.searchParams.get('source-path') || '';
  const freq = body.get('f.req');
  if (!rpcId || !freq) return;
  // A CDN URL in a listing/upload response is not a generation sample.
  if (rpcId !== BOQ_RPC_IMAGE) return;

  if (rpcId === BOQ_RPC_IMAGE) {
    try { boqNoteModelTag(JSON.parse(JSON.parse(freq)[0][0][1])); } catch (e) { /* not ours to read */ }
  }

  const needs = !boqTemplate
    || boqHealth.stale
    || (bl && boqTemplate.bl && bl !== boqTemplate.bl)
    || rpcId !== boqTemplate.rpcId;
  if (!needs) return;

  let envelope, inner;
  try {
    envelope = JSON.parse(freq);
    inner = JSON.parse(envelope[0][0][1]);
  } catch (e) {
    boqHealth.lastLearnError = 'UNPARSEABLE_SAMPLE';
    boqSaveTemplate();
    return;
  }

  const projectId = (sourcePath.match(/\/project\/([^/?#]+)/) || [])[1] || null;
  const values = boqExtractSampleValues(inner, projectId);
  if (!values.prompt || !values.token || values.seed === null || !projectId) {
    boqHealth.lastLearnError = 'SAMPLE_MISSING_ANCHORS';
    boqSaveTemplate();
    return;
  }

  const learned = boqLearnTemplate({
    rpcId, bl, endpoint: url.pathname, inner, values,
  });
  if (learned.error) {
    boqHealth.lastLearnError = learned.error;
    boqSaveTemplate();
    return;
  }

  const verdict = boqVerifyTemplate(learned.template, { inner, values });
  if (!verdict.ok) {
    // Keep the last known good template rather than adopt one we cannot prove.
    boqHealth.lastLearnError = 'VERIFY_' + verdict.reason;
    boqSaveTemplate();
    console.warn('[Flowboard] refused a new template:', verdict.reason);
    return;
  }

  // A reference-capable template also supports text-only requests. Keep it
  // when another text-only capture from the same build arrives.
  if (boqTemplate && boqTemplate.bl === learned.template.bl
      && boqTemplate.rpcId === learned.template.rpcId
      && boqTemplate.paths.inputs && !learned.template.paths.inputs) return;
  boqTemplate = learned.template;
  boqHealth = { failures: 0, stale: false, reason: null, lastLearnError: null };
  boqSaveTemplate();
  console.log('[Flowboard] learned a new payload template from the Flow app —',
    'rpc=' + rpcId, 'bl=' + bl, 'refs=' + learned.template.hadInputs);
}

// ─── Diagnostics: forward redacted batchexecute traces to the agent ───────
// The agent writes them to storage/diagnostics/boq_traces.jsonl so a payload
// change by Google can be read and diffed without DevTools. Captcha tokens,
// image bytes and the XSRF `at` value are blanked before anything leaves.

function boqRedact(x) {
  if (typeof x === 'string') {
    if (x.length > 2 && (x[0] === '[' || x[0] === '{')) {
      try { return { __json: boqRedact(JSON.parse(x)) }; } catch (e) { /* plain */ }
    }
    if (x.length > 500) return '<LONG_' + x.length + '>';
    return x;
  }
  if (Array.isArray(x)) return x.map(boqRedact);
  if (x && typeof x === 'object') {
    const o = {};
    for (const k of Object.keys(x)) o[k] = boqRedact(x[k]);
    return o;
  }
  return x;
}

function boqForwardTrace(kind, t) {
  let rpcids = null, sourcePath = null, bl = null, freq = null;
  try {
    const u = new URL(t.url, 'https://flow.google.com');
    rpcids = u.searchParams.get('rpcids');
    sourcePath = u.searchParams.get('source-path');
    bl = u.searchParams.get('bl');
  } catch (e) { /* ignore */ }
  // Keep the bounded log for mutations, not the many library/polling RPCs
  // that previously evicted the successful manual comparison in seconds.
  if (!String(rpcids || '').split(',').some(r => ['ogiZ0b', 'maseQ', 'jHPbke', 'SPrCad'].includes(r))) return;
  try {
    const f = t.body ? new URLSearchParams(t.body).get('f.req') : null;
    freq = f ? boqRedact(JSON.parse(f)) : (t.inner ? boqRedact(t.inner) : null);
  } catch (e) { freq = '<UNPARSEABLE>'; }
  const head = String(t.head || '').replace(/[A-Za-z0-9+/_=-]{500,}/g, (m) => '<LONG_' + m.length + '>');
  const out = {
    kind, time: new Date().toISOString(), rpcids, sourcePath, bl,
    status: t.status == null ? null : t.status, hasMedia: !!t.hasMedia,
    error: t.error || null, freq, head: head.slice(0, 3000),
    context: t.context ? boqRedact(t.context) : null,
  };
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify({ type: 'boq_trace', trace: out })); } catch (e) { /* closing */ }
  }
}

// ─── Identity, read from the Flow page ──────────────────────────────────
//
// The account panel used to be filled from Google's userinfo endpoint, called
// with the Bearer token. That token no longer exists, so the panel went blank
// even though everything else works. The signed-in address is sitting in the
// page's own `WIZ_global_data` under `oPEP7c`, so read it from there instead.
//
// Only the email is available this way — display name, avatar and the
// Pro/Ultra label all came from endpoints that are gone.

let _identityPushed = false;
let boqAccountSession = null;
let boqSelectedTabId = null;

function boqChooseTab(tabs) {
  const live = tabs.filter(t => !t.discarded);
  return live.find(t => t.active) || live.find(t => t.id === boqSelectedTabId)
    || live.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0]
    || tabs[0] || null;
}

/** An existing Flow project tab, or null. Deliberately does NOT open one:
 *  spawning a tab to fill in a label would be rude. */
async function boqExistingProjectTab() {
  const tabs = await chrome.tabs.query({ url: 'https://flow.google.com/project/*' });
  return boqChooseTab(tabs);
}

async function pushIdentityFromFlowTab(force, tabId) {
  const tab = tabId == null ? await boqExistingProjectTab() : { id: tabId };
  if (!tab || tab.id == null) return false;
  try {
    const [out] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: () => {
        const W = window.WIZ_global_data || {};
        return { email: typeof W.oPEP7c === 'string' ? W.oPEP7c : null,
          session: String(W.FdrFJe || '') };
      },
    });
    const identity = out && out.result;
    const email = identity && identity.email;
    if (!email) return false;
    const accountSession = email.toLowerCase() + ':' + identity.session;
    if (boqAccountSession !== accountSession) {
      for (const model of Object.keys(boqSpentModels)) delete boqSpentModels[model];
      boqAccountSession = accountSession;
      if (typeof boqSaveSpent === 'function') boqSaveSpent();
      // A stored legacy Bearer token may belong to the previous account.
      flowKey = null;
      chrome.storage.local.remove('flowKey');
      boqAccountSession = accountSession;
    }
    boqSelectedTabId = tab.id;
    cachedUserInfo = { email, verified_email: true };
    _identityPushed = true;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'user_info', userInfo: cachedUserInfo }));
    }
    console.log('[Flowboard] identity read from Flow page for', email);
    return true;
  } catch (e) {
    console.warn('[Flowboard] identity read failed:', (e && e.message) || e);
    return false;
  }
}

// ─── Flow boq bridge (batchexecute) ─────────────────────────
//
// Sep 2026: Google retired the aisandbox-pa REST API this extension was
// built around. The Flow web app now drives everything through its own
// internal boq RPC endpoint, on its own origin:
//
//   POST https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute
//        ?rpcids=ogiZ0b&source-path=/project/<id>&bl=<build>&f.sid=<sid>&rt=c
//   body: f.req=[[["ogiZ0b","<inner json>",null,"generic"]]]&at=<xsrf>
//
// Auth is the Google session cookie plus the `at` XSRF token read from
// `WIZ_global_data`, so the request MUST originate from a flow.google.com
// page — the agent's Python process can never satisfy that. The whole
// exchange therefore runs inside the Flow tab via chrome.scripting in the
// MAIN world, where both `WIZ_global_data` and `grecaptcha` live.
//
// The agent is deliberately left untouched: handleApiRequest spots the old
// `:batchGenerateImages` URL, routes it here, and this shim hands back the
// `{ media: [...] }` shape flow_sdk.extract_media_entries already parses.

const BOQ_ENDPOINT_PATH  = '/_/AiSandboxAngularFrontend/data/batchexecute';
const BOQ_RPC_IMAGE      = 'ogiZ0b';
const BOQ_RPC_UPLOAD     = 'maseQ';
// The upload RPC wants its own single-use captcha token, and the action string
// it expects was not recoverable from the capture (a token is opaque). Try the
// plausible ones in order; the first that yields a media id wins.
const BOQ_UPLOAD_ACTIONS = ['IMAGE_UPLOAD', 'IMAGE_GENERATION'];
const BOQ_RPC_UPSCALE    = 'SPrCad';
const BOQ_UPSCALE_ACTIONS = ['IMAGE_GENERATION', 'IMAGE_UPSCALE'];
const BOQ_SITE_KEY       = '6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV';
// "NARWHAL" is the model tag (Nano Banana 2). The integer beside it is a
// per-call SEED, not a model id — two captures of the same model came back
// with different values (859710828 / 2087997909), and both were echoed
// verbatim in the response. Hard-coding it would make every variant of a
// prompt render identically.
const BOQ_IMAGE_MODEL_TAG = 'NANO_BANANA_3';
const boqSeed = () => Math.floor(Math.random() * 2147483647);
const BOQ_SURFACE_ID      = 22;
const BOQ_MAX_VARIANTS    = 4;

/**
 * Runs in the Flow page (MAIN world). Solves reCAPTCHA, fires one
 * batchexecute generate, and digs the signed media URL out of the reply.
 * Must stay self-contained — chrome.scripting serialises it across worlds,
 * so it cannot close over anything defined above.
 */
async function boqGenerateInPage(cfg) {
  const W = window.WIZ_global_data || {};
  const at = W.SNlM0e;
  const bl = W.cfb2h;
  const sid = W.FdrFJe;
  const hl = W.EP || 'en';
  if (!at || !bl) return { error: 'WIZ_DATA_MISSING' };
  if (!(window.grecaptcha && window.grecaptcha.enterprise && window.grecaptcha.enterprise.execute)) {
    return { error: 'GRECAPTCHA_MISSING' };
  }

  // Record which API is installed; the document-start compatibility module
  // owns initialization, and the shared bridge serializes token minting.
  const captchaApiHasRejectionMarker = Function.prototype.toString.call(window.grecaptcha.enterprise.execute)
    .includes('extension_hijack_detected');
  const traceContext = {
    path: window.location ? window.location.pathname : null,
    visibility: typeof document !== 'undefined' ? document.visibilityState : null,
    captchaApiHasRejectionMarker,
    siteKeySource: W.xZbWve ? 'page' : 'extension',
    action: 'IMAGE_GENERATION',
    captchaApi: window.__flowboardCaptchaApi?.status() || null,
  };

  const uuid = () => (window.crypto && window.crypto.randomUUID
    ? window.crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
      })).toUpperCase();

  let token;
  try {
    if (typeof window.__flowboardMintCaptcha !== 'function') return { error: 'CAPTCHA_BRIDGE_RELOAD_REQUIRED' };
    token = await window.__flowboardMintCaptcha('IMAGE_GENERATION', W.xZbWve || cfg.siteKey);
  } catch (e) {
    const error = (e && e.message) || 'FAILED';
    return { error: error.startsWith('CAPTCHA_') ? error : 'CAPTCHA_' + error, traceContext };
  }
  if (!token) return { error: 'CAPTCHA_EMPTY' };

  // The captcha token rides inside the payload at [..., [token, 1]] — the
  // same array appears twice, once per request item and once at top level.
  // Context slot 4 is the asset being edited (the BASE_IMAGE of a refine);
  // null for a fresh generate. Required by the Flow build of Oct 2026.
  const ctx = [null, cfg.surfaceId, null, null, cfg.assetId || null, cfg.projectId,
               null, null, null, null, [token, 1]];

  // Slot 2 of the request item carries the reference images (i2i). Text-only
  // sends null there; conditioning on existing media sends one entry per
  // image. The trailing number is the input's role: 1 = reference,
  // 2 = base image of an edit.
  const types = Array.isArray(cfg.inputTypes) ? cfg.inputTypes : [];
  const inputs = Array.isArray(cfg.mediaInputs) && cfg.mediaInputs.length
    ? cfg.mediaInputs.map((mid, k) => [mid, null, null, null, types[k] === 2 ? 2 : 1])
    : null;

  let inner;
  if (cfg.template) {
    // A template learned from the app's own traffic. Clone its skeleton and
    // write our values at the positions that were observed, so a payload
    // Google has reshuffled still comes out right.
    const clone = (x) => JSON.parse(JSON.stringify(x));
    const setAt = (t, p, val) => {
      if (!p || !p.length) return;
      let n = t;
      for (let k = 0; k < p.length - 1; k++) { if (!Array.isArray(n)) return; n = n[p[k]]; }
      if (Array.isArray(n)) n[p[p.length - 1]] = val;
    };
    const P = cfg.template.paths;
    if (!P.inputs && Array.isArray(cfg.mediaInputs) && cfg.mediaInputs.length) {
      // Learned from a text-only generate: it has no slot for references, and
      // sending without them would silently ignore the user's images.
      return { error: 'TEMPLATE_NO_REF_SLOT', usedTemplate: true,
               head: 'learned template has no reference slot — generate one image WITH a reference in the Flow tab to relearn' };
    }
    inner = clone(cfg.template.skeleton);
    setAt(inner, P.prompt, cfg.prompt);
    for (const p of P.project) setAt(inner, p, cfg.projectId);
    for (const p of P.token) setAt(inner, p, token);
    setAt(inner, P.seed, cfg.seed);
    // The observed request item stores seed, aspect and model consecutively.
    // Resolve relative to the learned seed path so inserted slots stay supported.
    const itemPath = P.seed.slice(0, -1);
    const seedIndex = P.seed[P.seed.length - 1];
    let item = inner;
    for (const index of itemPath) item = item && item[index];
    if (Array.isArray(item) && typeof item[seedIndex + 2] === 'string'
        && /^[A-Z][A-Z0-9_]{2,40}$/.test(item[seedIndex + 2])) {
      item[seedIndex + 2] = cfg.modelTag;
      if (typeof item[seedIndex + 1] === 'number') item[seedIndex + 1] = cfg.aspect || 1;
      // Fields 15 (thinking level) and 18 (1k/2k) — Nano Banana 3 only.
      if (cfg.thinking) item[seedIndex + 11] = cfg.thinking;
      if (cfg.resolution) item[seedIndex + 14] = cfg.resolution;
    }
    for (const p of P.group) setAt(inner, p, cfg.groupId || uuid());
    for (const p of P.uuids) setAt(inner, p, uuid());
    if (P.inputs) {
      const ids = cfg.mediaInputs || [];
      setAt(inner, P.inputs, ids.length
        ? ids.map((id, index) => {
          const e = clone(P.inputEntry);
          e[P.inputIdIndex] = id;
          // The captured sample's role belongs to that sample, not this edit.
          if (e.length === 5 && P.inputIdIndex === 0) e[4] = types[index] === 2 ? 2 : 1;
          return e;
        })
        : null);
    }
  } else {
    // No template learned yet — the layout as of the Flow build of Oct 2026
    // (matches flowkit's fix of 5 Oct). Slot 12 USED to carry a fresh client
    // uuid; Flow now resolves that slot as an existing entity, so a random
    // value there is answered with status 5 NOT_FOUND. It must be null.
    // Slot 4 is the aspect ratio (1 square, 2 9:16, 3 16:9, 4 3:4, 5 4:3).
    inner = [
      null,
      [[null, null, inputs, cfg.seed, cfg.aspect || 1, cfg.modelTag, null, ctx,
        [[[cfg.prompt]]], null, null, null, null, uuid()]
        // Fields 15 (thinking level) and 18 (1k/2k) — Nano Banana 3 only.
        .concat(cfg.thinking || cfg.resolution
          ? [cfg.thinking || null, null, null, cfg.resolution || null] : [])],
      1,
      ctx,
      // Trailing slot is a BATCH id, not a per-request id: the app's own
      // "4 images at once" fires four separate calls that all carry the same
      // value here, differing only by seed. Variants of one dispatch must
      // therefore share it.
      [cfg.groupId || uuid()],
    ];
  }

  const url = cfg.endpoint
    + '?rpcids=' + encodeURIComponent(cfg.rpcId)
    + '&source-path=' + encodeURIComponent('/project/' + cfg.projectId)
    + '&bl=' + encodeURIComponent(bl)
    + '&f.sid=' + encodeURIComponent(sid == null ? '' : sid)
    + '&hl=' + encodeURIComponent(hl)
    + '&_reqid=' + (Math.floor(Math.random() * 900000) + 100000)
    + '&rt=c';

  let res, text;
  try {
    window.__flowboardSelfCall = true;
    res = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({
        'f.req': JSON.stringify([[[cfg.rpcId, JSON.stringify(inner), null, 'generic']]]),
        at,
      }).toString(),
    });
    text = await res.text();
  } catch (e) {
    return { error: 'FETCH_' + ((e && e.message) || 'FAILED') };
  } finally {
    window.__flowboardSelfCall = false;
  }
  if (!res.ok) return { error: 'HTTP_' + res.status, head: String(text).slice(0, 200) };

  // Envelope is `)]}'` then length-prefixed JSON chunks, and the useful
  // payload is a JSON *string* nested inside one of them. Rather than index
  // into ~8 levels of positional array (Google reshuffles those freely and
  // silently), walk everything and take the first signed media URL. The
  // media id is the uuid in its path.
  const found = (function () {
    // Frames are length-prefixed, but that length is a UTF-8 BYTE count while
    // JS slices by UTF-16 code unit. Any non-ASCII in the payload — a
    // Vietnamese prompt, say — desynchronises the two and every frame then
    // fails to parse, which is exactly how a perfectly good reply turned into
    // BOQ_NO_MEDIA_URL. Match brackets and ignore the prefix.
    const frames = [];
    const b = String(text).replace(/^\)\]\}'\s*/, '');
    let i = 0;
    while (i < b.length) {
      while (i < b.length && b[i] !== '[') i++;
      if (i >= b.length) break;
      let depth = 0, inStr = false, esc = false, j = i;
      for (; j < b.length; j++) {
        const c = b[j];
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
        } else if (c === '"') inStr = true;
        else if (c === '[') depth++;
        else if (c === ']') { depth--; if (depth === 0) { j++; break; } }
      }
      try { frames.push(JSON.parse(b.slice(i, j))); } catch (e) { /* not a frame */ }
      i = (j > i) ? j : i + 1;
    }
    // Google moved the image CDN (15/12/2026): the reply now carries
    // https://lh3.googleusercontent.com/asb/<token> with NO media uuid in the
    // URL. The record layout is unchanged: ["<mediaId>", null, "<generationId>",
    // …, [… "<url>" …]] — so the media id is the first uuid of the nearest
    // enclosing array that starts with one (docs/BOQ-MIGRATION.md).
    const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
    const hits = [];
    const walk = (node, ctxId) => {
      if (typeof node === 'string') {
        if (node.indexOf('https://flow-content.google/') === 0) { hits.push({ url: node, id: null }); return; }
        if (/^https:\/\/lh3\.googleusercontent\.com\/asb\//.test(node)) { hits.push({ url: node, id: ctxId || null }); return; }
        if (node.length > 2 && (node[0] === '[' || node[0] === '{')) {
          try { walk(JSON.parse(node), ctxId); } catch (e) { /* ordinary text */ }
        }
        return;
      }
      if (Array.isArray(node)) {
        const here = (typeof node[0] === 'string' && UUID_RE.test(node[0])) ? node[0] : ctxId;
        for (let k = 0; k < node.length; k++) walk(node[k], here);
      }
    };
    walk(frames, null);
    return hits[0] || null;
  })();

  // Last-ditch: scan the raw text. Costs nothing, and keeps a generation that
  // actually succeeded from being thrown away if the tree walk ever misses.
  let mediaUrl = found ? found.url : null;
  let ctxMediaId = found ? found.id : null;
  if (!mediaUrl) {
    const raw = String(text);
    const at0 = raw.indexOf('https://flow-content.google/');
    if (at0 !== -1) {
      let end = at0;
      while (end < raw.length && raw[end] !== '"') end++;
      mediaUrl = raw.slice(at0, end)
        .replace(/\\u003d/gi, '=')
        .replace(/\\u0026/gi, '&')
        .replace(/\\\//g, '/');
    }
  }
  if (!mediaUrl) {
    // A refused call comes back as a wrb.fr frame with a null payload and a
    // gRPC-style status array, e.g. ["wrb.fr","ogiZ0b",null,null,null,[5],…].
    // Name the status so the agent can react to it (5 = NOT_FOUND means a
    // reference image or the project is unknown to Flow) instead of seeing a
    // generic NO_MEDIA_URL.
    // The status array may carry details after the code — e.g. a daily quota
    // refusal is [8,null,[["type.googleapis.com/google.rpc.ErrorInfo",
    // ["PUBLIC_ERROR_PER_MODEL_DAILY_QUOTA_REACHED"]]]] — so accept "," or "]".
    const st = String(text).match(/\["wrb\.fr","[^"]*",null,null,null,\[(\d+)[,\]]/);
    if (st) {
      const NAMES = { 3: 'INVALID_ARGUMENT', 5: 'NOT_FOUND', 7: 'PERMISSION_DENIED',
                      8: 'RESOURCE_EXHAUSTED', 9: 'FAILED_PRECONDITION', 13: 'INTERNAL',
                      14: 'UNAVAILABLE', 16: 'UNAUTHENTICATED' };
      const code = Number(st[1]);
      const why = String(text).match(/PUBLIC_ERROR_[A-Z0-9_]+/);
      return { error: 'RPC_' + code + '_' + (NAMES[code] || 'STATUS'), reason: why ? why[0] : null,
               head: String(text).slice(0, 400),
               usedTemplate: !!cfg.template, sentUrl: url, sentInner: inner,
               httpStatus: res.status, traceContext };
    }
    return { error: 'NO_MEDIA_URL', head: String(text).slice(0, 400), usedTemplate: !!cfg.template,
             sentUrl: url, sentInner: inner, httpStatus: res.status, traceContext };
  }
  const m = mediaUrl.match(/\/image\/([0-9a-fA-F-]{36})/);
  const resolvedId = m ? m[1] : ctxMediaId;
  if (!resolvedId) return { error: 'NO_MEDIA_ID', head: mediaUrl.slice(0, 200) };
  return { mediaId: resolvedId, url: mediaUrl, usedTemplate: !!cfg.template,
    sentUrl: url, sentInner: inner, httpStatus: res.status, traceContext };
}

/**
 * Runs in the Flow page (MAIN world). Uploads raw image bytes and returns the
 * media id Flow assigns — an uploaded media id and a generated one are the
 * same kind of handle, so it slots straight into ogiZ0b's reference list.
 * Self-contained: chrome.scripting serialises it across worlds.
 */
async function boqUploadInPage(cfg) {
  const W = window.WIZ_global_data || {};
  const at = W.SNlM0e;
  const bl = W.cfb2h;
  const sid = W.FdrFJe;
  const hl = W.EP || 'en';
  if (!at || !bl) return { error: 'WIZ_DATA_MISSING' };
  if (!(window.grecaptcha && window.grecaptcha.enterprise && window.grecaptcha.enterprise.execute)) {
    return { error: 'GRECAPTCHA_MISSING' };
  }

  const uuid = () => (window.crypto && window.crypto.randomUUID
    ? window.crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
      })).toUpperCase();

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  let lastError = 'UPLOAD_FAILED';

  for (let a = 0; a < cfg.actions.length; a++) {
    let token;
    try {
      if (typeof window.__flowboardMintCaptcha !== 'function') return { error: 'CAPTCHA_BRIDGE_RELOAD_REQUIRED' };
      token = await window.__flowboardMintCaptcha(cfg.actions[a], W.xZbWve || cfg.siteKey);
    } catch (e) {
      const error = (e && e.message) || 'FAILED';
      lastError = error.startsWith('CAPTCHA_') ? error : 'CAPTCHA_' + error;
      if (lastError.endsWith('_RELOAD_REQUIRED')) return { error: lastError };
      continue;
    }
    if (!token) { lastError = 'CAPTCHA_EMPTY'; continue; }

    const ctx = [null, cfg.surfaceId, null, null, null, cfg.projectId,
                 null, null, null, null, [token, 1]];
    // [ctx, <base64 bytes, no data: prefix>, mime, 1, …, fileName, …, uuid, uuid]
    const inner = [ctx, cfg.imageBase64, cfg.mimeType, 1,
                   null, null, null, null, cfg.fileName, null, uuid(), uuid()];

    const url = cfg.endpoint
      + '?rpcids=' + encodeURIComponent(cfg.rpcId)
      + '&source-path=' + encodeURIComponent('/project/' + cfg.projectId)
      + '&bl=' + encodeURIComponent(bl)
      + '&f.sid=' + encodeURIComponent(sid == null ? '' : sid)
      + '&hl=' + encodeURIComponent(hl)
      + '&_reqid=' + (Math.floor(Math.random() * 900000) + 100000)
      + '&rt=c';

    let res, text;
    try {
      res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({
          'f.req': JSON.stringify([[[cfg.rpcId, JSON.stringify(inner), null, 'generic']]]),
          at,
        }).toString(),
      });
      text = await res.text();
    } catch (e) {
      lastError = 'FETCH_' + ((e && e.message) || 'FAILED');
      continue;
    }
    if (!res.ok) { lastError = 'HTTP_' + res.status; continue; }

    // Same length-prefixed envelope as ogiZ0b. The new media id is the first
    // uuid in the reply that is not the project id.
    const ids = (function () {
      // Length prefixes are UTF-8 BYTE counts while JS slices by UTF-16 code
      // unit, so anything non-ASCII in the payload desynchronises them and
      // every frame fails to parse. Match brackets, ignore the prefix.
      const frames = [];
      const b = String(text).replace(/^\)\]\}'\s*/, '');
      let i = 0;
      while (i < b.length) {
        while (i < b.length && b[i] !== '[') i++;
        if (i >= b.length) break;
        let depth = 0, inStr = false, esc = false, j = i;
        for (; j < b.length; j++) {
          const c = b[j];
          if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') inStr = false;
          } else if (c === '"') inStr = true;
          else if (c === '[') depth++;
          else if (c === ']') { depth--; if (depth === 0) { j++; break; } }
        }
        try { frames.push(JSON.parse(b.slice(i, j))); } catch (e) { /* not a frame */ }
        i = (j > i) ? j : i + 1;
      }
      const hits = [];
      const walk = (n) => {
        if (typeof n === 'string') {
          if (UUID_RE.test(n)) { hits.push(n); return; }
          if (n.length > 2 && (n[0] === '[' || n[0] === '{')) {
            try { walk(JSON.parse(n)); } catch (e) { /* plain text */ }
          }
          return;
        }
        if (Array.isArray(n)) for (let k = 0; k < n.length; k++) walk(n[k]);
      };
      walk(frames);
      return hits;
    })();

    const mediaId = ids.find((x) => x.toLowerCase() !== String(cfg.projectId).toLowerCase());
    if (mediaId) return { mediaId, action: cfg.actions[a] };
    // A 200 with no media is most likely a rejected captcha action — fall
    // through and retry with the next candidate.
    lastError = 'NO_MEDIA_ID';
  }
  return { error: lastError };
}

/**
 * Runs in the Flow page (MAIN world). Upscales an existing media id and
 * returns the result as base64 — SPrCad answers with the bytes inline, not a
 * signed URL, so there is nothing to fetch afterwards and nothing to re-fetch
 * later if the caller drops them.
 * Self-contained: chrome.scripting serialises it across worlds.
 */
async function boqUpscaleInPage(cfg) {
  const W = window.WIZ_global_data || {};
  const at = W.SNlM0e;
  const bl = W.cfb2h;
  const sid = W.FdrFJe;
  const hl = W.EP || 'en';
  if (!at || !bl) return { error: 'WIZ_DATA_MISSING' };
  if (!(window.grecaptcha && window.grecaptcha.enterprise && window.grecaptcha.enterprise.execute)) {
    return { error: 'GRECAPTCHA_MISSING' };
  }

  let lastError = 'UPSCALE_FAILED';

  for (let a = 0; a < cfg.actions.length; a++) {
    let token;
    try {
      if (typeof window.__flowboardMintCaptcha !== 'function') return { error: 'CAPTCHA_BRIDGE_RELOAD_REQUIRED' };
      token = await window.__flowboardMintCaptcha(cfg.actions[a], W.xZbWve || cfg.siteKey);
    } catch (e) {
      const error = (e && e.message) || 'FAILED';
      lastError = error.startsWith('CAPTCHA_') ? error : 'CAPTCHA_' + error;
      if (lastError.endsWith('_RELOAD_REQUIRED')) return { error: lastError };
      continue;
    }
    if (!token) { lastError = 'CAPTCHA_EMPTY'; continue; }

    // Note the shortened context: unlike ogiZ0b and maseQ, the project id slot
    // is null here — upscaling is addressed by media id alone.
    const ctx = [null, cfg.surfaceId, null, null, null, null,
                 null, null, null, null, [token, 1]];
    const inner = [cfg.mediaId, cfg.level, ctx];

    const url = cfg.endpoint
      + '?rpcids=' + encodeURIComponent(cfg.rpcId)
      + '&source-path=' + encodeURIComponent('/project/' + cfg.projectId)
      + '&bl=' + encodeURIComponent(bl)
      + '&f.sid=' + encodeURIComponent(sid == null ? '' : sid)
      + '&hl=' + encodeURIComponent(hl)
      + '&_reqid=' + (Math.floor(Math.random() * 900000) + 100000)
      + '&rt=c';

    let res, text;
    try {
      res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({
          'f.req': JSON.stringify([[[cfg.rpcId, JSON.stringify(inner), null, 'generic']]]),
          at,
        }).toString(),
      });
      text = await res.text();
    } catch (e) {
      lastError = 'FETCH_' + ((e && e.message) || 'FAILED');
      continue;
    }
    if (!res.ok) { lastError = 'HTTP_' + res.status; continue; }

    // The payload is dominated by one very long base64 string (~1 MB for 2K),
    // so "longest base64-looking string" identifies it without depending on
    // the positional layout around it.
    const blob = (function () {
      // Length prefixes are UTF-8 BYTE counts while JS slices by UTF-16 code
      // unit, so anything non-ASCII in the payload desynchronises them and
      // every frame fails to parse. Match brackets, ignore the prefix.
      const frames = [];
      const b = String(text).replace(/^\)\]\}'\s*/, '');
      let i = 0;
      while (i < b.length) {
        while (i < b.length && b[i] !== '[') i++;
        if (i >= b.length) break;
        let depth = 0, inStr = false, esc = false, j = i;
        for (; j < b.length; j++) {
          const c = b[j];
          if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') inStr = false;
          } else if (c === '"') inStr = true;
          else if (c === '[') depth++;
          else if (c === ']') { depth--; if (depth === 0) { j++; break; } }
        }
        try { frames.push(JSON.parse(b.slice(i, j))); } catch (e) { /* not a frame */ }
        i = (j > i) ? j : i + 1;
      }
      let best = null;
      const walk = (n) => {
        if (typeof n === 'string') {
          if (n.length > 2 && (n[0] === '[' || n[0] === '{')) {
            try { walk(JSON.parse(n)); return; } catch (e) { /* plain text */ }
          }
          if (n.length > 5000 && /^[A-Za-z0-9+/_=-]+$/.test(n)) {
            if (!best || n.length > best.length) best = n;
          }
          return;
        }
        if (Array.isArray(n)) for (let k = 0; k < n.length; k++) walk(n[k]);
      };
      walk(frames);
      return best;
    })();

    if (blob) return { imageBase64: blob, action: cfg.actions[a] };
    lastError = 'NO_IMAGE_BLOB';
  }
  return { error: lastError };
}

/** A tab already sitting on a Flow *project* page — that page is the only
 *  one carrying the AiSandboxAngularFrontend build label. flow.google.com
 *  root and /about are a different boq app and would send a wrong `bl`. */
/** Stop Chrome from discarding the Flow tab in the background: a discarded
 *  tab must be reloaded (+2.5s, then the app re-boots) before every job. */
function boqKeepTabAlive(tab) {
  if (tab && tab.id != null && tab.autoDiscardable !== false) {
    chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  }
}

async function boqFindProjectTab(projectId, holder) {
  // One Flow tab per profile (tab-guard.js): reuse the tab already on this
  // project, else navigate the existing Flow tab once it is idle; open a tab
  // only when the profile has none.
  try {
    const tab = await fbProjectTab(projectId, holder);
    if (tab) boqKeepTabAlive(tab);
    return tab;
  } catch (e) {
    console.error('[Flowboard] could not get a Flow project tab:', e);
    return null;
  }
}

/** Angular + the reCAPTCHA script boot well after document load, so poll
 *  until both are actually reachable instead of guessing a sleep. */
async function boqWaitForApp(tabId, timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const [out] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => !!(window.WIZ_global_data && window.WIZ_global_data.SNlM0e
                    && window.WIZ_global_data.cfb2h
                    && window.grecaptcha && window.grecaptcha.enterprise
                    && window.grecaptcha.enterprise.execute),
      });
      if (out && out.result) return true;
    } catch (e) { /* still navigating — keep waiting */ }
    await sleep(750);
  }
  return false;
}

async function boqCheckProjectPage(tabId, projectId) {
  const [out] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN',
    func: () => window.location.pathname,
  });
  const path = out && out.result;
  if (path === '/404' || path === '/404/') return 'BOQ_PROJECT_UNAVAILABLE — Project Flow không tồn tại hoặc tài khoản hiện tại không có quyền. Mở menu ⋯ của board → Rebind để liên kết project mới.';
  if (path !== '/project/' + encodeURIComponent(projectId)) return 'BOQ_PROJECT_PAGE_MISMATCH — Tab Flow chưa mở đúng project. Kiểm tra đăng nhập và liên kết project của board.';
  return null;
}

// Serialize the actual page calls, including calls from separate board nodes.
// Each call mints a single-use captcha; injected.js's event queue is not used here.
let boqGenerationTail = Promise.resolve();
async function boqRunOne(tabId, projectId, prompt, mediaInputs, groupId, opts) {
  const pending = boqGenerationTail.catch(() => {}).then(() =>
    boqRunOneNow(tabId, projectId, prompt, mediaInputs, groupId, opts));
  boqGenerationTail = pending.catch(() => {});
  return pending;
}

async function boqRunOneNow(tabId, projectId, prompt, mediaInputs, groupId, opts) {
  opts = opts || {};
  const job = opts.job || {};
  const needsRefs = Array.isArray(mediaInputs) && mediaInputs.length > 0;
  const tpl = opts.noTemplate || (needsRefs && boqTemplate && !boqTemplate.paths.inputs)
    ? null : boqTemplate;
  const [out] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: boqGenerateInPage,
    args: [{
      projectId,
      prompt,
      mediaInputs: mediaInputs || [],
      seed:       boqSeed(),
      groupId:    groupId || null,
      template:   tpl,
      endpoint:   (tpl && tpl.endpoint) || BOQ_ENDPOINT_PATH,
      rpcId:      (tpl && tpl.rpcId) || BOQ_RPC_IMAGE,
      siteKey:    BOQ_SITE_KEY,
      modelTag:   opts.modelTag || job.model || BOQ_IMAGE_MODEL_TAG,
      inputTypes: job.types || [],
      assetId:    job.assetId || null,
      aspect:     job.aspect || 1,
      thinking:   job.thinking || null,
      resolution: job.resolution || null,
      surfaceId:  BOQ_SURFACE_ID,
    }],
  });
  return (out && out.result) || { error: 'NO_RESULT' };
}

/** One variant, with a single fallback: when a learned template gets the
 *  call refused outright (NOT_FOUND / INVALID_ARGUMENT — no credits are spent
 *  on a refusal) retry once on the hand-captured layout. If that succeeds the
 *  template was mislearned, so drop it; the next manual generate in the Flow
 *  tab will teach a fresh one. */
function boqTraceOurs(r) {
  if (r && r.sentInner) {
    try {
      boqForwardTrace(r.usedTemplate ? 'ours-template' : 'ours-builtin',
        { url: r.sentUrl, inner: [[['ogiZ0b', JSON.stringify(r.sentInner), null, 'generic']]],
          head: r.head, error: r.error, status: r.httpStatus, hasMedia: !!r.mediaId, context: r.traceContext });
    } catch (e) { /* ignore */ }
  }
  return r;
}

async function boqRunOneWithFallback(tabId, projectId, prompt, mediaInputs, groupId, job) {
  const r = boqTraceOurs(await boqRunOne(tabId, projectId, prompt, mediaInputs, groupId, { job }));
  const refused = r && (r.error === 'RPC_5_NOT_FOUND' || r.error === 'RPC_3_INVALID_ARGUMENT'
                        || r.error === 'TEMPLATE_NO_REF_SLOT');
  if (!refused || !r.usedTemplate) return r;
  console.warn('[Flowboard] template call refused (' + r.error + ') — retrying on the built-in layout');
  const r2 = boqTraceOurs(await boqRunOne(tabId, projectId, prompt, mediaInputs, groupId, { job, noTemplate: true }));
  if (r2 && !r2.error) {
    console.warn('[Flowboard] built-in layout worked — discarding the learned template');
    boqTemplate = null;
    boqHealth = { failures: 0, stale: false, reason: null,
                  lastLearnError: 'DISCARDED_AFTER_' + r.error };
    boqSaveTemplate();
    return r2;
  }
  // Report the request actually sent last. In particular, don't hide a
  // security/quota refusal behind a template compatibility error.
  return r2;
}

// ─── Per-model daily quota ──────────────────────────────────────────────────
// Flow caps image generations per model per day. When the chosen model is
// spent, Google refuses the call (no credits used) with RESOURCE_EXHAUSTED +
// PUBLIC_ERROR_PER_MODEL_DAILY_QUOTA_REACHED. The other image model has its
// own cap, so fall over to it instead of failing the node, and remember the
// spent model for a while so later calls go straight to the one that works.
// Fallback order when the chosen model is out of quota: best quality first.
// BELUGA = Nano Banana 2.1 (Flow's model catalog lists it as "beluga_display",
// the same way NARWHAL shows as "narwhal_display"); HARBOR_SEAL = 2 Lite.
// NANO_BANANA_3 is an alias: Google has not published its wire tag. It
// resolves to the newest unfamiliar tag the Flow app was seen sending (the
// first image made with Nano Banana 3 in the Flow tab teaches it), otherwise
// to a few guesses — a wrong guess is rejected for free and the chain moves on.
// Nano Banana Pro (GEM_PIX_2) was withdrawn (MODEL_ACCESS_DENIED) — kept last.
const BOQ_NB3 = 'NANO_BANANA_3';
// Nano Banana 3 = Flow model id "paper_volcano", usage key BELUGA_THINKING_MED
// (read from Flow's own MODEL_CONFIG rpc HTrJv on 09/12/2026; the reply echoes
// model enum 38). Thinking level and 1k/2k ride in their own request fields
// (15 and 18), the usage key stays BELUGA_THINKING_MED for every level.
const BOQ_NB3_TAG = 'BELUGA_THINKING_MED';
const BOQ_NB3_GUESSES = [BOQ_NB3_TAG];
const BOQ_THINKING = { minimal: 1, low: 2, medium: 3, med: 3, high: 4 };
const BOQ_RESOLUTION = { '1k': 1, '2k': 2 };
const BOQ_IMAGE_MODEL_CHAIN = [BOQ_NB3, 'BELUGA', 'NARWHAL', 'HARBOR_SEAL', 'GEM_PIX_2'];
const BOQ_KNOWN_IMAGE_TAGS = ['GEM_PIX_2', 'BELUGA', 'NARWHAL', 'HARBOR_SEAL',
                              'BELUGA_THINKING_LOW', 'BELUGA_THINKING_MED', 'BELUGA_THINKING_HIGH'];
const BOQ_MODEL_LABEL = { NANO_BANANA_3: 'Nano Banana 3', BELUGA_THINKING_MED: 'Nano Banana 3',
                          GEM_PIX_2: 'Nano Banana Pro', BELUGA: 'Nano Banana 2.1',
                          NARWHAL: 'Nano Banana 2', HARBOR_SEAL: 'Nano Banana 2 Lite' };

// Model tags the Flow app itself was seen sending (tag -> last seen ms). If
// Google names a new model differently from what we assume, the first
// image the user makes in the Flow tab with it teaches us the real tag.
let boqSeenModelTags = {};
chrome.storage.local.get(['boqSeenModelTags']).then((g) => {
  if (g && g.boqSeenModelTags) boqSeenModelTags = g.boqSeenModelTags;
}).catch(() => {});

function boqNoteModelTag(inner) {
  const found = [];
  const walk = (n, depth) => {
    if (!Array.isArray(n) || depth > 8) return;
    // A generate item: [null, null, inputs, seed, aspect, MODEL, null, ctx, [[[prompt]]], …]
    if (n.length > 8 && typeof n[5] === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(n[5])
        && typeof n[3] === 'number') {
      found.push(n[5]);
      return;
    }
    for (let i = 0; i < n.length; i++) walk(n[i], depth + 1);
  };
  walk(inner, 0);
  if (!found.length) return;
  const now = Date.now();
  let isNew = false;
  for (const t of found) {
    if (!boqSeenModelTags[t]) isNew = true;
    boqSeenModelTags[t] = now;
  }
  chrome.storage.local.set({ boqSeenModelTags }).catch(() => {});
  if (isNew) console.log('[Flowboard] Flow app uses image model tag(s):', found.join(', '));
}

/** The tag to actually send for a requested model. Only BELUGA (2.1) is an
 *  inference; if the Flow app was never seen sending it but was seen sending
 *  some other unfamiliar tag, that one is the new model. */
function boqNewestUnknownTag() {
  const unknown = Object.keys(boqSeenModelTags)
    .filter((t) => BOQ_KNOWN_IMAGE_TAGS.indexOf(t) === -1 && t !== BOQ_NB3)
    .sort((a, b) => boqSeenModelTags[b] - boqSeenModelTags[a]);
  return unknown[0] || null;
}
function boqResolveModelTag(model) {
  if (model === BOQ_NB3) return BOQ_NB3_TAG;
  return model;
}
/** Wire tags to try for one requested model, in order. */
function boqExpandModel(model) {
  if (model !== BOQ_NB3) return [model];
  const seen = boqNewestUnknownTag();
  return BOQ_NB3_GUESSES.concat(seen && BOQ_NB3_GUESSES.indexOf(seen) === -1 ? [seen] : []);
}
const BOQ_QUOTA_RECHECK_MS = 30 * 60 * 1000;  // retry a spent model after 30 min (refusals are free)
const boqSpentModels = {};                    // model -> timestamp it was refused

// The service worker sleeps and restarts often; keep spent models (and the
// account they belong to) in session storage so a wake-up does not re-try every
// exhausted model from scratch — each refusal is a full Flow round trip.
function boqSaveSpent() {
  try { chrome.storage.session.set({ boqSpent: { account: boqAccountSession, models: boqSpentModels } }); } catch (e) {}
}
try {
  chrome.storage.session.get('boqSpent').then((v) => {
    const saved = v && v.boqSpent;
    if (!saved || !saved.models) return;
    if (boqAccountSession && saved.account !== boqAccountSession) return;
    if (!boqAccountSession) boqAccountSession = saved.account || null;
    for (const [m, t] of Object.entries(saved.models)) if (!(m in boqSpentModels)) boqSpentModels[m] = t;
  }).catch(() => {});
} catch (e) {}

function boqIsQuota(r) {
  if (!r || !r.error) return false;
  if (r.reason && /QUOTA/.test(r.reason)) return true;
  return r.error === 'RPC_8_RESOURCE_EXHAUSTED';
}

function boqModelLabel(m) { return BOQ_MODEL_LABEL[m] || m; }

async function boqRunWithModelFallback(tabId, projectId, prompt, mediaInputs, groupId, job) {
  // Refresh before consulting quota, including after an account switch.
  if (!(await pushIdentityFromFlowTab(true, tabId))) {
    return { error: 'ACCOUNT_NOT_DETECTED', head: 'Mở tab project Flow đã đăng nhập rồi bấm Scan extension.' };
  }
  const preferred = (job && job.model) || BOQ_IMAGE_MODEL_TAG;
  const chain = [];
  for (const m of [preferred].concat(job && job.strictModel ? [] : BOQ_IMAGE_MODEL_CHAIN)) {
    for (const t of boqExpandModel(m)) if (chain.indexOf(t) === -1) chain.push(t);
  }
  const now = Date.now();
  const fresh = chain.filter((m) => !(boqSpentModels[m] && now - boqSpentModels[m] < BOQ_QUOTA_RECHECK_MS));
  // Everything recently spent: probe them all again anyway — a refusal costs nothing.
  const order = fresh.length ? fresh : chain;
  const refused = [];
  let last = null;
  let rejected = null;
  for (const model of order) {
    const modelIsNb3 = /^BELUGA_THINKING_/.test(String(model)) || model === BOQ_NB3;
    const r = await boqRunOneWithFallback(tabId, projectId, prompt, mediaInputs, groupId,
                                          Object.assign({}, job, {
                                            model: model,
                                            thinking: modelIsNb3 ? ((job && (job.thinking || job.nb3Thinking)) || null) : null,
                                            resolution: modelIsNb3 ? ((job && (job.resolution || job.nb3Resolution)) || null) : null,
                                          }));
    if (r && r.reason === 'PUBLIC_ERROR_UNUSUAL_ACTIVITY') return r;
    // A stand-in model this account can't use (rejected outright, no credits
    // spent) — just move on to the next one.
    // A model this account can't use (rejected outright, no credits spent) —
    // move on to the next one. This includes the model the user picked:
    // Google retires model tags without notice (Nano Banana 2 / NARWHAL now
    // answers NOT_FOUND even with no references), and failing the whole job
    // there is worse than rendering on the next model. A genuinely missing
    // reference fails on every model, so the final error is unchanged.
    if (r && /^RPC_(3|5|7|9)_/.test(String(r.error)) && !boqIsQuota(r)) {
      console.warn('[Flowboard] model ' + boqModelLabel(model) + ' rejected (' + r.error + ') — trying next model');
      if (!rejected) rejected = r;
      continue;
    }
    if (!boqIsQuota(r)) {
      if (r && !r.error) {
        if (model in boqSpentModels) { delete boqSpentModels[model]; boqSaveSpent(); }
        r.modelUsed = model;
        if (boqExpandModel(preferred).indexOf(model) === -1) r.fallbackFrom = preferred;
        if (r.fallbackFrom) r.fallbackQuota = refused.length > 0 && !rejected;
      }
      return r;
    }
    last = r;
    refused.push(model);
    if (!r.reason || /DAILY/.test(r.reason)) { boqSpentModels[model] = Date.now(); boqSaveSpent(); }
    console.warn('[Flowboard] ' + boqModelLabel(model) + ' refused (' + (r.reason || r.error) + ') — trying next model');
  }
  // Nothing rendered. Only call it a quota problem when a model actually said
  // so; otherwise surface the first outright rejection (e.g. NOT_FOUND for a
  // missing reference, which the agent answers by re-uploading the refs).
  if (!last && rejected) return rejected;
  return Object.assign({}, last, { error: 'QUOTA_DAILY', models: refused });
}

async function boqUploadOne(tabId, projectId, imageBase64, mimeType, fileName) {
  const [out] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: boqUploadInPage,
    args: [{
      projectId, imageBase64, mimeType, fileName,
      endpoint:  BOQ_ENDPOINT_PATH,
      rpcId:     BOQ_RPC_UPLOAD,
      siteKey:   BOQ_SITE_KEY,
      surfaceId: BOQ_SURFACE_ID,
      actions:   BOQ_UPLOAD_ACTIONS,
    }],
  });
  return (out && out.result) || { error: 'NO_RESULT' };
}

/** Translation shim for the agent's legacy `/v1/flow/uploadImage` call. */
async function handleUploadImageViaBoq(msg) {
  const { id, params } = msg;
  const { url, body } = params || {};

  setState('running');
  metrics.requestCount++;
  addRequestLog({ id, type: 'API', time: new Date().toISOString(), status: 'processing', url });

  const fail = (status, error) => {
    sendToAgent({ id, status, error });
    metrics.failedCount++;
    metrics.lastError = error;
    chrome.storage.local.set({ metrics });
    updateRequestLog(id, { status: 'failed', error });
    setState('idle');
  };

  const projectId = body && body.clientContext && body.clientContext.projectId;
  const imageBase64 = body && body.imageBytes;
  if (!projectId) return fail(400, 'BOQ_NO_PROJECT_ID');
  if (typeof imageBase64 !== 'string' || !imageBase64) return fail(400, 'BOQ_NO_IMAGE_BYTES');

  const tab = await boqFindProjectTab(projectId, msg);
  if (!tab || tab.id == null) return fail(503, 'BOQ_NO_FLOW_TAB');
  if (!(await boqWaitForApp(tab.id))) return fail(503, 'BOQ_APP_NOT_READY');
  const projectError = await boqCheckProjectPage(tab.id, projectId);
  if (projectError) return fail(404, projectError);

  try {
    const r = await boqUploadOne(
      tab.id, projectId, imageBase64,
      (body && body.mimeType) || 'image/png',
      (body && body.fileName) || 'upload.png',
    );
    if (!r || r.error) return fail(502, 'BOQ_UPLOAD_' + ((r && r.error) || 'UNKNOWN'));
    // Shape mirrors the retired REST reply, which flow_sdk reads as
    // `data.media.name`.
    sendToAgent({ id, status: 200, data: { media: { name: r.mediaId } } });
    metrics.successCount++;
    metrics.lastError = null;
    chrome.storage.local.set({ metrics });
    updateRequestLog(id, { status: 'success', httpStatus: 200 });
    setState('idle');
  } catch (e) {
    fail(500, 'BOQ_UPLOAD_' + ((e && e.message) || 'DISPATCH_FAILED'));
  }
}

/** Translation shim for the agent's legacy `/v1/flow/upsampleImage` call.
 *  The retired REST endpoint also answered with the bytes inline
 *  (`data.encodedImage`), so the agent side needs no change at all. */
async function handleUpsampleImageViaBoq(msg) {
  const { id, params } = msg;
  const { url, body } = params || {};

  setState('running');
  metrics.requestCount++;
  addRequestLog({ id, type: 'API', time: new Date().toISOString(), status: 'processing', url });

  const fail = (status, error) => {
    sendToAgent({ id, status, error });
    metrics.failedCount++;
    metrics.lastError = error;
    chrome.storage.local.set({ metrics });
    updateRequestLog(id, { status: 'failed', error });
    setState('idle');
  };

  const mediaId = body && body.mediaId;
  const projectId = body && body.clientContext && body.clientContext.projectId;
  if (!mediaId) return fail(400, 'BOQ_NO_MEDIA_ID');
  if (!projectId) return fail(400, 'BOQ_NO_PROJECT_ID');

  // 2K was captured as level 1; 4K is the obvious next value but has not been
  // observed, so it is a documented guess rather than a verified mapping.
  const res4k = String((body && body.targetResolution) || '').indexOf('4K') !== -1;
  const level = res4k ? 2 : 1;

  const tab = await boqFindProjectTab(projectId, msg);
  if (!tab || tab.id == null) return fail(503, 'BOQ_NO_FLOW_TAB');
  if (!(await boqWaitForApp(tab.id))) return fail(503, 'BOQ_APP_NOT_READY');
  const projectError = await boqCheckProjectPage(tab.id, projectId);
  if (projectError) return fail(404, projectError);

  try {
    const [out] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: boqUpscaleInPage,
      args: [{
        mediaId, projectId, level,
        endpoint:  BOQ_ENDPOINT_PATH,
        rpcId:     BOQ_RPC_UPSCALE,
        siteKey:   BOQ_SITE_KEY,
        surfaceId: BOQ_SURFACE_ID,
        actions:   BOQ_UPSCALE_ACTIONS,
      }],
    });
    const r = (out && out.result) || { error: 'NO_RESULT' };
    if (r.error) return fail(502, 'BOQ_UPSCALE_' + r.error);
    sendToAgent({ id, status: 200, data: { encodedImage: r.imageBase64 } });
    metrics.successCount++;
    metrics.lastError = null;
    chrome.storage.local.set({ metrics });
    updateRequestLog(id, { status: 'success', httpStatus: 200 });
    setState('idle');
  } catch (e) {
    fail(500, 'BOQ_UPSCALE_' + ((e && e.message) || 'DISPATCH_FAILED'));
  }
}

/**
 * Runs in the Flow page (MAIN world). Generic batchexecute call for RPCs that
 * have no dedicated shim yet (image layers b7qELb, layered SVG NY6MHc, …).
 * The server sends the inner payload with placeholders: "__CTX__" becomes the
 * captcha-bearing context array, "__TOKEN__" the bare token, "__SEED__" a seed.
 * Returns the raw reply text so the server can parse it.
 */
async function boqRawInPage(cfg) {
  const W = window.WIZ_global_data || {};
  const at = W.SNlM0e;
  const bl = W.cfb2h;
  const sid = W.FdrFJe;
  const hl = W.EP || 'en';
  if (cfg.fetchUrl) {
    // Layer PNGs live behind the signed-in Google session (lh3 …/asb/…).
    // Flow itself swaps the host to a first-party one and sends cookies;
    // try the variants it uses and hand back base64.
    const tried = [];
    const toB64 = (blob) => new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
    let base;
    try { base = new URL(cfg.fetchUrl); } catch (e) { return { error: 'FETCH_BAD_URL' }; }
    if (!/(^|\.)(googleusercontent\.com|google\.com|flow-content\.google)$/.test(base.hostname)) return { error: 'FETCH_HOST_NOT_ALLOWED' };
    const hosts = [base.hostname, 'lh3.google.com', 'lh3.googleusercontent.com'];
    const authuser = (window.WIZ_global_data && window.WIZ_global_data.QrtxK) || '0';
    for (const h of hosts) {
      for (const cred of ['include', 'same-origin']) {
        for (const au of [false, true]) {
          const u = new URL(base.toString());
          u.hostname = h;
          if (au) u.searchParams.set('authuser', authuser);
          try {
            const res = await fetch(u.toString(), { credentials: cred });
            if (!res.ok) { tried.push(h + '/' + cred + '/' + au + ':' + res.status); continue; }
            const blob = await res.blob();
            if (!/^image\//.test(blob.type)) { tried.push(h + '/' + cred + '/' + au + ':' + blob.type); continue; }
            if (blob.size > 40 * 1024 * 1024) return { error: 'FETCH_TOO_LARGE' };
            return { status: 200, mime: blob.type, base64: await toB64(blob), via: u.hostname + '/' + cred + '/' + au };
          } catch (e) {
            tried.push(h + '/' + cred + '/' + au + ':' + ((e && e.message) || 'ERR'));
          }
        }
      }
    }
    return { error: 'FETCH_ALL_FAILED ' + tried.join(' | ').slice(0, 600) };
  }
  if (!at || !bl) return { error: 'WIZ_DATA_MISSING' };
  if (typeof window.__flowboardMintCaptcha !== 'function') return { error: 'CAPTCHA_BRIDGE_RELOAD_REQUIRED' };
  let lastError = 'RAW_FAILED';
  const actions = (cfg.actions && cfg.actions.length) ? cfg.actions : ['IMAGE_GENERATION'];
  for (let a = 0; a < actions.length; a++) {
    let token = null;
    if (cfg.needToken !== false) {
      try {
        token = await window.__flowboardMintCaptcha(actions[a], W.xZbWve || cfg.siteKey);
      } catch (e) {
        lastError = 'CAPTCHA_' + ((e && e.message) || 'FAILED');
        if (lastError.endsWith('_RELOAD_REQUIRED')) return { error: lastError };
        continue;
      }
      if (!token) { lastError = 'CAPTCHA_EMPTY'; continue; }
    }
    const ctx = [null, cfg.surfaceId, null, null, cfg.assetId || null, cfg.ctxProjectId === false ? null : cfg.projectId,
                 null, null, null, null, token ? [token, 1] : null];
    const seed = Math.floor(Math.random() * 2147483647);
    const fill = (n) => {
      if (n === '__CTX__') return JSON.parse(JSON.stringify(ctx));
      if (n === '__TOKEN__') return token;
      if (n === '__SEED__') return seed;
      if (Array.isArray(n)) return n.map(fill);
      return n;
    };
    const inner = fill(cfg.inner);
    const url = cfg.endpoint
      + '?rpcids=' + encodeURIComponent(cfg.rpcId)
      + '&source-path=' + encodeURIComponent('/project/' + cfg.projectId)
      + '&bl=' + encodeURIComponent(bl)
      + '&f.sid=' + encodeURIComponent(sid == null ? '' : sid)
      + '&hl=' + encodeURIComponent(hl)
      + '&_reqid=' + (Math.floor(Math.random() * 900000) + 100000)
      + '&rt=c';
    let res, text;
    try {
      res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({
          'f.req': JSON.stringify([[[cfg.rpcId, JSON.stringify(inner), null, 'generic']]]),
          at,
        }).toString(),
      });
      text = await res.text();
    } catch (e) {
      lastError = 'FETCH_' + ((e && e.message) || 'FAILED');
      continue;
    }
    return { status: res.status, text: String(text).slice(0, cfg.maxChars || 30000000), action: actions[a] };
  }
  return { error: lastError };
}

async function handleBoqRawViaBoq(msg) {
  const { id, params } = msg;
  const body = (params && params.body) || {};
  const fail = (status, error) => {
    sendToAgent({ id, status, error });
    metrics.lastError = error;
    chrome.storage.local.set({ metrics });
    setState('idle');
  };
  if (body.fetchUrl) {
    // Fetch from the service worker: host permissions exempt it from CORS and
    // it carries the profile's Google cookies, which the asb/ URLs need.
    const tried = [];
    let base;
    try { base = new URL(body.fetchUrl); } catch (e) { return fail(400, 'BOQ_RAW_FETCH_BAD_URL'); }
    if (!/(^|\.)(googleusercontent\.com|google\.com|flow-content\.google)$/.test(base.hostname)) return fail(400, 'BOQ_RAW_FETCH_HOST');
    for (const h of [base.hostname, 'lh3.google.com']) {
      const u = new URL(base.toString());
      u.hostname = h;
      try {
        const res = await fetch(u.toString(), { credentials: 'include' });
        const blob = await res.blob();
        if (!res.ok || !/^image\//.test(blob.type)) { tried.push(h + ':' + res.status + ':' + blob.type); continue; }
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        sendToAgent({ id, status: 200, data: { status: 200, mime: blob.type, base64: btoa(bin), via: h } });
        return;
      } catch (e) {
        tried.push(h + ':' + ((e && e.message) || 'ERR'));
      }
    }
    return fail(502, 'BOQ_RAW_FETCH_FAILED ' + tried.join(' | '));
  }
  const projectId = body.projectId;
  if (!projectId) return fail(400, 'BOQ_NO_PROJECT_ID');
  if (!body.fetchUrl && !/^[A-Za-z0-9]{4,12}$/.test(String(body.rpcId || ''))) return fail(400, 'BOQ_BAD_RPC_ID');
  setState('running');
  const tab = await boqFindProjectTab(projectId, msg);
  if (!tab || tab.id == null) return fail(503, 'BOQ_NO_FLOW_TAB');
  if (!(await boqWaitForApp(tab.id))) return fail(503, 'BOQ_APP_NOT_READY');
  const projectError = await boqCheckProjectPage(tab.id, projectId);
  if (projectError) return fail(404, projectError);
  try {
    const [out] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: boqRawInPage,
      args: [{
        projectId, rpcId: body.rpcId, inner: body.inner, actions: body.actions,
        assetId: body.assetId || null, needToken: body.needToken,
        ctxProjectId: body.ctxProjectId, fetchUrl: body.fetchUrl || null,
        endpoint: BOQ_ENDPOINT_PATH, siteKey: BOQ_SITE_KEY, surfaceId: BOQ_SURFACE_ID,
      }],
    });
    const r = (out && out.result) || { error: 'NO_RESULT' };
    if (r.error) return fail(502, 'BOQ_RAW_' + r.error);
    sendToAgent({ id, status: 200, data: r });
    setState('idle');
  } catch (e) {
    fail(500, 'BOQ_RAW_' + ((e && e.message) || 'DISPATCH_FAILED'));
  }
}

/**
 * Translation shim for the agent's legacy `:batchGenerateImages` call.
 * In: the old REST body. Out: the old REST response shape. Everything in
 * between now speaks boq.
 */
/**
 * Bytes of a lh3 …/asb/ image (Google CDN since 15/12/2026). The URL only opens
 * with the profile's signed-in Google cookies, and the Flow page itself can't
 * fetch() it (CORS), so first try from this service worker — host_permissions
 * cover googleusercontent.com / lh3.google.com, which lifts CORS — and only
 * then from the page. Returns {base64, mime} or {error}.
 */
async function boqFetchAsbBytes(url, tabId) {
  const tried = [];
  const toB64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  // 17/12/2026: the bare asb URL returns a 512px, noisy preview (Idea's "nhiễu viền").
  // lh3 honours a size suffix (=s0 original, =s2048, =d download, =w2048-h2048), so
  // probe them and keep the biggest; the bare URL stays as the fallback. `probe`
  // records bytes/size per variant so the real winner shows up in the logs.
  const base = String(url).replace(/=[A-Za-z0-9_-]+$/, '');
  const suffixes = ['=s0', '=s2048', '=d', '=w2048-h2048', ''];
  const hosts = [null];
  try { const u = new URL(url); if (u.hostname !== 'lh3.google.com') hosts.push('lh3.google.com'); } catch (e) { /* keep first */ }
  let best = null;
  const probe = [];
  for (const host of hosts) {
    for (const suf of suffixes) {
      let v = base + suf;
      try { if (host) { const u = new URL(v); u.hostname = host; v = u.toString(); } } catch (e) { /* keep v */ }
      try {
        const res = await fetch(v, { credentials: 'include', redirect: 'follow' });
        const type = (res.headers.get('content-type') || '').split(';')[0].trim();
        if (!res.ok || !/^image\//.test(type)) { tried.push('sw:' + new URL(v).hostname + suf + ':' + res.status + ':' + type); probe.push((suf || 'bare') + ':' + res.status); continue; }
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 40 * 1024 * 1024) { probe.push((suf || 'bare') + ':TOO_LARGE'); continue; }
        let dim = '';
        try { const bmp = await createImageBitmap(new Blob([buf], { type })); dim = bmp.width + 'x' + bmp.height; bmp.close(); } catch (e) { /* size unknown */ }
        probe.push((suf || 'bare') + ':' + buf.byteLength + (dim ? ':' + dim : ''));
        if (!best || buf.byteLength > best.len) best = { buf, type, len: buf.byteLength, dim, suf: suf || 'bare' };
      } catch (e) { tried.push('sw:' + ((e && e.message) || 'ERR')); }
    }
    if (best) break;
  }
  console.log('[boq] asb probe', probe.join(' | '), '->', best ? best.suf + ' ' + best.dim : 'none');
  if (best) return { base64: toB64(best.buf), mime: best.type, probe: probe.join(' | '), picked: best.suf + ' ' + best.dim };
  try {
    const [fo] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'MAIN', func: boqRawInPage, args: [{ fetchUrl: url }],
    });
    const fr = fo && fo.result;
    if (fr && fr.base64) return { base64: fr.base64, mime: fr.mime || 'image/png' };
    tried.push('page:' + String((fr && fr.error) || 'NO_RESULT').slice(0, 120));
  } catch (e) { tried.push('page:' + ((e && e.message) || e)); }
  return { error: tried.join(' | ').slice(0, 400) };
}

async function handleBatchGenerateImagesViaBoq(msg) {
  const { id, params } = msg;
  const { url, body } = params || {};

  setState('running');
  metrics.requestCount++;
  addRequestLog({ id, type: 'GEN_IMG', time: new Date().toISOString(), status: 'processing', url });

  const fail = (status, error) => {
    sendToAgent({ id, status, error });
    metrics.failedCount++;
    metrics.lastError = error;
    chrome.storage.local.set({ metrics });
    updateRequestLog(id, { status: 'failed', error });
    setState('idle');
  };

  const projectId = (String(url).match(/\/projects\/([^/]+)\/flowMedia/) || [])[1];
  if (!projectId) return fail(400, 'BOQ_NO_PROJECT_ID');

  const items = (body && Array.isArray(body.requests)) ? body.requests : [];

  // One job per request item: its prompt plus the media it is conditioned on.
  // `imageInputType` (BASE_IMAGE vs REFERENCE) has no observed counterpart in
  // the boq payload — every captured input ended in the same trailing 1 — so
  // order is preserved and the distinction is dropped for now.
  const jobs = items
    .map((it) => {
      const parts = it && it.structuredPrompt && it.structuredPrompt.parts;
      const prompt = Array.isArray(parts)
        ? parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join(' ')
        : '';
      const raw = (it && Array.isArray(it.imageInputs) ? it.imageInputs : [])
        .filter((inp) => inp && typeof inp.name === 'string' && inp.name);
      const inputs = raw.map((inp) => inp.name);
      const types = raw.map((inp) => (inp.imageInputType === 'IMAGE_INPUT_TYPE_BASE_IMAGE' ? 2 : 1));
      const baseIdx = types.indexOf(2);
      // Flow's aspect enum (bundle 12/2026): 1 1:1, 2 9:16, 3 16:9, 4 3:4, 5 4:3,
      // 6 2:3, 7 3:2, 8 4:5, 9 5:4, 10 21:9, 11 1:4, 12 4:1, 13 1:8, 14 8:1.
      const ASPECTS = {
        IMAGE_ASPECT_RATIO_SQUARE: 1, IMAGE_ASPECT_RATIO_PORTRAIT: 2, IMAGE_ASPECT_RATIO_LANDSCAPE: 3,
        IMAGE_ASPECT_RATIO_PORTRAIT_THREE_FOUR: 4, IMAGE_ASPECT_RATIO_PORTRAIT_FOUR_THREE: 4,
        IMAGE_ASPECT_RATIO_LANDSCAPE_FOUR_THREE: 5, IMAGE_ASPECT_RATIO_PORTRAIT_TWO_THREE: 6,
        IMAGE_ASPECT_RATIO_LANDSCAPE_THREE_TWO: 7, IMAGE_ASPECT_RATIO_PORTRAIT_FOUR_FIVE: 8,
        IMAGE_ASPECT_RATIO_LANDSCAPE_FIVE_FOUR: 9, IMAGE_ASPECT_RATIO_LANDSCAPE_TWENTY_ONE_NINE: 10,
        IMAGE_ASPECT_RATIO_PORTRAIT_ONE_FOUR: 11, IMAGE_ASPECT_RATIO_LANDSCAPE_FOUR_ONE: 12,
        IMAGE_ASPECT_RATIO_PORTRAIT_ONE_EIGHT: 13, IMAGE_ASPECT_RATIO_LANDSCAPE_EIGHT_ONE: 14,
      };
      const MODELS = BOQ_KNOWN_IMAGE_TAGS.concat([BOQ_NB3]);
      const model = (it && MODELS.indexOf(it.imageModelName) !== -1) ? it.imageModelName : null;
      const isNb3 = !model || model === BOQ_NB3 || /^BELUGA_THINKING_/.test(model);
      const thinking = isNb3 ? (BOQ_THINKING[String((it && it.thinkingLevel) || '').toLowerCase()] || null) : null;
      const resolution = isNb3 ? (BOQ_RESOLUTION[String((it && it.imageResolution) || '').toLowerCase()] || null) : null;
      // 19/12/2026: a Pro job that falls back to NB3 must still ask NB3 for the
      // 1k/2k tier — without it Google answers with a 384x512 preview.
      const nb3Thinking = BOQ_THINKING[String((it && it.thinkingLevel) || '').toLowerCase()] || null;
      const nb3Resolution = BOQ_RESOLUTION[String((it && it.imageResolution) || '').toLowerCase()] || null;
      return {
        prompt, inputs,
        job: {
          types, model,
          assetId: baseIdx === -1 ? null : inputs[baseIdx],
          aspect: (it && ASPECTS[it.imageAspectRatio]) || 1,
          thinking, resolution, nb3Thinking, nb3Resolution, strictModel: !!(it && it.strictModel),
        },
      };
    })
    .filter((j) => j.prompt)
    .slice(0, BOQ_MAX_VARIANTS);
  if (!jobs.length) return fail(400, 'BOQ_NO_PROMPT');

  const tab = await boqFindProjectTab(projectId, msg);
  if (!tab || tab.id == null) return fail(503, 'BOQ_NO_FLOW_TAB');
  if (!(await boqWaitForApp(tab.id))) return fail(503, 'BOQ_APP_NOT_READY');
  const projectError = await boqCheckProjectPage(tab.id, projectId);
  if (projectError) return fail(404, projectError);

  try {
    // One boq call per variant — the app itself sends a single item per
    // request, and each needs its own single-use captcha token.
    // One batch id for the whole dispatch — mirrors how the app groups the
    // variants of a single "x4" press.
    const groupId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())).toUpperCase();
    const results = [];
    for (const j of jobs) {
      const result = await boqRunWithModelFallback(tab.id, projectId, j.prompt, j.inputs, groupId, j.job);
      results.push(result);
      if (!result || result.error) break;
    }
    const media = [];
    let fallbackNote = null;
    for (const r of results) {
      if (r && r.reason === 'PUBLIC_ERROR_UNUSUAL_ACTIVITY') {
        // A session/security refusal says nothing about the payload template.
        return fail(403, 'BOQ_PUBLIC_ERROR_UNUSUAL_ACTIVITY — Google từ chối yêu cầu tự động này. Không đồng nghĩa tài khoản hết lượt hoặc project bị khóa. Cần đối chiếu log với một lần tạo trực tiếp thành công trong cùng project.');
      }
      if (r && r.error === 'QUOTA_DAILY') {
        // Not a payload problem: don't count it against the learned template.
        const names = (r.models || []).map(boqModelLabel).join(' và ');
        // Kept under the agent's 200-char error cut-off.
        return fail(429, 'BOQ_QUOTA_DAILY — Tài khoản Flow đã hết lượt tạo ảnh hôm nay của '
          + (names || 'model đã chọn') + '. Đợi Google mở lại hạn mức, hoặc đăng nhập Flow bằng tài khoản Google khác.');
      }
      if (!r || r.error) {
        // `head` is the first slice of whatever Flow actually replied. Without
        // it a bare NO_MEDIA_URL / HTTP_400 is undiagnosable from the node.
        const tplNote = boqTemplate
          ? ' | tpl bl=' + (boqTemplate.bl || '?') + ' refs=' + (boqTemplate.hadInputs ? 'y' : 'n')
          : ' | tpl=builtin';
        const hint = (r && /^RPC_|^TEMPLATE_/.test(String(r.error)))
          ? ' | FIX: mở tab Flow của project, tự tạo 1 ảnh CÓ ảnh tham chiếu để extension học lại khuôn mới của Google, rồi chạy lại'
          : '';
        const detail = ((r && r.head) ? ' — ' + String(r.head).replace(/\s+/g, ' ').slice(0, 220) : '') + tplNote + hint;
        boqMarkFailure((r && r.error) || 'UNKNOWN');
        return fail(502, 'BOQ_' + ((r && r.error) || 'UNKNOWN') + detail);
      }
      // 15/12/2026: lh3 …/asb/ URLs need the signed-in Google session (the
      // agent's plain GET gets 302 → 403), so pull the bytes here, in the Flow
      // tab, and hand them to the agent inline (flow_sdk plants them in cache).
      const gen = { fifeUrl: r.url };
      if (/^https:\/\/lh3\.googleusercontent\.com\/asb\//.test(String(r.url))) {
        const got = await boqFetchAsbBytes(r.url, tab.id);
        if (got.base64) { gen.encodedImage = got.base64; gen.mimeType = got.mime; gen.fetchProbe = got.probe; gen.fetchPicked = got.picked; }
        else gen.fetchError = got.error;
      }
      media.push({ name: r.mediaId, image: { generatedImage: gen },
                   modelUsed: r.modelUsed || null, modelLabel: boqModelLabel(r.modelUsed || '') || null });
      if (r.fallbackFrom && !fallbackNote) {
        fallbackNote = boqModelLabel(r.fallbackFrom) + (r.fallbackQuota ? ' đã hết lượt hôm nay' : ' chưa dùng được') + ' — ảnh này được tạo bằng '
          + boqModelLabel(r.modelUsed);
      }
    }
    // Shape mirrors the retired REST reply so flow_sdk parses it unchanged.
    const data = { media };
    if (fallbackNote) data.modelNotice = fallbackNote;
    sendToAgent({ id, status: 200, data });
    boqMarkSuccess();
    // Cheap moment to fill the account panel: we already have a live tab.
    pushIdentityFromFlowTab(false);
    metrics.successCount++;
    metrics.lastError = null;
    chrome.storage.local.set({ metrics });
    updateRequestLog(id, { status: 'success', httpStatus: 200 });
    setState('idle');
  } catch (e) {
    fail(500, 'BOQ_' + ((e && e.message) || 'DISPATCH_FAILED'));
  }
}


// ─── TRPC Request Proxy ─────────────────────────────────────

// Observed on Flow's home page, 12 Oct 2026: jHPbke creates a project.
// Keep this function self-contained for chrome.scripting serialization.
async function boqCreateProjectInPage(cfg) {
  let stage = 'prepare';
  try {
  const W = window.WIZ_global_data || {};
  if (!W.SNlM0e || !W.cfb2h) return { error: 'WIZ_DATA_MISSING' };
  const rpc = 'jHPbke';
  const inner = ['projects/*', [null, [cfg.title]], [null, 22]];
  const query = new URLSearchParams({ rpcids: rpc, 'source-path': window.location.pathname,
    bl: W.cfb2h, 'f.sid': String(W.FdrFJe || ''), hl: W.EP || 'en',
    _reqid: String(Math.floor(Math.random() * 900000) + 100000), rt: 'c' });
  stage = 'request';
  const response = await fetch('/_/AiSandboxAngularFrontend/data/batchexecute?' + query, {
    method: 'POST', credentials: 'include',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams({ at: W.SNlM0e,
      'f.req': JSON.stringify([[[rpc, JSON.stringify(inner), null, 'generic']]]) }).toString(),
  });
  stage = 'response';
  const text = await response.text();
  if (!response.ok) return { error: 'PROJECT_CREATE_HTTP_' + response.status };
  // Length-prefixed envelopes have one complete JSON frame per line.
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('[')) continue;
    let frames;
    try { frames = JSON.parse(line); } catch (e) { continue; }
    for (const frame of frames) {
      if (!Array.isArray(frame) || frame[0] !== 'wrb.fr' || frame[1] !== rpc) continue;
      if (typeof frame[2] !== 'string') {
        return { error: 'PROJECT_CREATE_RPC_' + (frame[5] && frame[5][0] || 'UNKNOWN') };
      }
      let result;
      try { result = JSON.parse(frame[2]); } catch (e) { return { error: 'PROJECT_CREATE_BAD_REPLY' }; }
      const projectId = result && result[0];
      if (typeof projectId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
        return { projectId };
      }
    }
  }
  return { error: 'PROJECT_CREATE_NO_ID' };
  } catch (e) {
    // Exceptions in MAIN-world promises can otherwise arrive as an empty
    // InjectionResult. Never retry a mutation whose outcome is unknown.
    return { error: 'PROJECT_CREATE_' + (stage === 'prepare' ? 'PREPARE_FAILED' : 'OUTCOME_UNKNOWN'),
      stage, cause: e && e.name || 'Error' };
  }
}

async function boqWaitForProjectCreationTab(tabId) {
  const deadline = Date.now() + 45000;
  do {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && !tab.pendingUrl && !tab.discarded) {
      const url = new URL(tab.url);
      if (url.origin !== 'https://flow.google.com'
          || !(url.pathname === '/' || url.pathname.startsWith('/project/'))) {
        return { error: 'PROJECT_CREATE_FLOW_SIGN_IN_REQUIRED' };
      }
      // Read-only probe: safe to repeat while a newly opened/reloaded tab
      // initializes. Do not mix this retry loop with the create mutation.
      const results = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] }, world: 'MAIN',
        func: () => {
          const W = window.WIZ_global_data || {};
          return { ready: document.readyState === 'complete' && !!W.SNlM0e && !!W.cfb2h };
        },
      }).catch(() => []);
      const main = results.find(r => r.frameId === 0);
      if (main && main.result && main.result.ready) return { documentId: main.documentId };
    }
    await sleep(500);
  } while (Date.now() < deadline);
  return { error: 'PROJECT_CREATE_FLOW_NOT_READY' };
}

async function handleCreateProjectViaBoq(msg) {
  try {
    const body = msg.params && msg.params.body && msg.params.body.json || {};
    if (body.toolName && body.toolName !== 'PINHOLE') {
      return sendToAgent({ id: msg.id, error: 'PROJECT_CREATE_UNSUPPORTED_TOOL' });
    }
    // Chosen under the tab lock and held, so no other job navigates the tab
    // away while the project is being created in it.
    const tab = await fbSerial(async () => {
      const tabs = await chrome.tabs.query({ url: 'https://flow.google.com/*' });
      const candidates = tabs.filter(t => {
        try { const p = new URL(t.url).pathname; return p === '/' || p.startsWith('/project/'); }
        catch (e) { return false; }
      });
      let t = boqChooseTab(candidates);
      if (t) t = await reviveTabIfNeeded(t);
      else {
        // Only a labs.google Flow tab (or none): move that tab to Flow
        // instead of opening a second one.
        const other = fbPickFlowTab(await chrome.tabs.query({ url: flowUrls }));
        if (other) {
          await fbWaitIdle(other.id);
          await chrome.tabs.update(other.id, { url: 'https://flow.google.com/' });
          t = await fbWaitLoaded(other.id, null);
        } else {
          t = await fbOpenOnce(() => openFlowTabResilient(false, 'https://flow.google.com/'));
        }
      }
      if (t && t.id != null) fbHoldTab(msg, t.id);
      return t;
    });
    if (!tab || tab.id == null) return sendToAgent({ id: msg.id, error: 'BOQ_NO_FLOW_TAB' });
    const ready = await boqWaitForProjectCreationTab(tab.id);
    if (ready.error) return sendToAgent({ id: msg.id, error: ready.error });
    // Pin to the document checked above so navigation cannot send the
    // mutation into another page between readiness and execution.
    const target = ready.documentId ? { tabId: tab.id, documentIds: [ready.documentId] }
      : { tabId: tab.id, frameIds: [0] };
    const outputs = await chrome.scripting.executeScript({ target, world: 'MAIN',
      func: boqCreateProjectInPage, args: [{ title: body.projectTitle || 'Flowboard Session' }] });
    const out = outputs.find(r => r.frameId === 0);
    const result = out && out.result || { error: 'PROJECT_CREATE_OUTCOME_UNKNOWN', stage: 'injection_result' };
    if (result.error) return sendToAgent({ id: msg.id, ...result });
    // Preserve the SDK's existing contract; the ID comes from jHPbke's reply.
    sendToAgent({ id: msg.id, status: 200, data: {
      result: { data: { json: { result: { projectId: result.projectId } } } } } });
  } catch (e) {
    sendToAgent({ id: msg.id, error: 'PROJECT_CREATE_' + (e.message || 'FAILED') });
  }
}

async function handleTrpcRequest(msg) {
  const { id, params } = msg;
  const { url, method = 'POST', headers = {}, body } = params;

  // Tightly scoped to TRPC endpoints — prevents the agent from navigating to
  // arbitrary labs.google paths (e.g. /fx/api/trpc/account.deleteAccount would
  // also match /fx/api/trpc/ but account-level mutations should be gated server
  // side if they're ever needed).
  const TRPC_PREFIXES = [
    'https://labs.google/fx/api/trpc/',
    'https://flow.google.com/fx/api/trpc/',
  ];
  if (!url || !TRPC_PREFIXES.some((p) => url.startsWith(p))) {
    sendToAgent({ id, error: 'INVALID_TRPC_URL' });
    return;
  }
  if (new URL(url).pathname === '/fx/api/trpc/project.createProject') {
    return handleCreateProjectViaBoq(msg);
  }

  setState('running');
  // TRPC calls are silent — don't add to request log, don't bump metrics

  const fetchHeaders = { 'Content-Type': 'application/json', ...headers };
  if (flowKey) {
    fetchHeaders['authorization'] = `Bearer ${flowKey}`;
  }

  try {
    const resp = await fetch(url, {
      method,
      headers: fetchHeaders,
      body:    body ? JSON.stringify(body) : undefined,
      credentials: 'include',
    });
    const data = await resp.json();
    sendToAgent({ id, status: resp.status, data });
  } catch (e) {
    console.error('[Flowboard] tRPC request failed:', e);
    sendToAgent({ id, error: e.message || 'TRPC_FETCH_FAILED' });
  } finally {
    setState('idle');
  }
}

// ─── State & Badge ──────────────────────────────────────────

function setState(newState) {
  state = newState;
  const badges = { idle: '●', running: '▶', off: '○' };
  const colors  = { idle: '#22c55e', running: '#f5b301', off: '#6b7280' };
  chrome.action.setBadgeText({ text: badges[newState] || '' });
  chrome.action.setBadgeBackgroundColor({ color: colors[newState] || '#000' });
  broadcastStatus();
}

function broadcastStatus() {
  chrome.runtime.sendMessage({ type: 'STATUS_PUSH' }).catch(() => {});
}

// ─── Popup Message Handlers ─────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _, reply) => {
  if (msg.type === 'STATUS') {
    reply({
      connected:       bridgeAccepted && ws?.readyState === WebSocket.OPEN,
      flowKeyPresent:  !!flowKey,
      manualDisconnect,
      serverUrl:       bridgeConfig.serverUrl,
      serverSaved:     bridgeConfigSaved,
      defaultServerUrl: DEFAULT_SERVER_URL,
      paired:          !!bridgeConfig.pairToken,
      tokenAge:        metrics.tokenCapturedAt ? Date.now() - metrics.tokenCapturedAt : null,
      metrics: {
        requestCount: metrics.requestCount,
        successCount: metrics.successCount,
        failedCount:  metrics.failedCount,
        lastError:    metrics.lastError,
      },
      state,
    });
    return true;
  }

  if (msg.type === 'SET_SERVER') {
    const cfg = { serverUrl: normalizeServerUrl(msg.serverUrl), pairToken: String(msg.pairToken || '').trim() };
    if (!cfg.pairToken && msg.keepToken) cfg.pairToken = bridgeConfig.pairToken;
    // Wait for the startup config read first: on a freshly woken worker it
    // could otherwise resolve after this save and re-apply the old server.
    bridgeConfigReady.then(() => chrome.storage.local.set(cfg)).then(() => {
      bridgeConfigSaved = true;
      applyBridgeConfig(cfg);
      metrics.lastError = null;
      manualDisconnect = false;
      reconnectAttempts = 0;
      reconnectAt = 0;
      chrome.alarms.clear('reconnect');
      const old = ws;
      ws = null;
      bridgeAccepted = false;
      callbackSecret = null;
      try { old?.close(); } catch (e) { /* ignore */ }
      connectToAgent(true);
      reply({ ok: true, serverUrl: cfg.serverUrl });
    });
    return true;
  }

  if (msg.type === 'DISCONNECT') {
    manualDisconnect = true;
    chrome.alarms.clear('reconnect');
    ws?.close();
    setState('off');
    reply({ ok: true });
    return true;
  }

  if (msg.type === 'RECONNECT') {
    manualDisconnect = false;
    reconnectAttempts = 0;
    reconnectAt = 0;
    chrome.alarms.clear('reconnect');
    connectToAgent(true);
    reply({ ok: true });
    return true;
  }

  if (msg.type === 'BOQ_SAMPLE') {
    // Raw payload from the page. It still holds the captcha token and the
    // user's prompt; boqOnSample keeps them in memory only and blanks every
    // located value before anything is written to storage.
    try { boqOnSample(msg.sample || {}); } catch (e) {
      console.warn('[Flowboard] sample rejected:', (e && e.message) || e);
    }
    return false;
  }

  if (msg.type === 'BOQ_TRACE') {
    try { boqForwardTrace('app', msg.trace || {}); } catch (e) { /* ignore */ }
    return false;
  }

  if (msg.type === 'BOQ_TEMPLATE_STATUS') {
    reply(boqTemplateStatus());
    return true;
  }

  if (msg.type === 'REQUEST_LOG') {
    reply({ log: requestLog });
    return true;
  }

  if (msg.type === 'OPEN_FLOW_TAB') {
    chrome.tabs.query({ url: flowUrls }).then(async (tabs) => {
      try {
        if (tabs.length) {
          await chrome.tabs.update(tabs[0].id, { active: true });
          reply({ ok: true, tabId: tabs[0].id });
        } else {
          // User-initiated → focus the new window so they can see it.
          const tab = await openFlowTabResilient(true);
          reply({ ok: true, tabId: tab?.id });
        }
      } catch (e) {
        reply({ error: e.message });
      }
    }).catch((e) => reply({ error: e.message }));
    return true;
  }

  if (msg.type === 'REFRESH_TOKEN') {
    captureTokenFromFlowTab()
      .then(() => reply({ ok: true }))
      .catch((e) => reply({ error: e.message }));
    return true;
  }

  return true;
});

console.log('[Flowboard] Extension loaded');
