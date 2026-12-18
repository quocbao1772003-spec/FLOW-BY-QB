# PROGRESS - Mail dash (MLDASH-1218-HD, Owner duyet mockup 18/12)

## Da lam
- `companies/handora/email/library/milled/tools/sync_klaviyo_dash.py <data_dir> [--fe <frontend>]` (repo ai-company-os): dung dash.json.
  - Khong key / loi mang: chay build_dash_mock.py (them env DASH_NO_RENDER, DASH_OUT) -> cung schema mock + `source:"local"`, `pulled`, `note`.
  - Co key (secrets/klaviyo.env): CHI DOC Klaviyo (GET + POST *-values-reports, revision 2026-10-15), ghi de stat/subject/preheader/status cua flow + campaign, avg, period.
  - Trang thai mail suy tu Klaviyo status + KEEP.txt + push_log + decisions.jsonl. Ghi atomic, khong in/ghi key.
- Backend `GET /api/ml/dash` doc `ML_DIR/dash.json` (404 neu chua co) + test.
- Frontend: `useDash()` fetch `/api/ml/dash`, loi/404 -> mock/dash.json; dong nguon + ngay dong bo o `<Mock/>`.

## Con cho
- Key Klaviyo read-only (scopes campaigns:read, flows:read, metrics:read, templates:read) -> secrets/klaviyo.env. Nhanh `klaviyo` cua sync CHUA chay thu that (chua co key): kiem lai shape response (campaign-messages included, flow-actions, group_by) khi co key.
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
