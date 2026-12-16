# Store Submission Kit (Chrome Web Store, Edge Add-ons, Firefox AMO)

Build clean release zips:

```bash
node tests/check.mjs
node scripts/pack.mjs
```

Outputs:
- `dist/vuarbit-ext-chromium.zip` — upload to **Chrome Web Store** and **Microsoft Edge Add-ons**.
- `dist/vuarbit-ext-firefox.zip` — upload to **Firefox Add-ons (AMO)**.

## Listing Copy

- **Name:** Vuarbit Vision Overlay
- **Category:** Accessibility
- **Short description (<= 132 chars):**
  Simulate low-vision conditions on any web page or fullscreen video using the Vuarbit optical shader and live CSS overlays.
- **Long description:**
  Vuarbit Vision Overlay lets designers, developers, educators, and families experience how real web pages and videos look under common low-vision and refractive conditions — powered by the open-source Vuarbit optics engine (https://vuarbit.bulligan.com).

  Includes 13 clinical presets plus fine controls for:
  • Snellen visual acuity / defocus (20/20 to 20/400) & astigmatism (+ axis)
  • Glaucoma (Crabb 2013 cortical filling-in + Bjerrum arcuate)
  • Wet Macular AMD (Taylor 2018 macular filling-in & Amsler metamorphopsia)
  • Cataract haze & glare, Diabetic Retinopathy, Retinitis Pigmentosa, Ocular Albinism
  • Machado (2009) Color Vision Deficiency (Deuteranopia, Protanopia, Tritanopia, Achromatopsia)
  • Vitreous floaters, binocular diplopia, and 2.5 Hz sawtooth nystagmus (MLN)

  Two modes:
  • Freeze (best fidelity): captures the visible frame once and runs the real Vuarbit WebGL2 GLSL shader.
  • Realtime (live approximation): interactive Top-Layer backdrop-filter & SVG overlays that stay visible even on fullscreen video (e.g., YouTube).

  Hotkeys (customizable in browser shortcut settings):
  • Alt+Shift+V — Toggle overlay ON / OFF
  • Alt+Shift+F — Capture / Freeze frame (Esc exits)
  • Alt+Shift+O — Floating options HUD (works over fullscreen video)

  Educational & accessibility simulation tool only — not a medical or diagnostic device. 100% local, zero tracking, GPL-3.0-or-later.

## Permission Justifications (for Store Review Forms)

- **`activeTab`:** Grants temporary access to the active tab when the user clicks the toolbar icon or invokes a hotkey, ensuring the extension works even when the user restricts site access to "On click" (or in Firefox MV3 before optional host permissions are granted).
- **`storage`:** Saves the user's selected vision simulation sliders, mode, and per-site pause list locally on the device (`chrome.storage.local`).
- **`scripting`:** Injects the overlay script on demand into tabs that were already open before the extension was installed, when the user interacts with the popup or presses a hotkey.
- **`host_permissions: <all_urls>`:** Required so users can test accessibility and simulate low-vision overlays across arbitrary websites they visit, and so Freeze mode can call `captureVisibleTab` on demand on the active tab. Zero page content, URLs, or screenshots are ever stored or transmitted off-device.
- **Remote code:** None. All JavaScript and GLSL shader code is bundled inside the package.

## Remaining Manual Assets Needed Before Upload

- **Chrome Web Store (\$5 one-time fee):**
  - 2–3 screenshots (`1280×800` or `640×400` PNG/JPEG — e.g. popup + Glaucoma/AMD on a webpage + fullscreen YouTube HUD).
  - Small promo tile (`440×280` PNG/JPEG).
  - Public URL for `PRIVACY.md` (e.g. GitHub repo URL or `https://vuarbit.bulligan.com/extension-privacy`).
- **Microsoft Edge Add-ons (\$0 free):** Same zip + 1+ `1280×800` screenshot + `440×280` promo tile + Privacy Policy URL.
- **Firefox AMO (\$0 free):** Upload `dist/vuarbit-ext-firefox.zip` + screenshots + Privacy Policy URL (GPL-3.0-or-later license selectable in form).
