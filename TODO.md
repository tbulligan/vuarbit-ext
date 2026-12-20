# TODO — Vuarbit Vision Overlay (extension)

## Store release

- [x] Chrome Web Store listing submitted (2026-12-20); in review —
  broad-host-permissions in-depth review expected, keep `<all_urls>`.
- [ ] Watch for CWS review outcome; respond from the submission kit
  (single-purpose text and per-permission justifications are drafted).
- [ ] Edge Add-ons: deferred — Partner Center requires a customer-visible
  address; revisit only with a correspondence/virtual business address.
  Package, tile, copy, and privacy URL are ready to reuse.
- [ ] After CWS approval: verify the live listing (privacy URL points to
  this repo's `PRIVACY.md`, contact alias `vuarbit@bulligan.com`
  receiving mail).

## Firefox support (deferred)

- [ ] Test the extension in Firefox 162 before claiming cross-browser
  support. Static audit passed (MV3 service worker, `chrome.*` namespace,
  Shadow DOM, `popover` with fallback, `backdrop-filter`, WebGL
  `linearRGB` all supported), but lifecycle and capture quirks need a real
  run-through:
  - [ ] Load unpacked in Firefox (`about:debugging`) and verify overlay
    injection, HUD top-layer escape, and the per-site pause list.
  - [ ] Verify Freeze mode: `chrome.tabs.captureVisibleTab` behavior on
    Firefox (fullscreen video, multi-monitor, hi-DPI scaling).
  - [ ] Check `web_accessible_resources` shader fetch and WebGL shader
    compilation under Firefox's ANGLE/WebGL1-vs-2 path.
- [ ] Add `browser_specific_settings.gecko.id` to `manifest.json`
  (required for AMO signing; not needed for local testing).
- [ ] Extend `scripts/pack.mjs` to emit `dist/vuarbit-ext-firefox.zip`
  (name per the store submission kit, kept outside the repo).

## Potential `vuarbit-core` extraction

- [ ] Clinical logic is currently duplicated between the website repo
  (`vuarbit`: `src/optics.js`, `src/personas.js`, `src/settings.js`) and
  this extension (`shared.js`, `content.js`, `vision.frag.glsl`):
  condition definitions, presets & severities, Machado/CVD matrices, and
  optics constants. Evaluate extracting a shared `vuarbit-core` module
  (plain JS, no DOM) consumed by both, so presets and matrices cannot
  drift between products.