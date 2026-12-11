# Thư viện bảng màu "đeo được" — Handora Nails (11/12/2026)

File dùng chung (máy đọc): `agent/flowboard/assets/palettes/wearable_gel_palettes.json`
(bản sao cho kế hoạch Valentine 2027: `C:/Users/ADMIN/orca/projects/2Brain/docs/palettes/wearable_gel_palettes.json`).
Ảnh xem nhanh: `docs/palettes/wearable_gel_palettes.png`.

## Vì sao
Owner 11/12: bảng màu vẫn phải khác nhau nhưng ƯU TIÊN TÍNH ỨNG DỤNG — khách nữ US/CA/AU/EU, mọi tuổi, đeo đi làm/đi chơi;
tránh màu lạ khó đeo (xanh biển ít chất Valentine, neon gắt).

## Nguồn màu (spy 11/12/2026)
71 màu gel thật đang BÁN CHẠY (thứ tự `sort_by=best-selling` của web hãng / nhà bán salon Beyond Polish) + 3 nhũ kim loại:
- **DND** — dndgel.com best-selling: Cherry Mocha #751, Ferrari Red #430, Boston University Red #429, Perfect Nude #867, Ballet Pink #601, How Do U Neutral #871, Scarlett Dreams #753, Fudgsicle #750, Walnut Brown #052, Perfect White DIVA #156, Gimmie' Butter, Aurora Green, Tea-Time, Pearly Pink, Spiced Brown, Matrix DIVA, Pink Bubble, Clique-Bait DIVA, Left Him On Red DIVA.
- **Kiara Sky** — kiarasky.com/collections/gel-polish best-selling: Cheeky G607, Exposed G603, Only Natural G492, Snow Bunny, Frosted Sugar G555.
- **Madam Glam** — madamglam.com/collections/gel-polish best-selling: Deep Burgundy, Baby Pink, Back to Cali, Stylishly Fashionable, XOXO, Vintage Pink, All Natural, Dark Side, True Fire Brick Red, OMG Pink, Amor Azul, LA Style, Ballerina, Cashmere Grey, Pillow Talk, Raspberry Explosion, Soft Pink, Daydream, Behind the Scenes, Deep Emerald, Bright Honey, The Red.
- **OPI GelColor** — beyondpolish.com/collections/opi-valentines-day-gelcolor (best-selling) + winter-holiday-nail-colors: OPI'm a Bubble Bunny, Bubble Bath, Lincoln Park After Brunch, Put It In Neutral, Throw Me A Wink, Bare My Soul, Cajun Shrimp, Dopa-mani, Lisbon Wants Moor, The Thrill of Brazil, Strawberry Margarita, Throw Me A Kiss, Aurora Berry-Alis, Big Apple Energy + Bathtime Bubbly (OPIcons Spring 2026), Color So Hot It Berns, Princesses Rule!, Pink In Bio, Mimosas For The Mr. & Mrs., Chiffon-d Of You, Every Month Is Oktoberfest (Fall '26), White Choco-Hot, Merry Crunch-Mas.
- **The GelBottle Inc** — Valentine's collection (beyondpolish.com/collections/the-gelbottle-inc-valentines-day-collection): Bliss Cat Eye (Be Mine, Adore, Sweet Heart chỉ có ảnh tay → không lấy HEX).

Mỗi màu trong JSON có `url` trang sản phẩm + `source` (hạng bán chạy). **HEX = đo bằng code ở tâm ô swatch** trên ảnh sản phẩm
(gần đúng ±ánh sáng ảnh, không phải mã do hãng công bố). Ảnh không phải swatch (ảnh tay, chai, nền màu) đã loại bằng mắt.

Chưa lấy được: bộ Valentine 2027 chính thức của OPI / CND / Gelish / Aprés chưa công bố (11/12/2026, tìm không thấy);
CND mùa đông 2026: Glacial Illusion (Ice Bar, Cashmere Wrap, Radiant Chill, Alpine Plum, Mystic Slate, Winter Nights —
https://behindthechair.com/product-announcements/glacial-illusion-collection/) và Glittercore Holiday 2026
(https://www.beyondpolish.com/blogs/news/cnd-glittercore-holiday-2026-collection) — chỉ có tên, chưa đo HEX.
Shopify các hãng chặn IP máy (429) nên lấy qua r.jina.ai.

## Bảng màu (25)
Mỗi bảng: `colors` (id màu gel, màu đầu = màu chính), `occasions` (valentine/winter/holiday/everyday/spring/bridal/party),
`ages` (20s / 30-40s / 50+), `wear` 1–5 (5 = mọi tuổi, đi làm được; hot-pink-pop = 3, chỉ dùng tối đa 1 lần/lô), `uses_vi`.
12 bảng khác hẳn nhau (ΔE00 màu chính ≥ 12): classic-red, milky-pink-french, mocha-latte, dusty-rose, cherry-mocha,
peach-blush, lilac-dream, black-tie, emerald-holiday, navy-velvet, butter-cream, hot-pink-pop — đủ cho lô 4 mẫu × 3 PA;
lô lớn hơn thì được lặp bảng giữa các mẫu khác nhau, không lặp trong 1 mẫu.

## Flowboard Redesign dùng thế nào (services/kanban_palette.py)
1. Lô: AI chọn 3 bảng/mẫu **chỉ từ thư viện** (id), ưu tiên wear cao + đúng dịp; code kiểm ΔE00, trùng → AI chọn lại → code tự điền từ thư viện.
2. Mẫu lẻ cũng lập 3 bảng từ thư viện trước khi phân tích.
3. QA ảnh: `palette_ok` (đúng bảng của PA), `wearable_ok` (vision: đeo đi làm/đi chơi được), `wear` = điểm ứng dụng (TB wear thư viện + vision, đạt ≥ 3.5).
4. Luật hoạ tiết (Owner 11/12): hoạ tiết trừu tượng nghệ thuật (vân cánh bướm, loang watercolor/marble/aura, vệt cọ, line tự do, khối nặn hữu cơ, foil, ombre, cat-eye); tim/nơ/cherry tiết chế; cấm đồ vật tượng hình — code chặn `new_object` tượng hình, QA có `abstract_ok`.
