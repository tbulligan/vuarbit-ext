// Vuarbit Vision Overlay — content script.
// Two modes (both fullscreen-video compatible via Top-Layer popovers):
//   freeze   — capture the visible frame once, run vision.frag.glsl via WebGL2
//              (linear sRGB + quarter-res GPU Gaussian blur). Click/Esc exits.
//   realtime — live backdrop-filter filling-in masks, Machado (2009) linearRGB
//              SVG color matrices, RP border shimmer, and viscoelastic
//              mouse/scroll-lagged DR wisps & floaters.

(() => {
  // Guard against double injection before any declarations run.
  if (window.__vuarbitLoaded) return;
  window.__vuarbitLoaded = true;

  const {
    CVD_TYPES,
    DEFAULT_SETTINGS,
    clamp,
    computeAcuityBlurUV,
    formatSnellen,
    sampleMlnWaveform,
    computePhotophobiaDrive,
    sampleInfantileNystagmus,
    cvdFilterValue,
    sanitizeSettings,
    isNeutralSettings,
    applyPreset,
    resolvePresetValue,
    getActivePresetLabel,
    populatePresetSelect,
    extractHost,
    isHostPaused,
    canFreezeNow,
    toggleHostPaused,
  } = globalThis.__vuarbitShared;

  function getPageHost() {
    return extractHost(window.location ? window.location.href : '');
  }

  function isActiveHere() {
    return settings.enabled && !isHostPaused(settings, getPageHost());
  }

  let settings = { ...DEFAULT_SETTINGS };
  let freezeActive = false;
  let capturing = false;
  let captureSeq = 0;
  let hasExternalUpdate = false;
  let lastAppliedKey = '';

  // WebGL2 / WebGL1 state
  let shaderSource = null;
  let gl = null;
  let isWebGL2 = false;
  let extSrgb = null;
  let glReady = null;
  let mainProg = null;
  let blurProg = null;
  let blurLocSource = null;
  let blurLocStep = null;
  let uniformLocs = null;
  let texColor = null;
  let texDepth = null;
  let texBlurH = null;
  let texBlur = null;
  let fboBlurH = null;
  let fboBlurV = null;
  let blurW = 0;
  let blurH = 0;
  let blurCanvas = null;
  let rafId = 0;
  let t0 = 0;

  // Realtime state (persistent host/SVG so slider drags never drop popover focus)
  let rtHost = null;
  let rtCvdSvg = null;
  let rtCvdMatrix = null;
  let cvdFilterTarget = null;
  let savedCvdFilter = '';
  let rtResizeTimer = 0;
  let rtPendingRaf = 0;
  let rtRafId = 0;
  let rtLastTs = 0;
  let rtT0 = 0;
  let rtFloaterGroup = null;
  let rtDrWispGroup = null;

  // Freeze status pill & cursor state
  let freezeBadgeHost = null;
  let freezeBadgePill = null;
  let freezeBadgeText = null;
  let freezeBadgeTimer = 0;
  let freezeCursorApplied = false;
  let savedHtmlCursor = '';

  // Shared viscoelastic vitreous lag model (damped spring matching optics.js:516)
  let gazeImpulseX = 0;
  let gazeImpulseY = 0;
  let lastMouseX = null;
  let lastMouseY = null;
  let lastScrollX = window.scrollX || 0;
  let lastScrollY = window.scrollY || 0;
  let lagX = 0, lagY = 0, velX = 0, velY = 0;
  let slowLagX = 0, slowLagY = 0, slowVelX = 0, slowVelY = 0;
  let lastFreezeTs = 0;

  // Floating Top-Layer HUD state
  let hudHost = null;
  let hudRoot = null;
  let hudOpen = false;
  let hudStatusEl = null;
  let hudLastCvdType = 'none';
  let hudPresetMode = '';
  let hudSaveTimer = 0;

  // ---------------------------------------------------------------- Top-Layer / Fullscreen helpers

  function getFullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function getEffectTarget() {
    return getFullscreenElement() || document.body || document.documentElement;
  }

  function promoteTopLayer(el, repromote = false) {
    if (!el) return;
    if (typeof el.showPopover === 'function') {
      if (el.getAttribute('popover') !== 'manual') {
        el.setAttribute('popover', 'manual');
      }
      try {
        const isOpen = typeof el.matches === 'function' && el.matches(':popover-open');
        if (repromote && isOpen) el.hidePopover();
        if (!isOpen || repromote) el.showPopover();
        return;
      } catch {
        // Fall through to fullscreen-parent fallback if popover API rejected.
      }
    }
    const parent = getFullscreenElement() || document.documentElement;
    if (el.parentNode !== parent) parent.appendChild(el);
  }

  function demoteTopLayer(el) {
    if (!el || typeof el.hidePopover !== 'function') return;
    try {
      if (typeof el.matches !== 'function' || el.matches(':popover-open')) {
        el.hidePopover();
      }
    } catch {
      // Ignore if already hidden or detached.
    }
  }

  function ensureOverlayCanvas() {
    let c = document.getElementById('vuarbit-overlay');
    if (c) return c;
    c = document.createElement('canvas');
    c.id = 'vuarbit-overlay';
    c.style.cssText =
      'position:fixed;inset:0;left:0;top:0;width:100vw;height:100vh;' +
      'max-width:none;max-height:none;margin:0;padding:0;border:0;' +
      'background:transparent;z-index:2147483646;display:none;cursor:pointer;';
    document.documentElement.appendChild(c);
    c.addEventListener('click', exitFreeze);
    return c;
  }

  // ---------------------------------------------------------------- Viscoelastic vitreous physics

  function stepVitreousLag(dt) {
    const stepDt = clamp(dt, 0, 0.08);
    const gx = clamp(gazeImpulseX, -3, 3);
    const gy = clamp(gazeImpulseY, -3, 3);
    gazeImpulseX *= Math.exp(-12 * stepDt);
    gazeImpulseY *= Math.exp(-12 * stepDt);

    // Posterior near-retina gel (k=3.2, c=4.0, overdamped)
    velX += (-gx * 0.42 - lagX * 3.2 - velX * 4.0) * stepDt;
    velY += (-gy * 0.42 - lagY * 3.2 - velY * 4.0) * stepDt;
    velX = clamp(velX, -1.0, 1.0);
    velY = clamp(velY, -0.8, 0.8);
    lagX = clamp(lagX + velX * stepDt, -0.18, 0.18);
    lagY = clamp(lagY + velY * stepDt, -0.14, 0.14);

    // Liquefied central core (k=1.1, c=2.3, sluggish glide)
    slowVelX += (-gx * 0.68 - slowLagX * 1.1 - slowVelX * 2.3) * stepDt;
    slowVelY += (-gy * 0.68 - slowLagY * 1.1 - slowVelY * 2.3) * stepDt;
    slowVelX = clamp(slowVelX, -1.2, 1.2);
    slowVelY = clamp(slowVelY, -0.95, 0.95);
    slowLagX = clamp(slowLagX + slowVelX * stepDt, -0.34, 0.34);
    slowLagY = clamp(slowLagY + slowVelY * stepDt, -0.26, 0.26);
  }

  window.addEventListener('mousemove', (e) => {
    if (!settings.enabled || (!settings.floaters && !settings.dr)) {
      lastMouseX = null;
      lastMouseY = null;
      return;
    }
    if (lastMouseX != null) {
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      gazeImpulseX = clamp(gazeImpulseX + ((e.clientX - lastMouseX) / w) * 6.0, -3, 3);
      gazeImpulseY = clamp(gazeImpulseY - ((e.clientY - lastMouseY) / h) * 6.0, -3, 3);
    }
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
  }, { passive: true });

  window.addEventListener('scroll', () => {
    const sx = window.scrollX || 0;
    const sy = window.scrollY || 0;
    if (settings.enabled && (settings.floaters || settings.dr)) {
      const h = Math.max(1, window.innerHeight);
      gazeImpulseX = clamp(gazeImpulseX + ((sx - lastScrollX) / h) * 3.0, -3, 3);
      gazeImpulseY = clamp(gazeImpulseY + ((sy - lastScrollY) / h) * 3.0, -3, 3);
    }
    lastScrollX = sx;
    lastScrollY = sy;
  }, { passive: true });

  // ---------------------------------------------------------------- freeze mode (WebGL2 + vision.frag)

  const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  const BLUR_FRAG = `
precision highp float;
uniform sampler2D tSource;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec3 acc = vec3(0.0);
  float wSum = 0.0;
  for (int i = -7; i <= 7; i++) {
    float fi = float(i);
    float w = exp(-0.5 * (fi * fi) / (3.3 * 3.3));
    acc += texture2D(tSource, clamp(vUv + uStep * fi, vec2(0.002), vec2(0.998))).rgb * w;
    wSum += w;
  }
  gl_FragColor = vec4(acc / wSum, 1.0);
}`;

  const UNIFORM_TABLE = {
    tColorOD: 'tex', tAcuityOD: 'tex', tBlurOD: 'tex', tEyelid: 'tex', tDepthOD: 'tex',
    tColorNonDom: 'tex', tDepthNonDom: 'tex',
    uHasNonDomRT: ['f', 0], uAcuityRtBlur: ['f', 0], uNear: ['f', 0.02], uFar: ['f', 30], uAspect: ['f', 1], uTime: ['f', 0],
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
    uFloaterLag: ['v', 0, 0], uFloaterLagSlow: ['v', 0, 0], uGlaucoma: ['f', 0], uGlaucomaOther: ['f', -1], uAmd: ['f', 0],
    uAlbinism: ['f', 0], uCataract: ['f', 0], uDiabeticRetinopathy: ['f', 0],
    uRetinitisPigmentosa: ['f', 0], uCvdType: ['f', 0], uCvdSeverity: ['f', 0],
    uOsExtraMyopiaD: ['f', 0], uOsResidualCylD: ['f', 0], uIolHalo: ['f', 0], uDazzle: ['f', 0],
    uFastOptics: ['f', 0], uXrEye: ['f', 0], uProjCenter: ['v', 0.5, 0.5], uFovScale: ['f', 1],
    uEyeSuppression: ['f', 0], uVrClipFade: ['f', 0], uPassthrough: ['f', 0],
  };

  async function loadShader() {
    if (shaderSource != null) return shaderSource;
    const url = chrome.runtime.getURL('vision.frag.glsl');
    const res = await fetch(url);
    if (!res.ok) throw new Error('shader fetch failed: ' + res.status);
    shaderSource = await res.text();
    return shaderSource;
  }

  function compileShader(ctx, type, src) {
    const sh = ctx.createShader(type);
    ctx.shaderSource(sh, src);
    ctx.compileShader(sh);
    if (!ctx.getShaderParameter(sh, ctx.COMPILE_STATUS)) {
      throw new Error('shader compile failed: ' + ctx.getShaderInfoLog(sh));
    }
    return sh;
  }

  function linkProgram(ctx, vertSrc, fragSrc) {
    const prog = ctx.createProgram();
    ctx.attachShader(prog, compileShader(ctx, ctx.VERTEX_SHADER, vertSrc));
    ctx.attachShader(prog, compileShader(ctx, ctx.FRAGMENT_SHADER, fragSrc));
    ctx.bindAttribLocation(prog, 0, 'aPos');
    ctx.linkProgram(prog);
    if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
      throw new Error('program link failed: ' + ctx.getProgramInfoLog(prog));
    }
    return prog;
  }

  function createLinearTex(ctx, unit) {
    const tex = ctx.createTexture();
    ctx.activeTexture(ctx.TEXTURE0 + unit);
    ctx.bindTexture(ctx.TEXTURE_2D, tex);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MIN_FILTER, ctx.LINEAR);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MAG_FILTER, ctx.LINEAR);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE);
    ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE);
    return tex;
  }

  function srgbInternalFormat() {
    if (isWebGL2) return gl.SRGB8_ALPHA8;
    return extSrgb ? extSrgb.SRGB_ALPHA_EXT : gl.RGBA;
  }

  function srgbSrcFormat() {
    if (isWebGL2) return gl.RGBA;
    return extSrgb ? extSrgb.SRGB_ALPHA_EXT : gl.RGBA;
  }

  function initGL(canvas) {
    if (glReady) return glReady;
    glReady = (async () => {
      const opts = { antialias: false, preserveDrawingBuffer: true };
      let ctx = canvas.getContext('webgl2', opts);
      if (ctx) {
        isWebGL2 = true;
      } else {
        ctx = canvas.getContext('webgl', opts);
        isWebGL2 = false;
        if (ctx) extSrgb = ctx.getExtension('EXT_sRGB');
      }
      if (!ctx) throw new Error('WebGL unavailable');
      gl = ctx;

      const src = await loadShader();
      mainProg = linkProgram(gl, VERT, 'precision highp float;\n' + src);
      blurProg = linkProgram(gl, VERT, BLUR_FRAG);
      blurLocSource = gl.getUniformLocation(blurProg, 'tSource');
      blurLocStep = gl.getUniformLocation(blurProg, 'uStep');

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      gl.useProgram(mainProg);
      uniformLocs = {};
      for (const name of Object.keys(UNIFORM_TABLE)) {
        uniformLocs[name] = gl.getUniformLocation(mainProg, name);
      }

      texColor = createLinearTex(gl, 0);

      texDepth = gl.createTexture();
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texDepth);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      texBlur = createLinearTex(gl, 2);
      gl.texImage2D(gl.TEXTURE_2D, 0, srgbInternalFormat(), 1, 1, 0, srgbSrcFormat(),
        gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
      texBlurH = createLinearTex(gl, 3);
      fboBlurH = gl.createFramebuffer();
      fboBlurV = gl.createFramebuffer();

      if (uniformLocs.tColorOD) gl.uniform1i(uniformLocs.tColorOD, 0);
      if (uniformLocs.tAcuityOD) gl.uniform1i(uniformLocs.tAcuityOD, 0);
      if (uniformLocs.tBlurOD) gl.uniform1i(uniformLocs.tBlurOD, 2);
      if (uniformLocs.tEyelid) gl.uniform1i(uniformLocs.tEyelid, 2);
      if (uniformLocs.tDepthOD) gl.uniform1i(uniformLocs.tDepthOD, 1);
      if (uniformLocs.tColorNonDom) gl.uniform1i(uniformLocs.tColorNonDom, 0);
      if (uniformLocs.tDepthNonDom) gl.uniform1i(uniformLocs.tDepthNonDom, 1);

      for (const [name, spec] of Object.entries(UNIFORM_TABLE)) {
        const l = uniformLocs[name];
        if (!l || spec === 'tex') continue;
        if (spec[0] === 'f') gl.uniform1f(l, spec[1]);
        else gl.uniform2f(l, spec[1], spec[2]);
      }
      applyShaderSettings();
      resizeCanvas(canvas);
    })().catch((err) => {
      glReady = null;
      gl = null;
      mainProg = null;
      blurProg = null;
      uniformLocs = null;
      texColor = null;
      console.error('[vuarbit]', err);
      throw err;
    });
    return glReady;
  }

  function updateBlurTexture(img) {
    const bw = Math.max(1, Math.round(img.width / 4));
    const bh = Math.max(1, Math.round(img.height / 4));
    const internalFmt = srgbInternalFormat();
    const srcFmt = srgbSrcFormat();

    if (isWebGL2 && blurProg && fboBlurH && fboBlurV) {
      if (bw !== blurW || bh !== blurH) {
        blurW = bw;
        blurH = bh;
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, texBlurH);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, bw, bh, 0, srcFmt, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlurH);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texBlurH, 0);

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, texBlur);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, bw, bh, 0, srcFmt, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlurV);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texBlur, 0);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlurH);
      const okH = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlurV);
      const okV = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;

      if (okH && okV) {
        // 15-tap sigma=3.3 -> ~0.0073 UV blur (matches 20/200 PSF & smooth cataract/AMD gather)
        const blurStepUV = 0.0022;
        const aspect = img.width / Math.max(1, img.height);
        gl.useProgram(blurProg);
        gl.viewport(0, 0, bw, bh);

        gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlurH);
        gl.uniform1i(blurLocSource, 0);
        gl.uniform2f(blurLocStep, blurStepUV / aspect, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlurV);
        gl.uniform1i(blurLocSource, 3);
        gl.uniform2f(blurLocStep, 0, blurStepUV);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.useProgram(mainProg);
        const canvas = document.getElementById('vuarbit-overlay');
        if (canvas) gl.viewport(0, 0, canvas.width, canvas.height);
        return;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(mainProg);
    }

    if (!blurCanvas) blurCanvas = document.createElement('canvas');
    if (blurCanvas.width !== bw || blurCanvas.height !== bh) {
      blurCanvas.width = bw;
      blurCanvas.height = bh;
    }
    const bctx = blurCanvas.getContext('2d');
    bctx.save();
    bctx.filter = 'none';
    bctx.drawImage(img, 0, 0, bw, bh);
    bctx.filter = `blur(${Math.max(2, Math.round(bh * 0.0073))}px)`;
    bctx.drawImage(img, 0, 0, bw, bh);
    bctx.restore();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, texBlur);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, srcFmt, gl.UNSIGNED_BYTE, blurCanvas);
  }

  function needsFreezeAnimation() {
    return !!(
      settings.oscillopsia ||
      computePhotophobiaDrive(settings) > 0.005 ||
      settings.dr > 0.005 ||
      settings.rp > 0.005 ||
      settings.diplopia > 0.005 ||
      settings.floaters > 0.005
    );
  }

  function applyShaderSettings() {
    if (!gl || !uniformLocs || !mainProg) return;
    gl.useProgram(mainProg);
    const s = settings;
    const setF = (name, v) => { const l = uniformLocs[name]; if (l) gl.uniform1f(l, v); };
    const setV = (name, x, y) => { const l = uniformLocs[name]; if (l) gl.uniform2f(l, x, y); };

    const acuityBlur = computeAcuityBlurUV(s.acuityLoss);
    setF('uAcuityBlurDom', acuityBlur);
    setF('uAcuityBlurNonDom', acuityBlur);
    setF('uAstigmatismD', s.astigmatismD);
    setF('uAstigmatismAxisRad', (s.astigmatismAxis * Math.PI) / 180);
    setF('uGlaucoma', s.glaucoma);
    setF('uGlaucomaOther', s.glaucoma);
    setF('uAmd', s.amd);
    setF('uCataract', s.cataract);
    setF('uDiabeticRetinopathy', s.dr);
    setF('uRetinitisPigmentosa', s.rp);
    setF('uAlbinism', s.albinism);
    // vision.frag.glsl maps 0..1.0 to subtle baseline (5 floaters, <=12% shadow)
    // and 1.0..2.0 to full clinical VDM (14 floaters, up to 26% shadow).
    setF('uFloaterScale', s.floaters * 2.0);
    setF('uCvdType', CVD_TYPES[s.cvdType] || 0);
    setF('uCvdSeverity', s.cvdSeverity);
    setF('uPassthrough', isNeutralSettings(s) ? 1 : 0);

    const d = s.diplopia || 0;
    const deg2rad = Math.PI / 180;
    setV('uDiplopiaTan', Math.tan(-2.8 * deg2rad) * d, Math.tan(0.3 * deg2rad) * d);
  }

  function drawFrame(now = performance.now()) {
    if (!gl || !freezeActive || !mainProg) return;
    gl.useProgram(mainProg);
    const dt = lastFreezeTs ? (now - lastFreezeTs) / 1000 : 0.016;
    lastFreezeTs = now;
    const t = (now - t0) / 1000;
    if (uniformLocs.uTime) gl.uniform1f(uniformLocs.uTime, t);

    let mlnOffsetX = 0;
    let mlnVel = 0;
    if (settings.oscillopsia) {
      const mln = sampleMlnWaveform(t);
      mlnOffsetX += mln.offsetUV;
      mlnVel += mln.velUV;
    }
    const photoDrive = computePhotophobiaDrive(settings);
    if (photoDrive > 0.005) {
      const inf = sampleInfantileNystagmus(t, photoDrive);
      mlnOffsetX += inf.offsetUV;
      mlnVel += inf.velUV;
    }
    mlnVel = clamp(mlnVel, 0, 0.011);
    if (uniformLocs.uMlnOffsetUV) gl.uniform2f(uniformLocs.uMlnOffsetUV, mlnOffsetX, 0);
    if (uniformLocs.uMlnVelUV) gl.uniform1f(uniformLocs.uMlnVelUV, mlnVel);

    if (settings.floaters > 0.005 || settings.dr > 0.005) {
      stepVitreousLag(dt);
      if (uniformLocs.uFloaterLag) gl.uniform2f(uniformLocs.uFloaterLag, lagX, lagY);
      if (uniformLocs.uFloaterLagSlow) gl.uniform2f(uniformLocs.uFloaterLagSlow, slowLagX, slowLagY);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function renderLoop(now) {
    if (!gl || !freezeActive || !needsFreezeAnimation()) {
      rafId = 0;
      return;
    }
    drawFrame(now);
    rafId = requestAnimationFrame(renderLoop);
  }

  function syncRenderLoop() {
    cancelAnimationFrame(rafId);
    rafId = 0;
    if (!gl || !freezeActive) return;
    lastFreezeTs = performance.now();
    drawFrame(lastFreezeTs);
    if (needsFreezeAnimation()) {
      rafId = requestAnimationFrame(renderLoop);
    }
  }

  function resizeCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      if (gl) gl.viewport(0, 0, w, h);
    }
    if (gl && mainProg && uniformLocs) {
      gl.useProgram(mainProg);
      if (uniformLocs.uResolution) gl.uniform2f(uniformLocs.uResolution, w, h);
      if (uniformLocs.uAspect) gl.uniform1f(uniformLocs.uAspect, w / h);
    }
  }

  function waitTwoFrames() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
  }

  function restoreHudIfOpen() {
    if (hudOpen && hudHost) {
      hudHost.style.display = 'block';
      promoteTopLayer(hudHost, true);
    }
  }

  function setFreezeCursor(active) {
    if (active && !freezeCursorApplied) {
      savedHtmlCursor = document.documentElement.style.cursor || '';
      document.documentElement.style.cursor = 'progress';
      freezeCursorApplied = true;
    } else if (!active && freezeCursorApplied) {
      document.documentElement.style.cursor = savedHtmlCursor;
      freezeCursorApplied = false;
      savedHtmlCursor = '';
    }
  }

  function showFreezeBadge(label = 'Freezing…', state = 'freezing') {
    clearTimeout(freezeBadgeTimer);
    freezeBadgeTimer = 0;
    if (!freezeBadgeHost) {
      freezeBadgeHost = document.createElement('div');
      freezeBadgeHost.id = 'vuarbit-freezing';
      freezeBadgeHost.style.cssText =
        'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);top:auto;right:auto;' +
        'margin:0;padding:0;border:0;background:transparent;width:auto;height:auto;' +
        'max-width:none;max-height:none;pointer-events:none;z-index:2147483647;';
      const root = freezeBadgeHost.attachShadow({ mode: 'open' });
      const st = document.createElement('style');
      st.textContent =
        ':host{all:initial;font:600 12px/1 system-ui,sans-serif;color:#e8e6e1;}' +
        '.pill{display:inline-flex;align-items:center;gap:8px;padding:7px 13px;border-radius:999px;' +
        'background:rgba(20,22,26,.9);border:1px solid #d9a441;box-shadow:0 8px 24px rgba(0,0,0,.45);' +
        'transition:opacity .35s ease;}' +
        '.pill.dim{opacity:.72;}' +
        '.pill.hint{border-color:#525866;}' +
        '.dot{width:8px;height:8px;border-radius:50%;background:#d9a441;flex-shrink:0;}' +
        '.pill.freezing .dot{animation:vuarbit-pulse .9s ease-in-out infinite;}' +
        '.pill.hint .dot{background:#9aa2ae;}' +
        '@keyframes vuarbit-pulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1.15)}}';
      freezeBadgePill = document.createElement('div');
      freezeBadgePill.className = 'pill';
      const dot = document.createElement('span');
      dot.className = 'dot';
      freezeBadgeText = document.createElement('span');
      freezeBadgePill.append(dot, freezeBadgeText);
      root.append(st, freezeBadgePill);
      document.documentElement.appendChild(freezeBadgeHost);
    }
    if (freezeBadgePill) freezeBadgePill.className = `pill ${state}`;
    if (freezeBadgeText) freezeBadgeText.textContent = label;
    freezeBadgeHost.style.display = 'block';
    promoteTopLayer(freezeBadgeHost, true);
    if (state === 'frozen') {
      freezeBadgeTimer = setTimeout(() => {
        if (freezeActive && freezeBadgePill) freezeBadgePill.className = 'pill frozen dim';
      }, 2500);
    } else if (state === 'hint') {
      freezeBadgeTimer = setTimeout(() => {
        if (!freezeActive && !capturing) hideFreezeBadge();
      }, 2400);
    }
  }

  function frozenBadgeLabel() {
    const lbl = getActivePresetLabel(settings);
    return lbl ? `${lbl} · Frozen · Click or Esc to exit` : 'Frozen · Click or Esc to exit';
  }

  function hideFreezeBadge() {
    clearTimeout(freezeBadgeTimer);
    freezeBadgeTimer = 0;
    if (!freezeBadgeHost) return;
    demoteTopLayer(freezeBadgeHost);
    freezeBadgeHost.style.display = 'none';
  }

  async function captureAndFreeze(done) {
    if (isNeutralSettings(settings)) {
      exitFreeze();
      if (hudOpen && hudStatusEl) hudStatusEl.textContent = 'Pick a preset or adjust a slider first.';
      else showFreezeBadge('Pick a preset or slider first (Alt+Shift+O)', 'hint');
      if (done) done({ ok: false, error: 'neutral' });
      return;
    }
    const seq = ++captureSeq;
    const canvas = ensureOverlayCanvas();

    // Phase 1: remove overlays, show Freezing… pill + progress cursor, and warm
    // WebGL shader compilation before hiding HUD for the clean screenshot window.
    freezeActive = false;
    capturing = true;
    cancelAnimationFrame(rafId);
    rafId = 0;
    demoteTopLayer(canvas);
    canvas.style.display = 'none';
    removeRealtime();
    setFreezeCursor(true);
    showFreezeBadge('Freezing…', 'freezing');
    if (hudOpen && hudStatusEl) hudStatusEl.textContent = 'Freezing…';

    try {
      await initGL(canvas);
    } catch (err) {
      if (seq === captureSeq) {
        capturing = false;
        hideFreezeBadge();
        setFreezeCursor(false);
      }
      if (seq === captureSeq || !capturing) restoreHudIfOpen();
      if (done) done({ ok: false, error: err && err.message ? err.message : String(err) });
      return;
    }
    if (seq !== captureSeq) {
      if (!capturing) restoreHudIfOpen();
      if (done) done({ ok: false, error: 'cancelled' });
      return;
    }

    // Phase 2: hide pill + HUD for two compositor frames so captureVisibleTab
    // grabs the clean page/video without baking our UI into the frozen texture.
    hideFreezeBadge();
    if (hudOpen && hudHost) {
      demoteTopLayer(hudHost);
      hudHost.style.display = 'none';
    }
    await waitTwoFrames();
    if (seq !== captureSeq) {
      if (!capturing) restoreHudIfOpen();
      if (done) done({ ok: false, error: 'cancelled' });
      return;
    }

    chrome.runtime.sendMessage({ type: 'vuarbit-capture' }, (resp) => {
      if (seq !== captureSeq) {
        if (!capturing) restoreHudIfOpen();
        if (done) done({ ok: false, error: 'cancelled' });
        return;
      }
      if (chrome.runtime.lastError || !resp || resp.error || !resp.dataUrl) {
        const err = chrome.runtime.lastError
          ? chrome.runtime.lastError.message
          : (resp && resp.error) || 'no-data';
        console.warn('[vuarbit] capture failed:', err);
        exitFreeze();
        restoreHudIfOpen();
        if (done) done({ ok: false, error: err });
        return;
      }
      // Phase 3: restore pill during PNG decode & GPU blur pass.
      showFreezeBadge('Freezing…', 'freezing');
      const img = new Image();
      img.onload = () => {
        if (seq !== captureSeq) {
          if (!capturing) {
            hideFreezeBadge();
            setFreezeCursor(false);
            restoreHudIfOpen();
          }
          if (done) done({ ok: false, error: 'cancelled' });
          return;
        }
        capturing = false;
        setFreezeCursor(false);
        if (!gl || !texColor) {
          hideFreezeBadge();
          restoreHudIfOpen();
          if (done) done({ ok: false, error: 'gl-not-ready' });
          return;
        }
        resizeCanvas(canvas);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texColor);
        gl.texImage2D(gl.TEXTURE_2D, 0, srgbInternalFormat(), srgbSrcFormat(), gl.UNSIGNED_BYTE, img);
        updateBlurTexture(img);
        applyShaderSettings();
        canvas.style.display = 'block';
        promoteTopLayer(canvas, true);
        freezeActive = true;
        showFreezeBadge(frozenBadgeLabel(), 'frozen');
        restoreHudIfOpen();
        if (hudOpen && hudStatusEl) hudStatusEl.textContent = 'Frozen. Click or Esc to exit.';
        lastAppliedKey = JSON.stringify(settings);
        t0 = performance.now();
        syncRenderLoop();
        if (done) done({ ok: true });
      };
      img.onerror = () => {
        if (seq === captureSeq) {
          capturing = false;
          hideFreezeBadge();
          setFreezeCursor(false);
        }
        if (seq === captureSeq || !capturing) restoreHudIfOpen();
        if (done) done({ ok: false, error: 'image-decode-failed' });
      };
      img.src = resp.dataUrl;
    });
  }

  function exitFreeze() {
    captureSeq++;
    capturing = false;
    freezeActive = false;
    lastAppliedKey = '';
    cancelAnimationFrame(rafId);
    rafId = 0;
    hideFreezeBadge();
    setFreezeCursor(false);
    const c = document.getElementById('vuarbit-overlay');
    if (c) {
      demoteTopLayer(c);
      c.style.display = 'none';
    }
  }

  // ---------------------------------------------------------------- realtime mode (backdrop-filter + SVG)

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function setMask(el, maskCss) {
    el.style.maskImage = maskCss;
    el.style.webkitMaskImage = maskCss;
  }

  function buildVitreousSvg(host, dr, floaters) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 1000 1000');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;overflow:hidden;';

    if (dr > 0.005) {
      const g = document.createElementNS(SVG_NS, 'g');
      const wisps = [
        ['M 340 360 Q 375 390 358 430 T 385 480', 0.00],
        ['M 620 310 Q 590 355 618 395 T 595 445', 0.16],
        ['M 460 540 Q 495 570 475 615 T 505 660', 0.34],
        ['M 290 610 Q 325 640 305 680 T 330 720', 0.52],
      ];
      for (const [d, start] of wisps) {
        const onset = clamp((dr - start) / 0.28, 0, 1);
        if (onset <= 0.01) continue;
        const p = document.createElementNS(SVG_NS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('fill', 'none');
        p.setAttribute('stroke', `rgba(42,18,10,${(onset * (0.34 + 0.30 * dr)).toFixed(3)})`);
        p.setAttribute('stroke-width', (3.5 + 4.5 * dr).toFixed(1));
        p.setAttribute('stroke-linecap', 'round');
        p.style.filter = 'blur(1.8px)';
        g.appendChild(p);
      }
      svg.appendChild(g);
      rtDrWispGroup = g;
    }

    if (floaters > 0.005) {
      const g = document.createElementNS(SVG_NS, 'g');
      const count = Math.max(2, Math.round(floaters * 10));
      const seeds = [
        [280, 260, 'w'], [660, 310, 's'], [430, 520, 'w'], [580, 620, 'c'],
        [340, 690, 's'], [740, 480, 'w'], [210, 460, 'c'], [510, 240, 's'],
        [630, 740, 'w'], [390, 370, 'c'],
      ];
      for (let i = 0; i < count; i++) {
        const [x, y, kind] = seeds[i];
        const alpha = (0.14 + 0.16 * floaters).toFixed(3);
        if (kind === 's') {
          const c = document.createElementNS(SVG_NS, 'circle');
          c.setAttribute('cx', String(x));
          c.setAttribute('cy', String(y));
          c.setAttribute('r', String(3 + (i % 3) * 1.4));
          c.setAttribute('fill', `rgba(40,42,46,${alpha})`);
          c.setAttribute('stroke', `rgba(255,255,255,${(alpha * 0.45).toFixed(3)})`);
          c.setAttribute('stroke-width', '1.2');
          c.style.filter = 'blur(1px)';
          g.appendChild(c);
        } else if (kind === 'c') {
          for (let b = 0; b < 4; b++) {
            const c = document.createElementNS(SVG_NS, 'circle');
            c.setAttribute('cx', String(x + b * 9));
            c.setAttribute('cy', String(y + Math.sin(b * 1.3 + i) * 6));
            c.setAttribute('r', '2.5');
            c.setAttribute('fill', `rgba(45,48,52,${alpha})`);
            c.style.filter = 'blur(0.9px)';
            g.appendChild(c);
          }
        } else {
          const p = document.createElementNS(SVG_NS, 'path');
          p.setAttribute('d', `M ${x} ${y} q 18 -14 34 4 t 28 -10`);
          p.setAttribute('fill', 'none');
          p.setAttribute('stroke', `rgba(42,45,50,${alpha})`);
          p.setAttribute('stroke-width', '2.2');
          p.setAttribute('stroke-linecap', 'round');
          p.style.filter = 'blur(1.2px)';
          g.appendChild(p);
        }
      }
      svg.appendChild(g);
      rtFloaterGroup = g;
    }

    host.appendChild(svg);
  }

  function needsRealtimeLoop() {
    return !!(
      isActiveHere() &&
      settings.mode === 'realtime' &&
      (settings.floaters > 0.005 || settings.dr > 0.005)
    );
  }

  function stepRealtimeLoop(now) {
    if (!needsRealtimeLoop()) {
      rtRafId = 0;
      return;
    }
    const dt = rtLastTs ? (now - rtLastTs) / 1000 : 0.016;
    rtLastTs = now;
    const t = (now - rtT0) / 1000;

    if (rtFloaterGroup || rtDrWispGroup) {
      stepVitreousLag(dt);
      const driftX = Math.sin(t * 0.24) * 14;
      const driftY = Math.cos(t * 0.19) * 10;
      if (rtDrWispGroup) {
        const tx = (lagX * 420 + driftX).toFixed(1);
        const ty = (-lagY * 420 + driftY).toFixed(1);
        rtDrWispGroup.setAttribute('transform', `translate(${tx} ${ty})`);
      }
      if (rtFloaterGroup) {
        const tx = (slowLagX * 520 + driftX * 0.8).toFixed(1);
        const ty = (-slowLagY * 520 + driftY * 0.8).toFixed(1);
        rtFloaterGroup.setAttribute('transform', `translate(${tx} ${ty})`);
      }
    }

    rtRafId = requestAnimationFrame(stepRealtimeLoop);
  }

  function restoreCvdFilter() {
    if (cvdFilterTarget) {
      cvdFilterTarget.style.filter = savedCvdFilter;
      cvdFilterTarget = null;
      savedCvdFilter = '';
    }
    if (rtCvdSvg) {
      rtCvdSvg.remove();
      rtCvdSvg = null;
      rtCvdMatrix = null;
    }
  }

  function scheduleRealtimeUpdate() {
    if (rtPendingRaf) return;
    rtPendingRaf = requestAnimationFrame(() => {
      rtPendingRaf = 0;
      if (isActiveHere() && settings.mode === 'realtime') {
        applyRealtime(false);
      }
    });
  }

  function applyRealtime(repromote = false) {
    cancelAnimationFrame(rtPendingRaf);
    rtPendingRaf = 0;
    const s = settings;
    rtFloaterGroup = null;
    rtDrWispGroup = null;
    const target = getEffectTarget();

    // 1. Machado (2009) linearRGB CVD — update matrix in place without tearing
    //    down SVG or toggling target.style.filter on every drag tick.
    const cvdActive = s.cvdType !== 'none' && s.cvdSeverity > 0;
    const cvdVal = cvdActive ? cvdFilterValue(s.cvdType, s.cvdSeverity) : null;
    if (cvdVal) {
      if (!rtCvdSvg) {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.id = 'vuarbit-cvd-svg';
        svg.setAttribute('width', '0');
        svg.setAttribute('height', '0');
        svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none;';
        const filter = document.createElementNS(SVG_NS, 'filter');
        filter.setAttribute('id', 'vuarbit-cvd');
        filter.setAttribute('color-interpolation-filters', 'linearRGB');
        const m = document.createElementNS(SVG_NS, 'feColorMatrix');
        m.setAttribute('type', 'matrix');
        filter.appendChild(m);
        svg.appendChild(filter);
        document.documentElement.appendChild(svg);
        rtCvdSvg = svg;
        rtCvdMatrix = m;
      }
      rtCvdMatrix.setAttribute('values', cvdVal);

      if (cvdFilterTarget !== target) {
        if (cvdFilterTarget) cvdFilterTarget.style.filter = savedCvdFilter;
        cvdFilterTarget = target;
        savedCvdFilter = target.style.filter;
        target.style.filter = savedCvdFilter
          ? `${savedCvdFilter} url(#vuarbit-cvd)`
          : 'url(#vuarbit-cvd)';
      }
    } else {
      restoreCvdFilter();
    }

    // Build inner layers into a fragment, then swap children of persistent rtHost
    // in place — avoids hidePopover/showPopover churn that kills slider drag focus.
    const layers = [];
    const addLayer = (css) => {
      const el = document.createElement('div');
      el.style.cssText = 'position:fixed;inset:0;pointer-events:none;' + css;
      layers.push(el);
      return el;
    };

    // 2. Full-viewport optical layers via backdrop-filter (acuity/defocus, astigmatism,
    //    cataract, albinism — never touches page position:fixed).
    const minDim = Math.min(window.innerWidth || 1000, window.innerHeight || 1000);
    const acuityPx = computeAcuityBlurUV(s.acuityLoss) * minDim * 0.58;
    const albinismPx = s.albinism > 0 ? s.albinism * s.albinism * 3.5 : 0;
    const astigPx = s.astigmatismD * 0.85;
    const cataractPx = s.cataract > 0
      ? s.cataract * 5.5 + Math.max(0, (s.cataract - 0.84) / 0.16) * 18
      : 0;
    const totalBlur = Math.max(acuityPx, albinismPx) + astigPx + cataractPx;

    // Desaturate Top-Layer optical veils under Achromatopsia (body CVD filter runs underneath).
    // Rod-only achromatopsia also drives daylight photophobia (0.35) decoupled from Ocular Albinism.
    const mono = s.cvdType === 'achromatopsia' ? clamp(s.cvdSeverity, 0, 1) : 0;
    const photoDrive = computePhotophobiaDrive(s);
    const monoRgb = (r, g, b) => {
      const l = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
      return `${Math.round(r + (l - r) * mono)},${Math.round(g + (l - g) * mono)},${Math.round(b + (l - b) * mono)}`;
    };

    const bfParts = [];
    let contrastMult = 1;
    let brightMult = 1;
    if (totalBlur > 0.05) bfParts.push(`blur(${totalBlur.toFixed(2)}px)`);
    if (s.acuityLoss > 0.35) {
      const lowAcuityDrop = clamp((s.acuityLoss - 0.35) / 0.65, 0, 1) * 0.22;
      contrastMult *= (1 - lowAcuityDrop);
    }
    if (s.cataract > 0) {
      contrastMult *= (1 - 0.38 * s.cataract);
      brightMult *= (1 + 0.14 * s.cataract);
    }
    if (photoDrive > 0) {
      brightMult *= (1 + 0.35 * photoDrive);
      contrastMult *= (1 - 0.35 * photoDrive);
    }
    if (brightMult > 1.001) bfParts.push(`brightness(${brightMult.toFixed(3)})`);
    if (contrastMult < 0.999) bfParts.push(`contrast(${contrastMult.toFixed(3)})`);
    if (s.cataract > 0 && mono < 0.995) {
      bfParts.push(`sepia(${(0.42 * s.cataract * (1 - mono)).toFixed(3)})`);
    }
    const veilBg = [];
    if (s.cataract > 0) {
      const catCol = monoRgb(246, 232, 196);
      const catA = (0.24 * s.cataract).toFixed(3);
      veilBg.push(`linear-gradient(rgba(${catCol},${catA}), rgba(${catCol},${catA}))`);
    }
    if (photoDrive > 0) {
      const albIn = monoRgb(255, 248, 244);
      const albOut = monoRgb(255, 212, 202);
      veilBg.push(
        `radial-gradient(circle at 50% 50%, rgba(${albIn},${(0.12 * photoDrive).toFixed(3)}) 18%, rgba(${albOut},${(0.34 * photoDrive).toFixed(3)}) 92%)`,
      );
    }
    // Keep backdrop-filter and gradient veils on separate layers for reliable
    // Chromium Top-Layer compositing.
    if (bfParts.length) {
      const bf = bfParts.join(' ');
      addLayer(`backdrop-filter:${bf};-webkit-backdrop-filter:${bf};`);
    }
    if (veilBg.length) {
      addLayer(`background:${veilBg.join(',')};`);
    }

    // 4. Glaucoma (Crabb 2013 + Crabb & Viswanathan 2005): bilateral asymmetric Bjerrum arcuate + nasal-step fill-in; dark > 72%.
    if (s.glaucoma > 0.005) {
      const g = s.glaucoma;
      const smooth = (e0, e1, x) => {
        const t = clamp((x - e0) / (e1 - e0), 0, 1);
        return t * t * (3 - 2 * t);
      };
      // Match vision.frag.glsl two-stage transition (stage1 hits 100% blur by
      // lossMask=0.48): opaque core plateaus and full layer opacity prevent
      // sharp-pixel punch-through; keep background off the backdrop-filter node.
      const supArch = smooth(0.10, 0.44, g);
      const supOd = smooth(0.20, 0.50, g);
      const supOs = smooth(0.22, 0.52, g);
      const infOs = smooth(0.28, 0.54, g);
      const infOd = smooth(0.48, 0.68, g);
      const adv = smooth(0.56, 0.95, g);
      const advOp = smooth(0.52, 0.76, g);
      const blindBlur = smooth(0.92, 0.97, g);
      const grow = 0.80 + 0.30 * smooth(0.28, 0.74, g);
      const lobe = (rx, ry, cx, cy, op, plateau) => {
        if (op <= 0.005) return null;
        const c = `rgba(0,0,0,${op.toFixed(2)})`;
        return `radial-gradient(ellipse ${(rx * grow).toFixed(1)}% ${(ry * grow).toFixed(1)}% at ${cx}% ${cy}%, ${c} 0%, ${c} ${plateau}%, transparent 100%)`;
      };
      const maskParts = [
        lobe(42, 38, 8, 22, supOd, 52),
        lobe(34, 16, 48, 23, supArch, 42),
        lobe(40, 38, 92, 22, supOs, 50),
        lobe(42, 38, 88, 76, infOs, 52),
        lobe(40, 36, 12, 76, infOd, 50),
      ].filter(Boolean);
      if (advOp > 0.005 || blindBlur > 0.005) {
        const clearPct = 42 * (1 - adv) + 2 * adv;
        const edgePct = clearPct + (18 * (1 - adv) + 6 * adv);
        maskParts.push(
          `radial-gradient(circle at 50% 50%, rgba(0,0,0,${blindBlur.toFixed(2)}) ${clearPct.toFixed(1)}%, rgba(0,0,0,${Math.max(advOp, blindBlur).toFixed(2)}) ${edgePct.toFixed(1)}%)`,
        );
      }
      if (maskParts.length && g < 1) {
        const bf = `blur(${(10 + 16 * g).toFixed(1)}px) saturate(${(1 - 0.68 * g).toFixed(2)}) contrast(${(1 - 0.24 * g).toFixed(2)}) brightness(${(1 - 0.08 * g).toFixed(2)})`;
        const fill = addLayer(`backdrop-filter:${bf};-webkit-backdrop-filter:${bf};`);
        setMask(fill, maskParts.join(','));
      }
      if (g > 0.72) {
        const end = Math.min(1, (g - 0.72) / 0.28);
        const darkIn = (26 * (1 - end)).toFixed(1);
        const darkOut = (56 - 46 * end).toFixed(1);
        const blind = g > 0.92 ? Math.min(1, (g - 0.92) / 0.08) : 0;
        addLayer(
          `background:radial-gradient(circle at 50% 50%, rgba(0,0,0,${blind.toFixed(3)}) ${darkIn}%, rgba(0,0,0,${end.toFixed(3)}) ${darkOut}%);`,
        );
      }
    }

    // 5. Wet AMD (Taylor 2018): irregular macular filling-in blur; scar smudge > 78%.
    if (s.amd > 0.005) {
      const a = s.amd;
      const rPct = 4 + 14 * a;
      const op = Math.min(1, (a - 0.03) / 0.40);
      if (op > 0.01) {
        const amdFill = addLayer(
          `backdrop-filter:blur(${(8 + 14 * a).toFixed(1)}px) saturate(${(1 - 0.78 * a).toFixed(2)}) contrast(${(1 - 0.42 * a).toFixed(2)});` +
          `-webkit-backdrop-filter:blur(${(8 + 14 * a).toFixed(1)}px) saturate(${(1 - 0.78 * a).toFixed(2)}) contrast(${(1 - 0.42 * a).toFixed(2)});` +
          `background:rgba(136,134,128,${(0.24 * a).toFixed(3)});opacity:${Math.max(0, op).toFixed(3)};`,
        );
        setMask(
          amdFill,
          `radial-gradient(ellipse ${(rPct * 1.15).toFixed(1)}% ${(rPct * 0.95).toFixed(1)}% at 50% 48%, black 35%, transparent 100%),` +
          `radial-gradient(ellipse ${(rPct * 0.85).toFixed(1)}% ${(rPct * 1.10).toFixed(1)}% at 48% 51%, black 30%, transparent 100%)`,
        );
      }
      if (a > 0.78) {
        const scar = Math.min(1, (a - 0.78) / 0.22);
        addLayer(
          `background:radial-gradient(ellipse ${(rPct * 0.95).toFixed(1)}% ${(rPct * 0.85).toFixed(1)}% at 50% 48%, rgba(36,34,30,${(0.76 * scar).toFixed(3)}) 0%, rgba(36,34,30,${(0.45 * scar).toFixed(3)}) 52%, transparent 100%);`,
        );
      }
    }

    // 6. Retinitis Pigmentosa: blurred tunnel border + animated photopsia shimmer + blackout.
    if (s.rp > 0.005) {
      const rp = s.rp;
      const tunnelR = Math.max(0, 62 * (1 - Math.pow(rp, 0.85)));
      const edgeW = 16 - 11 * rp;
      const rpBlur = addLayer(
        `backdrop-filter:blur(${(8 + 10 * rp).toFixed(1)}px) saturate(0.25);` +
        `-webkit-backdrop-filter:blur(${(8 + 10 * rp).toFixed(1)}px) saturate(0.25);`,
      );
      setMask(
        rpBlur,
        `radial-gradient(circle at 50% 50%, transparent ${Math.max(0, tunnelR - edgeW * 0.6).toFixed(1)}%, black ${(tunnelR + edgeW * 0.4).toFixed(1)}%)`,
      );
      const totalBlack = rp > 0.93 ? Math.min(1, (rp - 0.93) / 0.07) : 0;
      addLayer(
        `background:radial-gradient(circle at 50% 50%, rgba(0,0,0,${totalBlack.toFixed(3)}) ${tunnelR.toFixed(1)}%, rgba(0,0,0,1) ${(tunnelR + edgeW).toFixed(1)}%);`,
      );
      if (rp > 0.15 && rp < 0.93) {
        const style = document.createElement('style');
        style.textContent =
          '@keyframes vuarbit-rp-shimmer{0%,100%{opacity:.22;transform:scale(1)}50%{opacity:.52;transform:scale(1.015)}}';
        layers.push(style);
        const rIn = Math.max(0, tunnelR - edgeW * 0.45).toFixed(1);
        const rMid = (tunnelR + edgeW * 0.05).toFixed(1);
        const rOut = (tunnelR + edgeW * 0.55).toFixed(1);
        addLayer(
          `background:radial-gradient(circle at 50% 50%, transparent ${rIn}%, rgba(190,214,255,0.22) ${rMid}%, transparent ${rOut}%);` +
          'animation:vuarbit-rp-shimmer 2.1s ease-in-out infinite;mix-blend-mode:screen;',
        );
      }
    }

    // 7. Diabetic Retinopathy: patchy macular edema + dark blotches + drifting wisps.
    if (s.dr > 0.005) {
      const dr = s.dr;
      const spots = [
        [38, 42, 10, 7, 0.00],
        [61, 36, 12, 8, 0.12],
        [47, 58, 11, 8, 0.24],
        [29, 63, 13, 9, 0.36],
        [68, 56, 12, 9, 0.48],
        [52, 46, 9, 7, 0.60],
      ];
      const edemaMasks = [];
      const blotchLayers = [];
      for (const [x, y, rx, ry, start] of spots) {
        const onset = clamp((dr - start) / 0.28, 0, 1);
        if (onset <= 0.01) continue;
        const scale = 0.55 + 1.15 * dr;
        edemaMasks.push(
          `radial-gradient(ellipse ${(rx * scale * 1.4).toFixed(1)}% ${(ry * scale * 1.4).toFixed(1)}% at ${x}% ${y}%, rgba(0,0,0,${onset.toFixed(2)}) 0%, transparent 100%)`,
        );
        const alpha = (onset * (0.48 + 0.42 * dr)).toFixed(3);
        blotchLayers.push(
          `radial-gradient(ellipse ${(rx * scale).toFixed(1)}% ${(ry * scale).toFixed(1)}% at ${x}% ${y}%, rgba(22,12,8,${alpha}) 0%, rgba(28,16,10,${(alpha * 0.55).toFixed(3)}) 55%, transparent 100%)`,
        );
      }
      if (edemaMasks.length) {
        const edema = addLayer(
          `backdrop-filter:blur(${(6 + 8 * dr).toFixed(1)}px) saturate(0.5);` +
          `-webkit-backdrop-filter:blur(${(6 + 8 * dr).toFixed(1)}px) saturate(0.5);`,
        );
        setMask(edema, edemaMasks.join(','));
      }
      if (dr > 0.65) {
        const heme = clamp((dr - 0.65) / 0.35, 0, 1);
        blotchLayers.push(
          `linear-gradient(rgba(48,16,10,${(0.68 * heme).toFixed(3)}), rgba(36,12,8,${(0.75 * heme).toFixed(3)}))`,
        );
      }
      if (blotchLayers.length) {
        addLayer(`background:${blotchLayers.join(',')};`);
      }
    }

    // 8. Drifting vitreous wisps (DR) & floaters (muscae volitantes).
    if (s.dr > 0.005 || s.floaters > 0.005) {
      const dummy = { appendChild: (el) => layers.push(el) };
      buildVitreousSvg(dummy, s.dr, s.floaters);
    }

    // Keep rtHost persistently mounted while Realtime is active (even with 0
    // layers) so dragging a slider from 0 -> >0 never creates/promotes a new
    // popover or steals pointer capture from the floating HUD.
    const created = !rtHost;
    if (!rtHost) {
      rtHost = document.createElement('div');
      rtHost.id = 'vuarbit-realtime';
      rtHost.style.cssText =
        'position:fixed;inset:0;left:0;top:0;width:100vw;height:100vh;' +
        'max-width:none;max-height:none;margin:0;padding:0;border:0;' +
        'background:transparent;pointer-events:none;z-index:2147483645;';
      document.documentElement.appendChild(rtHost);
    }
    if (typeof rtHost.replaceChildren === 'function') {
      rtHost.replaceChildren(...layers);
    } else {
      while (rtHost.children.length) rtHost.children[0].remove();
      for (const el of layers) rtHost.appendChild(el);
    }
    if (created || repromote) {
      promoteTopLayer(rtHost, true);
      if (hudOpen && hudHost) promoteTopLayer(hudHost, true);
    }

    if (needsRealtimeLoop()) {
      if (!rtRafId) {
        rtT0 = performance.now();
        rtLastTs = rtT0;
        rtRafId = requestAnimationFrame(stepRealtimeLoop);
      }
    } else if (rtRafId) {
      cancelAnimationFrame(rtRafId);
      rtRafId = 0;
    }
  }

  function removeRealtime() {
    cancelAnimationFrame(rtPendingRaf);
    rtPendingRaf = 0;
    cancelAnimationFrame(rtRafId);
    rtRafId = 0;
    rtFloaterGroup = null;
    rtDrWispGroup = null;
    if (rtHost) {
      demoteTopLayer(rtHost);
      rtHost.remove();
      rtHost = null;
    }
    restoreCvdFilter();
  }

  // ---------------------------------------------------------------- Floating Top-Layer HUD (fullscreen-safe)

  const HUD_PCT_SLIDERS = [
    ['acuityLoss', 'Acuity / Defocus'],
    ['glaucoma', 'Glaucoma'],
    ['amd', 'Macular AMD'],
    ['cataract', 'Cataract'],
    ['dr', 'Diabetic ret.'],
    ['rp', 'Retinitis pig.'],
    ['albinism', 'Albinism'],
    ['floaters', 'Floaters'],
  ];

  function buildHud() {
    if (hudHost) return;
    hudHost = document.createElement('div');
    hudHost.id = 'vuarbit-hud';
    hudHost.style.cssText =
      'position:fixed;top:14px;right:14px;left:auto;bottom:auto;margin:0;padding:0;border:0;' +
      'background:transparent;width:auto;height:auto;max-width:none;max-height:none;' +
      'overflow:visible;z-index:2147483647;';
    hudRoot = hudHost.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent =
      ':host{all:initial;font:12px/1.35 system-ui,sans-serif;color:#e8e6e1;}' +
      '.card{width:292px;max-height:calc(100vh - 28px);overflow:auto;background:rgba(20,22,26,.94);' +
      'border:1px solid #3a3e46;border-radius:10px;padding:10px 12px;box-shadow:0 12px 32px rgba(0,0,0,.55);' +
      'backdrop-filter:blur(8px);}' +
      '.hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px;font-weight:600;font-size:13px;}' +
      '.hdr-r{display:flex;align-items:center;gap:6px;}' +
      '.rst{background:#23262c;color:#b9b4a8;border:1px solid #3a3e46;border-radius:5px;padding:2px 7px;font-size:11px;cursor:pointer;}' +
      '.rst:hover{background:#2d3138;color:#e8e6e1;}' +
      '.x{background:none;border:0;color:#b9b4a8;cursor:pointer;font-size:16px;line-height:1;padding:0 4px;}' +
      '.master{display:flex;align-items:center;justify-content:space-between;padding:7px 10px;margin:0 0 8px;' +
      'border-radius:8px;border:1px solid #3a3e46;background:#1e2128;cursor:pointer;user-select:none;}' +
      '.master.on{background:rgba(217,164,65,.2);border-color:#d9a441;}' +
      '.master input{position:absolute;opacity:0;pointer-events:none;}' +
      '.master .lbl{font-weight:600;font-size:12px;}' +
      '.pill{font-size:10px;font-weight:700;letter-spacing:.04em;padding:2px 8px;border-radius:999px;background:#2f333c;color:#9aa2ae;}' +
      '.master.on .pill{background:#d9a441;color:#14161a;}' +
      '.modes{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:0 0 8px;}' +
      '.modes label{display:flex;flex-direction:column;gap:1px;padding:5px 7px;border-radius:7px;' +
      'border:1px solid #3a3e46;background:#1c1f25;cursor:pointer;}' +
      '.modes label.active{border-color:#d9a441;background:rgba(217,164,65,.12);}' +
      '.modes .mh{display:flex;align-items:center;gap:4px;font-weight:600;font-size:12px;}' +
      '.modes .ms{font-size:10px;color:#9aa2ae;padding-left:16px;}' +
      '.site{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:0 0 6px;padding:4px 7px;' +
      'border-radius:6px;background:#1b1e24;border:1px solid #2d313a;font-size:11px;color:#b9b4a8;}' +
      '.site.paused{border-color:#6a7280;background:#22262e;color:#e8e6e1;}' +
      '.site span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;}' +
      '.site button{background:#23262c;color:#e8e6e1;border:1px solid #3a3e46;border-radius:5px;padding:2px 7px;font-size:10px;cursor:pointer;}' +
      '.sec{border-top:1px solid #2b2f37;margin-top:6px;padding-top:6px;}' +
      '.row{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:4px 0;}' +
      '.row span{flex:1;white-space:nowrap;}' +
      'input[type=range]{flex:1.25;accent-color:#d9a441;margin:0;}' +
      'output{width:44px;text-align:right;font-variant-numeric:tabular-nums;color:#b9b4a8;font-size:11px;}' +
      'select,button.btn{background:#23262c;color:#e8e6e1;border:1px solid #3a3e46;border-radius:6px;padding:3px 7px;font:inherit;}' +
      'button.btn{width:100%;margin:4px 0 6px;cursor:pointer;}button.btn:hover:not(:disabled){background:#2d3138;}' +
      'button.btn:disabled{opacity:.45;cursor:not-allowed;}' +
      '.st{min-height:14px;margin-top:5px;font-size:11px;color:#8f97a3;}';
    hudRoot.appendChild(style);

    const card = document.createElement('div');
    card.className = 'card';
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeHud();
      } else {
        e.stopPropagation();
      }
    });

    const hdr = document.createElement('div');
    hdr.className = 'hdr';
    const title = document.createElement('span');
    title.textContent = 'Vuarbit HUD';
    const hdrR = document.createElement('div');
    hdrR.className = 'hdr-r';
    const rstBtn = document.createElement('button');
    rstBtn.className = 'rst';
    rstBtn.textContent = 'Reset';
    rstBtn.addEventListener('click', () => {
      exitFreeze();
      settings = sanitizeSettings({
        ...DEFAULT_SETTINGS,
        enabled: settings.enabled,
        mode: settings.mode,
        pausedHosts: settings.pausedHosts,
      });
      hudLastCvdType = 'none';
      syncHud();
      persistAndApply(false, true);
    });
    const closeBtn = document.createElement('button');
    closeBtn.className = 'x';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close (Esc / Alt+Shift+O)';
    closeBtn.addEventListener('click', closeHud);
    hdrR.append(rstBtn, closeBtn);
    hdr.append(title, hdrR);
    card.appendChild(hdr);

    // Prominent ON/OFF master toggle
    const master = document.createElement('label');
    master.className = 'master';
    master.dataset.role = 'master';
    const masterCb = document.createElement('input');
    masterCb.type = 'checkbox';
    masterCb.dataset.key = 'enabled';
    masterCb.addEventListener('change', () => onHudChange('enabled', true));
    const masterLbl = document.createElement('span');
    masterLbl.className = 'lbl';
    masterLbl.textContent = 'Vision Overlay';
    const masterPill = document.createElement('span');
    masterPill.className = 'pill';
    masterPill.dataset.role = 'pill';
    masterPill.textContent = 'OFF';
    master.append(masterCb, masterLbl, masterPill);
    card.appendChild(master);

    // Per-site pause bar
    const siteBar = document.createElement('div');
    siteBar.className = 'site';
    siteBar.dataset.role = 'siteBar';
    const siteSpan = document.createElement('span');
    siteSpan.dataset.role = 'siteHost';
    const pauseBtn = document.createElement('button');
    pauseBtn.dataset.role = 'pauseSite';
    pauseBtn.addEventListener('click', () => {
      const host = getPageHost();
      if (!host) return;
      settings = toggleHostPaused(settings, host);
      syncHud();
      persistAndApply(!freezeActive && canFreezeNow(settings, host), true);
    });
    siteBar.append(siteSpan, pauseBtn);
    card.appendChild(siteBar);

    const modes = document.createElement('div');
    modes.className = 'modes';
    for (const [val, txt, sub] of [
      ['freeze', 'Freeze', 'Best fidelity'],
      ['realtime', 'Realtime', 'Live approx.'],
    ]) {
      const l = document.createElement('label');
      l.dataset.modeCard = val;
      const mh = document.createElement('span');
      mh.className = 'mh';
      const r = document.createElement('input');
      r.type = 'radio';
      r.name = 'hud-mode';
      r.value = val;
      r.addEventListener('change', () => onHudChange('mode', true));
      mh.append(r, ' ' + txt);
      const ms = document.createElement('span');
      ms.className = 'ms';
      ms.textContent = sub;
      l.append(mh, ms);
      modes.appendChild(l);
    }
    card.appendChild(modes);

    // Clinical preset selector
    const presetRow = document.createElement('label');
    presetRow.className = 'row';
    const presetSpan = document.createElement('span');
    presetSpan.textContent = 'Preset';
    const presetSel = document.createElement('select');
    presetSel.dataset.key = 'preset';
    presetSel.style.maxWidth = '175px';
    presetSel.addEventListener('change', () => {
      const val = presetSel.value;
      if (val === 'custom' || val === 'none') return;
      const next = applyPreset(settings, val, getPageHost());
      const shouldCapture = next.mode === 'freeze' && !freezeActive;
      settings = next;
      hudLastCvdType = settings.cvdType;
      syncHud();
      persistAndApply(shouldCapture, true);
    });
    presetRow.append(presetSpan, presetSel);
    card.appendChild(presetRow);

    const capBtn = document.createElement('button');
    capBtn.type = 'button';
    capBtn.className = 'btn';
    capBtn.dataset.role = 'capture';
    capBtn.textContent = 'Capture / Freeze now (Alt+Shift+F)';
    capBtn.addEventListener('click', () => {
      if (isNeutralSettings(settings)) {
        if (hudStatusEl) hudStatusEl.textContent = 'Pick a preset or adjust a slider first.';
        return;
      }
      let next = sanitizeSettings({ ...settings, enabled: true, mode: 'freeze' });
      const host = getPageHost();
      if (isHostPaused(next, host)) next = toggleHostPaused(next, host);
      settings = next;
      syncHud();
      persistAndApply(true, true);
    });
    card.appendChild(capBtn);

    const makeToggle = (id, labelText) => {
      const l = document.createElement('label');
      l.className = 'row';
      l.dataset.row = id;
      const sp = document.createElement('span');
      sp.textContent = labelText;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.key = id;
      cb.addEventListener('change', () => onHudChange(id, true));
      l.append(sp, cb);
      return l;
    };

    const makeSlider = (id, labelText, min, max, step) => {
      const l = document.createElement('label');
      l.className = 'row';
      l.dataset.row = id;
      const sp = document.createElement('span');
      sp.textContent = labelText;
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = String(step);
      inp.dataset.key = id;
      inp.addEventListener('input', () => onHudChange(id, false));
      inp.addEventListener('change', () => onHudChange(id, true));
      const out = document.createElement('output');
      out.dataset.out = id;
      l.append(sp, inp, out);
      return l;
    };

    for (const [key, label] of HUD_PCT_SLIDERS) {
      card.appendChild(makeSlider(key, label, 0, 100, 1));
    }
    card.appendChild(makeSlider('astigmatismD', 'Astigmatism (D)', 0, 4, 0.25));
    card.appendChild(makeSlider('astigmatismAxis', 'Astig. axis', 0, 180, 5));

    // CVD type & severity grouped directly together
    const cvdSec = document.createElement('div');
    cvdSec.className = 'sec';
    const cvdRow = document.createElement('label');
    cvdRow.className = 'row';
    const cvdSpan = document.createElement('span');
    cvdSpan.textContent = 'CVD type';
    const sel = document.createElement('select');
    sel.dataset.key = 'cvdType';
    for (const [v, t] of [
      ['none', 'None'], ['deutan', 'Deutan (most common)'], ['protan', 'Protan'],
      ['tritan', 'Tritan'], ['achromatopsia', 'Achromatopsia'],
    ]) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = t;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => onHudChange('cvdType', true));
    cvdRow.append(cvdSpan, sel);
    cvdSec.appendChild(cvdRow);
    cvdSec.appendChild(makeSlider('cvdSeverity', 'CVD severity', 0, 100, 1));
    card.appendChild(cvdSec);

    const freezeSec = document.createElement('div');
    freezeSec.className = 'sec';
    freezeSec.dataset.role = 'freezeSec';
    freezeSec.appendChild(makeSlider('diplopia', 'Diplopia (freeze)', 0, 100, 1));
    freezeSec.appendChild(makeToggle('oscillopsia', 'Oscillopsia (freeze)'));
    card.appendChild(freezeSec);

    hudStatusEl = document.createElement('div');
    hudStatusEl.className = 'st';
    card.appendChild(hudStatusEl);

    hudRoot.appendChild(card);
    document.documentElement.appendChild(hudHost);
  }

  function syncHud() {
    if (!hudRoot) return;
    const s = settings;
    const byKey = (k) => hudRoot.querySelector(`[data-key="${k}"]`);
    const outOf = (k) => hudRoot.querySelector(`[data-out="${k}"]`);
    byKey('enabled').checked = s.enabled;
    const master = hudRoot.querySelector('[data-role="master"]');
    if (master) master.className = s.enabled ? 'master on' : 'master';
    const pill = hudRoot.querySelector('[data-role="pill"]');
    if (pill) pill.textContent = s.enabled ? 'ON' : 'OFF';

    const host = getPageHost();
    const paused = isHostPaused(s, host);
    const siteBar = hudRoot.querySelector('[data-role="siteBar"]');
    if (siteBar) {
      siteBar.style.display = host ? 'flex' : 'none';
      siteBar.className = paused ? 'site paused' : 'site';
    }
    const siteHost = hudRoot.querySelector('[data-role="siteHost"]');
    if (siteHost) siteHost.textContent = paused ? `Paused on ${host}` : `Active on ${host}`;
    const pauseBtn = hudRoot.querySelector('[data-role="pauseSite"]');
    if (pauseBtn) pauseBtn.textContent = paused ? 'Resume' : 'Pause site';

    const presetSel = byKey('preset');
    if (presetSel) {
      if (hudPresetMode !== s.mode) {
        hudPresetMode = s.mode;
        populatePresetSelect(presetSel, s.mode);
      }
      presetSel.value = resolvePresetValue(s, s.mode);
    }

    byKey('oscillopsia').checked = s.oscillopsia;
    byKey('cvdType').value = s.cvdType;
    hudLastCvdType = s.cvdType;
    const radio = hudRoot.querySelector(`input[name="hud-mode"][value="${s.mode}"]`);
    if (radio) radio.checked = true;
    for (const m of ['freeze', 'realtime']) {
      const mc = hudRoot.querySelector(`[data-mode-card="${m}"]`);
      if (mc) mc.className = s.mode === m ? 'active' : '';
    }

    const allPct = [...HUD_PCT_SLIDERS.map(([k]) => k), 'cvdSeverity', 'diplopia'];
    for (const k of allPct) {
      const pct = Math.round(s[k] * 100);
      byKey(k).value = String(pct);
      outOf(k).textContent = k === 'acuityLoss' ? formatSnellen(s.acuityLoss) : `${pct}%`;
    }
    byKey('astigmatismD').value = String(s.astigmatismD);
    outOf('astigmatismD').textContent = `${s.astigmatismD.toFixed(2)} D`;
    byKey('astigmatismAxis').value = String(s.astigmatismAxis);
    outOf('astigmatismAxis').textContent = `${s.astigmatismAxis}°`;
    const isFreeze = s.mode === 'freeze';
    const neutral = isNeutralSettings(s);
    const capBtn = hudRoot.querySelector('[data-role="capture"]');
    if (capBtn) {
      capBtn.style.display = isFreeze ? '' : 'none';
      capBtn.disabled = neutral;
      capBtn.title = neutral ? 'Pick a preset or adjust a slider first' : '';
    }
    const freezeSec = hudRoot.querySelector('[data-role="freezeSec"]');
    if (freezeSec) freezeSec.style.display = isFreeze ? '' : 'none';
    const axisRow = hudRoot.querySelector('[data-row="astigmatismAxis"]');
    if (axisRow) axisRow.style.display = s.astigmatismD > 0 && isFreeze ? '' : 'none';
    const dipRow = hudRoot.querySelector('[data-row="diplopia"]');
    if (dipRow) dipRow.style.display = isFreeze ? '' : 'none';
    const oscRow = hudRoot.querySelector('[data-row="oscillopsia"]');
    if (oscRow) oscRow.style.display = isFreeze ? '' : 'none';
    if (hudStatusEl && !capturing && !freezeActive) {
      if (paused) hudStatusEl.textContent = `Paused on ${host}. Click Resume to re-enable here.`;
      else if (!s.enabled) hudStatusEl.textContent = 'Overlay is OFF — toggle ON above or Alt+Shift+V.';
      else if (isFreeze && neutral) hudStatusEl.textContent = 'Pick a preset or adjust a slider to freeze.';
      else hudStatusEl.textContent = '';
    }
  }

  function onHudChange(changedKey, immediate = true) {
    if (!hudRoot) return;
    const byKey = (k) => hudRoot.querySelector(`[data-key="${k}"]`);
    const checkedMode = hudRoot.querySelector('input[name="hud-mode"]:checked');
    const next = {
      ...settings,
      enabled: byKey('enabled').checked,
      mode: checkedMode ? checkedMode.value : settings.mode,
      astigmatismD: parseFloat(byKey('astigmatismD').value) || 0,
      astigmatismAxis: parseInt(byKey('astigmatismAxis').value, 10) || 0,
      cvdType: byKey('cvdType').value,
      oscillopsia: byKey('oscillopsia').checked,
    };
    for (const [k] of HUD_PCT_SLIDERS) {
      next[k] = (parseInt(byKey(k).value, 10) || 0) / 100;
    }
    next.cvdSeverity = (parseInt(byKey('cvdSeverity').value, 10) || 0) / 100;
    next.diplopia = (parseInt(byKey('diplopia').value, 10) || 0) / 100;

    // Smart CVD auto-link matching popup behavior.
    if (changedKey === 'cvdSeverity' && next.cvdSeverity > 0 && next.cvdType === 'none') {
      next.cvdType = 'deutan';
    } else if (changedKey === 'cvdType') {
      if (next.cvdType !== 'none' && next.cvdSeverity === 0) next.cvdSeverity = 1;
      else if (next.cvdType === 'none' && hudLastCvdType !== 'none') next.cvdSeverity = 0;
    }
    hudLastCvdType = next.cvdType;

    settings = sanitizeSettings(next);
    syncHud();
    const doCapture = (changedKey === 'enabled' || changedKey === 'mode') &&
      !freezeActive && canFreezeNow(settings, getPageHost());
    persistAndApply(doCapture, immediate);
  }

  function openHud() {
    buildHud();
    syncHud();
    hudOpen = true;
    hudHost.style.display = 'block';
    promoteTopLayer(hudHost, true);
  }

  function closeHud() {
    if (!hudHost) return;
    hudOpen = false;
    demoteTopLayer(hudHost);
    hudHost.style.display = 'none';
  }

  function toggleHud() {
    if (hudOpen) closeHud();
    else openHud();
  }

  function persistAndApply(doCapture, immediate = true) {
    lastAppliedKey = JSON.stringify(settings);
    clearTimeout(hudSaveTimer);
    if (immediate) {
      chrome.storage.local.set({ vuarbit: settings });
    } else {
      hudSaveTimer = setTimeout(() => chrome.storage.local.set({ vuarbit: settings }), 120);
    }
    if (doCapture) {
      if (hudStatusEl) hudStatusEl.textContent = 'Freezing…';
      captureAndFreeze((res) => {
        if (!hudStatusEl || (res && res.error === 'cancelled')) return;
        if (res && res.error === 'neutral') {
          hudStatusEl.textContent = 'Pick a preset or adjust a slider first.';
          return;
        }
        hudStatusEl.textContent = res && res.ok
          ? 'Frozen. Click or Esc to exit.'
          : 'Capture failed: ' + ((res && res.error) || 'unknown');
      });
    } else {
      applyAll(!immediate);
    }
  }

  // ---------------------------------------------------------------- orchestration & hotkeys

  function applyAll(coalesceRealtime = false) {
    lastAppliedKey = JSON.stringify(settings);
    if (hudOpen) syncHud();
    const active = isActiveHere();
    if (active && settings.mode === 'freeze' && capturing) {
      return;
    }
    if (active && settings.mode === 'freeze' && freezeActive) {
      applyShaderSettings();
      syncRenderLoop();
      if (freezeBadgeText) freezeBadgeText.textContent = frozenBadgeLabel();
      return;
    }
    exitFreeze();
    if (active && settings.mode === 'realtime') {
      if (coalesceRealtime && rtHost) scheduleRealtimeUpdate();
      else applyRealtime(false);
    } else {
      removeRealtime();
    }
  }

  function handleCommand(command) {
    if (command === 'toggle-hud') {
      toggleHud();
      return;
    }
    if (command === 'toggle-enabled') {
      const host = getPageHost();
      if (settings.enabled && isHostPaused(settings, host)) {
        // Unpause this site instead of silently disabling globally.
        settings = toggleHostPaused(settings, host);
        persistAndApply(settings.mode === 'freeze' && !freezeActive, true);
        return;
      }
      if (settings.mode === 'freeze') {
        if (freezeActive || capturing) {
          exitFreeze();
          settings = sanitizeSettings({ ...settings, enabled: false });
          persistAndApply(false, true);
        } else if (isNeutralSettings(settings)) {
          if (hudOpen && hudStatusEl) hudStatusEl.textContent = 'Pick a preset or adjust a slider first.';
          else showFreezeBadge('Pick a preset or slider first (Alt+Shift+O)', 'hint');
        } else {
          settings = sanitizeSettings({ ...settings, enabled: true });
          persistAndApply(true, true);
        }
        return;
      }
      settings = sanitizeSettings({ ...settings, enabled: !settings.enabled });
      persistAndApply(false, true);
      return;
    }
    if (command === 'capture-freeze') {
      if (freezeActive || capturing) {
        exitFreeze();
        settings = sanitizeSettings({ ...settings, enabled: false });
        persistAndApply(false, true);
      } else if (isNeutralSettings(settings)) {
        if (hudOpen && hudStatusEl) hudStatusEl.textContent = 'Pick a preset or adjust a slider first.';
        else showFreezeBadge('Pick a preset or slider first (Alt+Shift+O)', 'hint');
      } else {
        let next = sanitizeSettings({ ...settings, enabled: true, mode: 'freeze' });
        const host = getPageHost();
        if (isHostPaused(next, host)) next = toggleHostPaused(next, host);
        settings = next;
        persistAndApply(true, true);
      }
    }
  }

  function handleFullscreenChange() {
    if (isActiveHere() && settings.mode === 'realtime') {
      applyRealtime(true);
    } else if (freezeActive) {
      const c = document.getElementById('vuarbit-overlay');
      if (c) {
        resizeCanvas(c);
        promoteTopLayer(c, true);
        drawFrame();
      }
      if (freezeBadgeHost && freezeBadgeHost.style.display !== 'none') {
        promoteTopLayer(freezeBadgeHost, true);
      }
    }
    if (hudOpen && hudHost) promoteTopLayer(hudHost, true);
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.kind !== 'vuarbit') return;
    hasExternalUpdate = true;
    if (msg.type === 'apply') {
      settings = sanitizeSettings(msg.settings);
      if (msg.exitFreeze) exitFreeze();
      if (msg.captureIfNotFrozen && isActiveHere() && settings.mode === 'freeze' && !freezeActive) {
        if (hudOpen) syncHud();
        captureAndFreeze((res) => sendResponse(res));
        return true;
      }
      applyAll();
      sendResponse({ ok: true });
    } else if (msg.type === 'capture') {
      if (msg.settings) settings = sanitizeSettings(msg.settings);
      captureAndFreeze((res) => sendResponse(res));
      return true; // async response
    } else if (msg.type === 'command') {
      handleCommand(msg.command);
      sendResponse({ ok: true });
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.vuarbit || !changes.vuarbit.newValue) return;
    hasExternalUpdate = true;
    const next = sanitizeSettings(changes.vuarbit.newValue);
    if (JSON.stringify(next) === lastAppliedKey) return;
    settings = next;
    applyAll();
  });

  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (hudOpen) {
      closeHud();
    } else if (freezeActive || capturing) {
      exitFreeze();
    }
  });

  window.addEventListener('resize', () => {
    if (freezeActive) {
      const c = document.getElementById('vuarbit-overlay');
      if (c) {
        resizeCanvas(c);
        drawFrame();
      }
    } else if (isActiveHere() && settings.mode === 'realtime' && settings.acuityLoss > 0) {
      clearTimeout(rtResizeTimer);
      rtResizeTimer = setTimeout(() => {
        if (isActiveHere() && settings.mode === 'realtime') applyRealtime(false);
      }, 100);
    }
  });

  chrome.storage.local.get('vuarbit', (stored) => {
    if (hasExternalUpdate) return;
    if (stored && stored.vuarbit) {
      settings = sanitizeSettings(stored.vuarbit);
    }
    if (isActiveHere()) applyAll();
  });
})();
