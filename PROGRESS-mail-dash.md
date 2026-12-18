# PROGRESS - Mail dash (MLDASH-1218-HD, Owner duyet mockup 18/12)

## Da lam
- `companies/handora/email/library/milled/tools/sync_klaviyo_dash.py <data_dir> [--fe <frontend>]` (repo ai-company-os): dung dash.json.
  - Khong key / loi mang: chay build_dash_mock.py (them env DASH_NO_RENDER, DASH_OUT) -> cung schema mock + `source:"local"`, `pulled`, `note`.
  - (18/12 doi) Klaviyo qua MCP OAuth co san (kmcp.call, KHONG can API key): CHI DOC get_flow_report/get_campaign_report (Placed Order VcUVML) + get_campaigns/get_campaign, ghi de stat/subject/preheader/status cua flow + campaign, avg, period.
  - Trang thai mail suy tu Klaviyo status + KEEP.txt + push_log + decisions.jsonl. Ghi atomic, khong in/ghi key.
- Backend `GET /api/ml/dash` doc `ML_DIR/dash.json` (404 neu chua co) + test.
- Frontend: `useDash()` fetch `/api/ml/dash`, loi/404 -> mock/dash.json; dong nguon + ngay dong bo o `<Mock/>`.

## Con cho
- KHONG can key Klaviyo (Owner 18/12). Cho Owner dang nhap lai Klaviyo (ktoken) de token MCP chay; nhanh `klaviyo` cua sync da test parse bang du lieu that cu (flow_perf_90d) nhung CHUA chay thu voi Klaviyo that: kiem shape campaign report/get_campaigns khi co token.
- Mail flow moi (khong co trong inventory local) chua tu them, thieu anh render; campaign moi them voi img null.
- Deploy: chep dash.json vao STORAGE_DIR/mail_library/ tren server (chua deploy).

## FLOW (MLDASH-1218-FLOW)
- Da lam: sync them `flow_series` (flow-series-reports weekly 90 ngay: interval, dates[], revenue[], recipients[], orders[]) + `periods` ({d30,d60,d90,prev90}: KPI tong flow = rates + recipients/orders/revenue) chi o nhanh co key; loi rieng -> bo truong do. Nhanh local khong co 2 truong nay.
- Frontend Flow: Spark dung so that + nhan ngay tuan, an canh bao "minh hoa" khi co flow_series; select ky 30/60/90 bat khi co periods; checkbox "So cung ky" (chi ky 90, can prev90) hien Δ% KPI (unsub tang = do). Thieu -> giu minh hoa/disabled "cho dong bo".
- Con cho key: shape flow-series-reports (date_times, results[].statistics list) + custom timeframe {start,end} chua kiem voi Klaviyo that.

## LIB (MLDASH-1218-LIB, Owner duyet 18/12)
- Sync: `used_by` tinh lai SAU khi do so Klaviyo (truoc do giu RPR cu cua mock), mail xep RPR cao truoc; camp moi khong ro khuon -> ref=null (truoc gan bua khuon mail dau).
- Frontend: Lightbox dong nguon doc tu dash (DASH_SRC: "So Klaviyo, dong bo <ngay>" / note local) thay chu cung "Du lieu mau 17/12"; tab Mail Handora chiu ref null ("Chua gan").
- Con cho: key read-only -> chay sync live + deploy (chung HD/FLOW).

## 18/12 10:3x — chạy lại sau nút "Cấp quyền" (MLDASH-1218-HD)
- Kiểm: `companies/handora/secrets/klaviyo.env` VẪN CHƯA CÓ, env KLAVIYO_PRIVATE_KEY trống, Klaviyo MCP đòi đăng nhập lại → chưa chạy sync live, chưa deploy.
- Đã gửi lại perm `MLDASH-1218-HD-key` kèm hướng dẫn tạo key. Có file key → chạy `sync_klaviyo_dash.py`, kiểm dash.json, deploy + cron, gửi preview.

## 18/12 — Doi sang Klaviyo MCP OAuth (khong key)
- `sync_klaviyo_dash.py` viet lai: Kl = kmcp.call (token tu refresh), bo secrets/klaviyo.env. flow_series = 13 report tuan, periods = d30/d60/d90/prev90 (report Klaviyo ~2/phut -> tu gian cach ~31s, chay ~10 phut; `--no-series` bo qua). `--tools` in danh sach tool + schema MCP.
- `sync_and_push_dash.py` (may chinh): sync -> library/milled/out/dash.json -> `push_mail_library.py --dash-only` len /opt/flowboard/storage/mail_library/dash.json. CHI day khi source='klaviyo'; local -> exit 2, giu ban that cu tren server.
- Task Scheduler 'Handora Mail Dash Daily' (07:30, run-hidden.vbs). Backend van doc dash.json (khong doi). Chua merge/deploy (cho Owner duyet mockup).
