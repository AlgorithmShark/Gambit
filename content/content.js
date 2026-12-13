/* ============================================
   DeepGambit v2.2 — Content Script for chess.com
   Uses shared DeepGambitCore + Stockfish 19 NNUE
   Offscreen host, ECO opening recognition, move
   quality classification, eval history sparkline,
   SAN MultiPV arrows, and tournament-slate HUD.
   ============================================ */

(function () {
  'use strict';

  if (window.__deepGambitLoaded) return;
  window.__deepGambitLoaded = true;

  const Core = window.DeepGambitCore;
  if (!Core) {
    console.error('[DeepGambit] DeepGambitCore module missing');
    return;
  }

  // ─── Settings & Defaults ───
  let settings = {
    difficulty: 'intermediate',
    customDepth: 14,
    customSkill: 10,
    engineType: 'auto',
    threads: 4,
    hashSize: 32,
    playMode: 'hint',
    humanLike: true,
    humanDelayMin: 1000,
    humanDelayMax: 4500,
    enabled: false,
    showArrows: true,
    showMultiArrows: true,
    showEvalBar: true,
    showMoveQuality: true,
    liveAnalysis: true,
    multiPV: 3
  };

  // ─── Difficulty Presets (Stockfish 19 NNUE calibrated) ───
  const PRESETS = {
    beginner:     { depth: 8,  skill: 2,  limitStrength: true,  elo: 1320, moveTime: 350  },
    intermediate: { depth: 12, skill: 10, limitStrength: true,  elo: 1650, moveTime: 800  },
    expert:       { depth: 18, skill: 18, limitStrength: true,  elo: 2300, moveTime: 1400 },
    extreme:      { depth: 24, skill: 20, limitStrength: false, elo: 3190, moveTime: 2400 }
  };

  // Restrained tournament-board arrow palette
  const ARROW_PALETTE = [
    { stroke: 'rgba(111, 163, 94, 0.90)', width: 14 }, // #1 board green
    { stroke: 'rgba(110, 158, 198, 0.65)', width: 11 }, // #2 slate blue
    { stroke: 'rgba(212, 162, 76, 0.54)',  width: 9  }, // #3 muted ochre
    { stroke: 'rgba(164, 146, 196, 0.44)', width: 8  }, // #4 muted plum
    { stroke: 'rgba(160, 158, 148, 0.38)', width: 7  }  // #5 warm grey
  ];
  const THREAT_ARROW_STYLE = { stroke: 'rgba(201, 91, 91, 0.78)', width: 12 };

  // ─── Runtime State ───
  let enginePort = null;
  let engineReady = false;
  let engineBusy = false;
  let stoppingSearch = false;
  let engineTimeout = null;
  let recoveryTimeout = null;
  let reconnectTimer = null;
  let lastSentSkill = null;
  let lastSentLimit = null;
  let lastSentElo = null;
  let lastSentMultiPV = null;

  let activeEngineInfo = {
    engineId: null,
    shortLabel: 'SF19',
    idName: 'Stockfish 19',
    threads: 1,
    hash: 32,
    multiThread: false,
    maxThreads: 4
  };
  let currentNpsText = '';

  let activeAnalysis = null;
  let queuedAnalysis = null;
  let analysisGeneration = 0;

  let lastAnalyzedFen = '';
  let lastBoardState = '';
  let prevGrid = null;
  let cachedSide = 'w';
  let enPassantSquare = '-';
  let castlingLost = { K: false, Q: false, k: false, q: false };
  let playerColor = 'w';

  // Live chess telemetry
  let currentOpening = null;
  let currentMaterial = { white: 39, black: 39, diff: 0, label: 'Even' };
  let lastEvalWhiteCp = null;
  let lastMoverColor = null;
  let lastMoveQuality = null;
  let evalHistory = [50];

  let boardObserver = null;
  let watchdogInterval = null;
  let cachedBoardEl = null;
  let cachedBoardTs = 0;
  let checkDebounce = null;
  let bookMoveTimer = null;
  let autoMoveTimer = null;
  let retryWatchTimer = null;

  let currentMultiPV = [];
  let currentDepth = 0;
  let currentEvalDisplay = '0.0';
  let currentWhitePct = 50;
  let currentBestUci = null;
  let currentIsThreat = false;
  let currentStatusText = 'Off';
  let currentStatusState = 'inactive';

  // HUD
  let hudEl = null;
  let hudCollapsed = false;

  const ENGINE_TIMEOUT_MS = 16000;
  const BOARD_CACHE_TTL = 1500;
  const HUD_POS_KEY = 'deepgambit_hud_pos_v2';

  // ═══════════════════════════════════════════
  //  BOARD READER — Parse chess.com DOM
  // ═══════════════════════════════════════════

  function getBoardElement() {
    const now = Date.now();
    if (cachedBoardEl && (now - cachedBoardTs) < BOARD_CACHE_TTL && cachedBoardEl.isConnected) {
      return cachedBoardEl;
    }
    cachedBoardEl =
      document.querySelector('wc-chess-board') ||
      document.querySelector('chess-board') ||
      document.querySelector('.board');
    cachedBoardTs = now;
    return cachedBoardEl;
  }

  function detectPlayerColor() {
    const board = getBoardElement();
    if (!board) return 'w';

    if (
      board.classList.contains('flipped') ||
      board.getAttribute('data-flipped') === 'true' ||
      board.flipped === true
    ) {
      return 'b';
    }

    let parent = board.parentElement;
    for (let i = 0; i < 4 && parent; i++) {
      if (parent.classList.contains('flipped')) return 'b';
      parent = parent.parentElement;
    }

    const coordTexts = board.querySelectorAll('svg.coordinates text, .coordinates text');
    if (coordTexts.length > 0) {
      let top1 = null;
      let top8 = null;
      for (const t of coordTexts) {
        const val = t.textContent?.trim();
        if (val === '1') top1 = t.getBoundingClientRect().top;
        else if (val === '8') top8 = t.getBoundingClientRect().top;
      }
      if (top1 !== null && top8 !== null && top1 !== top8) {
        return top1 < top8 ? 'b' : 'w';
      }
    }

    // Fallback: compare physical Y position of any two pieces on different ranks
    const pieces = board.querySelectorAll('.piece');
    let sampleA = null;
    for (const el of pieces) {
      let rank = -1;
      for (const cls of el.classList) {
        if (cls.length === 9 && cls.startsWith('square-')) {
          const r = cls.charCodeAt(8) - 48;
          if (r >= 1 && r <= 8) { rank = r; break; }
        }
      }
      if (rank === -1) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top === 0 && rect.height === 0) continue;
      if (!sampleA) {
        sampleA = { rank, top: rect.top };
      } else if (sampleA.rank !== rank && Math.abs(sampleA.top - rect.top) > 5) {
        const higherRankIsHigherOnScreen =
          (rank > sampleA.rank) ? (rect.top < sampleA.top) : (sampleA.top < rect.top);
        return higherRankIsHigherOnScreen ? 'w' : 'b';
      }
    }

    return 'w';
  }

  function readBoardPieces() {
    const board = getBoardElement();
    if (!board) return null;

    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const pieces = board.querySelectorAll('.piece');
    if (pieces.length === 0) return null;

    for (const el of pieces) {
      let pieceCode = null;
      let sq = null;
      for (const cls of el.classList) {
        if (!pieceCode && Core.PIECE_MAP[cls]) {
          pieceCode = Core.PIECE_MAP[cls];
        } else if (!sq && cls.length === 9 && cls.charCodeAt(0) === 115 && cls.startsWith('square-')) {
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

  function guessSideFromLastMoveHighlight(grid) {
    const board = getBoardElement();
    if (!board || !grid) return null;

    const highlights = board.querySelectorAll('.highlight:not(.deepgambit-highlight)');
    const squares = [];
    for (const el of highlights) {
      for (const cls of el.classList) {
        if (cls.length === 9 && cls.startsWith('square-')) {
          const f = cls.charCodeAt(7) - 48;
          const r = cls.charCodeAt(8) - 48;
          if (f >= 1 && f <= 8 && r >= 1 && r <= 8) {
            squares.push({ row: 8 - r, col: f - 1 });
          }
        }
      }
    }

    if (squares.length === 2) {
      const p0 = grid[squares[0].row][squares[0].col];
      const p1 = grid[squares[1].row][squares[1].col];
      if (p0 && !p1) return Core.pieceColor(p0) === 'w' ? 'b' : 'w';
      if (p1 && !p0) return Core.pieceColor(p1) === 'w' ? 'b' : 'w';
    }
    return null;
  }

  function guessSideToMove(grid, transition) {
    const bottomClock = document.querySelector('.clock-bottom');
    const topClock = document.querySelector('.clock-top');
    if (bottomClock && topClock) {
      const isActive = (el) =>
        el.classList.contains('clock-player-turn') ||
        el.classList.contains('clock-active') ||
        el.classList.contains('clock-running');
      const bActive = isActive(bottomClock);
      const tActive = isActive(topClock);
      if (bActive !== tActive) {
        const pColor = detectPlayerColor();
        return bActive ? pColor : (pColor === 'w' ? 'b' : 'w');
      }
    }

    if (transition && transition.moverColor && !transition.isJump) {
      return transition.moverColor === 'w' ? 'b' : 'w';
    }

    const fromHighlight = guessSideFromLastMoveHighlight(grid);
    if (fromHighlight) return fromHighlight;

    const selectedNode = document.querySelector(
      'wc-move-list .selected[data-ply], vertical-move-list .selected[data-ply], .node.selected[data-ply], [data-ply].selected'
    );
    if (selectedNode) {
      const ply = parseInt(selectedNode.getAttribute('data-ply'), 10);
      if (!isNaN(ply)) return (ply % 2 === 0) ? 'w' : 'b';
    }

    const plyNodes = document.querySelectorAll('[data-ply]');
    if (plyNodes.length > 0) {
      let maxPly = 0;
      for (const el of plyNodes) {
        const ply = parseInt(el.getAttribute('data-ply'), 10);
        if (!isNaN(ply) && ply > maxPly) maxPly = ply;
      }
      if (maxPly > 0) return (maxPly % 2 === 0) ? 'w' : 'b';
    }

    if (grid && Core.gridToFen(grid) === Core.STARTING_PLACEMENT) return 'w';
    return cachedSide || 'w';
  }

  function resetGameTelemetry() {
    castlingLost = { K: false, Q: false, k: false, q: false };
    enPassantSquare = '-';
    currentOpening = null;
    lastEvalWhiteCp = null;
    lastMoverColor = null;
    lastMoveQuality = null;
    evalHistory = [50];
  }

  // ═══════════════════════════════════════════
  //  STOCKFISH 19 OFFSCREEN ENGINE BRIDGE
  // ═══════════════════════════════════════════

  function sendEngineCmd(cmd) {
    if (!enginePort) return;
    try {
      enginePort.postMessage({ type: 'ENGINE_CMD', cmd });
    } catch (err) {
      console.warn('[DeepGambit] Port send failed, reconnecting:', err);
      initEngine(false);
    }
  }

  function resetEngineOptionCaches() {
    lastSentSkill = null;
    lastSentLimit = null;
    lastSentElo = null;
    lastSentMultiPV = null;
  }

  function initEngine(forceRestart = false) {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    clearEngineTimers();
    cancelPendingMoves();

    engineReady = false;
    engineBusy = false;
    stoppingSearch = false;
    activeAnalysis = null;
    queuedAnalysis = null;
    resetEngineOptionCaches();

    if (!enginePort) {
      try {
        enginePort = chrome.runtime.connect({ name: 'deepgambit-engine' });
      } catch (err) {
        console.error('[DeepGambit] Failed to connect engine port:', err);
        updateStatus('Engine error', 'inactive');
        return;
      }

      enginePort.onMessage.addListener((msg) => {
        if (!msg || !msg.type) return;

        if (msg.type === 'ENGINE_READY') {
          activeEngineInfo = {
            engineId: msg.engineId,
            shortLabel: msg.shortLabel || 'SF19',
            idName: msg.idName || msg.label || 'Stockfish 19',
            threads: msg.threads || 1,
            hash: msg.hash || 32,
            multiThread: Boolean(msg.multiThread),
            maxThreads: msg.maxThreads || 4
          };
          engineReady = true;
          resetEngineOptionCaches();
          renderHudEngineBadge();
          updateStatus(settings.enabled ? 'Watching' : 'Off', settings.enabled ? 'active' : 'inactive');
          if (settings.enabled) startWatching();
          return;
        }

        if (msg.type === 'ENGINE_ERROR') {
          console.error('[DeepGambit] Engine error:', msg.error);
          engineReady = false;
          engineBusy = false;
          updateStatus('Engine error', 'inactive');
          return;
        }

        if (msg.type === 'UCI_LINE') {
          handleEngineMessage(msg.line);
        }
      });

      enginePort.onDisconnect.addListener(() => {
        enginePort = null;
        engineReady = false;
        engineBusy = false;
        stoppingSearch = false;
        activeAnalysis = null;
        queuedAnalysis = null;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          initEngine(false);
        }, 600);
      });
    }

    updateStatus('Loading SF19…', 'thinking');
    try {
      enginePort.postMessage({
        type: 'ENGINE_INIT',
        engineId: settings.engineType || 'auto',
        threads: settings.threads || 4,
        hash: settings.hashSize || 32,
        forceRestart
      });
    } catch (err) {
      console.error('[DeepGambit] Failed to request engine init:', err);
      enginePort = null;
      updateStatus('Engine error', 'inactive');
    }
  }

  function clearEngineTimers() {
    if (engineTimeout) { clearTimeout(engineTimeout); engineTimeout = null; }
    if (recoveryTimeout) { clearTimeout(recoveryTimeout); recoveryTimeout = null; }
  }

  function cancelPendingMoves() {
    if (bookMoveTimer) { clearTimeout(bookMoveTimer); bookMoveTimer = null; }
    if (autoMoveTimer) { clearTimeout(autoMoveTimer); autoMoveTimer = null; }
  }

  function setEngineTimeout() {
    clearEngineTimers();
    engineTimeout = setTimeout(() => {
      if (!engineBusy) return;
      stoppingSearch = true;
      sendEngineCmd('stop');

      recoveryTimeout = setTimeout(() => {
        if (engineBusy) {
          initEngine(true);
        }
      }, 3000);
    }, ENGINE_TIMEOUT_MS);
  }

  function handleEngineMessage(line) {
    if (!line) return;

    if (line.startsWith('info') && line.includes('score')) {
      if (!stoppingSearch && activeAnalysis && activeAnalysis.gen === analysisGeneration) {
        parseEvaluation(line, activeAnalysis);
      }
      return;
    }

    if (line.startsWith('bestmove')) {
      clearEngineTimers();
      engineBusy = false;

      if (stoppingSearch) {
        stoppingSearch = false;
        const next = queuedAnalysis;
        queuedAnalysis = null;
        if (next && settings.enabled && next.gen === analysisGeneration) {
          startEngineSearch(next);
        }
        return;
      }

      const finished = activeAnalysis;
      activeAnalysis = null;

      if (queuedAnalysis) {
        const next = queuedAnalysis;
        queuedAnalysis = null;
        if (settings.enabled && next.gen === analysisGeneration) {
          startEngineSearch(next);
        }
        return;
      }

      if (!finished || finished.gen !== analysisGeneration || !settings.enabled) return;

      // Record finalized evaluation for sparkline & move quality
      const primary = currentMultiPV[0];
      if (primary && typeof primary.whiteCp === 'number') {
        if (lastEvalWhiteCp !== null && lastMoverColor) {
          lastMoveQuality = Core.classifyMoveQuality(lastEvalWhiteCp, primary.whiteCp, lastMoverColor);
        }
        lastEvalWhiteCp = primary.whiteCp;
        evalHistory.push(primary.whitePct);
        if (evalHistory.length > 60) evalHistory.shift();
        renderHudTelemetry();
      }

      const parts = line.split(/\s+/);
      const bestMove = parts[1];
      if (bestMove && bestMove !== '(none)') {
        onBestMove(bestMove, finished);
      } else {
        updateStatus('Game over', 'active');
      }
    }
  }

  function parseEvaluation(line, ctx) {
    const depthMatch = line.match(/\bdepth (\d+)/);
    if (depthMatch) currentDepth = parseInt(depthMatch[1], 10);

    const npsMatch = line.match(/\bnps (\d+)/);
    if (npsMatch) currentNpsText = Core.formatNps(parseInt(npsMatch[1], 10));

    const pvMatch = line.match(/\bmultipv (\d+)/);
    const pvIndex = pvMatch ? parseInt(pvMatch[1], 10) - 1 : 0;

    const cpMatch = line.match(/\bscore cp (-?\d+)/);
    const mateMatch = line.match(/\bscore mate (-?\d+)/);

    let parsed = null;
    if (mateMatch) {
      parsed = Core.formatEval('mate', parseInt(mateMatch[1], 10), ctx.side);
    } else if (cpMatch) {
      parsed = Core.formatEval('cp', parseInt(cpMatch[1], 10), ctx.side);
    } else {
      return;
    }

    const playerSign = playerColor === 'w' ? 1 : -1;
    const playerAdvPositive = (parsed.whiteCp * playerSign) >= 0;

    const pvMovesMatch = line.match(/ pv (.+)/);
    const uciMoves = pvMovesMatch ? pvMovesMatch[1].trim().split(/\s+/).slice(0, 6) : [];
    const sanMoves = Core.formatPvLine(ctx.grid, uciMoves, 5);

    currentMultiPV[pvIndex] = {
      evalText: parsed.text,
      evalClass: playerAdvPositive ? 'positive' : 'negative',
      whiteCp: parsed.whiteCp,
      whitePct: parsed.whitePct,
      uciMoves,
      sanMoves
    };

    if (pvIndex === 0) {
      currentEvalDisplay = parsed.text;
      currentWhitePct = parsed.whitePct;
    }

    renderHudEval(ctx);

    if (settings.playMode === 'hint' && settings.showArrows && currentDepth >= 6 && pvIndex === 0) {
      renderBoardOverlay(ctx, uciMoves[0], !ctx.isPlayerTurn);
    }
  }

  function requestAnalysis(fen, grid, side) {
    if (!enginePort || !engineReady || !settings.enabled) return;

    const isPlayerTurn = side === playerColor;
    if (!isPlayerTurn && !settings.liveAnalysis) return;

    analysisGeneration++;
    const gen = analysisGeneration;
    cancelPendingMoves();

    const analysisObj = {
      fen,
      grid: Core.cloneGrid(grid),
      side,
      isPlayerTurn,
      gen
    };

    currentMultiPV = [];
    currentDepth = 0;

    if (isPlayerTurn) {
      const bookMove = Core.getBookMove(fen, settings.difficulty, settings.customSkill);
      if (bookMove) {
        updateStatus('Book move', 'thinking');
        bookMoveTimer = setTimeout(() => {
          bookMoveTimer = null;
          if (gen !== analysisGeneration || !settings.enabled) return;
          currentDepth = 0;
          currentEvalDisplay = 'Book';
          currentWhitePct = 50;
          currentMultiPV = [{
            evalText: 'Book',
            evalClass: 'positive',
            whiteCp: 20,
            whitePct: 50,
            uciMoves: [bookMove],
            sanMoves: [Core.formatSingleMoveSan(analysisObj.grid, bookMove)]
          }];
          renderHudEval(analysisObj, true);
          onBestMove(bookMove, analysisObj);
        }, 160 + Math.random() * 200);
        return;
      }
    }

    if (engineBusy) {
      queuedAnalysis = analysisObj;
      if (!stoppingSearch) {
        stoppingSearch = true;
        sendEngineCmd('stop');
      }
      return;
    }

    startEngineSearch(analysisObj);
  }

  function startEngineSearch(analysisObj) {
    if (!enginePort || !engineReady) return;

    activeAnalysis = analysisObj;
    engineBusy = true;
    stoppingSearch = false;
    currentMultiPV = [];
    currentDepth = 0;
    currentNpsText = '';

    updateStatus(analysisObj.isPlayerTurn ? 'Analyzing…' : 'Scanning…', 'thinking');

    const isCustom = settings.difficulty === 'custom';
    const preset = PRESETS[settings.difficulty] || PRESETS.intermediate;
    const depth = isCustom ? (settings.customDepth ?? 14) : preset.depth;
    const skill = isCustom ? (settings.customSkill ?? 10) : preset.skill;
    const limitStrength = isCustom ? false : Boolean(preset.limitStrength);
    const elo = preset.elo || 1650;
    const moveTime = isCustom ? Math.max(700, depth * 120) : preset.moveTime;
    const multiPV = Math.max(1, Math.min(5, settings.multiPV || 3));

    if (lastSentLimit !== limitStrength) {
      sendEngineCmd(`setoption name UCI_LimitStrength value ${limitStrength}`);
      lastSentLimit = limitStrength;
    }
    if (limitStrength && lastSentElo !== elo) {
      sendEngineCmd(`setoption name UCI_Elo value ${elo}`);
      lastSentElo = elo;
    }
    if (!limitStrength && lastSentSkill !== skill) {
      sendEngineCmd(`setoption name Skill Level value ${skill}`);
      lastSentSkill = skill;
    }
    if (lastSentMultiPV !== multiPV) {
      sendEngineCmd(`setoption name MultiPV value ${multiPV}`);
      lastSentMultiPV = multiPV;
    }

    sendEngineCmd(`position fen ${analysisObj.fen}`);
    sendEngineCmd(`go depth ${depth} movetime ${moveTime}`);
    setEngineTimeout();
  }

  // ═══════════════════════════════════════════
  //  BOARD OVERLAY — Responsive Highlights & SVG Arrows
  // ═══════════════════════════════════════════

  function clearHighlights() {
    document.querySelectorAll('.deepgambit-highlight, .deepgambit-arrow-layer').forEach(el => el.remove());
  }

  function squareToPercent(sq, isFlipped) {
    const col = isFlipped ? (7 - sq.file) : sq.file;
    const row = isFlipped ? sq.rank : (7 - sq.rank);
    return { col, row };
  }

  function buildArrowElements(svg, move, style, isFlipped, isThreat = false) {
    const fromPos = squareToPercent(move.from, isFlipped);
    const toPos = squareToPercent(move.to, isFlipped);

    const x1 = (fromPos.col + 0.5) * 100;
    const y1 = (fromPos.row + 0.5) * 100;
    const x2 = (toPos.col + 0.5) * 100;
    const y2 = (toPos.row + 0.5) * 100;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;

    const df = Math.abs(move.to.file - move.from.file);
    const dr = Math.abs(move.to.rank - move.from.rank);
    const isKnight = (df === 1 && dr === 2) || (df === 2 && dr === 1);

    const headLen = 30;
    const headHalfW = 19;

    let endDirX, endDirY, tipBaseX, tipBaseY;
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.classList.add('deepgambit-arrow-group');
    if (isThreat) g.classList.add('deepgambit-arrow-threat');

    if (isKnight) {
      const elbowX = Math.abs(dx) > Math.abs(dy) ? x2 : x1;
      const elbowY = Math.abs(dx) > Math.abs(dy) ? y1 : y2;

      const sdx = x2 - elbowX;
      const sdy = y2 - elbowY;
      const slen = Math.hypot(sdx, sdy) || 1;
      endDirX = sdx / slen;
      endDirY = sdy / slen;
      tipBaseX = x2 - endDirX * headLen;
      tipBaseY = y2 - endDirY * headLen;

      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const cornerPull = 26;
      const d1Len = Math.hypot(elbowX - x1, elbowY - y1) || 1;
      const preX = elbowX - ((elbowX - x1) / d1Len) * cornerPull;
      const preY = elbowY - ((elbowY - y1) / d1Len) * cornerPull;
      const postX = elbowX + endDirX * cornerPull;
      const postY = elbowY + endDirY * cornerPull;

      path.setAttribute('d', `M ${x1} ${y1} L ${preX} ${preY} Q ${elbowX} ${elbowY} ${postX} ${postY} L ${tipBaseX} ${tipBaseY}`);
      path.setAttribute('stroke', style.stroke);
      path.setAttribute('stroke-width', style.width);
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('fill', 'none');
      if (isThreat) path.setAttribute('stroke-dasharray', '16 10');
      g.appendChild(path);
    } else {
      endDirX = dx / len;
      endDirY = dy / len;
      const startX = x1 + endDirX * 14;
      const startY = y1 + endDirY * 14;
      tipBaseX = x2 - endDirX * headLen;
      tipBaseY = y2 - endDirY * headLen;

      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', startX);
      line.setAttribute('y1', startY);
      line.setAttribute('x2', tipBaseX);
      line.setAttribute('y2', tipBaseY);
      line.setAttribute('stroke', style.stroke);
      line.setAttribute('stroke-width', style.width);
      line.setAttribute('stroke-linecap', 'round');
      if (isThreat) line.setAttribute('stroke-dasharray', '16 10');
      g.appendChild(line);
    }

    const px = -endDirY * headHalfW;
    const py = endDirX * headHalfW;
    const head = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    head.setAttribute(
      'points',
      `${x2},${y2} ${tipBaseX + px},${tipBaseY + py} ${tipBaseX - px},${tipBaseY - py}`
    );
    head.setAttribute('fill', style.stroke);
    g.appendChild(head);

    svg.appendChild(g);
  }

  function renderBoardOverlay(ctx, primaryUci, isThreat = false, previewUci = null) {
    clearHighlights();
    const board = getBoardElement();
    if (!board) return;

    const uciToHighlight = previewUci || primaryUci;
    const primaryMove = Core.uciToSquares(uciToHighlight);
    if (!primaryMove) return;

    const isFlipped = playerColor === 'b';
    const fromPos = squareToPercent(primaryMove.from, isFlipped);
    const toPos = squareToPercent(primaryMove.to, isFlipped);

    const fromEl = document.createElement('div');
    fromEl.className = `deepgambit-highlight ${isThreat ? 'deepgambit-highlight-threat-from' : 'deepgambit-highlight-from'}`;
    fromEl.style.left = `${fromPos.col * 12.5}%`;
    fromEl.style.top = `${fromPos.row * 12.5}%`;
    fromEl.style.width = '12.5%';
    fromEl.style.height = '12.5%';
    board.appendChild(fromEl);

    const toEl = document.createElement('div');
    toEl.className = `deepgambit-highlight ${isThreat ? 'deepgambit-highlight-threat-to' : 'deepgambit-highlight-to'}`;
    toEl.style.left = `${toPos.col * 12.5}%`;
    toEl.style.top = `${toPos.row * 12.5}%`;
    toEl.style.width = '12.5%';
    toEl.style.height = '12.5%';
    board.appendChild(toEl);

    if (!settings.showArrows) return;

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('deepgambit-arrow-layer');
    svg.setAttribute('viewBox', '0 0 800 800');
    svg.setAttribute('preserveAspectRatio', 'none');

    if (previewUci) {
      buildArrowElements(svg, primaryMove, ARROW_PALETTE[0], isFlipped, isThreat);
    } else if (isThreat) {
      buildArrowElements(svg, primaryMove, THREAT_ARROW_STYLE, isFlipped, true);
    } else if (settings.showMultiArrows && currentMultiPV.length > 1) {
      const seen = new Set();
      const maxArrows = Math.min(currentMultiPV.length, settings.multiPV || 3, ARROW_PALETTE.length);
      const arrowsToDraw = [];

      for (let i = 0; i < maxArrows; i++) {
        const line = currentMultiPV[i];
        const moveUci = i === 0 ? primaryUci : line?.uciMoves?.[0];
        if (!moveUci || seen.has(moveUci)) continue;
        seen.add(moveUci);
        const sq = Core.uciToSquares(moveUci);
        if (sq) arrowsToDraw.push({ sq, style: ARROW_PALETTE[i] });
      }

      for (let i = arrowsToDraw.length - 1; i >= 0; i--) {
        buildArrowElements(svg, arrowsToDraw[i].sq, arrowsToDraw[i].style, isFlipped, false);
      }
    } else {
      buildArrowElements(svg, primaryMove, ARROW_PALETTE[0], isFlipped, false);
    }

    board.appendChild(svg);
  }

  // ═══════════════════════════════════════════
  //  AUTO MOVE & HUMAN SIMULATION
  // ═══════════════════════════════════════════

  function getHumanDelay() {
    if (!settings.humanLike) return 80;
    const min = settings.humanDelayMin ?? 1000;
    const max = Math.max(min, settings.humanDelayMax ?? 4500);
    const u1 = Math.max(Math.random(), 1e-7);
    const u2 = Math.random();
    const gaussian = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const normalized = Math.max(0, Math.min(1, 0.5 + gaussian * 0.2));
    return min + (max - min) * normalized;
  }

  function autoMove(moveData) {
    const board = getBoardElement();
    if (!board || !moveData) return;

    const boardRect = board.getBoundingClientRect();
    if (boardRect.width === 0) return;

    const sqSize = boardRect.width / 8;
    const isFlipped = playerColor === 'b';
    const fromPos = squareToPercent(moveData.from, isFlipped);
    const toPos = squareToPercent(moveData.to, isFlipped);

    const jitter = () => settings.humanLike ? (Math.random() - 0.5) * sqSize * 0.22 : 0;

    const fromX = boardRect.left + (fromPos.col + 0.5) * sqSize + jitter();
    const fromY = boardRect.top + (fromPos.row + 0.5) * sqSize + jitter();
    const toX = boardRect.left + (toPos.col + 0.5) * sqSize + jitter();
    const toY = boardRect.top + (toPos.row + 0.5) * sqSize + jitter();

    const baseOpts = {
      bubbles: true,
      cancelable: true,
      view: window,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0
    };

    const targetFrom = document.elementFromPoint(fromX, fromY) || board;
    targetFrom.dispatchEvent(new PointerEvent('pointerdown', { ...baseOpts, buttons: 1, clientX: fromX, clientY: fromY }));
    targetFrom.dispatchEvent(new MouseEvent('mousedown', { ...baseOpts, buttons: 1, clientX: fromX, clientY: fromY }));

    const steps = settings.humanLike ? 10 + Math.floor(Math.random() * 5) : 2;
    let step = 0;
    const curveDeviation = settings.humanLike ? (Math.random() - 0.5) * 48 : 0;

    function doStep() {
      step++;
      const t = step / steps;
      const ease = Math.sin((t * Math.PI) / 2);
      const curve = Math.sin(t * Math.PI) * curveDeviation;
      const cx = fromX + (toX - fromX) * ease + curve;
      const cy = fromY + (toY - fromY) * ease + curve * 0.45;

      const elAt = document.elementFromPoint(cx, cy) || board;
      elAt.dispatchEvent(new PointerEvent('pointermove', { ...baseOpts, buttons: 1, clientX: cx, clientY: cy }));

      if (step < steps) {
        setTimeout(doStep, settings.humanLike ? 14 + Math.random() * 18 : 5);
      } else {
        setTimeout(() => {
          const targetTo = document.elementFromPoint(toX, toY) || board;
          targetTo.dispatchEvent(new PointerEvent('pointerup', { ...baseOpts, buttons: 0, clientX: toX, clientY: toY }));
          targetTo.dispatchEvent(new MouseEvent('mouseup', { ...baseOpts, buttons: 0, clientX: toX, clientY: toY }));

          if (moveData.promotion) {
            setTimeout(() => selectPromotion(moveData.promotion), 180);
          }

          showNotification('Move played');
          clearHighlights();
        }, settings.humanLike ? 20 + Math.random() * 35 : 8);
      }
    }

    setTimeout(doStep, settings.humanLike ? 35 + Math.random() * 25 : 8);
  }

  function selectPromotion(piece) {
    const map = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
    const name = map[piece] || 'queen';
    const colorCode = `${playerColor}${piece}`;
    const btn = document.querySelector(
      `.promotion-window .promotion-piece.${colorCode}, ` +
      `.promotion-piece.${colorCode}, ` +
      `.promotion-piece[data-piece="${name}"], ` +
      `.promotion-area .${piece}, ` +
      `[class*="promotion"] [class*="${name}"]`
    );
    if (btn) btn.click();
  }

  function onBestMove(uciMove, ctx) {
    const moveData = Core.uciToSquares(uciMove);
    if (!moveData) return;

    currentBestUci = uciMove;
    currentIsThreat = !ctx.isPlayerTurn;

    renderHudBestMove(ctx, uciMove);

    if (!ctx.isPlayerTurn) {
      if (settings.showArrows) {
        renderBoardOverlay(ctx, uciMove, true);
      }
      updateStatus('Opponent turn', 'active');
      return;
    }

    if (settings.playMode === 'auto') {
      if (settings.showArrows) {
        renderBoardOverlay(ctx, uciMove, false);
      }

      const delay = getHumanDelay();
      updateStatus(`Moving in ${(delay / 1000).toFixed(1)}s`, 'thinking');
      const savedBoard = Core.gridToFen(ctx.grid);
      const gen = ctx.gen;

      autoMoveTimer = setTimeout(() => {
        autoMoveTimer = null;
        if (!settings.enabled || settings.playMode !== 'auto' || gen !== analysisGeneration) return;

        const liveGrid = readBoardPieces();
        if (!liveGrid || Core.gridToFen(liveGrid) !== savedBoard) {
          return;
        }

        autoMove(moveData);
        updateStatus('Watching', 'active');
      }, delay);
    } else {
      renderBoardOverlay(ctx, uciMove, false);
      updateStatus('Hint ready', 'active');
    }
  }

  // ═══════════════════════════════════════════
  //  BOARD WATCHING (Smart MutationObserver + Watchdog)
  // ═══════════════════════════════════════════

  function isOwnOverlayNode(node) {
    if (!node || node.nodeType !== 1) return false;
    const cl = node.classList;
    if (!cl) return false;
    for (const c of cl) {
      if (c.startsWith('deepgambit-')) return true;
    }
    return false;
  }

  function hasRelevantBoardMutation(mutations) {
    for (const m of mutations) {
      if (m.type === 'attributes') {
        if (!isOwnOverlayNode(m.target)) return true;
      } else if (m.type === 'childList') {
        for (const n of m.addedNodes) {
          if (!isOwnOverlayNode(n)) return true;
        }
        for (const n of m.removedNodes) {
          if (!isOwnOverlayNode(n)) return true;
        }
      }
    }
    return false;
  }

  function startWatching() {
    stopWatching(false);
    if (!settings.enabled) return;

    const board = getBoardElement();
    if (!board) {
      updateStatus('Waiting for board', 'thinking');
      retryWatchTimer = setTimeout(startWatching, 1500);
      return;
    }

    playerColor = detectPlayerColor();

    boardObserver = new MutationObserver((mutations) => {
      if (!settings.enabled) return;
      if (!hasRelevantBoardMutation(mutations)) return;

      const currentColor = detectPlayerColor();
      if (currentColor !== playerColor) {
        playerColor = currentColor;
        lastAnalyzedFen = '';
        lastBoardState = '';
        prevGrid = null;
      }
      checkForNewPosition();
    });

    boardObserver.observe(board, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style']
    });

    watchdogInterval = setInterval(() => {
      if (!settings.enabled) return;
      if (cachedBoardEl && !cachedBoardEl.isConnected) {
        cachedBoardEl = null;
        lastAnalyzedFen = '';
        lastBoardState = '';
        prevGrid = null;
        resetGameTelemetry();
        startWatching();
        return;
      }
      const col = detectPlayerColor();
      if (col !== playerColor) {
        playerColor = col;
        lastAnalyzedFen = '';
        checkForNewPosition();
      }
    }, 1200);

    updateHudVisibility();
    checkForNewPosition();
    updateStatus('Watching', 'active');
  }

  function stopWatching(clearHud = true) {
    if (retryWatchTimer) { clearTimeout(retryWatchTimer); retryWatchTimer = null; }
    if (boardObserver) { boardObserver.disconnect(); boardObserver = null; }
    if (watchdogInterval) { clearInterval(watchdogInterval); watchdogInterval = null; }
    if (checkDebounce) { clearTimeout(checkDebounce); checkDebounce = null; }

    analysisGeneration++;
    queuedAnalysis = null;
    cancelPendingMoves();
    clearEngineTimers();

    if (engineBusy && enginePort) {
      stoppingSearch = true;
      sendEngineCmd('stop');
    }

    clearHighlights();
    currentBestUci = null;
    if (clearHud) {
      updateHudVisibility();
    }
  }

  function checkForNewPosition(force = false) {
    clearTimeout(checkDebounce);
    checkDebounce = setTimeout(() => {
      if (!settings.enabled) return;

      const grid = readBoardPieces();
      if (!grid) return;

      const currentBoard = Core.gridToFen(grid);
      let transition = null;

      if (currentBoard !== lastBoardState || force) {
        if (currentBoard === Core.STARTING_PLACEMENT) {
          resetGameTelemetry();
        } else if (prevGrid && currentBoard !== lastBoardState) {
          transition = Core.analyzeBoardTransition(prevGrid, grid, castlingLost);
          if (transition.isJump) {
            resetGameTelemetry();
          } else {
            lastMoverColor = transition.moverColor;
          }
          enPassantSquare = transition.enPassant;
        }

        const recognized = Core.detectOpening(currentBoard);
        if (recognized) currentOpening = recognized;
        currentMaterial = Core.computeMaterialBalance(grid);

        lastBoardState = currentBoard;
        cachedSide = guessSideToMove(grid, transition);
        prevGrid = Core.cloneGrid(grid);
        clearHighlights();
        renderHudTelemetry();
      }

      const castling = Core.detectCastlingRights(grid, castlingLost);
      const fen = `${currentBoard} ${cachedSide} ${castling} ${enPassantSquare} 0 1`;

      if (!force && fen === lastAnalyzedFen) {
        return;
      }

      const isPlayerTurn = cachedSide === playerColor;
      if (!isPlayerTurn && !settings.liveAnalysis) {
        lastAnalyzedFen = fen;
        updateStatus('Opponent turn', 'active');
        return;
      }

      lastAnalyzedFen = fen;
      requestAnalysis(fen, grid, cachedSide);
    }, force ? 40 : 220);
  }

  function copyCurrentFen() {
    const fen = lastAnalyzedFen || (() => {
      const grid = readBoardPieces();
      if (!grid) return '';
      return `${Core.gridToFen(grid)} ${cachedSide} ${Core.detectCastlingRights(grid, castlingLost)} ${enPassantSquare} 0 1`;
    })();
    if (!fen) return false;
    try {
      navigator.clipboard?.writeText(fen);
    } catch (_) {}
    showNotification('FEN copied');
    return fen;
  }

  // ═══════════════════════════════════════════
  //  DRAGGABLE TOURNAMENT-SLATE FLOATING HUD
  // ═══════════════════════════════════════════

  function createUI() {
    hudEl = document.createElement('div');
    hudEl.className = 'deepgambit-hud';
    hudEl.innerHTML = `
      <div class="deepgambit-hud-header" title="Drag to reposition">
        <div class="deepgambit-hud-status">
          <span class="deepgambit-status-dot inactive"></span>
          <span class="deepgambit-status-text">DeepGambit off</span>
        </div>
        <div class="deepgambit-hud-actions">
          <button type="button" class="deepgambit-icon-btn deepgambit-btn-fen" title="Copy FEN" aria-label="Copy FEN">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
          </button>
          <button type="button" class="deepgambit-icon-btn deepgambit-btn-analyze" title="Analyze now (Alt+Shift+G)" aria-label="Analyze now">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>
            </svg>
          </button>
          <button type="button" class="deepgambit-icon-btn deepgambit-btn-collapse" title="Collapse panel" aria-label="Collapse panel">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round">
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </button>
          <button type="button" class="deepgambit-icon-btn deepgambit-btn-power" title="Toggle engine (Ctrl+Shift+G)" aria-label="Toggle engine">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round">
              <path d="M12 2v6M18.36 6.64a9 9 0 1 1-12.73 0"/>
            </svg>
          </button>
        </div>
      </div>

      <div class="deepgambit-hud-body">
        <div class="deepgambit-eval-stage">
          <div class="deepgambit-gauge-track" aria-hidden="true">
            <div class="deepgambit-gauge-fill" style="width: 50%"></div>
          </div>
          <svg class="deepgambit-sparkline" viewBox="0 0 224 24" preserveAspectRatio="none" aria-hidden="true">
            <line x1="0" y1="12" x2="224" y2="12" class="deepgambit-spark-mid"/>
            <path class="deepgambit-spark-area" d=""/>
            <path class="deepgambit-spark-line" d=""/>
          </svg>
        </div>

        <div class="deepgambit-eval-row">
          <div class="deepgambit-eval-value">0.0</div>
          <div class="deepgambit-eval-meta">
            <span class="deepgambit-quality-tag hidden"></span>
            <span class="deepgambit-turn-pill">—</span>
            <span class="deepgambit-depth">D0</span>
          </div>
        </div>

        <div class="deepgambit-best-row">
          <span class="deepgambit-best-san">—</span>
          <span class="deepgambit-best-uci"></span>
        </div>

        <div class="deepgambit-telemetry-row">
          <span class="deepgambit-opening">Starting position</span>
          <span class="deepgambit-material">Even</span>
        </div>

        <div class="deepgambit-eval-lines"></div>

        <div class="deepgambit-hud-foot">
          <span class="deepgambit-engine-chip">SF19</span>
          <span class="deepgambit-nps"></span>
        </div>
      </div>
    `;

    document.body.appendChild(hudEl);
    restoreHudPosition();
    bindHudInteractions();
    updateHudVisibility();
  }

  function bindHudInteractions() {
    const powerBtn = hudEl.querySelector('.deepgambit-btn-power');
    const analyzeBtn = hudEl.querySelector('.deepgambit-btn-analyze');
    const fenBtn = hudEl.querySelector('.deepgambit-btn-fen');
    const collapseBtn = hudEl.querySelector('.deepgambit-btn-collapse');
    const header = hudEl.querySelector('.deepgambit-hud-header');

    powerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      settings.enabled = !settings.enabled;
      chrome.runtime.sendMessage({ type: 'TOGGLE_ENGINE', enabled: settings.enabled });
      if (settings.enabled && engineReady) {
        startWatching();
      } else if (!settings.enabled) {
        stopWatching();
        updateStatus('Off', 'inactive');
      }
      updateHudVisibility();
    });

    analyzeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!settings.enabled) {
        settings.enabled = true;
        chrome.runtime.sendMessage({ type: 'TOGGLE_ENGINE', enabled: true });
        if (engineReady) startWatching();
      }
      lastAnalyzedFen = '';
      checkForNewPosition(true);
    });

    fenBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      copyCurrentFen();
    });

    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      hudCollapsed = !hudCollapsed;
      hudEl.classList.toggle('collapsed', hudCollapsed);
    });

    const linesEl = hudEl.querySelector('.deepgambit-eval-lines');
    let lastHoveredUci = null;
    linesEl.addEventListener('mouseover', (e) => {
      const row = e.target.closest('.deepgambit-eval-line');
      const uci = row?.dataset?.uci || null;
      if (!uci || uci === lastHoveredUci) return;
      lastHoveredUci = uci;
      if (settings.showArrows && prevGrid) {
        renderBoardOverlay({ grid: prevGrid, side: cachedSide, isPlayerTurn: !currentIsThreat }, currentBestUci, currentIsThreat, uci);
      }
    });
    linesEl.addEventListener('mouseleave', () => {
      if (!lastHoveredUci) return;
      lastHoveredUci = null;
      if (settings.showArrows && currentBestUci && prevGrid) {
        renderBoardOverlay({ grid: prevGrid, side: cachedSide, isPlayerTurn: !currentIsThreat }, currentBestUci, currentIsThreat);
      }
    });
    linesEl.addEventListener('click', (e) => {
      const row = e.target.closest('.deepgambit-eval-line');
      const sanText = row?.querySelector('.deepgambit-eval-line-moves')?.textContent?.trim();
      if (sanText) {
        try { navigator.clipboard?.writeText(sanText); } catch (_) {}
        showNotification('Line copied');
      }
    });

    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = hudEl.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      header.setPointerCapture(e.pointerId);
      hudEl.classList.add('dragging');
    });

    header.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxX = Math.max(8, window.innerWidth - hudEl.offsetWidth - 8);
      const maxY = Math.max(8, window.innerHeight - hudEl.offsetHeight - 8);
      const left = Math.max(8, Math.min(maxX, e.clientX - offsetX));
      const top = Math.max(8, Math.min(maxY, e.clientY - offsetY));
      hudEl.style.left = `${left}px`;
      hudEl.style.top = `${top}px`;
      hudEl.style.right = 'auto';
      hudEl.style.bottom = 'auto';
    });

    header.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      hudEl.classList.remove('dragging');
      try {
        header.releasePointerCapture(e.pointerId);
        const rect = hudEl.getBoundingClientRect();
        localStorage.setItem(HUD_POS_KEY, JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) }));
      } catch (_) {}
    });

    window.addEventListener('resize', clampHudToViewport);
  }

  function restoreHudPosition() {
    try {
      const raw = localStorage.getItem(HUD_POS_KEY);
      if (!raw) return;
      const pos = JSON.parse(raw);
      if (typeof pos.left === 'number' && typeof pos.top === 'number') {
        hudEl.style.left = `${pos.left}px`;
        hudEl.style.top = `${pos.top}px`;
        hudEl.style.right = 'auto';
        hudEl.style.bottom = 'auto';
        clampHudToViewport();
      }
    } catch (_) {}
  }

  function clampHudToViewport() {
    if (!hudEl || hudEl.style.left === '') return;
    const rect = hudEl.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    hudEl.style.left = `${Math.max(8, Math.min(maxX, rect.left))}px`;
    hudEl.style.top = `${Math.max(8, Math.min(maxY, rect.top))}px`;
  }

  function updateHudVisibility() {
    if (!hudEl) return;
    const powerBtn = hudEl.querySelector('.deepgambit-btn-power');
    powerBtn?.classList.toggle('active', settings.enabled);

    const showBody = settings.enabled && settings.showEvalBar !== false;
    hudEl.classList.toggle('body-visible', showBody);
    hudEl.classList.toggle('engine-on', settings.enabled);
  }

  function renderHudTelemetry() {
    if (!hudEl) return;
    const openEl = hudEl.querySelector('.deepgambit-opening');
    if (openEl) {
      openEl.textContent = currentOpening
        ? `${currentOpening.eco} · ${currentOpening.name}`
        : 'Open position';
    }

    const matEl = hudEl.querySelector('.deepgambit-material');
    if (matEl) {
      matEl.textContent = currentMaterial.label;
    }

    const qualEl = hudEl.querySelector('.deepgambit-quality-tag');
    if (qualEl) {
      if (settings.showMoveQuality !== false && lastMoveQuality) {
        qualEl.textContent = lastMoveQuality.label;
        qualEl.className = `deepgambit-quality-tag quality-${lastMoveQuality.key}`;
      } else {
        qualEl.className = 'deepgambit-quality-tag hidden';
      }
    }

    const sparkLine = hudEl.querySelector('.deepgambit-spark-line');
    const sparkArea = hudEl.querySelector('.deepgambit-spark-area');
    if (sparkLine && sparkArea) {
      const { line, area } = Core.buildSparklinePoints(evalHistory, 224, 24);
      sparkLine.setAttribute('d', line);
      sparkArea.setAttribute('d', area);
    }
  }

  function renderHudEval(ctx, isBook = false) {
    if (!hudEl) return;

    const primary = currentMultiPV[0];
    if (primary) {
      const evEl = hudEl.querySelector('.deepgambit-eval-value');
      evEl.textContent = primary.evalText;
      evEl.className = `deepgambit-eval-value ${primary.evalClass}`;

      const gaugeFill = hudEl.querySelector('.deepgambit-gauge-fill');
      if (gaugeFill) gaugeFill.style.width = `${primary.whitePct}%`;
    }

    const depthEl = hudEl.querySelector('.deepgambit-depth');
    if (depthEl) depthEl.textContent = isBook ? 'Book' : `D${currentDepth}`;

    const npsEl = hudEl.querySelector('.deepgambit-nps');
    if (npsEl) npsEl.textContent = isBook ? 'Opening book' : currentNpsText;

    const turnPill = hudEl.querySelector('.deepgambit-turn-pill');
    if (turnPill) {
      turnPill.textContent = ctx.isPlayerTurn ? 'Your turn' : 'Threat';
      turnPill.className = `deepgambit-turn-pill ${ctx.isPlayerTurn ? 'ours' : 'theirs'}`;
    }

    const linesEl = hudEl.querySelector('.deepgambit-eval-lines');
    if (linesEl) {
      const lines = currentMultiPV.filter(Boolean).slice(0, settings.multiPV || 3);
      linesEl.innerHTML = lines.map((l, idx) => {
        const firstUci = l.uciMoves?.[0] || '';
        const movesText = (l.sanMoves && l.sanMoves.length > 0 ? l.sanMoves : l.uciMoves).join(' ');
        return (
          `<div class="deepgambit-eval-line" data-uci="${firstUci}" data-rank="${idx + 1}" title="Hover to preview, click to copy">` +
          `<span class="deepgambit-line-rank">${idx + 1}</span>` +
          `<span class="deepgambit-eval-line-score ${l.evalClass}">${l.evalText}</span>` +
          `<span class="deepgambit-eval-line-moves">${movesText}</span>` +
          `</div>`
        );
      }).join('');
      linesEl.classList.toggle('visible', lines.length > 0);
    }

    if (primary?.uciMoves?.[0]) {
      renderHudBestMove(ctx, primary.uciMoves[0]);
    }
  }

  function renderHudBestMove(ctx, uciMove) {
    if (!hudEl || !uciMove) return;
    const mv = Core.uciToSquares(uciMove);
    const sanEl = hudEl.querySelector('.deepgambit-best-san');
    const uciEl = hudEl.querySelector('.deepgambit-best-uci');
    if (sanEl) {
      sanEl.textContent = Core.formatSingleMoveSan(ctx.grid, uciMove);
      sanEl.className = `deepgambit-best-san ${ctx.isPlayerTurn ? '' : 'threat'}`;
    }
    if (uciEl && mv) {
      const promo = mv.promotion ? `=${mv.promotion.toUpperCase()}` : '';
      uciEl.textContent = `${Core.FILES[mv.from.file]}${mv.from.rank + 1} → ${Core.FILES[mv.to.file]}${mv.to.rank + 1}${promo}`;
    }
  }

  function renderHudEngineBadge() {
    if (!hudEl) return;
    const chip = hudEl.querySelector('.deepgambit-engine-chip');
    if (chip) {
      chip.textContent = activeEngineInfo.shortLabel || 'SF19';
      chip.title = activeEngineInfo.idName || 'Stockfish 19';
    }
  }

  function updateStatus(text, state) {
    currentStatusText = text;
    currentStatusState = state;
    if (!hudEl) return;
    const textEl = hudEl.querySelector('.deepgambit-status-text');
    if (textEl) textEl.textContent = text === 'Off' ? 'DeepGambit off' : text;
    const dot = hudEl.querySelector('.deepgambit-status-dot');
    if (dot) {
      dot.className = 'deepgambit-status-dot';
      if (state === 'inactive') dot.classList.add('inactive');
      else if (state === 'thinking') dot.classList.add('thinking');
    }
  }

  function showNotification(msg) {
    document.querySelectorAll('.deepgambit-notification').forEach(n => n.remove());
    const el = document.createElement('div');
    el.className = 'deepgambit-notification';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  // ═══════════════════════════════════════════
  //  SETTINGS SYNC & POPUP STATUS BRIDGE
  // ═══════════════════════════════════════════

  function loadSettings() {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (res) => {
      if (!chrome.runtime.lastError && res) {
        settings = { ...settings, ...res };
      }
      updateHudVisibility();
      initEngine(false);
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'GET_STATUS') {
      const hasBoard = Boolean(getBoardElement());
      sendResponse({
        connected: true,
        hasBoard,
        enabled: settings.enabled,
        engineReady,
        engineInfo: activeEngineInfo,
        nps: currentNpsText,
        statusText: currentStatusText,
        statusState: currentStatusState,
        playerColor,
        sideToMove: cachedSide,
        evalText: currentEvalDisplay,
        whitePct: currentWhitePct,
        depth: currentDepth,
        opening: currentOpening,
        material: currentMaterial,
        moveQuality: lastMoveQuality,
        fen: lastAnalyzedFen
      });
      return true;
    }

    if (msg.type === 'COPY_FEN') {
      const fen = copyCurrentFen();
      sendResponse({ ok: Boolean(fen), fen });
      return true;
    }

    if (msg.type === 'SETTINGS_UPDATED') {
      const wasEnabled = settings.enabled;
      const prevMode = settings.playMode;
      const prevEngine = settings.engineType;
      const prevThreads = settings.threads;
      const prevHash = settings.hashSize;

      settings = { ...settings, ...msg.settings };
      updateHudVisibility();
      renderHudTelemetry();

      const engineChanged = settings.engineType !== prevEngine;
      const perfChanged = settings.threads !== prevThreads || settings.hashSize !== prevHash;

      if (!settings.enabled && wasEnabled) {
        stopWatching();
        updateStatus('Off', 'inactive');
      }

      if (engineChanged) {
        lastAnalyzedFen = '';
        initEngine(false);
        return;
      }

      if (perfChanged && enginePort) {
        enginePort.postMessage({
          type: 'ENGINE_OPTIONS',
          threads: settings.threads || 4,
          hash: settings.hashSize || 32
        });
      }

      if (settings.enabled && !wasEnabled) {
        if (engineReady) startWatching();
      } else if (settings.enabled && engineReady) {
        if (prevMode === 'auto' && settings.playMode !== 'auto') {
          cancelPendingMoves();
        }
        if (!settings.showArrows) {
          clearHighlights();
        }
        lastAnalyzedFen = '';
        checkForNewPosition(true);
      }
      return;
    }

    if (msg.type === 'ANALYZE_NOW') {
      cachedBoardEl = null;
      if (!settings.enabled) {
        settings.enabled = true;
        chrome.runtime.sendMessage({ type: 'TOGGLE_ENGINE', enabled: true });
        if (engineReady) startWatching();
      }
      lastAnalyzedFen = '';
      checkForNewPosition(true);
    }
  });

  // ═══════════════════════════════════════════
  //  INIT
  // ═══════════════════════════════════════════

  function init() {
    console.log('[DeepGambit v2.2] Stockfish 19 NNUE loaded on chess.com');
    createUI();
    loadSettings();
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    init();
  } else {
    window.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
