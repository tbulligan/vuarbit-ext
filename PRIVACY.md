# Privacy Policy — Vuarbit Vision Overlay

**Effective date:** 2026-12-20

Vuarbit Vision Overlay is an open-source, locally executed browser
extension (GPL-3.0-or-later) that simulates low-vision conditions on web
pages for accessibility testing and educational awareness. This is the
canonical privacy policy for the extension; it also covers the companion
website at [vuarbit.bulligan.com](https://vuarbit.bulligan.com).

## 1. Data collection

**Vuarbit Vision Overlay collects, transmits, sells, or shares zero user
data.**

- **No user accounts:** no name, email, or any personal detail is requested
  to use the extension or the website.
- **No tracking or analytics:** no third-party analytics, tracking SDKs, or
  advertising networks — in the extension, on the website, or in any update
  mechanism.
- **No location tracking:** neither product collects or tracks your GPS or
  network-based location.

## 2. What the extension processes (and where it stays)

All processing happens **on your device**:

- **Vision simulation:** blur, color-vision transforms, scotoma masks, and
  optical overlays are computed and rendered locally against the page
  content you are viewing. Page content, pixels, and input are never read
  out of the rendering pipeline or transmitted anywhere.
- **On-demand viewport capture (Freeze mode):** when you explicitly trigger
  Freeze mode (`Capture page now` or `Alt+Shift+F`), the extension captures
  the currently visible tab image in memory solely to render it locally
  through the WebGL optical shader. Captured frames are never written to
  disk, stored, or transmitted anywhere, and are discarded as soon as
  Freeze mode exits.
- **Local settings only:** your chosen simulation settings, active mode,
  and per-site pause list are stored strictly on your device using
  `chrome.storage.local` and never leave your browser. They are removed
  when you uninstall the extension.
- **No browsing history or page content harvesting:** the extension does
  not read, log, or transmit URLs, page text, cookies, or user input.
- **No remote code:** all extension code is bundled inside the add-on
  package. Nothing is downloaded or executed from the network.

## 3. Network usage

- **The extension makes no network requests of any kind** — no API calls,
  no telemetry, no update pings. Its only internal load is fetching its own
  bundled shader file from inside the add-on package.
- **The website** is a static application: it loads bundled assets from its
  own origin and makes no third-party requests. When you visit the website,
  standard server logs (such as your IP address) may be processed by the
  hosting provider as part of serving the pages.

## 4. Why the extension requests these permissions

- **`<all_urls>` (host permission) and content scripts:** the overlay must
  be able to simulate vision conditions on any website or fullscreen video
  you choose to visit.
- **`scripting`:** re-injects the content script into tabs that were opened
  before the extension was installed or enabled.
- **`storage`:** saves your settings locally, as described above.
- **`activeTab` and visible-tab capture:** enable the keyboard commands and
  Freeze mode on the tab you are currently viewing.

No permission is used to collect, store, or transmit your browsing history,
page content, or any personal data beyond the on-device processing described
in section 2.

## 5. Children's privacy

Our products do not target children under the age of 13. We do not knowingly
collect personal identifiable information from anyone under the age of 13.

## 6. Changes to this policy

We may update this Privacy Policy from time to time. We will notify you of
any changes by posting the new Privacy Policy here. You are advised to
review this Privacy Policy periodically for changes.

## 7. Contact

Tomaso Bulligan:

- Website: [vuarbit.bulligan.com](https://vuarbit.bulligan.com)
- Extension issues: <https://github.com/tbulligan/vuarbit-ext/issues>