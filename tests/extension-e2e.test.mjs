import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const bgSrc = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const offscreenSrc = fs.readFileSync(path.join(ROOT, 'offscreen/offscreen.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(ROOT, 'lib/chess-core.js'), 'utf8');
const contentSrc = fs.readFileSync(path.join(ROOT, 'content/content.js'), 'utf8');

function createPortPair(name) {
  const a = { msg: [], disc: [] };
  const b = { msg: [], disc: [] };
  const portA = {
    name,
    postMessage: (m) => queueMicrotask(() => b.msg.forEach(fn => fn(structuredClone(m)))),
    disconnect: () => queueMicrotask(() => b.disc.forEach(fn => fn())),
    onMessage: { addListener: (fn) => a.msg.push(fn) },
    onDisconnect: { addListener: (fn) => a.disc.push(fn) }
  };
  const portB = {
    name,
    postMessage: (m) => queueMicrotask(() => a.msg.forEach(fn => fn(structuredClone(m)))),
    disconnect: () => queueMicrotask(() => a.disc.forEach(fn => fn())),
    onMessage: { addListener: (fn) => b.msg.push(fn) },
    onDisconnect: { addListener: (fn) => b.disc.push(fn) }
  };
  return [portA, portB];
}

class FakeElement {
  constructor(tag, classes = []) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.textContent = '';
    this.title = '';
    this._innerHTML = '';
    this._rect = { left: 0, top: 0, width: 640, height: 640 };
    this.isConnected = true;
    const clsSet = new Set(classes);
    this.classList = {
      add: (...cs) => cs.forEach(c => clsSet.add(c)),
      remove: (...cs) => cs.forEach(c => clsSet.delete(c)),
      contains: (c) => clsSet.has(c),
      toggle: (c, f) => {
        if (f === undefined) { if (clsSet.has(c)) { clsSet.delete(c); return false; } clsSet.add(c); return true; }
        if (f) clsSet.add(c); else clsSet.delete(c);
        return f;
      },
      [Symbol.iterator]: () => clsSet.values()
    };
    Object.defineProperty(this, 'className', {
      get: () => [...clsSet].join(' '),
      set: (v) => { clsSet.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => clsSet.add(c)); }
    });
  }
  set innerHTML(html) {
    this._innerHTML = html;
    this.children = [];
    const regex = /class="([^"]+)"/g;
    let m;
    while ((m = regex.exec(html)) !== null) {
      const ch = new FakeElement('div', m[1].split(/\s+/));
      ch.parentElement = this;
      this.children.push(ch);
    }
  }
  get innerHTML() { return this._innerHTML; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  appendChild(el) { el.parentElement = this; this.children.push(el); return el; }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(c => c !== this);
      this.parentElement = null;
    }
  }
  getBoundingClientRect() { return this._rect; }
  addEventListener() {}
  closest() { return null; }
  querySelectorAll(sel) {
    const parts = sel.split(',').map(s => s.trim());
    const out = [];
    const visit = (n) => {
      for (const ch of n.children) {
        if (parts.some(p => p.startsWith('.') ? ch.classList.contains(p.slice(1).split('.')[0].split(':')[0]) : p === ch.tagName.toLowerCase())) {
          out.push(ch);
        }
        visit(ch);
      }
    };
    visit(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function makeBoardFromFen(piecePlacement, flipped = false) {
  const board = new FakeElement('wc-chess-board', flipped ? ['flipped'] : []);
  const map = { P: 'wp', N: 'wn', B: 'wb', R: 'wr', Q: 'wq', K: 'wk', p: 'bp', n: 'bn', b: 'bb', r: 'br', q: 'bq', k: 'bk' };
  piecePlacement.split('/').forEach((row, rIdx) => {
    let fIdx = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) fIdx += parseInt(ch, 10);
      else {
        const rank = 8 - rIdx;
        const file = fIdx + 1;
        const el = new FakeElement('div', ['piece', map[ch], `square-${file}${rank}`]);
        el._rect = {
          left: (flipped ? (8 - file) : (file - 1)) * 80,
          top: (flipped ? (rank - 1) : (8 - rank)) * 80,
          width: 80,
          height: 80
        };
        board.appendChild(el);
        fIdx++;
      }
    }
  });
  return board;
}

async function waitUntil(cond, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await new Promise(r => setTimeout(r, 60));
  }
  throw new Error('Timed out waiting for condition');
}

function bootHarness({ crossOriginIsolated = true, initialSettings = {} }) {
  let offscreenCreated = false;
  let bgOnConnect = null;
  let bgOnMessage = null;
  let storedSettings = {
    enabled: true,
    difficulty: 'intermediate',
    engineType: 'auto',
    threads: 2,
    hashSize: 32,
    playMode: 'hint',
    showArrows: true,
    showMultiArrows: true,
    showEvalBar: true,
    showMoveQuality: true,
    liveAnalysis: true,
    multiPV: 2,
    ...initialSettings
  };

  const activeChildren = [];
  const activeTimers = new Set();
  const activeIntervals = new Set();
  const allWorkerCmds = [];
  let bootOffscreen = null;

  const trackedSetTimeout = (fn, ms) => {
    const id = setTimeout(() => { activeTimers.delete(id); fn(); }, ms);
    activeTimers.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => { activeTimers.delete(id); clearTimeout(id); };
  const trackedSetInterval = (fn, ms) => {
    const id = setInterval(fn, ms);
    activeIntervals.add(id);
    return id;
  };
  const trackedClearInterval = (id) => { activeIntervals.delete(id); clearInterval(id); };

  class RealStockfishWorker {
    constructor(url) {
      this.onmessage = null;
      this.onerror = null;
      const cleanUrl = url.split('#')[0];
      const relPath = cleanUrl.replace('chrome-extension://test/', '');
      const diskPath = path.join(ROOT, relPath);
      this._child = spawn(process.execPath, [diskPath], { stdio: ['pipe', 'pipe', 'pipe'] });
      activeChildren.push(this._child);
      let buf = '';
      this._child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (line) this.onmessage?.({ data: line });
        }
      });
    }
    postMessage(cmd) {
      allWorkerCmds.push(cmd);
      if (!this._child.killed && this._child.stdin.writable) {
        this._child.stdin.write(cmd + '\n');
      }
    }
    terminate() {
      try { this._child.kill(); } catch (_) {}
    }
  }

  vm.runInNewContext(bgSrc, {
    chrome: {
      runtime: {
        getURL: (p) => `chrome-extension://test/${p}`,
        onConnect: { addListener: (fn) => { bgOnConnect = fn; } },
        onMessage: { addListener: (fn) => { bgOnMessage = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        getContexts: async () => offscreenCreated ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []
      },
      offscreen: {
        createDocument: async () => {
          offscreenCreated = true;
          bootOffscreen?.();
        }
      },
      storage: {
        local: {
          get: (_k, cb) => cb({ settings: storedSettings }),
          set: (obj, cb) => { storedSettings = obj.settings; cb?.(); }
        }
      },
      action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, setBadgeTextColor: () => {} },
      tabs: { query: (_q, cb) => cb([]), sendMessage: async () => {} },
      commands: { onCommand: { addListener: () => {} } }
    },
    console, Map, Set, String, Boolean, Object, Array
  });

  bootOffscreen = () => {
    vm.runInNewContext(offscreenSrc, {
      window: { crossOriginIsolated },
      SharedArrayBuffer: crossOriginIsolated ? SharedArrayBuffer : undefined,
      WebAssembly,
      navigator: { hardwareConcurrency: 4 },
      Worker: RealStockfishWorker,
      chrome: {
        runtime: {
          getURL: (p) => `chrome-extension://test/${p}`,
          connect: ({ name }) => {
            const [c, s] = createPortPair(name);
            bgOnConnect(s);
            return c;
          }
        }
      },
      console,
      setTimeout: trackedSetTimeout,
      clearTimeout: trackedClearTimeout,
      encodeURIComponent, Math, Boolean, String
    });
  };

  let currentBoard = makeBoardFromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR', false);
  const body = new FakeElement('body');
  body.appendChild(currentBoard);

  let contentMsgListener = null;
  let lastMutationCb = null;
  let copiedText = '';

  const contentGlobal = {
    window: null,
    navigator: { clipboard: { writeText: (t) => { copiedText = t; } } },
    document: {
      readyState: 'complete',
      body,
      createElement: (t) => new FakeElement(t),
      createElementNS: (_ns, t) => new FakeElement(t),
      querySelector: (s) => s === 'wc-chess-board' ? currentBoard : body.querySelector(s),
      querySelectorAll: (s) => body.querySelectorAll(s),
      elementFromPoint: () => currentBoard,
      addEventListener: () => {}
    },
    chrome: {
      runtime: {
        connect: ({ name }) => {
          const [c, s] = createPortPair(name);
          bgOnConnect(s);
          return c;
        },
        sendMessage: (msg, cb) => bgOnMessage(msg, {}, cb),
        onMessage: { addListener: (fn) => { contentMsgListener = fn; } },
        lastError: null
      }
    },
    MutationObserver: class {
      constructor(cb) { lastMutationCb = cb; }
      observe() {}
      disconnect() {}
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    console,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    Math, Date, Set, Map, JSON, Array, Object, String, Number, Boolean, parseInt, isNaN
  };
  contentGlobal.window = contentGlobal;
  contentGlobal.window.addEventListener = () => {};
  contentGlobal.window.innerWidth = 1280;
  contentGlobal.window.innerHeight = 800;

  const ctx = vm.createContext(contentGlobal);
  vm.runInContext(coreSrc, ctx);
  vm.runInContext(contentSrc, ctx);

  function getStatus() {
    let s = null;
    contentMsgListener({ type: 'GET_STATUS' }, {}, (r) => { s = r; });
    return s;
  }

  function setBoard(fen, flipped = false, stripFlippedClass = false) {
    currentBoard.isConnected = false;
    body.children = body.children.filter(c => c !== currentBoard);
    currentBoard = makeBoardFromFen(fen, flipped);
    if (stripFlippedClass) currentBoard.classList.remove('flipped');
    body.appendChild(currentBoard);
    return currentBoard;
  }

  function cleanup() {
    contentMsgListener({ type: 'SETTINGS_UPDATED', settings: { enabled: false } }, {}, () => {});
    for (const id of activeTimers) clearTimeout(id);
    for (const id of activeIntervals) clearInterval(id);
    activeTimers.clear();
    activeIntervals.clear();
    for (const ch of activeChildren) {
      try { ch.kill(); } catch (_) {}
    }
  }

  return {
    body,
    getStatus,
    setBoard,
    getBoard: () => currentBoard,
    sendToContent: (msg, cb = () => {}) => contentMsgListener(msg, {}, cb),
    triggerMutation: (m) => lastMutationCb?.(m),
    getCopiedText: () => copiedText,
    allWorkerCmds,
    storedSettings,
    cleanup
  };
}

describe('DeepGambit End-to-End Extension Pipeline', () => {
  it('runs Stockfish 19 MT via offscreen relay, detects Sicilian opening, copies FEN, and hot-swaps engine', async () => {
    const h = bootHarness({ crossOriginIsolated: true });
    try {
      await waitUntil(() => {
        const s = h.getStatus();
        return s?.engineReady && s?.statusText === 'Hint ready';
      });

      const s1 = h.getStatus();
      assert.equal(s1.engineInfo.engineId, 'sf19-mt');
      assert.equal(s1.engineInfo.threads, 2);
      assert.ok(s1.engineInfo.idName.includes('Stockfish 19'));
      assert.ok(h.getBoard().querySelector('.deepgambit-arrow-layer'), 'Arrows rendered on board');

      // Advance to 1. e4 c5 (Sicilian Defense)
      h.setBoard('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');
      h.sendToContent({ type: 'ANALYZE_NOW' });
      await new Promise(r => setTimeout(r, 80));

      h.setBoard('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR');
      h.sendToContent({ type: 'ANALYZE_NOW' });
      await waitUntil(() => {
        const s = h.getStatus();
        return s?.opening?.eco === 'B20' && s?.statusText === 'Hint ready';
      });

      const s2 = h.getStatus();
      assert.equal(s2.opening.name, 'Sicilian Defense');
      assert.equal(s2.material.label, 'Even');

      // Copy FEN via popup message
      let copyRes = null;
      h.sendToContent({ type: 'COPY_FEN' }, (r) => { copyRes = r; });
      assert.equal(copyRes.ok, true);
      assert.ok(copyRes.fen.startsWith('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR'));
      assert.equal(h.getCopiedText(), copyRes.fen);

      // Hot-swap to Single-Threaded WASM + Custom mode
      h.sendToContent({
        type: 'SETTINGS_UPDATED',
        settings: { ...h.storedSettings, engineType: 'sf19-st', difficulty: 'custom', customDepth: 6, customSkill: 14 }
      });
      await waitUntil(() => {
        const s = h.getStatus();
        return s?.engineReady && s?.engineInfo?.engineId === 'sf19-st' && s?.statusText === 'Hint ready';
      });
      assert.ok(h.allWorkerCmds.includes('setoption name UCI_LimitStrength value false'));
      assert.ok(h.allWorkerCmds.includes('setoption name Skill Level value 14'));
    } finally {
      h.cleanup();
    }
  });

  it('auto-falls back to sf19-st when crossOriginIsolated is unavailable and detects Black endgame orientation', async () => {
    const h = bootHarness({ crossOriginIsolated: false });
    try {
      await waitUntil(() => {
        const s = h.getStatus();
        return s?.engineReady && s?.statusText === 'Hint ready';
      });
      assert.equal(h.getStatus().engineInfo.engineId, 'sf19-st', 'Must auto-downgrade to sf19-st without COI');

      // Black endgame with empty ranks 1 and 8 and no .flipped class
      h.setBoard('8/4k3/8/8/8/8/4K3/8', true, true);
      h.triggerMutation([{ type: 'childList', addedNodes: [new FakeElement('div', ['piece'])], removedNodes: [] }]);
      await new Promise(r => setTimeout(r, 280));
      assert.equal(h.getStatus().playerColor, 'b', 'Must detect Black orientation from piece Y positions');

      // Self overlay mutation must be ignored
      const cmdsBefore = h.allWorkerCmds.length;
      h.triggerMutation([{
        type: 'childList',
        addedNodes: [new FakeElement('div', ['deepgambit-highlight'])],
        removedNodes: [new FakeElement('svg', ['deepgambit-arrow-layer'])]
      }]);
      await new Promise(r => setTimeout(r, 280));
      assert.equal(h.allWorkerCmds.length, cmdsBefore, 'Must ignore own overlay DOM mutations');
    } finally {
      h.cleanup();
    }
  });
});
