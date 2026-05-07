/* ============================================
   DeepGambit — Content Script for chess.com
   Reads board state, communicates with Stockfish,
   highlights best moves or auto-plays them.
   ============================================ */

(function () {
  'use strict';

  // ─── State ───
  let settings = {
    difficulty: 'intermediate',
    customDepth: 10, customSkill: 10,
    playMode: 'hint', humanLike: true,
    humanDelayMin: 1000, humanDelayMax: 5000,
    enabled: false, showArrows: true, autoRun: false,
    multiPV: 3
  };
  let engine = null;
  let engineReady = false;
  let analyzing = false;
  let lastAnalyzedFen = '';
  let lastBoardState = '';
  let cachedSide = 'w';
  let playerColor = 'w';
  let boardObserver = null;
  let navObserverRef = null;
  let statusEl = null;
  let evalBarEl = null;
  let engineTimeout = null;
  let workerBlobUrl = null;
  let cachedBoardEl = null;
  let cachedBoardTs = 0;
  let currentMultiPV = [];
  let currentDepth = 0;

  const ENGINE_TIMEOUT_MS = 15000;
  const BOARD_CACHE_TTL = 2000;

  // ─── Difficulty Presets ───
  const PRESETS = {
    beginner: { depth: 6, skill: 5, moveTime: 500 },
    intermediate: { depth: 10, skill: 10, moveTime: 1000 },
    expert: { depth: 16, skill: 18, moveTime: 1500 },
    extreme: { depth: 24, skill: 20, moveTime: 2500 }
  };

  // ─── Piece Mapping ───
  const PIECE_MAP = {
    'wp': 'P', 'wn': 'N', 'wb': 'B', 'wr': 'R', 'wq': 'Q', 'wk': 'K',
    'bp': 'p', 'bn': 'n', 'bb': 'b', 'br': 'r', 'bq': 'q', 'bk': 'k'
  };

  // ═══════════════════════════════════════════
  //  BOARD READER — Parse chess.com DOM to FEN
  // ═══════════════════════════════════════════

  function getBoardElement() {
    const now = Date.now();
    if (cachedBoardEl && (now - cachedBoardTs) < BOARD_CACHE_TTL && cachedBoardEl.isConnected) {
      return cachedBoardEl;
    }
    cachedBoardEl = document.querySelector('wc-chess-board') ||
      document.querySelector('chess-board') ||
      document.querySelector('.board');
    cachedBoardTs = now;
    return cachedBoardEl;
  }

  function detectPlayerColor() {
    const board = getBoardElement();
    if (!board) return 'w';
    
    // Method 1: Check standard classes and attributes
    if (board.classList.contains('flipped') || board.getAttribute('data-flipped') === 'true') {
      return 'b';
    }
    
    let parent = board.parentElement;
    for (let i = 0; i < 4 && parent; i++) {
      if (parent.classList.contains('flipped')) return 'b';
      parent = parent.parentElement;
    }

    // Method 2: Coordinate check (Visual Y position of Rank 1 vs Rank 8)
    // This perfectly determines physical board orientation.
    let top1 = null;
    let top8 = null;

    for (let i = 1; i <= 8; i++) {
      if (top1 === null) {
        const sq1 = board.querySelector(`.square-${i}1`);
        if (sq1) top1 = sq1.getBoundingClientRect().top;
      }
      if (top8 === null) {
        const sq8 = board.querySelector(`.square-${i}8`);
        if (sq8) top8 = sq8.getBoundingClientRect().top;
      }
    }

    if (top1 !== null && top8 !== null) {
      if (top1 < top8) {
        return 'b'; // Rank 1 is visually ABOVE Rank 8, board is flipped
      } else {
        return 'w';
      }
    }

    return 'w';
  }

  function readBoardPieces() {
    const board = getBoardElement();
    if (!board) return null;

    // 8x8 grid, row 0 = rank 8, row 7 = rank 1
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const pieces = board.querySelectorAll('.piece');

    for (const el of pieces) {
      let pieceCode = null;
      let sq = null;
      for (const cls of el.classList) {
        if (!pieceCode && PIECE_MAP[cls]) {
          pieceCode = PIECE_MAP[cls];
        } else if (!sq && cls.length === 9 && cls.charCodeAt(0) === 115 /* s */ && cls.startsWith('square-')) {
          const f = cls.charCodeAt(7) - 48;
          const r = cls.charCodeAt(8) - 48;
          if (f >= 1 && f <= 8 && r >= 1 && r <= 8) {
            sq = { file: f - 1, rank: r - 1 };
          }
        }
        if (pieceCode && sq) break;
      }
      if (pieceCode && sq) {
        grid[7 - sq.rank][sq.file] = pieceCode;
      }
    }

    return grid;
  }

  function gridToFen(grid) {
    if (!grid) return null;
    const rows = grid.map(row => {
      let fen = '';
      let empty = 0;
      row.forEach(cell => {
        if (!cell) { empty++; }
        else { if (empty) { fen += empty; empty = 0; } fen += cell; }
      });
      if (empty) fen += empty;
      return fen;
    });
    return rows.join('/');
  }

  function guessSideToMove() {
    // 1. Try checking the active clock first (most reliable for live games)
    const bottomClock = document.querySelector('.clock-bottom');
    const topClock = document.querySelector('.clock-top');
    if (bottomClock && topClock) {
      const bActive = bottomClock.classList.contains('clock-player-turn') || bottomClock.classList.contains('clock-active');
      const tActive = topClock.classList.contains('clock-player-turn') || topClock.classList.contains('clock-active');
      if (bActive || tActive) {
        const pColor = detectPlayerColor();
        if (bActive) return pColor;
        if (tActive) return pColor === 'w' ? 'b' : 'w';
      }
    }

    // 2. Count half-moves in the move list
    const halfMoves = document.querySelectorAll(`
      wc-move-list .node:not(.empty),
      vertical-move-list .node:not(.empty),
      .move-list-container .node:not(.empty),
      .move-text-component:not(.empty),
      .move-node:not(.empty),
      wc-move-list [data-ply]
    `);
    
    if (halfMoves.length > 0) {
      let maxPly = -1;
      for (const el of halfMoves) {
        if (el.hasAttribute('data-ply')) {
          const ply = parseInt(el.getAttribute('data-ply'), 10);
          if (!isNaN(ply)) maxPly = Math.max(maxPly, ply);
        }
      }
      if (maxPly > 0) {
        return (maxPly % 2 === 0) ? 'w' : 'b';
      }
      return (halfMoves.length % 2 === 0) ? 'w' : 'b';
    }

    return 'w'; // default, white moves first at the start of the game
  }

  function detectCastlingRights(grid) {
    let c = '';
    if (grid[7][4] === 'K') {
      if (grid[7][7] === 'R') c += 'K';
      if (grid[7][0] === 'R') c += 'Q';
    }
    if (grid[0][4] === 'k') {
      if (grid[0][7] === 'r') c += 'k';
      if (grid[0][0] === 'r') c += 'q';
    }
    return c || '-';
  }

  function getCurrentFen() {
    const grid = readBoardPieces();
    if (!grid) return null;
    const piecePlacement = gridToFen(grid);
    const side = guessSideToMove();
    const castling = detectCastlingRights(grid);
    return `${piecePlacement} ${side} ${castling} - 0 1`;
  }

  // ═══════════════════════════════════════════
  //  STOCKFISH ENGINE BRIDGE
  // ═══════════════════════════════════════════

  function initEngine() {
    try {
      const stockfishUrl = chrome.runtime.getURL('engine/stockfish.js');
      const workerCode = `try { importScripts('${stockfishUrl}'); } catch(e) { console.error('[Worker]', e); }`;
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      workerBlobUrl = URL.createObjectURL(blob);

      engine = new Worker(workerBlobUrl);

      engine.onmessage = function (e) {
        const line = typeof e.data === 'string' ? e.data : e.data?.data || '';
        handleEngineMessage(line);
      };

      engine.onerror = function (err) {
        console.error('[DeepGambit] Engine error:', err.message);
        updateStatus('Engine Error', 'inactive');
      };

      engine.postMessage('uci');
      updateStatus('Loading Engine...', 'thinking');
    } catch (err) {
      console.error('[DeepGambit] Failed to init engine:', err);
      updateStatus('Engine Failed', 'inactive');
    }
  }

  function destroyEngine() {
    clearEngineTimeout();
    if (engine) { engine.terminate(); engine = null; }
    if (workerBlobUrl) { URL.revokeObjectURL(workerBlobUrl); workerBlobUrl = null; }
    engineReady = false;
    analyzing = false;
  }

  function setEngineTimeout() {
    clearEngineTimeout();
    engineTimeout = setTimeout(() => {
      if (analyzing) {
        console.warn('[DeepGambit] Engine timeout — forcing reset');
        analyzing = false;
        if (engine) engine.postMessage('stop');
        updateStatus(settings.enabled ? 'Watching' : 'Idle', 'active');
      }
    }, ENGINE_TIMEOUT_MS);
  }

  function clearEngineTimeout() {
    if (engineTimeout) { clearTimeout(engineTimeout); engineTimeout = null; }
  }

  function handleEngineMessage(line) {
    if (line === 'uciok') {
      engine.postMessage('isready');
    } else if (line === 'readyok') {
      engineReady = true;
      updateStatus('Ready', 'active');
      console.log('[DeepGambit] Stockfish ready');
      if (settings.enabled) startWatching();
    } else if (line.startsWith('info') && line.includes('score')) {
      parseEvaluation(line);
    } else if (line.startsWith('bestmove')) {
      clearEngineTimeout();
      const parts = line.split(' ');
      const bestMove = parts[1];
      if (bestMove && bestMove !== '(none)') {
        onBestMove(bestMove);
      }
      analyzing = false;
      updateStatus(settings.enabled ? 'Watching' : 'Idle', 'active');
    }
  }

  function parseEvaluation(line) {
    const depthMatch = line.match(/depth (\d+)/);
    if (depthMatch) {
      currentDepth = parseInt(depthMatch[1]);
      const depthEl = evalBarEl?.querySelector('.deepgambit-depth');
      if (depthEl) depthEl.textContent = `Depth ${currentDepth}`;
    }

    const pvMatch = line.match(/multipv (\d+)/);
    const pvIndex = pvMatch ? parseInt(pvMatch[1]) - 1 : 0;

    const cpMatch = line.match(/score cp (-?\d+)/);
    const mateMatch = line.match(/score mate (-?\d+)/);
    let evalText = '';
    let evalClass = '';

    if (mateMatch) {
      const m = parseInt(mateMatch[1]);
      evalText = m > 0 ? `M${m}` : `-M${Math.abs(m)}`;
      evalClass = m > 0 ? 'positive' : 'negative';
    } else if (cpMatch) {
      const cp = parseInt(cpMatch[1]) / 100;
      evalText = (cp >= 0 ? '+' : '') + cp.toFixed(1);
      evalClass = cp >= 0 ? 'positive' : 'negative';
    }

    const pvMovesMatch = line.match(/ pv (.+)/);
    const pvMoves = pvMovesMatch ? pvMovesMatch[1].split(' ').slice(0, 5) : [];

    if (evalText) {
      currentMultiPV[pvIndex] = { evalText, evalClass, moves: pvMoves };
    }

    if (evalText && evalBarEl) {
      const primary = currentMultiPV[0];
      if (primary) {
        const ev = evalBarEl.querySelector('.deepgambit-eval-value');
        ev.textContent = primary.evalText;
        ev.className = 'deepgambit-eval-value ' + primary.evalClass;
      }

      const linesEl = evalBarEl.querySelector('.deepgambit-eval-lines');
      if (linesEl) {
        const lines = currentMultiPV.filter(Boolean).slice(0, settings.multiPV || 3);
        linesEl.innerHTML = lines.map(l =>
          `<div class="deepgambit-eval-line"><span class="deepgambit-eval-line-score ${l.evalClass}">${l.evalText}</span><span class="deepgambit-eval-line-moves">${l.moves.join(' ')}</span></div>`
        ).join('');
        if (lines.length > 0) linesEl.classList.add('visible');
      }

      evalBarEl.classList.add('visible');
    }
  }

  function getBookMove(fen) {
    if (settings.difficulty !== 'expert' && settings.difficulty !== 'extreme') return null;
    const parts = fen.split(' ');
    const coreFen = `${parts[0]} ${parts[1]} ${parts[2]}`;
    const book = {
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq": "e2e4",
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq": "c7c5",
      "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq": "g8f6",
      "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": "g1f3",
      "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq": "g1f3"
    };
    return book[coreFen] || null;
  }

  function analyzePosition(fen) {
    if (!engine || !engineReady) return;

    // Stop any in-progress analysis first
    if (analyzing) {
      engine.postMessage('stop');
      clearEngineTimeout();
    }

    analyzing = true;
    currentMultiPV = [];
    currentDepth = 0;
    updateStatus('Thinking...', 'thinking');

    // Fast opening book for expert/extreme
    const bookMove = getBookMove(fen);
    if (bookMove) {
      setTimeout(() => {
        handleEngineMessage(`bestmove ${bookMove}`);
      }, 200 + Math.random() * 300);
      return;
    }

    const preset = PRESETS[settings.difficulty] || PRESETS.intermediate;
    const depth = settings.difficulty === 'custom' ? settings.customDepth : preset.depth;
    const skill = settings.difficulty === 'custom' ? settings.customSkill : preset.skill;
    const moveTime = settings.difficulty === 'custom' ? 2000 : preset.moveTime;
    const multiPV = Math.max(1, settings.multiPV || 1);

    engine.postMessage(`setoption name Skill Level value ${skill}`);
    engine.postMessage(`setoption name MultiPV value ${multiPV}`);
    engine.postMessage(`position fen ${fen}`);
    engine.postMessage(`go depth ${depth} movetime ${moveTime}`);

    setEngineTimeout();
  }


  // ═══════════════════════════════════════════
  //  MOVE EXECUTION & HIGHLIGHTING
  // ═══════════════════════════════════════════

  function uciToSquares(uci) {
    // e.g., "e2e4" -> { from: {file:4, rank:1}, to: {file:4, rank:3} }
    const files = 'abcdefgh';
    return {
      from: { file: files.indexOf(uci[0]), rank: parseInt(uci[1]) - 1 },
      to: { file: files.indexOf(uci[2]), rank: parseInt(uci[3]) - 1 },
      promotion: uci[4] || null
    };
  }

  function squareToClass(sq) {
    return `square-${sq.file + 1}${sq.rank + 1}`;
  }

  function clearHighlights() {
    document.querySelectorAll('.deepgambit-highlight, .deepgambit-arrow-layer').forEach(el => el.remove());
  }

  function highlightMove(move) {
    clearHighlights();
    const board = getBoardElement();
    if (!board) return;

    const boardRect = board.getBoundingClientRect();
    const sqSize = boardRect.width / 8;
    const isFlipped = playerColor === 'b';

    // Highlight FROM square
    const fromEl = document.createElement('div');
    fromEl.className = 'deepgambit-highlight deepgambit-highlight-from';
    fromEl.style.width = sqSize + 'px';
    fromEl.style.height = sqSize + 'px';
    fromEl.style.left = (isFlipped ? (7 - move.from.file) : move.from.file) * sqSize + 'px';
    fromEl.style.top = (isFlipped ? move.from.rank : (7 - move.from.rank)) * sqSize + 'px';
    board.appendChild(fromEl);

    // Highlight TO square
    const toEl = document.createElement('div');
    toEl.className = 'deepgambit-highlight deepgambit-highlight-to';
    toEl.style.width = sqSize + 'px';
    toEl.style.height = sqSize + 'px';
    toEl.style.left = (isFlipped ? (7 - move.to.file) : move.to.file) * sqSize + 'px';
    toEl.style.top = (isFlipped ? move.to.rank : (7 - move.to.rank)) * sqSize + 'px';
    board.appendChild(toEl);

    // Draw arrow if enabled
    if (settings.showArrows) drawArrow(board, move, sqSize, isFlipped);

    // Update eval bar with move text
    if (evalBarEl) {
      const files = 'abcdefgh';
      const moveText = `${files[move.from.file]}${move.from.rank + 1} → ${files[move.to.file]}${move.to.rank + 1}`;
      evalBarEl.querySelector('.deepgambit-eval-move').textContent = moveText;
    }
  }

  function drawArrow(board, move, sqSize, isFlipped) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('deepgambit-arrow-layer');
    svg.setAttribute('viewBox', `0 0 ${sqSize * 8} ${sqSize * 8}`);

    const x1 = ((isFlipped ? (7 - move.from.file) : move.from.file) + 0.5) * sqSize;
    const y1 = ((isFlipped ? move.from.rank : (7 - move.from.rank)) + 0.5) * sqSize;
    const x2 = ((isFlipped ? (7 - move.to.file) : move.to.file) + 0.5) * sqSize;
    const y2 = ((isFlipped ? move.to.rank : (7 - move.to.rank)) + 0.5) * sqSize;

    // Shorten line for arrowhead
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy);
    const headLen = sqSize * 0.3;
    const nx = dx / len, ny = dy / len;
    const ex = x2 - nx * headLen, ey = y2 - ny * headLen;

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', x1); line.setAttribute('y1', y1);
    line.setAttribute('x2', ex); line.setAttribute('y2', ey);
    line.classList.add('deepgambit-arrow-line');
    svg.appendChild(line);

    // Arrowhead
    const head = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    const px = -ny * headLen * 0.5, py = nx * headLen * 0.5;
    head.setAttribute('points',
      `${x2},${y2} ${ex + px},${ey + py} ${ex - px},${ey - py}`);
    head.classList.add('deepgambit-arrow-head');
    svg.appendChild(head);

    board.appendChild(svg);
  }

  function autoMove(moveData) {
    const board = getBoardElement();
    if (!board) return;

    const boardRect = board.getBoundingClientRect();
    const sqSize = boardRect.width / 8;
    const isFlipped = playerColor === 'b';

    const fromX = boardRect.left + ((isFlipped ? (7 - moveData.from.file) : moveData.from.file) + 0.5) * sqSize;
    const fromY = boardRect.top + ((isFlipped ? moveData.from.rank : (7 - moveData.from.rank)) + 0.5) * sqSize;
    const toX = boardRect.left + ((isFlipped ? (7 - moveData.to.file) : moveData.to.file) + 0.5) * sqSize;
    const toY = boardRect.top + ((isFlipped ? moveData.to.rank : (7 - moveData.to.rank)) + 0.5) * sqSize;

    // Simulate human-like mouse movement using PointerEvents (required for modern chess.com)
    const evtOpts = { bubbles: true, cancelable: true, view: window, pointerId: 1, isPrimary: true };

    // Mouse down on source
    const targetElFrom = document.elementFromPoint(fromX, fromY);
    const downEvt = new PointerEvent('pointerdown', { ...evtOpts, clientX: fromX, clientY: fromY, button: 0 });
    targetElFrom?.dispatchEvent(downEvt);
    targetElFrom?.dispatchEvent(new MouseEvent('mousedown', { ...evtOpts, clientX: fromX, clientY: fromY, button: 0 }));

    // Animate mouse movement
    const steps = settings.humanLike ? 12 : 2;
    let step = 0;
    
    const curveDeviation = (Math.random() - 0.5) * 60; // Max 30px deviation

    function doStep() {
      step++;
      const t = step / steps;
      // Smooth sine easing
      const ease = Math.sin((t * Math.PI) / 2);
      
      const curve = Math.sin(t * Math.PI) * curveDeviation;
      const cx = fromX + (toX - fromX) * ease + curve;
      const cy = fromY + (toY - fromY) * ease + curve * 0.5;

      const moveEvt = new PointerEvent('pointermove', { ...evtOpts, clientX: cx, clientY: cy, button: 0 });
      document.elementFromPoint(cx, cy)?.dispatchEvent(moveEvt);

      if (step < steps) {
        setTimeout(doStep, settings.humanLike ? 15 + Math.random() * 20 : 5);
      } else {
        // Mouse up on target
        setTimeout(() => {
          const targetElTo = document.elementFromPoint(toX, toY);
          const upEvt = new PointerEvent('pointerup', { ...evtOpts, clientX: toX, clientY: toY, button: 0 });
          targetElTo?.dispatchEvent(upEvt);
          targetElTo?.dispatchEvent(new MouseEvent('mouseup', { ...evtOpts, clientX: toX, clientY: toY, button: 0 }));

          // Handle promotion
          if (moveData.promotion) {
            setTimeout(() => selectPromotion(moveData.promotion), 200);
          }

          showNotification('Move played ✓');
          clearHighlights();
        }, settings.humanLike ? 20 + Math.random() * 40 : 10);
      }
    }

    setTimeout(doStep, settings.humanLike ? 50 : 10);
  }

  function selectPromotion(piece) {
    // Chess.com shows promotion modal; click the right piece
    const map = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
    const name = map[piece] || 'queen';
    const btn = document.querySelector(
      `.promotion-piece[data-piece="${name}"], .promotion-area .${piece}, [class*="promotion"] [class*="${name}"]`
    );
    if (btn) btn.click();
  }

  // ═══════════════════════════════════════════
  //  HUMAN-LIKE DELAY SIMULATION
  // ═══════════════════════════════════════════

  function getHumanDelay() {
    if (!settings.humanLike) return 100;
    const min = settings.humanDelayMin || 1000;
    const max = settings.humanDelayMax || 5000;
    // Gaussian-like distribution centered around the middle
    const u1 = Math.random(), u2 = Math.random();
    const gaussian = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const normalized = Math.max(0, Math.min(1, 0.5 + gaussian * 0.2));
    return min + (max - min) * normalized;
  }

  function onBestMove(uciMove) {
    const moveData = uciToSquares(uciMove);

    if (settings.playMode === 'auto') {
      const delay = getHumanDelay();
      updateStatus(`Moving in ${(delay / 1000).toFixed(1)}s...`, 'thinking');

      const savedFen = lastAnalyzedFen;

      setTimeout(() => {
        // Abort if the board state changed during our delay (prevents premoves/stale moves)
        const grid = readBoardPieces();
        if (!grid) return;
        const currentBoard = gridToFen(grid);
        const castling = detectCastlingRights(grid);
        const currentFen = `${currentBoard} ${cachedSide} ${castling} - 0 1`;

        if (currentFen !== savedFen) {
          console.log('[DeepGambit] Auto-move aborted. Board state changed.');
          return;
        }

        autoMove(moveData);
        updateStatus('Watching', 'active');
      }, delay);
    } else {
      // Hint mode: just highlight
      highlightMove(moveData);
      updateStatus('Hint Ready', 'active');
    }
  }

  // ═══════════════════════════════════════════
  //  BOARD WATCHING (MutationObserver)
  // ═══════════════════════════════════════════

  function startWatching() {
    stopWatching();
    const board = getBoardElement();
    if (!board) {
      // Retry after delay
      setTimeout(startWatching, 2000);
      return;
    }

    playerColor = detectPlayerColor();
    console.log('[DeepGambit] Watching board. Player color:', playerColor);

    boardObserver = new MutationObserver(() => {
      if (!settings.enabled) return;
      // Re-detect color if it seems wrong (e.g. board flipped mid-game)
      const currentColor = detectPlayerColor();
      if (currentColor !== playerColor) {
        playerColor = currentColor;
        lastAnalyzedFen = ''; // Reset to force re-analysis
        lastBoardState = '';
      }
      checkForNewPosition();
    });

    boardObserver.observe(board, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ['class', 'style']
    });

    // Also watch for page navigation (new game)
    if (navObserverRef) { navObserverRef.disconnect(); navObserverRef = null; }
    const gameContainer = document.querySelector('#board-layout-main, .board-layout-main, .game-layout');
    if (gameContainer) {
      navObserverRef = new MutationObserver(() => {
        playerColor = detectPlayerColor();
        lastAnalyzedFen = '';
        lastBoardState = '';
      });
      navObserverRef.observe(gameContainer, { childList: true, subtree: true });
    }

    // Initial check
    checkForNewPosition();
    updateStatus('Watching', 'active');
  }

  function stopWatching() {
    if (boardObserver) { boardObserver.disconnect(); boardObserver = null; }
    if (navObserverRef) { navObserverRef.disconnect(); navObserverRef = null; }
    clearEngineTimeout();
    clearHighlights();
    analyzing = false;
  }

  let checkDebounce = null;
  function checkForNewPosition() {
    clearTimeout(checkDebounce);
    checkDebounce = setTimeout(() => {
      const grid = readBoardPieces();
      if (!grid) return;

      const currentBoard = gridToFen(grid);

      if (currentBoard !== lastBoardState) {
        // Board pieces physically changed
        lastBoardState = currentBoard;
        cachedSide = guessSideToMove(); // LOCK the side-to-move
        clearHighlights();
        analyzing = false; // Reset analyzing state for new board
      }

      const castling = detectCastlingRights(grid);
      const fen = `${currentBoard} ${cachedSide} ${castling} - 0 1`;

      if (cachedSide !== playerColor) {
        return; // Not our turn, wait. Arrow is already cleared if board changed.
      }

      // It's our turn. Have we already analyzed this exact FEN?
      if (fen === lastAnalyzedFen) {
        return; // Already analyzing or analyzed. Arrow will stay fixed.
      }

      lastAnalyzedFen = fen;
      analyzePosition(fen);
    }, 300);
  }

  // ═══════════════════════════════════════════
  //  UI ELEMENTS
  // ═══════════════════════════════════════════

  function createUI() {
    // Status badge
    statusEl = document.createElement('div');
    statusEl.className = 'deepgambit-status';
    statusEl.innerHTML = `
      <div class="deepgambit-status-dot inactive"></div>
      <span class="deepgambit-status-text">DeepGambit Off</span>
    `;
    statusEl.addEventListener('click', () => {
      settings.enabled = !settings.enabled;
      chrome.runtime.sendMessage({ type: 'TOGGLE_ENGINE', enabled: settings.enabled });
      if (settings.enabled) {
        startWatching();
      } else {
        stopWatching();
        updateStatus('Off', 'inactive');
      }
    });
    document.body.appendChild(statusEl);

    // Eval bar
    evalBarEl = document.createElement('div');
    evalBarEl.className = 'deepgambit-eval-bar';
    evalBarEl.innerHTML = `
      <div class="deepgambit-eval-header">
        <div class="deepgambit-eval-label">Evaluation</div>
        <div class="deepgambit-depth"></div>
      </div>
      <div class="deepgambit-eval-value">0.0</div>
      <div class="deepgambit-eval-move"></div>
      <div class="deepgambit-eval-lines"></div>
    `;
    document.body.appendChild(evalBarEl);

    // Keyboard shortcut: Ctrl+Shift+G to toggle
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.shiftKey && e.key === 'G') {
        e.preventDefault();
        settings.enabled = !settings.enabled;
        chrome.runtime.sendMessage({ type: 'TOGGLE_ENGINE', enabled: settings.enabled });
        if (settings.enabled && engineReady) {
          startWatching();
        } else if (!settings.enabled) {
          stopWatching();
          updateStatus('Off', 'inactive');
        }
      }
    });
  }

  function updateStatus(text, state) {
    if (!statusEl) return;
    statusEl.querySelector('.deepgambit-status-text').textContent = `DeepGambit: ${text}`;
    const dot = statusEl.querySelector('.deepgambit-status-dot');
    dot.className = 'deepgambit-status-dot';
    if (state === 'inactive') dot.classList.add('inactive');
    else if (state === 'thinking') dot.classList.add('thinking');
    // 'active' = default green
  }

  function showNotification(msg) {
    // Remove existing notification to prevent stacking
    document.querySelectorAll('.deepgambit-notification').forEach(n => n.remove());
    const el = document.createElement('div');
    el.className = 'deepgambit-notification';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  // ═══════════════════════════════════════════
  //  SETTINGS SYNC
  // ═══════════════════════════════════════════

  function loadSettings() {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (res) => {
      if (res) {
        settings = { ...settings, ...res };
        if (settings.enabled && engineReady) startWatching();
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'SETTINGS_UPDATED') {
      const wasEnabled = settings.enabled;
      settings = { ...settings, ...msg.settings };

      if (settings.enabled && !wasEnabled && engineReady) {
        startWatching();
        updateStatus('Watching', 'active');
      } else if (!settings.enabled && wasEnabled) {
        stopWatching();
        updateStatus('Off', 'inactive');
      }

      // If difficulty changed, re-analyze current position
      if (settings.enabled && engineReady) {
        lastAnalyzedFen = '';
        checkForNewPosition();
      }
    }

    if (msg.type === 'ANALYZE_NOW') {
      lastAnalyzedFen = '';
      checkForNewPosition();
    }
  });

  // ═══════════════════════════════════════════
  //  INIT
  // ═══════════════════════════════════════════

  function init() {
    console.log('[DeepGambit] Chess AI Assistant loaded on chess.com');
    createUI();
    loadSettings();
    initEngine();
  }

  // Wait for page to be ready
  if (document.readyState === 'complete') {
    init();
  } else {
    window.addEventListener('load', init);
  }
})();
