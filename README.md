<div align="center">

<img src="docs/images/hero-banner.jpg" alt="Discord Smart Ticket System Banner" width="100%" />

# ⚡ Discord Smart Ticket System

**Trung tâm điều hành hỗ trợ, AI đa nhà cung cấp, Broadcast Changelog Studio và quản trị cộng đồng cho máy chủ Discord & Minecraft.**

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518.18.0-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.js.org/)
[![Vue 3](https://img.shields.io/badge/Vue-3%20%2B%20Vite%205-4FC08D?style=for-the-badge&logo=vue.js&logoColor=white)](https://vuejs.org/)
[![Prisma](https://img.shields.io/badge/Prisma-5%20%2B%20SQLite-2D3748?style=for-the-badge&logo=prisma&logoColor=white)](https://www.prisma.io/)
[![AI Providers](https://img.shields.io/badge/AI-OpenRouter%20%7C%20MiniMax%20%7C%20Claude-F59E0B?style=for-the-badge)](#3-ticket-đa-cụm-smartlearn--ai-đa-nhà-cung-cấp)

[Kiến trúc](#2-kiến-trúc-hệ-thống) •
[Ticket & AI](#3-ticket-đa-cụm-smartlearn--ai-đa-nhà-cung-cấp) •
[Changelog Studio](#4-broadcast-changelog-studio--ai-summary-đa-ảnh) •
[Cộng đồng & Watchdog](#5-cộng-đồng-level-chat-chatgames--anti-toxic-watchdog) •
[Cài đặt](#6-cài-đặt--cấu-hình) •
[Tài liệu](#9-tài-liệu-chi-tiết)

</div>

---

## 1. Tổng quan

**Discord Smart Ticket System** hợp nhất **Discord Bot**, **Express API + Socket.IO** và **Vue 3 Web Dashboard** trong một hệ thống duy nhất, giúp đội ngũ quản trị vận hành nhiều cụm máy chủ (Skyblock, SkyFree, SMP, Survival, OneBlock…) hiệu quả, an toàn và trực quan:

- 🎫 **Hỗ trợ Ticket đa cụm**: định tuyến theo danh mục, transcript đầy đủ, gọi staff / đóng gọn gàng, đánh giá sau hỗ trợ.
- 🧠 **AI đa nhà cung cấp**: tích hợp **OpenRouter**, **MiniMax** và **Claude API (`@anthropic-ai/sdk`)** với mã hóa API key theo guild, giới hạn ngân sách và theo dõi token/lỗi runtime.
- 📣 **Broadcast Changelog Studio**: gom nháp theo cụm, tổng hợp bằng **AI Summary**, tự render Banner PNG và **chọn tối đa 5 ảnh trực tiếp từ kênh Discord** (không cần upload link ngoài).
- 🛡️ **Kiểm duyệt & Cộng đồng**: Anti-Toxic Watchdog 2 lớp (Regex + AI), Level Chat & Rank Card, ChatGames và Reset Role đích an toàn.

---

## 2. Kiến trúc hệ thống

<div align="center">
  <img src="docs/images/architecture.jpg" alt="Kiến trúc hệ thống Discord Smart Ticket System" width="100%" />
</div>

| Thành phần | Công nghệ / Mã nguồn | Vai trò chính |
| --- | --- | --- |
| **Discord Bot** | Node.js, `discord.js` v14 · `src/bot/` | Slash commands (`/ticket`, `/changelog`, `/hoi`, `/watchdog`, `/ai-admin`…), xử lý modal/button/select menu, scheduler & DM nhắc việc |
| **Backend API** | Express 4, Socket.IO · `src/api/` | REST API, realtime WebSocket, Discord OAuth2 + JWT, rate limiting, mã hóa AES webhook & API key AI |
| **Web Dashboard** | Vue 3, Pinia, Vue Router, Vite 5 · `src/web/` | Quản lý Ticket, Knowledge/SmartLearn, AI & MiniMax, Claude AI, Changelogs Studio, Banner Generator |
| **Database** | SQLite qua Prisma 5 · `prisma/schema.prisma` | Lưu bền vững cấu hình guild, ticket, transcript, changelog, chi phí/token AI, XP/Level và lịch sử moderation |
| **AI Layer** | OpenRouter, MiniMax, Anthropic SDK · `src/intelligence/` | AI Summary, AI Admin Copilot, Ticket Agent, Private QA, phân loại ngữ cảnh Watchdog, tạo Poster |

```mermaid
flowchart LR
    U[Người chơi & Staff trên Discord] <--> B[Discord Bot · discord.js v14]
    W[Admin trên Web Dashboard · Vue 3] <--> A[Express API + Socket.IO]
    B <--> A
    A <--> D[(SQLite · Prisma 5)]
    A <--> AI[OpenRouter / MiniMax / Claude API]
    B <--> AI
```

---

## 3. Ticket đa cụm, SmartLearn & AI đa nhà cung cấp

<div align="center">
  <img src="docs/images/ticket-ai-pipeline.jpg" alt="Luồng Ticket đa cụm, SmartLearn và Multi-AI" width="100%" />
</div>

### Điểm nổi bật
- **Panel Ticket tinh gọn**: giữ đúng hai thao tác chính **Gọi staff** và **Đóng**, trao đổi trực tiếp trong kênh ticket và quản trị tập trung trên Dashboard.
- **Bản nháp AI an toàn**: bản nháp trả lời AI lưu bền vững để staff xem/sửa/duyệt trước khi gửi; trạng thái `QUEUED` / `UNCERTAIN` được phân tách rõ ràng để tránh gửi trùng.
- **SmartLearn & Knowledge Base**: FAQ trong kênh được chọn dùng knowledge `PUBLIC/PUBLISHED` với ngưỡng chất lượng (`điểm ≥ 0.85`, `chênh ≥ 0.15`), học Q&A từ staff Reply trực tiếp, không gọi embedding nền bừa bãi.
- **Quản lý 3 AI Provider linh hoạt** (API key mã hóa lưu theo guild trong `AiProviderCredential`):

| Provider | Vị trí sử dụng chính | Ghi chú cấu hình |
| --- | --- | --- |
| **Claude API** (`@anthropic-ai/sdk`) | Ticket Agent, Private QA (`/hoi` & tag bot), rà soát ticket, quét ảnh/domain quảng cáo nền, kiểm soát ngân sách ngày/tháng | Quản lý tại `/claude` trên Dashboard & `src/intelligence/providers/anthropic.js` |
| **MiniMax** | Watchdog Lớp 2 (ưu tiên), AI Admin Copilot (`/ai-admin` + quota Coding Plan), hỗ trợ biên tập `/announce`, `/faq`, tạo Poster khuyến mãi | Model mặc định `MiniMax-M3` / `MiniMax-M3.1-Flash`, thinking mặc định tắt |
| **OpenRouter** | Provider đa model cho Admin Copilot, tóm tắt, biên tập Changelog, fallback cho Watchdog & Poster ảnh | Cấu hình qua `OPENROUTER_API_KEY` hoặc lưu mã hóa trên Dashboard |

> `aiAdminOnly` mặc định `true`: các tác vụ model quản trị chỉ chạy khi ADMIN chủ động kích hoạt, chọn nguồn, duyệt nháp và xác nhận áp dụng.

---

## 4. Broadcast Changelog Studio & AI Summary đa ảnh

<div align="center">
  <img src="docs/images/changelog-studio.jpg" alt="Broadcast Changelog Studio và AI Summary chọn nhiều ảnh từ kênh Discord" width="100%" />
</div>

Quy trình biên tập & phát sóng bản cập nhật **100% ngay trong Discord** bằng `/changelog`:

1. **Ghi nhận nhanh theo cụm**: dùng `/changelog ghi` (popup modal) hoặc `/changelog nhanh` (1 dòng có autocomplete) để lưu bản nháp `DRAFT`.
2. **Gom cụm & AI Summary**: mở `/changelog studio` → chọn nhiều bản nháp cụm → bấm **✨ AI Summary** để AI chuẩn hóa tiêu đề, tóm tắt và nội dung Markdown đẹp mắt.
3. **Chọn tối đa 5 ảnh trực tiếp từ kênh Discord** *(mới)*: không cần upload link ngoài!
   - Ngay sau khi bấm **✨ AI Summary**, bot mở trình chọn ảnh lấy trực tiếp từ kênh kho ảnh Discord **`1390995261177987086`** (cấu hình được qua `CHANGELOG_IMAGE_SOURCE_CHANNEL_ID`).
   - Hỗ trợ chọn cùng lúc **1 đến 5 ảnh**: ảnh đầu tiên làm **Banner chính** của Embed, tối đa 4 ảnh còn lại được đính kèm chung vào bài đăng (hiển thị đầy đủ cả khi **🧪 Gửi thử DM**).
   - Hoặc dùng nhanh `/changelog studio lay_anh_kenh:True`, hoặc gõ `moi` / dán ID hoặc link tin nhắn Discord trong modal **🖼️ Banner & Ping**.
4. **Xem trước, Hẹn giờ & Phát sóng**: hỗ trợ gửi thử DM, tự tạo Banner PNG theo theme màu, tự mở Thread thảo luận, ghim bài sau khi đăng, xuất file `.md` và sửa trực tiếp bài đã đăng (**Live Edit**).

---

## 5. Cộng đồng: Level Chat, ChatGames & Anti-Toxic Watchdog

<div align="center">
  <img src="docs/images/community-features.jpg" alt="Level Chat, ChatGames và Anti-Toxic Watchdog 2 lớp" width="100%" />
</div>

| Tính năng | Mô tả |
| --- | --- |
| **🛡️ Anti-Toxic Watchdog 2 lớp** | Lớp 1 (Regex siêu nhanh `<5ms`) + Lớp 2 (AI ngữ cảnh ưu tiên MiniMax, fallback OpenRouter) qua `/watchdog`. Quét spam, invite, domain và ảnh đáng ngờ chạy nền |
| **📈 Level Chat & Rank Card** | Tích lũy XP tự nhiên theo chat, render Rank Card sắc nét bằng `@resvg/resvg-js`, cấu hình role thưởng theo cấp an toàn |
| **🎮 ChatGames** | Mini-game tương tác trực tiếp trong kênh chat giúp giữ nhiệt cộng đồng |
| **🔐 Reset Role đích an toàn** | Công cụ preview / apply / restore để gỡ đúng role mục tiêu (kể cả staff/operator) mà vẫn giữ nguyên role khác và XP |

---

## 6. Cài đặt & Cấu hình

### Yêu cầu hệ thống
- **Node.js** `>= 18.18.0`
- **npm** `>= 9.0.0` (dự án khai báo `npm@10.9.2`)

### Bước 1: Cài đặt dependency & tạo `.env`

```powershell
npm run install:all
```

Sao chép [.env.example](.env.example) thành `.env` và điền thông tin môi trường thực tế:

| Nhóm biến | Biến chính | Mục đích |
| --- | --- | --- |
| **Database** | `DATABASE_URL` | SQLite, ví dụ `file:./data.db` (tính tương đối từ `prisma/`) |
| **Discord Bot** | `BOT_TOKEN`, `CLIENT_ID`, `GUILD_ID` | Bot, Application ID và Guild chính |
| **OAuth2 Dashboard** | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI` | Đăng nhập Discord OAuth2 (phải khớp Developer Portal) |
| **Bảo mật** | `JWT_SECRET`, `BOT_API_SECRET`, `WEBHOOK_ENCRYPTION_KEY` | Hai secret ≥32 ký tự + khóa mã hóa 32 byte (base64/hex) cho webhook & API key AI |
| **Kết nối & Web** | `PUBLIC_BASE_URL`, `WEB_ORIGIN`, `PORT`, `API_URL` | Địa chỉ dashboard, allowlist origin và cổng API (mặc định `3001`) |
| **AI Providers** | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `ANTHROPIC_API_KEY`, `MINIMAX_API_KEY` | Có thể để trống trong `.env` và nhập trực tiếp (mã hóa) trên Dashboard |
| **Changelog Ảnh** | `CHANGELOG_IMAGE_SOURCE_CHANNEL_ID`, `CHANGELOG_UPLOAD_JSON_LIMIT` | Mặc định kênh ảnh `1390995261177987086` và giới hạn JSON `28mb` cho 5 ảnh |

> **Bảo mật Production:** đặt `COOKIE_SECURE=true`, dùng HTTPS và sao lưu an toàn `WEBHOOK_ENCRYPTION_KEY` cùng file SQLite.

---

## 7. Database & Chạy ứng dụng

### Khởi chạy Production
> Luôn sao lưu SQLite nhất quán trước khi áp migration trên dữ liệu đang vận hành. `db:push` đã bị khóa để bảo vệ database thật.

```powershell
npm run db:generate
npm run db:deploy
npm run setup-admin
npm run build
npm start
```

- `npm start` chạy supervisor cho cả **API** và **Bot** (tự chạy `db:generate` và `db:deploy` trước khi mở tiến trình).
- Dashboard đã build được phục vụ ngay tại cổng `PORT` cùng API và Socket.IO (mặc định `http://localhost:3001`).
- Nếu gặp database legacy chưa có migration history (`P3005`), xem `scripts/baseline-existing-db.js`.

### Phát triển cục bộ (Dev)

```powershell
npm run db:generate
npm run db:deploy
npm run dev
```

Vite dev server mở tại `http://localhost:5173` và proxy `/api`, `/auth`, `/socket.io` sang `http://localhost:3001` (đổi được qua `API_TARGET`).

---

## 8. Kiểm tra chất lượng & Bảo mật

```powershell
npm run db:validate      # Kiểm tra schema Prisma
npm run check            # Kiểm tra cú pháp mã nguồn
npm run security:scan    # Quét bảo mật cơ bản
npm test                 # Unit tests & kiểm tra migrations (SQLite tạm cô lập)
npm run build            # Build Vue 3 Dashboard
```

`npm test` tự tạo SQLite tạm đã migrate và xóa các biến credential/guild/bot/API vận hành trước khi nạp mã, đảm bảo an toàn khi kiểm thử cục bộ.

---

## 9. Tài liệu chi tiết

| Tài liệu | Nội dung |
| --- | --- |
| [docs/ticket-usage.md](docs/ticket-usage.md) | Ticket: người chơi, staff, transcript và đánh giá |
| [docs/ai-moderation-usage.md](docs/ai-moderation-usage.md) | AI, SmartLearn, moderation và quy trình nâng cấp |
| [docs/chatgames-usage.md](docs/chatgames-usage.md) | Hướng dẫn ChatGames |
| [docs/level-chat-usage.md](docs/level-chat-usage.md) | Level Chat, Rank Card và thiết lập role an toàn |
| [docs/role-reset-usage.md](docs/role-reset-usage.md) | Preview / Apply / Restore role đích |
| [docs/seasonal-events.md](docs/seasonal-events.md) | Sự kiện theo mùa & tạo poster |
| [docs/security-and-operations.md](docs/security-and-operations.md) | Bảo mật và vận hành hệ thống |
| [plans/261010-2052-admin-ai-moderation-and-targeted-verification-role-reset/plan.md](plans/261010-2052-admin-ai-moderation-and-targeted-verification-role-reset/plan.md) | Kế hoạch AI quản trị và reset role xác minh |
| [plans/261007-minimax-ai-moderation/plan.md](plans/261007-minimax-ai-moderation/plan.md) | Kế hoạch AI / Moderation |
