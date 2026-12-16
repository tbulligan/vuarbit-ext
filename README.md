# Vuarbit Vision Overlay (browser extension)

Simulate low-vision conditions on **any web page** (including fullscreen video
such as YouTube), using the optics engine from
[Vuarbit](https://vuarbit.bulligan.com). Separate repo on purpose: it is never
built or served by the main project's GitHub Pages workflow.

## Modes

| Mode | Engine | Fidelity | Interaction |
| --- | --- | --- | --- |
| **Freeze (best fidelity)** | Real `vision.frag.glsl` on a captured frame (WebGL2 linear sRGB + quarter-res GPU Gaussian blur) | Full: Snellen acuity/defocus, astigmatism (+ axis), scotomas (Glaucoma, AMD, DR, RP), Machado CVD, cataract, albinism, floaters, diplopia, 2.5 Hz sawtooth MLN oscillopsia | Page is a frozen filtered frame; click/Esc exits |
| **Realtime (live approx.)** | Live Top-Layer `backdrop-filter` filling-in layers + Machado `linearRGB` SVG `feColorMatrix` + viscoelastic SVG floaters/DR wisps + sawtooth MLN | Approximation: Snellen acuity/defocus, astigmatism CoC blur, Machado CVD, cataract haze, albinism photophobia, cortical filling-in scotomas, RP border shimmer, drifting floaters/DR wisps, MLN | Fully interactive (including fullscreen video) |

Includes **13 clinical presets**, a toolbar **ON / II** status badge, and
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
- Realtime mode: less faithful than Freeze (no diplopia, no directional
  astigmatism streaks, no AMD Amsler metamorphopsia warp); enabling CVD or MLN
  sets `filter` / `transform` on `<body>` (or `document.fullscreenElement` in
  fullscreen), which changes containing-block behaviour for `position: fixed`
  elements inside the page.

## Load unpacked (Edge or Chrome)

1. `edge://extensions` (or `chrome://extensions`) → Developer mode on.
2. "Load unpacked" → select this folder.
3. Open any normal web page or YouTube video, click the toolbar icon or press
   `Alt+Shift+O` to open the floating HUD.

## Store packaging (Chrome, Edge, Firefox)

```bash
node tests/check.mjs
node scripts/pack.mjs
```

Produces `dist/vuarbit-ext-chromium.zip` (Chrome Web Store + Edge Add-ons) and
`dist/vuarbit-ext-firefox.zip` (Firefox AMO). See `STORE_LISTING.md` and
`PRIVACY.md` for submission copy and permission justifications.

## Shader sync & checks

`vision.frag.glsl` is `../vuarbit/src/shaders/vision.frag.glsl` with the
extension patches recorded in `vision.frag.patch`. Re-sync after upstream shader
changes:

```bash
cp ~/projects/vuarbit/src/shaders/vision.frag.glsl ~/projects/vuarbit-ext/vision.frag.glsl
git apply vision.frag.patch
node tests/check.mjs
```

## License

GPL-3.0-or-later, same as the main Vuarbit project.
