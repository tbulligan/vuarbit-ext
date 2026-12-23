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
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

await test('manifest.json valid, minimal permissions, hotkeys, referenced files exist', () => {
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

await test('all JS files parse cleanly', () => {
  for (const f of ['shared.js', 'background.js', 'content.js', 'popup.js']) {
    new vm.Script(read(f), { filename: f });
  }
});

await test('UNIFORM_TABLE in content.js matches all 73 uniforms in vision.frag.glsl', () => {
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
  assert.equal(shaderUniforms.size, 73);
});

await test('shared.js clinical math: Snellen acuity, sawtooth MLN, sanitizeSettings, Machado CVD', () => {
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

  // Photophobia & 3.8 Hz infantile nystagmus drive (albinism + rod-only achromatopsia)
  assert.equal(sh.computePhotophobiaDrive({ albinism: 0, cvdType: 'deutan', cvdSeverity: 1 }), 0);
  assert.ok(Math.abs(sh.computePhotophobiaDrive({ cvdType: 'achromatopsia', cvdSeverity: 1 }) - 0.35) < 1e-6);
  assert.ok(Math.abs(sh.computePhotophobiaDrive({ albinism: 0.65, cvdType: 'achromatopsia', cvdSeverity: 1 }) - 0.65) < 1e-6);
  const infZero = sh.sampleInfantileNystagmus(0.05, 0);
  assert.equal(infZero.offsetUV, 0);
  assert.equal(infZero.velUV, 0);
  const infAchrom = sh.sampleInfantileNystagmus(0.065, 0.35);
  const infAlb = sh.sampleInfantileNystagmus(0.065, 0.65);
  assert.ok(Math.abs(infAchrom.offsetUV) > 0.002 && Math.abs(infAlb.offsetUV) > Math.abs(infAchrom.offsetUV));
  assert.ok(infAlb.velUV <= 0.011);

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
    const applied = sh.applyPreset({ enabled: false, mode: 'realtime', pausedHosts: ['example.com'] }, p.id);
    assert.equal(applied.enabled, true);
    assert.equal(applied.mode, p.freezeOnly ? 'freeze' : 'realtime');
    assert.deepEqual([...applied.pausedHosts], ['example.com']);
    assert.equal(sh.detectPresetId(applied), p.id, `detectPresetId failed for ${p.id}`);
  }
  const unpaused = sh.applyPreset({ enabled: false, pausedHosts: ['example.com', 'other.com'] }, 'cataract', 'EXAMPLE.COM');
  assert.equal(unpaused.enabled, true);
  assert.deepEqual([...unpaused.pausedHosts], ['other.com']);
  const unknownPreset = sh.applyPreset({ enabled: false, pausedHosts: ['example.com'] }, 'bogus', 'example.com');
  assert.equal(unknownPreset.enabled, false);
  assert.deepEqual([...unknownPreset.pausedHosts], ['example.com']);
  assert.equal(sh.isNeutralSettings(sh.DEFAULT_SETTINGS), true);
  assert.equal(sh.isNeutralSettings({ cvdType: 'none', cvdSeverity: 0.8 }), true);
  assert.equal(sh.isNeutralSettings({ glaucoma: 0.2 }), false);
  assert.equal(sh.PRESETS.find((p) => p.id === 'glaucoma').label, 'Glaucoma');
  assert.equal(sh.PRESETS.find((p) => p.id === 'cataract').label, 'Cataract');
  assert.equal(sh.getActivePresetLabel(sh.DEFAULT_SETTINGS), '');
  assert.equal(sh.getActivePresetLabel({ amd: 0.65 }), 'Macular AMD (wet)');
  assert.equal(sh.getActivePresetLabel({ glaucoma: 0.33, amd: 0.22 }), 'Custom');
  assert.equal(sh.applyPreset(sh.DEFAULT_SETTINGS, 'amd').acuityLoss, 0, 'AMD preset must spare peripheral acuity');
  assert.equal(sh.applyPreset(sh.DEFAULT_SETTINGS, 'achromatopsia').albinism, 0, 'Achromatopsia preset must decouple from Ocular Albinism');
  assert.equal(sh.applyPreset(sh.DEFAULT_SETTINGS, 'albinism').oscillopsia, false, 'Ocular Albinism uses 3.8 Hz infantile nystagmus, not MLN checkbox');
  const dipPreset = sh.PRESETS.find((p) => p.id === 'diplopia_mln');
  assert.ok(dipPreset && dipPreset.freezeOnly && dipPreset.label === 'Diplopia & Nystagmus');
  assert.equal(sh.detectPresetId({ glaucoma: 0.33, amd: 0.22 }), 'custom');
  assert.equal(sh.extractHost('https://WWW.YouTube.com/watch?v=1'), 'www.youtube.com');
  assert.equal(sh.extractHost('file:///tmp/a.html'), 'file://');
  assert.equal(sh.extractHost('chrome://extensions'), '');
  const paused = sh.toggleHostPaused(sh.DEFAULT_SETTINGS, 'www.youtube.com');
  assert.equal(sh.isHostPaused(paused, 'www.youtube.com'), true);
  assert.equal(sh.canFreezeNow({ ...paused, enabled: true, mode: 'freeze', glaucoma: 0.5 }, 'www.youtube.com'), false);
  const resumed = sh.toggleHostPaused(paused, 'www.youtube.com');
  assert.equal(sh.isHostPaused(resumed, 'www.youtube.com'), false);
  assert.equal(sh.canFreezeNow({ ...resumed, enabled: true, mode: 'freeze', glaucoma: 0.5 }, 'www.youtube.com'), true);
  assert.equal(sh.canFreezeNow({ ...resumed, enabled: true, mode: 'freeze' }, 'www.youtube.com'), false);
});

function createMockDomEnv(storedSettings = null) {
  const topLayer = [];
  let docObj = null;
  function makeNode(tag) {
    const node = {
      tagName: tag.toUpperCase(),
      get ownerDocument() { return docObj; },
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
      style: { filter: '', transform: '', overflowX: '', cursor: '', cssText: '', display: '' },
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
          const radChecked = sel.match(/^input\[name="([^"]+)"\]:checked$/);
          if (radChecked) return n.tagName === 'INPUT' && n.name === radChecked[1] && n.checked;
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

  docObj = {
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

await test('shared.js + content.js survive double injection and leave host styles untouched when disabled', () => {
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

await test('Realtime mode, fullscreen Top-Layer promotion, HUD & hotkeys work and restore cleanly', () => {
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
  assert.equal(html.style.overflowX, 'auto', 'realtime must never mutate <html> overflowX (breaks Chromium backdrop-filter)');
  assert.equal(body.style.transform, 'translateY(0px)', 'realtime must never mutate <body> transform (oscillopsia is Freeze-only)');
  assert.equal(body.style.filter, 'contrast(1.05) url(#vuarbit-cvd)');

  const rtHost = html.children.find((n) => n.id === 'vuarbit-realtime');
  assert.ok(rtHost && rtHost.popoverOpen, '#vuarbit-realtime must be promoted to Top Layer');
  assert.ok(!rtHost.style.cssText.includes('overflow:hidden'), '#vuarbit-realtime must avoid overflow:hidden clip around backdrop-filter');
  const rtOpticalCss = rtHost.children[0] ? rtHost.children[0].style.cssText : '';
  const rtVeilCss = rtHost.children[1] ? rtHost.children[1].style.cssText : '';
  assert.ok(!rtOpticalCss.includes('background:'), 'backdrop-filter and gradient veil must sit on separate layers');
  const bfMatch = rtOpticalCss.match(/backdrop-filter:([^;]+)/);
  assert.ok(bfMatch && (bfMatch[1].match(/contrast\(/g) || []).length === 1, 'optical backdrop-filter should emit a single combined contrast()');
  assert.ok(!rtOpticalCss.includes('sepia('), 'achromatopsia must suppress cataract sepia in realtime');
  assert.ok(!rtVeilCss.includes('255,212,202'), 'achromatopsia must desaturate pink albinism veil in realtime');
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
  const hudOscRow = hud.shadowRoot.querySelector('[data-row="oscillopsia"]');
  assert.equal(hudOscRow.style.display, 'none', 'oscillopsia toggle must stay hidden in realtime mode');
  const hudCapBtn = hud.shadowRoot.querySelector('[data-role="capture"]');
  assert.equal(hudCapBtn.style.display, 'none', 'HUD capture button must stay hidden in realtime mode');
  const hudFreezeSec = hud.shadowRoot.querySelector('[data-role="freezeSec"]');
  assert.equal(hudFreezeSec.style.display, 'none', 'HUD freeze section must stay hidden in realtime mode');
  const hudPresetOptsRt = hud.shadowRoot.querySelector('[data-key="preset"]').children;
  assert.ok(!hudPresetOptsRt.some((o) => o.value === 'diplopia_mln'), 'diplopia_mln must not be a top-level enabled option in realtime mode');
  const freezeGrp = hudPresetOptsRt.find((o) => o.tagName === 'OPTGROUP' && o.label === 'Freeze mode only');
  const dipOptRt = freezeGrp && freezeGrp.children.find((o) => o.value === 'diplopia_mln');
  assert.ok(dipOptRt && dipOptRt.disabled, 'diplopia_mln must appear disabled under Freeze mode only optgroup in realtime');
  const noneOpt = hudPresetOptsRt.find((o) => o.value === 'none');
  assert.ok(noneOpt && noneOpt.disabled && noneOpt.hidden, 'Select a preset… placeholder must be disabled and hidden');
  const customOpt = hudPresetOptsRt.find((o) => o.value === 'custom');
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
  // Glaucoma preset in Realtime reaches full 1.0 opaque core plateaus without layer opacity throttling
  const glaucHost = html.children.find((n) => n.id === 'vuarbit-realtime');
  const glaucLayer = glaucHost && glaucHost.children[0];
  assert.ok(glaucLayer && glaucLayer.style.cssText.includes('backdrop-filter:blur('), 'glaucoma realtime must apply backdrop-filter blur');
  assert.ok(!glaucLayer.style.cssText.includes('opacity:'), 'glaucoma realtime must not throttle layer opacity');
  assert.ok(!glaucLayer.style.cssText.includes('background:'), 'glaucoma realtime must keep background off backdrop-filter node');
  assert.ok(glaucLayer.style.maskImage.includes('rgba(0,0,0,1.00) 52%'), 'glaucoma realtime mask must include solid opaque plateaus');
  assert.equal((glaucLayer.style.maskImage.match(/radial-gradient\(/g) || []).length, 6, 'glaucoma 0.65 must include bilateral superior/inferior lobes + concentric constriction');
  // Low glaucoma (<=0.11) leaves maskParts empty -> must not mount unmasked backdrop-filter; 1.0 skips blur under solid black
  msgListeners[0]({ kind: 'vuarbit', type: 'apply', settings: { enabled: true, mode: 'realtime', glaucoma: 0.05 } }, {}, () => {});
  assert.equal(glaucHost.children.length, 0, 'low glaucoma with empty maskParts must not mount unmasked blur layer');
  msgListeners[0]({ kind: 'vuarbit', type: 'apply', settings: { enabled: true, mode: 'realtime', glaucoma: 1 } }, {}, () => {});
  assert.equal(glaucHost.children.length, 1, 'glaucoma 1.0 must skip backdrop-filter behind opaque black');
  assert.ok(!glaucHost.children[0].style.cssText.includes('backdrop-filter'), 'glaucoma 1.0 layer must be black fill only');

  // Low Vision (20/200) in Realtime applies realistic blur (>= 5px at 800px height) + contrast drop
  presetEl.value = 'low_vision';
  presetEl.dispatch('change');
  const lvHost = html.children.find((n) => n.id === 'vuarbit-realtime');
  const lvCss = lvHost && lvHost.children[0] ? lvHost.children[0].style.cssText : '';
  const lvBlurMatch = lvCss.match(/blur\(([0-9.]+)px\)/);
  assert.ok(lvBlurMatch && parseFloat(lvBlurMatch[1]) >= 5.0, `low_vision realtime blur too mild: ${lvCss}`);
  assert.ok(lvCss.includes('contrast('), 'low_vision realtime must include contrast sensitivity drop');

  // Ocular Albinism takes max(acuityPx, albinismPx), separates veil from backdrop-filter, and leaves body.transform untouched
  presetEl.value = 'albinism';
  presetEl.dispatch('change');
  const albHost = html.children.find((n) => n.id === 'vuarbit-realtime');
  const albCss = albHost && albHost.children[0] ? albHost.children[0].style.cssText : '';
  const albBlurMatch = albCss.match(/blur\(([0-9.]+)px\)/);
  assert.ok(albBlurMatch && parseFloat(albBlurMatch[1]) < 3.0, `albinism realtime double-counted blur: ${albCss}`);
  assert.equal(body.style.transform, 'translateY(0px)', 'albinism realtime must not transform body');
  assert.equal(html.style.overflowX, 'auto', 'albinism realtime must not clip html');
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

  // Neutral settings in Freeze mode must refuse to freeze a blank passthrough frame.
  let neutralCapResp = null;
  msgListeners[0](
    { kind: 'vuarbit', type: 'capture', settings: { enabled: true, mode: 'freeze' } },
    {},
    (r) => { neutralCapResp = r; },
  );
  assert.equal(neutralCapResp && neutralCapResp.ok, false);
  assert.equal(neutralCapResp && neutralCapResp.error, 'neutral');
  assert.equal(html.style.cursor, '', 'neutral capture refusal must not leave progress cursor');

  // In freeze mode when enabled=true after an Esc exit (!freezeActive) with an active condition,
  // toggle-enabled must stay enabled=true and start a capture rather than silently disabling.
  msgListeners[0](
    { kind: 'vuarbit', type: 'apply', settings: { enabled: true, mode: 'freeze', glaucoma: 0.65 } },
    {},
    () => {},
  );
  msgListeners[0]({ kind: 'vuarbit', type: 'command', command: 'toggle-enabled' }, {}, () => {});
  assert.equal(getStored().vuarbit.enabled, true, 'toggle-enabled in dismissed freeze mode must capture, not disable');

  // Selecting any preset with Vision Overlay OFF in Realtime mode auto-enables and unpauses site.
  msgListeners[0](
    { kind: 'vuarbit', type: 'apply', settings: { enabled: false, mode: 'realtime', pausedHosts: ['www.youtube.com'] } },
    {},
    () => {},
  );
  presetEl.value = 'cataract';
  presetEl.dispatch('change');
  assert.equal(getStored().vuarbit.enabled, true, 'picking preset in realtime mode must auto-enable');
  assert.equal(getStored().vuarbit.cataract, 0.68);
  assert.ok(!getStored().vuarbit.pausedHosts.includes('www.youtube.com'), 'picking preset in realtime mode must unpause current site');
  assert.ok(html.children.find((n) => n.id === 'vuarbit-realtime'), 'picking preset in realtime mode must mount realtime overlay');

  // Selecting any preset in Freeze mode (via HUD or apply captureIfNotFrozen) auto-enables and freezes.
  msgListeners[0](
    { kind: 'vuarbit', type: 'apply', settings: { enabled: false, mode: 'freeze' } },
    {},
    () => {},
  );
  assert.equal(hudCapBtn.style.display, '', 'HUD capture button must be visible in freeze mode');
  assert.equal(hudCapBtn.disabled, true, 'HUD capture button must be disabled when neutral');
  presetEl.value = 'low_vision';
  presetEl.dispatch('change');
  assert.equal(hudCapBtn.disabled, false, 'HUD capture button must enable once condition is active');
  assert.equal(hudFreezeSec.style.display, '', 'HUD freeze section must be visible in freeze mode');
  assert.equal(getStored().vuarbit.enabled, true, 'picking preset in freeze mode must auto-enable');
  assert.equal(getStored().vuarbit.acuityLoss, 0.77);
  assert.equal(hudDipRow.style.display, '', 'diplopia slider must be visible in freeze mode');
  assert.equal(hudOscRow.style.display, '', 'oscillopsia toggle must be visible in freeze mode');
  assert.ok(
    hud.shadowRoot.querySelector('[data-key="preset"]').children.some((o) => o.value === 'diplopia_mln'),
    'diplopia_mln preset must be available in freeze mode',
  );

  // Starting capture shows Freezing… pill & progress cursor; Esc / exitFreeze cleans them up
  const freezingPill = html.children.find((n) => n.id === 'vuarbit-freezing');
  assert.ok(freezingPill && freezingPill.popoverOpen, 'Freezing… pill must show in Top Layer during capture init');
  assert.equal(html.style.cursor, 'progress', 'cursor must switch to progress while freezing');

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

  // Closing HUD then pressing Esc aborts in-flight capture and cleans up Freezing… pill + cursor
  msgListeners[0]({ kind: 'vuarbit', type: 'command', command: 'toggle-hud' }, {}, () => {});
  for (const fn of docListeners.keydown || []) fn({ key: 'Escape' });
  assert.equal(freezingPill.popoverOpen, false, 'Esc abort must hide Freezing… pill');
  assert.equal(html.style.cursor, '', 'Esc abort must restore document cursor');

  // Toggling Vision Overlay ON in HUD while in Freeze mode with an active condition triggers capture
  msgListeners[0]({ kind: 'vuarbit', type: 'command', command: 'toggle-hud' }, {}, () => {});
  msgListeners[0](
    { kind: 'vuarbit', type: 'apply', settings: { enabled: false, mode: 'freeze', glaucoma: 0.65 } },
    {},
    () => {},
  );
  const hudEnabledCb = hud.shadowRoot.querySelector('[data-key="enabled"]');
  hudEnabledCb.checked = true;
  hudEnabledCb.dispatch('change');
  assert.equal(html.style.cursor, 'progress', 'toggling HUD Vision Overlay ON in Freeze mode must start capture');

  // Switching HUD mode from Realtime -> Freeze while active & non-neutral immediately triggers capture
  msgListeners[0](
    { kind: 'vuarbit', type: 'apply', settings: { enabled: true, mode: 'realtime', cataract: 0.68 } },
    {},
    () => {},
  );
  assert.equal(html.style.cursor, '', 'switching to Realtime must clear progress cursor');
  const hudFreezeRadio = hud.shadowRoot.querySelector('input[name="hud-mode"][value="freeze"]');
  const hudRtRadio = hud.shadowRoot.querySelector('input[name="hud-mode"][value="realtime"]');
  hudRtRadio.checked = false;
  hudFreezeRadio.checked = true;
  hudFreezeRadio.dispatch('change');
  assert.equal(html.style.cursor, 'progress', 'switching HUD Realtime -> Freeze while active must start capture');

  // Resuming a paused site in HUD while in Freeze mode with an active condition triggers capture
  pauseBtn.dispatch('click'); // pause
  assert.equal(html.style.cursor, '', 'pausing site must abort capture & clear cursor');
  pauseBtn.dispatch('click'); // resume
  assert.equal(html.style.cursor, 'progress', 'resuming site in Freeze mode must immediately start capture');
});

await test('Freeze mode drives 3.8 Hz infantile nystagmus for Achromatopsia and shows persistent Frozen pill', async () => {
  const { sandbox, html, topLayer, msgListeners } = createMockDomEnv({ enabled: false });
  const uniforms = {};
  let maxMlnOffset = 0;
  let maxMlnVel = 0;
  const rafQueue = [];
  let nowMs = 100;
  sandbox.performance = { now: () => nowMs };
  sandbox.requestAnimationFrame = (fn) => {
    rafQueue.push(fn);
    return rafQueue.length;
  };
  sandbox.fetch = async () => ({ ok: true, text: async () => read('vision.frag.glsl') });

  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, STATIC_DRAW: 6, FLOAT: 7, TEXTURE0: 10, TEXTURE1: 11, TEXTURE2: 12, TEXTURE3: 13,
    TEXTURE_2D: 14, TEXTURE_MIN_FILTER: 15, TEXTURE_MAG_FILTER: 16, TEXTURE_WRAP_S: 17, TEXTURE_WRAP_T: 18,
    LINEAR: 19, NEAREST: 20, CLAMP_TO_EDGE: 21, RGBA: 22, SRGB8_ALPHA8: 23, UNSIGNED_BYTE: 24,
    FRAMEBUFFER: 25, COLOR_ATTACHMENT0: 26, FRAMEBUFFER_COMPLETE: 27, TRIANGLE_STRIP: 28,
    UNPACK_FLIP_Y_WEBGL: 29,
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true,
    createProgram: () => ({}), attachShader() {}, bindAttribLocation() {}, linkProgram() {},
    getProgramParameter: () => true, useProgram() {}, createBuffer: () => ({}), bindBuffer() {},
    bufferData() {}, enableVertexAttribArray() {}, vertexAttribPointer() {},
    createTexture: () => ({}), activeTexture() {}, bindTexture() {}, texParameteri() {}, texImage2D() {},
    createFramebuffer: () => ({}), bindFramebuffer() {}, framebufferTexture2D() {},
    checkFramebufferStatus: () => 27, viewport() {}, pixelStorei() {}, drawArrays() {},
    getUniformLocation: (_p, name) => name,
    uniform1i(loc, v) { uniforms[loc] = v; },
    uniform1f(loc, v) {
      uniforms[loc] = v;
      if (loc === 'uMlnVelUV') maxMlnVel = Math.max(maxMlnVel, Math.abs(v));
    },
    uniform2f(loc, x, y) {
      uniforms[loc] = [x, y];
      if (loc === 'uMlnOffsetUV') maxMlnOffset = Math.max(maxMlnOffset, Math.abs(x));
    },
  };

  const origCreate = sandbox.document.createElement;
  sandbox.document.createElement = (tag) => {
    const n = origCreate(tag);
    if (tag === 'canvas') n.getContext = (type) => (type === 'webgl2' ? mockGl : null);
    return n;
  };

  const createdImages = [];
  sandbox.Image = class MockImage {
    constructor() {
      this.width = 1280;
      this.height = 800;
      createdImages.push(this);
    }
    set src(v) {
      this._src = v;
      queueMicrotask(() => { if (this.onload) this.onload(); });
    }
  };

  sandbox.chrome.runtime.sendMessage = (_msg, cb) => {
    cb({ dataUrl: 'data:image/png;base64,AA==' });
  };

  const glErrors = [];
  sandbox.console = { log: () => {}, warn: (...a) => glErrors.push(a.join(' ')), error: (...a) => glErrors.push(a.join(' ')) };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('shared.js'), ctx);
  vm.runInContext(read('content.js'), ctx);

  let capDone = null;
  msgListeners[0](
    {
      kind: 'vuarbit',
      type: 'capture',
      settings: { enabled: true, mode: 'freeze', cvdType: 'achromatopsia', cvdSeverity: 1, acuityLoss: 0.54 },
    },
    {},
    (r) => { capDone = r; },
  );

  // Flush initGL promise + two rAFs for waitTwoFrames + captureVisibleTab + Image.onload + renderLoop tick
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setImmediate(r));
    const batch = rafQueue.splice(0, rafQueue.length);
    for (const fn of batch) {
      nowMs += 65;
      fn(nowMs);
    }
    await new Promise((r) => setImmediate(r));
  }

  assert.equal(glErrors.length, 0, `unexpected errors: ${glErrors.join('; ')}`);
  assert.equal(capDone && capDone.ok, true, `achromatopsia freeze capture must succeed (got ${JSON.stringify(capDone)})`);
  assert.ok(maxMlnOffset > 0.004,
    `achromatopsia freeze must drive non-zero uMlnOffsetUV peak, got ${maxMlnOffset}`);
  assert.ok(maxMlnVel > 0.005, `achromatopsia freeze must drive uMlnVelUV > 0, got ${maxMlnVel}`);
  const pill = html.children.find((n) => n.id === 'vuarbit-freezing');
  const canvas = html.children.find((n) => n.id === 'vuarbit-overlay');
  assert.ok(pill && pill.popoverOpen, 'Frozen status pill must remain visible while frozen');
  assert.ok(topLayer.indexOf(pill) > topLayer.indexOf(canvas), 'Frozen pill must stack above freeze canvas');
  const pillTextNode = pill.shadowRoot.children[1].children[1];
  assert.equal(pillTextNode.textContent, 'Achromatopsia (Monochrome) · Frozen · Click or Esc to exit');

  // Updating sliders while frozen updates the pill label live without exiting Freeze
  msgListeners[0](
    {
      kind: 'vuarbit',
      type: 'apply',
      settings: { enabled: true, mode: 'freeze', cvdType: 'achromatopsia', cvdSeverity: 1, acuityLoss: 0.54, glaucoma: 0.3 },
    },
    {},
    () => {},
  );
  assert.equal(pillTextNode.textContent, 'Custom · Frozen · Click or Esc to exit');
});

await test('popup.js populates Realtime Freeze-only optgroup, guards neutral capture, and triggers capture on toggle ON', () => {
  const byId = new Map();
  const docListeners = {};
  const sentMessages = [];
  let stored = { vuarbit: { enabled: false, mode: 'freeze' } };

  let popupDoc = null;
  function makeEl(tag, id = '') {
    const el = {
      tagName: tag.toUpperCase(),
      get ownerDocument() { return popupDoc; },
      id,
      type: '',
      name: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      label: '',
      textContent: '',
      style: { display: '' },
      classList: { toggle() {} },
      children: [],
      parentElement: null,
      listeners: {},
      appendChild(c) {
        c.parentElement = this;
        this.children.push(c);
        return c;
      },
      replaceChildren(...items) {
        this.children = [];
        for (const it of items) this.appendChild(it);
      },
      querySelector(sel) {
        if (sel === 'output') return this.children.find((c) => c.tagName === 'OUTPUT') || null;
        return null;
      },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      dispatch(type) { for (const fn of this.listeners[type] || []) fn({ target: this }); },
    };
    if (id) byId.set(id, el);
    return el;
  }

  for (const id of [
    'reset', 'masterToggle', 'enabledBadge', 'siteBar', 'siteHost', 'pauseSite',
    'preset', 'cvdType', 'freezeOnly', 'realtimeOnly', 'astigAxisRow', 'capture', 'status',
  ]) {
    makeEl(id === 'preset' || id === 'cvdType' ? 'select' : 'div', id);
  }
  const enabledEl = makeEl('input', 'enabled'); enabledEl.type = 'checkbox';
  const oscEl = makeEl('input', 'oscillopsia'); oscEl.type = 'checkbox';
  const modeFreeze = makeEl('input'); modeFreeze.type = 'radio'; modeFreeze.name = 'mode'; modeFreeze.value = 'freeze'; modeFreeze.checked = true;
  const modeRt = makeEl('input'); modeRt.type = 'radio'; modeRt.name = 'mode'; modeRt.value = 'realtime';
  const rangeIds = [
    'acuityLoss', 'glaucoma', 'amd', 'cataract', 'dr', 'rp',
    'albinism', 'floaters', 'cvdSeverity', 'diplopia', 'astigmatismD', 'astigmatismAxis',
  ];
  const allInputs = [enabledEl, oscEl, modeFreeze, modeRt, byId.get('preset'), byId.get('cvdType')];
  for (const id of rangeIds) {
    const row = makeEl('label');
    const inp = makeEl('input', id);
    inp.type = 'range';
    inp.value = id === 'astigmatismAxis' ? '90' : '0';
    const out = makeEl('output');
    row.appendChild(inp);
    row.appendChild(out);
    allInputs.push(inp);
  }

  popupDoc = {
    createElement: (t) => makeEl(t),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => {
      if (sel === 'input[name=mode]:checked') return modeRt.checked ? modeRt : modeFreeze;
      if (sel === 'input[name=mode][value="freeze"]') return modeFreeze;
      if (sel === 'input[name=mode][value="realtime"]') return modeRt;
      return null;
    },
    querySelectorAll: () => allInputs,
    addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); },
  };

  const sandbox = {
    document: popupDoc,
    URL,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    chrome: {
      runtime: { lastError: null },
      storage: {
        local: {
          get: (_k, cb) => cb(stored),
          set: (o) => { stored = { ...stored, ...o }; },
        },
        onChanged: { addListener() {} },
      },
      tabs: {
        query: (_q, cb) => cb([{ id: 7, url: 'https://en.wikipedia.org/wiki/Diplopia' }]),
        sendMessage: (_id, payload, cb) => { sentMessages.push(payload); cb({ ok: true }); },
      },
      scripting: { executeScript: (_o, cb) => cb() },
    },
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('shared.js'), ctx);
  vm.runInContext(read('popup.js'), ctx);
  for (const fn of docListeners.DOMContentLoaded || []) fn();

  // Neutral capture click refused with hint and zero messages sent; button disabled when neutral
  assert.equal(byId.get('capture').disabled, true, 'popup capture button must be disabled when neutral');
  assert.equal(byId.get('capture').style.display, '', 'popup capture button must be visible in freeze mode');
  byId.get('capture').dispatch('click');
  assert.equal(sentMessages.length, 0, 'neutral popup capture must not message tab');
  assert.ok(byId.get('status').textContent.includes('Pick a preset'));

  // popup.html places #capture directly below #preset and above fieldsets
  const popupHtml = read('popup.html');
  const presetPos = popupHtml.indexOf('id="preset"');
  const capturePos = popupHtml.indexOf('id="capture"');
  const firstFieldsetPos = popupHtml.indexOf('<fieldset>');
  assert.ok(presetPos > 0 && capturePos > presetPos && capturePos < firstFieldsetPos,
    'popup.html must place #capture directly below #preset and above sliders');

  // Switching to Realtime puts diplopia_mln disabled inside Freeze mode only optgroup and hides #capture
  modeFreeze.checked = false;
  modeRt.checked = true;
  modeRt.dispatch('change');
  assert.equal(byId.get('capture').style.display, 'none', 'popup capture button must hide in realtime mode');
  const rtChildren = byId.get('preset').children;
  const grp = rtChildren.find((c) => c.tagName === 'OPTGROUP' && c.label === 'Freeze mode only');
  assert.ok(grp && grp.children.some((o) => o.value === 'diplopia_mln' && o.disabled));

  // Selecting a preset in Realtime while OFF auto-enables Vision Overlay without capturing
  byId.get('pauseSite').dispatch('click'); // pause en.wikipedia.org while OFF
  sentMessages.length = 0;
  byId.get('preset').value = 'cataract';
  byId.get('preset').dispatch('change');
  assert.equal(enabledEl.checked, true, 'picking preset in realtime popup must switch Vision Overlay ON');
  assert.equal(byId.get('capture').disabled, false, 'popup capture button must enable once preset is active');
  assert.equal(sentMessages[0] && sentMessages[0].settings.enabled, true);
  assert.ok(!sentMessages[0].captureIfNotFrozen, 'picking preset in realtime popup must not trigger freeze capture');
  assert.ok(!sentMessages[0].settings.pausedHosts.includes('en.wikipedia.org'),
    'picking preset in realtime popup must unpause current site');
  enabledEl.checked = false;
  enabledEl.dispatch('change');

  // Switching back to Freeze, setting glaucoma, and toggling Vision Overlay ON sends captureIfNotFrozen
  modeRt.checked = false;
  modeFreeze.checked = true;
  modeFreeze.dispatch('change');
  byId.get('glaucoma').value = '65';
  sentMessages.length = 0;
  enabledEl.checked = true;
  enabledEl.dispatch('change');
  assert.equal(sentMessages[0] && sentMessages[0].captureIfNotFrozen, true,
    'toggling Vision Overlay ON in Freeze mode with active condition must capture');

  // Switching Realtime -> Freeze while enabled & non-neutral immediately sends captureIfNotFrozen
  modeFreeze.checked = false;
  modeRt.checked = true;
  modeRt.dispatch('change');
  sentMessages.length = 0;
  modeRt.checked = false;
  modeFreeze.checked = true;
  modeFreeze.dispatch('change');
  assert.equal(sentMessages[0] && sentMessages[0].captureIfNotFrozen, true,
    'switching popup Realtime -> Freeze while active must immediately capture');

  // Pausing then resuming site in Freeze mode triggers captureIfNotFrozen on resume only
  sentMessages.length = 0;
  byId.get('pauseSite').dispatch('click'); // pause
  assert.ok(!sentMessages[0].captureIfNotFrozen, 'pausing site must not capture');
  sentMessages.length = 0;
  byId.get('pauseSite').dispatch('click'); // resume
  assert.equal(sentMessages[0] && sentMessages[0].captureIfNotFrozen, true,
    'resuming paused site in Freeze mode must immediately capture');

  // Clicking Reset sends exitFreeze: true
  sentMessages.length = 0;
  byId.get('reset').dispatch('click');
  assert.equal(sentMessages[0] && sentMessages[0].exitFreeze, true, 'Reset must exit Freeze');
});

await test('background.js works in both Chromium SW and Firefox event page & updates ON/II badge', () => {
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

await test('vision.frag.patch cleanly reproduces vision.frag.glsl from upstream ../vuarbit', () => {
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
