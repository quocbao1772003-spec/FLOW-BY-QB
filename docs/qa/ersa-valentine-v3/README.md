# Ersa hạng 4–6 → Valentine 2027 — redesign v3 (bảng màu không trùng), lô 321cb840ddff (11/12/2026)

Code 259c42a (deploy bằng deploy.sh, public /api/health 200). Owner chê v2: 3 mẫu đều đỏ / nâu / tím.
v3: AI lập 9 bảng màu cho cả lô trước (n mẫu × 3 PA), code đo ΔE00 (màu chủ đạo, bỏ trắng/kem), trùng thì bắt AI đổi, còn trùng thì thay bằng bảng dự phòng; phân tích từng mẫu bị ép dùng 3 bảng của mình; QA ảnh có `palette_ok` (màu móng gần bảng của chính PA hơn mọi bảng khác của mẫu/lô).

| SKU | Mẫu Ersa | PA1 | PA2 | PA3 |
|---|---|---|---|---|
| QB_VLT_E07 | Eldorado | Thư tình airmail — xanh airmail + kem + đỏ tem (GPT 8 ✓, NB 8 ✓) | Kẹo tim tỏ tình — pastel mint/bơ/hồng/tím (GPT 7 ✗ handmade, NB 8 ✓) | Hẹn hò noir — đen/trắng/bạc (GPT 8 ✓, NB 8 ✓) |
| QB_VLT_E08 | Celestial Star | Hẹn hò hoàng hôn — cam đào (GPT 8 ✓, NB 7 ✗ handmade) | Disco neon — fuchsia/cyan/tím/đen (GPT 8 ✓, NB 7 ✗ handmade) | Lời hứa đại dương — teal (GPT 8 ✓, NB 7 ✗ clean) |
| QB_VLT_E09 | Amber Bloom | Sáng mật ong — vàng bơ (GPT 7 ✓, NB 7 ✗ palette) | Picnic hoa khô — olive/nâu đất (GPT 7 ✗ handmade, NB 7 ✗ layout) | Hẹn hò biển xanh — xanh biển, bảng dự phòng code (GPT 7 ✗, NB 7 ✗ handmade) |

QA tự động: 9/18 đạt; palette_ok 17/18 (E09 PA1 NB lệch sang bảng PA2). Model: GPT qua API OpenAI dự phòng, NB3 hết lượt → Nano Banana 2.1.
Cần xem: E07 PA1 (xanh airmail) và E09 PA3 (xanh biển) đều họ xanh dương dù code tính khác (ΔE ≥ ngưỡng); E09 PA3 (sóng, sứa, mỏ neo) ít chất Valentine; E09 PA2 olive/nâu gần màu gốc Amber Bloom.
