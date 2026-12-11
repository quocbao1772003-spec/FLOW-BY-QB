# Ersa Holiday Nails 2026 (hạng 4–6) → Valentine 2027 — redesign v2, lô f73dda71ff21 (11/12/2026)

Prod: deploy 59d32e5 rồi 7d683f5 bằng `/opt/flowboard/deploy/deploy.sh` (app lên lại 15s), `https://flowboard.flowytb.app/api/health` 200.
Nguồn: `holiday-nails-2026?sort_by=best-selling` (bỏ gift card): 1–3 Spiced Bloom/Mocha Mist/Lush Green (lô cũ), **4 Eldorado, 5 Celestial Star, 6 Amber Bloom**.
Đầu vào: ảnh khay đủ 10 móng (layout `tray10`, src_order 0-1-2-3-4, giữ nguyên vị trí). Mỗi mẫu 3 PA = 3 chủ đề con (element + bảng màu riêng), mỗi PA 2 model.
Model: GPT qua API OpenAI dự phòng (gói ChatGPT hết lượt); NB3 hết lượt → Nano Banana 2.1. Giãn 30–60s do server (`processor._pace_image_send`).

| SKU | Mẫu Ersa | PA1 | PA2 | PA3 | QA tự động (đạt/6) |
|---|---|---|---|---|---|
| QB_VLT_E04 | Eldorado | Tim đỏ & vàng hồng (GPT 8 ✓, NB 8 ✓) | Nude sô-cô-la & champagne (GPT 8 ✓, NB 8 ✓) | Lavender & bạc, ổ khoá (GPT 8 ✓, NB 8 ✓ chấm bù) | 6/6 |
| QB_VLT_E05 | Celestial Star | Tim đỏ & nơ lụa (GPT 9 ✓, NB 8 ✗ mép út dưới phai french) | Thư tình cổ điển (GPT 8 ✓, NB 8 ✓) | Hẹn hò champagne (GPT 8 ✓, NB 8 ✗ vệt xám đầu út đen) | 4/6 |
| QB_VLT_E06 | Amber Bloom | Cupid & tim (GPT 7 ✗ handmade, NB 8 ✓) | Sô-cô-la & thư tình (GPT 7 ✗, NB 7 ✗ french ngón giữa lệch sang cạnh) | Đêm trăng cầu hôn (GPT 7 ✗ trông AI – chấm bù, NB 7 ✗ handmade) | 1/6 |

Ghi chú: 2 ảnh E04 nb3_2, E06 gpt_2 thiếu QA vì deploy 13:16 UTC khởi động lại server giữa lúc tạo, đường nối lại (`_resume_variant`) bỏ qua bước tự chấm. Đã sửa ở 7d683f5 (ảnh nối lại vẫn được chấm) và chấm bù 2 ảnh này trên prod. E06 trượt chủ yếu vì hoạ tiết line-art còn đều/sắc như vector (lỗi trông AI) và vài móng lệch bố cục gốc.
