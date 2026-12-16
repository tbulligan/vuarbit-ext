// Vuarbit Vision Overlay — background service worker.
// Sole job: capture the requesting tab on demand and return the PNG data URL
// to the content script, which renders it through vision.frag.

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'vuarbit-capture' || !sender.tab || sender.tab.id == null) return;

  chrome.tabs.get(sender.tab.id, (tab) => {
    if (chrome.runtime.lastError || !tab || tab.windowId == null) {
      sendResponse({ error: chrome.runtime.lastError ? chrome.runtime.lastError.message : 'no-window' });
      return;
    }
    chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError) {
        // DRM-protected pages and some internal pages refuse capture.
        sendResponse({ error: chrome.runtime.lastError.message });
        return;
      }
      sendResponse({ dataUrl });
    });
  });

  return true; // keep the message channel open for the async response
});