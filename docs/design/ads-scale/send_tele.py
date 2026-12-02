"""Gửi spec + mockup tính năng SCALE / Feed đối thủ / Clone cho Owner qua @handora_meta_ads_bot. Nút do approval_bot.py listen xử lý -> library/decisions.jsonl."""
import os, sys, zipfile
sys.stdout.reconfigure(encoding='utf-8')
LIB = r'C:\Users\ADMIN\orca\projects\ai-company-os\companies\handora\meta-ads\library'
sys.path.insert(0, os.path.join(os.path.dirname(LIB), 'bot'))
import approval_bot as B
D = os.path.dirname(os.path.abspath(__file__))
SH = os.path.join(D, 'shots')
ID = 'ADSLIB-scale-spec-v1'

z = os.path.join(D, 'ads-scale-mockup.zip')
with zipfile.ZipFile(z, 'w', zipfile.ZIP_DEFLATED) as f:
    for n in ['index.html', 'app.js', 'scale.css']:
        f.write(os.path.join(D, n), n)
    for n in os.listdir(os.path.join(D, 'img')):
        f.write(os.path.join(D, 'img', n), 'img/' + n)

shots = [
 ('00-lib-1366.png', '1 · Lưới Thư viện: chỉ ad win có nút Scale'),
 ('01-step1-1366.png', '2 · Bước 1: nhận diện khuôn ad gốc, có SP hay chỉ đồ hoạ'),
 ('02-step2-1366.png', '3 · Bước 2: chọn tệp SP (preset / CUSTOM dán link)'),
 ('03-step3-1366.png', '4 · Bước 3: kiểm ảnh ref tương đương, thiếu thì nối top'),
 ('04-step4-1366.png', '5 · Bước 4: AI đoán mùa/collection/ưu đãi/thông điệp, anh sửa được'),
 ('05-step5-1366.png', '6 · Bước 5: tạo song song, thời gian + chi phí ước tính'),
 ('06-result-1366.png', '7 · Kết quả: điểm QA từng tiêu chí, Duyệt/Từ chối, ads copy'),
 ('07-feed-1366.png', '8 · Tab Feed đối thủ (Ersa ưu tiên), dấu hiệu win, nút Clone'),
 ('08-clone-step1-1366.png', '9 · Clone ad đối thủ: cùng wizard, đổi SP/màu/chữ/logo sang Handora'),
 ('06-result-390.png', '10 · Mobile 390'),
]
media = [{'type': 'photo', 'media': f'attach://p{i}', 'caption': c} for i, (fn, c) in enumerate(shots)]
import json
B.api_files('sendMediaGroup', {'chat_id': B.CHAT, 'media': json.dumps(media)},
            {f'p{i}': os.path.join(SH, fn) for i, (fn, _) in enumerate(shots)})
for p, cap in [
    (os.path.join(LIB, 'scale', 'SPEC-SCALE.md'), 'Spec + sơ đồ luồng + ước tính thời gian/chi phí'),
    (os.path.join(LIB, 'scale', 'QA-CRITERIA.md'), 'Bảng 28 tiêu chí QA (lấy từ luật anh đã chốt + lịch sử duyệt/từ chối)'),
    (os.path.join(LIB, 'scale', 'PRESETS.md'), '10 preset tệp SP + top 10 chạy thử hôm nay'),
    (z, 'Mockup bấm thử: giải nén, mở index.html'),
]:
    B.api_files('sendDocument', {'chat_id': B.CHAT, 'caption': cap}, {'document': p})

text = ('🚀 Thư viện Ads: SPEC + MOCKUP tính năng SCALE, FEED ĐỐI THỦ và CLONE (chưa code)\n\n'
 'SCALE: ad thắng có nút Scale. Luồng: chọn tệp SP (bán chạy, mới, SP trong ad win, thêm giỏ cao, đang lên, hợp mùa, cùng collection/màu, đã bán mà chưa có ad, hoặc CUSTOM dán link) '
 '→ kiểm ảnh ref gần giống ảnh gốc (tay/hộp/tư thế), SP thiếu ảnh thì lấy SP kế tiếp cho đủ số '
 '→ quét ưu đãi ACTIVE, giá gạch, collection, mùa để AI đề xuất, anh sửa được '
 '→ GPT Image 2.6 chạy 6 luồng song song, Canva tách nền có cache, ghép bằng khuôn đã duyệt, logo dán bằng code, chữ do Claude viết '
 '→ QA 28 tiêu chí (chữ không đè móng, offer to hơn tên SP, feed 1080×1350, claim đúng ưu đãi…) và học từ lý do anh từng từ chối '
 '→ gửi anh Duyệt/Từ chối → duyệt xong thì viết ads copy. Creative chỉ có đồ hoạ + chữ thì bỏ qua bước chọn SP.\n\n'
 'FEED ĐỐI THỦ: tự kéo Meta Ads Library mỗi sáng (Ersa ưu tiên, Glamnetic, Dashing Diva, KISS, Olive & June…), hiện số ngày đã chạy, số biến thể và nhãn "dấu hiệu win". '
 'Nút CLONE dùng cùng luồng trên: giữ bố cục, đổi sang SP/màu/chữ/logo Handora, không chép logo/ảnh đối thủ.\n\n'
 'Ước tính mỗi lần 10 creative có SP: khoảng 13–20 phút (khoảng 8–12 phút khi đã có cache), chi phí khoảng $3–6 tiền GPT Image (con số ước lượng, sẽ đo thật ở lần chạy đầu). Creative chỉ có chữ: khoảng 6–10 phút.\n'
 'Dữ liệu còn thiếu: không có tồn kho (hàng làm theo đơn) nên đã đổi preset tồn kho thành "đã bán mà chưa có ad"; số thêm giỏ theo SP mới có cho 16 SP.\n'
 'KHÔNG tạo hay bật ads trên Meta.\n\n'
 'Anh bấm Duyệt để em code, hoặc Bỏ qua và ghi điểm cần sửa.')
B.api('sendMessage', chat_id=B.CHAT, text=text, reply_markup=B.kb(ID))
print('sent')
