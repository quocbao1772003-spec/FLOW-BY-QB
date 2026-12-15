# Đề xuất: tự ghép lõi khay vào ảnh hộp chuẩn (chưa làm) — 16/12/2026

## Vấn đề
Ảnh hộp (shot 6) do NB3 vẽ lại cả khung cảnh nên hay trôi: hộp thẳng thay vì nghiêng ~10° như ảnh chuẩn
(node 04, `c88db460-…`), lệch vị trí/kích thước, dáng móng sai. Owner FAIL VLT_03/39 (15/12). Đã sửa tay bằng ghép.

## Cách đã làm tay (cho 2 ảnh)
1. Lấy ảnh thô NB3 (hộp, nền sạch). Xác định 4 góc lõi khay trắng trên ảnh sinh ra (G) và trên ảnh chuẩn (R, cố định:
   TL(439,600) TR(1454,375) BR(1691,1443) BL(650,1653) trên khung 2048).
2. `cv2.getPerspectiveTransform(G → R)`, warp ảnh sinh ra, mặt nạ = đa giác R co vào ~34px, làm mờ mép 6px,
   dán lõi khay vào ảnh chuẩn. Phần ngoài khay (viền hộp nghiêng, nắp, son, nhẫn, hoa khô) lấy 100% từ ảnh chuẩn
   → không trôi vị trí, không còn ✦ (ảnh chuẩn không có).
3. Kết quả đạt khi soi mắt (hộp đúng độ xoay/vị trí, chữ Handora Nails khớp).

## Đề xuất tự động hoá
- Trong `kanban_photoset.run` (shot `6_box`) và `kanban._clean_result_inner` (photo label "6 Hộp"): sau NB3 + làm sạch,
  gọi `box_composite(gen_png) -> png`.
- Tìm 4 góc lõi khay trên ảnh sinh ra: khay luôn nằm gần trung tâm, nền trắng sáng (V>200, S<45) lớn nhất, fill holes,
  `approxPolyDP`/`minAreaRect` → 4 góc. Cần ràng buộc: diện tích 35–55% khung, tỷ lệ cạnh 0.85–1.2, tâm trong vùng
  giữa; không đạt → bỏ qua ghép, để `qa_photo` box_off xử lý như hiện tại (tạo lại).
- Prompt hộp đổi thành "vẽ 10 móng trong khay, giữ nguyên hộp" vì hộp sẽ bị thay bằng ảnh chuẩn → bớt lỗi dáng hộp.
- QA: `box_off` chạy sau ghép (kỳ vọng luôn đạt); thêm kiểm: nail không đè chữ Handora Nails, không tràn khay.
- Ảnh chuẩn khác bộ/mùa: `REF` corners đọc từ metadata của bộ ảnh chuẩn (hiện 1 bộ cố định) — cần bảng corners theo ref.

## Rủi ro
- Lõi khay sinh ra có góc bo/nghiêng khác ảnh chuẩn → méo nhẹ móng (tỷ lệ cạnh G lệch R tới ~10%): giới hạn bằng
  tolerance ở trên hoặc dùng similarity thay perspective khi lệch lớn.
- Đường viền khay (kính trong) giữa lõi và khung chuẩn có thể thấy vệt mờ (đã thấy nhẹ ở bên trái khay VLT_39):
  cần feather rộng hơn/inpaint mép.
- Bóng đổ của móng ở sát mép khay.

## Ước lượng công
- Viết `box_composite` + dò góc + giới hạn an toàn + test (ảnh mẫu 10 hộp): ~0,5–1 ngày.
- Tích hợp vào 2 đường tạo ảnh + QA + comment thẻ + chạy lại 90 hộp để so sánh: ~0,5 ngày.
- QA mắt contact sheet + hiệu chỉnh ngưỡng: ~0,5 ngày.
Tổng ~1,5–2 ngày công; hiệu quả: bỏ vòng "FAIL hộp lệch → tạo lại" (mỗi lần tốn 1 lượt NB3 + 2–5 phút QA vision).
