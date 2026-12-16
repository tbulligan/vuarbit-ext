// Automated checks for Vuarbit Vision Overlay (zero dependencies).
// Run: node tests/check.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('manifest.json valid, minimal permissions, hotkeys, referenced files exist', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.equal(m.manifest_version, 3);
  assert.ok(m.description.length <= 132, `manifest description too long (${m.description.length} > 132)`);
  assert.ok(!m.permissions.includes('tabs'), 'should not request broad "tabs" permission');
  assert.ok(m.permissions.includes('activeTab'));
  assert.ok(m.permissions.includes('storage'));
  assert.ok(m.permissions.includes('scripting'));
  assert.deepEqual(m.content_scripts[0].js, ['shared.js', 'content.js']);
  assert.ok(m.commands['toggle-enabled']);
  assert.ok(m.commands['capture-freeze']);
  assert.ok(m.commands['toggle-hud']);
  const files = [
    m.background.service_worker,
    m.action.default_popup,
    ...Object.values(m.icons || {}),
    ...Object.values((m.action && m.action.default_icon) || {}),
    ...m.content_scripts.flatMap((cs) => cs.js),
    ...m.web_accessible_resources.flatMap((r) => r.resources),
  ];
  for (const f of files) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `missing file referenced in manifest: ${f}`);
  }
  for (const [sz, rel] of Object.entries(m.icons)) {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${rel} invalid PNG header`);
    assert.equal(buf.readUInt32BE(16), Number(sz), `${rel} width mismatch`);
    assert.equal(buf.readUInt32BE(20), Number(sz), `${rel} height mismatch`);
  }
});

test('all JS files parse cleanly', () => {
  for (const f of ['shared.js', 'background.js', 'content.js', 'popup.js']) {
    new vm.Script(read(f), { filename: f });
  }
});

test('UNIFORM_TABLE in content.js matches all 63 uniforms in vision.frag.glsl', () => {
  const frag = read('vision.frag.glsl');
  const shaderUniforms = new Map();
  for (const [, type, name] of frag.matchAll(/^uniform\s+(\w+)\s+(\w+)\s*;/gm)) {
    shaderUniforms.set(name, type);
  }
  const contentJs = read('content.js');
  const tableMatch = contentJs.match(/const UNIFORM_TABLE = \{([\s\S]*?)\};/);
  assert.ok(tableMatch, 'UNIFORM_TABLE not found in content.js');
  const jsUniforms = new Map();
  for (const [, name, kind] of tableMatch[1].matchAll(/(\w+):\s*('tex'|\['[fv]')/g)) {
    jsUniforms.set(name, kind);
  }
  const missingInJs = [...shaderUniforms.keys()].filter((k) => !jsUniforms.has(k));
  const extraInJs = [...jsUniforms.keys()].filter((k) => !shaderUniforms.has(k));
  assert.deepEqual(missingInJs, [], `missing in UNIFORM_TABLE: ${missingInJs.join(', ')}`);
  assert.deepEqual(extraInJs, [], `extra in UNIFORM_TABLE: ${extraInJs.join(', ')}`);
  for (const [name, st] of shaderUniforms) {
    const jt = jsUniforms.get(name);
    const ok =
      (st === 'sampler2D' && jt === "'tex'") ||
      (st === 'float' && jt === "['f'") ||
      (st === 'vec2' && jt === "['v'");
    assert.ok(ok, `uniform type mismatch for ${name}: shader=${st} js=${jt}`);
  }
  assert.equal(shaderUniforms.size, 63);
});

test('shared.js clinical math: Snellen acuity, sawtooth MLN, sanitizeSettings, Machado CVD', () => {
  const ctx = vm.createContext({ URL });
  vm.runInContext(read('shared.js'), ctx);
  const sh = ctx.__vuarbitShared;

  // Acuity LogMAR curve & Snellen formatting
  assert.equal(sh.formatSnellen(0), '20/20');
  assert.equal(sh.formatSnellen(0.77), '20/200');
  assert.equal(sh.formatSnellen(1), '20/400');
  assert.equal(sh.computeAcuityBlurUV(0), 0);
  const bHalf = sh.computeAcuityBlurUV(0.5);
  const b200 = sh.computeAcuityBlurUV(0.77);
  const bFull = sh.computeAcuityBlurUV(1.0);
  assert.ok(bHalf > 0.004 && b200 >= 0.011 && bFull > b200 && bFull <= 0.034);

  // Sawtooth MLN: decelerating slow drift slows down, saccade return peaks at clamp (0.011)
  const earlySlow = sh.sampleMlnWaveform(0.1 / 2.5);
  const lateSlow = sh.sampleMlnWaveform(0.7 / 2.5);
  const fast = sh.sampleMlnWaveform(0.92 / 2.5);
  assert.ok(earlySlow.velUV > lateSlow.velUV, 'slow phase must decelerate');
  assert.ok(fast.velUV > lateSlow.velUV * 2, `expected fast saccade > 2x late slow drift (${fast.velUV} vs ${lateSlow.velUV})`);
  assert.ok(fast.velUV <= 0.011);

  // Sanitization + legacy blurPx migration
  const migrated = sh.sanitizeSettings({ blurPx: 3.25, mode: 'bogus', cvdType: 'bad', astigmatismD: 99 });
  assert.equal(migrated.mode, 'freeze');
  assert.equal(migrated.cvdType, 'none');
  assert.equal(migrated.astigmatismD, 4);
  assert.equal(migrated.acuityLoss, 0.5);

  // Exact Machado/Purkinje rows match vision.frag.glsl
  const frag = read('vision.frag.glsl');
  for (const [type, rows] of Object.entries(sh.CVD_MATRICES)) {
    const val = sh.cvdFilterValue(type, 1);
    const nums = val.split(' ');
    assert.equal(nums.length, 20);
    for (const row of rows) {
      for (const v of row.slice(0, 3)) {
        assert.ok(frag.includes(String(v)), `${type} coeff ${v} missing from vision.frag.glsl`);
      }
    }
  }

  // Clinical presets round-trip & per-site pause helpers
  assert.equal(sh.detectPresetId(sh.DEFAULT_SETTINGS), 'none');
  for (const p of sh.PRESETS) {
    const applied = sh.applyPreset({ enabled: true, mode: 'realtime', pausedHosts: ['example.com'] }, p.id);
    assert.equal(applied.enabled, true);
    assert.equal(applied.mode, p.preferMode || 'realtime');
    assert.deepEqual([...applied.pausedHosts], ['example.com']);
    assert.equal(sh.detectPresetId(applied), p.id, `detectPresetId failed for ${p.id}`);
  }
  assert.equal(sh.applyPreset(sh.DEFAULT_SETTINGS, 'amd').acuityLoss, 0, 'AMD preset must spare peripheral acuity');
  assert.equal(sh.applyPreset(sh.DEFAULT_SETTINGS, 'achromatopsia').albinism, 0, 'Achromatopsia preset must decouple from Ocular Albinism');
  assert.equal(sh.detectPresetId({ glaucoma: 0.33, amd: 0.22 }), 'custom');
  assert.equal(sh.extractHost('https://WWW.YouTube.com/watch?v=1'), 'www.youtube.com');
  assert.equal(sh.extractHost('file:///tmp/a.html'), 'file://');
  assert.equal(sh.extractHost('chrome://extensions'), '');
  const paused = sh.toggleHostPaused(sh.DEFAULT_SETTINGS, 'www.youtube.com');
  assert.equal(sh.isHostPaused(paused, 'www.youtube.com'), true);
  const resumed = sh.toggleHostPaused(paused, 'www.youtube.com');
  assert.equal(sh.isHostPaused(resumed, 'www.youtube.com'), false);
});

function createMockDomEnv(storedSettings = null) {
  const topLayer = [];
  function makeNode(tag) {
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      type: '',
      name: '',
      value: '',
      checked: false,
      title: '',
      textContent: '',
      dataset: {},
      children: [],
      attrs: {},
      style: { filter: '', transform: '', overflowX: '', cssText: '', display: '' },
      parentNode: null,
      popoverOpen: false,
      hidePopoverCount: 0,
      listeners: {},
      shadowRoot: null,
      setAttribute(k, v) {
        this.attrs[k] = String(v);
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      },
      matches(sel) {
        if (sel === ':popover-open') return this.popoverOpen;
        return false;
      },
      showPopover() {
        this.popoverOpen = true;
        const idx = topLayer.indexOf(this);
        if (idx >= 0) topLayer.splice(idx, 1);
        topLayer.push(this);
      },
      hidePopover() {
        this.hidePopoverCount++;
        this.popoverOpen = false;
        const idx = topLayer.indexOf(this);
        if (idx >= 0) topLayer.splice(idx, 1);
      },
      replaceChildren(...items) {
        for (const c of [...this.children]) c.remove();
        for (const it of items) this.appendChild(it);
      },
      attachShadow() {
        this.shadowRoot = makeNode('#shadow-root');
        return this.shadowRoot;
      },
      appendChild(child) {
        if (typeof child === 'string') return child;
        if (child.parentNode) child.remove();
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      append(...items) {
        for (const it of items) this.appendChild(it);
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      },
      querySelector(sel) {
        const match = (n) => {
          const dk = sel.match(/^\[data-key="([^"]+)"\]$/);
          if (dk) return n.dataset && n.dataset.key === dk[1];
          const dout = sel.match(/^\[data-out="([^"]+)"\]$/);
          if (dout) return n.dataset && n.dataset.out === dout[1];
          const drow = sel.match(/^\[data-row="([^"]+)"\]$/);
          if (drow) return n.dataset && n.dataset.row === drow[1];
          const drole = sel.match(/^\[data-role="([^"]+)"\]$/);
          if (drole) return n.dataset && n.dataset.role === drole[1];
          const dmc = sel.match(/^\[data-mode-card="([^"]+)"\]$/);
          if (dmc) return n.dataset && n.dataset.modeCard === dmc[1];
          const rad = sel.match(/^input\[name="([^"]+)"\]\[value="([^"]+)"\]$/);
          if (rad) return n.tagName === 'INPUT' && n.name === rad[1] && n.value === rad[2];
          return false;
        };
        const walk = (n) => {
          if (match(n)) return n;
          for (const c of n.children) {
            const hit = walk(c);
            if (hit) return hit;
          }
          return null;
        };
        return walk(this);
      },
      addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
      },
      dispatch(type) {
        for (const fn of this.listeners[type] || []) fn({ target: this, stopPropagation() {} });
      },
      getContext: () => null,
      get childElementCount() {
        return this.children.length;
      },
    };
    return node;
  }

  const html = makeNode('html');
  const body = makeNode('body');
  const ytPlayer = makeNode('div');
  ytPlayer.id = 'yt-player';
  ytPlayer.style.filter = 'saturate(1.1)';
  ytPlayer.style.transform = 'scale(1)';
  body.appendChild(ytPlayer);
  html.appendChild(body);
  html.style.filter = 'invert(1)';
  html.style.overflowX = 'auto';
  body.style.filter = 'contrast(1.05)';
  body.style.transform = 'translateY(0px)';

  const msgListeners = [];
  const storageListeners = [];
  const docListeners = {};
  let stored = storedSettings ? { vuarbit: storedSettings } : {};

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 2,
    location: { href: 'https://www.youtube.com/watch?v=test' },
    addEventListener() {},
  };

  const docObj = {
    documentElement: html,
    body,
    fullscreenElement: null,
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    getElementById(id) {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const c of n.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(html);
    },
    addEventListener(type, fn) {
      (docListeners[type] ||= []).push(fn);
    },
  };

  const sandbox = {
    window: windowObj,
    document: docObj,
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => msgListeners.push(fn) },
        sendMessage() {},
        getURL: (p) => `chrome-extension://test/${p}`,
        lastError: null,
      },
      storage: {
        local: {
          get: (_k, cb) => cb(stored),
          set: (obj) => { stored = { ...stored, ...obj }; },
        },
        onChanged: { addListener: (fn) => storageListeners.push(fn) },
      },
    },
    performance: { now: () => 100 },
    URL,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    console: { log: () => {}, warn: () => {}, error: () => {} },
  };
  return { sandbox, html, body, ytPlayer, docObj, docListeners, topLayer, msgListeners, getStored: () => stored };
}

test('shared.js + content.js survive double injection and leave host styles untouched when disabled', () => {
  const { sandbox, html, body, msgListeners } = createMockDomEnv({ enabled: false });
  const sharedSrc = read('shared.js');
  const contentSrc = read('content.js');
  const ctx = vm.createContext(sandbox);
  vm.runInContext(sharedSrc, ctx);
  vm.runInContext(contentSrc, ctx);
  vm.runInContext(sharedSrc, ctx);
  vm.runInContext(contentSrc, ctx);

  assert.equal(msgListeners.length, 1);
  assert.equal(html.style.filter, 'invert(1)');
  assert.equal(body.style.filter, 'contrast(1.05)');
  assert.equal(body.style.transform, 'translateY(0px)');
});

test('Realtime mode, fullscreen Top-Layer promotion, HUD & hotkeys work and restore cleanly', () => {
  const { sandbox, html, body, ytPlayer, docObj, docListeners, topLayer, msgListeners, getStored } =
    createMockDomEnv({ enabled: false });
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('shared.js'), ctx);
  vm.runInContext(read('content.js'), ctx);

  // Enable full Realtime suite
  let resp = null;
  msgListeners[0](
    {
      kind: 'vuarbit',
      type: 'apply',
      settings: {
        enabled: true,
        mode: 'realtime',
        acuityLoss: 0.5,
        astigmatismD: 1.5,
        glaucoma: 0.5,
        amd: 0.4,
        cataract: 0.3,
        dr: 0.5,
        rp: 0.4,
        albinism: 0.3,
        floaters: 0.6,
        oscillopsia: true,
        cvdType: 'achromatopsia',
        cvdSeverity: 1,
      },
    },
    {},
    (r) => { resp = r; },
  );
  assert.equal(resp && resp.ok, true);
  assert.equal(html.style.filter, 'invert(1)');
  assert.equal(html.style.overflowX, 'clip', 'MLN in realtime should clip horizontal overflow without breaking sticky');
  assert.equal(body.style.filter, 'contrast(1.05) url(#vuarbit-cvd)');

  const rtHost = html.children.find((n) => n.id === 'vuarbit-realtime');
  assert.ok(rtHost && rtHost.popoverOpen, '#vuarbit-realtime must be promoted to Top Layer');
  const rtOpticalCss = rtHost.children[0] ? rtHost.children[0].style.cssText : '';
  assert.ok(!rtOpticalCss.includes('sepia('), 'achromatopsia must suppress cataract sepia in realtime');
  assert.ok(!rtOpticalCss.includes('255,212,202'), 'achromatopsia must desaturate pink albinism veil in realtime');
  assert.ok(rtOpticalCss.includes('contrast('), 'high acuityLoss must apply contrast sensitivity drop in realtime');

  // Open floating HUD via hotkey command -> must stack ABOVE #vuarbit-realtime in Top Layer
  msgListeners[0]({ kind: 'vuarbit', type: 'command', command: 'toggle-hud' }, {}, () => {});
  const hud = html.children.find((n) => n.id === 'vuarbit-hud');
  assert.ok(hud && hud.popoverOpen, 'HUD should open in Top Layer');
  assert.equal(topLayer[topLayer.length - 1], hud, 'HUD must sit above realtime overlay in Top Layer');
  const hudAxisRow = hud.shadowRoot.querySelector('[data-row="astigmatismAxis"]');
  assert.equal(hudAxisRow.style.display, 'none', 'astigmatismAxis must stay hidden in realtime mode');
  const hudDipRow = hud.shadowRoot.querySelector('[data-row="diplopia"]');
  assert.equal(hudDipRow.style.display, 'none', 'diplopia slider must stay hidden in realtime mode');
  const customOpt = hud.shadowRoot.querySelector('[data-key="preset"]').children.find((o) => o.value === 'custom');
  assert.ok(customOpt && customOpt.disabled && customOpt.hidden, 'Custom preset option must be disabled and hidden');

  // Dragging sliders in HUD while Realtime is active must NEVER hide/re-show HUD popover
  const hidesBeforeDrag = hud.hidePopoverCount;
  const glaucInput = hud.shadowRoot.querySelector('[data-key="glaucoma"]');
  glaucInput.value = '80';
  glaucInput.dispatch('input');
  glaucInput.value = '0';
  glaucInput.dispatch('input');
  glaucInput.value = '40';
  glaucInput.dispatch('change');
  assert.equal(hud.hidePopoverCount, hidesBeforeDrag, 'slider drag must not hide/reopen HUD popover');

  // Smart CVD auto-link in HUD: picking none clears severity; dragging severity activates deutan
  const cvdTypeEl = hud.shadowRoot.querySelector('[data-key="cvdType"]');
  const cvdSevEl = hud.shadowRoot.querySelector('[data-key="cvdSeverity"]');
  cvdTypeEl.value = 'none';
  cvdTypeEl.dispatch('change');
  assert.equal(cvdSevEl.value, '0', 'selecting none must reset cvdSeverity to 0');
  cvdSevEl.value = '60';
  cvdSevEl.dispatch('input');
  assert.equal(cvdTypeEl.value, 'deutan', 'dragging cvdSeverity > 0 from none must auto-select deutan');
  cvdTypeEl.value = 'none';
  cvdTypeEl.dispatch('change');
  cvdTypeEl.value = 'achromatopsia';
  cvdTypeEl.dispatch('change');
  assert.equal(cvdSevEl.value, '100', 'selecting a CVD type at 0% must auto-set severity to 100%');

  // Verify Freeze floaters uniform uses full 0..2.0 clinical VDM range
  assert.ok(read('content.js').includes("setF('uFloaterScale', s.floaters * 2.0)"));

  // Per-site pause in HUD suspends Realtime & restores host styles without turning off globally
  const pauseBtn = hud.shadowRoot.querySelector('[data-role="pauseSite"]');
  pauseBtn.dispatch('click');
  assert.equal(getStored().vuarbit.enabled, true, 'pausing site must keep global enabled=true');
  assert.ok(getStored().vuarbit.pausedHosts.includes('www.youtube.com'));
  assert.equal(body.style.filter, 'contrast(1.05)');
  assert.equal(html.children.find((n) => n.id === 'vuarbit-realtime'), undefined);
  // Pressing Alt+Shift+V on paused site resumes this site
  msgListeners[0]({ kind: 'vuarbit', type: 'command', command: 'toggle-enabled' }, {}, () => {});
  assert.ok(!getStored().vuarbit.pausedHosts.includes('www.youtube.com'));
  assert.ok(html.children.find((n) => n.id === 'vuarbit-realtime'), 'resuming site must restore realtime overlay');

  // Preset selection in HUD applies preset cleanly
  const presetEl = hud.shadowRoot.querySelector('[data-key="preset"]');
  presetEl.value = 'glaucoma';
  presetEl.dispatch('change');
  assert.equal(getStored().vuarbit.glaucoma, 0.65);
  assert.equal(getStored().vuarbit.amd, 0);

  // Low Vision (20/200) in Realtime applies realistic blur (>= 5px at 800px height) + contrast drop
  presetEl.value = 'low_vision';
  presetEl.dispatch('change');
  const lvHost = html.children.find((n) => n.id === 'vuarbit-realtime');
  const lvCss = lvHost && lvHost.children[0] ? lvHost.children[0].style.cssText : '';
  const lvBlurMatch = lvCss.match(/blur\(([0-9.]+)px\)/);
  assert.ok(lvBlurMatch && parseFloat(lvBlurMatch[1]) >= 5.0, `low_vision realtime blur too mild: ${lvCss}`);
  assert.ok(lvCss.includes('contrast('), 'low_vision realtime must include contrast sensitivity drop');

  // Ocular Albinism takes max(acuityPx, albinismPx) instead of summing them
  presetEl.value = 'albinism';
  presetEl.dispatch('change');
  const albHost = html.children.find((n) => n.id === 'vuarbit-realtime');
  const albCss = albHost && albHost.children[0] ? albHost.children[0].style.cssText : '';
  const albBlurMatch = albCss.match(/blur\(([0-9.]+)px\)/);
  assert.ok(albBlurMatch && parseFloat(albBlurMatch[1]) < 3.0, `albinism realtime double-counted blur: ${albCss}`);
  // Re-enable full suite before testing fullscreen below
  msgListeners[0](
    {
      kind: 'vuarbit',
      type: 'apply',
      settings: {
        enabled: true,
        mode: 'realtime',
        acuityLoss: 0.5,
        astigmatismD: 1.5,
        glaucoma: 0.5,
        amd: 0.4,
        cataract: 0.3,
        dr: 0.5,
        rp: 0.4,
        albinism: 0.3,
        floaters: 0.6,
        oscillopsia: true,
        cvdType: 'achromatopsia',
        cvdSeverity: 1,
      },
    },
    {},
    () => {},
  );

  // Simulate entering fullscreen YouTube video
  docObj.fullscreenElement = ytPlayer;
  for (const fn of docListeners.fullscreenchange || []) fn();
  assert.equal(html.style.overflowX, 'auto', '<html> overflowX must restore when entering fullscreen');
  assert.equal(body.style.filter, 'contrast(1.05)', '<body> filter must restore when moving to fullscreenElement');
  assert.equal(ytPlayer.style.filter, 'saturate(1.1) url(#vuarbit-cvd)', 'fullscreenElement must receive CVD filter');
  assert.equal(topLayer[topLayer.length - 1], hud, 'HUD must re-promote above fullscreen + realtime overlay');

  // Toggle OFF via hotkey -> restores fullscreenElement filter & transform cleanly
  msgListeners[0]({ kind: 'vuarbit', type: 'command', command: 'toggle-enabled' }, {}, () => {});
  assert.equal(getStored().vuarbit.enabled, false);
  assert.equal(ytPlayer.style.filter, 'saturate(1.1)');
  assert.equal(ytPlayer.style.transform, 'scale(1)');
  assert.equal(html.children.find((n) => n.id === 'vuarbit-realtime'), undefined);

  // In freeze mode when enabled=true after an Esc exit (!freezeActive), toggle-enabled
  // must stay enabled=true and start a capture rather than silently disabling.
  msgListeners[0](
    { kind: 'vuarbit', type: 'apply', settings: { enabled: true, mode: 'freeze' } },
    {},
    () => {},
  );
  msgListeners[0]({ kind: 'vuarbit', type: 'command', command: 'toggle-enabled' }, {}, () => {});
  assert.equal(getStored().vuarbit.enabled, true, 'toggle-enabled in dismissed freeze mode must capture, not disable');

  // Selecting any preset in Freeze mode (via HUD or apply captureIfNotFrozen) auto-enables and freezes.
  msgListeners[0](
    { kind: 'vuarbit', type: 'apply', settings: { enabled: false, mode: 'freeze' } },
    {},
    () => {},
  );
  presetEl.value = 'low_vision';
  presetEl.dispatch('change');
  assert.equal(getStored().vuarbit.enabled, true, 'picking preset in freeze mode must auto-enable');
  assert.equal(getStored().vuarbit.acuityLoss, 0.77);
  assert.equal(hudDipRow.style.display, '', 'diplopia slider must be visible in freeze mode');

  const asyncCap = msgListeners[0](
    {
      kind: 'vuarbit',
      type: 'apply',
      captureIfNotFrozen: true,
      settings: { enabled: true, mode: 'freeze', glaucoma: 0.65 },
    },
    {},
    () => {},
  );
  assert.equal(asyncCap, true, 'captureIfNotFrozen in uncaptured freeze mode must trigger async capture');
});

test('background.js works in both Chromium SW and Firefox event page & updates ON/II badge', () => {
  for (const hasImportScripts of [true, false]) {
    const badges = [];
    let storageChanged = null;
    const tabs = [
      { id: 1, url: 'https://www.youtube.com/watch?v=1' },
      { id: 2, url: 'https://docs.google.com/doc' },
    ];
    const sandbox = {
      URL,
      chrome: {
        runtime: {
          onInstalled: { addListener() {} },
          onStartup: { addListener() {} },
          onMessage: { addListener() {} },
          lastError: null,
        },
        storage: {
          local: { get: (_k, cb) => cb({ vuarbit: { enabled: true, pausedHosts: ['docs.google.com'] } }) },
          onChanged: { addListener: (fn) => { storageChanged = fn; } },
        },
        tabs: {
          query: (_q, cb) => cb(tabs),
          get: (id, cb) => cb(tabs.find((t) => t.id === id)),
          onActivated: { addListener() {} },
          onUpdated: { addListener() {} },
        },
        action: {
          setBadgeText: (o) => badges.push(o),
          setBadgeBackgroundColor() {},
          setBadgeTextColor() {},
        },
        commands: { onCommand: { addListener() {} } },
      },
    };
    const ctx = vm.createContext(sandbox);
    if (hasImportScripts) {
      sandbox.importScripts = (f) => vm.runInContext(read(f), ctx);
    } else {
      vm.runInContext(read('shared.js'), ctx);
    }
    vm.runInContext(read('background.js'), ctx);
    assert.ok(badges.some((b) => b.tabId === 1 && b.text === 'ON'), 'active tab badge must be ON');
    assert.ok(badges.some((b) => b.tabId === 2 && b.text === 'II'), 'paused tab badge must be II');
    badges.length = 0;
    storageChanged({ vuarbit: { newValue: { enabled: false } } }, 'local');
    assert.ok(badges.some((b) => b.tabId === 1 && b.text === ''), 'disabled badge must clear');
  }
});

test('vision.frag.patch cleanly reproduces vision.frag.glsl from upstream ../vuarbit', () => {
  const upstream = path.resolve(ROOT, '../vuarbit/src/shaders/vision.frag.glsl');
  if (!fs.existsSync(upstream)) {
    console.log('SKIP: upstream ../vuarbit shader not present');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vuarbit-patch-'));
  try {
    fs.copyFileSync(upstream, path.join(tmpDir, 'vision.frag.glsl'));
    execFileSync('patch', ['-p1', '-i', path.join(ROOT, 'vision.frag.patch')], {
      cwd: tmpDir,
      stdio: 'pipe',
    });
    const patched = fs.readFileSync(path.join(tmpDir, 'vision.frag.glsl'), 'utf8');
    assert.equal(patched, read('vision.frag.glsl'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`\nAll ${passed} checks passed.`);
