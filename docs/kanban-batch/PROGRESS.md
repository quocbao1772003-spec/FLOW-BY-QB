# Redesign hàng loạt (batch) — PROGRESS

Yêu cầu: msg_a4f0f2993213 phần B (Owner 11/12). Ảnh mẫu → 1 SKU/ảnh → 3 phương án × (ChatGPT + Nano Banana) = 6 ảnh/SKU.

## Phase 1 · Schema/API — XONG (11/12)
- `agent/flowboard/services/kanban_batch.py`: lô lưu `STORAGE_DIR/kanban_batch/<id>.json`, mỗi dòng = SKU → 1 job Redesign (`kanban_theme`).
- Ảnh phương án i = biến thể `gpt_i` / `nb3_i` của job (kanban_theme.split_v / job_for). Tạo lại / Sửa vùng dùng route cũ với key này.
- `agent/flowboard/routes/kanban_batch.py`: `POST /api/kanban/batch`, `GET /api/kanban/batch[/{id}]`, `GET /next-skus`,
  `POST /{id}/items/{i}/stop|retry|approved`, `PATCH /{id}/items/{i}` (đổi SKU).

## Phase 2 · Hàng đợi — XONG (11/12)
- Runner trên server (đóng trình duyệt vẫn chạy, khởi động lại thì `resume_all`).
- Phân tích tối đa 2 SKU cùng lúc (giới hạn LLM). Ảnh: 2 làn Flow / Codex, mỗi làn 1 lệnh một lúc, giãn 30–60 s.
- Dừng / chạy lại từng SKU độc lập. Chọn model: GPT → chỉ ảnh GPT; model Flow → chỉ ảnh Nano Banana; Tự động → cả 2.
- Test: `agent/tests/test_kanban_batch.py` (3 pass).

## Phase 3 · UI bước 1-2-3 — XONG (11/12)
- `frontend/src/components/kanban/BatchDialog.tsx`, nút "Hàng loạt" cạnh "Thẻ mới" ở Kanban. Ô chọn model dùng chung.
- Duyệt = tạo thẻ bộ ảnh (luồng cũ, kb.createPhotoset với design_job + design_variant gpt_i/nb3_i).

## Phase 4 · QA — XONG (11/12)
- Lô thật fd3b87d625f9: QB_VLT_03/04/05 → 18/18 ảnh, 07:42→08:29 UTC. Hàng dưới do model vẽ theo prompt, 18/18 đúng thứ tự.
- Ảnh: docs/qa/kanban-batch/ (pc-buoc1, pc-buoc3, mobile-buoc2-3, lo-that-3sku-18-anh.jpg).
- Lỗi gặp khi QA: route tạo lô sync → runner không chạy (đã sửa async); kiểm hàng dưới báo nhầm khi nhiều móng trơn (đã sửa).
