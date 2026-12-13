/* ============================================
   DeepGambit v2.1 — Offscreen Stockfish 19 Host
   Runs Stockfish 19 NNUE WASM (Multi-Thread / Single-Thread)
   or ASM.js inside the extension's cross-origin isolated
   context, completely immune to chess.com CSP restrictions.
   ============================================ */

(function () {
  'use strict';

  const ENGINES = {
    'sf19-mt': {
      id: 'sf19-mt',
      label: 'Stockfish 19 NNUE (Multi-Thread)',
      shortLabel: 'SF19 MT',
      script: 'engine/stockfish-19-lite.js',
      wasm: 'engine/stockfish-19-lite.wasm',
      multiThread: true,
      fallback: 'sf19-st'
    },
    'sf19-st': {
      id: 'sf19-st',
      label: 'Stockfish 19 NNUE (Single-Thread)',
      shortLabel: 'SF19 WASM',
      script: 'engine/stockfish-19-lite-single.js',
      wasm: 'engine/stockfish-19-lite-single.wasm',
      multiThread: false,
      fallback: 'sf19-asm'
    },
    'sf19-asm': {
      id: 'sf19-asm',
      label: 'Stockfish 19 Lite (Pure JS)',
      shortLabel: 'SF19 ASM',
      script: 'engine/stockfish-19-asm.js',
      wasm: null,
      multiThread: false,
      fallback: null
    }
  };

  const MAX_CORES = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 2));
  const BOOT_TIMEOUT_MS = 12000;

  let bgPort = null;
  let worker = null;
  let activeEngine = null;
  let activeIdName = '';
  let engineReady = false;
  let booting = false;
  let bootTimer = null;
  let activeOwnerPortId = null;

  let configuredThreads = Math.min(4, MAX_CORES);
  let configuredHash = 32;
  let lastAppliedThreads = null;
  let lastAppliedHash = null;

  function canUseMultiThread() {
    return Boolean(
      typeof window !== 'undefined' &&
      window.crossOriginIsolated &&
      typeof SharedArrayBuffer !== 'undefined' &&
      typeof WebAssembly !== 'undefined'
    );
  }

  function canUseWasm() {
    return typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';
  }

  function resolveEngineId(requested) {
    if (!requested || requested === 'auto') {
      if (canUseMultiThread()) return 'sf19-mt';
      if (canUseWasm()) return 'sf19-st';
      return 'sf19-asm';
    }
    if (requested === 'sf19-mt' && !canUseMultiThread()) {
      return canUseWasm() ? 'sf19-st' : 'sf19-asm';
    }
    if (requested === 'sf19-st' && !canUseWasm()) {
      return 'sf19-asm';
    }
    return ENGINES[requested] ? requested : 'sf19-st';
  }

  function sendToBg(payload) {
    if (!bgPort) return;
    try {
      bgPort.postMessage(payload);
    } catch (err) {
      console.warn('[DeepGambit Offscreen] Failed to post to background:', err);
    }
  }

  function clearBootTimer() {
    if (bootTimer) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
  }

  function terminateWorker() {
    clearBootTimer();
    if (worker) {
      try { worker.terminate(); } catch (_) {}
      worker = null;
    }
    engineReady = false;
    booting = false;
    lastAppliedThreads = null;
    lastAppliedHash = null;
  }

  function applyCoreOptions() {
    if (!worker || !activeEngine) return;
    const targetThreads = activeEngine.multiThread
      ? Math.max(1, Math.min(MAX_CORES, configuredThreads))
      : 1;
    const targetHash = Math.max(16, Math.min(256, configuredHash));

    if (activeEngine.multiThread && lastAppliedThreads !== targetThreads) {
      worker.postMessage(`setoption name Threads value ${targetThreads}`);
      lastAppliedThreads = targetThreads;
    } else if (!activeEngine.multiThread) {
      lastAppliedThreads = 1;
    }

    if (lastAppliedHash !== targetHash) {
      worker.postMessage(`setoption name Hash value ${targetHash}`);
      lastAppliedHash = targetHash;
    }
  }

  function emitReady(portId) {
    if (!activeEngine) return;
    const effectiveThreads = activeEngine.multiThread ? (lastAppliedThreads || configuredThreads) : 1;
    sendToBg({
      type: 'ENGINE_READY',
      portId: portId || activeOwnerPortId,
      engineId: activeEngine.id,
      label: activeEngine.label,
      shortLabel: activeEngine.multiThread
        ? `${activeEngine.shortLabel} ${effectiveThreads}T`
        : activeEngine.shortLabel,
      idName: activeIdName || activeEngine.label,
      threads: effectiveThreads,
      hash: lastAppliedHash || configuredHash,
      multiThread: activeEngine.multiThread,
      crossOriginIsolated: Boolean(window.crossOriginIsolated),
      maxThreads: MAX_CORES
    });
  }

  function spawnEngine(engineId, portId) {
    const def = ENGINES[engineId];
    if (!def) return;

    terminateWorker();
    activeEngine = def;
    activeIdName = '';
    activeOwnerPortId = portId || activeOwnerPortId;
    booting = true;

    const scriptUrl = chrome.runtime.getURL(def.script);
    const workerUrl = def.wasm
      ? `${scriptUrl}#${encodeURIComponent(chrome.runtime.getURL(def.wasm))}`
      : scriptUrl;

    console.log(`[DeepGambit Offscreen] Booting ${def.label} (COI=${window.crossOriginIsolated})`);

    try {
      worker = new Worker(workerUrl);
    } catch (err) {
      console.error(`[DeepGambit Offscreen] Worker spawn failed for ${def.id}:`, err);
      fallbackOrFail(def, portId, err.message);
      return;
    }

    bootTimer = setTimeout(() => {
      if (booting && !engineReady) {
        console.warn(`[DeepGambit Offscreen] ${def.id} boot timed out`);
        fallbackOrFail(def, portId, 'Boot timeout');
      }
    }, BOOT_TIMEOUT_MS);

    worker.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : (e.data?.data || '');
      if (!line) return;

      if (line.startsWith('id name ')) {
        activeIdName = line.slice(8).trim();
      }

      if (line === 'uciok') {
        applyCoreOptions();
        worker?.postMessage('isready');
        return;
      }

      if (line === 'readyok') {
        clearBootTimer();
        booting = false;
        engineReady = true;
        emitReady(activeOwnerPortId);
        sendToBg({ type: 'UCI_LINE', portId: activeOwnerPortId, line });
        return;
      }

      sendToBg({ type: 'UCI_LINE', portId: activeOwnerPortId, line });
    };

    worker.onerror = (err) => {
      const msg = err?.message || 'Worker runtime error';
      console.error(`[DeepGambit Offscreen] ${def.id} error:`, msg);
      if (booting || !engineReady) {
        fallbackOrFail(def, portId, msg);
      } else {
        sendToBg({ type: 'ENGINE_ERROR', portId: activeOwnerPortId, error: msg });
      }
    };

    worker.postMessage('uci');
  }

  function fallbackOrFail(failedDef, portId, reason) {
    clearBootTimer();
    if (failedDef.fallback) {
      console.warn(`[DeepGambit Offscreen] Falling back from ${failedDef.id} to ${failedDef.fallback} (${reason})`);
      spawnEngine(failedDef.fallback, portId);
    } else {
      terminateWorker();
      sendToBg({ type: 'ENGINE_ERROR', portId, error: reason || 'All engines failed' });
    }
  }

  function handleMessage(msg) {
    if (!msg || !msg.type) return;

    if (msg.type === 'ENGINE_INIT') {
      activeOwnerPortId = msg.portId;
      if (typeof msg.threads === 'number') configuredThreads = Math.max(1, Math.min(MAX_CORES, msg.threads));
      if (typeof msg.hash === 'number') configuredHash = Math.max(16, Math.min(256, msg.hash));

      const targetId = resolveEngineId(msg.engineId);

      // Reuse already-running matching engine if healthy and not forced to restart
      if (!msg.forceRestart && worker && engineReady && activeEngine?.id === targetId) {
        applyCoreOptions();
        worker.postMessage('isready');
        return;
      }

      spawnEngine(targetId, msg.portId);
      return;
    }

    if (msg.type === 'ENGINE_CMD') {
      activeOwnerPortId = msg.portId;
      if (!worker) return;
      worker.postMessage(msg.cmd);
      return;
    }

    if (msg.type === 'ENGINE_OPTIONS') {
      activeOwnerPortId = msg.portId;
      if (typeof msg.threads === 'number') configuredThreads = Math.max(1, Math.min(MAX_CORES, msg.threads));
      if (typeof msg.hash === 'number') configuredHash = Math.max(16, Math.min(256, msg.hash));
      if (worker && engineReady) {
        applyCoreOptions();
        worker.postMessage('isready');
      }
      return;
    }

    if (msg.type === 'PORT_DISCONNECTED') {
      if (msg.portId === activeOwnerPortId && worker && engineReady) {
        worker.postMessage('stop');
      }
      return;
    }

    if (msg.type === 'GET_CAPABILITIES') {
      sendToBg({
        type: 'CAPABILITIES',
        portId: msg.portId,
        crossOriginIsolated: Boolean(window.crossOriginIsolated),
        multiThreadSupported: canUseMultiThread(),
        wasmSupported: canUseWasm(),
        maxThreads: MAX_CORES,
        activeEngine: activeEngine?.id || null,
        idName: activeIdName || null
      });
    }
  }

  function connectBackground() {
    try {
      bgPort = chrome.runtime.connect({ name: 'deepgambit-offscreen' });
    } catch (err) {
      console.error('[DeepGambit Offscreen] Failed to connect to background:', err);
      setTimeout(connectBackground, 1000);
      return;
    }

    bgPort.onMessage.addListener(handleMessage);
    bgPort.onDisconnect.addListener(() => {
      bgPort = null;
      setTimeout(connectBackground, 300);
    });
  }

  connectBackground();
})();
