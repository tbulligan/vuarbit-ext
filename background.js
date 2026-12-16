// Vuarbit Vision Overlay — background worker / event page.
// Works in both Chromium MV3 service workers (importScripts) and Firefox MV3
// event pages (where shared.js is loaded ahead of background.js in manifest).

if (typeof importScripts === 'function') {
  importScripts('shared.js');
}

const {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  extractHost,
  isHostPaused,
  isInjectableUrl,
} = globalThis.__vuarbitShared;

function setBadgeForTab(tabId, settings, url) {
  if (!chrome.action || typeof chrome.action.setBadgeText !== 'function') return;
  const target = tabId != null ? { tabId } : {};
  if (!settings.enabled) {
    chrome.action.setBadgeText({ ...target, text: '' });
    return;
  }
  const host = extractHost(url);
  if (host && isHostPaused(settings, host)) {
    chrome.action.setBadgeText({ ...target, text: 'II' });
    chrome.action.setBadgeBackgroundColor({ ...target, color: '#525866' });
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      chrome.action.setBadgeTextColor({ ...target, color: '#e8e6e1' });
    }
    return;
  }
  chrome.action.setBadgeText({ ...target, text: 'ON' });
  chrome.action.setBadgeBackgroundColor({ ...target, color: '#d9a441' });
  if (typeof chrome.action.setBadgeTextColor === 'function') {
    chrome.action.setBadgeTextColor({ ...target, color: '#14161a' });
  }
}

function syncAllBadges(rawSettings) {
  const s = sanitizeSettings(rawSettings || DEFAULT_SETTINGS);
  setBadgeForTab(null, s, '');
  chrome.tabs.query({}, (tabs) => {
    if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
    for (const t of tabs) {
      if (t && t.id != null) setBadgeForTab(t.id, s, t.url || '');
    }
  });
}

function refreshBadgesFromStorage() {
  chrome.storage.local.get('vuarbit', (stored) => {
    syncAllBadges(stored && stored.vuarbit ? stored.vuarbit : DEFAULT_SETTINGS);
  });
}

chrome.runtime.onInstalled.addListener(refreshBadgesFromStorage);
chrome.runtime.onStartup.addListener(refreshBadgesFromStorage);
refreshBadgesFromStorage();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.vuarbit) {
    syncAllBadges(changes.vuarbit.newValue);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab) return;
    chrome.storage.local.get('vuarbit', (stored) => {
      const s = sanitizeSettings(stored && stored.vuarbit ? stored.vuarbit : DEFAULT_SETTINGS);
      setBadgeForTab(tabId, s, tab.url || '');
    });
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  chrome.storage.local.get('vuarbit', (stored) => {
    const s = sanitizeSettings(stored && stored.vuarbit ? stored.vuarbit : DEFAULT_SETTINGS);
    setBadgeForTab(tabId, s, (tab && tab.url) || changeInfo.url || '');
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'vuarbit-capture' || !sender.tab || sender.tab.windowId == null) return;

  chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' }, (dataUrl) => {
    if (chrome.runtime.lastError) {
      sendResponse({ error: chrome.runtime.lastError.message });
      return;
    }
    sendResponse({ dataUrl });
  });

  return true;
});

chrome.commands.onCommand.addListener((command) => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab || tab.id == null || !isInjectableUrl(tab.url)) return;

    const payload = { kind: 'vuarbit', type: 'command', command };
    chrome.tabs.sendMessage(tab.id, payload, () => {
      if (!chrome.runtime.lastError) return;
      chrome.scripting.executeScript(
        { target: { tabId: tab.id }, files: ['shared.js', 'content.js'] },
        () => {
          if (chrome.runtime.lastError) return;
          chrome.tabs.sendMessage(tab.id, payload, () => {
            void chrome.runtime.lastError;
          });
        },
      );
    });
  });
});
