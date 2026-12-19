# MiniMax, AI công khai và moderation nhẹ

Date: 2026-10-07. Scope: mã nguồn, dashboard, migration bổ sung và tài liệu trong [kế hoạch đã duyệt](../../plans/261007-minimax-ai-moderation/plan.md); chưa triển khai lên môi trường vận hành.

## Thay đổi và quyết định

Provider adapter dùng MiniMax/OpenRouter riêng, credential mã hóa theo guild/provider, model MiniMax mặc định `MiniMax-M3` và thinking tắt. Chỉ nhận nội dung assistant hợp lệ; output cắt dở, JSON/schema/ID nguồn sai không trở thành dữ liệu đáng tin. Embedding vẫn dùng OpenRouter độc lập, thiếu key thì tìm knowledge bằng từ khóa. Bộ đếm completion lưu SQLite theo guild/provider/model/mục đích, gồm API và bot qua restart; không lưu nội dung prompt/answer.

FAQ, chat khi tag bot và học hội thoại dùng danh sách kênh công khai riêng, mặc định tắt/rỗng. Context tách guild/kênh/người dùng/mục đích support/chat. Học tối đa 50 tin, chờ 30 giây idle theo mặc định; chọn Q/A có ID thật và helper còn quyền. Đóng ticket xếp tác vụ trích xuất bền vững cùng transaction, worker AI riêng. Nguồn riêng cần xác nhận xuất bản rõ ràng; phiếu gắn fingerprint đúng nội dung/nguồn và quyền được kiểm tra lại trước xuất bản. Ticket đã xóa kênh chỉ dùng fallback transcript khi chứng minh đúng nguồn và quyền hiện tại.

Moderation nhẹ dùng bằng chứng spam xác định cộng AI xác nhận, gộp đợt liên tục và chỉ timeout đợt thứ ba khi đã có nhắc được giao. Deadline cố định giới hạn timeout 5 phút. Không tự kick/ban. Lệnh thủ công có quyền Discord/hierarchy hiện tại, xác nhận riêng và preview xóa tin giới hạn 24 giờ/500 tin quét, batch 100 ID. Case/outbox bền vững theo transaction và worker riêng giữ loại tác vụ ticket hiện có.

Dashboard Vue có provider/key/test, knowledge/SmartLearn và hồ sơ moderation với lỗi giao/bằng chứng. README được sửa theo npm, SQLite Prisma và Vue/Vite thực tế; [hướng dẫn vận hành](../ai-moderation-usage.md) mô tả sao lưu, migration trước runtime và quyền/log staff.

## Phạm vi kiểm tra và giới hạn

Kiểm chứng cuối đạt **169/169 tests**; focused AI/support/moderation/worker/integration đạt **88/88**. Toàn bộ 19 SQL migrations áp thành công trên SQLite tạm, đủ 45 bảng và không lỗi khóa ngoại. Schema validation, syntax 214 JS/32 Vue, security scan và Vue build 165 modules đều đạt. [Báo cáo kiểm chứng](../../plans/261007-minimax-ai-moderation/reports/verification.md) ghi phạm vi, cách cô lập và giới hạn. [Review cuối](../../plans/261007-minimax-ai-moderation/reports/final-review.md) không còn vấn đề nguồn đã xác nhận chưa xử lý trong phạm vi review.

Chưa áp migration lên database vận hành, thay `.env`, khởi động lại bot, gọi provider thật hoặc thao tác Discord thật. Nguồn không xác minh được giữ ứng viên không truy cập được; lịch sử spam ngắn hạn reset khi API restart. Quyền guild, role hierarchy, log riêng, output provider, OAuth và recovery cần operator xác minh trên môi trường thật.

## Tiếp theo

Quản trị viên sao lưu nhất quán, áp migration bổ sung trước runtime, thử provider và quyền trên guild thử, rồi bật từng danh sách kênh được chọn. Journal được lưu cục bộ; không xuất bản hoặc chia sẻ qua AgentWiki.
