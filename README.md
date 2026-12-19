# ♟️ DeepChess Pro Max — Chess.com 1:1 Game Review & Rust WebAssembly Engine

<p align="center">
  <img src="https://img.shields.io/badge/Rust_WASM-chess__pesto.wasm_(46.7KB)-orange?style=for-the-badge&logo=rust" alt="Rust WASM">
  <img src="https://img.shields.io/badge/Stockfish-19_NNUE_Lite_WASM-81b64c?style=for-the-badge&logo=chessdotcom" alt="Stockfish 19 NNUE">
  <img src="https://img.shields.io/badge/Chess.com_Sync-Live_SSE_%2B_Pub_API-38bdf8?style=for-the-badge" alt="Chess.com Live Sync">
  <img src="https://img.shields.io/badge/Platform-Desktop_%2B_Mobile_Touch-6366f1?style=for-the-badge" alt="Desktop and Mobile Touch">
  <img src="https://img.shields.io/badge/Test_Suites-4_Suites_Passing_100%25-10b981?style=for-the-badge" alt="Tests Passing">
</p>

Ứng dụng phân tích ván đấu cờ vua chuẩn **1:1 Chess.com Game Review**, kết hợp **Stockfish 19 Lite WASM (NNUE)**, lõi đánh giá thế trận viết bằng **Rust WebAssembly (`chess_pesto.wasm`)**, đồng bộ **Realtime từ Chess.com** qua Server-Sent Events (SSE) & Published Data API, cùng giao diện **Desktop & Mobile Touch Drag-and-Drop** mượt mà không giật khung hình.

---

## 🏗️ Kiến Trúc Hệ Thống

```mermaid
flowchart LR
    UI["Browser UI (Desktop & Mobile Touch)"] -->|SSE /api/chesscom/realtime/stream| Express["Node.js / Express Proxy (server.js)"]
    UI -->|Import URL / Live Sync| Express
    UI -->|Web Worker UCI| SF["Stockfish 19 NNUE WASM (Depth 18 / MultiPV=2)"]
    UI -->|4KB Shared IO Buffer| Rust["Rust WebAssembly (chess_pesto.wasm)"]
    Express -->|Published Data API + Callback + AbortSignal Timeout| ChessCom["https://api.chess.com/pub/ & chess.com"]
    Express -->|Game Export API| Lichess["https://lichess.org/game/export/"]
```

---

## ✨ Tính Năng Cốt Lõi (Chuẩn 1:1 Chess.com)

### 1. 🦀 Động Cơ Kép: Rust WebAssembly + Stockfish 19 NNUE
- **Rust WASM Core ([rust-engine/src/lib.rs](rust-engine/src/lib.rs))**:
  - Viết thuần Rust không phụ thuộc crate ngoài (`opt-level = 3`, `lto = true`, `wasm32-unknown-unknown`), kích thước siêu gọn **~46.7 KB**.
  - Cung cấp bộ sinh nước đi hợp lệ FIDE đầy đủ (nhập thành, bắt tốt qua đường, phong cấp), hàm đánh giá **PeSTO Tapered MG/EG**, tìm 2 nước tối ưu (`analyze_best_two_from_fen`) và tìm kiếm tĩnh chiến thuật **Alpha-Beta Quiescence** sắp xếp MVV-LVA (`quiescence_from_fen`, `analyze_best_two_tactical_from_fen`).
  - Giao tiếp zero-allocation qua vùng đệm tuyến tính `IO_BUF` 4KB, đạt tốc độ **nhanh hơn 49.9 lần** so với bản JS thuần khi chấm toàn bộ nước đi hợp lệ ván 42-ply (`8.19ms` vs `408.16ms`) với sai số **0/42 ply** (`evalMismatches = 0`).
- **Stockfish 19 Lite WASM (NNUE) — Parallel Web Worker Pool**:
  - Chạy nền qua pool nhiều Web Worker (`evaluateBatchAsync`) với `MultiPV=2`, lọc bỏ giá trị `lowerbound`/`upperbound`, gom cặp PV theo đúng độ sâu (`_extractBestTwoFromDepths`), đồng bộ lệnh `stop` + `isready` trước mỗi thế cờ.
  - Tính **điểm kỳ vọng Logistic chuẩn Chess.com** (`StockfishEngine.cpToWinChance`): $\text{WinChance}(cp) = 50 + 50 \cdot \left(\frac{2}{1 + e^{-0.00368208 \cdot cp}} - 1\right)$ (ép `[5%, 95%]` cho thế cờ thường, `0%/100%` khi có chiếu hết bắt buộc), khắc phục hiện tượng bão hòa WDL của Stockfish 3500 Elo.
  - Khi ván đấu có `accuracies` chính thức từ Chess.com, ứng dụng giữ nguyên số liệu gốc; trường hợp phân tích PGN ngoài, công thức dự phòng được hiệu chuẩn trên 5 ván thực tế (`103.1668 * exp(-0.16 * loss) - 3.1669`, trung bình cộng không trọng số, Leave-One-Game-Out CV RMSE `7.54`).
  - Khắc phục triệt để API `chess.js v1.4.0` (`isCheckmate()`, `inCheck()`), sửa thuật toán phát hiện đòn **Fork** (lật lượt FEN sau nước đi), **Pin / Skewer / Discovered Attack** (kiểm tra đúng trục Tượng/Xe/Hậu), và xử lý chiếu hết `mateInWhite` chính xác.

### 2. 🎯 Phân Loại 11 Hạng Mục (Expected Points V2) & Trợ Lý Coach Danny
| Ký Hiệu | Phân Loại | Điều Kiện (`WinDrop` Expected Points V2) |
| :--- | :--- | :--- |
| `!!` | **Thiên tài (Brilliant)** | Thí quân thực thụ + Nước tốt nhất + Giữ ưu thế |
| `!` | **Tuyệt (Great)** | Nước duy nhất cứu ván / thắng cuộc (chênh lệch nước thứ 2 lớn) |
| `!?` | **Khó nhằn (Interesting)** | Nước cờ sắc bén / gây khó dễ cho đối thủ |
| `📖` | **Chủ đề sách (Book)** | Nằm trong cây khai cuộc lý thuyết theo thế cờ (`getBookMoves`) |
| `★` | **Tốt nhất (Best)** | Trùng phương án tối ưu của Engine hoặc nước chiếu hết (`#`) |
| `👍` | **Tuyệt vời (Good)** | Sụt giảm cực nhỏ |
| `✓` | **Tốt (Solid)** | An toàn ($\Delta < 5.0\%$) |
| `?!` | **Không chính xác (Inaccuracy)** | Suy giảm nhẹ ($5.0\% \le \Delta < 10.0\%$) |
| `?` | **Sai lầm (Mistake)** | Mất ưu thế đáng kể ($10.0\% \le \Delta < 20.0\%$) |
| `✕` | **Bỏ lỡ (Miss)** | Đang thắng nhưng bỏ lỡ chiến thắng hoặc bỏ lỡ chiếu hết bắt buộc (`missedMate`) |
| `??` | **Sai lầm ngớ ngẩn (Blunder)** | Mất quân nặng hoặc đảo chiều thế trận ($\Delta \ge 20.0\%$) |

- **Mũi tên & đồ họa chuẩn Chess.com**: Chỉ vẽ mũi tên xanh lá chỉ nước tốt nhất khi gặp lỗi (`?!`, `?`, `✕`, `??`) và mũi tên cam (`#f59e0b`) cho đòn thí quân `!!`; **mũi tên chữ L 90° chuẩn cho quân Mã**, loại bỏ chấm tròn trung gian; logo SVG bàn cờ trong suốt (Quân Tốt xanh 3D + chữ trắng `Chess.com`).
- **Tương tác bàn cờ & công cụ phân tích**:
  - **Vẽ chú thích chuột phải** (`userArrows`, `userHighlights`, hỗ trợ phím `Shift`/`Alt`/`Ctrl` đổi màu).
  - **Thử lại nước lỗi** (`#btnRetryMove`, phím `R`) và **biểu đồ Eval có tooltip di chuột** (`#chartHoverTooltip`).
  - **Xếp hạng ván cờ (`Game Rating`)**: Neo theo Elo thực của từng kỳ thủ (`calculatePerformanceRating`), xử lý an toàn trường hợp độ chính xác `0%`.
  - **Hộp cài đặt (`#settingsModal`)**: 4 chủ đề bàn cờ (`green`, `wood`, `blue`, `walnut`), chọn độ sâu Stockfish (`12 / 18 / 20`) tự động phân tích lại ván hiện tại, bật/tắt âm thanh/giọng đọc/mũi tên/tự dán PGN, sao chép PGN/FEN và xóa cache Stockfish 19.
  - **Tự động nhận diện dán PGN / URL** (`autoPaste`) để phân tích ngay.

### 3. ⚡ Tốc Độ Tải, Nén Gzip & Cache Phân Tầng
- **Nén Gzip** trong `server.js` (mức 6) giúp giảm dung lượng truyền tải JS/CSS/HTML.
- **Cache phân tầng**: `public, max-age=86400, immutable` cho tài nguyên nhị phân tĩnh (`.wasm`, `.svg`, `.png`, `.jpg`, `.ico`, `.woff2`) và `no-store` cho `.js`, `.css`, `.html` để không bao giờ kẹt giao diện cũ.
- **Cache Stockfish 19 bền vững (`localStorage`: `deepchess_sf_cache_v4`)**: Nạp lại tức thì các ván đã phân tích, có nút `#btnClearSfCache` để xóa thủ công.

### 4. ⚡ Đồng Bộ Realtime Từ Chess.com (`Live Sync`)
- Nút **Live** trên thanh điều hướng kết nối **Server-Sent Events** (`/api/chesscom/realtime/stream`) giữ nhịp trạng thái động cơ + Daily Puzzle từ Chess.com.
- Bấm **Live** để kéo tức thì ván đấu mới nhất vừa kết thúc trên Chess.com của kỳ thủ đang xem (hoặc kỳ thủ gõ vào ô tìm kiếm như `hikaru`, `magnuscarlsen`, `vickyntd`).

### 5. 📱 Tối Ưu Toàn Diện Desktop & Mobile Touch
- **Mobile Touch Drag-and-Drop**: Hỗ trợ kéo-thả quân cờ bằng cảm ứng (`touchstart` / `touchmove` / `touchend` + bóng quân cờ `touch-drag-ghost` bám ngón tay) và chặn cuộn trang khi thao tác bàn cờ (`touch-action: none`).
- **Responsive Co Dãn Đồng Bộ**: Thanh điều hướng `.chesscom-top-nav`, bàn cờ `--board-size`, thanh Eval Bar và thẻ kỳ thủ co dãn khít màn hình từ Desktop rộng, cửa sổ chia đôi (861px–1100px) đến điện thoại nhỏ (`<= 580px`), nút bấm đạt chuẩn vùng chạm tối thiểu `44px` và hỗ trợ `viewport-fit=cover` cho tai thỏ/Dynamic Island.

---

## 🚀 Cài Đặt, Biên Dịch Rust WASM & Khởi Chạy

### Yêu cầu môi trường
- **Node.js** `>= 18.x` (đã xác minh trên `v26.8.1`)
- **Rust Toolchain** *(chỉ cần nếu tự biên dịch lại lõi WASM)*: `rustc` + `cargo` với target `wasm32-unknown-unknown`

### Chạy ứng dụng ngay
```powershell
cd chess-trainer
npm install
npm start
# Mở trình duyệt tại: http://localhost:7777
# Hoặc mở trực tiếp ván đấu: http://localhost:7777/game/live/188647699041
```

### Biên dịch lại lõi Rust WebAssembly (tùy chọn)
```powershell
rustup target add wasm32-unknown-unknown
cd chess-trainer/rust-engine
cargo build --target wasm32-unknown-unknown --release
Copy-Item "target\wasm32-unknown-unknown\release\chess_pesto.wasm" "..\public\engine\chess_pesto.wasm" -Force
```

---

## 🌐 Tham Chiếu API Backend (`server.js`)

| Method | Endpoint | Mô Tả |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Kiểm tra trạng thái server, Stockfish 19 và danh sách endpoint |
| `POST` | `/api/import-game` | Nạp ván đấu từ URL Chess.com / Lichess, username hoặc Raw PGN |
| `GET` | `/api/chesscom/realtime/stream` | Luồng SSE realtime giữ kết nối, trạng thái engine & Daily Puzzle |
| `GET` | `/api/chesscom/realtime/latest/:username` | Kéo ván đấu live mới nhất từ Chess.com cho kỳ thủ `:username` |
| `GET` | `/api/chesscom/player/:username` | Hồ sơ kỳ thủ Chess.com Published Data API |
| `GET` | `/api/chesscom/player/:username/stats` | Chỉ số Rapid / Blitz / Bullet / Daily |
| `GET` | `/api/chesscom/leaderboards` | Bảng xếp hạng GM thế giới theo từng thể thức |
| `GET` | `/api/chesscom/puzzle` | Thế cờ đố hàng ngày chính thức từ Chess.com |
| `GET` | `/api/chesscom/pub/*` | Universal passthrough proxy có bộ nhớ đệm LRU (`ttlMs`) |
| `GET` | `/api/proxy-image?url=...` | Proxy ảnh đại diện với header `Cross-Origin-Resource-Policy: cross-origin` |

---

## 🧪 Bộ Kiểm Thử Tự Động (4 Test Suites)

```powershell
cd chess-trainer

# 1. Bộ kiểm thử chính (25 phần: DOM, API, Stockfish 19 NNUE, phân loại nước đi, Parity ván GM)
node test-suite.js

# 2. Kiểm toán giao diện & biên lỗi khắt khe (4 phần: Toast, thuần Việt, Error 400, CSS)
node test-judge-extreme.js

# 3. Phân tích đa ván đấu & đòn chiến thuật (7 phần: Fork, Skewer, Outpost, 120-ply)
node test-multi-game-analysis.js

# 4. Kiểm thử vệ sinh mã nguồn, Gzip, cache phân tầng, Logistic curve, Rust WASM parity & Mobile UX
node test-deep-hygiene.js
```
