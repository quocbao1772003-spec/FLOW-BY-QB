# Thư viện Ads UI v3 — báo cáo

## Đã làm
- Tab: Thư viện / Template win / Insight / Chân dung khách hàng (v=aud) / Cấu trúc camp (v=cs), lưu trong hash.
- Insight: bỏ xếp hạng concept cũ và khối đếm camp; thêm InsightRank.tsx (yếu tố creative, concept, tổ hợp thắng, mục gập "Chưa đủ dữ liệu", chú thích ROAS điều chỉnh).
- AudienceView.tsx: 6 KPI + 17 khối (biểu đồ SVG, bảng sắp xếp được, heatmap tuổi×giới, nhận định tự sinh).
- StructureView.tsx: đề xuất setup theo section, xếp hạng 12 dim, bảng ad set top/bottom cuộn ngang.
- api2.ts, AlShared.tsx (SortTable, DualChart, CiBar, Conf), CSS v3 trong ads-library.css.
- QA: shoot.cjs thêm #al?v=ins/aud/cs + chụp full-page (1366, 390). Lint: 0 lỗi (chỉ GitHub 403).
- Ảnh: docs/design/ads-library/qa/shots/{1366,768,390}-{ins,aud,cs}.png, {1366,390}-{ins,aud,cs}-full.png

## Còn thiếu / lưu ý
- Chưa kiểm kỹ từng khối ở 768; chưa xem lại 390 Insight full.
- "Unknown" tuổi bị lọc (chi <$100) trong khối Tuổi.
- Khối Giới tính: Nam/Không rõ mẫu quá nhỏ, nhận định chỉ tham khảo.
- Ghi chú reco hiển thị nguyên văn evidence từ backend (dài, tiếng Anh pha trộn).
