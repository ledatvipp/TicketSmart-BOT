# TEST_INFRA.md — E2E Testing Infrastructure Specification

> **Dự án**: Discord Smart Ticket System — Mở rộng: Quản lý Cuộc họp, Điểm danh, Changelogs 3 ngày & AI Intelligence  
> **Tác giả**: Test Writer Agent (`teamwork_preview_test_writer`)  
> **Tiêu chuẩn áp dụng**: Node.js Native Test Runner (`node:test`), `node:assert/strict`, Opaque-Box Testing, Category-Partition, Boundary Value Analysis (BVA), Pairwise Testing, Workload Testing.

---

## 1. TỔNG QUAN HẠ TẦNG KIỂM THỬ (TESTING INFRASTRUCTURE OVERVIEW)

### 1.1. Mục tiêu & Nguyên tắc Cốt lõi
Hạ tầng kiểm thử End-to-End (E2E) được thiết kế theo nguyên tắc **Hộp đen (Opaque-Box Testing)**:
- **Tính độc lập & Cách ly hoàn toàn (Zero Side-Effects)**: Mỗi bộ test tự khởi tạo môi trường thực thi, cơ sở dữ liệu SQLite tạm thời (`tmpdir()`), mở cổng HTTP động (port 0) cho Express và ngắt kết nối sạch sẽ (`teardown`) sau khi hoàn thành.
- **Không truy cập biến nội bộ**: Mọi kiểm thử chỉ tương tác thông qua các giao diện công khai: REST API (`/api/meetings`, `/api/changelogs`), Headers bảo mật (`X-Bot-Secret`, `Authorization: Bearer <JWT>`), Discord interaction payload và Socket.IO realtime events.
- **Tính xác thực (Authenticity)**: Không hardcode kết quả kỳ vọng, không dùng test facade/dummy lừa kết quả. Mọi assertion đều đối chiếu dữ liệu thực tế được lưu trữ trong cơ sở dữ liệu Prisma hoặc kết quả phản hồi của API/AI Engine.
- **Tương thích Native**: Sử dụng trực tiếp `node:test` và `node:assert/strict` có sẵn của Node.js LTS (>= 18.18.0), tích hợp liền mạch với lệnh `npm test` và `node scripts/run-unit-tests.js`.

### 1.2. Cấu trúc Thư mục & Quyền Sở hữu File Test
```
discord-bot-production/
├── TEST_INFRA.md                   # [Độc quyền] Bản đặc tả hạ tầng kiểm thử E2E
├── TEST_READY.md                   # [Độc quyền] Hướng dẫn chạy test & Bảng tổng kết 4 Tiers
├── tests/
│   ├── e2e-meetings.test.js        # [Độc quyền] E2E Suite: Quản lý Cuộc họp, Báo vắng & Điểm danh
│   ├── e2e-changelogs.test.js      # [Độc quyền] E2E Suite: Changelog 3 ngày, Modal & Xuất bản
│   ├── e2e-ai-scheduler.test.js    # [Độc quyền] E2E Suite: AI Assistant, Realtime Socket & Schedulers
│   └── ... (các test hiện có)
```

---

## 2. PHƯƠNG PHÁP PHÂN VÙNG PHÂN LOẠI (CATEGORY-PARTITION METHOD)

### 2.1. Phân vùng Tham số: Quản lý Cuộc họp (Meetings)
| Tham số / Thuộc tính | Danh mục (Categories) | Phân vùng giá trị (Partitions) | Hành vi kỳ vọng |
|---|---|---|---|
| `title` | Độ dài & Định dạng | Chuỗi hợp lệ (10-100 ký tự)<br>Chuỗi rỗng `""`<br>Chuỗi chứa ký tự Unicode/Tiếng Việt<br>Chuỗi cực dài (> 255 ký tự) | Chấp nhận (201 Created)<br>Từ chối (400 Bad Request)<br>Chấp nhận & lưu đúng UTF-8<br>Cắt ngắn an toàn hoặc 400 |
| `scheduledAt` | Mốc thời gian | Tương lai (> hiện tại + 15 phút)<br>Quá khứ (< hiện tại)<br>Sai định dạng ISO 8601 | Chấp nhận (201 Created)<br>Từ chối (400 Bad Request)<br>Từ chối (400 Bad Request) |
| `attendanceDeadline` | Thời hạn điểm danh | Mặc định (`scheduledAt` + 5 phút)<br>Nhỏ hơn `scheduledAt`<br>Tùy chỉnh hợp lệ (> `scheduledAt`) | Tự động tính đúng 5 phút<br>Từ chối (400 Bad Request)<br>Chấp nhận mốc tùy chỉnh |
| `voiceUrl` | Đường dẫn phòng voice | Link Discord hợp lệ (`https://discord.com/channels/...`)<br>URL không hợp lệ (`ftp://...` hoặc chuỗi rác) | Chấp nhận (201 Created)<br>Từ chối (400 Bad Request) |
| `requiredUserIds` | Danh sách tham gia | Danh sách chuẩn (1 - 50 Discord IDs)<br>Danh sách rỗng `[]`<br>Chứa ID không hợp lệ (không phải số tuyết rơi / snowflake) | Tạo `MeetingAttendee` cho từng ID<br>Chấp nhận meeting không người bắt buộc<br>Từ chối (400 Bad Request) |
| `defaultPenalty` | Mức phạt cơ bản | Mặc định (100.000 VNĐ)<br>Tùy chỉnh (> 0)<br>Số âm (< 0) hoặc NaN | Áp dụng 100.000đ<br>Lưu mức tùy chỉnh<br>Từ chối (400 Bad Request) |
| `thirdPenalty` | Mức phạt lần 3+ | Mặc định (500.000 VNĐ)<br>Nhỏ hơn mức cơ bản | Áp dụng 500.000đ<br>Cảnh báo / Chuẩn hóa hợp lệ |

### 2.2. Phân vùng Tham số: Điểm danh & Báo vắng (Attendees)
| Hành động | Thời điểm thực hiện | Người thực hiện | Kết quả kỳ vọng |
|---|---|---|---|
| `[✅ Có thể họp]` | Trước giờ họp ($t < \text{scheduledAt}$) | Nằm trong `requiredUserIds`<br>Không nằm trong danh sách | Trạng thái chuyển `CONFIRMED`<br>Bổ sung vào danh sách hoặc từ chối |
| `[📝 Báo vắng]` | Trước giờ họp ($t < \text{scheduledAt}$) | Nhập lý do hợp lệ (> 5 ký tự)<br>Bỏ trống lý do<br>Lý do quá dài (> 1000 ký tự) | Trạng thái chuyển `EXCUSED`, lưu `excuseReason`<br>Từ chối modal, yêu cầu nhập lý do<br>Cắt ngắn an toàn hoặc báo lỗi |
| `[✅ Điểm danh]` | Đúng giờ ($t \in [\text{scheduledAt}, \text{deadline}]$) | Đã báo vắng trước đó<br>Chưa phản hồi (`PENDING`)<br>Đã điểm danh rồi (bấm lại) | Cập nhật `ATTENDED`, xóa cờ vắng<br>Cập nhật `ATTENDED`, ghi nhận `checkedInAt`<br>Idempotent: giữ nguyên `ATTENDED` |
| `[✅ Điểm danh]` | Quá hạn ($t > \text{deadline}$) | Bất kỳ user nào | Báo lỗi quá hạn điểm danh, giữ nguyên vi phạm |
| `Finalize Penalties`| Sau hạn ($t > \text{deadline}$) | User `PENDING` / `CONFIRMED` nhưng không điểm danh | Chuyển `ABSENT`, tính phạt 100k (lần 1-2) hoặc 500k (lần 3+) |
| `Finalize Penalties`| Sau hạn ($t > \text{deadline}$) | User đã `EXCUSED` có lý do | Giữ nguyên `EXCUSED`, phạt 0đ |

### 2.3. Phân vùng Tham số: Changelogs & Bộ Lập Lịch (Changelog & Scheduler)
| Tham số / Thực thể | Phân vùng | Giá trị thử nghiệm | Kỳ vọng |
|---|---|---|---|
| `version` | Semver chuẩn<br>Kèm tiền tố `v`<br>Rỗng | `"7.4.0"`<br>`"v7.4.0"`<br>`""` | Chấp nhận<br>Chấp nhận<br>Từ chối (400) |
| `category` | Enum chuẩn<br>Sai giá trị | `FEATURE`, `BUGFIX`, `IMPROVEMENT`, `GENERAL`<br>`"OTHER"`, `"INVALID"` | Chấp nhận phân loại<br>Chuẩn hóa về `GENERAL` hoặc 400 |
| `content` / `rawNotes`| Văn bản thô<br>Markdown đầy đủ<br>Rỗng | Gạch đầu dòng tóm tắt<br>Heading, codeblock, emoji<br>`""` | Chấp nhận, sẵn sàng cho AI refine<br>Lưu trọn vẹn Markdown<br>Từ chối (400) |
| `intervalDays` | Chu kỳ nhắc nhở | 3 (mặc định)<br>1 (tối thiểu)<br>0 hoặc âm | Chấp nhận chu kỳ 3 ngày<br>Chấp nhận chu kỳ 1 ngày<br>Từ chối (400) |

---

## 3. PHÂN TÍCH GIÁ TRỊ BIÊN (BOUNDARY VALUE ANALYSIS - BVA)

### 3.1. Phân tích Biên Thời gian Điểm danh Giờ G
Giả sử cuộc họp bắt đầu lúc $T_0 = 10:00:00$.  
Thời hạn điểm danh quy định là 5 phút: $T_{\text{deadline}} = 10:05:00$.

| Điểm kiểm tra | Mốc thời gian ($t$) | Khoảng cách so với mốc | Kết quả xử lý | Mã phản hồi / Trạng thái |
|---|---|---|---|---|
| $T_0 - 1\text{s}$ | `09:59:59` | Trước giờ G | Không cho phép điểm danh sớm; hướng dẫn chờ | Lỗi: `MEETING_NOT_STARTED` |
| $T_0$ (Điểm bắt đầu) | `10:00:00` | Đúng giờ G | Cho phép điểm danh; ghi nhận tức thì | `ATTENDED`, Phạt: 0đ |
| $T_0 + 1\text{s}$ | `10:00:01` | Vừa mở điểm danh | Cho phép điểm danh | `ATTENDED`, Phạt: 0đ |
| $T_{\text{deadline}} - 1\text{s}$ | `10:04:59` | Cận trên hợp lệ | Cho phép điểm danh | `ATTENDED`, Phạt: 0đ |
| $T_{\text{deadline}}$ (Biên đóng) | `10:05:00` | Đúng hạn chót | Cho phép điểm danh | `ATTENDED`, Phạt: 0đ |
| $T_{\text{deadline}} + 1\text{s}$ | `10:05:01` | Quá hạn 1 giây | Từ chối điểm danh; thông báo đã khóa | Lỗi: `ATTENDANCE_EXPIRED` |
| $T_{\text{deadline}} + 60\text{s}$ | `10:06:00` | Quá hạn 1 phút | Từ chối điểm danh | Lỗi: `ATTENDANCE_EXPIRED` |

### 3.2. Phân tích Biên Lũy tiến Tiền Phạt Vắng trong Tháng
Quy định nghiệp vụ:
- Lần 1 và Lần 2 trong tháng: Phạt mức cơ bản (100.000 VNĐ).
- Lần 3 trở lên trong tháng: Tăng nặng lên 500.000 VNĐ.

| Lần vi phạm trong tháng ($N$) | Phân loại biên | Mức phạt áp dụng (VNĐ) | Diễn giải quy tắc |
|---|---|---|---|
| $N = 0$ | Biên dưới (chưa vi phạm lần nào) | 0đ | Người tham gia điểm danh đúng giờ hoặc có phép |
| $N = 1$ | Điểm đầu khung phạt cơ bản | 100.000đ | Vắng không phép lần đầu tiên |
| $N = 2$ | Điểm cuối khung phạt cơ bản | 100.000đ | Vắng không phép lần thứ hai |
| $N = 3$ | **Điểm ngưỡng tăng nặng** | **500.000đ** | **Vắng không phép lần thứ 3 (chuyển khung phạt)** |
| $N = 4$ | Điểm trên ngưỡng | 500.000đ | Vắng không phép lần thứ 4 |
| $N = 10$ | Biên kiểm tra tải | 500.000đ | Duy trì mức tăng nặng tối đa |

### 3.3. Phân tích Biên Kích thước Dữ liệu & Danh sách
- **Số lượng thành viên bắt buộc**:
  - Biên tối thiểu: $N = 0$ (Cuộc họp mở không giới hạn người bắt buộc).
  - Biên thông thường: $N = 1$ đến $N = 5$.
  - Biên tải lớn: $N = 50$ (Tạo bản ghi hàng loạt `createMany`, kiểm tra không tràn bộ nhớ).
- **Độ dài lý do báo vắng**:
  - Rỗng: 0 ký tự $\to$ Không hợp lệ.
  - Ngắn: 1 ký tự $\to$ Cảnh báo lý do quá ngắn.
  - Vừa: 50-200 ký tự $\to$ Hợp lệ.
  - Tối đa Modal Discord: 1000 ký tự $\to$ Cắt ngắn/lưu trọn vẹn an toàn.

---

## 4. KIỂM THỬ CẶP (PAIRWISE / ALL-PAIRS TESTING)

Nhằm tối ưu hóa số lượng ca kiểm thử nhưng đảm bảo bao phủ 100% các tổ hợp tương tác giữa các chiều trạng thái của hệ thống:

### 4.1. Các Chiều Nhân tố (Factors)
1. **Factor A — Phản hồi trước giờ G**: `[A1] Không phản hồi (PENDING)`, `[A2] Xác nhận họp (CONFIRMED)`, `[A3] Báo vắng (EXCUSED)`.
2. **Factor B — Hành động tại giờ G**: `[B1] Điểm danh đúng giờ`, `[B2] Điểm danh muộn quá 5p`, `[B3] Không điểm danh`.
3. **Factor C — Kênh tương tác**: `[C1] Guild Text Channel`, `[C2] Direct Message (DM)`.
4. **Factor D — Lịch sử vắng trong tháng**: `[D1] 0 lần`, `[D2] 1-2 lần`, `[D3] >= 3 lần`.

### 4.2. Ma trận Kết hợp Tối ưu (Pairwise Coverage Matrix)
| Case ID | Factor A (Trước G) | Factor B (Giờ G) | Factor C (Kênh) | Factor D (Lịch sử) | Trạng thái cuối kỳ | Mức phạt kỳ vọng |
|---|---|---|---|---|---|---|
| **PW-01** | `CONFIRMED` | Điểm danh đúng giờ | Guild Channel | 0 lần | `ATTENDED` | 0đ |
| **PW-02** | `CONFIRMED` | Điểm danh muộn (>5p) | Direct Message | 1-2 lần | `ABSENT` | 100.000đ |
| **PW-03** | `CONFIRMED` | Không điểm danh | Guild Channel | >= 3 lần | `ABSENT` | 500.000đ |
| **PW-04** | `EXCUSED` | Không điểm danh | Guild Channel | 0 lần | `EXCUSED` | 0đ (Có phép) |
| **PW-05** | `EXCUSED` | Điểm danh đúng giờ | Direct Message | >= 3 lần | `ATTENDED` | 0đ (Đổi ý tham gia) |
| **PW-06** | `EXCUSED` | Điểm danh muộn (>5p) | Guild Channel | 1-2 lần | `EXCUSED` | 0đ (Đã xin phép) |
| **PW-07** | `PENDING` | Điểm danh đúng giờ | Direct Message | 1-2 lần | `ATTENDED` | 0đ |
| **PW-08** | `PENDING` | Không điểm danh | Guild Channel | 1-2 lần | `ABSENT` | 100.000đ |
| **PW-09** | `PENDING` | Không điểm danh | Direct Message | >= 3 lần | `ABSENT` | 500.000đ |

---

## 5. KIỂM THỬ KỊCH BẢN TẢI & LUỒNG THỰC TẾ (WORKLOAD TESTING)

### 5.1. Kịch bản Workload 1: Chu kỳ Hoàn chỉnh của Cuộc họp (End-to-End Meeting Lifecycle)
Kịch bản mô phỏng toàn bộ tiến trình từ khi tạo lịch đến khi tổng kết phạt và AI tóm tắt:

```
[Web Dashboard] Tạo cuộc họp mới (scheduledAt = T)
        │
        ▼
[Bot Scheduler] Quét & gửi Embed thông báo trước giờ G (Channel + DMs)
        │
        ├─► User A: Nhận DM -> Bấm [✅ Có thể họp] -> Status: CONFIRMED
        ├─► User B: Nhận DM -> Bấm [📝 Báo vắng] -> Nhập modal lý do -> Status: EXCUSED
        ├─► User C: Bị chặn DM (Error 50007 fallback) -> Nhận tin Kênh chung -> Không phản hồi
        └─► User D: Nhận DM -> Không phản hồi (Status: PENDING)
        │
        ▼ (Socket.IO realtime phát `meeting:attendee_updated` về Web Dashboard)
        │
[T = scheduledAt] Bot gửi Embed Giờ G: Mời vào voice điểm danh (Hạn: +5 phút)
        │
        ├─► User A: Vào voice -> Bấm [✅ Điểm danh] -> Status: ATTENDED
        ├─► User C: Vào voice muộn sau 7 phút -> Bấm [✅ Điểm danh] -> Bị từ chối
        │
        ▼
[T + 5 phút] Bot / API kích hoạt `finalize-penalties`:
        │
        ├─► User A: ATTENDED -> Phạt: 0đ
        ├─► User B: EXCUSED -> Phạt: 0đ (Có lý do hợp lệ)
        ├─► User C: Chưa điểm danh -> Status: ABSENT -> Phạt 100.000đ (lần 1 trong tháng)
        └─► User D: Chưa điểm danh -> Status: ABSENT -> Phạt 500.000đ (lần 3 trong tháng)
        │
        ▼
[AI Assistant] Gọi `POST /api/meetings/:id/summarize-ai`:
        │
        └─► Sinh Markdown tóm tắt: Danh sách tham gia, lý do vắng, tổng tiền phạt: 600.000đ
```

### 5.2. Kịch bản Workload 2: Chu kỳ 3 Ngày Tự động Nhắc nhở & Biên tập Changelogs
```
[Changelog Scheduler] Polling định kỳ
        │
        ▼ (Phát hiện đã quá 3 ngày kể từ lần nhắc trước)
[Discord Bot] Gửi Embed nhắc nhở vào Kênh Admin:
        │
        └─► Embed hiển thị nút tương tác [📝 Viết changelogs]
        │
[Admin Action] Admin bấm nút trên Discord -> Mở Modal nhập:
        │
        ├─ Version: "v7.4.0"
        ├─ Category: "FEATURE"
        └─ Raw Notes: "Thêm tính năng quản lý cuộc họp, điểm danh phạt vắng và changelog 3 ngày"
        │
        ▼
[Backend API] Lưu Changelog vào Database với trạng thái `DRAFT`
        │
        ▼ (Socket.IO phát `changelog:created`)
        │
[AI Assistant] Kích hoạt `POST /api/changelogs/:id/ai-refine`:
        │
        └─► AI định dạng cấu trúc Markdown chuyên nghiệp, sửa văn phong, tóm tắt bullet points
        │
[Web Dashboard] Admin xem trước nội dung đã tinh chỉnh bởi AI
        │
        ▼ (Admin bấm "Xuất bản sang Discord")
[Backend & Bot] Gửi Embed Changelog hoàn chỉnh sang Kênh Thông báo cập nhật:
        │
        ├─ Chuyển trạng thái Changelog -> `PUBLISHED`
        └─ Cập nhật `ChangelogSchedule`: `lastRemindedAt = now`, `nextReminderAt = now + 3 ngày`
```

---

## 6. PHÂN LOẠI 4 TIERS KIỂM THỬ E2E

### Tier 1: Feature Coverage (Bao phủ Tính năng Cơ bản)
- Tạo, sửa, xem danh sách, xóa cuộc họp qua Web API.
- Tương tác bot: Xác nhận tham gia (`confirm`), Báo vắng kèm lý do qua Modal (`excuse`), Điểm danh đúng giờ (`checkin`).
- Quản lý Changelogs: CRUD changelog, danh mục (Feature, Bugfix, Improvement), cấu hình chu kỳ 3 ngày.
- Xuất bản changelog sang kênh cập nhật Discord.
- Tích hợp AI định dạng changelog và tóm tắt cuộc họp.

### Tier 2: Boundary & Corner Cases (Biên & Tình huống Góc cạnh)
- Điểm danh trễ quá thời hạn 5 phút bị từ chối.
- Xử phạt vắng mặt lần 1/2 (100.000đ) so với lần 3 trở lên trong tháng (500.000đ).
- Chặn DM từ chối (Discord API 50007), fallback an toàn không làm crash vòng lặp gửi tin.
- Cuộc họp không có thành viên bắt buộc (`requiredUserIds = []`).
- Changelog với nội dung rỗng, ký tự Unicode đặc biệt, hoặc cấu hình chu kỳ nhỏ hơn 1 ngày.
- Idempotency khi bấm nhiều lần nút điểm danh hoặc xuất bản changelog.

### Tier 3: Cross-Feature Interactions (Tương tác Đa Tính năng)
- Tạo cuộc họp trên Web Dashboard $\to$ Bot nhận lịch gửi Embed $\to$ User tương tác nút/modal $\to$ Web nhận sự kiện realtime qua Socket.IO `meeting:attendee_updated`.
- Admin override thủ công trạng thái thành viên (miễn phạt / sửa lý do) $\to$ đồng bộ cập nhật thống kê phạt tháng.
- Quy trình xuất bản changelog từ Modal Discord $\to$ AI trau chuốt $\to$ Duyệt trên Web $\to$ Phát tin Discord.

### Tier 4: Real-World Workload Scenarios (Kịch bản Tải & Chu kỳ Đời thực)
- Chu kỳ đầy đủ một cuộc họp nhiều thành viên với đầy đủ trạng thái kết hợp (confirm, excuse, checkin, absent).
- Tính toán chính xác tổng tiền phạt theo tháng của nhiều user.
- Chu kỳ nhắc nhở định kỳ 3 ngày khép kín từ scheduler đến xuất bản.

---

## 7. QUY TRÌNH THỰC THI & VERIFICATION

Lệnh chạy kiểm thử:
```bash
# Chạy toàn bộ unit & E2E test suite
npm run test:unit

# Chạy riêng từng E2E test suite
node --test tests/e2e-meetings.test.js
node --test tests/e2e-changelogs.test.js
node --test tests/e2e-ai-scheduler.test.js

# Kiểm tra cú pháp toàn dự án
npm run check
```
