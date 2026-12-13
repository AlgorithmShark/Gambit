/* ============================================
   DeepGambit v2.2 — Popup Controller
   Tabbed settings, live chess.com telemetry,
   Stockfish 19 controls, and one-click FEN copy.
   ============================================ */

(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  let settings = {};
  let activeChessTabId = null;
  let tabConnected = false;
  let lastTabStatus = null;

  // ─── Tabs ───
  function initTabs() {
    $$('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        $$('.tab-btn').forEach(b => {
          const isActive = b.dataset.tab === target;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-selected', String(isActive));
        });
        $('#tab-play').classList.toggle('hidden', target !== 'play');
        $('#tab-engine').classList.toggle('hidden', target !== 'engine');
      });
    });
  }

  // ─── Load Settings & Probe Active Tab ───
  function loadSettings() {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (res) => {
      if (chrome.runtime.lastError) {
        renderStatusDisconnected('Background service unavailable');
        return;
      }
      settings = res || {};
      applyToUI();
      probeActiveTab();
    });
  }

  function probeActiveTab() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs?.[0];
      const url = tab?.url || '';
      const isChess = /^https?:\/\/([^/]+\.)?chess\.com(\/|$)/i.test(url);

      if (!tab || !isChess) {
        activeChessTabId = null;
        tabConnected = false;
        renderStatusDisconnected('Open chess.com to connect');
        return;
      }

      activeChessTabId = tab.id;
      chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' }, (status) => {
        if (chrome.runtime.lastError || !status?.connected) {
          tabConnected = false;
          renderStatusDisconnected('Reload chess.com tab to connect', true);
          return;
        }
        tabConnected = true;
        lastTabStatus = status;
        renderStatusConnected(status);
      });
    });
  }

  function renderStatusDisconnected(message, isReloadHint = false) {
    const card = $('#status-bar');
    const text = $('#status-text');
    const evalEl = $('#status-eval');
    const barWrap = $('#eval-bar-wrap');
    const meta = $('#status-meta');
    const actionBtn = $('#status-action-btn');
    const fenBtn = $('#copy-fen-btn');

    card.classList.remove('active', 'connected');
    text.textContent = message;
    evalEl.classList.add('hidden');
    barWrap.classList.add('hidden');
    meta.classList.add('hidden');
    fenBtn.classList.add('hidden');

    actionBtn.classList.remove('hidden');
    if (isReloadHint && activeChessTabId !== null) {
      actionBtn.textContent = 'Reload tab';
      actionBtn.dataset.action = 'reload';
    } else {
      actionBtn.textContent = 'Open chess.com';
      actionBtn.dataset.action = 'open';
    }
  }

  function renderStatusConnected(status) {
    const card = $('#status-bar');
    const text = $('#status-text');
    const evalEl = $('#status-eval');
    const barWrap = $('#eval-bar-wrap');
    const barFill = $('#mini-eval-fill');
    const meta = $('#status-meta');
    const actionBtn = $('#status-action-btn');
    const fenBtn = $('#copy-fen-btn');

    card.classList.add('connected');
    card.classList.toggle('active', Boolean(settings.enabled));

    if (!settings.enabled) {
      text.textContent = 'Connected · Engine off';
    } else if (!status.engineReady) {
      text.textContent = 'Loading Stockfish 19…';
    } else if (!status.hasBoard) {
      text.textContent = 'Connected · Waiting for board';
    } else {
      const sideLabel = status.playerColor === 'b' ? 'Black' : 'White';
      text.textContent = `${status.statusText || 'Watching'} · ${sideLabel}`;
    }

    if (status.hasBoard && settings.enabled) {
      evalEl.textContent = status.depth > 0 ? `${status.evalText} (D${status.depth})` : status.evalText;
      evalEl.classList.remove('hidden');
      barWrap.classList.remove('hidden');
      barFill.style.width = `${typeof status.whitePct === 'number' ? status.whitePct : 50}%`;
    } else {
      evalEl.classList.add('hidden');
      barWrap.classList.add('hidden');
    }

    const metaParts = [];
    if (status.engineInfo?.shortLabel) metaParts.push(status.engineInfo.shortLabel);
    if (status.opening?.name) metaParts.push(`${status.opening.eco} ${status.opening.name}`);
    if (status.hasBoard && status.material?.label) metaParts.push(status.material.label);

    if (metaParts.length > 0) {
      meta.textContent = metaParts.join(' · ');
      meta.classList.remove('hidden');
    } else {
      meta.classList.add('hidden');
    }

    actionBtn.textContent = 'Analyze';
    actionBtn.dataset.action = 'analyze';
    actionBtn.classList.toggle('hidden', !status.hasBoard);
    fenBtn.classList.toggle('hidden', !status.hasBoard);
  }

  // ─── Apply Settings to UI ───
  function applyToUI() {
    $('#power-btn').classList.toggle('active', Boolean(settings.enabled));

    $$('.diff-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.level === settings.difficulty);
    });
    $('#custom-settings').classList.toggle('hidden', settings.difficulty !== 'custom');

    const depth = settings.customDepth ?? 14;
    $('#custom-depth').value = depth;
    $('#depth-val').textContent = depth;

    const skill = settings.customSkill ?? 10;
    $('#custom-skill').value = skill;
    $('#skill-val').textContent = skill;

    const engineType = settings.engineType || 'auto';
    $('#engine-type').value = engineType;

    const maxCores = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    const threadsSlider = $('#threads-slider');
    threadsSlider.max = String(maxCores);
    const threads = Math.min(maxCores, settings.threads ?? Math.min(4, maxCores));
    threadsSlider.value = threads;
    $('#threads-val').textContent = threads;
    $('#threads-group').classList.toggle('hidden', engineType === 'sf19-st' || engineType === 'sf19-asm');

    const hashSize = settings.hashSize ?? 32;
    $$('.hash-btn').forEach(btn => {
      btn.classList.toggle('active', parseInt(btn.dataset.hash, 10) === hashSize);
    });

    $$('.mode-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === settings.playMode);
    });

    const humanOn = settings.humanLike !== false;
    $('#human-toggle').checked = humanOn;
    $('#delay-settings').classList.toggle('hidden', !humanOn);

    const minDelay = settings.humanDelayMin ?? 1000;
    $('#delay-min').value = minDelay;
    $('#delay-min-val').textContent = (minDelay / 1000).toFixed(1) + 's';

    const maxDelay = settings.humanDelayMax ?? 4500;
    $('#delay-max').value = maxDelay;
    $('#delay-max-val').textContent = (maxDelay / 1000).toFixed(1) + 's';

    $('#arrows-toggle').checked = settings.showArrows !== false;
    $('#multi-arrows-toggle').checked = settings.showMultiArrows !== false;
    $('#live-analysis-toggle').checked = settings.liveAnalysis !== false;
    $('#eval-bar-toggle').checked = settings.showEvalBar !== false;
    $('#move-quality-toggle').checked = settings.showMoveQuality !== false;

    const multiPV = settings.multiPV ?? 3;
    $('#multipv-slider').value = multiPV;
    $('#multipv-val').textContent = multiPV;
  }

  // ─── Save Settings ───
  function save() {
    chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings }, () => {
      if (tabConnected && lastTabStatus) {
        renderStatusConnected(lastTabStatus);
      }
    });
  }

  let saveTimer = null;
  function debouncedSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 220);
  }

  // ─── Event Listeners ───
  $('#power-btn').addEventListener('click', () => {
    settings.enabled = !settings.enabled;
    $('#power-btn').classList.toggle('active', settings.enabled);
    save();
    setTimeout(probeActiveTab, 250);
  });

  $('#status-action-btn').addEventListener('click', (e) => {
    const action = e.currentTarget.dataset.action;
    if (action === 'open') {
      chrome.tabs.create({ url: 'https://www.chess.com/play' });
    } else if (action === 'reload' && activeChessTabId !== null) {
      chrome.tabs.reload(activeChessTabId);
      window.close();
    } else if (action === 'analyze') {
      settings.enabled = true;
      $('#power-btn').classList.add('active');
      chrome.runtime.sendMessage({ type: 'ANALYZE_NOW' });
      setTimeout(probeActiveTab, 350);
    }
  });

  $('#copy-fen-btn').addEventListener('click', () => {
    if (activeChessTabId === null) return;
    const btn = $('#copy-fen-btn');
    chrome.tabs.sendMessage(activeChessTabId, { type: 'COPY_FEN' }, (res) => {
      if (chrome.runtime.lastError || !res?.fen) return;
      try { navigator.clipboard?.writeText(res.fen); } catch (_) {}
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy FEN'; }, 1400);
    });
  });

  $$('.diff-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.difficulty = btn.dataset.level;
      $$('.diff-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      $('#custom-settings').classList.toggle('hidden', settings.difficulty !== 'custom');
      save();
    });
  });

  $('#custom-depth').addEventListener('input', (e) => {
    settings.customDepth = parseInt(e.target.value, 10);
    $('#depth-val').textContent = settings.customDepth;
    debouncedSave();
  });

  $('#custom-skill').addEventListener('input', (e) => {
    settings.customSkill = parseInt(e.target.value, 10);
    $('#skill-val').textContent = settings.customSkill;
    debouncedSave();
  });

  $('#engine-type').addEventListener('change', (e) => {
    settings.engineType = e.target.value;
    $('#threads-group').classList.toggle(
      'hidden',
      settings.engineType === 'sf19-st' || settings.engineType === 'sf19-asm'
    );
    save();
    setTimeout(probeActiveTab, 500);
  });

  $('#threads-slider').addEventListener('input', (e) => {
    settings.threads = parseInt(e.target.value, 10);
    $('#threads-val').textContent = settings.threads;
    debouncedSave();
  });

  $$('.hash-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.hashSize = parseInt(btn.dataset.hash, 10);
      $$('.hash-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      save();
    });
  });

  $$('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.playMode = btn.dataset.mode;
      $$('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      save();
    });
  });

  $('#arrows-toggle').addEventListener('change', (e) => {
    settings.showArrows = e.target.checked;
    save();
  });

  $('#multi-arrows-toggle').addEventListener('change', (e) => {
    settings.showMultiArrows = e.target.checked;
    save();
  });

  $('#live-analysis-toggle').addEventListener('change', (e) => {
    settings.liveAnalysis = e.target.checked;
    save();
  });

  $('#eval-bar-toggle').addEventListener('change', (e) => {
    settings.showEvalBar = e.target.checked;
    save();
  });

  $('#move-quality-toggle').addEventListener('change', (e) => {
    settings.showMoveQuality = e.target.checked;
    save();
  });

  $('#multipv-slider').addEventListener('input', (e) => {
    settings.multiPV = parseInt(e.target.value, 10);
    $('#multipv-val').textContent = settings.multiPV;
    debouncedSave();
  });

  $('#human-toggle').addEventListener('change', (e) => {
    settings.humanLike = e.target.checked;
    $('#delay-settings').classList.toggle('hidden', !settings.humanLike);
    save();
  });

  $('#delay-min').addEventListener('input', (e) => {
    settings.humanDelayMin = parseInt(e.target.value, 10);
    $('#delay-min-val').textContent = (settings.humanDelayMin / 1000).toFixed(1) + 's';
    if ((settings.humanDelayMax ?? 4500) < settings.humanDelayMin) {
      settings.humanDelayMax = settings.humanDelayMin;
      $('#delay-max').value = settings.humanDelayMax;
      $('#delay-max-val').textContent = (settings.humanDelayMax / 1000).toFixed(1) + 's';
    }
    debouncedSave();
  });

  $('#delay-max').addEventListener('input', (e) => {
    settings.humanDelayMax = parseInt(e.target.value, 10);
    $('#delay-max-val').textContent = (settings.humanDelayMax / 1000).toFixed(1) + 's';
    if ((settings.humanDelayMin ?? 1000) > settings.humanDelayMax) {
      settings.humanDelayMin = settings.humanDelayMax;
      $('#delay-min').value = settings.humanDelayMin;
      $('#delay-min-val').textContent = (settings.humanDelayMin / 1000).toFixed(1) + 's';
    }
    debouncedSave();
  });

  // ─── Init ───
  initTabs();
  loadSettings();
})();
