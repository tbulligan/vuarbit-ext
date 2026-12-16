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

function push(msgExtra) {
  const s = readSettings();
  chrome.storage.local.set({ vuarbit: s });
  const payload = { kind: 'vuarbit', type: 'apply', settings: s, ...msgExtra };
  activeTab((tab) => {
    if (!tab || tab.id == null) return;
    chrome.tabs.sendMessage(tab.id, payload, () => {
      // Content script may not exist on internal pages; ignore.
      void chrome.runtime.lastError;
    });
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
    const s = readSettings();
    $('status').textContent = 'Capturing…';
    activeTab((tab) => {
      if (!tab || tab.id == null) return;
      chrome.tabs.sendMessage(tab.id, { kind: 'vuarbit', type: 'capture' }, () => {
        if (chrome.runtime.lastError) {
          $('status').textContent = 'No injectable page here (chrome://, store pages).';
          return;
        }
        $('status').textContent = 'Overlay shown. Click or Esc to exit.';
      });
    });
    void s;
  });
});