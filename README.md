# DeepGambit — Stockfish 19 Chess Assistant (v2.2)

Chrome Extension untuk analisis dan latihan catur real-time di `chess.com`, ditenagai **Stockfish 19 NNUE WebAssembly** (Multi-Threaded & Single-Threaded) dengan fallback Pure JS otomatis.

## Arsitektur Engine

DeepGambit menjalankan Stockfish 19 di dalam **MV3 Offscreen Document** terisolasi (`COOP: same-origin`, `COEP: require-corp`, dan `'wasm-unsafe-eval'`), sehingga tidak terblokir CSP `chess.com` dan mendukung `SharedArrayBuffer` multi-threading:

| Engine Build | Runtime | Threads | Ukuran | Peran |
|---|---|---|---|---|
| **SF19 NNUE Multi-Thread** | WebAssembly + `SharedArrayBuffer` | 1–8 threads | ~1.7 MB | Default tercepat |
| **SF19 NNUE Single-Thread** | WebAssembly | 1 thread | ~1.8 MB | Fallback otomatis jika multi-thread tidak tersedia |
| **SF19 Lite Pure JS** | ASM.js | 1 thread | ~3.2 MB | Kompatibilitas universal tanpa WebAssembly |

- **Automatic Fallback Cascade**: `SF19 Multi-Thread` → `SF19 Single-Thread` → `SF19 Pure JS`.
- **Konfigurasi Langsung**: Atur engine build, CPU threads (1–8), Hash Table (16–128 MB), dan MultiPV (1–5) dari tab **Engine and display** di popup.

## Level Kekuatan

| Level | Kalibrasi Stockfish 19 | Depth | Move Time | ELO Approx |
|---|---|---|---|---|
| Beginner | `UCI_Elo 1320` | 8 | 350 ms | ~1320 |
| Intermediate | `UCI_Elo 1650` | 12 | 800 ms | ~1650 |
| Expert | `UCI_Elo 2300` | 18 | 1400 ms | ~2300 |
| Extreme | Full NNUE Strength | 24 | 2400 ms | ~3500+ |
| Custom | Manual `Skill Level` (0–20) | 1–26 | Auto | Variable |

## Fitur Utama (v2.2)

- **ECO Opening Recognition** — Mendeteksi 40+ pembukaan klasik secara otomatis (mis. `B20 · Sicilian Defense`, `C60 · Ruy Lopez`, `D30 · Queen's Gambit Declined`) di HUD dan popup.
- **Live Advantage Sparkline** — Grafik evaluasi White vs Black per langkah langsung di dalam floating HUD.
- **Move Quality Tags** — Klasifikasi otomatis kualitas langkah yang baru dimainkan (`Best`, `Good`, `Inaccuracy`, `Mistake`, `Blunder`) berdasarkan centipawn loss.
- **Material Balance & One-Click FEN Copy** — Menampilkan selisih materi (`White +3`, `Even`) serta tombol salin FEN di HUD dan popup; klik baris MultiPV untuk menyalin notasi SAN-nya.
- **Notasi SAN & Multi-Line Arrows** — Kandidat langkah ditampilkan dalam Standard Algebraic Notation (`Nf3`, `O-O`, `exd5`, `Nbd2`, `e8=Q+`), dengan panah berwarna per peringkat, jalur siku untuk kuda, dan hover-to-preview.
- **Live Eval & Opponent Threat Arrows** — Evaluasi tetap berjalan saat giliran lawan dan menandai ancaman terkuat dengan panah putus-putus merah (Auto Move tidak pernah aktif di giliran lawan).
- **Race-Free UCI Queue & Multi-Signal Tracking** — Antrean `stop` → `bestmove` tanpa race condition, deteksi warna pemain (termasuk endgame rank kosong), deteksi giliran multi-sinyal, hak rokade dinamis, dan en passant FEN.
- **Human-Like Auto Move** — Delay distribusi Gaussian dan lintasan kursor melengkung.
- **Tournament-Slate UI** — Popup bertab (**Play** / **Engine and display**) dan HUD geser dengan palet warm-graphite tenang, tipografi monospace tabular, dan kontras WCAG AA.

## Keyboard Shortcuts

- **Ctrl+Shift+G** — Toggle DeepGambit engine on/off
- **Alt+Shift+G** — Paksa analisis ulang posisi papan saat ini

## Struktur Proyek

```text
Gambit/
├── manifest.json            # Konfigurasi MV3, COOP/COEP, CSP, shortcuts
├── background.js            # Service worker, badge, dan port relay ke offscreen
├── lib/
│   └── chess-core.js        # Logic catur murni (FEN, SAN, ECO, material, eval)
├── offscreen/
│   ├── offscreen.html       # Host dokumen offscreen terisolasi
│   └── offscreen.js         # Manajemen worker Stockfish 19 & auto-fallback
├── engine/
│   ├── stockfish-19-lite.{js,wasm}
│   ├── stockfish-19-lite-single.{js,wasm}
│   ├── stockfish-19-asm.js
│   └── Copying.txt          # Lisensi GPL v3 Stockfish
├── content/
│   ├── content.js           # Pembaca papan chess.com, overlay, HUD, auto-move
│   └── overlay.css          # Styling highlight, panah SVG, dan floating HUD
├── popup/
│   ├── popup.html           # Popup bertab (Play / Engine and display)
│   ├── popup.css            # Styling tournament-slate
│   └── popup.js             # Sinkronisasi pengaturan & telemetri tab aktif
└── tests/
    ├── chess-core.test.mjs  # Unit test FEN, SAN, ECO, material, eval, quality
    ├── engine-uci.test.mjs  # Verifikasi UCI langsung ke 3 binary Stockfish 19
    └── extension-e2e.test.mjs # Integration test background + offscreen + content
```

## Instalasi

1. Buka `chrome://extensions/` di Google Chrome
2. Aktifkan **Developer mode**
3. Klik **Load unpacked** dan pilih folder `Gambit`
4. Buka [chess.com](https://www.chess.com) dan aktifkan DeepGambit

## Testing

Memerlukan Node.js 18+ (menggunakan built-in `node:test`, tanpa dependency eksternal):

```bash
# Jalankan seluruh test suite (unit + live Stockfish 19 + end-to-end)
npm test

# Atau jalankan secara terpisah:
npm run test:unit    # Unit test lib/chess-core.js
npm run test:engine  # Uji langsung 3 binary Stockfish 19 via UCI
npm run test:e2e     # Integration test background + offscreen + content script
```

## Disclaimer

Extension ini dibuat untuk **tujuan edukasi, analisis, dan latihan** saja. Penggunaan pada pertandingan rated melawan pemain lain melanggar Terms of Service chess.com dan dapat mengakibatkan penutupan akun. Stockfish 19 dirilis di bawah lisensi GPL v3 ([engine/Copying.txt](engine/Copying.txt)).
