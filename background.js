/* ============================================
   DeepGambit v2.2 — Background Service Worker
   Manages settings, icon badge, shortcuts, and
   Offscreen Document Stockfish 19 port relay.
   ============================================ */

const DEFAULT_SETTINGS = {
  difficulty: 'intermediate',
  customDepth: 14,
  customSkill: 10,
  engineType: 'auto',      // 'auto' | 'sf19-mt' | 'sf19-st' | 'sf19-asm'
  threads: 4,              // Multi-thread WASM threads (clamped to hardware cores)
  hashSize: 32,            // Transposition table size in MB (16..128)
  playMode: 'hint',        // 'hint' | 'auto'
  humanLike: true,
  humanDelayMin: 1000,
  humanDelayMax: 4500,
  enabled: false,
  showArrows: true,
  showMultiArrows: true,
  showEvalBar: true,
  showMoveQuality: true,
  liveAnalysis: true,      // Also evaluate opponent's turn & show threat arrows
  multiPV: 3
};

const OFFSCREEN_URL = 'offscreen/offscreen.html';

let offscreenPort = null;
let creatingOffscreen = null;
let nextPortId = 0;
const contentPorts = new Map();
const pendingToOffscreen = [];

function mergeSettings(stored) {
  return { ...DEFAULT_SETTINGS, ...(stored || {}) };
}

function updateBadge(enabled) {
  if (!chrome.action) return;
  if (enabled) {
    chrome.action.setBadgeText({ text: 'ON' });
    chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
    chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

function broadcastToChessTabs(message) {
  chrome.tabs.query({ url: '*://*.chess.com/*' }, (tabs) => {
    for (const tab of tabs) {
      if (tab.id !== undefined) {
        chrome.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  });
}

function syncBadgeFromStorage() {
  chrome.storage.local.get('settings', (result) => {
    const settings = mergeSettings(result.settings);
    updateBadge(settings.enabled);
  });
}

// ─── Offscreen Document Management ───

async function hasOffscreenDocument() {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
    });
    return contexts.length > 0;
  }
  if (chrome.offscreen?.hasDocument) {
    return await chrome.offscreen.hasDocument();
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['WORKERS'],
    justification: 'Run Stockfish 19 NNUE WebAssembly chess engines in dedicated cross-origin isolated Web Workers.'
  }).catch((err) => {
    // Ignore "Only a single offscreen document may be created" race
    if (!String(err?.message || err).includes('single offscreen')) {
      console.error('[DeepGambit BG] Failed to create offscreen document:', err);
    }
  }).finally(() => {
    creatingOffscreen = null;
  });

  await creatingOffscreen;
}

function postToOffscreen(payload) {
  if (offscreenPort) {
    try {
      offscreenPort.postMessage(payload);
      return;
    } catch (_) {
      offscreenPort = null;
    }
  }
  // Keep queue bounded while offscreen boots
  if (pendingToOffscreen.length > 64) {
    pendingToOffscreen.shift();
  }
  pendingToOffscreen.push(payload);
  ensureOffscreenDocument();
}

// ─── Port Relay (Content Script <-> Offscreen Stockfish 19) ───

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'deepgambit-offscreen') {
    offscreenPort = port;

    while (pendingToOffscreen.length > 0 && offscreenPort === port) {
      const next = pendingToOffscreen.shift();
      try {
        port.postMessage(next);
      } catch (_) {
        pendingToOffscreen.unshift(next);
        break;
      }
    }

    port.onMessage.addListener((msg) => {
      if (!msg) return;
      const targetPort = contentPorts.get(msg.portId);
      if (targetPort) {
        try {
          targetPort.postMessage(msg);
        } catch (_) {
          contentPorts.delete(msg.portId);
        }
      }
    });

    port.onDisconnect.addListener(() => {
      if (offscreenPort === port) offscreenPort = null;
    });
    return;
  }

  if (port.name === 'deepgambit-engine') {
    const portId = ++nextPortId;
    contentPorts.set(portId, port);
    ensureOffscreenDocument();

    port.onMessage.addListener((msg) => {
      if (!msg || !msg.type) return;
      postToOffscreen({ ...msg, portId });
    });

    port.onDisconnect.addListener(() => {
      contentPorts.delete(portId);
      postToOffscreen({ type: 'PORT_DISCONNECTED', portId });
    });
  }
});

// ─── Lifecycle & Settings Sync ───

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get('settings', (result) => {
    const merged = mergeSettings(result.settings);
    chrome.storage.local.set({ settings: merged }, () => {
      updateBadge(merged.enabled);
    });
  });
});

chrome.runtime.onStartup?.addListener(() => {
  syncBadgeFromStorage();
});

syncBadgeFromStorage();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'GET_SETTINGS') {
    chrome.storage.local.get('settings', (result) => {
      sendResponse(mergeSettings(result.settings));
    });
    return true;
  }

  if (message.type === 'SAVE_SETTINGS') {
    const settings = mergeSettings(message.settings);
    chrome.storage.local.set({ settings }, () => {
      updateBadge(settings.enabled);
      broadcastToChessTabs({
        type: 'SETTINGS_UPDATED',
        settings
      });
      sendResponse({ success: true, settings });
    });
    return true;
  }

  if (message.type === 'TOGGLE_ENGINE') {
    chrome.storage.local.get('settings', (result) => {
      const settings = mergeSettings(result.settings);
      settings.enabled = Boolean(message.enabled);
      chrome.storage.local.set({ settings }, () => {
        updateBadge(settings.enabled);
        broadcastToChessTabs({ type: 'SETTINGS_UPDATED', settings });
        sendResponse({ success: true, settings });
      });
    });
    return true;
  }

  if (message.type === 'ANALYZE_NOW') {
    broadcastToChessTabs({ type: 'ANALYZE_NOW' });
    sendResponse({ success: true });
    return true;
  }
});

chrome.commands?.onCommand?.addListener((command) => {
  if (command === 'toggle-engine') {
    chrome.storage.local.get('settings', (result) => {
      const settings = mergeSettings(result.settings);
      settings.enabled = !settings.enabled;
      chrome.storage.local.set({ settings }, () => {
        updateBadge(settings.enabled);
        broadcastToChessTabs({ type: 'SETTINGS_UPDATED', settings });
      });
    });
  } else if (command === 'analyze-now') {
    broadcastToChessTabs({ type: 'ANALYZE_NOW' });
  }
});
