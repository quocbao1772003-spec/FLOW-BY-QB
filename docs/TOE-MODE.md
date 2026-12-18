# Chế độ C · Móng chân matching (Thẻ mới > Tạo ảnh mẫu)

Luồng: thả ảnh bộ MÓNG TAY nền trắng -> AI vẽ MÓNG CHÂN matching lên base cố định
`agent/flowboard/assets/toe_base/toe_base_square.png` (2 hàng x (1 móng cái + 4 nhỏ)) -> 2 bản (ChatGPT, Nano Banana 3)
-> chọn 1 -> Tạo thẻ (kind "toe").

## API (`/api/kanban/design`)
- `GET /toe/base` -> `{media_id}` (base nạp thành media, cache ở storage/kanban_design/_toe_base.json).
- `POST /toe/jobs` `{media_id, collection_key, collection_name, note<=400}` -> job mode "toe" (form rỗng, không bước AI đọc form). 422 nếu media chưa có.
- `POST /toe/jobs/{id}/generate` `{variants:["gpt","nb3"], model?}` -> chạy song song; 422 nếu job không phải toe.
- Dùng lại route chung: `GET /jobs/{id}`, `/jobs/{id}/variants/{v}/edit|pick`.
- `POST /api/kanban/cards/photoset` thêm `kind:"toe"` (+ `design_job` của job toe bắt buộc).

## Bước mỗi bản (services/kanban_toe.py)
source = base, ref = ảnh tay (GPT: edit_image Codex; NB3: kd._flow_image) -> `kd._clean_star` (xoá dấu ✦/nhãn AI, cả 2 model)
-> chỉ scale về 1080 (không fit/cắt) -> QA vision (layout, màu, motif ngón cái, 4 nhỏ, chữ, sạch, dấu ✦) -> trượt thì tạo lại tối đa 2 lần, giữ bản tốt hơn.
Nhãn model lấy từ `used` thật.

## Thẻ toe
Nhãn "Móng chân", dáng square, 1 ảnh tham chiếu (nền trắng móng chân), vào thẳng "Chờ duyệt", photoset.kind="toe",
`meta.hand_media_id` = ảnh tay gốc. Không chạy ảnh tay/da đen/hộp/thumbnail Canva. Bộ ảnh chân làm ở phase sau.

## Giới hạn
Chưa có bộ ảnh chân; QA dựa vision nên có thể lọt; `design` meta của thẻ toe không có khóa (chỗ đọc đã dùng .get).
Resume sau deploy chạy lại bản đang dở từ đầu.

## v2 (18/12, Owner FAIL bản thử: NB vẽ nền hồng đục + cherry phẳng)
- Chỉ ChatGPT: `VARIANTS=("gpt",)`; `POST /toe/jobs/{id}/generate` mặc định `["gpt"]`, nb3 -> 422. UI 1 thẻ kết quả + nút "Tạo bản ChatGPT".
- `kanban_toe.hand_palette(raw)`: k-means 6 cụm trên pixel móng (bỏ nền gần màu góc, bỏ highlight trắng) -> `[{hex, ratio}]`, cụm lớn nhất = nền móng; lưu `job.palette`, đưa HEX (base/accent) vào prompt.
- `TOE_PROMPT` viết lại theo hướng CHÉP: móng cái chân = copy móng cái tay (cùng nền trong, cùng motif/3D), 4 móng nhỏ = nền móng tay hoặc màu accent + tối đa 1 element chép từ tay.
- Ref GPT = [ảnh tay, example_hand_reindeer, example_toe_reindeer] (ảnh 3-4 làm ví dụ phong cách). Thiếu file ví dụ thì bỏ.
- QA code: `colour_issues` lấy màu trung vị giữa mỗi 10 móng chân (toạ độ cố định theo base), CIEDE2000 tới màu gần nhất bảng tay, > 12 thì trượt + issue "colour X off by dE". Vision QA thêm `faithful_ok`. Cờ ép bool thường.
- Giới hạn: vùng lấy mẫu là toạ độ ước lượng của khay base (4 móng nhỏ chia đều x 458-818); móng nhỏ lệch nhiều có thể đo trúng nền.
