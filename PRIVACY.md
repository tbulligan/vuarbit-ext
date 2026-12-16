# Privacy Policy — Vuarbit Vision Overlay

**Effective date:** 2026-12-16

Vuarbit Vision Overlay is an open-source, locally executed browser extension
(GPL-3.0-or-later) that simulates low-vision conditions on web pages for
accessibility testing and educational awareness.

## Data collection

**Vuarbit Vision Overlay collects, transmits, sells, or shares zero user data.**

- **No network requests:** The extension never contacts any remote server,
  analytics service, or third-party API.
- **Local settings only:** Your chosen simulation settings, active mode, and
  per-site pause list are stored strictly on your device using
  `chrome.storage.local` and never leave your browser.
- **On-demand viewport capture (Freeze mode):** When you explicitly trigger
  Freeze mode (`Capture page now` or `Alt+Shift+F`), the extension captures the
  currently visible tab image in memory solely to render it locally through the
  WebGL optical shader. Captured frames are never written to disk, stored, or
  transmitted anywhere, and are discarded as soon as Freeze mode exits.
- **No browsing history or page content harvesting:** The extension does not
  read, log, or transmit URLs, page text, cookies, or user input.

## Contact

Tomaso Bulligan — [vuarbit.bulligan.com](https://vuarbit.bulligan.com)
