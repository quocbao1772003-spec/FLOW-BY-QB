# Thư viện Ads UI v2 - báo cáo

Đã làm (frontend/src/components/ads-library/*):
- Cột giữa mặc định là lưới masonry, ảnh đúng tỉ lệ gốc (object-fit contain), ô có nhãn, ROAS, chi, badge "Đang chạy". Bấm ô mới mở chi tiết (nút "Về lưới", hash giữ k=). Cột phải: xếp hạng concept ở lưới, thẻ concept ở chi tiết.
- Lightbox.tsx: bấm ảnh chi tiết xem to; video phát bằng video controls (poster=thumb); thiếu file thì báo "Chưa tải video" và hiện thumbnail.
- LifeChart.tsx (SVG): cột chi/ngày, ROAS 7 ngày lăn, CTR, đường hoà vốn và ngưỡng thắng, vùng học/đỉnh/mỏi (lần test chi nhiều nhất, map ngày-có-chi về ngày thật), chú giải, tooltip hover, bảng vòng đời từng ad set.
- Bộ lọc trái: Trạng thái (Tất cả/Đang chạy/Đã tắt + đếm), Thời gian chạy (30/90/Tất cả + 2 ô ngày) -> status/d0/d1 trên hash.
- Tab "Template win" (hash v=tpl): lưới template, concept, ROAS, chi, đơn, ROAS tuần đỉnh, mỏi ~ngày X, đề xuất scale; bấm mở chi tiết ở tab Thư viện.
- Responsive 1366/768/390 không cuộn ngang.

Ảnh QA: E:/fb-ads/docs/design/ads-library/qa/shots/ (1366-lib, 1366-det, 1366-chart, 1366-tpl, 390-lib, lightbox...). Script: qa/shoot.cjs đã thêm bước det/tpl/lightbox.

Còn thiếu / lưu ý:
- Lưới tải tối đa 150 creative (chưa phân trang/cuộn vô hạn).
- Badge "Đang chạy" ở ô lưới suy từ last_date >= d1-2 (list API không trả live theo ad); chính xác nhất là lọc Trạng thái.
- Lint "wrap:al-lbb" là nút 2 dòng chủ ý (nhãn + số đếm).
- Lightbox chưa có điều hướng trái/phải.
