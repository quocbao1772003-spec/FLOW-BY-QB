import { useCallback, useEffect, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, asMedia, type AsFacets, type AsFeedAd, type AsFeedQuery } from "./api";
import { openScale } from "./openScale";
import { CloneExtDialog } from "./CloneExtDialog";
import "./ads-scale.css";

const KIND_LB: Record<string, [string, string]> = { image: ["image", "Ảnh"], video: ["film", "Video"], carousel: ["layers", "Carousel"], dpa: ["grid", "DPA"] };
const TYPE_LB: Record<string, string> = { sale: "Sale", product: "Sản phẩm", sp: "Sản phẩm", review: "Review", ugc: "UGC", other: "Khác" };
const SEASON_LB: Record<string, string> = { christmas: "Christmas", bfcm: "BFCM", evergreen: "Quanh năm", fall: "Mùa thu", halloween: "Halloween", valentine: "Valentine", summer: "Hè" };
const sl = (s: string) => SEASON_LB[s.toLowerCase()] || s;
const fd = (s: string | null) => {
  if (!s) return "—";
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};
const PER = 48;
const isErsa = (k: string) => k.toLowerCase() === "ersa";

function Group({ title, items, on, onPick, lb, pin }: { title: string; items: { key: string; n: number }[]; on?: string; onPick(k: string): void; lb?: (k: string) => string; pin?: string }) {
  if (!items.length) return null;
  return (
    <div className="as-ff__g">
      <div className="as-ff__h">{title}</div>
      {items.slice(0, 12).map((x) => (
        <button key={x.key} type="button" className={`as-opt${on === x.key ? " as-on" : ""}`} onClick={() => onPick(x.key)}>
          <span className="as-opt__box" />
          <span className="as-opt__lb">{lb ? lb(x.key) : x.key}</span>
          {pin === x.key && <span className="as-pinb">Ưu tiên</span>}
          <span className="as-opt__n">{x.n}</span>
        </button>
      ))}
    </div>
  );
}

/** Tab "Feed đối thủ": lọc + thẻ ad + nút Clone (tạo job kind='clone', source_key='comp:<id>'). */
export function CompetitorFeed() {
  const [fac, setFac] = useState<AsFacets | null>(null);
  const [q, setQ] = useState<AsFeedQuery>({ active: 1 });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; items: AsFeedAd[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [dlg, setDlg] = useState(false);

  useEffect(() => {
    asApi.facets().then((f) => {
      setFac(f);
      const ersa = f.brand.find((b) => isErsa(b.key));
      if (ersa) setQ((p) => (p.brand ? p : { ...p, brand: ersa.key }));
    }).catch((e) => setErr(String(e?.message || e)));
  }, []);
  useEffect(() => {
    let off = false;
    asApi.feed({ ...q, page, per: PER })
      .then((r) => !off && setData((d) => (page > 1 && d ? { total: r.total, items: [...d.items, ...r.items] } : r)))
      .catch((e) => !off && setErr(String(e?.message || e)));
    return () => { off = true; };
  }, [q, page]);

  const set = (patch: AsFeedQuery) => { setPage(1); setData(null); setQ((p) => ({ ...p, ...patch })); };
  const pick = (k: "brand" | "type" | "kind" | "season") => (v: string) => set({ [k]: q[k] === v ? undefined : v });
  const brands = fac ? [...fac.brand].sort((a, b) => (isErsa(a.key) ? -1 : isErsa(b.key) ? 1 : 0)) : [];
  const ersaN = fac?.brand.find((b) => isErsa(b.key))?.n ?? 0;

  const clone = useCallback(async (a: AsFeedAd) => {
    setBusy(a.id);
    setErr("");
    try {
      const j = await asApi.createJob(
        "clone",
        `comp:${a.id}`,
        { src: { name: a.title || a.body?.slice(0, 60) || `${a.brand} · ${a.id}`, thumb: a.thumb_path || a.media_path, brand: a.brand, tpl: a.ad_kind || undefined } },
        a.ad_kind !== "sale",
      );
      openScale(j.id);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setBusy(null);
    }
  }, []);

  const nAct = (["brand", "type", "kind", "season", "win"] as const).filter((k) => q[k]).length;
  return (
    <div className="as-root as-page">
      <div className="as-updbar">
        <AsIcon n="refresh" size={15} />
        <span>Cập nhật lần cuối <b>{fac?.last_update ? fd(fac.last_update) : "—"}</b> · tự động hằng ngày</span>
        <span className="as-sp" />
        <button type="button" className="as-btn as-fbtn" onClick={() => setOpen(!open)}><AsIcon n="filter" />Bộ lọc{nAct ? ` (${nAct})` : ""}</button>
        <button type="button" className="as-btn" onClick={() => setDlg(true)}><AsIcon n="upload" />Clone mẫu ngoài</button>
        <span className="as-chip as-chip--ind">Ersa ưu tiên · {ersaN} ad</span>
      </div>
      {dlg && <CloneExtDialog onClose={() => setDlg(false)} />}
      {err && <div className="as-err as-err--box"><AsIcon n="alert" />{err}</div>}
      <div className="as-feed">
        <aside className={`as-card2 as-ff${open ? " as-open" : ""}`}>
          <Group title="Brand" items={brands} on={q.brand} onPick={pick("brand")} pin={brands.find((b) => isErsa(b.key))?.key} />
          <Group title="Kiểu" items={fac?.type || []} on={q.type} onPick={pick("type")} lb={(k) => KIND_LB[k]?.[1] || k} />
          <Group title="Loại" items={fac?.kind || []} on={q.kind} onPick={pick("kind")} lb={(k) => TYPE_LB[k] || k} />
          <Group title="Mùa" items={fac?.season || []} on={q.season} onPick={pick("season")} lb={sl} />
          <div className="as-ff__g">
            <div className="as-ff__h">Trạng thái</div>
            <div className="as-seg2">
              <button type="button" className={q.active === 1 ? "as-on" : ""} onClick={() => set({ active: q.active === 1 ? undefined : 1 })}>Đang chạy</button>
              <button type="button" className={q.active === 0 ? "as-on" : ""} onClick={() => set({ active: q.active === 0 ? undefined : 0 })}>Đã dừng</button>
            </div>
            <button type="button" className={`as-opt${q.win ? " as-on" : ""}`} onClick={() => set({ win: q.win ? undefined : 1 })}><span className="as-opt__box" /><span className="as-opt__lb">Chỉ dấu hiệu win</span></button>
          </div>
          <div className="as-ff__g">
            <div className="as-ff__h">Khoảng ngày chạy</div>
            <div className="as-datein">
              <input type="date" className="as-inp" aria-label="Từ ngày" value={q.d0 || ""} onChange={(e) => set({ d0: e.target.value || undefined })} />
              <input type="date" className="as-inp" aria-label="Đến ngày" value={q.d1 || ""} onChange={(e) => set({ d1: e.target.value || undefined })} />
            </div>
          </div>
        </aside>
        <div>
          {data === null && !err && <div className="as-empty">Đang tải…</div>}
          {data && data.items.length === 0 && <div className="as-empty">Không có ad khớp bộ lọc. Feed được cập nhật mỗi ngày bởi runner.</div>}
          <div className="as-fgrid">
            {data?.items.map((a) => {
              const k = KIND_LB[a.type || "image"] || KIND_LB.image;
              const w = !!a.win_signal;
              const img = a.thumb_path || a.media_path;
              return (
                <article key={a.id} className={`as-fc${w ? " as-win" : ""}`}>
                  <div className="as-fc__img">
                    {img ? <img src={asMedia(img)} alt="" loading="lazy" /> : null}
                    <span className="as-fc__br">{a.brand}</span>
                    <span className="as-fc__k"><AsIcon n={k[0]} />{k[1]}</span>
                  </div>
                  <div className="as-fc__b">
                    <div className="as-fc__t">{a.title || a.body || "(không có tiêu đề)"}</div>
                    <div className="as-fc__d"><AsIcon n="calendar" />Bắt đầu {fd(a.start_date)} · đã chạy <b>&nbsp;{a.days_running ?? "—"} ngày</b></div>
                    <div className="as-fc__m">
                      <span className="as-chip">{a.versions ?? 1} biến thể</span>
                      {a.ad_kind && <span className="as-chip">{TYPE_LB[a.ad_kind] || a.ad_kind}</span>}
                      {w ? <span className="as-chip as-chip--warn"><AsIcon n="trend" />Dấu hiệu win</span> : <span className={`as-chip${a.active ? " as-chip--ok" : ""}`}>{a.active ? "Đang chạy" : "Đã dừng"}</span>}
                    </div>
                    <div className="as-fc__f"><button type="button" className="as-btn as-btn--pri" disabled={busy === a.id} onClick={() => void clone(a)}><AsIcon n="copy" />{busy === a.id ? "Đang tạo…" : "Clone"}</button></div>
                  </div>
                </article>
              );
            })}
          </div>
          {data && data.items.length < data.total && <div className="as-more"><button type="button" className="as-btn" onClick={() => setPage((p) => p + 1)}>Xem thêm ({data.total - data.items.length})</button></div>}
        </div>
      </div>
    </div>
  );
}
