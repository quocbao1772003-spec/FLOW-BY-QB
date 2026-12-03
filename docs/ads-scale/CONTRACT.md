# Ads Scale — hợp đồng chung cho các agent (v1, 03/12/2026)
Spec Owner đã duyệt: `C:/Users/ADMIN/orca/projects/ai-company-os/companies/handora/meta-ads/library/scale/SPEC-SCALE.md`
(+ QA-CRITERIA.md, PRESETS.md cùng thư mục). Mockup duyệt: `E:/fb-scale/docs/design/ads-scale/` (index.html, app.js, scale.css, shots/).

## Kiến trúc
- **Flowboard server** (nail-sg, 2 vCPU): chỉ LƯU trạng thái + hiển thị. Route mới `agent/flowboard/routes/ads_scale.py`, prefix `/api/as`, DB riêng `STORAGE_DIR/ads_scale/scale.sqlite` (tự tạo bảng), media kết quả `STORAGE_DIR/ads_scale/media/`. KHÔNG ghi vào `ads_library.sqlite`.
- **Runner** (máy chính, Python 3): `C:/Users/ADMIN/orca/workspaces/Tối ưu SEO/Meta-ads/ads-library/scale-runner/`. Poll `/api/as/jobs?status=queued` → chạy pipeline → PATCH tiến độ/kết quả, upload ảnh. Dùng Flowboard REST (token như `Team-ý-tưởng-2/scripts/fb_gpt.py`: `~/.claude.json` mcpServers.flowboard.env FLOWBOARD_URL/FLOWBOARD_TOKEN, header User-Agent curl/8.5.0), LLM qua router (`Meta-ads/ads-library/scripts/llm.py` ask/ask_json/img_block), Shopify token `C:/Users/ADMIN/orca/projects/ai-company-os/companies/handora/seo/secrets/shopify.env`, DB Thư viện đọc-chỉ `Meta-ads/ads-library/data/ads_library.sqlite` (mode=ro).
- Mọi bước nặng gọi ram_guard fail-open: `sys.path.insert(0, r'C:\ProgramData\handora-ram'); import ram_guard as _rg` → `_rg.wait(<GB>, 'scale-<bước>')`.
- KHÔNG gọi Meta API ghi, KHÔNG tạo/bật ads.

## Bảng scale.sqlite (server)
- `jobs(id TEXT PK, kind 'scale'|'clone', source_key TEXT  -- creative_key Thư viện hoặc 'comp:<ad_archive_id>',
  has_product INT, status 'draft'|'queued'|'running'|'review'|'done'|'failed'|'cancelled', step INT 1..6,
  params_json  -- {preset, n, custom_urls[], campaign:{season, collection, offers[], keys[], headline, message}}
  analysis_json -- kết quả bước 1 (template, ref_need, text_slots…)
  products_json -- [{product_id, handle, title, image, orders30, atc, rate, picked}]
  progress_json -- {pct, stage, eta_s, cost_usd, log[]}
  cost_usd REAL, created_by, created_at, updated_at, error TEXT)`
- `items(id TEXT PK, job_id, idx INT, product_handle, ref_url, ref_score INT, ref_status 'ok'|'weak'|'miss'|'replaced',
  status 'pending'|'gen'|'qa'|'ready'|'approved'|'rejected'|'redo'|'failed', image_path TEXT (tương đối media/),
  qa_score INT, qa_json -- [{code:'Q02', name, pass:bool, hard:bool, why}], reason TEXT (lý do từ chối),
  copy_json -- {primary, headline, description}, cost_usd REAL, updated_at)`
- `comp_ads(id TEXT PK=ad_archive_id, brand, page_id, start_date, last_seen, days_running INT, versions INT,
  type 'image'|'video'|'carousel'|'dpa', ad_kind 'sale'|'product'|'review'|'ugc'|'other', season, media_path, thumb_path,
  body, title, cta, link, active INT, win_signal INT, first_seen, updated_at)`

## API `/api/as` (auth như route khác của Flowboard; runner dùng Bearer fbt_)
- `GET  /meta` → {n_jobs, last_feed_update, presets:[{id,name,desc,icon}]}
- `GET  /candidates?limit=` → ad Handora đủ điều kiện scale (đọc ads_library.sqlite chỉ-đọc: tests.result in win/win_retarget hoặc concept win/win_conditional; điểm win), trường {key, thumb, name, roas, spend, win_score, concept, has_product_guess}
- `POST /jobs` {kind, source_key} → job draft; `GET /jobs?status=&kind=`; `GET /jobs/{id}` (kèm items); `PATCH /jobs/{id}` (runner/UI cập nhật mọi cột json/status/step); `POST /jobs/{id}/queue` (UI bấm Bắt đầu → queued); `POST /jobs/{id}/cancel`
- `POST /jobs/{id}/items` (runner tạo/ghi đè list item) ; `PATCH /items/{id}` ; `POST /items/{id}/image` (multipart file → media/<job>/<item>.png)
- `POST /items/{id}/decision` {decision:'approve'|'reject', reason} → approved / rejected (+ reason bắt buộc khi reject) ; `POST /items/{id}/redo`
- `GET  /media/{path}`
- Feed: `GET /feed?brand=&type=&kind=&season=&active=&win=&d0=&d1=&page=&per=` ; `GET /feed/facets` ; `POST /feed/import` (runner đẩy batch JSON comp_ads, upsert) ; `POST /feed/media` (multipart, path)
- Bước runner cần chạy giữa wizard (analyze, products preview, refcheck, webscan) = job có `status='queued'` + `params_json.action` ∈ `analyze|products|refcheck|webscan|generate|copy|redo`; runner xử lý xong đặt `status` về `draft` (bước wizard) hoặc `review` (sau generate). UI poll `GET /jobs/{id}` mỗi 2 s.

## Runner — module (mỗi agent 1 file, cùng thư mục scale-runner/)
- `fb.py` (chung, Opus viết): client REST Flowboard + Shopify GraphQL + helper.
- `select_products.py` — `preview(job) -> products_json` (10 preset PRESETS.md + custom urls), lọc ACTIVE, mùa.
- `refcheck.py` — `check(job, products) -> items[]` (điểm khớp ref, nối top), cache `cache/ref_cache.sqlite`.
- `analyze.py` — `analyze(job) -> analysis_json` (Claude vision ảnh gốc + tag DB).
- `webscan.py` — `scan() -> campaign defaults` (discount ACTIVE, BXGY, giá gạch, collection, mùa, key bắt buộc).
- `gen.py` — `generate(job, item) -> png path, cost` (GPT Image 2.6 qua Flowboard OPENAI, song song 6; Canva tách nền + cache `cache/cutout/`; ghép theo khuôn).
- `qa.py` — `qa(job, item, png) -> qa_score, qa_json` (QA-CRITERIA.md, C → D → V).
- `copywriter.py` — `copy(job, item) -> {primary, headline, description}`.
- `feed.py` — cào Meta Ads Library đối thủ (khuôn `meta-ads/analysis/spy-bfcm-2711/scripts/scan3.mjs`) → `/feed/import`.
- `runner.py` (Opus): vòng poll + điều phối + tính cost + báo Tele.
Mỗi module có `if __name__=='__main__':` chạy thử độc lập + in JSON. Ghi tiến độ vào `scale-runner/PROGRESS.md` (1 dòng/bước).

## Clone mẫu ngoài (04/12)
- `POST /api/as/sources` — multipart `file` HOẶC JSON `{url}` (server tải: timeout 30s, ≤15MB, chặn host nội bộ, trang HTML lấy og:image). Lưu `media/ext/<sha1[:16]>.jpg|png` (+ `.orig` giữ ảnh gốc). Trả `{path:'ext/..', sha, width, height, src_url}`.
- `POST /jobs` chấp nhận `source_key='ext:<path>'` (chỉ `kind='clone'`); `params_json={origin:'external', src_url?, thumb:'ext/..', custom_prompt?}`. Runner: `analyze` trả thêm `analysis_json.{industry, regions[{role,bbox[x0,y0,x1,y1] 0..1,desc,map_to}], product_mapping, tone, layout, has_product}`; job ext luôn đi đủ 6 bước (map sang móng Handora). `params_json.custom_prompt` (mọi job) là yêu cầu riêng, runner nạp vào prompt tạo.
- `GET|PUT /api/as/brand` — brand DNA JSON (`brand/brand-dna.json`; `{}` nếu chưa có; runner PUT). `POST /brand/file` (multipart `path` tương đối trong brand/, chặn `..`) + `GET /brand/page` trả `brand-guideline.html`.
