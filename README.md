# Vuarbit Vision Overlay (browser extension prototype)

Simulate low-vision conditions on **any web page**, using the optics engine from
[Vuarbit](https://vuarbit.bulligan.com). Separate repo on purpose: it is never
built or served by the main project's GitHub Pages workflow.

## Modes

| Mode | Engine | Fidelity | Interaction |
| --- | --- | --- | --- |
| **Freeze** | Real `vision.frag.glsl` on a captured page frame (WebGL1) | Full: scotomas, CVD, cataract, diplopia, floaters, oscillopsia | Page is a frozen filtered image; click/Esc exits |
| **Realtime** | CSS filters + SVG `feColorMatrix` + gradient masks | Approximation: blur, CVD, cataract haze, scotoma masks, photophobia | Fully interactive |

Why two modes: `chrome.tabs.captureVisibleTab` captures everything rendered in
the tab, including any overlay the extension draws. A realtime capture loop
would feed its own filtered output back in (and, with hide-during-capture,
strobe). Freeze mode sidesteps both: one capture, then the overlay is static.
Realtime mode avoids capture entirely by transforming the live DOM.

## Known limitations

- Freeze mode: DRM pages (and some internal pages) refuse capture.
- Freeze mode: no depth buffer exists for a flat page, so depth-driven effects
  (defocus, lens near-zone logic) stay inert; the depth texture is pinned to
  the far plane. Everything screen-space works.
- Realtime mode: no diplopia, no halos, no floaters, no nystagmus; `filter` on
  the root element changes containing-block behaviour for `position: fixed`
  page elements.
- Capture is on-demand only; there is no continuous capture loop.

## Load unpacked (Edge or Chrome)

1. `edge://extensions` (or `chrome://extensions`) → Developer mode on.
2. "Load unpacked" → select this folder.
3. Open any normal web page, click the toolbar icon, enable, pick a mode,
   set conditions, hit **Capture page now** (freeze) or toggle **Realtime**.

## Shader sync

`vision.frag.glsl` is a copy of the main repo's
`src/shaders/vision.frag.glsl` (copied 2026-12-16). Re-sync after shader
changes:

```bash
cp ~/projects/vuarbit/src/shaders/vision.frag.glsl ~/projects/vuarbit-ext/vision.frag.glsl
```

The uniform table in `content.js` mirrors the neutral defaults in the main
repo's `src/optics.js`; keep the two in sync when uniforms are added.

## License

GPL-3.0-or-later, same as the main Vuarbit project.