# DeepGambit — Chess AI Assistant

> Chrome Extension yang membantu permainan catur di chess.com dengan AI Stockfish engine.

## ✨ Fitur

### 🎯 5 Difficulty Levels
| Level | Skill | Depth | ELO Approx |
|-------|-------|-------|------------|
| 🌱 Beginner | 2 | 4 | ~1000 |
| ⚔️ Intermediate | 10 | 8 | ~1500 |
| 🏆 Expert | 17 | 14 | ~2200 |
| 💀 Extreme | 20 | 22 | ~3200 |
| ⚙️ Custom | User-set | User-set | Variable |

### 🎮 Play Modes
- **Hint Only** — Menampilkan panah hijau dan highlight di papan catur
- **Auto Move** — AI menggerakkan bidak secara otomatis

### 🧑 Human-Like Simulation
- Random delay yang bisa diatur (1-15 detik)
- Smooth mouse movement dengan easing curve
- Gaussian-distributed timing untuk variasi natural

## 📦 Instalasi

1. Buka `chrome://extensions/` di Google Chrome
2. Aktifkan **Developer mode** (toggle kanan atas)
3. Klik **Load unpacked**
4. Pilih folder `DeepGambit` ini
5. Buka [chess.com](https://chess.com) dan mulai bermain!

## 🎮 Cara Pakai

1. Klik icon DeepGambit di toolbar Chrome
2. Klik tombol **Power** untuk mengaktifkan engine
3. Pilih **difficulty level** yang diinginkan
4. Pilih **play mode** (Hint Only atau Auto Move)
5. Atur **Human Simulation** jika menggunakan Auto Move
6. Mulai bermain di chess.com — AI akan menganalisis posisi secara real-time

## ⚠️ Disclaimer

Extension ini dibuat untuk **tujuan edukasi dan latihan** saja. Penggunaan di permainan rated melawan pemain lain melanggar Terms of Service chess.com dan dapat mengakibatkan akun Anda ditutup.

## 🏗️ Tech Stack

- **Manifest V3** Chrome Extension
- **Stockfish.js** (bundled chess engine)
- **MutationObserver** untuk real-time board tracking
- **Premium Dark Theme** dengan glassmorphism effects
# DeepGambit
