import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AsIcon } from "./AsIcon";
import { AfIcon, PLATFORM } from "./AfIcon";
import { afApi, type AfAd, type AfFacets, type AfQuery, type AfSort } from "./afApi";
import { asApi, asMedia } from "./api";
import { openScale } from "./openScale";
import { CloneExtDialog } from "./CloneExtDialog";
import { CompetitorsDialog } from "./CompetitorsDialog";
import { FeedDetail } from "./FeedDetail";
import { KIND_LB, TYPE_LB, cloneSrc, fd, isVideoPath, sl, tier, tierLabel } from "./feedUtil";
import "./ads-scale.css";
import "./ads-feed.css";

const PER = 48;
const GAP = 12;
const FOOT = 88; // chiều cao ước tính phần chữ dưới ảnh (để chia cột)
const isErsa = (k: string) => k.toLowerCase() === "ersa" || k.toLowerCase().startsWith("ersa ");
const SORTS: [AfSort, string][] = [["newest", "Mới nhất"], ["score", "Hiệu quả cao"], ["days", "Chạy lâu nhất"], ["versions", "Nhiều biến thể"]];

function Group({ title, items, on, onPick, lb, pin }: { title: string; items: { key: string; n: number }[]; on: string[]; onPick(k: string): void; lb?: (k: string) => string; pin?: string }) {
  if (!items.length) return null;
  return (
    <div className="as-ff__g">
      <div className="as-ff__h">{title}</div>
      {items.slice(0, 12).map((x) => (
        <button key={x.key} type="button" className={`as-opt${on.includes(x.key) ? " as-on on" : ""}`} onClick={() => onPick(x.key)}>
          <span className="as-opt__box" />
          <span className="as-opt__lb">{lb ? lb(x.key) : x.key}</span>
          {pin === x.key && <span className="as-pinb">Ưu tiên</span>}
          <span className="as-opt__n">{x.n}</span>
        </button>
      ))}
    </div>
  );
}

const ratioOf = (a: AfAd) => {
  const r = a.w && a.h ? a.h / a.w : 1;
  return Math.min(1.5, Math.max(0.56, r));
};

function Card({ a, busy, onOpen, onClone }: { a: AfAd; busy: boolean; onOpen(): void; onClone(): void }) {
  const k = KIND_LB[a.type || "image"] || KIND_LB.image;
  const img = a.thumb_path || (isVideoPath(a.media_path) ? null : a.media_path);
  const t = tier(a.score);
  return (
    <div className="af-card" role="button" tabIndex={0} aria-label={`${a.brand} — xem chi tiết`} onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}>
      <div className="af-card__img" style={{ aspectRatio: `1 / ${ratioOf(a)}` }}>
        {img ? <img src={asMedia(img)} alt="" loading="lazy" /> : <div className="af-card__nov"><AfIcon n={k[0]} size={28} /></div>}
        <span className="af-kind"><AfIcon n={k[0]} />{k[1]}</span>
        <span className={`af-stat${a.active ? " af-stat--on" : ""}`}>{a.active ? "Đang chạy" : "Đã tắt"}</span>
        <button type="button" className="af-clone" disabled={busy} aria-label="Clone ad này" onClick={(e) => { e.stopPropagation(); onClone(); }}>
          <AfIcon n="copy" />{busy ? "Đang tạo…" : "Clone"}
        </button>
      </div>
      <div className="af-card__b">
        <div className="af-r1">
          <span className="af-brand">{a.brand}</span>
          <span className="af-plat">{a.platforms.slice(0, 3).map((p) => <span key={p} title={PLATFORM[p]?.[1] || p} style={{ display: "inline-flex" }}><AfIcon n={PLATFORM[p]?.[0] || "globe"} /></span>)}</span>
        </div>
        <span className={`af-score af-score--${t}`}>{a.score != null ? `${a.score} · ${tierLabel(a)}` : "Chưa có điểm"}</span>
        <div className="af-meta">
          <span>{a.days_running ?? "—"} ngày</span><i>·</i>
          <span>{a.versions ?? 1} biến thể</span>
        </div>
      </div>
    </div>
  );
}

/** Lưới masonry: chia thẻ vào cột ngắn nhất theo tỉ lệ ảnh thật, giữ thứ tự xếp hạng từ trái sang phải. */
function Masonry({ items, render }: { items: AfAd[]; render(a: AfAd): React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const cols = w < 520 ? 2 : Math.max(2, Math.floor((w + GAP) / (210 + GAP)));
  const colW = w ? (w - GAP * (cols - 1)) / cols : 200;
  const columns = useMemo(() => {
    const out: AfAd[][] = Array.from({ length: cols }, () => []);
    const h = new Array(cols).fill(0);
    for (const a of items) {
      let m = 0;
      for (let i = 1; i < cols; i++) if (h[i] < h[m]) m = i;
      out[m].push(a);
      h[m] += ratioOf(a) * colW + FOOT + GAP;
    }
    return out;
  }, [items, cols, colW]);
  return <div ref={ref} className="af-masonry">{columns.map((c, i) => <div key={i} className="af-col">{c.map(render)}</div>)}</div>;
}

/** Tab "Feed đối thủ" v2: lọc + sắp xếp + masonry + popup chi tiết + quản lý đối thủ (/api/af). */
export function CompetitorFeed() {
  const [fac, setFac] = useState<AfFacets | null>(null);
  const [brand, setBrand] = useState<string[] | null>(null); // null = chưa quyết (chờ facets để chọn Ersa)
  const [types, setTypes] = useState<string[]>(["image"]);
  const [kind, setKind] = useState<string | undefined>();
  const [season, setSeason] = useState<string | undefined>();
  const [active, setActive] = useState<number | undefined>(); // mặc định Tất cả: mới nhất theo ngày chạy đã đẩy ad còn chạy lên đầu
  const [win, setWin] = useState(false);
  const [d0, setD0] = useState("");
  const [d1, setD1] = useState("");
  const [sort, setSort] = useState<AfSort>("newest");
  const [qtext, setQtext] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; items: AfAd[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [dlg, setDlg] = useState(false);
  const [cdlg, setCdlg] = useState(false);
  const [detail, setDetail] = useState<AfAd | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const h = () => { if (/[?&]scale=/.test(window.location.hash)) { setDetail(null); setDlg(false); setCdlg(false); } };
    window.addEventListener("popstate", h);
    return () => window.removeEventListener("popstate", h);
  }, []);

  useEffect(() => {
    afApi.facets().then((f) => {
      setFac(f);
      setBrand((b) => b ?? (f.brand.find((x) => isErsa(x.key)) ? [f.brand.find((x) => isErsa(x.key))!.key] : []));
    }).catch((e) => { setErr(String(e?.message || e)); setBrand((b) => b ?? []); });
  }, [tick]);
  useEffect(() => { const t = setTimeout(() => setQ(qtext.trim()), 300); return () => clearTimeout(t); }, [qtext]);

  const query: AfQuery | null = useMemo(() => (brand === null ? null : {
    brand, type: types, kind, season, active, win: win ? 1 : undefined, d0: d0 || undefined, d1: d1 || undefined, q: q || undefined, sort,
  }), [brand, types, kind, season, active, win, d0, d1, q, sort]);

  useEffect(() => { setPage(1); setData(null); }, [query, tick]);
  useEffect(() => {
    if (!query) return;
    let off = false;
    afApi.feed({ ...query, page, per: PER })
      .then((r) => { if (!off) { setErr(""); setData((d) => (page > 1 && d ? { total: r.total, items: [...d.items, ...r.items] } : r)); } })
      .catch((e) => !off && setErr(String(e?.message || e)));
    return () => { off = true; };
  }, [query, page, tick]);

  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const brands = fac ? [...fac.brand].sort((a, b) => (isErsa(a.key) ? -1 : isErsa(b.key) ? 1 : 0)) : [];
  const ersa = brands.find((b) => isErsa(b.key));

  const clone = useCallback(async (a: AfAd) => {
    setBusy(a.id);
    setErr("");
    try {
      const j = await asApi.createJob("clone", `comp:${a.id}`, { src: cloneSrc(a) }, a.ad_kind !== "sale");
      setDetail(null);   // đóng popup chi tiết trước khi mở màn Clone (không để lớp đè)
      openScale(j.id);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    } finally {
      setBusy(null);
    }
  }, []);

  const stN = (k: number) => fac?.active ? (fac.active.find((x) => x.key === k)?.n ?? 0) : undefined;
  const nAct = (brand?.length ? 1 : 0) + (types.length ? 1 : 0) + (kind ? 1 : 0) + (season ? 1 : 0) + (win ? 1 : 0) + (d0 || d1 ? 1 : 0);
  return (
    <div className="as-root as-page">
      <div className="af-top">
        <AsIcon n="refresh" size={15} />
        <span>{data && <><b>{data.total.toLocaleString("vi-VN")}</b> ad · </>}Cập nhật <b>{fac?.last_update ? fd(fac.last_update) : "—"}</b> · tự động hằng ngày</span>
        <div className="as-seg2 af-stseg" role="tablist" aria-label="Trạng thái ad">
          {([[undefined, "Tất cả", fac?.total], [1, "Đang chạy", stN(1)], [0, "Đã tắt", stN(0)]] as const).map(([v, l, n]) => (
            <button key={l} type="button" role="tab" aria-selected={active === v} className={active === v ? "as-on" : ""} onClick={() => setActive(v)}>
              {l}{n != null && <em>{n.toLocaleString("vi-VN")}</em>}
            </button>
          ))}
        </div>
        <span className="as-sp" />
        <label className="af-search"><AsIcon n="search" size={15} /><input className="as-inp" value={qtext} onChange={(e) => setQtext(e.target.value)} placeholder="Tìm trong nội dung" aria-label="Tìm trong nội dung" /></label>
        <label className="af-sel" title="Sắp xếp">
          <AfIcon n="arrowsort" size={15} />
          <select value={sort} aria-label="Sắp xếp" onChange={(e) => setSort(e.target.value as AfSort)}>{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <AfIcon n="chevdown" size={15} />
        </label>
        <button type="button" className="as-btn as-fbtn" onClick={() => setOpen(!open)}><AsIcon n="filter" />Bộ lọc{nAct ? ` (${nAct})` : ""}</button>
        <button type="button" className="as-btn" onClick={() => setCdlg(true)}><AfIcon n="userplus" />Thêm đối thủ</button>
        <button type="button" className="as-btn" onClick={() => setDlg(true)}><AsIcon n="upload" />Clone mẫu ngoài</button>
        {ersa && <span className="as-chip as-chip--ind">Ersa ưu tiên · {ersa.n} ad</span>}
      </div>
      {dlg && <CloneExtDialog onClose={() => setDlg(false)} />}
      {cdlg && <CompetitorsDialog onClose={() => setCdlg(false)} onChanged={() => setTick((t) => t + 1)} />}
      {detail && <FeedDetail ad={detail} busy={busy === detail.id} onClone={(a) => void clone(a)} onClose={() => setDetail(null)} onOpen={setDetail} />}
      {err && <div className="as-err as-err--box"><AsIcon n="alert" />{err}</div>}
      <div className="as-feed">
        <aside className={`as-card2 as-ff${open ? " as-open" : ""}`}>
          <Group title="Brand" items={brands} on={brand || []} onPick={(k) => setBrand((b) => toggle(b || [], k))} pin={ersa?.key} />
          <Group title="Kiểu" items={fac?.type || []} on={types} onPick={(k) => setTypes((t) => toggle(t, k))} lb={(k) => KIND_LB[k]?.[1] || k} />
          <Group title="Loại" items={fac?.kind || []} on={kind ? [kind] : []} onPick={(k) => setKind(kind === k ? undefined : k)} lb={(k) => TYPE_LB[k] || k} />
          <Group title="Mùa" items={fac?.season || []} on={season ? [season] : []} onPick={(k) => setSeason(season === k ? undefined : k)} lb={sl} />
          <div className="as-ff__g">
            <div className="as-ff__h">Hiệu quả</div>
            <button type="button" className={`as-opt${win ? " as-on on" : ""}`} onClick={() => setWin(!win)}><span className="as-opt__box" /><span className="as-opt__lb">Chỉ ad hiệu quả (≥60)</span></button>
          </div>
          <div className="as-ff__g">
            <div className="as-ff__h">Khoảng ngày chạy</div>
            <div className="as-datein">
              <input type="date" className="as-inp" aria-label="Từ ngày" value={d0} onChange={(e) => setD0(e.target.value)} />
              <input type="date" className="as-inp" aria-label="Đến ngày" value={d1} onChange={(e) => setD1(e.target.value)} />
            </div>
          </div>
        </aside>
        <div>
          {data === null && !err && <div className="as-empty">Đang tải…</div>}
          {data && data.items.length === 0 && <div className="as-empty">Không có ad khớp bộ lọc. Feed được cập nhật mỗi ngày bởi runner.</div>}
          {data && data.items.length > 0 && (
            <Masonry items={data.items} render={(a) => <Card key={a.id} a={a} busy={busy === a.id} onOpen={() => setDetail(a)} onClone={() => void clone(a)} />} />
          )}
          {data && data.items.length < data.total && <div className="af-more"><button type="button" className="as-btn" onClick={() => setPage((p) => p + 1)}>Xem thêm ({data.total - data.items.length})</button></div>}
        </div>
      </div>
    </div>
  );
}
