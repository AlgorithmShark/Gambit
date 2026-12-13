import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../lib/chess-core.js');

describe('DeepGambitCore — FEN & Board Grid', () => {
  it('round-trips standard starting FEN cleanly', () => {
    const grid = Core.fenToGrid(Core.STARTING_PLACEMENT);
    assert.ok(grid);
    assert.equal(grid.length, 8);
    assert.equal(grid[0][0], 'r');
    assert.equal(grid[7][4], 'K');
    assert.equal(Core.gridToFen(grid), Core.STARTING_PLACEMENT);
  });

  it('rejects malformed FEN strings', () => {
    assert.equal(Core.fenToGrid(''), null);
    assert.equal(Core.fenToGrid('8/8/8'), null);
    assert.equal(Core.fenToGrid('9/8/8/8/8/8/8/8'), null);
    assert.equal(Core.fenToGrid('rnbqkbnx/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR'), null);
  });

  it('parses UCI moves including promotions and rejects invalid inputs', () => {
    assert.deepEqual(Core.uciToSquares('e2e4'), {
      from: { file: 4, rank: 1 },
      to: { file: 4, rank: 3 },
      promotion: null
    });
    assert.deepEqual(Core.uciToSquares('e7e8Q'), {
      from: { file: 4, rank: 6 },
      to: { file: 4, rank: 7 },
      promotion: 'q'
    });
    assert.equal(Core.uciToSquares('z9a1'), null);
    assert.equal(Core.uciToSquares('e2'), null);
  });
});

describe('DeepGambitCore — SAN Move Formatting', () => {
  it('formats standard opening PV sequences in SAN', () => {
    const grid = Core.fenToGrid(Core.STARTING_PLACEMENT);
    const san = Core.formatPvLine(grid, ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4'], 6);
    assert.deepEqual(san, ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4']);
  });

  it('formats kingside and queenside castling', () => {
    const grid = Core.fenToGrid('r3k2r/8/8/8/8/8/8/R3K2R');
    assert.equal(Core.formatSingleMoveSan(grid, 'e1g1'), 'O-O');
    assert.equal(Core.formatSingleMoveSan(grid, 'e1c1'), 'O-O-O');
    assert.equal(Core.formatSingleMoveSan(grid, 'e8g8'), 'O-O');
    assert.equal(Core.formatSingleMoveSan(grid, 'e8c8'), 'O-O-O');
  });

  it('formats en passant captures and removes captured pawn during PV simulation', () => {
    const grid = Core.fenToGrid('4k3/8/8/3pP3/8/8/8/4K3');
    const sim = Core.cloneGrid(grid);
    const san = Core.applyUciAsSan(sim, 'e5d6');
    assert.equal(san, 'exd6');
    assert.equal(sim[3][3], null, 'Captured black pawn on d5 must be removed');
    assert.equal(sim[2][3], 'P', 'White pawn should occupy d6');
  });

  it('disambiguates pieces by file, rank, and square', () => {
    // Two knights on b1 and f3 can both reach d2 -> file disambiguation
    const fileDisambig = Core.fenToGrid('4k3/8/8/8/8/5N2/8/1N2K3');
    assert.equal(Core.formatSingleMoveSan(fileDisambig, 'b1d2'), 'Nbd2');

    // Two rooks on a1 and a8 can both reach a4 -> rank disambiguation
    const rankDisambig = Core.fenToGrid('R7/4k3/8/8/8/8/8/R3K3');
    assert.equal(Core.formatSingleMoveSan(rankDisambig, 'a1a4'), 'R1a4');

    // Three queens on a1, a4, d1 can all reach d4 -> full square disambiguation Qa1d4
    const fullDisambig = Core.fenToGrid('6k1/8/8/8/Q7/8/8/Q2QK3');
    assert.equal(Core.formatSingleMoveSan(fullDisambig, 'a1d4'), 'Qa1d4');
  });

  it('formats promotions and check indicators accurately', () => {
    const grid = Core.fenToGrid('3k4/4P3/8/8/8/8/8/4K3');
    assert.equal(Core.formatSingleMoveSan(grid, 'e7e8q'), 'e8=Q+');
    assert.equal(Core.formatSingleMoveSan(grid, 'e7e8n'), 'e8=N');
  });
});

describe('DeepGambitCore — Board Transitions, Castling & En Passant', () => {
  it('detects mover color and en passant square on 2-square pawn push', () => {
    const start = Core.fenToGrid(Core.STARTING_PLACEMENT);
    const afterE4 = Core.fenToGrid('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');
    const castlingLost = { K: false, Q: false, k: false, q: false };

    const t1 = Core.analyzeBoardTransition(start, afterE4, castlingLost);
    assert.equal(t1.moverColor, 'w');
    assert.equal(t1.enPassant, 'e3');
    assert.equal(t1.isJump, false);

    const afterC5 = Core.fenToGrid('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR');
    const t2 = Core.analyzeBoardTransition(afterE4, afterC5, castlingLost);
    assert.equal(t2.moverColor, 'b');
    assert.equal(t2.enPassant, 'c6');
  });

  it('tracks castling right loss when king or rook leaves home square', () => {
    const g1 = Core.fenToGrid('r3k2r/8/8/8/8/8/8/R3K2R');
    const g2 = Core.fenToGrid('r3k2r/8/8/8/8/8/8/R3K1R1'); // h1 rook moved to g1
    const lost = { K: false, Q: false, k: false, q: false };

    Core.analyzeBoardTransition(g1, g2, lost);
    assert.equal(lost.K, true);
    assert.equal(lost.Q, false);
    assert.equal(Core.detectCastlingRights(g1, lost), 'Qkq');
  });

  it('flags multi-piece jumps (>4 changed squares) as game resets', () => {
    const start = Core.fenToGrid(Core.STARTING_PLACEMENT);
    const endgame = Core.fenToGrid('8/4k3/8/8/8/8/4K3/8');
    const t = Core.analyzeBoardTransition(start, endgame, { K: false, Q: false, k: false, q: false });
    assert.equal(t.isJump, true);
  });
});

describe('DeepGambitCore — Openings, Material, Eval & Move Quality', () => {
  it('recognizes classic ECO openings by board placement', () => {
    assert.deepEqual(
      Core.detectOpening('rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR'),
      { eco: 'B20', name: 'Sicilian Defense' }
    );
    assert.deepEqual(
      Core.detectOpening('r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R'),
      { eco: 'C60', name: 'Ruy Lopez' }
    );
    assert.equal(Core.detectOpening('8/4k3/8/8/8/8/4K3/8'), null);
  });

  it('returns opening book moves only for high-skill difficulties', () => {
    const startFen = `${Core.STARTING_PLACEMENT} w KQkq - 0 1`;
    assert.equal(Core.getBookMove(startFen, 'beginner'), null);
    assert.equal(Core.getBookMove(startFen, 'intermediate'), null);
    assert.equal(Core.getBookMove(startFen, 'custom', 10), null);
    assert.ok(['e2e4', 'd2d4', 'c2c4', 'g1f3'].includes(Core.getBookMove(startFen, 'expert', 10, () => 0)));
    assert.ok(['e2e4', 'd2d4', 'c2c4', 'g1f3'].includes(Core.getBookMove(startFen, 'custom', 18, () => 0.5)));
  });

  it('computes accurate material balance', () => {
    const even = Core.computeMaterialBalance(Core.fenToGrid(Core.STARTING_PLACEMENT));
    assert.equal(even.diff, 0);
    assert.equal(even.label, 'Even');

    const whiteUpRook = Core.computeMaterialBalance(Core.fenToGrid('4k3/8/8/8/8/8/8/R3K3'));
    assert.equal(whiteUpRook.diff, 5);
    assert.equal(whiteUpRook.label, 'White +5');

    const blackUpQueen = Core.computeMaterialBalance(Core.fenToGrid('3qk3/8/8/8/8/8/8/4K3'));
    assert.equal(blackUpQueen.diff, -9);
    assert.equal(blackUpQueen.label, 'Black +9');
  });

  it('normalizes Stockfish side-to-move scores to White convention', () => {
    const wPlus = Core.formatEval('cp', 140, 'w');
    assert.equal(wPlus.text, '+1.4');
    assert.ok(wPlus.whitePct > 60 && wPlus.whitePct < 90);

    // Black side-to-move +150cp means Black is winning (-1.5 in White convention)
    const bPlus = Core.formatEval('cp', 150, 'b');
    assert.equal(bPlus.text, '-1.5');
    assert.ok(bPlus.whitePct < 40);

    const mateBlack = Core.formatEval('mate', 2, 'b');
    assert.equal(mateBlack.text, '-M2');
    assert.equal(mateBlack.whitePct, 0);
  });

  it('classifies move quality accurately for both White and Black', () => {
    assert.equal(Core.classifyMoveQuality(40, 35, 'w').key, 'best');
    assert.equal(Core.classifyMoveQuality(40, -5, 'w').key, 'good');
    assert.equal(Core.classifyMoveQuality(40, -50, 'w').key, 'inaccuracy');
    assert.equal(Core.classifyMoveQuality(40, -140, 'w').key, 'mistake');
    assert.equal(Core.classifyMoveQuality(40, -320, 'w').key, 'blunder');

    // Black moves from -50 (good for Black) to +300 (blunder for Black)
    assert.equal(Core.classifyMoveQuality(-50, 300, 'b').key, 'blunder');
    // Black improves position -> best
    assert.equal(Core.classifyMoveQuality(20, -40, 'b').key, 'best');
  });

  it('formats NPS and builds valid sparkline SVG paths', () => {
    assert.equal(Core.formatNps(850), '850/s');
    assert.equal(Core.formatNps(245000), '245k/s');
    assert.equal(Core.formatNps(1350000), '1.4M/s');

    const sp = Core.buildSparklinePoints([50, 62, 40, 80], 224, 24);
    assert.ok(sp.line.startsWith('M 0,'));
    assert.ok(sp.area.endsWith('L 224,24 L 0,24 Z'));
  });
});
