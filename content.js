// Vuarbit Vision Overlay — content script.
// Two modes:
//   freeze   — capture the page once, run the real vision.frag.glsl shader on
//              it via WebGL1, show the result full-screen. Click or Esc to exit.
//   realtime — no capture (avoids the capture/overlay feedback loop). Approximates
//              conditions with CSS filters + SVG feColorMatrix + gradient masks.

const CVD_TYPES = { none: 0, deutan: 1, protan: 2, tritan: 3, achromatopsia: 4 };

// Machado-style matrices, RGB rows (5 columns each: R G B A offset).
const CVD_MATRICES = {
  protan: [[0.567, 0.433, 0, 0, 0], [0.558, 0.442, 0, 0, 0], [0, 0.242, 0.758, 0, 0]],
  deutan: [[0.625, 0.375, 0, 0, 0], [0.7, 0.3, 0, 0, 0], [0, 0.3, 0.7, 0, 0]],
  tritan: [[0.95, 0.05, 0, 0, 0], [0, 0.433, 0.567, 0, 0], [0, 0.475, 0.525, 0, 0]],
  achromatopsia: [
    [0.213, 0.715, 0.072, 0, 0],
    [0.213, 0.715, 0.072, 0, 0],
    [0.213, 0.715, 0.072, 0, 0],
  ],
};

const DEFAULT_SETTINGS = {
  enabled: false,
  mode: 'freeze', // 'freeze' | 'realtime'
  blurPx: 0, // realtime acuity blur, CSS px
  glaucoma: 0,
  amd: 0,
  cataract: 0,
  dr: 0,
  rp: 0,
  albinism: 0,
  cvdType: 'none',
  cvdSeverity: 0,
  diplopia: 0, // freeze only, 0-1 scales the Frut -2.8°/+0.3° split (popup sends 0-1)
  oscillopsia: false, // freeze only, MLN-style 2.5 Hz drift
};

let settings = { ...DEFAULT_SETTINGS };
let freezeActive = false;
let shaderSource = null;
let gl = null;
let glProgram = null;
let uniformLocs = null;
let texColor = null;
let texDepth = null;
let texBlur = null;
let blurCanvas = null;
let rafId = 0;
let t0 = 0;

// ---------------------------------------------------------------- UI scaffolding

function ensureOverlayCanvas() {
  let c = document.getElementById('vuarbit-overlay');
  if (c) return c;
  c = document.createElement('canvas');
  c.id = 'vuarbit-overlay';
  c.style.cssText =
    'position:fixed;left:0;top:0;width:100vw;height:100vh;' +
    'z-index:2147483647;display:none;cursor:pointer;';
  document.documentElement.appendChild(c);
  c.addEventListener('click', exitFreeze);
  return c;
}

function removeOverlayCanvas() {
  const c = document.getElementById('vuarbit-overlay');
  if (c) c.remove();
}

// ---------------------------------------------------------------- freeze mode (WebGL + vision.frag)

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Uniform table mirrors optics.js defaults, neutralized for a flat page:
// no lens, no glasses, emmetropic acuity, depth pinned to far plane.
// 'f' = float, 'v' = vec2.
const UNIFORM_TABLE = {
  tColorOD: 'tex', tBlurOD: 'tex', tDepthOD: 'tex', tColorNonDom: 'tex', tDepthNonDom: 'tex',
  uHasNonDomRT: ['f', 0], uNear: ['f', 0.02], uFar: ['f', 30], uAspect: ['f', 1], uTime: ['f', 0],
  uGlassesOn: ['f', 0], uGlassesSlide: ['f', 0], uGlassesHand: ['f', 0], uGlassesBounce: ['f', 0],
  uSquint: ['f', 0], uEyelidClose: ['f', 0], uEyelidLight: ['f', 0.35], uAmbientLight: ['f', 1],
  uFatigue: ['f', 0], uOcclOD: ['f', 0], uOcclNonDom: ['f', 0], uFocusEffort: ['f', 0],
  uCompareNormal: ['f', 0], uMlnOffsetUV: ['v', 0, 0], uMlnVelUV: ['f', 0], uEyeOffset: ['v', 0, 0],
  uExposure: ['f', 1], uResolution: ['v', 1, 1], uLensProfile: ['f', 0], uEyeAphakia: ['f', 0],
  uAccomVerg: ['f', 0.263], uFrameShape: ['f', 0], uFrameColor: ['f', 0], uLensPowerD: ['f', 0],
  uEffLensPowerD: ['f', 0], uNearAddD: ['f', 0], uLensCylD: ['f', 0], uLensAxisRad: ['f', 0],
  uMyopiaD: ['f', 0], uPresbyopiaD: ['f', 0], uAstigmatismD: ['f', 0], uAstigmatismAxisRad: ['f', 0],
  uDomIsOS: ['f', 0], uAcuityBlurDom: ['f', 0], uAcuityBlurNonDom: ['f', 0],
  uDiplopiaTan: ['v', 0, 0], uPhospheneScale: ['f', 0], uFloaterScale: ['f', 0],
  uFloaterLag: ['v', 0, 0], uFloaterLagSlow: ['v', 0, 0], uGlaucoma: ['f', 0], uAmd: ['f', 0],
  uAlbinism: ['f', 0], uCataract: ['f', 0], uDiabeticRetinopathy: ['f', 0],
  uRetinitisPigmentosa: ['f', 0], uCvdType: ['f', 0], uCvdSeverity: ['f', 0],
  uOsExtraMyopiaD: ['f', 0], uOsResidualCylD: ['f', 0], uIolHalo: ['f', 0], uDazzle: ['f', 0],
  uPassthrough: ['f', 0],
};

async function loadShader() {
  if (shaderSource != null) return shaderSource;
  const url = chrome.runtime.getURL('vision.frag.glsl');
  const res = await fetch(url);
  shaderSource = await res.text();
  return shaderSource;
}

function compile(gl2, type, src) {
  const sh = gl2.createShader(type);
  gl2.shaderSource(sh, src);
  gl2.compileShader(sh);
  if (!gl2.getShaderParameter(sh, gl2.COMPILE_STATUS)) {
    throw new Error('shader compile failed: ' + gl2.getShaderInfoLog(sh));
  }
  return sh;
}

function initGL(canvas) {
  if (gl) return;
  gl = canvas.getContext('webgl', { antialias: false, preserveDrawingBuffer: false });
  if (!gl) throw new Error('WebGL unavailable');

  loadShader().then((src) => {
    // vision.frag.glsl is GLSL ES 1.00 with no precision line (Three.js added it).
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, 'precision highp float;\n' + src));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('program link failed: ' + gl.getProgramInfoLog(prog));
    }
    glProgram = prog;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    uniformLocs = {};
    for (const name of Object.keys(UNIFORM_TABLE)) {
      uniformLocs[name] = gl.getUniformLocation(prog, name);
    }

    // Color texture: replaced on every capture.
    texColor = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texColor);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Flat page has no depth buffer. A constant far-plane depth (1.0) keeps
    // depth-driven effects (defocus, near-zone lens logic) inert.
    texDepth = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texDepth);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    // [vuarbit-ext] tBlurOD gets its own genuinely blurred texture (unit 2).
    // The shader's filling-in / scatter taps sample it with small UV offsets
    // expecting a blurred image; sharing the sharp capture made every offset
    // tap a visible displaced copy (ghost double-images, e.g. glaucoma).
    texBlur = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, texBlur);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([128, 128, 128, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    if (uniformLocs.tColorOD) gl.uniform1i(uniformLocs.tColorOD, 0);
    if (uniformLocs.tBlurOD) gl.uniform1i(uniformLocs.tBlurOD, 2);
    if (uniformLocs.tDepthOD) gl.uniform1i(uniformLocs.tDepthOD, 1);
    if (uniformLocs.tColorNonDom) gl.uniform1i(uniformLocs.tColorNonDom, 0);
    if (uniformLocs.tDepthNonDom) gl.uniform1i(uniformLocs.tDepthNonDom, 1);

    // Set every table default BEFORE condition overrides. Unset WebGL uniforms
    // default to 0 — with uExposure=0 the tone mapper outputs pure black.
    for (const [name, spec] of Object.entries(UNIFORM_TABLE)) {
      const l = uniformLocs[name];
      if (!l || spec === 'tex') continue;
      if (spec[0] === 'f') gl.uniform1f(l, spec[1]);
      else gl.uniform2f(l, spec[1], spec[2]);
    }
    applyShaderSettings();
    resizeCanvas(canvas);
  }).catch((err) => console.error('[vuarbit]', err));
}

function applyShaderSettings() {
  if (!gl || !uniformLocs) return;
  const s = settings;
  const setF = (name, v) => { const l = uniformLocs[name]; if (l) gl.uniform1f(l, v); };
  const setV = (name, x, y) => { const l = uniformLocs[name]; if (l) gl.uniform2f(l, x, y); };

  setF('uGlaucoma', s.glaucoma);
  setF('uAmd', s.amd);
  setF('uCataract', s.cataract);
  setF('uDiabeticRetinopathy', s.dr);
  setF('uRetinitisPigmentosa', s.rp);
  setF('uAlbinism', s.albinism);
  setF('uCvdType', CVD_TYPES[s.cvdType] || 0);
  setF('uCvdSeverity', s.cvdSeverity);

  // Fully neutral (no condition, no MLN drift): blit the page 1:1 so freeze
  // capture never gamma-shifts the source. Any active effect -> full shader.
  const neutral = !s.glaucoma && !s.amd && !s.cataract && !s.dr && !s.rp &&
    !s.albinism && (!s.cvdSeverity || s.cvdType === 'none') && !s.diplopia &&
    !s.oscillopsia;
  setF('uPassthrough', neutral ? 1 : 0);

  // Frut-style diplopia: -2.8° horizontal / +0.3° vertical. The popup already
  // sends 0-1 (sliders are divided by 100 in readSettings) — do NOT divide again.
  const d = s.diplopia || 0;
  const deg2rad = Math.PI / 180;
  setV('uDiplopiaTan', Math.tan(-2.8 * deg2rad) * d, Math.tan(0.3 * deg2rad) * d);
}

function renderFrame() {
  if (!gl || !freezeActive) return;
  const t = (performance.now() - t0) / 1000;
  if (uniformLocs.uTime) gl.uniform1f(uniformLocs.uTime, t);
  if (settings.oscillopsia) {
    // MLN-style horizontal drift at ~2.5 Hz.
    const amp = 0.0035;
    if (uniformLocs.uMlnOffsetUV) {
      gl.uniform2f(uniformLocs.uMlnOffsetUV, Math.sin(2 * Math.PI * 2.5 * t) * amp, 0);
    }
  } else if (uniformLocs.uMlnOffsetUV) {
    gl.uniform2f(uniformLocs.uMlnOffsetUV, 0, 0);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  rafId = requestAnimationFrame(renderFrame);
}

function resizeCanvas(canvas) {
  const w = Math.max(1, Math.floor(window.innerWidth));
  const h = Math.max(1, Math.floor(window.innerHeight));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    if (gl) gl.viewport(0, 0, w, h);
  }
  // Always (re)set: on first capture GL may not be ready inside the resize
  // branch, which would leave uResolution/uAspect at stale/zero values.
  if (uniformLocs) {
    if (uniformLocs.uResolution) gl.uniform2f(uniformLocs.uResolution, w, h);
    if (uniformLocs.uAspect) gl.uniform1f(uniformLocs.uAspect, w / h);
  }
}

function captureAndFreeze(done) {
  const canvas = ensureOverlayCanvas();
  resizeCanvas(canvas);
  initGL(canvas);

  // Hide any live overlay before grabbing the frame: captureVisibleTab
  // captures everything painted in the tab, and re-capturing our own frozen
  // overlay would bake a stale/doubled image into the new frame.
  canvas.style.display = 'none';

  chrome.runtime.sendMessage({ type: 'vuarbit-capture' }, (resp) => {
    if (chrome.runtime.lastError || !resp || resp.error || !resp.dataUrl) {
      const err = chrome.runtime.lastError
        ? chrome.runtime.lastError.message
        : (resp && resp.error) || 'no-data';
      console.warn('[vuarbit] capture failed:', err);
      exitFreeze();
      if (done) done({ ok: false, error: err });
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (!gl || !texColor) {
        if (done) done({ ok: false, error: 'gl-not-ready' });
        return;
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texColor);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      // [vuarbit-ext] 1/32-resolution downscale feeds tBlurOD (unit 2): the
      // pre-blurred source the shader's offset taps expect. Soft enough that
      // filling-in reads as perception instead of a doubled image.
      if (!blurCanvas) blurCanvas = document.createElement('canvas');
      const bw = Math.max(1, Math.round(img.width / 32));
      const bh = Math.max(1, Math.round(img.height / 32));
      if (blurCanvas.width !== bw || blurCanvas.height !== bh) {
        blurCanvas.width = bw;
        blurCanvas.height = bh;
      }
      const bctx = blurCanvas.getContext('2d');
      bctx.imageSmoothingEnabled = true;
      bctx.imageSmoothingQuality = 'high';
      bctx.drawImage(img, 0, 0, bw, bh);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, texBlur);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, blurCanvas);
      canvas.style.display = 'block';
      freezeActive = true;
      t0 = performance.now();
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(renderFrame);
      if (done) done({ ok: true });
    };
    img.onerror = () => {
      if (done) done({ ok: false, error: 'image-decode-failed' });
    };
    img.src = resp.dataUrl;
  });
}

function exitFreeze() {
  freezeActive = false;
  cancelAnimationFrame(rafId);
  const c = document.getElementById('vuarbit-overlay');
  if (c) c.style.display = 'none';
}

// ---------------------------------------------------------------- realtime mode (CSS approximation)

let realtimeNodes = null;

function cvdFilterValue(type, severity) {
  const target = CVD_MATRICES[type];
  if (!target) return null;
  const s = severity;
  const rows = [];
  for (let r = 0; r < 3; r++) {
    const row = [];
    for (let c = 0; c < 5; c++) {
      const identity = r === c ? 1 : 0;
      row.push((identity * (1 - s) + target[r][c] * s).toFixed(4));
    }
    rows.push(row.join(' '));
  }
  rows.push('0 0 0 1 0');
  // feColorMatrix accepts space- or comma-separated values only; no slashes.
  return rows.join(' ');
}

function applyRealtime() {
  removeRealtime();
  const s = settings;
  const parts = [];
  realtimeNodes = [];

  if (s.cvdType !== 'none' && s.cvdSeverity > 0) {
    const value = cvdFilterValue(s.cvdType, s.cvdSeverity);
    if (value) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.style.cssText = 'position:absolute;width:0;height:0;';
      const filter = document.createElementNS(ns, 'filter');
      filter.setAttribute('id', 'vuarbit-cvd');
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      const m = document.createElementNS(ns, 'feColorMatrix');
      m.setAttribute('type', 'matrix');
      m.setAttribute('values', value);
      filter.appendChild(m);
      svg.appendChild(filter);
      document.documentElement.appendChild(svg);
      realtimeNodes.push(svg);
      parts.push('url(#vuarbit-cvd)');
    }
  }

  if (s.blurPx > 0) parts.push(`blur(${s.blurPx}px)`);
  if (s.cataract > 0) {
    parts.push(`contrast(${(1 - 0.35 * s.cataract).toFixed(3)})`);
    parts.push(`brightness(${(1 + 0.15 * s.cataract).toFixed(3)})`);
    parts.push(`sepia(${(0.35 * s.cataract).toFixed(3)})`);
  }
  if (s.albinism > 0) {
    parts.push(`brightness(${(1 + 0.45 * s.albinism).toFixed(3)})`);
    parts.push(`contrast(${(1 - 0.40 * s.albinism).toFixed(3)})`);
  }

  if (parts.length) {
    document.documentElement.style.filter = parts.join(' ');
  }

  // Scotoma / veiling masks as gradient layers on one overlay div.
  const layers = [];
  if (s.glaucoma > 0) {
    layers.push(`radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 38%, rgba(0,0,0,${(0.92 * s.glaucoma).toFixed(3)}) 78%)`);
  }
  if (s.rp > 0) {
    layers.push(`radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 22%, rgba(0,0,0,${(0.95 * s.rp).toFixed(3)}) 60%)`);
  }
  if (s.amd > 0) {
    const a = (0.88 * s.amd).toFixed(3);
    layers.push(`radial-gradient(circle at 50% 46%, rgba(0,0,0,${a}) 0%, rgba(0,0,0,${a}) 9%, rgba(0,0,0,0) 22%)`);
  }
  if (s.dr > 0) {
    layers.push(`radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 45%, rgba(0,0,0,${(0.55 * s.dr).toFixed(3)}) 92%)`);
  }
  if (s.albinism > 0) {
    layers.push(`linear-gradient(rgba(255,255,255,${(0.30 * s.albinism).toFixed(3)}), rgba(255,255,255,${(0.30 * s.albinism).toFixed(3)}))`);
  }

  if (layers.length) {
    const mask = document.createElement('div');
    mask.id = 'vuarbit-masks';
    mask.style.cssText =
      'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;' +
      'z-index:2147483646;background:' + layers.join(',') + ';';
    document.documentElement.appendChild(mask);
    realtimeNodes.push(mask);
  }
}

function removeRealtime() {
  if (realtimeNodes) {
    for (const n of realtimeNodes) n.remove();
    realtimeNodes = null;
  }
  // Always clear: a stale filter chain is what made blur/sepia stick after
  // dialing sliders back to 0 or disabling.
  document.documentElement.style.filter = '';
}

// ---------------------------------------------------------------- orchestration

function applyAll() {
  // While a freeze overlay is live, slider changes update the condition
  // uniforms in place instead of killing the frozen frame — the capture is
  // still a valid input, only the pathology changes.
  if (settings.enabled && settings.mode === 'freeze' && freezeActive) {
    applyShaderSettings();
    return;
  }
  exitFreeze();
  if (settings.enabled && settings.mode === 'realtime') {
    applyRealtime();
  } else {
    removeRealtime();
  }
}

// Guard against double injection: the popup may inject this file on demand
// (chrome.scripting) even when the static content_scripts registration exists.
if (!window.__vuarbitLoaded) {
  window.__vuarbitLoaded = true;

  // Every handled message must answer via sendResponse; otherwise the popup
  // sees "The message port closed before a response was received" and treats
  // a successful apply/capture as a failure.
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.kind !== 'vuarbit') return;
    if (msg.type === 'apply') {
      settings = { ...DEFAULT_SETTINGS, ...msg.settings };
      applyAll();
      if (settings.enabled && settings.mode === 'freeze' && msg.autocapture) {
        captureAndFreeze((res) => sendResponse(res));
        return true; // async response
      }
      sendResponse({ ok: true });
    } else if (msg.type === 'capture') {
      captureAndFreeze((res) => sendResponse(res));
      return true; // async response
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && freezeActive) exitFreeze();
  });

  window.addEventListener('resize', () => {
    if (freezeActive) {
      const c = document.getElementById('vuarbit-overlay');
      if (c) resizeCanvas(c);
    }
  });
}

// Always (re)apply, even on re-injection, so a freshly injected tab picks up
// the stored state immediately.
chrome.storage.local.get('vuarbit', (stored) => {
  if (stored && stored.vuarbit) {
    settings = { ...DEFAULT_SETTINGS, ...stored.vuarbit };
  }
  applyAll();
});