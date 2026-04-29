// Worker wrapper for stockfish.js
// This file is loaded as a Worker and imports stockfish
try {
  importScripts('stockfish.js');
  console.log('[Worker] Stockfish loaded via importScripts');
} catch (err) {
  console.error('[Worker] Failed to import stockfish:', err);
}
