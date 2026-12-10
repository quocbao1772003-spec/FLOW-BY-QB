import { useEffect, useMemo, useState } from "react";
import { api } from "../../api/client";
import { Note, SortTable, num, useWidth, type Col } from "./AlShared";

// Chân dung khách hàng · Từ khoá & trend — đọc cache /api/trend (Keyword Planner + Search Console, cập nhật hằng tuần).

export interface TrRow {
  kw: string; src: "seed" | "idea"; missing?: boolean;
  avg: number; comp: string | null; comp_idx: number | null; cpc_lo: number | null; cpc_hi: number | null;
  series: (number | null)[]; g3: number | null; g12: number | null; g_year: number | null; last3: number | null;
  group: "up" | "flat" | "down" | null; hex?: string | null;
  intl?: { avg: number; g12: number | null; g3: number | null };
  gsc?: { clicks: number | null; impr: number | null; pos: number | null; c_clicks: number; c_impr: number; c_n: number };
}
interface TrIdea { title: string; type?: string; detail?: string; keywords?: string[] }
export interface TrCat {
  cat: string; label: string; months: string[]; rows: TrRow[]; updated_at: string;
  geo: { main: string; intl: string };
  gsc_meta?: { start?: string; end?: string; queries?: number; error?: string } | null;
  ai?: { summary?: string[]; ideas?: TrIdea[]; at?: string; error?: string } | null;
}
interface TrResp {
  cats: { key: string; label: string }[];
  data: Record<string, TrCat>;
  state: { running: boolean; error: string | null; finished: string | null; secrets: boolean; refresh_days: number };
}

const PAL = ["#f2558f", "#60dbb0", "#edbd44", "#6aa8ff", "#c38bff", "#ff8a4c", "#9ad1e8", "#e8e8e8"];
const GROUP: Record<string, string> = { up: "Đang lên", flat: "Ổn định", down: "Đang giảm" };
const COMP: Record<string, string> = { LOW: "Thấp", MEDIUM: "Vừa", HIGH: "Cao" };
const fmtD = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—");
const mLabel = (m: string) => `${m.slice(5)}/${m.slice(2, 4)}`;
const gp = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${Math.abs(v) >= 1000 ? Math.round(v).toLocaleString("en-US") : v.toFixed(v >= 100 || v <= -100 ? 0 : 1)}%`);
const gCls = (v: number | null | undefined) => (v == null ? "" : v >= 20 ? "al-g" : v <= -20 ? "al-rd" : "");
const short = (v: number) => (v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : v >= 1e3 ? Math.round(v / 1e3) + "K" : String(Math.round(v)));

function Spark({ s, color }: { s: (number | null)[]; color: string }) {
  const v = s.map((x) => x ?? 0), mx = Math.max(...v, 1), w = 72, h = 20;
  const d = v.map((x, i) => `${i ? "L" : "M"}${((i / Math.max(v.length - 1, 1)) * w).toFixed(1)},${(h - 2 - (x / mx) * (h - 4)).toFixed(1)}`).join("");
  return <svg width={w} height={h} className="tr-spark" aria-hidden><path d={d} fill="none" stroke={color} strokeWidth="1.5" /></svg>;
}

/** Biểu đồ nhiều đường: volume theo tháng hoặc chỉ số (TB 24 tháng = 100). */
function LineMulti({ months, rows, mode }: { months: string[]; rows: TrRow[]; mode: "idx" | "vol" }) {
  const [ref, w] = useWidth();
  const [hv, setHv] = useState<number | null>(null);
  const H = w < 420 ? 220 : 280, P = { l: 46, r: 12, t: 10, b: 24 };
  const iw = w - P.l - P.r, ih = H - P.t - P.b, n = months.length;
  const ser = rows.map((r) => {
    const base = r.series.reduce<number>((a, x) => a + (x ?? 0), 0) / Math.max(r.series.filter((x) => x != null).length, 1);
    return r.series.map((x) => (x == null ? null : mode === "idx" ? (base > 0 ? (x / base) * 100 : null) : x));
  });
  const mx = Math.max(...ser.flat().map((x) => x ?? 0), mode === "idx" ? 150 : 10) * 1.08;
  const X = (i: number) => P.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const Y = (v: number) => P.t + ih - (v / mx) * ih;
  const step = w < 520 ? 6 : 3;
  const fmt = (v: number) => (mode === "idx" ? String(Math.round(v)) : short(v));
  return (
    <div className="al-chart" ref={ref}>
      <div className="al-legend">
        {rows.map((r, i) => <span key={r.kw}><i className="al-lg" style={{ borderTopColor: PAL[i % PAL.length] }} />{r.kw}</span>)}
      </div>
      <div className="al-chart__box">
        <svg width={w} height={H} role="img" aria-label="Volume tìm kiếm theo tháng" onMouseLeave={() => setHv(null)}>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={f}>
              <line x1={P.l} x2={w - P.r} y1={P.t + ih * (1 - f)} y2={P.t + ih * (1 - f)} stroke="rgba(255,255,255,.07)" />
              <text x={P.l - 6} y={P.t + ih * (1 - f) + 3} textAnchor="end" className="al-ax">{fmt(mx * f)}</text>
            </g>
          ))}
          {mode === "idx" && <line x1={P.l} x2={w - P.r} y1={Y(100)} y2={Y(100)} stroke="rgba(255,255,255,.28)" strokeDasharray="4 3" />}
          {months.map((m, i) => ((n - 1 - i) % step === 0 ? <text key={m} x={X(i)} y={H - 7} textAnchor={i === n - 1 ? "end" : i === 0 ? "start" : "middle"} className="al-ax">{mLabel(m)}</text> : null))}
          {ser.map((s, k) => {
            let d = "";
            s.forEach((v, i) => { if (v != null) d += `${i > 0 && s[i - 1] != null ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; });
            return <path key={k} d={d} fill="none" stroke={PAL[k % PAL.length]} strokeWidth="2" strokeLinejoin="round" />;
          })}
          {months.map((_, i) => <rect key={i} x={X(i) - iw / n / 2} width={iw / n} y={P.t} height={ih} fill="transparent" onMouseEnter={() => setHv(i)} onClick={() => setHv(i)} />)}
          {hv != null && <line x1={X(hv)} x2={X(hv)} y1={P.t} y2={P.t + ih} stroke="rgba(255,255,255,.3)" />}
          {hv != null && ser.map((s, k) => s[hv] != null && <circle key={k} cx={X(hv)} cy={Y(s[hv] as number)} r="3" fill={PAL[k % PAL.length]} />)}
        </svg>
        {hv != null && (
          <div className="al-tip tr-tip" style={{ left: Math.min(Math.max(X(hv), 90), w - 90) }}>
            <b>{mLabel(months[hv])}</b>
            {rows.map((r, k) => <span key={r.kw}><i style={{ background: PAL[k % PAL.length] }} />{r.kw}: {num(r.series[hv])}</span>)}
          </div>
        )}
      </div>
    </div>
  );
}

function CatView({ d, isColor }: { d: TrCat; isColor: boolean }) {
  const rows = useMemo(() => d.rows.filter((r) => !r.missing), [d]);
  const missing = d.rows.filter((r) => r.missing).map((r) => r.kw);
  const rising = useMemo(() => [...rows].filter((r) => r.g12 != null && r.avg >= 1000).sort((a, b) => (b.g12 ?? -1e9) - (a.g12 ?? -1e9)), [rows]);
  const [sel, setSel] = useState<string[]>([]);
  const [mode, setMode] = useState<"idx" | "vol">("idx");
  const [grp, setGrp] = useState<string>("all");
  const [q, setQ] = useState("");
  useEffect(() => { setSel(rising.slice(0, 5).map((r) => r.kw)); setGrp("all"); setQ(""); }, [d.cat, rising]);
  const toggle = (kw: string) => setSel((s) => (s.includes(kw) ? s.filter((x) => x !== kw) : s.length >= 8 ? [...s.slice(1), kw] : [...s, kw]));
  const chartRows = sel.map((k) => rows.find((r) => r.kw === k)).filter(Boolean) as TrRow[];
  const cnt = { up: rows.filter((r) => r.group === "up").length, flat: rows.filter((r) => r.group === "flat").length, down: rows.filter((r) => r.group === "down").length };
  const list = rows.filter((r) => (grp === "all" ? true : grp === "idea" ? r.src === "idea" : r.group === grp) && (!q || r.kw.includes(q.toLowerCase())));
  const top = rising[0];
  const hasGsc = !!d.gsc_meta && !d.gsc_meta.error && (d.cat === "nails" || d.cat === "colors");
  const m = d.months;
  const colorOf = (kw: string) => { const i = sel.indexOf(kw); return i >= 0 ? PAL[i % PAL.length] : "rgba(255,255,255,.45)"; };

  const cols: Col<TrRow>[] = [
    { k: "kw", label: "Từ khoá", left: true, val: (r) => r.kw, cell: (r) => (
      <button type="button" className={`tr-kw${sel.includes(r.kw) ? " on" : ""}`} onClick={() => toggle(r.kw)} title="Bấm để thêm/bỏ khỏi biểu đồ">
        {isColor && <i className="tr-sw" style={{ background: r.hex || "transparent" }} />}
        <b>{r.kw}</b>{r.src === "idea" && <em className="tr-tag">gợi ý</em>}
      </button>) },
    { k: "sp", label: "24 tháng", cell: (r) => <Spark s={r.series} color={colorOf(r.kw)} /> },
    { k: "avg", label: "TB/tháng", val: (r) => r.avg, cell: (r) => num(r.avg) },
    { k: "l3", label: "3T gần nhất", val: (r) => r.last3, cell: (r) => num(r.last3) },
    { k: "g3", label: "Δ 3 tháng", val: (r) => r.g3, cell: (r) => <span className={gCls(r.g3)}>{gp(r.g3)}</span> },
    { k: "g12", label: "Δ cùng kỳ", val: (r) => r.g12, cell: (r) => <b className={gCls(r.g12)}>{gp(r.g12)}</b> },
    { k: "gy", label: "Δ 12 tháng", val: (r) => r.g_year, cell: (r) => <span className={gCls(r.g_year)}>{gp(r.g_year)}</span> },
    { k: "gr", label: "Nhóm", val: (r) => (r.group ? { up: 3, flat: 2, down: 1 }[r.group] : null), cell: (r) => (r.group ? <span className={`tr-gr tr-gr--${r.group}`}>{GROUP[r.group]}</span> : "—") },
    { k: "cp", label: "Cạnh tranh", val: (r) => r.comp_idx, cell: (r) => (r.comp ? `${COMP[r.comp] || r.comp}${r.comp_idx != null ? ` · ${r.comp_idx}` : ""}` : "—") },
    { k: "in", label: "CA+AU+UK", val: (r) => r.intl?.avg ?? null, cell: (r) => (r.intl ? <span title={`Δ cùng kỳ ${gp(r.intl.g12)}`}>{num(r.intl.avg)}</span> : "—") },
  ];
  if (hasGsc) cols.push(
    { k: "gc", label: "Site clicks", val: (r) => r.gsc?.clicks ?? (r.gsc?.c_clicks || null), cell: (r) => gscCell(r, "clicks") },
    { k: "gi", label: "Site hiển thị", val: (r) => r.gsc?.impr ?? (r.gsc?.c_impr || null), cell: (r) => gscCell(r, "impr") },
    { k: "gp", label: "Vị trí", val: (r) => r.gsc?.pos ?? null, cell: (r) => (r.gsc?.pos != null ? <span className={r.gsc.pos <= 10 ? "al-g" : r.gsc.pos > 30 ? "al-rd" : ""}>{r.gsc.pos.toFixed(1)}</span> : "—") },
  );

  const colorTiles = isColor ? [...rows].filter((r) => r.hex).sort((a, b) => (b.g12 ?? -1e9) - (a.g12 ?? -1e9)) : [];
  const gscHave = hasGsc ? rows.filter((r) => (r.gsc?.impr || 0) > 0).length : 0;
  const gscGap = hasGsc ? rising.filter((r) => r.group === "up" && !(r.gsc?.c_impr)).slice(0, 6).map((r) => r.kw) : [];

  return (
    <>
      <div className="al-ik al-ik--6 tr-kpi">
        <div className="dl-kpi"><span className="dl-kpi__l">Từ khoá theo dõi</span><span className="dl-kpi__v">{rows.length}</span><span className="dl-kpi__s">{rows.filter((r) => r.src === "idea").length} gợi ý mới từ Google</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Đang lên</span><span className="dl-kpi__v al-g">{cnt.up}</span><span className="dl-kpi__s">Δ cùng kỳ ≥ +20%</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Ổn định</span><span className="dl-kpi__v">{cnt.flat}</span><span className="dl-kpi__s">trong ±20%</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Đang giảm</span><span className="dl-kpi__v al-rd">{cnt.down}</span><span className="dl-kpi__s">Δ cùng kỳ ≤ −20%</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Δ cùng kỳ cao nhất (≥1K/th)</span><span className="dl-kpi__v dl-kpi__v--sm">{top?.kw ?? "—"}</span><span className="dl-kpi__s">{top ? `${gp(top.g12)} · ${num(top.avg)}/tháng` : ""}</span></div>
        {hasGsc
          ? <div className="dl-kpi"><span className="dl-kpi__l">Site đã có hiển thị</span><span className="dl-kpi__v">{gscHave}/{rows.length}</span><span className="dl-kpi__s">từ khoá khớp đúng truy vấn GSC</span></div>
          : <div className="dl-kpi"><span className="dl-kpi__l">Dữ liệu tới</span><span className="dl-kpi__v dl-kpi__v--sm">{mLabel(m[m.length - 1])}</span><span className="dl-kpi__s">{m.length} tháng · {d.geo.main}</span></div>}
      </div>

      <div className="al-ig">
        <div className="al-ib al-ib--8">
          <div className="tr-hd">
            <div><h4>Tăng trưởng theo tháng</h4><p className="al-s">{mode === "idx" ? "Chỉ số: 100 = trung bình 24 tháng của chính từ khoá đó (so được từ lớn với từ nhỏ)" : "Lượt tìm kiếm/tháng, Google US"} · chọn từ khoá ở bảng dưới (tối đa 8)</p></div>
            <div className="tr-seg">
              <button type="button" className={mode === "idx" ? "on" : ""} onClick={() => setMode("idx")}>Chỉ số</button>
              <button type="button" className={mode === "vol" ? "on" : ""} onClick={() => setMode("vol")}>Volume</button>
            </div>
          </div>
          {chartRows.length ? <LineMulti months={m} rows={chartRows} mode={mode} /> : <p className="page__empty">Chọn từ khoá trong bảng để vẽ.</p>}
          <div className="tr-chips">
            {rising.slice(0, 12).map((r) => <button type="button" key={r.kw} className={sel.includes(r.kw) ? "on" : ""} onClick={() => toggle(r.kw)}>{r.kw} <small className={gCls(r.g12)}>{gp(r.g12)}</small></button>)}
          </div>
        </div>
        <AiBlock ai={d.ai} />

        {isColor && (
          <div className="al-ib al-ib--12">
            <h4>Bảng màu theo xu hướng</h4>
            <p className="al-s">Sắp theo Δ cùng kỳ · ô màu là minh hoạ tên màu, số là lượt tìm kiếm thật</p>
            <div className="tr-tiles">
              {colorTiles.map((r) => (
                <button type="button" key={r.kw} className={`tr-tile${sel.includes(r.kw) ? " on" : ""}`} onClick={() => toggle(r.kw)}>
                  <i style={{ background: r.hex || "" }} />
                  <b>{r.kw.replace(/ nails$/, "")}</b>
                  <span className={gCls(r.g12)}>{gp(r.g12)}</span>
                  <small>{num(r.avg)}/tháng</small>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="al-ib al-ib--12">
          <div className="tr-hd">
            <div><h4>Bảng từ khoá</h4><p className="al-s">Bấm tiêu đề cột để sắp · bấm từ khoá để thêm vào biểu đồ</p></div>
            <input className="tr-q" placeholder="Tìm từ khoá…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="tr-seg tr-seg--f">
            {([["all", `Tất cả ${rows.length}`], ["up", `Đang lên ${cnt.up}`], ["flat", `Ổn định ${cnt.flat}`], ["down", `Đang giảm ${cnt.down}`], ["idea", "Gợi ý mới"]] as const).map(([k, l]) => (
              <button type="button" key={k} className={grp === k ? "on" : ""} onClick={() => setGrp(k)}>{l}</button>
            ))}
          </div>
          <SortTable key={d.cat + grp} rows={list} cols={cols} rowKey={(r) => r.kw} init="g12" />
          <Note>
            Δ 3 tháng = TB 3 tháng gần nhất ({mLabel(m[m.length - 3])}–{mLabel(m[m.length - 1])}) so với 3 tháng trước đó (bị ảnh hưởng mùa vụ).
            Δ cùng kỳ = 3 tháng gần nhất so với cùng 3 tháng năm trước (khử mùa vụ, dùng để xếp nhóm). Δ 12 tháng = 12 tháng gần nhất so với 12 tháng trước.
            Cạnh tranh = mức cạnh tranh quảng cáo Google Ads (0–100). “Gợi ý” = từ khoá Google đề xuất từ bộ seed, ≥1.000 lượt/tháng và đang lên.
            {hasGsc && <> Site clicks / hiển thị / vị trí = Search Console handoranails.com {fmtD(d.gsc_meta?.start)}–{fmtD(d.gsc_meta?.end)}, khớp đúng truy vấn; số nghiêng = tổng các truy vấn có chứa từ khoá.</>}
          </Note>
          {hasGsc && gscGap.length > 0 && <p className="al-insight"><b>Chưa có trên site</b> Từ khoá đang lên mà handoranails.com chưa có hiển thị nào: {gscGap.join(", ")}.</p>}
          {missing.length > 0 && <Note>Google không trả số cho: {missing.join(", ")} (gộp vào từ gần nghĩa hoặc quá ít lượt) — để trống, không ước tính.</Note>}
        </div>
      </div>
    </>
  );
}

function gscCell(r: TrRow, f: "clicks" | "impr") {
  const g = r.gsc;
  if (!g) return "—";
  const ex = f === "clicks" ? g.clicks : g.impr;
  if (ex != null) return num(ex);
  const c = f === "clicks" ? g.c_clicks : g.c_impr;
  return c ? <i className="tr-dim" title={`Tổng ${g.c_n} truy vấn có chứa “${r.kw}”`}>{num(c)}</i> : <span className="tr-dim">0</span>;
}

function AiBlock({ ai }: { ai: TrCat["ai"] }) {
  return (
    <div className="al-ib al-ib--4 tr-ai">
      <h4>AI phân tích & gợi ý idea</h4>
      <p className="al-s">{ai?.at ? `Phân tích ngày ${fmtD(ai.at)} · chỉ dựa trên số liệu bên cạnh` : "Chưa có phân tích"}</p>
      {ai?.error && <Note>Chưa chạy được AI phân tích ({ai.error}). Số liệu bên cạnh vẫn là số thật.</Note>}
      {ai?.summary?.length ? <ul className="tr-sum">{ai.summary.map((s, i) => <li key={i}>{s}</li>)}</ul> : null}
      {ai?.ideas?.length ? (
        <div className="tr-ideas">
          {ai.ideas.map((x, i) => (
            <div key={i} className="tr-idea">
              <div><b>{i + 1}. {x.title}</b>{x.type && <em className="tr-tag">{x.type}</em>}</div>
              {x.detail && <p>{x.detail}</p>}
              {x.keywords?.length ? <small>{x.keywords.join(" · ")}</small> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function TrendView({ cat }: { cat: string }) {
  const [r, setR] = useState<TrResp | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api<TrResp>("/api/trend").then(setR).catch((e) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  if (err) return <div className="al-ins"><p className="page__empty">Không tải được dữ liệu từ khoá ({err}).</p></div>;
  if (!r) return <div className="al-ins"><p className="page__empty">Đang tải…</p></div>;
  const d = r.data[cat];
  const refresh = async () => {
    try {
      await api("/api/trend/refresh", { method: "POST" });
      setMsg("Đang cập nhật ở nền (~5–10 phút), mở lại trang sau.");
    } catch (e) { setMsg(`Không cập nhật được: ${String((e as Error)?.message || e)}`); }
  };
  return (
    <div className="al-ins tr-page">
      <p className="tr-src">
        {d ? <>Cập nhật <b>{fmtD(d.updated_at)}</b> · Google Ads Keyword Planner, {d.geo.main} (cột CA+AU+UK riêng), {d.months.length} tháng {mLabel(d.months[0])}–{mLabel(d.months[d.months.length - 1])}{d.cat === "nails" || d.cat === "colors" ? " · Search Console 90 ngày" : ""} · tự cập nhật mỗi {r.state.refresh_days} ngày</> : "Chưa có dữ liệu cho mục này."}
        {r.state.running && <b className="tr-run"> · đang cập nhật…</b>}
        <button type="button" className="tr-rf" onClick={refresh} disabled={r.state.running}>Cập nhật ngay</button>
      </p>
      {msg && <p className="al-s">{msg}</p>}
      {d ? <CatView d={d} isColor={cat === "colors"} /> : <p className="page__empty">{r.state.secrets ? "Dữ liệu đang được lấy lần đầu." : "Server chưa có khoá Google Ads / Search Console."}</p>}
    </div>
  );
}
