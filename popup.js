// Vuarbit Vision Overlay — popup logic.
// Sliders are 0-100; shader uniforms are 0-1, so divide by 100 when sending.

const DEFAULTS = {
  enabled: false,
  mode: 'freeze',
  blurPx: 0,
  glaucoma: 0,
  amd: 0,
  cataract: 0,
  dr: 0,
  rp: 0,
  albinism: 0,
  cvdType: 'none',
  cvdSeverity: 0,
  diplopia: 0,
  oscillopsia: false,
};

const SLIDERS = ['glaucoma', 'amd', 'cataract', 'dr', 'rp', 'albinism', 'cvdSeverity', 'diplopia'];
const $ = (id) => document.getElementById(id);

function readSettings() {
  const s = { ...DEFAULTS };
  s.enabled = $('enabled').checked;
  s.mode = document.querySelector('input[name=mode]:checked').value;
  s.blurPx = parseFloat($('blurPx').value);
  s.cvdType = $('cvdType').value;
  s.oscillopsia = $('oscillopsia').checked;
  for (const k of SLIDERS) s[k] = parseInt($(k).value, 10) / 100;
  return s;
}

function writeSettings(s) {
  $('enabled').checked = !!s.enabled;
  document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
  $('blurPx').value = s.blurPx;
  $('cvdType').value = s.cvdType;
  $('oscillopsia').checked = !!s.oscillopsia;
  for (const k of SLIDERS) $(k).value = Math.round((s[k] || 0) * 100);
  syncOutputs();
  syncModeVisibility();
}

function syncOutputs() {
  for (const k of SLIDERS) {
    const out = $(k).parentElement.querySelector('output');
    if (out) out.textContent = $(k).value;
  }
  const b = $('blurPx').parentElement.querySelector('output');
  if (b) b.textContent = $('blurPx').value;
}

function syncModeVisibility() {
  const mode = document.querySelector('input[name=mode]:checked').value;
  $('freezeOnly').style.display = mode === 'freeze' ? '' : 'none';
  $('realtimeOnly').style.display = mode === 'realtime' ? '' : 'none';
}

function activeTab(cb) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => cb(tabs[0]));
}

function isInjectable(tab) {
  if (!tab || !tab.url) return false;
  return /^(https?|file|chrome-extension):/i.test(tab.url);
}

// Send to the content script; if it is not there yet (page loaded before the
// extension was installed, or static registration missed), inject on demand
// and retry once. Returns false when the tab simply cannot host the script.
function sendToTab(payload, done) {
  activeTab((tab) => {
    if (!isInjectable(tab)) {
      done(false, 'not-injectable');
      return;
    }
    chrome.tabs.sendMessage(tab.id, payload, (resp) => {
      if (!chrome.runtime.lastError) {
        done(true, resp);
        return;
      }
      chrome.scripting.executeScript(
        { target: { tabId: tab.id }, files: ['content.js'] },
        () => {
          if (chrome.runtime.lastError) {
            done(false, 'inject-failed: ' + chrome.runtime.lastError.message);
            return;
          }
          chrome.tabs.sendMessage(tab.id, payload, (resp2) => {
            if (chrome.runtime.lastError) {
              done(false, 'send-failed: ' + chrome.runtime.lastError.message);
              return;
            }
            done(true, resp2);
          });
        },
      );
    });
  });
}

function push(msgExtra) {
  const s = readSettings();
  chrome.storage.local.set({ vuarbit: s });
  const payload = { kind: 'vuarbit', type: 'apply', settings: s, ...msgExtra };
  sendToTab(payload, (ok, err) => {
    if (!ok) $('status').textContent = 'Page cannot be filtered: ' + err;
  });
}

document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get('vuarbit', (stored) => {
    writeSettings({ ...DEFAULTS, ...(stored.vuarbit || {}) });
  });

  for (const el of document.querySelectorAll('input, select')) {
    el.addEventListener('input', () => { syncOutputs(); syncModeVisibility(); push(); });
    el.addEventListener('change', () => { syncOutputs(); syncModeVisibility(); push(); });
  }

  $('capture').addEventListener('click', () => {
    $('status').textContent = 'Capturing…';
    sendToTab({ kind: 'vuarbit', type: 'capture' }, (ok, resp) => {
      if (!ok) {
        $('status').textContent = resp === 'not-injectable'
          ? 'Open a normal website first (https://…). Browser-internal pages cannot be filtered.'
          : 'Capture failed: ' + resp;
        return;
      }
      if (resp && resp.ok === false) {
        $('status').textContent = 'Capture failed: ' + (resp.error || 'unknown');
        return;
      }
      $('status').textContent = 'Overlay shown. Click or Esc to exit.';
    });
  });

  // Warn up front when the current tab is not filterable.
  activeTab((tab) => {
    if (!isInjectable(tab)) {
      $('status').textContent = 'Current tab is a browser-internal page. Open a normal website to use the overlay.';
    }
  });
});