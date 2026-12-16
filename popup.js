// Vuarbit Vision Overlay — popup logic.

const {
  DEFAULT_SETTINGS,
  PRESETS,
  formatSnellen,
  sanitizeSettings,
  applyPreset,
  detectPresetId,
  extractHost,
  isHostPaused,
  toggleHostPaused,
  isInjectableUrl,
} = globalThis.__vuarbitShared;

const PCT_SLIDERS = [
  'acuityLoss', 'glaucoma', 'amd', 'cataract', 'dr', 'rp',
  'albinism', 'floaters', 'cvdSeverity', 'diplopia',
];
const $ = (id) => document.getElementById(id);

let saveTimer = 0;
let lastCvdType = 'none';
let currentHost = '';
let currentPausedHosts = [];

function selectedMode() {
  const checked = document.querySelector('input[name=mode]:checked');
  return checked ? checked.value : DEFAULT_SETTINGS.mode;
}

function populatePresets() {
  const sel = $('preset');
  const addOpt = (value, text, disabled = false) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    if (disabled) {
      o.disabled = true;
      o.hidden = true;
    }
    sel.appendChild(o);
  };
  addOpt('none', 'None (clear)');
  for (const p of PRESETS) addOpt(p.id, p.label);
  addOpt('custom', 'Custom', true);
}

function readSettings(changedId) {
  const s = { ...DEFAULT_SETTINGS, pausedHosts: currentPausedHosts };
  s.enabled = $('enabled').checked;
  s.mode = selectedMode();
  s.astigmatismD = parseFloat($('astigmatismD').value) || 0;
  s.astigmatismAxis = parseInt($('astigmatismAxis').value, 10) || 0;
  s.cvdType = $('cvdType').value;
  s.oscillopsia = $('oscillopsia').checked;
  for (const k of PCT_SLIDERS) s[k] = (parseInt($(k).value, 10) || 0) / 100;

  if (changedId === 'cvdSeverity' && s.cvdSeverity > 0 && s.cvdType === 'none') {
    s.cvdType = 'deutan';
    $('cvdType').value = 'deutan';
  } else if (changedId === 'cvdType') {
    if (s.cvdType !== 'none' && s.cvdSeverity === 0) {
      s.cvdSeverity = 1;
      $('cvdSeverity').value = '100';
    } else if (s.cvdType === 'none' && lastCvdType !== 'none') {
      s.cvdSeverity = 0;
      $('cvdSeverity').value = '0';
    }
  }
  lastCvdType = s.cvdType;
  return sanitizeSettings(s);
}

function syncSiteBar(s) {
  const bar = $('siteBar');
  if (!currentHost) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';
  const paused = isHostPaused(s, currentHost);
  bar.classList.toggle('paused', paused);
  $('siteHost').textContent = paused ? `Paused on ${currentHost}` : `Active on ${currentHost}`;
  $('pauseSite').textContent = paused ? 'Resume site' : 'Pause site';
}

function writeSettings(raw) {
  const s = sanitizeSettings(raw);
  currentPausedHosts = s.pausedHosts;
  $('enabled').checked = s.enabled;
  const radio = document.querySelector(`input[name=mode][value="${s.mode}"]`);
  if (radio) radio.checked = true;
  $('astigmatismD').value = s.astigmatismD;
  $('astigmatismAxis').value = s.astigmatismAxis;
  $('cvdType').value = s.cvdType;
  lastCvdType = s.cvdType;
  $('oscillopsia').checked = s.oscillopsia;
  for (const k of PCT_SLIDERS) $(k).value = Math.round(s[k] * 100);
  $('preset').value = detectPresetId(s);
  syncOutputs(s);
  syncModeVisibility();
  syncSiteBar(s);
}

function syncOutputs(sOpt) {
  const on = $('enabled').checked;
  $('masterToggle').classList.toggle('on', on);
  $('enabledBadge').textContent = on ? 'ON' : 'OFF';

  for (const k of PCT_SLIDERS) {
    const out = $(k).parentElement.querySelector('output');
    if (!out) continue;
    out.textContent = k === 'acuityLoss'
      ? formatSnellen((parseInt($(k).value, 10) || 0) / 100)
      : `${$(k).value}%`;
  }
  const astD = parseFloat($('astigmatismD').value) || 0;
  const astOut = $('astigmatismD').parentElement.querySelector('output');
  if (astOut) astOut.textContent = `${astD.toFixed(2)} D`;
  const axOut = $('astigmatismAxis').parentElement.querySelector('output');
  if (axOut) axOut.textContent = `${$('astigmatismAxis').value}°`;
  if (sOpt) $('preset').value = detectPresetId(sOpt);
}

function syncModeVisibility() {
  const mode = selectedMode();
  $('freezeOnly').style.display = mode === 'freeze' ? '' : 'none';
  $('realtimeOnly').style.display = mode === 'realtime' ? '' : 'none';
  const astD = parseFloat($('astigmatismD').value) || 0;
  $('astigAxisRow').style.display = astD > 0 && mode === 'freeze' ? '' : 'none';
}

function activeTab(cb) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => cb(tabs && tabs[0]));
}

function sendToTab(payload, done) {
  activeTab((tab) => {
    if (!tab || tab.id == null || !isInjectableUrl(tab.url)) {
      done(false, 'not-injectable');
      return;
    }
    chrome.tabs.sendMessage(tab.id, payload, (resp) => {
      if (!chrome.runtime.lastError) {
        done(true, resp);
        return;
      }
      chrome.scripting.executeScript(
        { target: { tabId: tab.id }, files: ['shared.js', 'content.js'] },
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

function push(changedId, immediate = true, opts = null) {
  const s = readSettings(changedId);
  syncOutputs(s);
  syncModeVisibility();
  syncSiteBar(s);

  clearTimeout(saveTimer);
  if (immediate) {
    chrome.storage.local.set({ vuarbit: s });
  } else {
    saveTimer = setTimeout(() => chrome.storage.local.set({ vuarbit: s }), 120);
  }

  const captureIfNotFrozen = Boolean(opts && opts.captureIfNotFrozen);
  const payload = { kind: 'vuarbit', type: 'apply', settings: s };
  if (captureIfNotFrozen) payload.captureIfNotFrozen = true;
  if (opts && opts.exitFreeze) payload.exitFreeze = true;
  sendToTab(payload, (ok, resp) => {
    if (resp && resp.error === 'cancelled') return;
    if (!ok) {
      $('status').textContent = 'Page cannot be filtered: ' + resp;
    } else if (resp && resp.ok === false) {
      $('status').textContent = 'Capture failed: ' + (resp.error || 'unknown');
    } else if (isHostPaused(s, currentHost)) {
      $('status').textContent = `Paused on ${currentHost}. Click Resume site to re-enable here.`;
    } else if (captureIfNotFrozen && s.mode === 'freeze') {
      $('status').textContent = 'Overlay shown. Click or Esc to exit.';
    } else {
      $('status').textContent = s.enabled ? '' : 'Overlay is OFF — click Vision Overlay above to activate.';
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  populatePresets();

  chrome.storage.local.get('vuarbit', (stored) => {
    writeSettings(stored && stored.vuarbit ? stored.vuarbit : DEFAULT_SETTINGS);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.vuarbit && changes.vuarbit.newValue) {
      writeSettings(changes.vuarbit.newValue);
    }
  });

  $('preset').addEventListener('change', () => {
    const val = $('preset').value;
    if (val === 'custom') return;
    const base = readSettings('preset');
    let next = val === 'none'
      ? sanitizeSettings({ ...DEFAULT_SETTINGS, enabled: base.enabled, mode: base.mode, pausedHosts: base.pausedHosts })
      : applyPreset(base, val);
    const autoFreeze = val !== 'none' && next.mode === 'freeze';
    if (autoFreeze) {
      next = sanitizeSettings({ ...next, enabled: true });
      if (isHostPaused(next, currentHost)) next = toggleHostPaused(next, currentHost);
    }
    writeSettings(next);
    push('preset', true, { captureIfNotFrozen: autoFreeze, exitFreeze: val === 'none' });
  });

  $('pauseSite').addEventListener('click', () => {
    if (!currentHost) return;
    const next = toggleHostPaused(readSettings('pauseSite'), currentHost);
    writeSettings(next);
    push('pauseSite', true);
  });

  for (const el of document.querySelectorAll('input, select')) {
    if (el.id === 'preset') continue;
    if (el.type === 'range') {
      el.addEventListener('input', () => push(el.id, false));
      el.addEventListener('change', () => push(el.id, true));
    } else {
      el.addEventListener('change', () => push(el.id || el.name, true));
    }
  }

  $('reset').addEventListener('click', () => {
    const keepMode = selectedMode();
    const keepEnabled = $('enabled').checked;
    writeSettings({ ...DEFAULT_SETTINGS, mode: keepMode, enabled: keepEnabled, pausedHosts: currentPausedHosts });
    push('reset', true);
  });

  $('capture').addEventListener('click', () => {
    $('enabled').checked = true;
    const freezeRadio = document.querySelector('input[name=mode][value="freeze"]');
    if (freezeRadio) freezeRadio.checked = true;
    let s = readSettings('capture');
    // Unpause current site automatically when explicitly clicking Capture here.
    if (isHostPaused(s, currentHost)) {
      s = toggleHostPaused(s, currentHost);
      writeSettings(s);
    } else {
      syncOutputs(s);
      syncModeVisibility();
      syncSiteBar(s);
    }
    clearTimeout(saveTimer);
    chrome.storage.local.set({ vuarbit: s });

    $('status').textContent = 'Capturing…';
    sendToTab({ kind: 'vuarbit', type: 'capture', settings: s }, (ok, resp) => {
      if (resp && resp.error === 'cancelled') return;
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

  activeTab((tab) => {
    if (!tab || !isInjectableUrl(tab.url)) {
      $('status').textContent = 'Current tab is a browser-internal page. Open a normal website to use the overlay.';
      return;
    }
    currentHost = extractHost(tab.url);
    syncSiteBar(readSettings('init'));
  });
});
