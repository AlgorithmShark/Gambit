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
  autoRun: false,
  multiPV: 3
};

// Helper: broadcast message to all chess.com tabs
function broadcastToChessTabs(message) {
  chrome.tabs.query({ url: '*://*.chess.com/*' }, (tabs) => {
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, message).catch(() => { });
    }
  });
}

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
    return true;
  }

  if (message.type === 'SAVE_SETTINGS') {
    chrome.storage.local.set({ settings: message.settings }, () => {
      broadcastToChessTabs({
        type: 'SETTINGS_UPDATED',
        settings: message.settings
      });
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.type === 'TOGGLE_ENGINE') {
    chrome.storage.local.get('settings', (result) => {
      const settings = { ...result.settings || DEFAULT_SETTINGS, enabled: message.enabled };
      chrome.storage.local.set({ settings }, () => {
        broadcastToChessTabs({ type: 'SETTINGS_UPDATED', settings });
        sendResponse({ success: true });
      });
    });
    return true;
  }
});

// Keyboard shortcut command (Ctrl+Shift+G)
chrome.commands?.onCommand?.addListener((command) => {
  if (command === 'toggle-engine') {
    chrome.storage.local.get('settings', (result) => {
      const settings = { ...result.settings || DEFAULT_SETTINGS };
      settings.enabled = !settings.enabled;
      chrome.storage.local.set({ settings }, () => {
        broadcastToChessTabs({ type: 'SETTINGS_UPDATED', settings });
      });
    });
  }
});
