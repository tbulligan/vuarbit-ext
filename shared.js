// Vuarbit Vision Overlay — shared constants, clinical presets & math helpers.
// Loaded in popup (script tag), content script (manifest + executeScript),
// and background worker/event page. Idempotent on re-injection.

(() => {
  if (globalThis.__vuarbitShared) return;

  const CVD_TYPES = Object.freeze({
    none: 0,
    deutan: 1,
    protan: 2,
    tritan: 3,
    achromatopsia: 4,
  });

  // Exact Machado (2009) linear-RGB CVD matrices & Purkinje scotopic rod
  // achromatopsia weights matching vision.frag.glsl:706-727 (5 cols: R G B A off).
  const CVD_MATRICES = Object.freeze({
    deutan: [
      [0.367322, 0.860646, -0.227968, 0, 0],
      [0.280085, 0.672501, 0.047413, 0, 0],
      [-0.011820, 0.042940, 0.968881, 0, 0],
    ],
    protan: [
      [0.152286, 1.052583, -0.204868, 0, 0],
      [0.114503, 0.786281, 0.099216, 0, 0],
      [-0.003882, -0.048116, 1.051998, 0, 0],
    ],
    tritan: [
      [1.255528, -0.076749, -0.178779, 0, 0],
      [-0.078411, 0.930809, 0.147602, 0, 0],
      [0.004733, 0.691367, 0.303900, 0, 0],
    ],
    achromatopsia: [
      [0.05, 0.62, 0.33, 0, 0],
      [0.05, 0.62, 0.33, 0, 0],
      [0.05, 0.62, 0.33, 0, 0],
    ],
  });

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    mode: 'freeze', // 'freeze' | 'realtime'
    acuityLoss: 0, // 0..1 LogMAR scale: 0 = 20/20 (1.00), 1 = 20/400 (0.05)
    astigmatismD: 0, // 0..4 diopters
    astigmatismAxis: 90, // 0..180 deg
    glaucoma: 0,
    amd: 0,
    cataract: 0,
    dr: 0,
    rp: 0,
    albinism: 0,
    floaters: 0, // 0..1 (vitreous muscae volitantes)
    cvdType: 'none',
    cvdSeverity: 0,
    diplopia: 0, // freeze only, 0..1 scales -2.8°/+0.3° split
    oscillopsia: false, // freeze only, 2.5 Hz sawtooth MLN jerk drift
    pausedHosts: Object.freeze([]),
  });

  const CONDITION_KEYS = Object.freeze([
    'acuityLoss', 'astigmatismD', 'astigmatismAxis', 'glaucoma', 'amd',
    'cataract', 'dr', 'rp', 'albinism', 'floaters', 'cvdType',
    'cvdSeverity', 'diplopia', 'oscillopsia',
  ]);

  // Universally recognized clinical presets mapped strictly to effects this
  // extension actually simulates (no aphakic spectacle dynamics).
  const PRESETS = Object.freeze([
    Object.freeze({ id: 'glaucoma', label: 'Glaucoma', values: { glaucoma: 0.65 } }),
    Object.freeze({ id: 'amd', label: 'Macular AMD (wet)', values: { amd: 0.65 } }),
    Object.freeze({ id: 'cataract', label: 'Cataract', values: { cataract: 0.68 } }),
    Object.freeze({ id: 'dr', label: 'Diabetic Retinopathy', values: { dr: 0.62, acuityLoss: 0.20 } }),
    Object.freeze({ id: 'rp', label: 'Retinitis Pigmentosa', values: { rp: 0.68 } }),
    Object.freeze({ id: 'albinism', label: 'Ocular Albinism', values: { albinism: 0.65, acuityLoss: 0.45 } }),
    Object.freeze({ id: 'deutan', label: 'Deuteranopia (Red-Green)', values: { cvdType: 'deutan', cvdSeverity: 1 } }),
    Object.freeze({ id: 'protan', label: 'Protanopia (Red-Green)', values: { cvdType: 'protan', cvdSeverity: 1 } }),
    Object.freeze({ id: 'tritan', label: 'Tritanopia (Blue-Yellow)', values: { cvdType: 'tritan', cvdSeverity: 1 } }),
    Object.freeze({ id: 'achromatopsia', label: 'Achromatopsia (Monochrome)', values: { cvdType: 'achromatopsia', cvdSeverity: 1, acuityLoss: 0.54 } }),
    Object.freeze({ id: 'low_vision', label: 'Low Vision (20/200)', values: { acuityLoss: 0.77 } }),
    Object.freeze({ id: 'astigmatism', label: 'Astigmatism (2.5 D)', values: { astigmatismD: 2.5, astigmatismAxis: 90 } }),
    Object.freeze({ id: 'diplopia_mln', label: 'Diplopia & Nystagmus', freezeOnly: true, values: { diplopia: 0.85, oscillopsia: true, acuityLoss: 0.15 } }),
  ]);

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
  }

  function acuityLossToDecimal(loss) {
    const t = clamp(loss, 0, 1);
    return t <= 0 ? 1.0 : Math.pow(0.05, t);
  }

  // Desktop-FOV calibrated LogMAR blur curve (~28 deg monitor VFOV vs 62 deg 3D
  // scene): 20/200 (loss 0.77) -> ~0.0123 UV, 20/400 (loss 1.0) -> ~0.0219 UV.
  function computeAcuityBlurUV(loss) {
    const a = acuityLossToDecimal(loss);
    if (a >= 0.999) return 0;
    const marExcess = 1.0 / a - 1.0;
    return clamp(0.0022 * Math.pow(marExcess, 0.78), 0, 0.034);
  }

  function formatSnellen(loss) {
    const a = acuityLossToDecimal(loss);
    const raw = 20 / a;
    const denom = raw <= 30
      ? Math.round(raw)
      : raw <= 100
        ? Math.round(raw / 5) * 5
        : Math.round(raw / 10) * 10;
    return `20/${denom}`;
  }

  // Calibrated 2.5 Hz decelerating-exponential MLN jerk waveform matching
  // ../vuarbit/src/state.js (slow drift + rapid corrective saccade).
  function sampleMlnWaveform(tSec) {
    const freqHz = 2.5;
    const phase = (((tSec * freqHz) % 1) + 1) % 1;
    const slowFrac = 0.84;
    const decelK = 1.5;
    const expDenom = 1.0 - Math.exp(-decelK);
    const halfAmpDeg = 0.65; // Tuned for flat-page reading (~1.3 deg p2p jerk without edge thrash)

    let posNorm;
    let velNorm;
    if (phase < slowFrac) {
      const u = phase / slowFrac;
      const e = Math.exp(-decelK * u);
      const frac = (1.0 - e) / expDenom;
      posNorm = 1.0 - 2.0 * frac;
      velNorm = (-2.0 * (decelK * e) / expDenom) / slowFrac;
    } else {
      const u = (phase - slowFrac) / (1.0 - slowFrac);
      const s = u * u * (3.0 - 2.0 * u);
      posNorm = -1.0 + 2.0 * s;
      velNorm = (12.0 * u * (1.0 - u)) / (1.0 - slowFrac);
    }

    const dxDeg = halfAmpDeg * posNorm;
    const velDegS = halfAmpDeg * velNorm * freqHz;
    return {
      offsetUV: dxDeg / 62.0,
      velUV: clamp(Math.abs(velDegS) / 1350.0, 0, 0.011),
    };
  }

  // Photophobia / infantile-nystagmus drive (0..1) matching ../vuarbit/src/personas.js:
  // Ocular Albinism directly, or complete Achromatopsia (rod monochromacy) at 0.35.
  function computePhotophobiaDrive(raw) {
    if (!raw || typeof raw !== 'object') return 0;
    const alb = clamp(Number(raw.albinism ?? 0), 0, 1);
    const achrom = raw.cvdType === 'achromatopsia'
      ? clamp(Number(raw.cvdSeverity ?? 0), 0, 1) * 0.35
      : 0;
    return Math.max(alb, achrom);
  }

  // Continuous ~3.8 Hz horizontal infantile pendular/jerk nystagmus matching
  // ../vuarbit/src/optics.js (calibrated for 2D desktop page reading).
  function sampleInfantileNystagmus(tSec, photoDrive) {
    const drive = clamp(Number(photoDrive ?? 0), 0, 1);
    if (drive <= 0.005) return { offsetUV: 0, velUV: 0 };
    const ampDeg = drive * 0.95;
    const omega = 2.0 * Math.PI * 3.8;
    const phase = tSec * omega;
    const dxDeg = ampDeg * (Math.sin(phase) + 0.22 * Math.sin(2.0 * phase + 0.4));
    const velDegS = ampDeg * omega * (Math.cos(phase) + 0.44 * Math.cos(2.0 * phase + 0.4));
    return {
      offsetUV: dxDeg / 62.0,
      velUV: clamp(Math.abs(velDegS) / 1350.0, 0, 0.011),
    };
  }

  function cvdFilterValue(type, severity) {
    const target = CVD_MATRICES[type];
    if (!target) return null;
    const s = clamp(severity, 0, 1);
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
    return rows.join(' ');
  }

  function sanitizePausedHosts(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const h = item.trim().toLowerCase();
      if (!h || h.length > 255 || seen.has(h)) continue;
      seen.add(h);
      out.push(h);
      if (out.length >= 200) break;
    }
    return out;
  }

  function sanitizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    let acuityLoss = src.acuityLoss;
    if (acuityLoss == null && Number.isFinite(src.blurPx) && src.blurPx > 0) {
      acuityLoss = clamp(src.blurPx / 6.5, 0, 1);
    }
    return {
      enabled: Boolean(src.enabled),
      mode: src.mode === 'realtime' ? 'realtime' : 'freeze',
      acuityLoss: clamp(Number(acuityLoss ?? 0), 0, 1),
      astigmatismD: clamp(Number(src.astigmatismD ?? 0), 0, 4),
      astigmatismAxis: clamp(Math.round(Number(src.astigmatismAxis ?? 90)), 0, 180),
      glaucoma: clamp(Number(src.glaucoma ?? 0), 0, 1),
      amd: clamp(Number(src.amd ?? 0), 0, 1),
      cataract: clamp(Number(src.cataract ?? 0), 0, 1),
      dr: clamp(Number(src.dr ?? 0), 0, 1),
      rp: clamp(Number(src.rp ?? 0), 0, 1),
      albinism: clamp(Number(src.albinism ?? 0), 0, 1),
      floaters: clamp(Number(src.floaters ?? 0), 0, 1),
      cvdType: Object.prototype.hasOwnProperty.call(CVD_TYPES, src.cvdType) ? src.cvdType : 'none',
      cvdSeverity: clamp(Number(src.cvdSeverity ?? 0), 0, 1),
      diplopia: clamp(Number(src.diplopia ?? 0), 0, 1),
      oscillopsia: Boolean(src.oscillopsia),
      pausedHosts: sanitizePausedHosts(src.pausedHosts),
    };
  }

  function applyPreset(current, presetId, host = '') {
    const preset = PRESETS.find((p) => p.id === presetId);
    if (!preset) return sanitizeSettings(current);
    const base = sanitizeSettings(current);
    const h = String(host || '').trim().toLowerCase();
    return sanitizeSettings({
      ...DEFAULT_SETTINGS,
      enabled: true,
      mode: preset.freezeOnly ? 'freeze' : base.mode,
      pausedHosts: h ? base.pausedHosts.filter((x) => x !== h) : base.pausedHosts,
      ...preset.values,
    });
  }

  function isNeutralSettings(raw) {
    const s = sanitizeSettings(raw);
    return CONDITION_KEYS.every((k) => {
      if (k === 'astigmatismAxis') return true;
      if (k === 'cvdSeverity' && s.cvdType === 'none') return true;
      return s[k] === DEFAULT_SETTINGS[k];
    });
  }

  function detectPresetId(raw) {
    const s = sanitizeSettings(raw);
    if (isNeutralSettings(s)) return 'none';
    for (const p of PRESETS) {
      const target = sanitizeSettings({ ...DEFAULT_SETTINGS, ...p.values });
      const match = CONDITION_KEYS.every((k) => {
        if (k === 'astigmatismAxis' && target.astigmatismD === 0 && s.astigmatismD === 0) return true;
        if (typeof target[k] === 'number') return Math.abs(s[k] - target[k]) <= 0.015;
        return s[k] === target[k];
      });
      if (match) return p.id;
    }
    return 'custom';
  }

  function resolvePresetValue(raw, mode) {
    const detected = detectPresetId(raw);
    if (mode === 'realtime' && PRESETS.some((p) => p.id === detected && p.freezeOnly)) {
      return 'custom';
    }
    return detected;
  }

  function getActivePresetLabel(raw) {
    const id = detectPresetId(raw);
    if (id === 'none') return '';
    const p = PRESETS.find((x) => x.id === id);
    return p ? p.label : 'Custom';
  }

  function populatePresetSelect(sel, mode) {
    const doc = sel.ownerDocument;
    sel.replaceChildren();
    const addOpt = (value, text, disabled = false, hidden = false) => {
      const o = doc.createElement('option');
      o.value = value;
      o.textContent = text;
      if (disabled) o.disabled = true;
      if (hidden) o.hidden = true;
      sel.appendChild(o);
    };
    addOpt('none', 'Select a preset…', true, true);
    const freezeOnly = [];
    for (const p of PRESETS) {
      if (mode === 'realtime' && p.freezeOnly) {
        freezeOnly.push(p);
        continue;
      }
      addOpt(p.id, p.label);
    }
    if (freezeOnly.length) {
      const grp = doc.createElement('optgroup');
      grp.label = 'Freeze mode only';
      for (const p of freezeOnly) {
        const o = doc.createElement('option');
        o.value = p.id;
        o.textContent = p.label;
        o.disabled = true;
        grp.appendChild(o);
      }
      sel.appendChild(grp);
    }
    addOpt('custom', 'Custom', true, true);
  }

  function extractHost(url) {
    if (typeof url !== 'string') return '';
    if (/^file:/i.test(url)) return 'file://';
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return (u.hostname || '').toLowerCase();
    } catch {
      return '';
    }
  }

  function isHostPaused(raw, host) {
    if (!host) return false;
    const h = String(host).toLowerCase();
    const list = raw && Array.isArray(raw.pausedHosts) ? raw.pausedHosts : [];
    return list.includes(h);
  }

  function canFreezeNow(raw, host) {
    const s = sanitizeSettings(raw);
    return s.enabled && s.mode === 'freeze' && !isNeutralSettings(s) && !isHostPaused(s, host);
  }

  function toggleHostPaused(raw, host) {
    const s = sanitizeSettings(raw);
    const h = String(host || '').trim().toLowerCase();
    if (!h) return s;
    const exists = s.pausedHosts.includes(h);
    const nextHosts = exists
      ? s.pausedHosts.filter((x) => x !== h)
      : [...s.pausedHosts, h];
    return sanitizeSettings({ ...s, pausedHosts: nextHosts });
  }

  function isInjectableUrl(url) {
    return typeof url === 'string' && /^(https?|file):/i.test(url);
  }

  globalThis.__vuarbitShared = Object.freeze({
    CVD_TYPES,
    CVD_MATRICES,
    DEFAULT_SETTINGS,
    PRESETS,
    clamp,
    acuityLossToDecimal,
    computeAcuityBlurUV,
    formatSnellen,
    sampleMlnWaveform,
    computePhotophobiaDrive,
    sampleInfantileNystagmus,
    cvdFilterValue,
    sanitizeSettings,
    isNeutralSettings,
    applyPreset,
    detectPresetId,
    resolvePresetValue,
    getActivePresetLabel,
    populatePresetSelect,
    extractHost,
    isHostPaused,
    canFreezeNow,
    toggleHostPaused,
    isInjectableUrl,
  });
})();
