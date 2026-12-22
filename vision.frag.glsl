uniform sampler2D tColorOD;
uniform sampler2D tAcuityOD;
uniform sampler2D tBlurOD;
uniform sampler2D tEyelid;
uniform sampler2D tDepthOD;
uniform sampler2D tColorNonDom;
uniform sampler2D tDepthNonDom;
uniform float uHasNonDomRT;
uniform float uAcuityRtBlur;

uniform float uNear;
uniform float uFar;
uniform float uAspect;
uniform float uTime;
uniform float uGlassesOn;
uniform float uGlassesSlide;
uniform float uGlassesHand;
uniform float uGlassesBounce;
uniform float uSquint;
uniform float uEyelidClose;
uniform float uEyelidLight;
uniform float uAmbientLight;
uniform float uFatigue;
uniform float uOcclOD;
uniform float uOcclNonDom;
uniform float uFocusEffort;
uniform float uCompareNormal;
uniform vec2 uMlnOffsetUV;
uniform float uMlnVelUV;
uniform vec2 uEyeOffset;
uniform float uExposure;
uniform vec2 uResolution;
uniform float uLensProfile;
uniform float uEyeAphakia;
uniform float uAccomVerg;
uniform float uFrameShape;
uniform float uFrameColor;
uniform float uLensPowerD;
uniform float uEffLensPowerD;
uniform float uNearAddD;
uniform float uLensCylD;
uniform float uLensAxisRad;
uniform float uMyopiaD;
uniform float uPresbyopiaD;
uniform float uAstigmatismD;
uniform float uAstigmatismAxisRad;
uniform float uDomIsOS;
uniform float uAcuityBlurDom;
uniform float uAcuityBlurNonDom;
uniform vec2 uDiplopiaTan;
uniform float uPhospheneScale;
uniform float uFloaterScale;
uniform vec2 uFloaterLag;
uniform vec2 uFloaterLagSlow;
uniform float uGlaucoma;
uniform float uGlaucomaOther;
uniform float uAmd;
uniform float uAlbinism;
uniform float uCataract;
uniform float uDiabeticRetinopathy;
uniform float uRetinitisPigmentosa;
uniform float uCvdType;
uniform float uCvdSeverity;
uniform float uOsExtraMyopiaD;
uniform float uOsResidualCylD;
uniform float uIolHalo;
uniform float uDazzle;
uniform float uFastOptics;
uniform float uXrEye;
uniform vec2 uProjCenter;
uniform float uFovScale;
uniform float uEyeSuppression;
uniform float uVrClipFade;
// [vuarbit-ext] 1 = blit the captured page untouched (no tonemap/gamma shift).
uniform float uPassthrough;

varying vec2 vUv;

const float TAN_HALF_Y = 0.6008606; // tan(31 deg) for 62 deg OD camera
// Default diplopia angular offset matching state.js: -2.8 deg L (~1.8cm @ 0.375m), +0.3 deg U (~0.2cm)

float linearizeDepth(float d) {
  float ndc = d * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / max(0.0001, (uFar + uNear - ndc * (uFar - uNear)));
}

// [vuarbit-ext] Pure IEC sRGB encode without Hill-ACES tone mapping:
// WebGL2 SRGB8_ALPHA8 (or WebGL1 EXT_sRGB) decodes captured sRGB pages to
// linear light on texture read, pathologies run in linear RGB matching
// upstream Vuarbit, and this re-encodes back to display sRGB bit-identically.
vec3 linearToDisplay(vec3 lin) {
  vec3 mapped = clamp(lin, 0.0, 1.0);
  vec3 lo = mapped * 12.92;
  vec3 hi = 1.055 * pow(mapped, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), mapped));
}

// [vuarbit-ext] Pure IEC sRGB decode paired with linearToDisplay above.
vec3 displayToLinear(vec3 disp) {
  vec3 c = clamp(disp, 0.0, 1.0);
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

float sdCircle(vec2 p, vec2 c, float r) {
  return length(p - c) - r;
}

float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-5), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

// O(1) jittered micro-flash layer (no visible grid: randomized position per firing + rotated coordinates)
vec3 flashLayer(vec2 coord, float t, float closed, float decomp, float sparkScale, float speedScale, float seedOff) {
  vec2 cell = floor(coord);
  vec2 f = fract(coord);

  // Fast asynchronous per-cell firing cadence (quick 35-95ms flashes)
  float period = (0.18 + hash12(cell + vec2(seedOff, 1.7)) * 0.28) / speedScale;
  float phaseOff = hash12(cell + vec2(seedOff, 4.3)) * period;
  float ts = t + phaseOff;
  float cycle = floor(ts / period);
  float age = ts - cycle * period;

  // Ultra-quick sharp onset + fast decay flash envelope
  float peakT = 0.015 / speedScale;
  float u = age / peakT;
  float env = (u > 0.0 && u < 6.0) ? (u * exp(1.0 - u)) : 0.0;

  // Plentiful firing when closed; sparser when open
  float fireRoll = hash12(cell * 1.37 + vec2(cycle * 7.3, seedOff));
  float fireChance = mix(0.14 + decomp * 0.14, 0.58, closed);
  if (env < 0.005 || fireRoll > fireChance) return vec3(0.0);

  // Random non-grid sub-cell center per firing event
  vec2 center = vec2(
    0.16 + 0.68 * hash12(cell + vec2(cycle * 11.1, seedOff + 2.1)),
    0.16 + 0.68 * hash12(cell + vec2(cycle * 17.7, seedOff + 5.9))
  );
  vec2 d = f - center;
  float r = sparkScale * (0.65 + 0.65 * hash12(cell + vec2(cycle, seedOff + 8.3)));
  float dotMask = exp(-dot(d, d) / max(1e-5, r * r));

  // Vivid chromatic flash tint (closely matches closed-eye colorfulness when open)
  vec3 raw = hash32(cell * 2.13 + vec2(cycle * 9.1, seedOff));
  vec3 vivid = smoothstep(0.10, 0.88, raw);
  float luma = dot(vivid, vec3(0.299, 0.587, 0.114));
  vec3 tint = mix(vec3(luma), mix(vec3(0.95, 0.97, 1.0), vivid, 0.92), mix(0.84, 0.98, closed));

  float amp = mix(0.10 + decomp * 0.06, 0.52, closed);
  return tint * dotMask * env * amp;
}

// Plentiful, tiny, ultra-quick non-grid photopsia flashes (2 rotated O(1) jittered scales, 0 texture reads)
vec3 computeFlashPhosphenes(vec2 px, float t, float closed, float decomp) {
  mat2 rot1 = mat2(0.92, -0.39, 0.39, 0.92);
  mat2 rot2 = mat2(0.60,  0.80, -0.80, 0.60);
  vec3 fine = flashLayer((rot1 * px) / 16.0, t, closed, decomp, 0.12, 1.15, 3.1);
  vec3 mid = flashLayer((rot2 * px) / 30.0, t, closed, decomp, 0.13, 0.85, 19.7) * 0.72;
  return fine + mid;
}

// Shared monofocal pseudophakic IOL positive dysphotopsia (early-outs on pre-blurred luminance to skip 8-tap ring on dark/matte pixels)
vec3 sampleIolHalo(vec2 baseUv, float iolHalo, bool useNonDom) {
  if (iolHalo <= 0.01) return vec3(0.0);
  float iolLo = mix(1.05, 1.80, clamp(uAmbientLight, 0.0, 1.0));
  float iolHi = mix(2.25, 3.05, clamp(uAmbientLight, 0.0, 1.0));
  vec2 cBlurUv = clamp(baseUv, vec2(0.003), vec2(0.997));
  vec3 iolGlow = useNonDom ? texture2D(tColorNonDom, cBlurUv).rgb : texture2D(tBlurOD, cBlurUv).rgb;
  float glowLuma = dot(iolGlow, vec3(0.2126, 0.7152, 0.0722));
  if (glowLuma < iolLo * 0.40) return vec3(0.0);

  float gB = pow(smoothstep(iolLo * 0.55, iolHi * 0.90, glowLuma), 1.5);
  if (useNonDom) {
    // Non-dominant RT is unblurred quarter-res; skip discrete ring taps to avoid speckled daisy-wheel on point bulbs
    return iolGlow * gB * 0.22 * iolHalo;
  }

  vec2 invAspect = vec2(1.0 / uAspect, 1.0) / max(uFovScale, 0.5);
  vec3 ringAcc = vec3(0.0);
  const int IOL_TAPS = 8;
  int iolTaps = uFastOptics > 0.5 ? 4 : IOL_TAPS;
  float fIolTaps = float(iolTaps);
  float ringR = 0.0155;
  for (int k = 0; k < IOL_TAPS; k++) {
    if (k >= iolTaps) break;
    float ang = float(k) * (6.2831853 / fIolTaps);
    vec2 uvR = clamp(baseUv + vec2(cos(ang), sin(ang)) * ringR * invAspect, vec2(0.003), vec2(0.997));
    vec3 cR = texture2D(tBlurOD, uvR).rgb;
    float bR = pow(smoothstep(iolLo * 0.65, iolHi * 0.90, dot(cR, vec3(0.2126, 0.7152, 0.0722))), 1.5);
    ringAcc += cR * bR;
  }
  return (ringAcc * (0.20 / fIolTaps) + iolGlow * gB * 0.14) * iolHalo;
}

// Realism OD sampling (intrinsic VOD 0.7 BCVA + depth-guarded 12/16-tap adaptive CoC + smooth quarter-res +13 D blur)
// Perceptual luma in linear HDR for zero-MSAA Quest/VR FXAA edge detection
float fxaaLuma(vec3 lin) {
  float y = max(0.0, dot(lin, vec3(0.2126, 0.7152, 0.0722)));
  return sqrt(y / (1.0 + 0.5 * y));
}

// Lightweight directional FXAA on tColorOD for MSAA=0 Quest/VR sharp edges (early-outs on flat pixels)
vec3 sampleFxaaOD(vec2 cUv, vec3 colM) {
  vec2 texel = 1.0 / max(uResolution, vec2(1.0));
  vec3 colNW = texture2D(tColorOD, clamp(cUv + vec2(-texel.x, -texel.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 colNE = texture2D(tColorOD, clamp(cUv + vec2( texel.x, -texel.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 colSW = texture2D(tColorOD, clamp(cUv + vec2(-texel.x,  texel.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 colSE = texture2D(tColorOD, clamp(cUv + vec2( texel.x,  texel.y), vec2(0.001), vec2(0.999))).rgb;
  float lM = fxaaLuma(colM);
  float lNW = fxaaLuma(colNW);
  float lNE = fxaaLuma(colNE);
  float lSW = fxaaLuma(colSW);
  float lSE = fxaaLuma(colSE);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  float lRange = lMax - lMin;
  if (lRange < max(0.032, lMax * 0.115)) return colM;

  vec2 dir = vec2(
    -((lNW + lNE) - (lSW + lSE)),
     ((lNW + lSW) - (lNE + lSE))
  );
  float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-4.0), vec2(4.0)) * texel;

  vec3 rgbA = 0.5 * (
    texture2D(tColorOD, clamp(cUv + dir * (1.0 / 3.0 - 0.5), vec2(0.001), vec2(0.999))).rgb +
    texture2D(tColorOD, clamp(cUv + dir * (2.0 / 3.0 - 0.5), vec2(0.001), vec2(0.999))).rgb
  );
  vec3 rgbB = rgbA * 0.5 + 0.25 * (
    texture2D(tColorOD, clamp(cUv - dir * 0.5, vec2(0.001), vec2(0.999))).rgb +
    texture2D(tColorOD, clamp(cUv + dir * 0.5, vec2(0.001), vec2(0.999))).rgb
  );
  float lB = fxaaLuma(rgbB);
  return (lB < lMin || lB > lMax) ? rgbA : rgbB;
}

vec3 sampleOD(
  vec2 baseUv,
  float centerDepth,
  float depthCocShare,
  float isoBlurUV,
  float remIsoBlur,
  bool useBakedAcuity,
  vec2 slitAspect,
  float neuralMix,
  float astBlurUV,
  vec2 astDir,
  float hoaStrength,
  float iolHalo,
  float motionSmearUV,
  float chromaShiftUV,
  vec2 radialDir,
  float veilAmount,
  float angleSeed
) {
  vec2 invAspect = vec2(1.0 / uAspect, 1.0) / max(uFovScale, 0.5);
  vec2 perpDir = vec2(-astDir.y, astDir.x);
  vec2 cUv = clamp(baseUv, vec2(0.001), vec2(0.999));
  vec3 col = useBakedAcuity ? texture2D(tAcuityOD, cUv).rgb : texture2D(tColorOD, cUv).rgb;

  // High-plus eccentric lateral chromatic aberration (Delta = c * D)
  if (chromaShiftUV > 0.0003) {
    vec2 cOff = radialDir * chromaShiftUV * invAspect;
    vec2 uvR = clamp(baseUv + cOff, vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(baseUv - cOff, vec2(0.001), vec2(0.999));
    col.r = useBakedAcuity ? texture2D(tAcuityOD, uvR).r : texture2D(tColorOD, uvR).r;
    col.b = useBakedAcuity ? texture2D(tAcuityOD, uvB).b : texture2D(tColorOD, uvB).b;
  }

  // [vuarbit-ext] Smooth crossfade into pre-blurred quarter-res OD (sigma ~0.0073 UV) with 24-tap fine disk so crisp 2D web text never grains
  float slitPreserve = clamp((1.0 - slitAspect.y) * 2.0, 0.0, 1.0);
  float heavyBlurMix = smoothstep(0.0055, 0.0135, remIsoBlur) * mix(1.0, 0.55, slitPreserve);
  float fineBlurUV = min(remIsoBlur, 0.009);
  float blurDrive = fineBlurUV + astBlurUV + motionSmearUV;

  // Apply fast directional FXAA on sharp MSAA=0 Quest/VR pixels (desktop already uses 4x MSAA)
  if (!useBakedAcuity && uFastOptics > 0.5 && heavyBlurMix < 0.05 && blurDrive < 0.00045 && chromaShiftUV <= 0.0003) {
    col = sampleFxaaOD(cUv, col);
  }

  if (heavyBlurMix < 0.995 && blurDrive > 0.00012) {
    vec3 acc = vec3(0.0);
    vec3 accSq = vec3(0.0);
    float wSum = 0.0;
    const int TAPS = 24;
    float bokehFlat = smoothstep(0.15, 0.40, depthCocShare);
    float neuralPool = neuralMix * (1.0 - bokehFlat);
    // Compact oversampled neural Gaussian uses fixed Vogel orientation (eliminates per-pixel IGN sandpaper noise on faces/text/knobs)
    float diskSeed = mix(angleSeed, 0.0, neuralPool);
    for (int i = 0; i < TAPS; i++) {
      float fi = float(i);
      float r = sqrt((fi + 0.5) / float(TAPS));
      float theta = fi * 2.39996323 + diskSeed;
      vec2 disk = vec2(cos(theta), sin(theta)) * r;
      float dAst = dot(disk, astDir);
      float dPerp = dot(disk, perpDir);
      vec2 astOff = astDir * (dAst * astBlurUV) + perpDir * (dPerp * astBlurUV * 0.25);
      vec2 off = (disk * fineBlurUV + astOff) * slitAspect + vec2(disk.x * motionSmearUV, 0.0);
      vec2 tapUv = clamp(baseUv + off * invAspect, vec2(0.001), vec2(0.999));
      // Smooth Gaussian PSF for intrinsic acuity blur (kills uniform-disk ringing); flat CoC disc for 3D optical defocus
      float w = mix(exp(-2.2 * r * r), 1.0, bokehFlat);
      if (depthCocShare > 0.25 && fineBlurUV > 0.0028) {
        // Bilateral foreground guard on high-CoC pixels: kills foreground halos uniformly across all taps
        float tapDepth = linearizeDepth(texture2D(tDepthOD, tapUv).x);
        float fgIntrude = smoothstep(0.10, 0.32, centerDepth - tapDepth);
        w *= (1.0 - 0.90 * depthCocShare * fgIntrude);
      }
      vec3 tapCol = useBakedAcuity ? texture2D(tAcuityOD, tapUv).rgb : texture2D(tColorOD, tapUv).rgb;
      acc += tapCol * w;
      if (neuralPool > 0.005) {
        accSq += sqrt(max(tapCol, vec3(0.0))) * w;
      }
      wSum += w;
    }
    vec3 blurred = wSum > 0.001 ? (acc / wSum) : col;
    if (neuralPool > 0.005 && wSum > 0.001) {
      vec3 pMean = accSq / wSum;
      blurred = mix(blurred, pMean * pMean, neuralPool);
    }
    col = mix(col, blurred, smoothstep(0.00012, 0.00045, blurDrive));
  }

  if (heavyBlurMix > 0.005) {
    // [vuarbit-ext] 8-tap wide gather over pre-blurred target yields smooth 20/200..20/400 defocus with zero grain
    float extraR = max(0.0, isoBlurUV - 0.012) * 1.1;
    vec3 heavy;
    if (extraR + astBlurUV > 0.0005) {
      heavy = vec3(0.0);
      for (int j = 0; j < 8; j++) {
        float ang = float(j) * 0.78539816 + angleSeed * 0.5;
        vec2 hOff = (vec2(cos(ang), sin(ang)) * extraR + astDir * (cos(ang) * astBlurUV * 0.5)) * invAspect;
        heavy += texture2D(tBlurOD, clamp(baseUv + hOff, vec2(0.003), vec2(0.997))).rgb;
      }
      heavy *= 0.125;
    } else {
      heavy = texture2D(tBlurOD, clamp(baseUv, vec2(0.003), vec2(0.997))).rgb;
    }
    col = mix(col, heavy, heavyBlurMix);
  }

  // [vuarbit-ext] Directional astigmatism meridional ghost along axis (damped when heavy blur dominates)
  if (heavyBlurMix < 0.85 && astBlurUV > 0.0001) {
    vec2 astEdgeOff = astDir * astBlurUV * slitAspect * invAspect;
    vec2 uvAstP = clamp(baseUv + astEdgeOff, vec2(0.001), vec2(0.999));
    vec2 uvAstN = clamp(baseUv - astEdgeOff, vec2(0.001), vec2(0.999));
    vec3 astGhost = 0.5 * (
      (useBakedAcuity ? texture2D(tAcuityOD, uvAstP).rgb : texture2D(tColorOD, uvAstP).rgb) +
      (useBakedAcuity ? texture2D(tAcuityOD, uvAstN).rgb : texture2D(tColorOD, uvAstN).rgb)
    );
    col = mix(col, astGhost, 0.18 * (1.0 - heavyBlurMix));
  }

  // [vuarbit-ext] SDR-calibrated astigmatism & corneal HOA streaks gated on dark surround so white web pages never wash out
  if (hoaStrength > 0.01) {
    vec3 haloBase = texture2D(tBlurOD, clamp(baseUv, vec2(0.003), vec2(0.997))).rgb;
    float darkSurround = 1.0 - smoothstep(0.20, 0.55, dot(haloBase, vec3(0.2126, 0.7152, 0.0722)));
    if (darkSurround > 0.01) {
      float hoaLo = mix(0.55, 0.65, clamp(uAmbientLight, 0.0, 1.0));
      float hoaHi = mix(0.95, 1.02, clamp(uAmbientLight, 0.0, 1.0));
      float jitter = fract(angleSeed * 0.15915494);
      vec3 flare = vec3(0.0);
      // 1. Continuous IGN-jittered symmetric directional astigmatic light streaks along meridian
      const int STREAK_STEPS = 8;
      int streakSteps = uFastOptics > 0.5 ? 4 : STREAK_STEPS;
      float streakGain = float(STREAK_STEPS) / float(streakSteps);
      int streakBlurCut = uFastOptics > 0.5 ? 2 : 5;
      for (int s = 0; s < STREAK_STEPS; s++) {
        if (s >= streakSteps) break;
        float t = (float(s) + jitter) / float(streakSteps);
        float rad = 0.002 + t * t * 0.032;
        float w = exp(-t * 2.30) * 0.068 * streakGain;
        vec2 dA = astDir * rad * invAspect;
        vec2 uvP = clamp(baseUv + dA, vec2(0.003), vec2(0.997));
        vec2 uvN = clamp(baseUv - dA, vec2(0.003), vec2(0.997));
        vec3 cPos = s >= streakBlurCut ? texture2D(tBlurOD, uvP).rgb : texture2D(tColorOD, uvP).rgb;
        vec3 cNeg = s >= streakBlurCut ? texture2D(tBlurOD, uvN).rgb : texture2D(tColorOD, uvN).rgb;
        float loS = s >= streakBlurCut ? hoaLo * 0.55 : hoaLo;
        float hiS = s >= streakBlurCut ? hoaHi * 0.85 : hoaHi;
        float bPos = pow(smoothstep(loS, hiS, dot(cPos, vec3(0.2126, 0.7152, 0.0722))), 1.5);
        float bNeg = pow(smoothstep(loS, hiS, dot(cNeg, vec3(0.2126, 0.7152, 0.0722))), 1.5);
        flare += (cPos * bPos + cNeg * bNeg) * w;
      }
      // 2. Smooth spherical-aberration halo (via pre-blurred tBlurOD); subtle asymmetric surgical coma for aphakic cornea only
      float haloB = pow(smoothstep(hoaLo * 0.45, hoaHi * 0.85, dot(haloBase, vec3(0.2126, 0.7152, 0.0722))), 1.5);
      flare += haloBase * haloB * 0.24;

      if (uEyeAphakia > 0.5) {
        vec2 comaAxis = normalize(astDir + vec2(0.28, -0.46));
        const int COMA_STEPS = 3;
        int comaSteps = uFastOptics > 0.5 ? 2 : COMA_STEPS;
        float comaGain = float(COMA_STEPS) / float(comaSteps);
        for (int j = 0; j < COMA_STEPS; j++) {
          if (j >= comaSteps) break;
          float ct = (float(j) + 0.4 + jitter * 0.6) / float(comaSteps);
          vec3 comaCol = texture2D(tColorOD, clamp(baseUv + comaAxis * (0.004 + ct * 0.018) * invAspect, vec2(0.001), vec2(0.999))).rgb;
          float comaB = pow(smoothstep(hoaLo, hoaHi, dot(comaCol, vec3(0.2126, 0.7152, 0.0722))), 1.5);
          flare += comaCol * comaB * exp(-ct * 2.2) * 0.035 * comaGain;
        }
      }

      col += flare * (hoaStrength * darkSurround);
    }
  }

  col += sampleIolHalo(baseUv, iolHalo, false);

  // Add subtle linear intraocular glare before ACES + sRGB (prevents lifting blacks into gray haze)
  col += vec3(0.98, 0.96, 0.92) * veilAmount;
  return col;
}

// Uniform Vogel disk for amblyopic non-dominant eye + bilateral HOA glare streaks/halo on bright night lights
vec3 sampleOS(vec2 baseUv, float isoBlurUV, float bakedAcuityUV, float neuralMix, float motionSmearUV, vec2 astDirOS, float hoaOS, float iolHaloOS, float veilAmount, float angleSeed) {
  vec2 invAspect = vec2(1.0 / uAspect, 1.0);
  vec3 col = vec3(0.0);
  float osDiskSeed = mix(angleSeed, 0.0, neuralMix);
  if (uHasNonDomRT > 0.5) {
    float rx = clamp(isoBlurUV, 0.001, 0.036) + motionSmearUV;
    float ry = clamp(isoBlurUV, 0.001, 0.036);
    vec3 colSq = vec3(0.0);
    const int QTAPS = 4;
    for (int i = 0; i < QTAPS; i++) {
      float fi = float(i);
      float r = sqrt((fi + 0.5) / float(QTAPS));
      float theta = fi * 2.39996323 + osDiskSeed;
      vec2 off = vec2(cos(theta) * rx, sin(theta) * ry) * r;
      vec3 tapCol = texture2D(tColorNonDom, clamp(baseUv + off * invAspect, vec2(0.003), vec2(0.997))).rgb;
      col += tapCol;
      if (neuralMix > 0.005) colSq += sqrt(max(tapCol, vec3(0.0)));
    }
    col /= float(QTAPS);
    if (neuralMix > 0.005) {
      vec3 pMean = colSq / float(QTAPS);
      col = mix(col, pMean * pMean, neuralMix);
    }
  } else {
    bool useBakedOS = bakedAcuityUV > 0.0001;
    float remOsBlur = useBakedOS
      ? sqrt(max(0.0, isoBlurUV * isoBlurUV - bakedAcuityUV * bakedAcuityUV))
      : isoBlurUV;
    float heavyBlurMix = smoothstep(0.0085, 0.022, remOsBlur);
    float fineBlurUV = min(remOsBlur, 0.013);

    if (useBakedOS && fineBlurUV + motionSmearUV <= 0.00012 && heavyBlurMix < 0.005) {
      col = texture2D(tAcuityOD, clamp(baseUv, vec2(0.002), vec2(0.998))).rgb;
    } else if (heavyBlurMix < 0.995) {
      const int TAPS = 8;
      int osTaps = uFastOptics > 0.5 ? 4 : TAPS;
      float fOsTaps = float(osTaps);
      float rx = fineBlurUV + motionSmearUV;
      float ry = fineBlurUV;
      vec3 colSq = vec3(0.0);
      for (int i = 0; i < TAPS; i++) {
        if (i >= osTaps) break;
        float fi = float(i);
        float r = sqrt((fi + 0.5) / fOsTaps);
        float theta = fi * 2.39996323 + osDiskSeed;
        vec2 off = vec2(cos(theta) * rx, sin(theta) * ry) * r;
        vec2 tapUv = clamp(baseUv + off * invAspect, vec2(0.002), vec2(0.998));
        vec3 tapCol = useBakedOS ? texture2D(tAcuityOD, tapUv).rgb : texture2D(tColorOD, tapUv).rgb;
        col += tapCol;
        if (neuralMix > 0.005) colSq += sqrt(max(tapCol, vec3(0.0)));
      }
      col /= fOsTaps;
      if (neuralMix > 0.005) {
        vec3 pMean = colSq / fOsTaps;
        col = mix(col, pMean * pMean, neuralMix);
      }
    }
    if (heavyBlurMix > 0.005) {
      vec3 heavy = texture2D(tBlurOD, clamp(baseUv, vec2(0.003), vec2(0.997))).rgb;
      col = mix(col, heavy, heavyBlurMix);
    }
  }

  // [vuarbit-ext] Bilateral OS HOA glare (SDR-calibrated & dark-surround gated matching OD)
  if (hoaOS > 0.01) {
    vec3 haloOS = uHasNonDomRT > 0.5
      ? texture2D(tColorNonDom, clamp(baseUv, vec2(0.003), vec2(0.997))).rgb
      : texture2D(tBlurOD, clamp(baseUv, vec2(0.003), vec2(0.997))).rgb;
    float darkSurroundOS = 1.0 - smoothstep(0.20, 0.55, dot(haloOS, vec3(0.2126, 0.7152, 0.0722)));
    if (darkSurroundOS > 0.01) {
      float hoaLo = mix(0.55, 0.65, clamp(uAmbientLight, 0.0, 1.0));
      float hoaHi = mix(0.95, 1.02, clamp(uAmbientLight, 0.0, 1.0));
      float jitter = fract(angleSeed * 0.15915494);
      vec3 flareOS = vec3(0.0);
      const int OS_STREAKS = 8;
      int osStreaks = uFastOptics > 0.5 ? 4 : OS_STREAKS;
      float osStreakGain = float(OS_STREAKS) / float(osStreaks);
      int osBlurCut = uFastOptics > 0.5 ? 1 : 2;
      for (int s = 0; s < OS_STREAKS; s++) {
        if (s >= osStreaks) break;
        float t = (float(s) + jitter) / float(osStreaks);
        float rad = 0.0025 + t * t * 0.036;
        float w = exp(-t * 2.4) * 0.078 * osStreakGain;
        vec2 dA = astDirOS * rad * invAspect;
        vec2 uvP = clamp(baseUv + dA, vec2(0.003), vec2(0.997));
        vec2 uvN = clamp(baseUv - dA, vec2(0.003), vec2(0.997));
        vec3 cPos = uHasNonDomRT > 0.5 ? texture2D(tColorNonDom, uvP).rgb : (s >= osBlurCut ? texture2D(tBlurOD, uvP).rgb : texture2D(tColorOD, uvP).rgb);
        vec3 cNeg = uHasNonDomRT > 0.5 ? texture2D(tColorNonDom, uvN).rgb : (s >= osBlurCut ? texture2D(tBlurOD, uvN).rgb : texture2D(tColorOD, uvN).rgb);
        float loS = (uHasNonDomRT < 0.5 && s >= osBlurCut) ? hoaLo * 0.55 : hoaLo;
        float hiS = (uHasNonDomRT < 0.5 && s >= osBlurCut) ? hoaHi * 0.85 : hoaHi;
        float bPos = pow(smoothstep(loS, hiS, dot(cPos, vec3(0.2126, 0.7152, 0.0722))), 1.5);
        float bNeg = pow(smoothstep(loS, hiS, dot(cNeg, vec3(0.2126, 0.7152, 0.0722))), 1.5);
        flareOS += (cPos * bPos + cNeg * bNeg) * w;
      }
      float haloB = pow(smoothstep(hoaLo * 0.45, hoaHi * 0.85, dot(haloOS, vec3(0.2126, 0.7152, 0.0722))), 1.5);
      flareOS += haloOS * haloB * 0.28;
      col += flareOS * (hoaOS * darkSurroundOS);
    }
  }

  col += sampleIolHalo(baseUv, iolHaloOS, uHasNonDomRT > 0.5);

  col += vec3(0.98, 0.96, 0.92) * veilAmount;
  return col;
}

// Machado (2009) CVD & Achromatopsia (rod monochromacy) in linear RGB
vec3 applyMachadoCvdLinear(vec3 linCol) {
  if (uCvdSeverity <= 0.005 || uCvdType <= 0.5) return linCol;
  vec3 cvdCol;
  if (uCvdType < 1.5) {
    // Deutan (uCvdType == 1)
    cvdCol = vec3(
      dot(vec3(0.367322, 0.860646, -0.227968), linCol),
      dot(vec3(0.280085, 0.672501, 0.047413), linCol),
      dot(vec3(-0.011820, 0.042940, 0.968881), linCol)
    );
  } else if (uCvdType < 2.5) {
    // Protan (uCvdType == 2)
    cvdCol = vec3(
      dot(vec3(0.152286, 1.052583, -0.204868), linCol),
      dot(vec3(0.114503, 0.786281, 0.099216), linCol),
      dot(vec3(-0.003882, -0.048116, 1.051998), linCol)
    );
  } else if (uCvdType < 3.5) {
    // Tritan (uCvdType == 3)
    cvdCol = vec3(
      dot(vec3(1.255528, -0.076749, -0.178779), linCol),
      dot(vec3(-0.078411, 0.930809, 0.147602), linCol),
      dot(vec3(0.004733, 0.691367, 0.303900), linCol)
    );
  } else {
    // Achromatopsia (uCvdType == 4): complete cone absence -> scotopic rod luminance (Purkinje shift: reds darken, blue-greens brighten)
    cvdCol = vec3(dot(linCol, vec3(0.05, 0.62, 0.33)));
  }
  return mix(linCol, clamp(cvdCol, 0.0, 4.0), clamp(uCvdSeverity, 0.0, 1.0));
}

// Clinical pathologies & Machado (2009) CVD in linear HDR space before ACES + sRGB tone mapping
vec3 sampleBlurEye(vec2 uv, bool useNonDom) {
  vec2 cUv = clamp(uv, vec2(0.003), vec2(0.997));
  return useNonDom ? texture2D(tColorNonDom, cUv).rgb : texture2D(tBlurOD, cUv).rgb;
}

// Radial intraocular glare scatter over tBlurOD: 2-ring 8-tap on desktop/mobile, 1-ring 4-tap at matched mean radius on Quest
vec3 sampleScatterBlur(vec2 uv, float spread, float centerW, float inW, float outW, vec2 invAspect, bool useNonDom) {
  vec3 center = sampleBlurEye(uv, useNonDom);
  if (uFastOptics > 0.5) {
    float sFast = spread * 0.48;
    vec3 ringFast =
      sampleBlurEye(uv + vec2( sFast,  sFast) * invAspect, useNonDom) +
      sampleBlurEye(uv + vec2(-sFast,  sFast) * invAspect, useNonDom) +
      sampleBlurEye(uv + vec2( sFast, -sFast) * invAspect, useNonDom) +
      sampleBlurEye(uv + vec2(-sFast, -sFast) * invAspect, useNonDom);
    return center * centerW + ringFast * (inW + outW);
  }
  float sIn = spread * 0.50;
  float sDiag = spread * 0.7071068;
  vec3 ringIn =
    sampleBlurEye(uv + vec2( sIn,  0.0) * invAspect, useNonDom) +
    sampleBlurEye(uv + vec2(-sIn,  0.0) * invAspect, useNonDom) +
    sampleBlurEye(uv + vec2( 0.0,  sIn) * invAspect, useNonDom) +
    sampleBlurEye(uv + vec2( 0.0, -sIn) * invAspect, useNonDom);
  vec3 ringOut =
    sampleBlurEye(uv + vec2( sDiag,  sDiag) * invAspect, useNonDom) +
    sampleBlurEye(uv + vec2(-sDiag,  sDiag) * invAspect, useNonDom) +
    sampleBlurEye(uv + vec2( sDiag, -sDiag) * invAspect, useNonDom) +
    sampleBlurEye(uv + vec2(-sDiag, -sDiag) * invAspect, useNonDom);
  return center * centerW + ringIn * inW + ringOut * outW;
}

// Shared retinal-locked scotoma/mask helpers (keeps open-eye & closed-eyelid shapes 100% identical)
vec3 computeAmdMasks(vec2 pFovea) {
  float rFov = length(pFovea);
  float ang = rFov > 1e-4 ? atan(pFovea.y, pFovea.x) : 0.0;
  float irreg = 1.0 + 0.18 * sin(ang * 3.0 + 0.7) + 0.11 * cos(ang * 5.0 - 1.2);
  float scotomaR = (0.032 + 0.128 * uAmd) * irreg;
  float scotomaMask = 1.0 - smoothstep(scotomaR * 0.24, scotomaR, rFov);
  float coreMask = 1.0 - smoothstep(scotomaR * 0.12, scotomaR * 0.72, rFov);
  return vec3(scotomaMask, coreMask, scotomaR);
}

vec3 evalGlaucomaEye(vec2 pFovea, float gRaw, float eyeSign) {
  float g = clamp(gRaw, 0.0, 1.0);
  if (g <= 0.005) return vec3(0.0);
  // OD (+1): nasal = left (-x), temporal = right (+x); OS (-1): mirrored with natural inter-eye asymmetry
  float nasalX = -pFovea.x * eyeSign;
  float r = length(pFovea);
  float gAng = r > 1e-4 ? atan(pFovea.y, nasalX) : 0.0;
  float isOS = step(0.0, -eyeSign);
  float phase = isOS * 1.65;

  // Organic RNFL bundle patchiness (multi-frequency, avoids radial ring symmetry & clear holes inside nasal step)
  float patchTex = clamp(
    0.88 + 0.14 * sin(gAng * 3.0 + 0.7 + phase) * cos(r * 11.0 - 0.4 + phase * 0.5)
         + 0.10 * sin(nasalX * 9.0 + pFovea.y * 8.0 + 0.5 + phase),
    0.72,
    1.12
  );

  // Horizontal nasal raphe with subtle organic undulation (RNFL bundles respect y = 0 nasally)
  float rapheY = pFovea.y + 0.018 * sin(nasalX * 11.0 + phase);
  float supRaphe = smoothstep(-0.028, 0.038, rapheY);
  float infRaphe = 1.0 - smoothstep(-0.038, 0.028, rapheY);

  // Superior Bjerrum arcuate + superior Ronne nasal step (dominant in OD, slightly shifted in OS)
  float supWeight = mix(1.0, 0.86, isOS);
  float supArcW = mix(0.085, 0.185, smoothstep(0.15, 0.78, g));
  float rSupArc = length(vec2((nasalX - 0.04) * 0.78, (pFovea.y - (0.02 + 0.03 * isOS)) * 1.05));
  float dSupArc = (rSupArc - (0.25 + 0.02 * isOS)) / supArcW;
  float supDiscReach = smoothstep(-0.28, -0.02, nasalX);
  float supArcuate = exp(-(dSupArc * dSupArc)) * supRaphe * supDiscReach * patchTex;

  float nasalEdge = mix(0.32, 0.10, smoothstep(0.12, 0.72, g));
  float supNasalStep = supRaphe * smoothstep(nasalEdge, nasalEdge + 0.18, nasalX)
    * smoothstep(0.14, 0.28, r) * patchTex;
  float supField = clamp(max(supArcuate, supNasalStep * smoothstep(0.12, 0.52, g)), 0.0, 1.0)
    * smoothstep(0.03, 0.44, g) * supWeight;

  // Asymmetric inferior arcuate + inferior-nasal step (emerges earlier in OS for authentic non-mirrored bilateral POAG)
  float infStart = mix(0.38, 0.18, isOS);
  float infOnset = smoothstep(infStart, infStart + 0.40, g);
  float infArcW = mix(0.08, 0.175, smoothstep(0.32, 0.86, g));
  float rInfArc = length(vec2((nasalX - 0.06) * 0.80, (pFovea.y + 0.04) * 1.08));
  float dInfArc = (rInfArc - 0.28) / infArcW;
  float infArcuate = exp(-(dInfArc * dInfArc)) * infRaphe * smoothstep(-0.20, 0.10, nasalX) * patchTex;
  float infNasalEdge = mix(0.26, 0.16, isOS);
  float infNasalStep = infRaphe * smoothstep(infNasalEdge, infNasalEdge + 0.18, nasalX)
    * smoothstep(0.18, 0.32, r) * patchTex;
  float infField = clamp(max(infArcuate * 0.92, infNasalStep * 0.88), 0.0, 1.0) * infOnset;

  // Advanced constriction (>56%): spares temporal crescent & central macular island until late stage (>80%)
  float adv = smoothstep(0.56, 0.95, g);
  float tempCrescent = smoothstep(0.22, 0.46, -nasalX) * (1.0 - smoothstep(0.16, 0.34, abs(pFovea.y)))
    * (1.0 - smoothstep(0.76, 0.94, g));
  float constrictR = mix(0.58, 0.03, adv);
  float constrictW = mix(0.22, 0.055, adv);
  float effR = r + max(0.0, nasalX) * 0.16 - tempCrescent * 0.28;
  float advPeriph = smoothstep(constrictR, constrictR + constrictW, effR) * smoothstep(0.50, 0.82, g);

  // Central foveal preservation until late-stage macular split (>70%)
  float foveaClearR = mix(0.132, 0.015, smoothstep(0.70, 0.96, g));
  float foveaGuard = smoothstep(foveaClearR * 0.70, foveaClearR * 1.35, r);

  float rawLoss = max(max(supField, infField), advPeriph);
  float totalBlind = smoothstep(0.92, 1.0, g);
  float lossMask = clamp(max(rawLoss * foveaGuard, totalBlind), 0.0, 1.0);

  // Subtle end-stage dimming follows scotoma geometry (no circular RP blackout ring at moderate POAG)
  float endStage = smoothstep(0.72, 0.96, g);
  float outerDark = clamp(lossMask * smoothstep(mix(0.26, 0.02, endStage), mix(0.54, 0.10, endStage), r) * endStage * 0.92, 0.0, 1.0);
  return vec3(lossMask, outerDark, totalBlind);
}

vec3 computeGlaucomaMasks(vec2 pFovea) {
  float domSign = abs(uXrEye) > 0.5 ? uXrEye : mix(1.0, -1.0, step(0.5, uDomIsOS));
  vec3 mA = evalGlaucomaEye(pFovea, uGlaucoma, domSign);
  // 2D binocular mode (Both eyes open): Crabb & Viswanathan (2005) Integrated Visual Field + binocular summation/rivalry loss
  if (uGlaucomaOther >= 0.0 && abs(uXrEye) < 0.5) {
    vec3 mB = evalGlaucomaEye(pFovea, uGlaucomaOther, -domSign);
    float gMin = min(clamp(uGlaucoma, 0.0, 1.0), clamp(uGlaucomaOther, 0.0, 1.0));
    float fellowCarry = mix(0.28, 0.78, smoothstep(0.05, 0.70, gMin));
    float lossMask = clamp(max(min(mA.x, mB.x), max(mA.x, mB.x) * fellowCarry), 0.0, 1.0);
    float outerDark = clamp(max(min(mA.y, mB.y), max(mA.y, mB.y) * fellowCarry * 0.85), 0.0, 1.0);
    float totalBlind = min(mA.z, mB.z);
    return vec3(lossMask, outerDark, totalBlind);
  }
  return mA;
}

vec3 capScotomaTap(vec3 c) {
  float y = max(0.0, dot(c, vec3(0.2126, 0.7152, 0.0722)));
  float softY = y <= 1.45 ? y : (1.45 + (y - 1.45) / (1.0 + (y - 1.45) * 4.0));
  return y > 1e-4 ? c * (softY / y) : vec3(0.0);
}

vec2 drCloudCenter(float fk) {
  return vec2(
    (hash12(vec2(fk * 3.1, 1.7)) * 2.0 - 1.0) * 0.48,
    (hash12(vec2(fk * 2.7, 8.3)) * 2.0 - 1.0) * 0.34
  );
}

vec2 evalDrCloud(vec2 pFovea, vec2 c, float fk, float dr, float ca, float sa, float onset) {
  vec2 d = pFovea - c;
  float du = d.x * ca + d.y * sa;
  float dv = -d.x * sa + d.y * ca;
  float aspectB = 1.0 + 0.55 * hash12(vec2(fk, 6.3));
  float baseRad = (0.024 + 0.052 * hash12(vec2(fk, 4.9))) * (0.45 + 1.25 * dr);
  float dEllip = length(vec2(du / aspectB, dv));
  vec2 subOff = vec2(baseRad * 0.55, baseRad * (hash12(vec2(fk, 9.4)) - 0.5) * 0.7);
  float dSub = length(vec2(du, dv) - subOff) * 1.25;
  float dCloud = min(dEllip, dSub);
  float blotchM = (1.0 - smoothstep(baseRad * 0.22, baseRad * 1.15, dCloud)) * onset;
  float edemaM = (1.0 - smoothstep(baseRad * 0.45, baseRad * 1.95, dCloud)) * onset;
  return vec2(blotchM, edemaM);
}

vec4 computeRpMasks(vec2 pFovea, float rp, float dimness) {
  float r = length(pFovea);
  float tunnelR = mix(0.64, 0.0, pow(rp, 0.85)) * (1.0 - dimness * 0.32 * rp);
  float edgeW = mix(0.18, 0.045, rp);
  float blurBand = smoothstep(max(0.0, tunnelR - edgeW * 0.55), tunnelR + edgeW * 0.35, r);
  float tunnelMask = smoothstep(tunnelR, tunnelR + edgeW, r);
  float ringD = (r - 0.34) / 0.11;
  float ringScotoma = exp(-(ringD * ringD)) * smoothstep(0.08, 0.35, rp) * (1.0 - smoothstep(0.45, 0.72, rp)) * 0.65;
  float totalRpBlind = smoothstep(0.93, 1.0, rp);
  float rpDead = max(max(tunnelMask, ringScotoma * 0.70), totalRpBlind);
  return vec4(blurBand, tunnelMask, ringScotoma, rpDead);
}

vec3 applyLinearPathologies(vec3 linCol, vec2 uv, vec2 p, vec2 pFovea, bool useNonDom, float sunFilter, vec3 specMult, vec3 specAdd, inout float retinalVis) {
  vec2 invAspect = vec2(1.0 / uAspect, 1.0) / max(uFovScale, 0.5);
  // Absorptive amber-brown sunglasses filter on world light, then physical spectacle frame/ledge/hand, then intraocular & retinal pathologies
  vec3 sunTint = mix(vec3(1.0), vec3(0.34, 0.27, 0.14), sunFilter);
  linCol = linCol * sunTint * specMult + specAdd;

  // 1. Cataracts: wide forward disability-glare scatter (deterministic 2-ring 8-tap over tBlurOD -> smooth radial halo, zero noise/clover), monocular polyplopia, contrast loss, brunescence
  if (uCataract > 0.005) {
    float spread = 0.014 + 0.020 * uCataract;
    vec3 wideScatter = sampleScatterBlur(uv, spread, 0.24, 0.12, 0.07, invAspect, useNonDom) * sunTint;
    // Mature / hypermature cataract (>84%): collapse spatial form into diffuse light-direction perception
    float lpMix = smoothstep(0.84, 1.0, uCataract);
    if (lpMix > 0.005) {
      vec3 lpDiffuse =
        sampleBlurEye(uv + vec2( 0.09,  0.00) * invAspect, useNonDom) +
        sampleBlurEye(uv + vec2(-0.09,  0.00) * invAspect, useNonDom) +
        sampleBlurEye(uv + vec2( 0.00,  0.09) * invAspect, useNonDom) +
        sampleBlurEye(uv + vec2( 0.00, -0.09) * invAspect, useNonDom);
      if (uFastOptics > 0.5) {
        wideScatter = mix(wideScatter, (lpDiffuse * 0.25) * sunTint, lpMix * 0.92);
      } else {
        lpDiffuse +=
          sampleBlurEye(uv + vec2( 0.14,  0.14) * invAspect, useNonDom) +
          sampleBlurEye(uv + vec2(-0.14,  0.14) * invAspect, useNonDom) +
          sampleBlurEye(uv + vec2( 0.14, -0.14) * invAspect, useNonDom) +
          sampleBlurEye(uv + vec2(-0.14, -0.14) * invAspect, useNonDom);
        wideScatter = mix(wideScatter, (lpDiffuse * 0.125) * sunTint, lpMix * 0.92);
      }
    }
    float scatterLuma = dot(wideScatter, vec3(0.2126, 0.7152, 0.0722));
    float glareLo = mix(0.14, 0.32, clamp(uAmbientLight, 0.0, 1.0));
    float glareHi = mix(0.68, 1.35, clamp(uAmbientLight, 0.0, 1.0));
    float glareBoost = smoothstep(glareLo, glareHi, scatterLuma) * uCataract;
    // Signature nuclear/cortical monocular polyplopia (subtle tight offset ghosts on bright point lights)
    vec3 polyA = sampleBlurEye(uv + vec2(0.009, 0.005) * invAspect, useNonDom) * sunTint;
    vec3 polyB = sampleBlurEye(uv + vec2(-0.007, 0.008) * invAspect, useNonDom) * sunTint;
    float polyGain = uCataract * (1.0 - smoothstep(0.82, 0.98, uCataract)) * 0.22;
    vec3 polyGhost = (
      polyA * smoothstep(0.65, 1.8, dot(polyA, vec3(0.2126, 0.7152, 0.0722))) +
      polyB * smoothstep(0.65, 1.8, dot(polyB, vec3(0.2126, 0.7152, 0.0722)))
    ) * polyGain;
    float scatterMix = smoothstep(0.0, 0.94, uCataract);
    linCol = mix(linCol, wideScatter, scatterMix);
    linCol = mix(linCol, vec3(scatterLuma), uCataract * 0.30);
    linCol += wideScatter * (0.28 * uCataract + 0.42 * glareBoost) + polyGhost;
    // [vuarbit-ext] Continuous soft highlight rolloff prevents hard white clipping without ACES
    linCol = linCol / (1.0 + max(linCol - 0.85, vec3(0.0)) * (0.55 * uCataract));
    linCol *= exp(-uCataract * vec3(0.06, 0.24, 0.78));
  }

  // 2. Photophobia glare scatter (albinism iris/RPE transillumination or rod-only achromatopsia day-blindness, relieved by tinted sunglasses)
  float achromPhoto = uCvdType > 3.5 ? clamp(uCvdSeverity, 0.0, 1.0) * 0.35 : 0.0;
  float photoDrive = max(uAlbinism, achromPhoto);
  if (photoDrive > 0.005) {
    float effAlb = photoDrive * (1.0 - 0.78 * sunFilter);
    float albSpread = 0.016 + 0.018 * photoDrive;
    vec3 wideAlb = sampleScatterBlur(uv, albSpread, 0.30, 0.115, 0.06, invAspect, useNonDom) * sunTint;
    float wideLuma = dot(wideAlb, vec3(0.2126, 0.7152, 0.0722));
    float brightScatter = smoothstep(0.10, 0.85, wideLuma);
    float brightEnv = smoothstep(0.28, 0.88, clamp(uAmbientLight, 0.0, 1.0));
    float directGlare = smoothstep(0.36, 0.95, clamp(uEyelidLight, 0.0, 1.0));
    float veilDrive = clamp(brightEnv * 0.50 + directGlare * 0.75, 0.0, 1.15) * effAlb;
    float periph = smoothstep(0.15, 0.85, length(p));
    vec3 transillumTint = mix(vec3(1.0, 0.96, 0.93), vec3(1.0, 0.74, 0.68), periph * 0.50);
    // Glare flattens & washes out dark contrast rather than brightening dark cabin shadows
    linCol = mix(linCol, wideAlb, clamp(veilDrive * 0.32 + brightScatter * effAlb * 0.18, 0.0, 0.55));
    linCol += wideAlb * transillumTint * (0.45 * brightScatter * effAlb + 0.35 * veilDrive);
    // Faint iris-transillumination floor only in genuinely bright daylight or blinding direct glare (scaled by local + env brightness)
    linCol += transillumTint * (brightEnv * 0.055 + directGlare * brightScatter * 0.08) * effAlb;
    // [vuarbit-ext] Continuous soft highlight rolloff prevents hard white clipping without ACES
    linCol = linCol / (1.0 + max(linCol - 0.80, vec3(0.0)) * (0.65 * effAlb));
  }

  // 3. Wet AMD (Taylor 2018): retinal-locked central perceptual missing/blur fill-in & contrast drop (no clichéd black disk until end-stage scar)
  if (uAmd > 0.005) {
    float rFov = length(pFovea);
    vec3 amdM = computeAmdMasks(pFovea);
    float scotomaMask = amdM.x;
    float coreMask = amdM.y;
    float scotomaR = amdM.z;

    // Sample surrounding intact ring for perceptual cortical filling-in + heavy central blur wash (HDR-capped so bright lamps don't glare inside scotoma)
    vec2 ringDir = rFov > 1e-4 ? (pFovea / rFov) : vec2(1.0, 0.0);
    vec2 ringOff = ringDir * (scotomaR * 0.65) * invAspect;
    vec3 amdCenter = capScotomaTap(sampleBlurEye(uv, useNonDom) * sunTint);
    vec3 amdRing = capScotomaTap(sampleBlurEye(uv + ringOff, useNonDom) * sunTint);
    vec3 fillCol = 0.55 * amdCenter + 0.45 * amdRing;
    float fillLuma = dot(fillCol, vec3(0.2126, 0.7152, 0.0722));
    vec3 mutedFill = mix(fillCol, vec3(fillLuma * 0.84), 0.56 + 0.36 * uAmd);
    // Early macular contrast sensitivity drop on Pelli-Robson / fine central print
    float centralHalo = 1.0 - smoothstep(scotomaR * 0.5, scotomaR * 1.55, rFov);
    float amdScotoma = scotomaMask * smoothstep(0.05, 0.45, uAmd);
    linCol = mix(linCol, vec3(fillLuma), centralHalo * uAmd * 0.22);
    linCol = mix(linCol, mutedFill, amdScotoma);
    // Soft dim smudge only in severe end-stage macular scarring (>80%)
    float scarDim = smoothstep(0.78, 1.0, uAmd) * coreMask;
    linCol = mix(linCol, vec3(fillLuma * 0.22), scarDim * 0.78);
    retinalVis *= (1.0 - amdScotoma);
  }

  // 4. Crabb (2013) Glaucoma: asymmetric Bjerrum arcuate + Ronne nasal step with HDR-safe cortical filling-in (bilateral IVF in 2D, monocular in VR/preview)
  if (uGlaucoma > 0.005 || uGlaucomaOther > 0.005) {
    vec3 gM = computeGlaucomaMasks(pFovea);
    float lossMask = gM.x;
    float outerDark = gM.y;
    float totalBlind = gM.z;

    if (lossMask > 0.005) {
      // Monotonic filled Gaussian-weighted surround fill-in over tBlurOD (center + inner 4 + outer 4; 5-tap on Quest):
      // all radii <= 1.85 sigma & center-anchored Weber outlier rejection prevent ring/flower halos on point lights
      vec3 cC = sampleBlurEye(uv, useNonDom) * sunTint;
      float yC = dot(cC, vec3(0.2126, 0.7152, 0.0722));
      float rIn = mix(0.010, uFastOptics > 0.5 ? 0.018 : 0.015, lossMask);
      float dIn = rIn * 0.7071068;
      float rOut = mix(0.016, 0.026, lossMask);
      vec3 r0 = sampleBlurEye(uv + vec2( dIn,  dIn) * invAspect, useNonDom) * sunTint;
      vec3 r1 = sampleBlurEye(uv + vec2(-dIn,  dIn) * invAspect, useNonDom) * sunTint;
      vec3 r2 = sampleBlurEye(uv + vec2( dIn, -dIn) * invAspect, useNonDom) * sunTint;
      vec3 r3 = sampleBlurEye(uv + vec2(-dIn, -dIn) * invAspect, useNonDom) * sunTint;
      float y0 = dot(r0, vec3(0.2126, 0.7152, 0.0722));
      float y1 = dot(r1, vec3(0.2126, 0.7152, 0.0722));
      float y2 = dot(r2, vec3(0.2126, 0.7152, 0.0722));
      float y3 = dot(r3, vec3(0.2126, 0.7152, 0.0722));
      float ySurr = (y0 + y1 + y2 + y3 - max(max(y0, y1), max(y2, y3))) * 0.333333;

      float yRef = min(yC, ySurr);
      vec3 r4 = vec3(0.0); vec3 r5 = vec3(0.0); vec3 r6 = vec3(0.0); vec3 r7 = vec3(0.0);
      float y4 = 0.0; float y5 = 0.0; float y6 = 0.0; float y7 = 0.0;
      if (uFastOptics < 0.5) {
        r4 = sampleBlurEye(uv + vec2( rOut,  0.0) * invAspect, useNonDom) * sunTint;
        r5 = sampleBlurEye(uv + vec2(-rOut,  0.0) * invAspect, useNonDom) * sunTint;
        r6 = sampleBlurEye(uv + vec2( 0.0,  rOut) * invAspect, useNonDom) * sunTint;
        r7 = sampleBlurEye(uv + vec2( 0.0, -rOut) * invAspect, useNonDom) * sunTint;
        y4 = dot(r4, vec3(0.2126, 0.7152, 0.0722));
        y5 = dot(r5, vec3(0.2126, 0.7152, 0.0722));
        y6 = dot(r6, vec3(0.2126, 0.7152, 0.0722));
        y7 = dot(r7, vec3(0.2126, 0.7152, 0.0722));
        float yOutTrim = (y4 + y5 + y6 + y7 - max(max(y4, y5), max(y6, y7))) * 0.333333;
        yRef = min(yRef, yOutTrim);
      }
      float yLim = yRef * 1.40 + 0.04;
      float invScale = 4.5 / max(yRef, 0.05);
      float wC = 0.24 / (1.0 + max(0.0, yC - yLim) * invScale);
      float w0 = 0.14 / (1.0 + max(0.0, y0 - yLim) * invScale);
      float w1 = 0.14 / (1.0 + max(0.0, y1 - yLim) * invScale);
      float w2 = 0.14 / (1.0 + max(0.0, y2 - yLim) * invScale);
      float w3 = 0.14 / (1.0 + max(0.0, y3 - yLim) * invScale);
      vec3 capC = capScotomaTap(cC);
      vec3 fillAcc = capC * wC + capScotomaTap(r0) * w0 + capScotomaTap(r1) * w1 + capScotomaTap(r2) * w2 + capScotomaTap(r3) * w3;
      float wFill = wC + w0 + w1 + w2 + w3;
      if (uFastOptics < 0.5) {
        float w4 = 0.07 / (1.0 + max(0.0, y4 - yLim) * invScale);
        float w5 = 0.07 / (1.0 + max(0.0, y5 - yLim) * invScale);
        float w6 = 0.07 / (1.0 + max(0.0, y6 - yLim) * invScale);
        float w7 = 0.07 / (1.0 + max(0.0, y7 - yLim) * invScale);
        fillAcc += capScotomaTap(r4) * w4 + capScotomaTap(r5) * w5 + capScotomaTap(r6) * w6 + capScotomaTap(r7) * w7;
        wFill += w4 + w5 + w6 + w7;
      }

      vec3 fillMean = fillAcc / max(wFill, 1e-4);
      float fillLuma = dot(fillMean, vec3(0.2126, 0.7152, 0.0722));
      // Cortical fill-in drops chromatic saturation & local feature contrast while anchored to local ambient luminance
      vec3 filled = mix(fillMean, vec3(fillLuma), 0.64);
      filled = mix(filled, vec3(fillLuma * 0.90), 0.26);

      // Two-stage transition: blur fine detail first, then complete cortical fill-in (zero sharp HDR punch-through)
      vec3 stage1 = mix(linCol, capC, smoothstep(0.04, 0.48, lossMask));
      linCol = mix(stage1, filled, smoothstep(0.20, 0.88, lossMask));
    }

    linCol *= (1.0 - max(outerDark, totalBlind));
    retinalVis *= (1.0 - max(lossMask, max(outerDark, totalBlind)));
  }

  // 5. Diabetic Retinopathy: patchy macular edema/scotomas + eye-motion-lagging vitreous-blood floaters; 100% = dense vitreous hemorrhage
  if (uDiabeticRetinopathy > 0.005) {
    float dr = clamp(uDiabeticRetinopathy, 0.0, 1.0);
    float blotch = 0.0;
    float edema = 0.0;
    float vitFloat = 0.0;
    // [vuarbit-ext] Include mouse/scroll vitreous lag (uFloaterLag) so DR strands drift in Freeze mode too
    vec2 vitLag = (uEyeOffset + uFloaterLag) * 1.45 + uMlnOffsetUV * vec2(uAspect, 1.0) * 1.8;
    for (int k = 0; k < 7; k++) {
      float fk = float(k);
      float onset = smoothstep(fk * 0.10, fk * 0.10 + 0.28, dr);
      if (onset <= 0.002) continue;
      vec2 c = drCloudCenter(fk);
      float ca = cos(fk * 1.37);
      float sa = sin(fk * 1.37);
      vec2 cloudM = evalDrCloud(pFovea, c, fk, dr, ca, sa, onset);
      blotch = max(blotch, cloudM.x);
      edema = max(edema, cloudM.y);

      // Organic curved vitreous-blood wisp/filament lagging behind eye motion
      vec2 fc = c * 0.85 + vitLag + vec2(sin(uTime * 0.24 + fk * 2.1) * 0.035, -0.025 + cos(uTime * 0.19 + fk * 1.7) * 0.03);
      vec2 fd = p - fc;
      float fdLen = length(fd);
      float ru = fd.x * ca + fd.y * sa;
      float rv = -fd.x * sa + fd.y * ca;
      float curveDist = abs(ru - sin(rv * 22.0 + fk * 2.7) * 0.011);
      float wispLen = (0.038 + 0.045 * hash12(vec2(fk, 7.1))) * (0.55 + 0.85 * dr);
      float wispThin = 0.0045 + 0.0055 * dr;
      float wispMask = (1.0 - smoothstep(wispThin * 0.35, wispThin * 2.0, curveDist))
        * (1.0 - smoothstep(wispLen * 0.45, wispLen, abs(rv)));
      float blobR = (0.011 + 0.016 * hash12(vec2(fk, 3.9))) * (0.5 + 0.8 * dr);
      float blobMask = 1.0 - smoothstep(blobR * 0.25, blobR * 1.3, fdLen);
      vitFloat = max(vitFloat, max(wispMask * 0.85, blobMask * 0.72) * onset);
    }
    vec3 drBlur = sampleBlurEye(uv, useNonDom) * sunTint;
    float drLuma = dot(drBlur, vec3(0.2126, 0.7152, 0.0722));
    linCol = mix(linCol, mix(drBlur, vec3(drLuma), 0.35) * 0.88, edema * (0.45 + 0.42 * dr));
    // Patchy dark desaturated scotomas + drifting amber-ochre vitreous strands (scaled by local luma so blacks never glow)
    float blotchLoss = blotch * (0.58 + 0.36 * dr);
    linCol *= (1.0 - blotchLoss);
    vec3 strandTint = mix(linCol * 0.35, vec3(0.11, 0.045, 0.025) * clamp(drLuma * 2.5, 0.0, 1.0), 0.55);
    linCol = mix(linCol, strandTint, vitFloat * (0.42 + 0.38 * dr));
    float vitHeme = smoothstep(0.65, 1.0, dr);
    vec3 hemeScatter = drBlur * vec3(0.42, 0.12, 0.05) * smoothstep(0.22, 1.15, drLuma) * vitHeme * (1.0 - smoothstep(0.90, 1.0, dr));
    linCol = mix(linCol, drBlur * vec3(0.28, 0.09, 0.06), vitHeme * 0.74) + hemeScatter * 0.45;
    linCol *= (1.0 - smoothstep(0.88, 1.0, dr) * 0.90);
    retinalVis *= (1.0 - max(blotchLoss, vitHeme * 0.85));
  }

  // 6. Retinitis Pigmentosa: soft perceptual tunnel boundary + border photopsia + nyctalopia + full dead-retina blackout (zero HDR bleed)
  if (uRetinitisPigmentosa > 0.005) {
    float rp = clamp(uRetinitisPigmentosa, 0.0, 1.0);
    float dimness = 1.0 - clamp(uAmbientLight, 0.0, 1.0);
    float r = length(pFovea);
    float rpAng = r > 1e-4 ? atan(pFovea.y, pFovea.x) : 0.0;
    vec4 rpM = computeRpMasks(pFovea, rp, dimness);
    float blurBand = rpM.x;
    float tunnelMask = rpM.y;
    float ringScotoma = rpM.z;
    float rpDead = rpM.w;
    float totalRpBlind = smoothstep(0.93, 1.0, rp);
    // Soft perceptual blur & desaturation at tunnel edge instead of hard black cookie-cutter ring
    vec3 rpBlur = sampleBlurEye(uv, useNonDom) * sunTint;
    float rpBlurLuma = dot(rpBlur, vec3(0.2126, 0.7152, 0.0722));
    linCol = mix(linCol, mix(rpBlur, vec3(rpBlurLuma * 0.65), 0.72), max(blurBand, ringScotoma) * 0.85);
    // Nyctalopia: gentle shadow dim in sunlit room, strong scotopic collapse at Dusk/Night/Lights OFF
    float luma = dot(linCol, vec3(0.2126, 0.7152, 0.0722));
    float nyctThresh = mix(0.16, 0.45, dimness);
    float nyctDepth = mix(0.22, 0.90, smoothstep(0.15, 0.88, dimness));
    float dimCollapse = (1.0 - smoothstep(0.015, nyctThresh, luma)) * rp * nyctDepth;
    linCol *= (1.0 - dimCollapse);
    // Full blackout in degenerated outer retina (tunnelMask * 1.0) so bright HDR lights cannot punch through dead retina
    linCol *= (1.0 - rpDead);
    // Classic clinical RP photopsia shimmer strictly along the active degenerating tunnel border
    float rpBorder = blurBand * (1.0 - tunnelMask) * (1.0 - totalRpBlind) * smoothstep(0.15, 0.55, rp);
    float shimmer = pow(0.5 + 0.5 * sin(rpAng * 7.0 + uTime * 2.8) * cos(r * 42.0 - uTime * 2.1), 2.0);
    linCol += vec3(0.75, 0.84, 1.0) * rpBorder * shimmer * 0.032;
    retinalVis *= (1.0 - rpDead);
  }

  // 7. Machado (2009) CVD & Achromatopsia (rod monochromacy) in linear RGB
  linCol = applyMachadoCvdLinear(linCol);

  return linCol;
}

// Single-tap lookup into 96x64 Nyquist-safe separable Gaussian light field (tEyelid):
// ambient-adapted Weber-Fechner response so nearby CRT & lamps glow in dim rooms while HDR sun dominates wide hood reflections
vec3 sampleClosedEyelidGlare(vec2 baseUv) {
  vec3 eCol = texture2D(tEyelid, clamp(baseUv, vec2(0.02), vec2(0.98))).rgb;
  float luma = dot(eCol, vec3(0.2126, 0.7152, 0.0722));
  float amb = clamp(uAmbientLight, 0.0, 1.0);
  float ambT = smoothstep(0.08, 0.95, amb);
  float lo = mix(0.04, 0.20, ambT);
  float knee = mix(0.26, 1.05, ambT);
  float excess = max(0.0, luma - lo);
  float glow = excess / (excess + knee);
  float sunPunch = smoothstep(1.8, 7.5, luma) * 0.75;
  return vec3(1.0, 0.44, 0.20) * (glow * 1.15 + sunPunch);
}

// Apply ocular pathologies & Machado CVD to linear closed-eyelid light (shares exact scotoma masks with open-eye path)
vec3 applyClosedEyelidConditions(vec3 lidLin, vec2 pFovea, inout float retinalVis) {
  if (uCataract > 0.005) {
    lidLin *= exp(-uCataract * vec3(0.06, 0.24, 0.78));
    lidLin *= (1.0 - smoothstep(0.30, 1.0, uCataract) * 0.55);
  }
  if (uAmd > 0.005) {
    vec3 amdM = computeAmdMasks(pFovea);
    float amdLoss = amdM.x * smoothstep(0.15, 1.0, uAmd) * 0.72;
    lidLin *= (1.0 - amdLoss);
    retinalVis *= (1.0 - amdLoss);
  }
  if (uGlaucoma > 0.005 || uGlaucomaOther > 0.005) {
    vec3 gM = computeGlaucomaMasks(pFovea);
    float gFinal = max(gM.x * 0.88, max(gM.y, gM.z));
    lidLin *= (1.0 - gFinal);
    retinalVis *= (1.0 - gFinal);
  }
  if (uDiabeticRetinopathy > 0.005) {
    float dr = clamp(uDiabeticRetinopathy, 0.0, 1.0);
    float blotch = 0.0;
    for (int k = 0; k < 7; k++) {
      float fk = float(k);
      float onset = smoothstep(fk * 0.10, fk * 0.10 + 0.28, dr);
      if (onset <= 0.002) continue;
      blotch = max(blotch, evalDrCloud(pFovea, drCloudCenter(fk), fk, dr, cos(fk * 1.37), sin(fk * 1.37), onset).x);
    }
    float vitHeme = smoothstep(0.65, 1.0, dr);
    float drLoss = max(blotch * (0.62 + 0.34 * dr), vitHeme * 0.88);
    lidLin *= (1.0 - drLoss);
    retinalVis *= (1.0 - drLoss);
  }
  if (uRetinitisPigmentosa > 0.005) {
    float rp = clamp(uRetinitisPigmentosa, 0.0, 1.0);
    float dimness = 1.0 - clamp(uAmbientLight, 0.0, 1.0);
    float rpDead = computeRpMasks(pFovea, rp, dimness).w;
    lidLin *= (1.0 - rpDead);
    retinalVis *= (1.0 - rpDead);
  }
  lidLin = applyMachadoCvdLinear(lidLin);
  return max(lidLin, vec3(0.0));
}

// Minmod planar vergence (1/z) directional slope along a 2D UV step (exact on any tilted plane)
float samplePlanarVergSlope(vec2 uv, float centerVerg, vec2 stepVec, float epsLen) {
  float vL = 1.0 / max(linearizeDepth(texture2D(tDepthOD, clamp(uv - stepVec, vec2(0.001), vec2(0.999))).x), 0.02);
  float vR = 1.0 / max(linearizeDepth(texture2D(tDepthOD, clamp(uv + stepVec, vec2(0.001), vec2(0.999))).x), 0.02);
  float sL = (centerVerg - vL) / epsLen;
  float sR = (vR - centerVerg) / epsLen;
  return (sL * sR > 0.0) ? (abs(sL) < abs(sR) ? sL : sR) : 0.0;
}

void main() {
  // [vuarbit-ext] Neutral fast-path: skip inactive pathology branches while
  // re-encoding the hardware-linearized sRGB sample back to display sRGB.
  if (uPassthrough > 0.5) {
    gl_FragColor = vec4(linearToDisplay(texture2D(tColorOD, vUv).rgb), 1.0);
    return;
  }
  vec2 px = vUv * uResolution;
  float noiseAngle = ign(px) * 6.2831853;

  // Aspect-normalized angular space centered at optical axis (height = 1.0 per 62 deg VFOV; scaled in VR)
  float isXr = step(0.5, abs(uXrEye));
  float fovScale = max(uFovScale, 0.5);
  float invFovScale = 1.0 / fovScale;
  vec2 p = (vUv - uProjCenter) * vec2(uAspect, 1.0) * fovScale;
  // [vuarbit-ext] Retinal pathologies stay locked to the viewer's fovea (screen
  // center p) while uvOD shifts the captured webpage behind them during MLN.
  vec2 pFovea = p;
  vec2 sampleUv = vUv;
  vec3 col = vec3(0.0);
  float retinalVis = 1.0;
  float decomp = smoothstep(0.58, 0.96, uFatigue);

  // Comparison mode (V): healthy 20/20 binocular vision with natural accommodative DoF & Hold-C squint, falling through cleanly to R eyelid closure
  float achromMix = uCvdType > 3.5 ? clamp(uCvdSeverity, 0.0, 1.0) : 0.0;
  if (uCompareNormal > 0.5) {
    if (uEyelidClose < 0.995) {
      float depthNorm = linearizeDepth(texture2D(tDepthOD, vUv).x);
      float vergNorm = 1.0 / max(depthNorm, 0.02);
      float dimNorm = 1.0 - clamp(uAmbientLight, 0.0, 1.0);
      float sqNorm = clamp(uSquint, 0.0, 1.0);
      float brightNorm = smoothstep(0.05, 0.55, clamp(uAmbientLight, 0.0, 1.0));
      float nearRefNorm = smoothstep(0.40, 0.10, depthNorm) * (0.45 + 0.55 * brightNorm);
      float darkDilNorm = 1.0 + 0.45 * smoothstep(0.10, 0.92, dimNorm);
      float miosisNorm = 1.0 - nearRefNorm * (0.18 + 0.24 * sqNorm);
      float pupilNormH = max(0.38, darkDilNorm * (1.0 - 0.18 * sqNorm) * miosisNorm);
      float pupilNormV = max(0.24, darkDilNorm * (1.0 - 0.66 * sqNorm) * miosisNorm);
      float pupilNorm = 0.5 * (pupilNormH + pupilNormV);
      vec2 slitNorm = vec2(pupilNormH / max(pupilNorm, 0.05), pupilNormV / max(pupilNorm, 0.05));
      float normDofTol = 0.35 / sqrt(max(pupilNorm, 0.25));
      float normDefocusD = max(0.0, abs(vergNorm - clamp(uAccomVerg, 0.0, 7.5)) - normDofTol);
      float normBlurUV = clamp(normDefocusD * 0.0022 * pupilNorm, 0.0, 0.038);
      vec3 linNorm = sampleOD(
        vUv, depthNorm, 1.0, normBlurUV, normBlurUV, false, slitNorm, 0.0, 0.0, vec2(1.0, 0.0), 0.0, 0.0, 0.0, 0.0, vec2(0.0), 0.0, noiseAngle
      );
      if (sqNorm > 0.25) {
        vec3 lashUpN = texture2D(tBlurOD, clamp(vUv + vec2(0.0, 0.018), vec2(0.003), vec2(0.997))).rgb;
        vec3 lashDnN = texture2D(tBlurOD, clamp(vUv - vec2(0.0, 0.018), vec2(0.003), vec2(0.997))).rgb;
        linNorm += max(vec3(0.0), (lashUpN + lashDnN) * 0.5 - vec3(0.85)) * (sqNorm - 0.25) * 0.28;
      }
      col = linearToDisplay(linNorm);
      if (sqNorm > 0.01) {
        float slitOpenN = mix(0.44, 0.14, sqNorm);
        float slitFeatherN = mix(0.08, 0.13, sqNorm);
        vec2 pLidN = p * invFovScale;
        float sqEdgeN = smoothstep(slitOpenN, slitOpenN + slitFeatherN, abs(pLidN.y) + 0.05 * (pLidN.x * pLidN.x));
        float sqDarkN = mix(0.45, 0.94, smoothstep(0.25, 1.0, sqNorm));
        col *= (1.0 - sqNorm * 0.14) * (1.0 - sqEdgeN * sqNorm * sqDarkN);
      }
    }
  } else {

  float hasLens = step(0.5, uLensProfile);
  float isAphakic = hasLens * (1.0 - step(1.5, uLensProfile));
  float isModernBifocal = step(2.5, uLensProfile) * (1.0 - step(3.5, uLensProfile));
  float isProgressive = step(3.5, uLensProfile) * (1.0 - step(4.5, uLensProfile));
  float isIol = step(4.5, uLensProfile) * (1.0 - step(5.5, uLensProfile));
  float isSunglasses = step(5.5, uLensProfile);
  float isModernLens = step(1.5, uLensProfile);
  float glassesOn = hasLens * step(0.5, uGlassesOn);
  float powerRatio = clamp(uEffLensPowerD / 13.0, -0.95, 1.5);
  float plusPowerRatio = max(0.0, powerRatio);
  float absPowerRatio = clamp(abs(uEffLensPowerD) / 13.0, 0.35, 1.5);
  float addRatio = clamp(uNearAddD / 4.0, 0.0, 1.35);

  // Head-fixed frame coordinates shifted by eye-in-head gaze lead, realistic nose-slip drop (0..14 mm), & Space spring settle
  float slideDropY = uGlassesSlide * 0.145 + uGlassesBounce;
  vec2 pFrame = p + uEyeOffset + vec2(0.0, slideDropY);

  // Resolve cosmetic frame shape & color (0 = Auto matched to lens profile; optics stay strictly tied to uLensProfile)
  float autoLensShape = isSunglasses > 0.5 ? 7.0 : (isIol > 0.5 ? 2.0 : uLensProfile);
  float autoLensColor = isSunglasses > 0.5 ? 2.0 : (isIol > 0.5 ? 2.0 : uLensProfile);
  float effShape = uFrameShape > 0.5 ? uFrameShape : autoLensShape;
  float effColor = uFrameColor > 0.5 ? uFrameColor : autoLensColor;
  float shapeRound = step(0.5, effShape) * (1.0 - step(1.5, effShape));
  float shapeRect = step(1.5, effShape) * (1.0 - step(2.5, effShape));
  float shapeRoundedRect = step(2.5, effShape) * (1.0 - step(3.5, effShape));
  float shapeSemiRim = step(3.5, effShape) * (1.0 - step(4.5, effShape));
  float shapeRimless = step(4.5, effShape) * (1.0 - step(5.5, effShape));
  float shapeHalfEye = step(5.5, effShape) * (1.0 - step(6.5, effShape));
  float shapeWrap = step(6.5, effShape);

  // Binocular first-person lens apertures overlap across center (x=0) with subtle nose-bridge arch (12 mm vertex ~73-94% VFOV)
  vec2 cL = shapeWrap > 0.5
    ? vec2(-0.405, 0.0)
    : (shapeHalfEye > 0.5
      ? vec2(-0.37, -0.12)
      : (shapeRound > 0.5
        ? vec2(-0.36, -0.01)
        : (shapeRect > 0.5 ? vec2(-0.375, -0.01) : vec2(-0.38, -0.01))));
  vec2 cR = vec2(-cL.x, cL.y);
  float lensR = 0.47;
  vec2 boxHalf = shapeWrap > 0.5
    ? vec2(0.495, 0.445)
    : (shapeHalfEye > 0.5
      ? vec2(0.46, 0.235)
      : (shapeRoundedRect > 0.5 || shapeSemiRim > 0.5
        ? vec2(0.48, 0.40)
        : (shapeRimless > 0.5 ? vec2(0.48, 0.385) : vec2(0.475, 0.365))));
  float boxRad = shapeWrap > 0.5
    ? 0.20
    : (shapeRoundedRect > 0.5
      ? 0.17
      : ((shapeSemiRim > 0.5 || shapeRimless > 0.5) ? 0.145 : (shapeHalfEye > 0.5 ? 0.12 : 0.11)));

  float dL = shapeRound > 0.5 ? sdCircle(pFrame, cL, lensR) : sdRoundedBox(pFrame - cL, boxHalf, boxRad);
  float dR = shapeRound > 0.5 ? sdCircle(pFrame, cR, lensR) : sdRoundedBox(pFrame - cR, boxHalf, boxRad);
  // In stereo VR (~96 deg VFOV), scale monocular lens aperture to match real-world spectacle angular coverage
  float xrFrameScale = mix(1.0, shapeWrap > 0.5 ? 1.56 : 1.38, isXr);
  float lensRXr = lensR * xrFrameScale;
  vec2 boxHalfXr = boxHalf * xrFrameScale;
  float boxRadXr = boxRad * xrFrameScale;
  vec2 cEye = vec2(0.0, cL.y * xrFrameScale);
  float dEye = shapeRound > 0.5 ? sdCircle(pFrame, cEye, lensRXr) : sdRoundedBox(pFrame - cEye, boxHalfXr, boxRadXr);
  // Smooth round-frame nose-bridge arch (avoids sharp heart-cusp & protruding bar)
  float dLenses2D = shapeRound > 0.5 ? smin(dL, dR, 0.065) : min(dL, dR);
  float dLenses = mix(dLenses2D, dEye, isXr);

  float bridgeY = 0.085 * xrFrameScale;
  float bridgeHalfW = 0.048 * xrFrameScale;
  float bridgeR = 0.007 * xrFrameScale;
  float nasalDirXr = -uXrEye;
  float eyeHalfW = shapeRound > 0.5 ? lensRXr : boxHalfXr.x;
  float dBridge2D = sdSegment(pFrame, vec2(-bridgeHalfW, bridgeY), vec2(bridgeHalfW, bridgeY)) - bridgeR;
  float dBridgeXr = sdSegment(
    pFrame,
    vec2(nasalDirXr * eyeHalfW, bridgeY),
    vec2(nasalDirXr * (eyeHalfW + bridgeHalfW * 2.0), bridgeY)
  ) - bridgeR;
  float dBridge = mix(dBridge2D, dBridgeXr, isXr);
  float rimThickness = (shapeWrap > 0.5
    ? 0.028
    : (shapeRound > 0.5
      ? 0.024
      : (shapeRoundedRect > 0.5
        ? 0.019
        : (shapeHalfEye > 0.5 ? 0.017 : (shapeSemiRim > 0.5 ? 0.011 : 0.015))))) * mix(1.0, 1.22, isXr);
  float dRimFull = abs(dLenses) - rimThickness * 0.5;
  float rimBand = shapeRimless > 0.5 ? dBridge : dRimFull;

  // Soft out-of-focus frame & lens edge (12 mm from eye -> deeply defocused, never razor-sharp; slightly softer in VR to damp ATW edge shimmer)
  float rimBlur = (isAphakic > 0.5 ? 0.022 : 0.011) * mix(1.0, 1.35, isXr);
  float inLens = glassesOn * (1.0 - smoothstep(-0.009, 0.009, dLenses));
  // Dominant eye (OD or OS via uDomIsOS) + central binocular overlap vs non-dominant-only lens (0 in VR where each eye has its own acuity)
  float inLeftLens = glassesOn * (1.0 - smoothstep(-0.016, 0.016, dL));
  float inRightLens = glassesOn * (1.0 - smoothstep(-0.016, 0.016, dR));
  float inDomLens = mix(inRightLens, inLeftLens, step(0.5, uDomIsOS));
  float inNonDomOnly = mix(inLens * (1.0 - inDomLens), 0.0, isXr);
  // Semi-rimless keeps metallic browline on upper half + lower glass glint; Rimless shows slim bridge + full glass-edge glint
  float upperHalfMask = smoothstep(-0.04, 0.04, pFrame.y);
  float rimMask = glassesOn * (1.0 - smoothstep(-rimBlur, rimBlur, rimBand)) * mix(1.0, upperHalfMask, shapeSemiRim);
  float glassEdgeBand = 1.0 - smoothstep(0.0, 0.013, abs(dLenses));
  float glassEdgeGlint = glassesOn * max(shapeSemiRim * (1.0 - upperHalfMask), shapeRimless * 0.85) * glassEdgeBand;

  // Executive straight split (Aphakic) vs Flat-Top D-Segment (Modern Bifocal) vs Smooth Corridor (Progressive)
  float splitY = -0.02;
  float dSplit = pFrame.y - splitY;
  float splitBlur = isAphakic > 0.5 ? 0.018 : 0.011;
  float hasAphakicSplit = isAphakic * smoothstep(0.15, 0.45, uNearAddD);
  float inAphakicBifocal = inLens * hasAphakicSplit * (1.0 - smoothstep(-0.009, 0.009, dSplit));
  float aphakicSplitLine = inLens * hasAphakicSplit * (1.0 - smoothstep(0.0, splitBlur, abs(dSplit)));

  // Classic D-shaped flat-top reading segment overlapping across central binocular reading field
  float hasModernBifocal = isModernBifocal * smoothstep(0.15, 0.45, uNearAddD);
  float dSegL = max(pFrame.y - (-0.075), sdRoundedBox(pFrame - vec2(cL.x + 0.16, -0.20), vec2(0.25, 0.125), 0.09));
  float dSegR = max(pFrame.y - (-0.075), sdRoundedBox(pFrame - vec2(cR.x - 0.16, -0.20), vec2(0.25, 0.125), 0.09));
  float dSegXr = max(pFrame.y - (-0.075 * xrFrameScale), sdRoundedBox(pFrame - vec2(nasalDirXr * 0.06 * xrFrameScale, -0.20 * xrFrameScale), vec2(0.25, 0.125) * xrFrameScale, 0.09 * xrFrameScale));
  float dSeg = mix(min(dSegL, dSegR), dSegXr, isXr);
  float inModernBifocal = inLens * hasModernBifocal * (1.0 - smoothstep(-0.008, 0.008, dSeg));
  float dSegLine = inLens * hasModernBifocal * (1.0 - smoothstep(0.0, 0.013, abs(dSeg)));

  float inBifocal = max(inAphakicBifocal, inModernBifocal);
  float bifocalLine = max(aphakicSplitLine, dSegLine);
  // Discrete optical zone step for executive & D-segment bifocals (prevents smoothstep ledge from acting like a fake intermediate corridor)
  float isNearBifocalOpt = step(0.5, inBifocal);
  float isModernNearOpt = step(0.5, inModernBifocal);
  // Progressive PAL: 0.00 D add at primary gaze fitting cross (y=0), corridor ramps -0.03..-0.24 with Minkwitz hourglass lateral astigmatism
  float palProg = smoothstep(-0.03, -0.24, pFrame.y);
  float palBlend = inLens * isProgressive * palProg;
  float palGrad = 4.0 * palProg * (1.0 - palProg);
  float palClearHalfW = mix(0.40, 0.21, palProg) - 0.08 * palGrad;
  float palLat = max(0.0, abs(pFrame.x) - palClearHalfW) / 0.34;
  float palSwim = inLens * isProgressive * smoothstep(0.0, 1.0, palLat) * smoothstep(-0.01, -0.12, pFrame.y) * (0.65 + 0.55 * palGrad) * clamp(uNearAddD / 2.25, 0.0, 1.6);

  // Optical UV mapping: exact +13/+17 D aphakic mapping vs modern single-vision/bifocal/progressive + Prentice's rule prism
  vec2 pOpt = pFrame - vec2(0.0, -0.02);
  float rLen = length(pOpt);
  float r2 = dot(pOpt, pOpt);
  float rLens = clamp(mix(min(length(pFrame - cL), length(pFrame - cR)) / lensR, length(pFrame - cEye) / lensRXr, isXr), 0.0, 1.2);
  float periphFactor = isAphakic * smoothstep(0.42, 0.98, rLens);
  float effModernD = inLens * isModernLens * (uEffLensPowerD + uNearAddD * max(isModernNearOpt, palBlend));
  // Prentice's rule (Delta = c * D): off-axis gaze behind high-power spectacle lenses bends rays proportionally
  vec2 prenticeShift = uEyeOffset * clamp(uEffLensPowerD / 13.0, -0.85, 1.35) * 0.14 * inLens;

  // [vuarbit-ext] MLN oscillopsia: upstream shader only offsets pathology and
  // decoration coords by uMlnOffsetUV (the 3D scene moves in JS); with a flat
  // captured page we must shift the base sampling here or the drift is invisible.
  vec2 uvOD = vUv + uMlnOffsetUV;
  float scotomaBand = 0.0;
  vec2 radialDir = rLen > 1e-4 ? (pOpt / rLen) : vec2(0.0);

  if (isAphakic > 0.5) {
    float mag = mix(1.0 + 0.24 * powerRatio, 1.0 + 0.24 * powerRatio + 0.05 * addRatio, isNearBifocalOpt);
    float pincushion = 1.0 + (0.24 * powerRatio) * r2;
    vec2 pMag = (pOpt / max(0.55, mag * pincushion)) + vec2(0.0, -0.02) - uEyeOffset - vec2(0.0, slideDropY) - prenticeShift;
    pMag += vec2(0.0, -0.022 * addRatio) * isNearBifocalOpt; // Discrete bifocal split-line image jump
    vec2 uvLens = (pMag * invFovScale) / vec2(uAspect, 1.0) + uProjCenter;
    scotomaBand = glassesOn * (1.0 - inLens) * exp(-max(0.0, dLenses) * 11.0) * plusPowerRatio;
    // Real light outside rim is unwarped; magnification jump between uvLens & vUv naturally forms the roving ring scotoma
    uvOD = mix(vUv, uvLens, inLens);
  } else if (isModernLens > 0.5 && glassesOn > 0.5) {
    float modMag = clamp(1.0 + effModernD * 0.017, 0.82, 1.20);
    float modDist = 1.0 + clamp(effModernD * 0.011, -0.10, 0.14) * r2;
    vec2 pMod = pOpt / (modMag * modDist);
    // Subtle toric meridional magnification (authentic trapezoid feel of astigmatism glasses)
    if (uLensCylD > 0.1) {
      vec2 ax = vec2(cos(uLensAxisRad), sin(uLensAxisRad));
      pMod -= ax * (dot(pMod, ax) * clamp(uLensCylD * 0.0085, 0.0, 0.04));
    }
    pMod += vec2(0.0, -0.02) - uEyeOffset - vec2(0.0, slideDropY) - prenticeShift;
    // Discrete flat-top bifocal image jump across D-segment ledge
    pMod += vec2(0.0, -0.018 * clamp(uNearAddD / 2.5, 0.0, 1.5)) * isModernNearOpt;
    // Smooth oblique astigmatic shear swim in lower outer PAL flanks (no artificial ripple)
    pMod += vec2(sign(pFrame.x) * pFrame.y * 0.042, pFrame.x * 0.028) * palSwim;
    vec2 uvMod = clamp((pMod * invFovScale) / vec2(uAspect, 1.0) + uProjCenter, vec2(0.002), vec2(0.998));
    uvOD = mix(vUv, uvMod, inLens);
  }

  // Wet AMD: retinal-locked static Amsler metamorphopsia BEFORE scene sampling (no uTime animation)
  if (uAmd > 0.005) {
    float rFov = length(pFovea);
    float ang = rFov > 1e-4 ? atan(pFovea.y, pFovea.x) : 0.0;
    float amdEnv = exp(-(rFov * rFov) / 0.032) * smoothstep(0.0, 0.025, rFov);
    float wave1 = sin(pFovea.x * 38.0 + cos(pFovea.y * 31.0) * 1.6);
    float wave2 = cos(pFovea.y * 42.0 - sin(pFovea.x * 29.0) * 1.5);
    float lobe = 0.65 + 0.35 * sin(ang * 3.0 + 1.1) * cos(ang * 2.0 - 0.7);
    vec2 radialFov = rFov > 1e-4 ? (pFovea / rFov) : vec2(0.0);
    vec2 tangFov = vec2(-radialFov.y, radialFov.x);
    // Combine wavy Amsler metamorphopsia with inward exudative micropsia pinch toward fovea
    vec2 amdWarp = (
      radialFov * (0.024 * lobe + 0.012 * wave1 - 0.022 * smoothstep(0.015, 0.16, rFov)) +
      tangFov * (0.014 * wave2)
    ) * amdEnv * uAmd;
    uvOD = clamp(uvOD + (amdWarp * invFovScale) / vec2(uAspect, 1.0), vec2(0.002), vec2(0.998));
  }
  sampleUv = uvOD;

  if (uEyelidClose < 0.995) {
    float dimness = 1.0 - clamp(uAmbientLight, 0.0, 1.0);
    float sq = clamp(uSquint, 0.0, 1.0);
    float depthOD = linearizeDepth(texture2D(tDepthOD, clamp(uvOD, vec2(0.001), vec2(0.999))).x);
    float objVergence = 1.0 / max(depthOD, 0.02);

    // Real horizontal-slit squint + near-reflex pupillary miosis:
    // - Eyelid squint narrows VERTICAL aperture strongly (-66%) while leaving HORIZONTAL aperture wide at distance (-18%),
    //   preventing overpowered distance sharpening (e.g. +17 D near bifocal at 3.8 m stays horizontally blurred).
    // - Near-reflex miosis (< 40 cm, strongest in bright light) shrinks iris diameter up close, aiding close-up brute-forcing.
    float darkDilate = 1.0 + 0.45 * smoothstep(0.10, 0.92, dimness);
    float brightFactor = smoothstep(0.05, 0.55, clamp(uAmbientLight, 0.0, 1.0));
    float nearReflex = smoothstep(0.40, 0.10, depthOD) * (0.45 + 0.55 * brightFactor);
    float miosisScale = 1.0 - nearReflex * (0.18 + 0.24 * sq);
    float pupilH = max(0.38, darkDilate * (1.0 - 0.18 * sq) * miosisScale);
    float pupilV = max(0.24, darkDilate * (1.0 - 0.66 * sq) * miosisScale);
    float pupilScale = 0.5 * (pupilH + pupilV);
    vec2 slitAspect = vec2(pupilH / max(pupilScale, 0.05), pupilV / max(pupilScale, 0.05));

    // Decoupled eye aphakia (uEyeAphakia: missing crystalline lens) vs spectacle design (isAphakic: +13/+17 D executive bifocal):
    // Wearing +13/+17 D aphakic spectacles on a normal phakic eye produces massive +13/+17 D myopic overcorrection inside the glass & 20/20 outside!
    float eyeIsAphakic = step(0.5, uEyeAphakia);
    float slideM = clamp(uGlassesSlide, 0.0, 1.0) * 0.014;
    float zonePowerD = uLensPowerD + uNearAddD * isNearBifocalOpt;
    float zoneEffD = zonePowerD / max(0.25, 1.0 - slideM * zonePowerD);
    float effSpecPowerD = isAphakic > 0.5 ? (inLens * zoneEffD) : effModernD;
    float slideErrorD = eyeIsAphakic * isAphakic * inLens * (zoneEffD - zonePowerD);
    float powerErrorD = eyeIsAphakic * inLens * (isAphakic > 0.5 ? (uLensPowerD - 13.0) : (effSpecPowerD - 13.0));
    float nearTargetFocus = 1.0 / max(0.35, 0.5454545 + uNearAddD);
    float targetVergence = mix(1.0 / 3.8, 1.0 / nearTargetFocus, isAphakic * isNearBifocalOpt) + slideErrorD + powerErrorD;
    // Use sqrt(pupilScale) for DoF deadzone so horizontal slit never grants unrealistic +2 D free focus at distance
    float dofScale = sqrt(max(pupilScale, 0.25));
    float dofTolerance = mix(0.30, 0.72, isAphakic * isNearBifocalOpt) / dofScale;
    float aphakicCocD = eyeIsAphakic * max(0.0, abs(objVergence - targetVergence) - dofTolerance);

    // Real Jackson cross-cylinder vector subtraction: eye astigmatism minus toric lens correction (mismatched axis induces oblique astigmatism!)
    vec2 eyeCylVec = uAstigmatismD * vec2(cos(2.0 * uAstigmatismAxisRad), sin(2.0 * uAstigmatismAxisRad));
    vec2 lensCylVec = (inLens * isModernLens) * uLensCylD * vec2(cos(2.0 * uLensAxisRad), sin(2.0 * uLensAxisRad));
    vec2 netCylVec = (1.0 - eyeIsAphakic) * (eyeCylVec - lensCylVec);
    float residualAstigD = length(netCylVec);
    float netAstigAxisRad = residualAstigD > 1e-4 ? (0.5 * atan(netCylVec.y, netCylVec.x)) : uAstigmatismAxisRad;

    // Non-aphakic refractive vergence + physiological accommodative DoF (Hofstetter presbyopia curve, fixed-plane monofocal IOL, phakic overcorrection)
    float pFrac = clamp(uPresbyopiaD / 4.0, 0.0, 1.0);
    float accAmp = isIol > 0.5 ? 0.0 : mix(0.25, 7.5, pow(1.0 - pFrac, 1.65));
    float refDofTol = (isIol > 0.5 ? 0.28 : 0.35) / dofScale;
    float minFocusD = uMyopiaD + effSpecPowerD;
    float effAccAmp = mix(accAmp, min(accAmp, 1.5), smoothstep(0.0, -1.0, minFocusD));
    float maxFocusD = minFocusD + effAccAmp + residualAstigD * 0.5;
    // Monofocal pseudophakic IOL has zero ciliary accommodation: lock strictly to fixed Conoid midpoint (circle of least confusion)
    float activeFocusD = isIol > 0.5 ? (minFocusD + residualAstigD * 0.25) : clamp(uAccomVerg, minFocusD, maxFocusD);
    float refDefocusD = (1.0 - eyeIsAphakic) * max(0.0, abs(objVergence - activeFocusD) - refDofTol);
    float refBlur = clamp(refDefocusD * 0.0022 * pupilScale, 0.0, 0.038);
    float veil = eyeIsAphakic * smoothstep(0.45, 0.96, uEyelidLight) * (0.032 + decomp * 0.035);

    // Conoid of Sturm minus-cylinder meridian flip in first-person TABO coordinates (patient view mirrors examiner X: pi - axis):
    // far of midpoint stretches along steeper power meridian (perp to TABO axis), turns circular at CoLC, flips to TABO axis near
    vec2 userAstDir = vec2(-cos(netAstigAxisRad), sin(netAstigAxisRad));
    float sturmCenter = minFocusD + effAccAmp * 0.5 + residualAstigD * 0.25;
    float sturmDelta = clamp((objVergence - sturmCenter) / max(0.35, residualAstigD * 0.4), -1.0, 1.0);
    vec2 conoidDir = sturmDelta < 0.0 ? vec2(-userAstDir.y, userAstDir.x) : userAstDir;
    if (conoidDir.y < 0.0) conoidDir = -conoidDir;
    float conoidAniso = abs(sturmDelta);

    // Intrinsic acuity blur (VOD vs VOS) + foveal hypoplasia / macular AMD / cataract / refractive / Conoid / progressive swim / scotopic rod blur
    vec3 areaOdLin = texture2D(tBlurOD, clamp(uvOD, vec2(0.003), vec2(0.997))).rgb;
    float localLinLuma = dot(areaOdLin, vec3(0.2126, 0.7152, 0.0722));
    // Gate scotopic rod vision on surrounding ~1-2 deg area luminance so black letters on a bright backlit chart stay 100% photopic cone-sharp!
    float pixelDarkMask = 1.0 - smoothstep(0.04, 0.28, localLinLuma);
    float scotopicBlur = smoothstep(0.22, 0.03, uAmbientLight) * pixelDarkMask * 0.0022;
    float neuralAcuityBlur = mix(uAcuityBlurDom, uAcuityBlurNonDom, inNonDomOnly);
    float acuityExtraBlur = decomp * 0.0014 * max(eyeIsAphakic, isIol) + scotopicBlur;
    float acuityFloorAlb = uAlbinism * uAlbinism * 0.0085; // Keep 0.0085 in sync with ALBINISM_ACUITY_FLOOR in optics.js
    float amdMacBlur = uAmd > 0.005 ? (1.0 - smoothstep(0.04, 0.16, length(pFovea))) * uAmd * 0.0052 : 0.0;
    float baseAcuityBlur = max(neuralAcuityBlur + acuityExtraBlur, acuityFloorAlb) + amdMacBlur + uCataract * 0.0095;
    // Keep optical defocus separate from baseAcuityBlur so healthy DoF bokeh never triggers lowAcuityDrop contrast washout
    float opticalDefocusBlur = refBlur + residualAstigD * (0.00035 + 0.00045 * (1.0 - conoidAniso)) * pupilScale + palSwim * 0.0052;
    float periphBlur = isAphakic * inLens * periphFactor * periphFactor * 0.0055 * absPowerRatio;
    // Scale aphakic CoC once by pupilScale (no double-counting); slitAspect sharpens vertically while preserving horizontal blur
    float aphakicCocBlur = aphakicCocD * 0.0060 * absPowerRatio * pupilScale;
    float depthCocBlur = aphakicCocBlur + refBlur;
    float opticalBlurTotal = opticalDefocusBlur + periphBlur + aphakicCocBlur + bifocalLine * 0.0032;
    float correctedBlur = clamp(length(vec2(baseAcuityBlur, opticalBlurTotal)), 0.0, 0.038);
    // Bare aphakic +13 D blur applies only to an aphakic eye outside corrective lenses (phakic eye outside rim stays clear)
    float aphakicBlur = eyeIsAphakic * mix(0.044, 0.026, sq * (0.45 + 0.55 * nearReflex));
    float inCorrection = mix(1.0, inLens, eyeIsAphakic);
    float isoBlurOD = mix(aphakicBlur, correctedBlur, inCorrection);
    // Use pre-baked separable perceptual acuity pass whenever valid for this pixel; compute remaining CoC share against quadrature remainder
    float bakedAcuityOD = (uAcuityRtBlur > 0.0001 && inCorrection > 0.5 && baseAcuityBlur >= uAcuityRtBlur * 0.95)
      ? uAcuityRtBlur
      : 0.0;
    float remIsoOD = bakedAcuityOD > 0.0001
      ? sqrt(max(0.0, isoBlurOD * isoBlurOD - bakedAcuityOD * bakedAcuityOD))
      : isoBlurOD;
    float depthCocShare = inCorrection * clamp(depthCocBlur / max(remIsoOD, 0.0005), 0.0, 1.0);
    // Smooth perceptual sqrt-pooling ramp (0.55..0.30) matching separable tAcuityOD seamlessly at the 0.0028 UV handoff
    float neuralPoolOD = smoothstep(0.0010, 0.0025, max(neuralAcuityBlur, acuityFloorAlb)) * inCorrection;

    float aphakicAstScale = clamp(uAstigmatismD / 2.0, 0.0, 2.5);
    float aphakicAxRad = mix(uAstigmatismAxisRad, 0.0, inNonDomOnly);
    // Match first-person TABO minus-cylinder power meridian (123 deg TABO -> 147 deg screen \ at distance; 180 deg OS -> vertical |)
    vec2 aphakicAxisDir = vec2(-cos(aphakicAxRad), sin(aphakicAxRad));
    vec2 aphakicAstDir = (objVergence - (targetVergence + 0.5)) < 0.0 ? vec2(-aphakicAxisDir.y, aphakicAxisDir.x) : aphakicAxisDir;
    if (aphakicAstDir.y < 0.0) aphakicAstDir = -aphakicAstDir;
    vec2 astDirOD = eyeIsAphakic > 0.5 ? aphakicAstDir : conoidDir;
    float astBlurOD = eyeIsAphakic > 0.5
      ? (mix(0.011, 0.0010 + inNonDomOnly * 0.0010 + periphFactor * 0.0032, inLens) + decomp * 0.0014) * aphakicAstScale * (1.0 - 0.40 * sq)
      : (residualAstigD * 0.0022 * conoidAniso * pupilScale + palSwim * 0.0062);
    float pupilHoaBoost = 1.0 + dimness * 0.75;
    float iolHaloOD = uIolHalo * (0.18 + 0.82 * smoothstep(0.08, 0.88, dimness));
    float hoaOD = (eyeIsAphakic > 0.5
      ? mix(0.55, 0.34 + decomp * 0.24, inLens) * (0.25 + 0.75 * aphakicAstScale)
      : clamp(residualAstigD * 0.24 * smoothstep(0.05, 0.55, conoidAniso), 0.0, 0.85)) * pupilHoaBoost;
    float chromaOD = isAphakic * inLens * clamp(rLens * rLens * 0.0072 * absPowerRatio, 0.0, 0.009);

    float sunFilter = inLens * isSunglasses;
    // Pre-pathology linear spectacle hardware (scotoma band, bifocal ledge, rimless glint, frame rim & left-hand grip):
    // computed once per pixel as affine (linCol * specMult + specAdd) so RP, Glaucoma, Cataracts, DR, AMD & CVD occlude/filter them naturally
    vec3 specMult = vec3(1.0);
    vec3 specAdd = vec3(0.0);
    if (glassesOn > 0.5) {
      float frameLight = mix(0.10, 1.0, smoothstep(0.03, 0.72, uAmbientLight));
      float edgeLight = mix(0.18, 1.0, smoothstep(0.03, 0.65, uAmbientLight));
      // Dark ring scotoma dead-band transition just outside high-plus aphakic rim
      specMult *= (1.0 - scotomaBand * 0.44);

      // Soft out-of-focus bifocal ledge reflection (straight executive split or flat-top D-segment edge)
      float ledgeShade = isAphakic > 0.5
        ? mix(-0.045, 0.070, smoothstep(-0.012, 0.012, dSplit))
        : 0.085;
      if (bifocalLine > 0.002) {
        if (ledgeShade < 0.0) {
          specMult *= (1.0 + ledgeShade * 1.6 * edgeLight * bifocalLine);
        } else {
          specAdd += vec3(ledgeShade * 0.55 * edgeLight * bifocalLine);
        }
      }

      // Delicate blurred glass edge glint along lower half of semi-rimless / rimless lenses
      specAdd += vec3(0.055, 0.062, 0.075) * edgeLight * glassEdgeGlint;

      // Custom or auto-matched frame finish (blurred translucent out-of-focus silhouette at ~12mm vertex)
      if (rimMask > 0.01) {
        vec3 baseTint = vec3(0.11, 0.12, 0.14);
        float isAcetateTrans = 0.0;
        float isMetallic = 0.0;
        if (effColor < 1.5) {
          baseTint = vec3(0.72, 0.40, 0.11);
          isAcetateTrans = 1.0;
        } else if (effColor < 2.5) {
          baseTint = vec3(0.11, 0.12, 0.14);
        } else if (effColor < 3.5) {
          baseTint = mix(vec3(0.30, 0.16, 0.07), vec3(0.56, 0.33, 0.13), 0.5 + 0.5 * sin(pFrame.x * 42.0 + pFrame.y * 36.0));
        } else if (effColor < 4.5) {
          baseTint = vec3(0.58, 0.62, 0.68);
          isMetallic = 1.0;
        } else if (effColor < 5.5) {
          baseTint = vec3(0.76, 0.60, 0.26);
          isMetallic = 1.0;
        } else if (effColor < 6.5) {
          baseTint = vec3(0.13, 0.20, 0.36);
        } else {
          baseTint = vec3(0.44, 0.11, 0.16);
        }
        float rimBevel = smoothstep(0.0, 0.018, abs(dLenses));
        vec3 bevelDisp = vec3(0.14, 0.13, 0.12) * frameLight * (1.0 - rimBevel) * (isMetallic > 0.5 ? 0.48 : 0.28);
        vec3 rimEmitDisp = baseTint * frameLight * mix(0.9496, 0.4846, isAcetateTrans) + bevelDisp;
        vec3 rimEmitLin = displayToLinear(rimEmitDisp);
        vec3 rimTransmit = isAcetateTrans > 0.5 ? (pow(baseTint, vec3(2.2)) * 0.75) : vec3(0.02);
        float rimAlpha = clamp(rimMask * mix(0.84, 0.76, isAcetateTrans), 0.0, 1.0);
        float rimAlphaLin = 1.0 - pow(max(1e-4, 1.0 - rimAlpha), 2.2);
        vec3 rimKeep = mix(vec3(1.0), rimTransmit, rimAlphaLin);
        specMult *= rimKeep;
        specAdd = specAdd * rimKeep + rimEmitLin * rimAlphaLin;
      }

      // Soft out-of-focus peripheral left-hand silhouette holding outer-left temple/rim (keeps right hand & dominant OD clear)
      if (uGlassesHand > 0.005 && uXrEye < 0.5) {
        float gripX = isXr > 0.5 ? (-eyeHalfW * 0.96) : max(cL.x - mix(boxHalf.x, lensR, shapeRound) * 0.96, -uAspect * 0.46);
        vec2 reachOff = (1.0 - uGlassesHand) * vec2(-0.18, -0.26);
        vec2 pHand = pFrame - reachOff;
        float dFinger = sdSegment(pHand, vec2(gripX + 0.015, 0.045), vec2(gripX - 0.16, -0.02)) - 0.044;
        float dThumb = sdSegment(pHand, vec2(gripX + 0.005, -0.045), vec2(gripX - 0.15, -0.14)) - 0.046;
        float dPalm = sdSegment(pHand, vec2(gripX - 0.14, -0.07), vec2(gripX - 0.30, -0.44)) - 0.105;
        float dHand = smin(smin(dFinger, dThumb, 0.075), dPalm, 0.085);
        float handMask = (1.0 - smoothstep(-0.02, 0.08, dHand)) * uGlassesHand;
        if (handMask > 0.005) {
          float handShade = clamp(0.84 + 0.18 * clamp(pHand.y + 0.15, -0.4, 0.4) - 0.14 * clamp((gripX - pHand.x) * 2.2, 0.0, 1.0), 0.54, 1.02);
          vec3 handLin = displayToLinear(vec3(0.79, 0.60, 0.49) * frameLight * handShade);
          float handAlpha = clamp(handMask * 0.78, 0.0, 1.0);
          float handAlphaLin = 1.0 - pow(max(1e-4, 1.0 - handAlpha), 2.2);
          float handKeep = 1.0 - handAlphaLin * 0.95;
          specMult *= handKeep;
          specAdd = specAdd * handKeep + handLin * (handAlphaLin * 0.95);
        }
      }
    }

    float retinalVisOD = 1.0;
    vec3 linOD = sampleOD(
      uvOD, depthOD, depthCocShare, isoBlurOD, remIsoOD, bakedAcuityOD > 0.0001, slitAspect, neuralPoolOD, astBlurOD, astDirOD, hoaOD, iolHaloOD, uMlnVelUV, chromaOD, radialDir, veil, noiseAngle
    );
    // Faint vertical eyelash diffraction rays on HDR highlights under heavy squint (pinhole dimming applied post-rivalry so odStim stays exact)
    if (sq > 0.25) {
      vec3 lashUp = texture2D(tBlurOD, clamp(uvOD + vec2(0.0, 0.018), vec2(0.003), vec2(0.997))).rgb;
      vec3 lashDn = texture2D(tBlurOD, clamp(uvOD - vec2(0.0, 0.018), vec2(0.003), vec2(0.997))).rgb;
      vec3 lashBright = max(vec3(0.0), (lashUp + lashDn) * 0.5 - vec3(0.85));
      linOD += lashBright * (sq - 0.25) * 0.28;
    }
    linOD = applyLinearPathologies(linOD, uvOD, p, pFovea, false, sunFilter, specMult, specAdd, retinalVisOD);
    // Genuine mesopic sensitivity attenuation in linear light for Glaucoma / Wet AMD / DR (strongest on dim unlit targets)
    float glaucMesopic = uGlaucomaOther >= 0.0 ? 0.5 * (uGlaucoma + uGlaucomaOther) : uGlaucoma;
    float mesopicPath = dimness * mix(0.35, 1.0, pixelDarkMask) * max(max(glaucMesopic, uAmd), uDiabeticRetinopathy * 0.85);
    linOD *= (1.0 - mesopicPath * 0.48);
    // Transient photostress veiling bloom on sudden dark->bright transitions (gated by intact retina & tinted by sunglasses)
    if (uDazzle > 0.005) {
      vec3 dazTint = mix(vec3(1.0), vec3(0.34, 0.27, 0.14), sunFilter);
      vec3 dazBlur = sampleBlurEye(uvOD, false);
      vec3 dazAdd = (dazBlur * 0.85 + vec3(0.22, 0.21, 0.19) * min(uDazzle, 1.0)) * dazTint * (uDazzle * retinalVisOD);
      if (achromMix > 0.005) {
        dazAdd = mix(dazAdd, vec3(dot(dazAdd, vec3(0.05, 0.62, 0.33))), achromMix);
      }
      linOD += dazAdd;
    }
    vec3 colOD = linearToDisplay(linOD);
    // Low-acuity contrast compression (pivot anchored to local brightness so dark scenes never brighten!) + luminance-gated scotopic rod shift
    float colLuma = dot(colOD, vec3(0.299, 0.587, 0.114));
    float nonBlack = smoothstep(0.004, 0.06, colLuma);
    float lowAcuityDrop = smoothstep(0.003, 0.016, baseAcuityBlur) * 0.26 * nonBlack;
    float scotopic = smoothstep(0.20, 0.03, uAmbientLight) * pixelDarkMask * nonBlack * (1.0 - achromMix);
    float pivot = min(0.5, colLuma * 0.95);
    colOD = mix(colOD, mix(vec3(0.42), colOD, 0.93), inNonDomOnly * nonBlack);
    colOD = mix(colOD, vec3(colLuma), lowAcuityDrop * 0.35);
    colOD = mix(colOD, (colOD - pivot) * 0.78 + pivot, lowAcuityDrop);
    colOD = mix(colOD, vec3(colLuma) * vec3(0.86, 0.93, 1.06), scotopic * 0.52);

    if (length(uDiplopiaTan) >= 1e-4) {
      // Real quarter-res stereo second-eye target when active (fallback to constant angular shift)
      vec2 uvOS = uvOD;
      float depthOS;
      if (uHasNonDomRT > 0.5) {
        depthOS = linearizeDepth(texture2D(tDepthNonDom, clamp(uvOS, vec2(0.002), vec2(0.998))).x);
      } else {
        vec2 diplopiaUV = vec2(
          uDiplopiaTan.x / (2.0 * uAspect * TAN_HALF_Y),
          uDiplopiaTan.y / (2.0 * TAN_HALF_Y)
        );
        uvOS = clamp(uvOD - diplopiaUV, vec2(0.002), vec2(0.998));
        depthOS = linearizeDepth(texture2D(tDepthOD, uvOS).x);
      }

      float focusClamped = clamp(uFocusEffort, 0.0, 1.0);
      float occlDom = clamp(uOcclOD, 0.0, 1.0);
      float occlNonDom = clamp(uOcclNonDom, 0.0, 1.0);
      float nonDomOpen = 1.0 - smoothstep(0.15, 0.85, occlNonDom);
      float domBlocked = uHasNonDomRT * smoothstep(0.45, 0.92, occlDom) * nonDomOpen;

      float osVerg = 1.0 / max(depthOS, 0.02);
      float cocOS = eyeIsAphakic * max(0.0, abs(osVerg - targetVergence) - dofTolerance);
      float osMinFocusD = uMyopiaD + uOsExtraMyopiaD + effSpecPowerD;
      float osEffAccAmp = mix(accAmp, min(accAmp, 1.5), smoothstep(0.0, -1.0, osMinFocusD));
      float osMaxFocusD = osMinFocusD + osEffAccAmp + uOsResidualCylD * 0.5;
      float activeOsFocusD = isIol > 0.5 ? (osMinFocusD + uOsResidualCylD * 0.25) : clamp(uAccomVerg, osMinFocusD, osMaxFocusD);
      float osRefDefocusD = (1.0 - eyeIsAphakic) * max(0.0, abs(osVerg - activeOsFocusD) - refDofTol);
      float osRefBlur = clamp(osRefDefocusD * 0.0022 * pupilScale, 0.0, 0.038);
      float osCylBlur = (1.0 - eyeIsAphakic) * uOsResidualCylD * 0.0012 * pupilScale;
      // Binocular diplopia: crisp distinct fake image in dominant lens; true VOS 0.15 blur in left-only lens or monocular OS fallback
      float binocOsBlur = mix(uAcuityBlurDom * 1.4, uAcuityBlurDom * 2.0, focusClamped);
      float osNeuralRaw = mix(binocOsBlur, uAcuityBlurNonDom, max(domBlocked, inNonDomOnly));
      float osNeuralPool = smoothstep(0.0010, 0.0025, max(osNeuralRaw, uAlbinism * uAlbinism * 0.0065)) * inCorrection;
      float nonDomBlur = max(0.00035, osNeuralRaw) + uCataract * 0.0095 + uAlbinism * uAlbinism * 0.0065 + osRefBlur + osCylBlur;
      float isoBlurOS = mix(aphakicBlur, nonDomBlur + clamp(cocOS * 0.0072 * absPowerRatio, 0.0, 0.028), inCorrection);
      // In binocular view, fake non-dominant ghost must never render sharper than dominant eye's own optical blur
      isoBlurOS = max(isoBlurOS, (isoBlurOD + astBlurOD * 0.55) * (1.0 - domBlocked));
      float bakedAcuityOS = (uHasNonDomRT < 0.5 && uAcuityRtBlur > 0.0001 && inCorrection > 0.5 && isoBlurOS >= uAcuityRtBlur * 0.95)
        ? uAcuityRtBlur
        : 0.0;
      float osSturmCenter = osMinFocusD + osEffAccAmp * 0.5 + uOsResidualCylD * 0.25;
      float osSturmDelta = clamp((osVerg - osSturmCenter) / max(0.35, uOsResidualCylD * 0.4), -1.0, 1.0);
      float osConoidAniso = abs(osSturmDelta);
      vec2 astDirOS = eyeIsAphakic > 0.5
        ? ((osVerg - (targetVergence + 0.5)) < 0.0 ? vec2(0.0, 1.0) : vec2(1.0, 0.0))
        : (uOsResidualCylD > 0.05 ? (osSturmDelta < 0.0 ? vec2(0.0, 1.0) : vec2(1.0, 0.0)) : conoidDir);
      float osOwnHoa = clamp(uOsResidualCylD * 0.24 * smoothstep(0.05, 0.55, osConoidAniso), 0.0, 0.85) * pupilHoaBoost;
      float hoaOS = (uOsResidualCylD > 0.05 ? osOwnHoa : hoaOD) * mix(0.98, 0.80, focusClamped);
      float iolHaloOS = iolHaloOD * mix(0.90, 0.72, focusClamped);
      float retinalVisOS = 1.0;
      vec3 osAreaLin = sampleBlurEye(uvOS, uHasNonDomRT > 0.5);
      vec3 linOS = sampleOS(uvOS, isoBlurOS, bakedAcuityOS, osNeuralPool, uMlnVelUV, astDirOS, hoaOS, iolHaloOS, veil, noiseAngle + 1.57);
      linOS = applyLinearPathologies(linOS, uvOS, p, pFovea, uHasNonDomRT > 0.5, sunFilter, specMult, specAdd, retinalVisOS);
      linOS *= (1.0 - mesopicPath * 0.48);
      if (uDazzle > 0.005) {
        vec3 dazTintOS = mix(vec3(1.0), vec3(0.34, 0.27, 0.14), sunFilter);
        vec3 dazBlurOS = sampleBlurEye(uvOS, uHasNonDomRT > 0.5);
        vec3 dazAddOS = (dazBlurOS * 0.85 + vec3(0.22, 0.21, 0.19) * min(uDazzle, 1.0)) * dazTintOS * (uDazzle * retinalVisOS);
        if (achromMix > 0.005) {
          dazAddOS = mix(dazAddOS, vec3(dot(dazAddOS, vec3(0.05, 0.62, 0.33))), achromMix);
        }
        linOS += dazAddOS;
      }
      vec3 colOS = linearToDisplay(linOS);

      float lumaOS = dot(colOS, vec3(0.299, 0.587, 0.114));
      float osDarkMask = 1.0 - smoothstep(0.04, 0.28, dot(linOS, vec3(0.2126, 0.7152, 0.0722)));
      float osScotopic = smoothstep(0.20, 0.03, uAmbientLight) * osDarkMask * smoothstep(0.004, 0.06, lumaOS) * (1.0 - achromMix);
      colOS = mix(colOS, vec3(lumaOS) * vec3(0.88, 0.94, 1.06), osScotopic * 0.48);
      colOS = mix(colOS, vec3(lumaOS), 0.04) * 0.99;

      // Levelt's contour-dominance & perspective-exact 3D foreground rivalry:
      // - 1/z (vergence) is strictly affine on any tilted plane; extrapolating the background eye's local plane
      //   detects real 3D foreground steps (even ~3% hanging coats) with zero false positives on sloped walls
      // - OD foreground/contours against blank OS surround stay solid & anchored (no wall bleed across primary coat)
      // - OS foreground/contours against blank OD surround read as a clear shifted image when Relaxed, suppressed when Focused
      // - Overlapping conflicting contours show binocular rivalry/confusion instead of an artificially crisp core
      vec3 odAreaDisp = linearToDisplay(areaOdLin);
      vec3 osAreaDisp = linearToDisplay(osAreaLin);
      float odStim = length(colOD - odAreaDisp);
      float osStim = length(colOS - osAreaDisp);

      float depthStepOD = 0.0;
      float depthStepOS = 0.0;
      if (uHasNonDomRT < 0.5) {
        vec2 dipDelta = uvOS - uvOD;
        float dipLen = length(dipDelta);
        float epsLen = 0.004;
        vec2 dipStep = dipLen > 1e-4 ? (dipDelta / dipLen) * epsLen : vec2(epsLen, 0.0);
        float slopeOS = samplePlanarVergSlope(uvOS, osVerg, dipStep, epsLen);
        float wallVergAtOD = osVerg - slopeOS * dipLen;
        depthStepOD = (objVergence - wallVergAtOD) / max(objVergence, 0.01);

        float slopeOD = samplePlanarVergSlope(uvOD, objVergence, dipStep, epsLen);
        float wallVergAtOS = objVergence + slopeOD * dipLen;
        depthStepOS = (osVerg - wallVergAtOS) / max(osVerg, 0.01);
      } else {
        float minDepth = max(min(depthOD, depthOS), 0.15);
        depthStepOD = (depthOS - depthOD) / minDepth;
        depthStepOS = (depthOD - depthOS) / minDepth;
      }
      float depthAdvOD = smoothstep(0.014, 0.036, depthStepOD);
      float depthAdvOS = smoothstep(0.014, 0.036, depthStepOS);

      float domAdv = clamp(max(0.0, odStim - osStim) * 3.4 + depthAdvOD * 0.95, 0.0, 1.0);
      float nonDomAdv = clamp(max(0.0, osStim - odStim) * 3.4 + depthAdvOS * 0.95, 0.0, 1.0);

      float colorDiff = length(colOD - colOS);
      float overlapConflict = smoothstep(0.06, 0.24, min(odStim, osStim))
        * smoothstep(0.08, 0.30, colorDiff) * (1.0 - focusClamped) * (1.0 - domBlocked) * nonDomOpen;
      float rivalryPatch = sin(pFovea.x * 26.0 + uTime * 0.45) * cos(pFovea.y * 23.0 - uTime * 0.38);

      // Binocular rivalry & per-eye occlusion: covering non-dom removes ghost; genuine obstacle cover of dom switches to stereo OS
      float odNearSolid = smoothstep(0.95, 0.55, depthOD) * smoothstep(0.08, 0.25, depthOS - depthOD) * (1.0 - domBlocked);

      float neutralOs = mix(0.38, 0.12, focusClamped) + rivalryPatch * 0.12 * overlapConflict;
      float domWinOs = mix(0.08, 0.03, focusClamped);
      float nonDomWinOs = mix(0.72, 0.22, focusClamped);
      float rivalryOs = mix(neutralOs, domWinOs, domAdv);
      rivalryOs = mix(rivalryOs, nonDomWinOs, nonDomAdv * (1.0 - domAdv));

      // Only true HDR light sources (headlights/lamps) break through Focus suppression on dark backgrounds
      float localBg = dot(odAreaDisp, vec3(0.299, 0.587, 0.114));
      float bgBright = smoothstep(0.32, 0.62, localBg);
      float linLumaOS = dot(linOS, vec3(0.2126, 0.7152, 0.0722));
      float osGlareBreak = (1.0 - bgBright) * smoothstep(0.85, 2.20, linLumaOS) * mix(0.86, 0.58, focusClamped) * (1.0 - domBlocked);
      rivalryOs = max(rivalryOs, osGlareBreak);

      float baseOsBlend = mix(rivalryOs, 0.92, domBlocked);
      float osWeight = clamp(mix(baseOsBlend, 0.08, odNearSolid * 0.70) * nonDomOpen, 0.0, 0.96);

      col = mix(colOD, colOS, osWeight);
      col = mix(col, mix(odAreaDisp, osAreaDisp, 0.5), overlapConflict * 0.14);
      retinalVis = mix(retinalVisOD, retinalVisOS, osWeight);
    } else {
      col = colOD;
      retinalVis = retinalVisOD;
      // Stereo VR cortical suppression on non-dominant strabismic eye during Focus (smooth attenuation without jarring blackout)
      if (uEyeSuppression > 0.005) {
        float supLuma = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(col, vec3(supLuma) * 0.42, clamp(uEyeSuppression, 0.0, 0.75));
      }
    }

    // Stenopeic squint eyelid narrowing + pinhole light-loss trade-off (~14% display dimming):
    // subtle reflex at <17 cm, narrow horizontal viewing slit under heavy Hold-C squint
    if (sq > 0.01) {
      float slitOpen = mix(0.44, 0.14, sq);
      float slitFeather = mix(0.08, 0.13, sq);
      vec2 pLid = p * invFovScale;
      float lidY = abs(pLid.y) + 0.05 * (pLid.x * pLid.x);
      float sqEdge = smoothstep(slitOpen, slitOpen + slitFeather, lidY);
      float sqDark = mix(0.45, 0.94, smoothstep(0.25, 1.0, sq));
      col *= (1.0 - sq * 0.14) * (1.0 - sqEdge * sq * sqDark);
    }

    // Diegetic asthenopia: subtle heavy-eyelid droop & slow tired-blink waves past 58% fatigue (prompts Rest R)
    if (decomp > 0.01) {
      float blinkWave = pow(max(0.0, sin(uTime * 1.15)), 4.0);
      float droopAmt = decomp * (0.14 + 0.09 * blinkWave);
      float droopOpen = 0.50 - droopAmt;
      vec2 pDroop = p * invFovScale;
      float droopLid = smoothstep(droopOpen - 0.09, droopOpen + 0.05, abs(pDroop.y) + 0.04 * (pDroop.x * pDroop.x));
      float vig = smoothstep(0.36, 0.94, length(pDroop));
      col *= (1.0 - decomp * vig * 0.24) * (1.0 - droopLid * decomp * 0.72);
    }
  }
  } // end !uCompareNormal

  // Optic-nerve / total-retina blindness gate (NLP in end-stage Glaucoma & Retinitis Pigmentosa)
  float glaucBlindDrive = uGlaucomaOther >= 0.0 ? min(uGlaucoma, uGlaucomaOther) : uGlaucoma;
  float opticVis = 1.0 - max(smoothstep(0.92, 1.0, glaucBlindDrive), smoothstep(0.93, 1.0, uRetinitisPigmentosa));

  // Eyelid closure (R): closes smoothly from top & bottom edges inward; applies ocular pathologies & CVD to inner-lid light
  if (uEyelidClose > 0.005) {
    vec2 pClose = p * invFovScale;
    float openHalf = max(0.0, 1.0 - uEyelidClose * 1.15);
    float lidCurve = abs(pClose.y) * 2.0 + 0.06 * (pClose.x * pClose.x);
    float lidEdge = smoothstep(openHalf - 0.12, openHalf + 0.08, lidCurve);
    float closedMask = mix(lidEdge, 1.0, smoothstep(0.82, 1.0, uEyelidClose));
    vec3 lidBaseLin = mix(vec3(0.003, 0.001, 0.001), vec3(0.16, 0.026, 0.008), clamp(uEyelidLight, 0.0, 1.0));
    vec3 diffuseGlareLin = sampleClosedEyelidGlare(vUv) * 0.36;
    vec3 innerLidLin = lidBaseLin + diffuseGlareLin;
    float lidRetinalVis = 1.0;
    if (uCompareNormal < 0.5) {
      innerLidLin = applyClosedEyelidConditions(innerLidLin, pFovea, lidRetinalVis);
      retinalVis = mix(retinalVis, lidRetinalVis, clamp(closedMask * uEyelidClose, 0.0, 1.0));
    }
    vec3 innerLid = linearToDisplay(innerLidLin * mix(opticVis, 1.0, step(0.5, uCompareNormal)));
    col = mix(col, innerLid, clamp(closedMask * smoothstep(0.0, 0.22, uEyelidClose), 0.0, 1.0));
  }

  // Cortical photopsia flashes: vivid even in daylight, edge-preserving so text stays readable "beyond" them (never darkens white paper)
  if (uCompareNormal < 0.5 && uPhospheneScale > 0.005) {
    float phosDimBoost = 1.0 + (1.0 - clamp(uAmbientLight, 0.0, 1.0)) * 0.45;
    vec3 phos = computeFlashPhosphenes(px + uMlnOffsetUV * uResolution * 0.35, uTime, uEyelidClose, decomp) * uPhospheneScale * phosDimBoost;
    float phosMag = max(phos.r, max(phos.g, phos.b));
    if (phosMag > 1e-4) {
      vec3 phosBgDisp = linearToDisplay(texture2D(tBlurOD, clamp(sampleUv, vec2(0.003), vec2(0.997))).rgb);
      float edgeContrast = (1.0 - uEyelidClose) * smoothstep(0.07, 0.34, length(col - phosBgDisp));
      float seeThrough = mix(1.0, 0.30, edgeContrast);
      float bgLuma = dot(col, vec3(0.299, 0.587, 0.114));
      float brightBg = smoothstep(0.55, 0.92, bgLuma);
      vec3 phosHue = phos / phosMag;
      vec3 darkBlend = col + phos * seeThrough;
      // Non-darkening luminous chromatic glint on bright surfaces (white paper stays bright while sparks shimmer vividly)
      vec3 brightGlint = max(col, col * 0.96 + phosHue * clamp(phosMag * 1.45 * seeThrough, 0.0, 0.34));
      col = mix(darkBlend, brightGlint, brightBg);
    }
  }

  // Full-FOV drifting vitreous floaters (muscae volitantes): area-uniform 3D vitreous depth, hooked S-filaments, beaded chains, fluid-shear flex & retinal masking
  if (uCompareNormal < 0.5 && uFloaterScale > 0.005) {
    float fScale = clamp(uFloaterScale, 0.0, 2.0);
    // Piecewise VDM ramp: 100% = subtle everyday baseline (~5-6 spread floaters); 100..200% = dense clinical VDM (all 14)
    float effScale = fScale <= 1.0 ? fScale * 0.65 : 0.65 + (fScale - 1.0) * 1.35;
    float bgLumaF = dot(col, vec3(0.299, 0.587, 0.114));
    // Gentle on neutral indoor walls (~0.55 luma), full prominence on bright sky/white charts (>0.85 luma)
    float lumaGate = mix(smoothstep(0.18, 0.88, bgLumaF), 0.12 * clamp(uEyelidLight * 1.4, 0.0, 1.0), uEyelidClose);
    float cataractClear = 1.0 - smoothstep(0.35, 0.95, uCataract) * 0.85;
    float floaterVis = lumaGate * clamp(retinalVis, 0.0, 1.0) * opticVis * cataractClear;
    if (floaterVis > 0.005) {
      float speckShadow = 0.0;
      float fringeBright = 0.0;
      float halfW = uAspect * 0.48;
      float densityGain = 0.68 + 0.42 * effScale;
      float dimPupil = 1.0 - clamp(uAmbientLight, 0.0, 1.0);
      vec2 shear = uFloaterLagSlow - uFloaterLag;
      const int FLOATERS = 14;
      for (int k = 0; k < FLOATERS; k++) {
        float fk = float(k);
        float kOnset = smoothstep(fk * 0.12 - 0.02, fk * 0.12 + 0.14, effScale);
        if (kOnset <= 0.002) continue;
        // 3D vitreous depth (0 = posterior near-retina crisp/tight lag, 1 = anterior liquefied core softer/sluggish wide glide)
        float zDepth = hash12(vec2(fk, 11.4));
        vec2 layerLag = mix(
          uFloaterLag * (0.78 + 0.32 * zDepth),
          uFloaterLagSlow * (0.88 + 0.42 * zDepth),
          zDepth
        );
        // Area-uniform golden-angle disk across 10-45 deg field (sqrt radial slot eliminates 1/r foveal clumping)
        float posAng = fk * 2.39996323 + 0.55 + (hash12(vec2(fk, 2.3)) - 0.5) * 0.45;
        float rNorm = sqrt(clamp(fract((fk + 0.35) * 0.61803399), 0.03, 1.0));
        vec2 basePos = vec2(
          cos(posAng) * (0.05 + rNorm * halfW * 0.84),
          sin(posAng) * (0.04 + rNorm * 0.42)
        );
        vec2 drift = vec2(
          sin(fk * 1.93 + uTime * (0.10 + mod(fk, 4.0) * 0.018)) * (0.028 + 0.020 * zDepth),
          cos(fk * 1.47 + uTime * (0.08 + mod(fk, 3.0) * 0.018)) * (0.024 + 0.016 * zDepth)
        );
        vec2 fPos = basePos + drift + layerLag + uMlnOffsetUV * vec2(uAspect, 1.0) * (1.4 + 0.9 * zDepth);
        vec2 d = p - fPos;
        float edgeSoft = (0.84 + 0.58 * zDepth) * (1.0 + 0.50 * dimPupil);
        float depthAlpha = mix(1.04, 0.60, zDepth) * (1.0 - 0.22 * dimPupil);
        int kind = (k + 1) - ((k + 1) / 3) * 3;
        if (kind == 0) {
          // Crisp irregular micro-speck cluster (3 tiny offset pinhead dots + subtle diffraction rim)
          float r1 = 0.0026 + 0.0022 * hash12(vec2(fk, 9.1));
          vec2 off2 = vec2(r1 * 2.1, -r1 * 1.4);
          vec2 off3 = vec2(-r1 * 1.5, -r1 * 2.3);
          float d1 = length(d);
          float blob1 = 1.0 - smoothstep(r1 * 0.25, r1 * 2.1 * edgeSoft, d1);
          float blob2 = (1.0 - smoothstep(r1 * 0.20, r1 * 1.7 * edgeSoft, length(d - off2))) * 0.72;
          float blob3 = (1.0 - smoothstep(r1 * 0.18, r1 * 1.5 * edgeSoft, length(d - off3))) * 0.55;
          float halo = (1.0 - smoothstep(r1 * 0.6, r1 * 2.0 * edgeSoft, abs(d1 - r1 * 1.6 * edgeSoft))) * 0.006;
          speckShadow += max(blob1, max(blob2, blob3)) * 0.056 * depthAlpha * kOnset;
          fringeBright += halo * depthAlpha * kOnset;
        } else if (kind == 1) {
          // Curled S-curve / hooked vitreous filament ("worm") with tapered width & fluid-shear flex
          float shearAng = clamp(shear.x * 1.4 - shear.y * 0.9, -0.42, 0.42) * (0.45 + 0.55 * zDepth);
          float ang = fk * 1.73 + 0.4 + sin(uTime * 0.14 + fk) * 0.12 + shearAng;
          float ca = cos(ang);
          float sa = sin(ang);
          float ru = d.x * ca + d.y * sa;
          float rv = -d.x * sa + d.y * ca;
          float wLen = 0.042 + 0.036 * hash12(vec2(fk, 7.3));
          float uC = clamp(rv / wLen, -1.35, 1.35);
          float flip = mod(fk, 2.0) < 0.5 ? 1.0 : -1.0;
          float hook = (uC * uC - 0.35) * (0.015 + 0.013 * hash12(vec2(fk, 13.7))) * flip;
          float sWave = sin(uC * 4.4 + fk * 2.3) * (0.009 + 0.005 * hash12(vec2(fk, 15.1)));
          float shearBend = clamp(shear.y * 0.045 + shear.x * 0.030, -0.012, 0.012) * uC * uC;
          float wDist = abs(ru - (hook + sWave + shearBend));
          float endFade = 1.0 - smoothstep(wLen * 0.42, wLen, abs(rv));
          float thick = (0.0014 + 0.0010 * (0.5 + 0.5 * sin(uC * 5.2 + fk))) * edgeSoft;
          float core = (1.0 - smoothstep(thick, thick * 3.4, wDist)) * endFade;
          float fringe = (1.0 - smoothstep(thick * 1.8, thick * 4.6, abs(wDist - thick * 2.8))) * endFade;
          speckShadow += core * 0.060 * depthAlpha * kOnset;
          fringeBright += fringe * 0.008 * depthAlpha * kOnset;
        } else {
          // Curved beaded collagen chain ("pearls on a string": distinct tiny droplets along gossamer arc)
          float shearAng = clamp(-shear.x * 1.2 + shear.y * 1.0, -0.40, 0.40) * (0.45 + 0.55 * zDepth);
          float ang = fk * 1.31 - 0.6 + cos(uTime * 0.12 + fk) * 0.10 + shearAng;
          float ca = cos(ang);
          float sa = sin(ang);
          float ru = d.x * ca + d.y * sa;
          float rv = -d.x * sa + d.y * ca;
          float beadStep = 0.0115 + 0.0045 * hash12(vec2(fk, 8.2));
          float wLen = beadStep * 2.35;
          float uC = clamp(rv / wLen, -1.35, 1.35);
          float flip = mod(fk, 2.0) < 0.5 ? 1.0 : -1.0;
          float hookAmt = (0.013 + 0.010 * hash12(vec2(fk, 14.3))) * flip;
          float shearAmt = clamp(shear.x * 0.035 - shear.y * 0.040, -0.010, 0.010);
          float spineU = (uC * uC - 0.35) * (hookAmt + shearAmt) + sin(uC * 3.6 + fk) * 0.0065;
          float endFade = 1.0 - smoothstep(wLen * 0.48, wLen, abs(rv));
          float strand = (1.0 - smoothstep(0.0010 * edgeSoft, 0.0038 * edgeSoft, abs(ru - spineU))) * endFade * 0.42;
          float beads = 0.0;
          float beadR = (0.0024 + 0.0011 * hash12(vec2(fk, 6.7))) * edgeSoft;
          for (int b = 0; b < 4; b++) {
            float bv = (float(b) - 1.5) * beadStep;
            float buC = bv / wLen;
            float bu = (buC * buC - 0.35) * (hookAmt + shearAmt) + sin(buC * 3.6 + fk) * 0.0065;
            float bd = length(vec2(ru - bu, rv - bv));
            beads = max(beads, 1.0 - smoothstep(beadR * 0.30, beadR * 1.9, bd));
          }
          speckShadow += max(strand, beads * 0.92) * 0.058 * depthAlpha * kOnset;
        }
      }
      float shadowAmt = clamp(speckShadow * densityGain * floaterVis, 0.0, mix(0.12, 0.26, clamp(fScale - 1.0, 0.0, 1.0)));
      col *= (1.0 - shadowAmt);
      col += vec3(fringeBright * min(fScale, 1.6) * floaterVis);
    }
  }

  if (uVrClipFade > 0.001) {
    col *= (1.0 - clamp(uVrClipFade, 0.0, 1.0));
  }

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
