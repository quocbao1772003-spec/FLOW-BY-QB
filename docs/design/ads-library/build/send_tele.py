"""Gửi mockup Thư viện Ads cho Owner qua @handora_meta_ads_bot. Nút ok|/no| do approval_bot.py listen (đang chạy) xử lý -> library/decisions.jsonl."""
import os, sys, json
sys.stdout.reconfigure(encoding='utf-8')
sys.path.insert(0, r'C:\Users\ADMIN\orca\projects\ai-company-os\companies\handora\meta-ads\bot')
import approval_bot as B
SEND = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'send'))
ID = 'ads-library-mockup-v2'
docs = [
 ('1-thu-vien-1366.jpg', '1/4 · Tab Thư viện Ads (laptop 1366): Bộ lọc | Thẻ creative (số Meta, nhóm khách, lịch sử test, copy, tag AI, nút "Tạo biến thể mùa này") | Cùng concept + xếp hạng concept.'),
 ('2-insight-1366.jpg', '2/4 · Trang Insight: concept thắng, win do yếu tố nào, concept × mùa, chữ trên ảnh, cấu trúc camp, cấm test lại.'),
 ('3-tablet-768.jpg', '3/4 · Tablet 768: bộ lọc thành ngăn kéo.'),
 ('4-mobile-390.jpg', '4/4 · Mobile 390: 1 cột, tab Creative / Cùng concept; Insight xếp dọc.'),
 ('thu-vien-ads-mockup.html', 'File mockup bấm thử được (mở bằng trình duyệt): đổi Thư viện/Insight, bấm ảnh để xem creative khác.'),
]
for f, cap in docs:
    B.api_files('sendDocument', {'chat_id': B.CHAT, 'caption': cap}, {'document': os.path.join(SEND, f)})
text = ('📚 Thư viện Ads trên Flowboard: MOCKUP v2 (dữ liệu THẬT từ DB Phòng Meta Ads), thay bản v1 lúc nãy\n\n'
        'Bố cục giống Thư viện thiết kế (chỉ giao diện tối): Bộ lọc (nhãn win/loss, khách mới/retarget, concept, định dạng, chủ thể, mùa, ưu đãi, chữ trên ảnh, thời gian) | '
        'Thẻ creative | Cùng concept + xếp hạng. Tab Insight riêng.\n\n'
        'Số liệu thật từ ads_library.sqlite: 3.462 creative, 4.405 ad, chi $276k, 27/11/2025 → 02/12/2026; mockup hiện 90 creative chi nhiều nhất. Concept tạm gắn tay để minh hoạ (luồng B đang gắn tag AI); '
        'khối "Win do yếu tố nào" là số minh hoạ, chờ báo cáo phân tích của Phòng Meta Ads.\n'
        'Nút "Tạo biến thể mùa này" sẽ mở 1 board Flowboard mới với ảnh gốc làm ref.\n'
        'Chỉ ĐỌC dữ liệu, không sửa gì trên Meta.\n\n'
        'Bấm Duyệt để em code khi có DB thật, hoặc Bỏ qua + ghi điều cần sửa.')
B.api('sendMessage', chat_id=B.CHAT, text=text, reply_markup=B.kb(ID))
print('sent')
