# clawzy-render — Clawzy nail renderer, headless (Flowboard)

Bản (c) "Đồ hoạ Clawzy" của mode **Tạo ảnh mẫu** trong popup Kanban "Thẻ mới" (Owner 10/12/2026).

## Lấy gì từ Clawzy (chỉ copy, không sửa repo Clawzy)
Nguồn: `C:/Users/ADMIN/orca/workspaces/2Brain/REA/apps/nail-studio/packages/`
- `vendor/nail-engine/` = `nail-engine/src` (commit f6aa0ce, 07/12): dáng móng thật Handora
  (`generateNail/generateHand`, 6 dáng × độ dài, tỉ lệ ngón), French tip cong ôm đầu móng (`frenchTipPath`),
  bố cục khay 2×5 căn đầu móng Handora (`tenSet`, `alignRow`, `shuffleDesigns` luật Ersa).
- `vendor/nail-finish/shaders/` = `nail-finish/src/shaders` (commit 881844f, 06/12): shader SkSL sơn gel ghép
  được `composeFinish({base, effects, surface})` — base cream/jelly/crelly/neon; hiệu ứng shimmer, pearl,
  glitter, metallic, chrome (aurora/glazed), cat-eye (moonlight/diamond…), holo, duochrome; mặt bóng/lì/satin/
  sugar — và shader hoạ tiết leopard/cow/stripe/lace.
- Không lấy: textures ảnh chụp (manifest 800 KB), React/Skia UI, Studio document.

`src/tray.ts` (mới): vẽ khay 10 móng nền trắng bằng canvaskit-wasm (giống `nail-finish/scripts/render.ts`),
mỗi móng xếp lớp: base gel → ombre → hoạ tiết → French → line (vàng/bạc) → chấm bi lưới so le. Không đổ bóng
dưới móng (luật ảnh nền trắng), viền mảnh 10% để móng trắng vẫn thấy trên nền trắng.

## Cách gọi
```
npm ci && npm run build                       # -> dist/clawzy-render.cjs (esbuild, canvaskit-wasm external)
echo '{"shape":"almond","length":"medium","size":2048,"out":"x.png",
       "top":[{"base":{"hex":"#F6D9D3"},"french":{"hex":"#FFFFFF","style":"classic"}}, ... 5 móng],
       "bottom":[... 5 móng]}' | node dist/clawzy-render.cjs
# stdout: {"ok":true,"out":"x.png","width":2048,"height":2048}
```
Móng: `base{hex,finish,effects[],surface}`, `ombre{hex,dir:tip|cuticle,start,end}`,
`french{hex,style:classic|deep|slanted|vTip,t}`, `dots{hex,size,gap,from,to}`,
`pattern{id:leopard|cow|stripe|lace,hex,hex2,scale,area}`, `lines[{hex,y,angle,width,metal}]`.

Server: `agent/flowboard/services/kanban_design.py` → `clawzy_spec()` (Claude đọc form + ảnh chính, trả JSON
tham số) → `clawzy_render()` (chạy node, lưu PNG làm media). Docker build stage `clawzy` trong `Dockerfile`.
