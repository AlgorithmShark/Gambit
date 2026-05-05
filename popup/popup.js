/* ============================================
   DeepGambit — Popup Settings Logic
   ============================================ */

(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  let settings = {};

  // ─── Load Settings ───
  function loadSettings() {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (res) => {
      if (chrome.runtime.lastError) {
        updateStatusBar(false);
        return;
      }
      settings = res || {};
      applyToUI();
      updateStatusBar(true);
    });
  }

  // ─── Apply Settings to UI ───
  function applyToUI() {
    // Power button
    $('#power-btn').classList.toggle('active', settings.enabled);

    // Difficulty
    $$('.diff-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.level === settings.difficulty);
    });
    $('#custom-settings').classList.toggle('hidden', settings.difficulty !== 'custom');

    // Custom sliders
    if (settings.customDepth) {
      $('#custom-depth').value = settings.customDepth;
      $('#depth-val').textContent = settings.customDepth;
    }
    if (settings.customSkill !== undefined) {
      $('#custom-skill').value = settings.customSkill;
      $('#skill-val').textContent = settings.customSkill;
    }

    // Play mode
    $$('.mode-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === settings.playMode);
    });

    // Human simulation
    $('#human-toggle').checked = settings.humanLike !== false;
    $('#delay-settings').classList.toggle('hidden', !settings.humanLike);

    if (settings.humanDelayMin) {
      $('#delay-min').value = settings.humanDelayMin;
      $('#delay-min-val').textContent = (settings.humanDelayMin / 1000).toFixed(1) + 's';
    }
    if (settings.humanDelayMax) {
      $('#delay-max').value = settings.humanDelayMax;
      $('#delay-max-val').textContent = (settings.humanDelayMax / 1000).toFixed(1) + 's';
    }

    // Arrows
    $('#arrows-toggle').checked = settings.showArrows !== false;

    // MultiPV
    if (settings.multiPV) {
      $('#multipv-slider').value = settings.multiPV;
      $('#multipv-val').textContent = settings.multiPV;
    }
  }

  // ─── Save Settings ───
  function save() {
    chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings });
  }

  // Debounced save for slider drags (prevents excessive writes)
  let saveTimer = null;
  function debouncedSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 300);
  }

  // ─── Status Bar ───
  function updateStatusBar(connected) {
    const bar = $('#status-bar');
    const text = $('#status-text');
    if (connected) {
      bar.classList.add('active');
      text.textContent = settings.enabled ? 'Engine Active' : 'Engine Ready — Click power to start';
    } else {
      bar.classList.remove('active');
      text.textContent = 'Open chess.com to connect';
    }
  }

  // ─── Event Listeners ───

  // Power button
  $('#power-btn').addEventListener('click', () => {
    settings.enabled = !settings.enabled;
    $('#power-btn').classList.toggle('active', settings.enabled);
    save();
    updateStatusBar(true);
  });

  // Difficulty buttons
  $$('.diff-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.difficulty = btn.dataset.level;
      $$('.diff-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      $('#custom-settings').classList.toggle('hidden', settings.difficulty !== 'custom');
      save();
    });
  });

  // Custom depth slider
  $('#custom-depth').addEventListener('input', (e) => {
    settings.customDepth = parseInt(e.target.value);
    $('#depth-val').textContent = settings.customDepth;
    debouncedSave();
  });

  // Custom skill slider
  $('#custom-skill').addEventListener('input', (e) => {
    settings.customSkill = parseInt(e.target.value);
    $('#skill-val').textContent = settings.customSkill;
    debouncedSave();
  });

  // Play mode buttons
  $$('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      settings.playMode = btn.dataset.mode;
      $$('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      save();
    });
  });

  // Human toggle
  $('#human-toggle').addEventListener('change', (e) => {
    settings.humanLike = e.target.checked;
    $('#delay-settings').classList.toggle('hidden', !settings.humanLike);
    save();
  });

  // Delay sliders
  $('#delay-min').addEventListener('input', (e) => {
    settings.humanDelayMin = parseInt(e.target.value);
    $('#delay-min-val').textContent = (settings.humanDelayMin / 1000).toFixed(1) + 's';
    if (settings.humanDelayMax < settings.humanDelayMin) {
      settings.humanDelayMax = settings.humanDelayMin;
      $('#delay-max').value = settings.humanDelayMax;
      $('#delay-max-val').textContent = (settings.humanDelayMax / 1000).toFixed(1) + 's';
    }
    debouncedSave();
  });

  $('#delay-max').addEventListener('input', (e) => {
    settings.humanDelayMax = parseInt(e.target.value);
    $('#delay-max-val').textContent = (settings.humanDelayMax / 1000).toFixed(1) + 's';
    if (settings.humanDelayMin > settings.humanDelayMax) {
      settings.humanDelayMin = settings.humanDelayMax;
      $('#delay-min').value = settings.humanDelayMin;
      $('#delay-min-val').textContent = (settings.humanDelayMin / 1000).toFixed(1) + 's';
    }
    debouncedSave();
  });

  // Arrows toggle
  $('#arrows-toggle').addEventListener('change', (e) => {
    settings.showArrows = e.target.checked;
    save();
  });

  // MultiPV slider
  $('#multipv-slider').addEventListener('input', (e) => {
    settings.multiPV = parseInt(e.target.value);
    $('#multipv-val').textContent = settings.multiPV;
    debouncedSave();
  });

  // ─── Init ───
  loadSettings();
})();
