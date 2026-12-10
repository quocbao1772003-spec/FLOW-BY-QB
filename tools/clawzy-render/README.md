# clawzy-render — engine thật của app Clawzy (Nail Studio) chạy headless

Dùng cho bản **(c) Clawzy** của Kanban "Thẻ mới → Tạo ảnh mẫu": Claude nhìn ảnh + form rồi điền spec,
engine của app vẽ bộ 10 móng nền trắng **đúng như người dùng tự tạo trong app**.

## Lấy gì từ Clawzy (repo `REA/apps/nail-studio`, chỉ đọc)

Không chép tay hay viết lại: `build-app.mjs` bundle thẳng mã nguồn app bằng esbuild:

- `app/src/engine` — `StudioDocument` (schema zod, reducers `applyBase/applyFrench/applyDots/applyOmbre/addDecor`),
  khung móng mm (`frameFor`), French 8 kiểu + `FRENCH_STYLE_BOUNDS`, thư viện pattern vector.
- `app/src/render` — `paintLayout` / `paintNail` (nền gel, French, dots, ombré, pattern, dome, gloss, rim).
- `app/src/features/studio` (phần thuần TS) — `nearestGelInGroup`, `finishGroupOf`, `withPatternBase`,
  `patternCoverMm`.
- `packages/nail-finish` (catalog 443 gel + SkSL finish), `packages/nail-engine`.
- `@shopify/react-native-skia` bản web (JsiSk trên CanvasKit) + `canvaskit-wasm` 0.41; React Native/Expo được thay
  bằng `src/rn-shim.cjs` (bộ vẽ không cần UI).

## Giới hạn người dùng được giữ nguyên (`src/app-core.ts`)

| Phần | Giới hạn như UI app |
|---|---|
| Màu | Mọi màu snap về gel gần nhất trong catalog theo nhóm finish (cream, matte, jelly, cateye, chrome, glitter, shimmer, metallic, holographic) |
| French | 8 kiểu; độ sâu = thanh trượt 0–100 % trong khoảng thật của từng kiểu (vd classic 14–34 % chiều dài); độ cong theo cửa sổ của kiểu; góc −45..45° |
| Ombré | kiểu của app, position 0.1–0.9, blend 0.1–1, nhóm finish khoá theo nền |
| Dots | đầu chấm 1–4 mm, mật độ 1–10, vùng tip/body chỉ khi có French, sơn chỉ Cream/Matte |
| Pattern | chỉ pattern vector của thư viện, phủ cả móng như nút Pattern, màu theo số slot |

Kết quả là một `StudioDocument` hợp lệ (qua `validate()` của app), có thể mở lại trong app.

## Cách gọi

```bash
node app-dist/clawzy-app.cjs spec.json        # hoặc: echo '{...}' | node app-dist/clawzy-app.cjs -
node app-dist/clawzy-app.cjs --catalog         # danh sách lựa chọn hợp lệ (pattern, French bounds...)
```

Spec: `{shape, length, size?, size_px?, out, doc_out?, top:[5], bottom:[5]}` (ngón cái → ngón út), mỗi móng:
`base{hex,group}`, `french?{style,depth,curve?,angle?,hex,group?}`, `ombre?{style,position,blend,hex}`,
`dots?{size,density,zone,grid?,hex,group}`, `pattern?{id,colors,scope}`. In ra `{"ok":true,"out":...,"notes":[...]}`
(notes = chỗ bị kẹp/đổi theo luật app). Render 1600 px mất ~40 s CPU (SkSL chạy CPU).

Trong Flowboard: `agent/flowboard/services/kanban_design.py` → `clawzy_spec()` (Claude vision điền spec, kèm danh sách
pattern từ `--catalog`) → `clawzy_render()` (gọi CLI, có ram_guard).

## Build lại khi app Clawzy đổi

```bash
npm i                                  # esbuild + canvaskit-wasm
CLAWZY_APP=C:/Users/ADMIN/orca/workspaces/2Brain/REA/apps/nail-studio/app node build-app.mjs
```

`app-dist/clawzy-app.cjs` được commit (Docker không có repo Clawzy); dòng đầu file ghi commit nail-studio đã bundle.
