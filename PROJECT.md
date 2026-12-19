# Project: Hệ thống Quản lý Cuộc họp, Điểm danh, Changelogs 3 ngày & Nâng cấp AI

## Architecture
- **Database Layer**: Prisma ORM with SQLite (`prisma/schema.prisma` & `prisma/migrations/`).
  - Models: `Meeting`, `MeetingAttendee`, `Changelog`, `ChangelogSchedule`.
  - Migration check compliance: Every schema addition matched 1:1 in SQLite migration scripts.
- **Backend API Layer**: Express.js with `createSafeRouter()`, `botOrAuth` security middleware, `requestContext`, validation helpers, and Socket.IO real-time broadcasts.
  - Meeting routes & controllers: `/api/meetings`
  - Changelog routes & controllers: `/api/changelogs`
- **Discord Bot Layer**: Discord.js v14 client with Gateway Intents (including `GatewayIntentBits.GuildVoiceStates`).
  - Interaction routers for buttons & modals: `meetingInteractionHandler.js`, `changelogInteractionHandler.js`.
  - Background Schedulers: `meetingScheduler.js` (30s polling) & `changelogScheduler.js` (15m polling).
  - Embed Presentation: `meeting-presentation.js` & `changelog-presentation.js`.
  - Strict isolation from Ticket system: No channel ending in `-\d{4}$`, no `Ticket #` topics.
- **AI Intelligence Layer**: `src/intelligence/` utilizing OpenRouter (`qwen/qwen3.8-flash`) and MiniMax.
  - `aiChangelogService.js`: Professional formatting, category structuring, spelling/tone refinement, bullet summaries.
  - `aiMeetingService.js`: Meeting summarization and absentee penalty synthesis.
- **Web Frontend Layer**: Vue 3 (Composition API, `<script setup>`), Vite 5, Vue Router 4, Pinia 2.
  - Apple-inspired design system (`main.css`).
  - Views: `MeetingsView.vue` and `ChangelogsView.vue`.
  - Navigation: `Sidebar.vue` and `router/index.js`.
  - Real-time updates: Socket.IO events (`meeting:attendee_updated`, `changelog:created`, etc.).

---

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Prisma Schema & Migrations | Thêm các model Meeting, MeetingAttendee, Changelog, ChangelogSchedule và tạo migration SQL chuẩn SQLite vượt qua `test:migrations` | M1 | survey |
| 2 | Backend API Quản lý Cuộc họp | API CRUD cuộc họp, danh sách người tham gia, ghi nhận trạng thái, tổng hợp tiền phạt tháng, Socket.IO realtime | M2 | survey |
| 3 | Backend API Quản lý Changelogs | API CRUD changelogs, cấu hình scheduler 3 ngày, xuất bản sang Discord, Socket.IO realtime | M2 | survey |
| 4 | Discord Bot Meeting Handlers & Embeds | Embed giai đoạn 1 (trước giờ G), Embed giai đoạn 2 (giờ G), nút `[Có thể họp]`, Modal `[Báo vắng]`, nút `[Điểm danh]`, kiểm tra voice | M3 | survey |
| 5 | Discord Bot Meeting Scheduler | Tự động quét lịch gửi thông báo trước giờ G (kênh chung + DM với fallback 50007), thông báo giờ G, và tổng kết phạt sau G + 5 phút | M3 | survey |
| 6 | Discord Bot Changelog Scheduler & Modal | Scheduler nhắc nhở 3 ngày gửi Kênh Admin, nút `[Viết changelogs]`, Modal nhập nội dung, xem trước và xuất bản sang Kênh cập nhật | M4 | survey |
| 7 | Tích hợp AI Trợ lý (OpenRouter/MiniMax) | Tự động chuẩn hóa format changelog và tóm tắt biên bản cuộc họp | M4 | survey |
| 8 | Vue 3 Dashboard Cuộc họp & Changelogs | Trang `MeetingsView.vue` và `ChangelogsView.vue`, cập nhật Sidebar, Router và API endpoints | M5 | survey |
| 9 | Opaque-Box E2E Testing & Quality Hardening | Test suite kiểm thử toàn diện Tiers 1-4, đảm bảo `npm run check`, `prisma validate`, `test:migrations`, `npm test` pass 100% | M6 | survey |

---

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| 1 | M1: Database Schema & Migrations | Prisma schema, migration SQL file, `prisma generate`, `test:migrations` verification | none | DONE |
| 2 | M2: Backend API Services | REST API `/api/meetings` và `/api/changelogs`, Socket.IO realtime events, unit tests | M1 | DONE |
| 3 | M3: Discord Bot Meeting System | Gateway intents voice, Embeds, Buttons, Modals, Meeting Scheduler, Voice check & penalty calculation | M1, M2 | DONE |
| 4 | M4: Changelog Bot System & AI Services | Changelog Scheduler 3 ngày, Modal changelog, xuất bản Discord, AI Changelog/Meeting Services | M1, M2 | PLANNED |
| 5 | M5: Web Dashboard Frontend | `MeetingsView.vue`, `ChangelogsView.vue`, Router, Sidebar, Endpoints, Socket.IO realtime listener | M2, M4 | PLANNED |
| 6 | M6: E2E Verification & Hardening | Full test pass, `npm run check`, `npm run db:validate`, `npm run test:migrations`, `npm test`, `npm run build` | M1, M2, M3, M4, M5 | PLANNED |

---

## Interface Contracts

### Backend API ↔ Discord Bot (`botOrAuth`)
- **Headers**: `X-Bot-Secret: <SECRET>`
- **Endpoints**:
  - `POST /api/meetings/bot/confirm`: Body `{ meetingId, discordId, discordName, discordAvatar }` -> Updates `MeetingAttendee` status to `CONFIRMED`.
  - `POST /api/meetings/bot/excuse`: Body `{ meetingId, discordId, discordName, discordAvatar, excuseReason }` -> Updates `MeetingAttendee` status to `EXCUSED`.
  - `POST /api/meetings/bot/checkin`: Body `{ meetingId, discordId, discordName, discordAvatar }` -> Updates `MeetingAttendee` status to `ATTENDED`.
  - `POST /api/meetings/bot/finalize-penalties`: Body `{ meetingId }` -> Evaluates missing attendees, computes 1st/2nd (100.000đ) or 3rd+ (500.000đ) fine, marks `ABSENT`.
  - `POST /api/changelogs`: Body `{ version, title, category, content, rawNotes, authorId, authorName }` -> Saves changelog.
  - `POST /api/changelogs/:id/publish`: Body `{ channelId, messageId }` -> Marks published.

### Backend API ↔ Vue 3 Dashboard (JWT Auth)
- **Endpoints**:
  - `GET /api/meetings` & `POST /api/meetings` & `PUT /api/meetings/:id` & `DELETE /api/meetings/:id`
  - `GET /api/meetings/:id` -> Returns meeting with attendees
  - `PATCH /api/meetings/:id/attendees/:discordId` -> Manual admin override (exempt penalty, edit excuse)
  - `POST /api/meetings/:id/summarize-ai` -> Calls AI to generate meeting summary
  - `GET /api/meetings/stats/penalties` -> Monthly penalty statistics
  - `GET /api/changelogs` & `POST /api/changelogs` & `PUT /api/changelogs/:id`
  - `POST /api/changelogs/:id/ai-refine` -> AI formatting of changelog
  - `GET /api/changelogs/schedule/config` & `PUT /api/changelogs/schedule/config`

### AI Service ↔ OpenRouter/MiniMax
- `aiChangelogService.formatChangelog(rawNotes, category, version)` -> Structured Markdown + short summary.
- `aiMeetingService.summarizeMeeting(meetingData)` -> Markdown executive summary + penalty breakdown.

---

## Code Layout
- `prisma/schema.prisma` — Database models
- `prisma/migrations/` — SQLite migration replay scripts
- `src/api/routes/meetings.js` & `src/api/controllers/meetingsController.js`
- `src/api/routes/changelogs.js` & `src/api/controllers/changelogsController.js`
- `src/bot/index.js` — Gateway intents (`GuildVoiceStates`)
- `src/bot/handlers/meetingInteractionHandler.js` — Button and Modal interaction dispatcher
- `src/bot/handlers/changelogInteractionHandler.js` — Changelog button and modal dispatcher
- `src/bot/jobs/meetingScheduler.js` — Meeting pre-reminder, checkin prompt, penalty finalizer
- `src/bot/jobs/changelogScheduler.js` — 3-day reminder job
- `src/bot/ui/meeting-presentation.js` & `changelog-presentation.js` — Embed templates
- `src/intelligence/aiChangelogService.js` & `aiMeetingService.js` — AI assistants
- `src/web/src/views/MeetingsView.vue` & `ChangelogsView.vue` — Vue 3 dashboard views
- `src/web/src/router/index.js` & `src/web/src/components/Sidebar.vue` — Navigation
- `src/web/src/api/endpoints.js` — Client API mappings
- `tests/meetings.test.js` & `tests/changelogs.test.js` & `tests/ai-services.test.js` — Test suite
