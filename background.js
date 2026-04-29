/* ============================================
   DeepGambit — Background Service Worker
   Manages communication between popup and content scripts
   ============================================ */

const DEFAULT_SETTINGS = {
  difficulty: 'intermediate',
  customDepth: 10,
  customSkill: 10,
  playMode: 'hint',        // 'hint' or 'auto'
  humanLike: true,
  humanDelayMin: 1000,
  humanDelayMax: 5000,
  enabled: false,
  showArrows: true,
  autoRun: false
};

// Initialize default settings on install
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get('settings', (result) => {
    if (!result.settings) {
      chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
    }
  });
});

// Relay messages between popup and content scripts
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'GET_SETTINGS') {
    chrome.storage.local.get('settings', (result) => {
      sendResponse(result.settings || DEFAULT_SETTINGS);
    });
    return true; // async response
  }

  if (message.type === 'SAVE_SETTINGS') {
    chrome.storage.local.set({ settings: message.settings }, () => {
      // Broadcast to all chess.com tabs
      chrome.tabs.query({ url: '*://*.chess.com/*' }, (tabs) => {
        tabs.forEach((tab) => {
          chrome.tabs.sendMessage(tab.id, {
            type: 'SETTINGS_UPDATED',
            settings: message.settings
          }).catch(() => { });
        });
      });
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.type === 'TOGGLE_ENGINE') {
    chrome.storage.local.get('settings', (result) => {
      const settings = result.settings || DEFAULT_SETTINGS;
      settings.enabled = message.enabled;
      chrome.storage.local.set({ settings }, () => {
        chrome.tabs.query({ url: '*://*.chess.com/*' }, (tabs) => {
          tabs.forEach((tab) => {
            chrome.tabs.sendMessage(tab.id, {
              type: 'SETTINGS_UPDATED',
              settings
            }).catch(() => { });
          });
        });
        sendResponse({ success: true });
      });
    });
    return true;
  }
});
