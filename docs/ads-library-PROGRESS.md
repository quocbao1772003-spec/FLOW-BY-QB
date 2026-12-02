# Thư viện Ads (luồng D) — tiến độ

Spec: `C:/Users/ADMIN/orca/workspaces/Tối ưu SEO/Meta-ads/ads-library/SPEC.md`. Nhánh `feat/ads-library` (worktree `E:/fb-ads`, từ origin/main 3b7f28c).

## 02/12 — Bước 1: mockup (design gate)
- Mockup `docs/design/ads-library/index.html` (+ `base.css` = CSS của mockup Thư viện thiết kế, chỉ tối; `data.js` sinh bởi `build/mk_data.py`).
- Dữ liệu mẫu: 66 creative thật + số Meta 90 ngày từ `ai-company-os/companies/handora/meta-ads/creative-by-segment/_work` (selected.json, rows.json, media/). Concept gắn tay để minh hoạ; khối "Win do yếu tố nào" là số giả, chờ luồng C.
- Lint + ảnh: `build/shoot.cjs` (1366/768/390 × Thư viện/Insight/ngăn kéo lọc) → 10/10 OK, đã soi mắt.
- Đã gửi Owner qua @handora_meta_ads_bot (`build/send_tele.py`), nút ✅ Duyệt / ❌ Bỏ qua id `ads-library-mockup-v1` → kết quả ghi ở `meta-ads/library/decisions.jsonl` (approval_bot.py listen).
- CHƯA code. Chờ: (1) Owner duyệt, (2) Phòng Meta Ads gửi `ads_library.sqlite`.

## 02/12 chiều — mockup v2 dữ liệu thật
- DB `Meta-ads/ads-library/data/ads_library.sqlite` (SCHEMA.md). `build/mk_data_db.py` đọc bản copy tạm (chỉ đọc) → 90 creative chi nhiều nhất + Insight số thật (chi $276k, ROAS 1.10, CBO/ABO).
- Ảnh: media/img + media/vid của DB; creative chưa tải ảnh dùng ảnh cũ creative-by-segment.
- Bảng `tests`, `concepts` còn trống; cột tag trống → concept vẫn gắn tay (luồng B).
- Phát hiện gửi Phòng Meta Ads: campaigns.budget_mode không có ASC (Camp ASC/ASC+ ghi CBO).
- Gửi lại Owner bản v2, nút id `ads-library-mockup-v2`.

## 02/12 tối — Phòng Meta Ads đã sửa DB
- budget_mode: ABO 27 | CBO 32 | ASC 45 (+ cột advantage_state, asc_by_name).
- creatives.thumb_path đủ mọi kind; file_path: ảnh full-res 2354 + mp4 130 video (chi ≥30), đường dẫn tương đối từ ads-library/ (media/img|vid|oth) → bước 2 đọc thẳng 2 cột này, bỏ dò hash.
- tags/tests/concepts đang làm. Chưa làm gì thêm, chờ Owner duyệt v2.

## Bước 2 (chưa làm)
- `agent/flowboard/routes/ads_library.py` chỉ đọc (khuôn `design_library.py`), DB đẩy nóng kiểu `ddb_ui_publish.py`.
- `frontend/src/components/ads-library/*` tái dùng FilterColumn/RelatedColumn/CSS design-library.
- Nút "Tạo biến thể mùa này": tạo board + upload ảnh gốc làm ref node.

## 02/12 tối — Bước 2.1: backend
- `agent/flowboard/routes/ads_library.py` (/api/al/*: meta, facets, creatives, creatives/{key}, concepts, seasons, insight, media) + include trong main.py. DB ở STORAGE_DIR/ads_library/.
- `agent/tests/test_ads_library.py` 6/6 pass (chạy bằng venv của fb-dlib: PYTHONPATH=E:/fb-ads/agent).

## 02/12 khuya — Bước 2.2: frontend
- components/ads-library/AdsLibraryPage.tsx + ads-library.css (tái dùng class dl-*), view 'adslib' (#al?...), mục sidebar 'Thư viện Ads'.
- vite build OK; tsc không lỗi ở file mới (repo có lỗi TS cũ ở canvas/*). node_modules = junction tới E:/fb-dlib.
- TIẾP: chạy dev với DB thật → chụp QA 1366/768/390 → deploy kiểu ddb_ui_publish.

## 02/12 — Bước 2.3: QA + deploy
- QA dev DB thật (docs/design/ads-library/qa/shoot.cjs, 1366/768/390): sửa 500 do SQLite dùng chung giữa thread → kết nối riêng từng thread; nhãn mã lý do tiếng Việt; mobile header/rank.
