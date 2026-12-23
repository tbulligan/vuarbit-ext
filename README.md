# Vuarbit Vision Overlay (browser extension)

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-Install-4285F4?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/vuarbit-vision-overlay/becncnncemhmmkcilhfbjepelccnllil)
[![Vuarbit Web & VR](https://img.shields.io/badge/Vuarbit-Live_Simulator-brightgreen?logo=googlechrome&logoColor=white)](https://vuarbit.bulligan.com/)

Simulate low-vision conditions on **any web page** (including fullscreen video
such as YouTube), using the optics engine from
[Vuarbit](https://vuarbit.bulligan.com). Separate repo on purpose: it is never
built or served by the main project's GitHub Pages workflow.

![Vuarbit Vision Overlay showing Wet AMD in Freeze mode on a Wikipedia page](docs/wikipedia-wet-amd.png)

## Modes

| Mode | Engine | Fidelity | Interaction |
| --- | --- | --- | --- |
| **Freeze (best fidelity)** | Real `vision.frag.glsl` on a captured frame (WebGL2 linear sRGB + quarter-res GPU Gaussian blur) | Full: Snellen acuity/defocus, astigmatism (+ axis), scotomas (Glaucoma, AMD, DR, RP), Machado CVD, cataract, albinism, floaters, diplopia, 2.5 Hz sawtooth MLN oscillopsia, 3.8 Hz infantile nystagmus (albinism & achromatopsia) | Page is a frozen filtered frame; click/Esc exits |
| **Realtime (live approx.)** | Live Top-Layer `backdrop-filter` filling-in layers + Machado `linearRGB` SVG `feColorMatrix` + viscoelastic SVG floaters/DR wisps | Approximation: Snellen acuity/defocus, astigmatism CoC blur, Machado CVD, cataract haze, albinism photophobia, cortical filling-in scotomas, RP border shimmer, drifting floaters/DR wisps | Fully interactive (including fullscreen video) |

Includes **13 clinical presets** (12 in Realtime; Diplopia & Nystagmus is Freeze-only), a toolbar **ON / II** status badge, and
**per-site pause** in both the popup and floating HUD.

## Hotkeys (work in fullscreen video)

Remappable at `chrome://extensions/shortcuts` (or `edge://extensions/shortcuts`):

- **`Alt+Shift+V`**: Toggle overlay ON / OFF (resumes site if paused; captures when turning ON in Freeze mode).
- **`Alt+Shift+F`**: Capture / Freeze current frame, or exit freeze overlay.
- **`Alt+Shift+O`**: Open / close floating Top-Layer options HUD (works over fullscreen YouTube where toolbar popups cannot open).
- **`Esc`**: Close HUD (if open) or exit Freeze overlay.

## Known limitations

- Freeze mode: DRM pages (and browser-internal pages) refuse capture.
- Freeze mode: no depth buffer exists for a flat page, so depth-driven effects
  (3D defocus, lens near-zone logic) stay inert; the depth texture is pinned to
  the far plane. Everything screen-space works.
- Realtime mode: less faithful than Freeze (no diplopia, no nystagmus/oscillopsia,
  no directional astigmatism streaks, no AMD Amsler metamorphopsia warp); enabling
  CVD sets `filter` on `<body>` (or `document.fullscreenElement` in fullscreen),
  which changes containing-block behaviour for `position: fixed` elements inside
  the page.

## Install

Install directly from the [Chrome Web Store](https://chromewebstore.google.com/detail/vuarbit-vision-overlay/becncnncemhmmkcilhfbjepelccnllil) (works in Chrome, Edge, and other Chromium browsers).

## Load unpacked (Edge or Chrome)

1. `edge://extensions` (or `chrome://extensions`) → Developer mode on.
2. "Load unpacked" → select this folder.
3. Open any normal web page or YouTube video, click the toolbar icon or press
   `Alt+Shift+O` to open the floating HUD.

## Store packaging (Chrome, Edge)

```bash
node tests/check.mjs
node scripts/pack.mjs
```

Produces `dist/vuarbit-ext-chromium.zip` (Chrome Web Store + Edge Add-ons). See
`PRIVACY.md` for data-handling disclosures.

## Shader sync & checks

`vision.frag.glsl` is vendored from upstream
[`tbulligan/vuarbit`](https://github.com/tbulligan/vuarbit)
(`src/shaders/vision.frag.glsl`) with the extension patches recorded in
`vision.frag.patch`. A sibling clone at `../vuarbit` is only needed to re-sync
the shader (or run the optional patch check in `node tests/check.mjs`, which
skips if `../vuarbit` is absent).

Re-sync from this repo's root after upstream shader changes:

```bash
cp ../vuarbit/src/shaders/vision.frag.glsl vision.frag.glsl
git apply vision.frag.patch
node tests/check.mjs
```

## Vuarbit Ecosystem

| Target | Links | Best For |
| --- | --- | --- |
| **Vuarbit Web & Quest VR** | [Live](https://vuarbit.bulligan.com/) · [GitHub](https://github.com/tbulligan/vuarbit) | Zero-install 3D clinical scenes & true dual-eye stereo OD/OS VR |
| **Vuarbit Vision Overlay** *(this repo)* | [Chrome Web Store](https://chromewebstore.google.com/detail/vuarbit-vision-overlay/becncnncemhmmkcilhfbjepelccnllil) · [GitHub](https://github.com/tbulligan/vuarbit-ext) | Live web pages, design prototypes, and fullscreen video |
| **Vuarbit for ReShade** | [GitHub](https://github.com/tbulligan/vuarbit-reshade) | Single-player PC games and local dev builds with 3D depth |

## License

GPL-3.0-or-later, same as the main Vuarbit project.
