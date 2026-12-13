/* ============================================
   DeepGambit — Shared Chess Core Module
   Pure chess utilities: FEN, SAN conversion,
   board diffing, material balance, ECO opening
   recognition, eval math, and move classification.
   Works in both browser content scripts and Node.js.
   ============================================ */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof root !== 'undefined') {
    root.DeepGambitCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FILES = 'abcdefgh';
  const STARTING_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

  const PIECE_MAP = {
    wp: 'P', wn: 'N', wb: 'B', wr: 'R', wq: 'Q', wk: 'K',
    bp: 'p', bn: 'n', bb: 'b', br: 'r', bq: 'q', bk: 'k'
  };

  const PIECE_VALUES = {
    p: 1, n: 3, b: 3, r: 5, q: 9, k: 0
  };

  // GM Opening Book (core FEN -> candidate UCI moves)
  const OPENING_BOOK = {
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq': ['e2e4', 'd2d4', 'c2c4', 'g1f3'],
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq': ['c7c5', 'e7e5', 'e7e6', 'c7c6'],
    'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq': ['g8f6', 'd7d5'],
    'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq': ['e7e5', 'g8f6', 'c7c5'],
    'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq': ['d7d5', 'g8f6', 'c7c5'],
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': ['g1f3', 'b1c3'],
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq': ['d7d6', 'b8c6', 'e7e6'],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': ['g1f3'],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq': ['b8c6', 'g8f6'],
    'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq': ['f1b5', 'f1c4', 'd2d4'],
    'rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': ['d2d4'],
    'rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': ['d2d4'],
    'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq': ['c2c4', 'g1f3'],
    'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq': ['e7e6', 'c7c6'],
    'rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w KQkq': ['c2c4', 'g1f3'],
    'rnbqkb1r/pppppppp/5n2/8/2PP4/8/PP2PPPP/RNBQKBNR b KQkq': ['e7e6', 'g7g6']
  };

  // ECO Opening Recognizer (piece placement -> { eco, name })
  const ECO_OPENINGS = {
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR': { eco: 'B00', name: 'King\'s Pawn' },
    'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR': { eco: 'A40', name: 'Queen\'s Pawn' },
    'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR': { eco: 'A10', name: 'English Opening' },
    'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R': { eco: 'A04', name: 'Reti Opening' },
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR': { eco: 'B20', name: 'Sicilian Defense' },
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R': { eco: 'B27', name: 'Sicilian Defense' },
    'rnbqkbnr/pp2pppp/3p4/2p5/3PP3/5N2/PPP2PPP/RNBQKB1R': { eco: 'B50', name: 'Open Sicilian' },
    'rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R': { eco: 'B90', name: 'Sicilian Najdorf' },
    'rnbqkb1r/pp2pp1p/3p1np1/8/3NP3/2N5/PPP2PPP/R1BQKB1R': { eco: 'B70', name: 'Sicilian Dragon' },
    'rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR': { eco: 'C00', name: 'French Defense' },
    'rnbqkbnr/ppp2ppp/4p3/3p4/3PP3/8/PPP2PPP/RNBQKBNR': { eco: 'C00', name: 'French Defense' },
    'rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR': { eco: 'B10', name: 'Caro-Kann Defense' },
    'rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR': { eco: 'B12', name: 'Caro-Kann Defense' },
    'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR': { eco: 'B01', name: 'Scandinavian Defense' },
    'rnbqkbnr/ppp1pppp/3p4/8/3PP3/8/PPP2PPP/RNBQKBNR': { eco: 'B07', name: 'Pirc Defense' },
    'rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR': { eco: 'B02', name: 'Alekhine Defense' },
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR': { eco: 'C20', name: 'Open Game' },
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR': { eco: 'C25', name: 'Vienna Game' },
    'rnbqkbnr/pppp1ppp/8/4p3/4PP2/8/PPPP2PP/RNBQKBNR': { eco: 'C30', name: 'King\'s Gambit' },
    'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R': { eco: 'C42', name: 'Petrov Defense' },
    'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R': { eco: 'C60', name: 'Ruy Lopez' },
    'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R': { eco: 'C70', name: 'Ruy Lopez Morphy' },
    'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R': { eco: 'C50', name: 'Italian Game' },
    'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R': { eco: 'C50', name: 'Giuoco Piano' },
    'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R': { eco: 'C55', name: 'Two Knights Defense' },
    'r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R': { eco: 'C44', name: 'Scotch Game' },
    'r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R': { eco: 'C47', name: 'Four Knights Game' },
    'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR': { eco: 'D06', name: 'Queen\'s Gambit' },
    'rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR': { eco: 'D30', name: 'Queen\'s Gambit Declined' },
    'rnbqkbnr/ppp1pppp/8/8/2pP4/8/PP2PPPP/RNBQKBNR': { eco: 'D20', name: 'Queen\'s Gambit Accepted' },
    'rnbqkbnr/pp2pppp/2p5/3p4/2PP4/8/PP2PPPP/RNBQKBNR': { eco: 'D10', name: 'Slav Defense' },
    'rnbqkbnr/ppp1pppp/8/3p4/3P1B2/8/PPP1PPPP/RN1QKBNR': { eco: 'D02', name: 'London System' },
    'rnbqkb1r/ppp1pppp/5n2/3p4/3P1B2/5N2/PPP1PPPP/RN1QKB1R': { eco: 'D02', name: 'London System' },
    'rnbqkb1r/pppppp1p/5np1/8/2PP4/8/PP2PPPP/RNBQKBNR': { eco: 'E60', name: 'King\'s Indian Defense' },
    'rnbqkb1r/pppppp1p/5np1/8/2PP4/2N5/PP2PPPP/R1BQKBNR': { eco: 'E60', name: 'King\'s Indian Defense' },
    'rnbqkb1r/ppp1pp1p/5np1/3p4/2PP4/2N5/PP2PPPP/R1BQKBNR': { eco: 'D80', name: 'Grunfeld Defense' },
    'rnbqk2r/pppp1ppp/4pn2/8/1bPP4/2N5/PP2PPPP/R1BQKBNR': { eco: 'E20', name: 'Nimzo-Indian Defense' },
    'rnbqkb1r/p1pp1ppp/1p2pn2/8/2PP4/5N2/PP2PPPP/RNBQKB1R': { eco: 'E12', name: 'Queen\'s Indian Defense' },
    'rnbqkb1r/pp1p1ppp/4pn2/2p5/2PP4/8/PP2PPPP/RNBQKBNR': { eco: 'A60', name: 'Benoni Defense' },
    'rnbqkbnr/ppppp1pp/8/5p2/3P4/8/PPP1PPPP/RNBQKBNR': { eco: 'A80', name: 'Dutch Defense' }
  };

  function cloneGrid(grid) {
    return grid.map(row => row.slice());
  }

  function pieceColor(p) {
    if (!p) return null;
    return p === p.toUpperCase() ? 'w' : 'b';
  }

  function gridToFen(grid) {
    if (!grid) return null;
    const rows = grid.map(row => {
      let fen = '';
      let empty = 0;
      for (let i = 0; i < 8; i++) {
        const cell = row[i];
        if (!cell) {
          empty++;
        } else {
          if (empty) { fen += empty; empty = 0; }
          fen += cell;
        }
      }
      if (empty) fen += empty;
      return fen;
    });
    return rows.join('/');
  }

  function fenToGrid(fen) {
    if (!fen || typeof fen !== 'string') return null;
    const placement = fen.trim().split(/\s+/)[0];
    const rows = placement.split('/');
    if (rows.length !== 8) return null;

    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    for (let r = 0; r < 8; r++) {
      let c = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') {
          c += parseInt(ch, 10);
        } else if ('pnbrqkPNBRQK'.includes(ch)) {
          if (c > 7) return null;
          grid[r][c] = ch;
          c++;
        } else {
          return null;
        }
      }
      if (c !== 8) return null;
    }
    return grid;
  }

  function uciToSquares(uci) {
    if (!uci || typeof uci !== 'string' || uci.length < 4) return null;
    const f1 = FILES.indexOf(uci[0]);
    const r1 = parseInt(uci[1], 10) - 1;
    const f2 = FILES.indexOf(uci[2]);
    const r2 = parseInt(uci[3], 10) - 1;
    if (f1 < 0 || f2 < 0 || r1 < 0 || r1 > 7 || r2 < 0 || r2 > 7) return null;
    return {
      from: { file: f1, rank: r1 },
      to: { file: f2, rank: r2 },
      promotion: uci[4] ? uci[4].toLowerCase() : null
    };
  }

  function canPieceReach(grid, fromRow, fromCol, toRow, toCol, pieceUpper, color) {
    const dr = toRow - fromRow;
    const dc = toCol - fromCol;
    const adr = Math.abs(dr);
    const adc = Math.abs(dc);

    if (pieceUpper === 'N') {
      return (adr === 2 && adc === 1) || (adr === 1 && adc === 2);
    }
    if (pieceUpper === 'K') {
      return adr <= 1 && adc <= 1 && (adr + adc > 0);
    }
    if (pieceUpper === 'P') {
      const dir = color === 'w' ? -1 : 1;
      return dr === dir && adc === 1;
    }

    const isDiag = adr === adc && adr > 0;
    const isStraight = (dr === 0 || dc === 0) && (adr + adc > 0);

    if (pieceUpper === 'B' && !isDiag) return false;
    if (pieceUpper === 'R' && !isStraight) return false;
    if (pieceUpper === 'Q' && !isDiag && !isStraight) return false;

    const stepR = dr === 0 ? 0 : (dr > 0 ? 1 : -1);
    const stepC = dc === 0 ? 0 : (dc > 0 ? 1 : -1);
    let r = fromRow + stepR;
    let c = fromCol + stepC;
    while (r !== toRow || c !== toCol) {
      if (grid[r][c] !== null) return false;
      r += stepR;
      c += stepC;
    }
    return true;
  }

  function isKingAttacked(grid, kingColor) {
    const kingChar = kingColor === 'w' ? 'K' : 'k';
    let kr = -1;
    let kc = -1;
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        if (grid[r][c] === kingChar) { kr = r; kc = c; break; }
      }
      if (kr !== -1) break;
    }
    if (kr === -1) return false;

    const enemyColor = kingColor === 'w' ? 'b' : 'w';
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const p = grid[r][c];
        if (!p || pieceColor(p) !== enemyColor) continue;
        if (canPieceReach(grid, r, c, kr, kc, p.toUpperCase(), enemyColor)) {
          return true;
        }
      }
    }
    return false;
  }

  function applyUciAsSan(simGrid, uci) {
    const mv = uciToSquares(uci);
    if (!mv) return uci;

    const fromRow = 7 - mv.from.rank;
    const fromCol = mv.from.file;
    const toRow = 7 - mv.to.rank;
    const toCol = mv.to.file;
    const piece = simGrid[fromRow][fromCol];
    if (!piece) return uci;

    const color = pieceColor(piece);
    const upper = piece.toUpperCase();
    const target = simGrid[toRow][toCol];
    const destSq = `${FILES[toCol]}${mv.to.rank + 1}`;

    let san = '';
    const isCastle = upper === 'K' && Math.abs(toCol - fromCol) === 2;
    const isEnPassant = upper === 'P' && fromCol !== toCol && target === null;
    const isCapture = target !== null || isEnPassant;

    if (isCastle) {
      san = toCol > fromCol ? 'O-O' : 'O-O-O';
      simGrid[toRow][toCol] = piece;
      simGrid[fromRow][fromCol] = null;
      if (toCol > fromCol) {
        simGrid[fromRow][5] = simGrid[fromRow][7];
        simGrid[fromRow][7] = null;
      } else {
        simGrid[fromRow][3] = simGrid[fromRow][0];
        simGrid[fromRow][0] = null;
      }
    } else {
      if (upper === 'P') {
        if (isCapture) san += FILES[fromCol] + 'x';
        san += destSq;
      } else {
        san += upper;
        const others = [];
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            if (r === fromRow && c === fromCol) continue;
            if (simGrid[r][c] === piece && canPieceReach(simGrid, r, c, toRow, toCol, upper, color)) {
              others.push({ r, c });
            }
          }
        }
        if (others.length > 0) {
          const sameFile = others.some(o => o.c === fromCol);
          const sameRank = others.some(o => o.r === fromRow);
          if (!sameFile) san += FILES[fromCol];
          else if (!sameRank) san += (8 - fromRow);
          else san += `${FILES[fromCol]}${8 - fromRow}`;
        }
        if (isCapture) san += 'x';
        san += destSq;
      }

      simGrid[toRow][toCol] = mv.promotion
        ? (color === 'w' ? mv.promotion.toUpperCase() : mv.promotion.toLowerCase())
        : piece;
      simGrid[fromRow][fromCol] = null;

      if (isEnPassant) {
        simGrid[fromRow][toCol] = null;
      }

      if (mv.promotion) {
        san += '=' + mv.promotion.toUpperCase();
      }
    }

    const oppColor = color === 'w' ? 'b' : 'w';
    if (isKingAttacked(simGrid, oppColor)) {
      san += '+';
    }

    return san;
  }

  function formatPvLine(grid, uciMoves, maxMoves = 5) {
    if (!grid || !uciMoves || uciMoves.length === 0) return [];
    const sim = cloneGrid(grid);
    return uciMoves.slice(0, maxMoves).map(m => applyUciAsSan(sim, m));
  }

  function formatSingleMoveSan(grid, uci) {
    if (!grid || !uci) return uci || '';
    return applyUciAsSan(cloneGrid(grid), uci);
  }

  function analyzeBoardTransition(oldGrid, newGrid, castlingLost) {
    const result = { moverColor: null, enPassant: '-', isJump: false };
    if (!oldGrid || !newGrid) return result;

    const disappeared = [];
    const appeared = [];
    let changedCount = 0;

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const oldP = oldGrid[r][c];
        const newP = newGrid[r][c];
        if (oldP !== newP) {
          changedCount++;
          if (oldP && !newP) disappeared.push({ r, c, p: oldP });
          else if (!oldP && newP) appeared.push({ r, c, p: newP });
          else if (oldP && newP) {
            disappeared.push({ r, c, p: oldP });
            appeared.push({ r, c, p: newP });
          }
        }
      }
    }

    if (changedCount === 0 || changedCount > 4) {
      result.isJump = changedCount > 4;
      return result;
    }

    if (castlingLost) {
      if (oldGrid[7][4] === 'K' && newGrid[7][4] !== 'K') { castlingLost.K = true; castlingLost.Q = true; }
      if (oldGrid[7][7] === 'R' && newGrid[7][7] !== 'R') castlingLost.K = true;
      if (oldGrid[7][0] === 'R' && newGrid[7][0] !== 'R') castlingLost.Q = true;
      if (oldGrid[0][4] === 'k' && newGrid[0][4] !== 'k') { castlingLost.k = true; castlingLost.q = true; }
      if (oldGrid[0][7] === 'r' && newGrid[0][7] !== 'r') castlingLost.k = true;
      if (oldGrid[0][0] === 'r' && newGrid[0][0] !== 'r') castlingLost.q = true;
    }

    const appearedColors = new Set(appeared.map(a => pieceColor(a.p)));
    if (appearedColors.size === 1) {
      result.moverColor = [...appearedColors][0];
    }

    if (disappeared.length === 1 && appeared.length === 1) {
      const d = disappeared[0];
      const a = appeared[0];
      if (d.p === 'P' && a.p === 'P' && d.c === a.c && d.r === 6 && a.r === 4) {
        result.enPassant = `${FILES[d.c]}3`;
      } else if (d.p === 'p' && a.p === 'p' && d.c === a.c && d.r === 1 && a.r === 3) {
        result.enPassant = `${FILES[d.c]}6`;
      }
    }

    return result;
  }

  function detectCastlingRights(grid, castlingLost = {}) {
    let c = '';
    if (grid[7][4] === 'K') {
      if (grid[7][7] === 'R' && !castlingLost.K) c += 'K';
      if (grid[7][0] === 'R' && !castlingLost.Q) c += 'Q';
    }
    if (grid[0][4] === 'k') {
      if (grid[0][7] === 'r' && !castlingLost.k) c += 'k';
      if (grid[0][0] === 'r' && !castlingLost.q) c += 'q';
    }
    return c || '-';
  }

  function computeMaterialBalance(grid) {
    if (!grid) return { white: 0, black: 0, diff: 0, label: 'Even' };
    let white = 0;
    let black = 0;
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const p = grid[r][c];
        if (!p) continue;
        const val = PIECE_VALUES[p.toLowerCase()] || 0;
        if (pieceColor(p) === 'w') white += val;
        else black += val;
      }
    }
    const diff = white - black;
    const label = diff === 0 ? 'Even' : (diff > 0 ? `White +${diff}` : `Black +${Math.abs(diff)}`);
    return { white, black, diff, label };
  }

  function cpToWhiteWinPct(whiteCp) {
    const raw = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * whiteCp)) - 1);
    return Math.max(3, Math.min(97, raw));
  }

  function formatEval(scoreType, rawValue, sideToMove) {
    const sideSign = sideToMove === 'w' ? 1 : -1;
    if (scoreType === 'mate') {
      const whiteMate = rawValue * sideSign;
      return {
        text: whiteMate > 0 ? `+M${whiteMate}` : `-M${Math.abs(whiteMate)}`,
        whiteCp: whiteMate > 0 ? 10000 : -10000,
        whitePct: whiteMate > 0 ? 100 : 0,
        isMate: true
      };
    }
    const whiteCp = rawValue * sideSign;
    const pawns = whiteCp / 100;
    return {
      text: (pawns >= 0 ? '+' : '') + pawns.toFixed(1),
      whiteCp,
      whitePct: cpToWhiteWinPct(whiteCp),
      isMate: false
    };
  }

  /**
   * Classify the quality of a played move based on centipawn loss
   * from the perspective of the player who just moved.
   */
  function classifyMoveQuality(prevWhiteCp, currWhiteCp, moverColor) {
    if (typeof prevWhiteCp !== 'number' || typeof currWhiteCp !== 'number') return null;
    if (moverColor !== 'w' && moverColor !== 'b') return null;

    // Clamp extreme mate scores so winning-to-still-winning isn't falsely flagged
    const clamp = (v) => Math.max(-1200, Math.min(1200, v));
    const prevPlayer = moverColor === 'w' ? clamp(prevWhiteCp) : -clamp(prevWhiteCp);
    const currPlayer = moverColor === 'w' ? clamp(currWhiteCp) : -clamp(currWhiteCp);
    const cpLoss = Math.max(0, prevPlayer - currPlayer);

    if (cpLoss <= 20)  return { key: 'best',       label: 'Best',       cpLoss };
    if (cpLoss <= 55)  return { key: 'good',       label: 'Good',       cpLoss };
    if (cpLoss <= 120) return { key: 'inaccuracy', label: 'Inaccuracy', cpLoss };
    if (cpLoss <= 250) return { key: 'mistake',    label: 'Mistake',    cpLoss };
    return { key: 'blunder', label: 'Blunder', cpLoss };
  }

  function detectOpening(piecePlacement) {
    if (!piecePlacement) return null;
    const key = piecePlacement.split(/\s+/)[0];
    return ECO_OPENINGS[key] || null;
  }

  function getBookMove(fen, difficulty, customSkill = 10, rng = Math.random) {
    const isHighSkill =
      difficulty === 'expert' ||
      difficulty === 'extreme' ||
      (difficulty === 'custom' && customSkill >= 16);
    if (!isHighSkill || !fen) return null;

    const parts = fen.split(' ');
    const coreFen = `${parts[0]} ${parts[1]} ${parts[2]}`;
    const candidates = OPENING_BOOK[coreFen];
    if (!candidates || candidates.length === 0) return null;
    return candidates[Math.floor(rng() * candidates.length)];
  }

  function formatNps(nps) {
    if (!nps || nps <= 0) return '';
    if (nps >= 1000000) return `${(nps / 1000000).toFixed(1)}M/s`;
    if (nps >= 1000) return `${Math.round(nps / 1000)}k/s`;
    return `${nps}/s`;
  }

  function buildSparklinePoints(history, width = 224, height = 28) {
    if (!history || history.length === 0) return { line: '', area: '' };
    const pts = history.length === 1 ? [history[0], history[0]] : history;
    const step = width / Math.max(1, pts.length - 1);

    const coords = pts.map((pct, i) => {
      const clamped = Math.max(2, Math.min(98, pct));
      const x = +(i * step).toFixed(1);
      const y = +((1 - clamped / 100) * height).toFixed(1);
      return `${x},${y}`;
    });

    const line = `M ${coords.join(' L ')}`;
    const area = `${line} L ${width},${height} L 0,${height} Z`;
    return { line, area };
  }

  return {
    FILES,
    STARTING_PLACEMENT,
    PIECE_MAP,
    PIECE_VALUES,
    OPENING_BOOK,
    ECO_OPENINGS,
    cloneGrid,
    pieceColor,
    gridToFen,
    fenToGrid,
    uciToSquares,
    canPieceReach,
    isKingAttacked,
    applyUciAsSan,
    formatPvLine,
    formatSingleMoveSan,
    analyzeBoardTransition,
    detectCastlingRights,
    computeMaterialBalance,
    cpToWhiteWinPct,
    formatEval,
    classifyMoveQuality,
    detectOpening,
    getBookMove,
    formatNps,
    buildSparklinePoints
  };
});
