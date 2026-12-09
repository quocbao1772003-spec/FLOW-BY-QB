/**
 * Flowboard Bridge — Popup UI
 * Polls background status every 1.5 s and renders it.
 */

let _manualDisconnect = false;
document.getElementById('extension-version').textContent = 'v' + chrome.runtime.getManifest().version;

function formatTokenAge(ms) {
  if (ms === null || ms === undefined) return 'none';
  const s = Math.floor(ms / 1000);
  if (s < 60)   return `captured ${s} s ago`;
  if (s < 3600) return `captured ${Math.floor(s / 60)} m ago`;
  return `captured ${Math.floor(s / 3600)} h ago`;
}

let _configLoaded = false;

function render(status) {
  if (!status) return;

  if (!_configLoaded) {
    _configLoaded = true;
    // Fresh install (nothing saved yet) → pre-fill the hosted server; a saved
    // empty value still means "app on this machine".
    document.getElementById('server-url').value = status.serverSaved
      ? (status.serverUrl || '')
      : (status.serverUrl || status.defaultServerUrl || '');
    document.getElementById('pair-hint').textContent = status.paired
      ? 'Đã có mã ghép nối. Để trống ô mã nếu không muốn đổi.'
      : 'Chỉ cần khi dùng server có đăng nhập.';
  }

  _manualDisconnect = status.manualDisconnect;

  // Status dot
  const dotEl = document.getElementById('status-dot');
  if (status.manualDisconnect || !status.connected) {
    dotEl.className = 'section-value dot-offline';
    dotEl.textContent = '○ offline';
  } else if (status.state === 'running') {
    dotEl.className = 'section-value dot-running';
    dotEl.textContent = '▶ running';
  } else {
    dotEl.className = 'section-value dot-connected';
    dotEl.textContent = '● connected';
  }

  // Token
  document.getElementById('token-row').textContent =
    status.flowKeyPresent ? formatTokenAge(status.tokenAge) : 'none';

  // Stats
  const m = status.metrics || {};
  document.getElementById('stats-row').textContent =
    `${m.requestCount || 0} · ✓ ${m.successCount || 0} · ✗ ${m.failedCount || 0}`;

  // Error
  const errSection = document.getElementById('error-section');
  const errRow     = document.getElementById('error-row');
  if (m.lastError) {
    errSection.style.display = 'flex';
    errRow.textContent = m.lastError;
  } else {
    errSection.style.display = 'none';
  }

  // Toggle button
  const btn = document.getElementById('btn-toggle');
  if (status.manualDisconnect || !status.connected) {
    btn.textContent = 'Reconnect';
    btn.className   = 'reconnect';
  } else {
    btn.textContent = 'Disconnect';
    btn.className   = 'disconnect';
  }
}

function fetchStatus() {
  chrome.runtime.sendMessage({ type: 'STATUS' }, (reply) => {
    if (chrome.runtime.lastError) return;
    render(reply);
  });
}

// Initial fetch + poll
fetchStatus();
setInterval(fetchStatus, 1500);

// Re-render on push from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'STATUS_PUSH') fetchStatus();
});

// Buttons
document.getElementById('btn-flow-tab').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_FLOW_TAB' });
});

document.getElementById('btn-refresh').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'REFRESH_TOKEN' });
});

document.getElementById('btn-toggle').addEventListener('click', () => {
  const type = document.getElementById('btn-toggle').className === 'reconnect' ? 'RECONNECT' : 'DISCONNECT';
  chrome.runtime.sendMessage({ type }, () => {
    if (chrome.runtime.lastError) return;
    fetchStatus();
  });
});

// One click = save + connect. Root cause of the old "click twice" bug: the
// handler awaited chrome.permissions.request() BEFORE sending SET_SERVER, and
// Chrome closes the popup when the permission prompt opens, so the first click
// only granted the permission and the save never ran. Now SET_SERVER is sent
// first (the background saves to storage, then reconnects) and the permission
// prompt is opened in the same user gesture; closing the popup loses nothing.
function serverOrigin(serverUrl) {
  if (!serverUrl) return '';
  try { return new URL(/^https?:\/\//i.test(serverUrl) ? serverUrl : 'https://' + serverUrl).origin; } catch (e) { return null; }
}

document.getElementById('btn-save').addEventListener('click', () => {
  const serverUrl = document.getElementById('server-url').value.trim();
  const pairToken = document.getElementById('pair-token').value.trim();
  const hint = document.getElementById('pair-hint');
  const origin = serverOrigin(serverUrl);
  if (origin === null) { hint.className = 'hint'; hint.textContent = 'Địa chỉ server không hợp lệ.'; return; }

  hint.className = 'hint';
  hint.textContent = 'Đang lưu và kết nối…';
  chrome.runtime.sendMessage({ type: 'SET_SERVER', serverUrl, pairToken, keepToken: !pairToken }, (reply) => {
    if (chrome.runtime.lastError) { hint.textContent = 'Không gửi được tới extension: ' + chrome.runtime.lastError.message; return; }
    document.getElementById('pair-token').value = '';
    document.getElementById('server-url').value = (reply && reply.serverUrl) || '';
    hint.className = 'hint ok';
    hint.textContent = reply && reply.serverUrl ? 'Đã lưu: ' + reply.serverUrl + ' — đang kết nối…' : 'Đã lưu: app trên máy này';
    fetchStatus();
  });

  // The extension posts job results back to the server, so it needs host
  // access. Asked in this same click (user gesture); already-granted origins
  // (flowboard.flowytb.app is in the manifest) resolve without a prompt.
  if (origin) {
    chrome.permissions.request({ origins: [origin + '/*'] }).then((granted) => {
      if (!granted) {
        hint.className = 'hint';
        hint.textContent = 'Cần cho phép truy cập ' + origin + ' để gửi kết quả về server.';
      }
    }).catch(() => {});
  }
});
