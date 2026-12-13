import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = path.resolve(__dirname, '..', 'engine');

function runUciSession(engineFile, { fen, goCmd, options = [] }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ENGINE_DIR, engineFile)], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let idName = '';
    const supportedOptions = new Set();
    let bestmove = '';
    let lastInfo = '';
    let buf = '';

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${engineFile} timed out`));
    }, 20000);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('id name ')) idName = line.slice(8).trim();
        const optMatch = line.match(/^option name (.+?) type /);
        if (optMatch) supportedOptions.add(optMatch[1]);
        if (line.startsWith('info ') && line.includes(' score ')) lastInfo = line;

        if (line === 'uciok') {
          for (const opt of options) child.stdin.write(opt + '\n');
          child.stdin.write('isready\n');
        } else if (line === 'readyok') {
          child.stdin.write(`position fen ${fen}\n`);
          child.stdin.write(`${goCmd}\n`);
        } else if (line.startsWith('bestmove ')) {
          bestmove = line.split(/\s+/)[1];
          child.stdin.write('quit\n');
        }
      }
    });

    child.on('exit', () => {
      clearTimeout(timer);
      resolve({ idName, supportedOptions, bestmove, lastInfo });
    });

    child.stdin.write('uci\n');
  });
}

describe('Bundled Stockfish 19 Binaries — Live UCI Verification', () => {
  const mateInOneFen = '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1';

  it('Stockfish 19 Multi-Threaded WASM solves mate-in-1 and exposes Threads/Hash/UCI_Elo', async () => {
    const res = await runUciSession('stockfish-19-lite.js', {
      fen: mateInOneFen,
      goCmd: 'go depth 6',
      options: ['setoption name Threads value 2', 'setoption name Hash value 32']
    });
    assert.ok(res.idName.includes('Stockfish 19'), `Unexpected ID: ${res.idName}`);
    assert.ok(res.supportedOptions.has('Threads'));
    assert.ok(res.supportedOptions.has('Hash'));
    assert.ok(res.supportedOptions.has('UCI_LimitStrength'));
    assert.ok(res.supportedOptions.has('UCI_Elo'));
    assert.equal(res.bestmove, 'a1a8', 'Must find back-rank mate Ra8#');
    assert.ok(res.lastInfo.includes('score mate 1'), `Expected mate in 1 info, got: ${res.lastInfo}`);
  });

  it('Stockfish 19 Single-Threaded WASM solves mate-in-1 with MultiPV', async () => {
    const res = await runUciSession('stockfish-19-lite-single.js', {
      fen: mateInOneFen,
      goCmd: 'go depth 6',
      options: ['setoption name MultiPV value 2']
    });
    assert.ok(res.idName.includes('Stockfish 19'));
    assert.equal(res.bestmove, 'a1a8');
  });

  it('Stockfish 19 Pure JS (ASM.js) compatibility build solves mate-in-1', async () => {
    const res = await runUciSession('stockfish-19-asm.js', {
      fen: mateInOneFen,
      goCmd: 'go depth 5'
    });
    assert.ok(res.idName.includes('Stockfish 19'));
    assert.equal(res.bestmove, 'a1a8');
  });
});
