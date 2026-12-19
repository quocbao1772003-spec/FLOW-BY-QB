import { useEffect, useMemo, useState } from "react";
import { IconClose } from "../../canvas/icons";
import { api } from "../../api/client";
import dash from "./mock/dash.json";

// Dữ liệu: GET /api/ml/dash (do sync_klaviyo_dash.py ghi); lỗi/404 thì dùng mock/dash.json (dữ liệu mẫu 17/12).

interface Stat { recipients: number; delivered: number; opens: number; clicks: number; orders: number; revenue: number; unsubs: number; open: number; click: number; ctor: number; cr: number; rpr: number; unsub: number; aov: number; delivery: number; bounce: number; spam: number | null }
interface Hist { at: string; note: string; backup: string | null }
interface HMail { id: string; kind: "camp" | "flow"; name: string; subject: string | null; preheader: string | null; status: string; status_note: string; used: { type: string; name: string; when: string }[]; tpl: string; img: string | null; ref: { key: string; label: string } | null; audience: string[]; exclude: string[]; stat: Stat | null; history: Hist[] }
interface FlowMsg { id: string; name: string; tpl: string | null; stat: Stat }
interface Flow { id: string; name: string; status: string; stat: Stat; messages: FlowMsg[] }
type Kpi = Stat & { orders: number; revenue: number };
type FlowSeries = { interval: string; dates: string[]; revenue: number[]; recipients: number[]; orders: number[] };
type Periods = { d30?: Kpi; d60?: Kpi; d90?: Kpi; prev90?: Kpi };
type DashData = { flow_series?: FlowSeries; periods?: Periods; avg: Stat & { orders: number; revenue: number }; flows: Flow[]; mails: HMail[]; segments: { id: string; name: string; role: string; camps: string[] }[]; period: { label: string }; note?: string; source?: string; pulled?: string; used_by: Record<string, { template: string; mails: { id: string; name: string; rpr: number | null; n: number | null }[] }> };
let D = dash as unknown as DashData;
let AVG = D.avg;

const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : (x * 100).toFixed(d) + "%");
const usd = (x: number | null | undefined, d = 0) => (x == null ? "—" : "$" + x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const num = (x: number | null | undefined) => (x == null ? "—" : Math.round(x).toLocaleString("en-US"));

type Key = "open" | "click" | "ctor" | "orders" | "cr" | "revenue" | "rpr" | "unsub" | "spam";
const METRICS: { k: Key; l: string; f(v: number | null | undefined): string; lowerBetter?: boolean; cmp: boolean }[] = [
  { k: "open", l: "Open", f: (v) => pct(v), cmp: true },
  { k: "click", l: "Click", f: (v) => pct(v, 2), cmp: true },
  { k: "ctor", l: "CTOR", f: (v) => pct(v), cmp: true },
  { k: "orders", l: "Đơn", f: num, cmp: false },
  { k: "cr", l: "CR", f: (v) => pct(v, 2), cmp: true },
  { k: "revenue", l: "Doanh thu", f: (v) => usd(v), cmp: false },
  { k: "rpr", l: "RPR", f: (v) => usd(v, 2), cmp: true },
  { k: "unsub", l: "Unsub", f: (v) => pct(v, 2), lowerBetter: true, cmp: true },
  { k: "spam", l: "Spam", f: (v) => pct(v, 2), lowerBetter: true, cmp: true },
];

function Delta({ k, v }: { k: Key; v: number | null | undefined }) {
  const m = METRICS.find((x) => x.k === k)!;
  const base = (AVG as unknown as Record<string, number | null>)[k];
  if (!m.cmp || v == null || !base) return null;
  const d = (v - base) / base;
  if (Math.abs(d) < 0.005) return <em className="hd-d hd-d--0">≈ TB</em>;
  const good = m.lowerBetter ? d < 0 : d > 0;
  return <em className={`hd-d ${good ? "hd-d--g" : "hd-d--r"}`} title={`TB tài khoản: ${m.f(base)}`}>{d > 0 ? "▲" : "▼"} {Math.abs(d * 100).toFixed(0)}%</em>;
}

function MetricCells({ stat, pending }: { stat: Stat | null; pending?: boolean }) {
  return (
    <div className="hd-m">
      {METRICS.map((m) => (
        <div key={m.k} className="hd-m__c">
          <span className="hd-m__l">{m.l}</span>
          <b className={pending || !stat || (stat as unknown as Record<string, number | null>)[m.k] == null ? "hd-m__w" : ""}>{!stat || pending ? "—" : (stat as unknown as Record<string, number | null>)[m.k] == null ? "—" : m.f((stat as unknown as Record<string, number | null>)[m.k])}</b>
          {stat && !pending && <Delta k={m.k} v={(stat as unknown as Record<string, number | null>)[m.k]} />}
        </div>
      ))}
    </div>
  );
}

const STATUS: Record<string, string> = { draft: "Nháp", approved: "Owner duyệt", running: "Đang chạy", keep: "Giữ bản cũ hiệu quả" };
export const Mock = () => <p className="hd-mock">● {D.note || "Dữ liệu mẫu 17/12 — chưa đồng bộ Klaviyo"}{D.pulled ? ` · đồng bộ ${D.pulled.slice(0, 16).replace("T", " ")}` : ""}</p>;

/** Nạp dash đã đồng bộ từ backend (1 lần); lỗi/404 giữ mock. Gọi ở trang cha để render lại sau khi có dữ liệu. */
export function useDash() {
  const [, bump] = useState(0);
  useEffect(() => {
    let off = false;
    api<DashData>("/api/ml/dash").then((r) => {
      if (off || !r || !Array.isArray(r.mails) || !r.avg) return;
      D = r; AVG = r.avg; USED_BY = r.used_by || {}; DASH_SRC = srcLine(r); bump((n) => n + 1);
    }).catch(() => {});
    return () => { off = true; };
  }, []);
}

// ───────────────────────── Mail Handora ─────────────────────────
export function HandoraMails({ onRef }: { onRef(glamKey: string): void }) {
  const [kind, setKind] = useState<"all" | "camp" | "flow">("all");
  const [status, setStatus] = useState<string>("");
  const [open, setOpen] = useState<HMail | null>(null);
  const list = D.mails.filter((m) => (kind === "all" || m.kind === kind) && (!status || m.status === status));
  const cnt = (s: string) => D.mails.filter((m) => m.status === s).length;
  return (
    <div className="ml-view">
      <Mock />
      <div className="ml-calh">
        <h2 className="ml-calh__t">Mail Handora</h2>
        <span className="ml-calh__s">{list.length} mail · camp + flow</span>
        <span className="dl-sp" />
        <div className="ml-vt">
          {([["all", "Tất cả"], ["camp", "Camp"], ["flow", "Flow"]] as const).map(([k, l]) => <button key={k} type="button" className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{l}</button>)}
        </div>
      </div>
      <div className="hd-chips">
        <button type="button" className={`hd-chip${status === "" ? " on" : ""}`} onClick={() => setStatus("")}>Tất cả trạng thái</button>
        {Object.entries(STATUS).map(([k, l]) => cnt(k) > 0 && <button key={k} type="button" className={`hd-chip hd-s--${k}${status === k ? " on" : ""}`} onClick={() => setStatus(status === k ? "" : k)}>{l} · {cnt(k)}</button>)}
        <span className="hd-chip hd-chip--mute">Nháp · 0</span>
      </div>
      <div className="hd-grid">
        {list.map((m) => (
          <article key={m.id} className="hd-tile">
            <button type="button" className="hd-tile__img" onClick={() => setOpen(m)} aria-label={m.name}>
              {m.img ? <img src={`/mail-mock/${m.img}`} alt="" loading="lazy" /> : <span className="dl-noimg">Chưa có ảnh</span>}
            </button>
            <div className="hd-tile__b">
              <div className="hd-tile__top">
                <span className={`hd-badge hd-s--${m.status}`}>{STATUS[m.status]}</span>
                <span className="hd-kind">{m.kind === "camp" ? "Camp" : "Flow"}</span>
              </div>
              <button type="button" className="hd-tile__n" onClick={() => setOpen(m)}>{m.name}</button>
              <span className="hd-tile__u">{m.used[0].type}: {m.used[0].name}{m.kind === "camp" ? ` · ${m.used[0].when.slice(5).replace("-", "/")}` : ""}</span>
              {m.ref && <button type="button" className="hd-ref" onClick={() => onRef(m.ref!.key)} title="Xem mail Glamnetic tham chiếu">↗ Khuôn Glam: {m.ref.label}</button>}
              {m.stat ? <MetricCells stat={m.stat} /> : <div className="hd-wait">Chờ đồng bộ Klaviyo<MetricCells stat={null} pending /></div>}
            </div>
          </article>
        ))}
      </div>
      {open && <HandoraDetail m={open} onClose={() => setOpen(null)} onRef={(k) => { setOpen(null); onRef(k); }} />}
    </div>
  );
}

function HandoraDetail({ m, onClose, onRef }: { m: HMail; onClose(): void; onRef(k: string): void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="ml-lb" role="dialog" aria-modal="true" onClick={onClose}>
      <button type="button" className="ml-lb__x" aria-label="Đóng" onClick={onClose}><IconClose size={16} /></button>
      <div className="ml-lb__in" onClick={(e) => e.stopPropagation()}>
        <div className="ml-lb__img" tabIndex={0}>{m.img ? <img src={`/mail-mock/${m.img}`} alt={m.name} /> : <p className="ml-lb__note">Chưa có ảnh mobile.</p>}</div>
        <div className="ml-lb__side">
          <h2 className="ml-lb__h">{m.name}</h2>
          {m.subject && <p className="ml-lb__pre"><b>{m.subject}</b>{m.preheader ? ` — ${m.preheader}` : ""}</p>}
          <dl className="ml-kv">
            <dt>Trạng thái</dt><dd><span className={`hd-badge hd-s--${m.status}`}>{STATUS[m.status]}</span> <span className="ml-dim">{m.status_note}</span></dd>
            <dt>Đang dùng cho</dt><dd>{m.used.map((u) => `${u.type}: ${u.name}`).join(" · ")}</dd>
            <dt>Template</dt><dd className="hd-mono">{m.tpl}</dd>
            <dt>Khuôn Glam</dt><dd>{m.ref ? <button type="button" className="ml-lk" onClick={() => onRef(m.ref!.key)}>{m.ref.label} ↗</button> : <span className="ml-dim">Chưa gắn</span>}</dd>
            {m.audience.length > 0 && <><dt>Gửi tới</dt><dd>{m.audience.join(" · ")}</dd></>}
            {m.exclude.length > 0 && <><dt>Loại trừ</dt><dd className="ml-dim">{m.exclude.length} nhóm (T1 nóng, trần 2 camp/7 ngày, suppress…)</dd></>}
          </dl>
          <div className="ml-blk">
            <div className="ml-blk__h">Chỉ số · so TB tài khoản flow ({D.period.label})</div>
            {m.stat ? <MetricCells stat={m.stat} /> : <div className="hd-wait">Chờ đồng bộ Klaviyo<MetricCells stat={null} pending /></div>}
            {m.stat && <p className="ml-dim hd-small">{num(m.stat.recipients)} người nhận · mũi tên: chênh so với TB tài khoản (Unsub/Spam thấp hơn = tốt).</p>}
          </div>
          <div className="ml-blk">
            <div className="ml-blk__h">Lịch sử phiên bản</div>
            {m.history.length === 0 ? <p className="ml-dim hd-small">Chưa có phiên bản nào được đẩy (chưa có trong push_log).</p> : (
              <ol className="hd-hist">{m.history.map((h, i) => <li key={i}><b>{h.at.replace("T", " ").slice(0, 16)}</b><span>{h.note}</span>{h.backup && <em className="hd-mono">{h.backup}</em>}</li>)}</ol>
            )}
          </div>
          <Mock />
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Số liệu ─────────────────────────
type Ch = "camp" | "flow" | "sms" | "wa";
const CHANNELS: [Ch, string][] = [["camp", "Camp email"], ["flow", "Flow email"], ["sms", "SMS"], ["wa", "WhatsApp"]];
type Grp = "delivery" | "engage" | "convert" | "revenue" | "health" | "growth";
const GROUPS: { k: Grp; l: string; cols: { l: string; f(s: Stat): string; k?: Key }[] }[] = [
  { k: "delivery", l: "Delivery", cols: [{ l: "Người nhận", f: (s) => num(s.recipients) }, { l: "Delivered", f: (s) => num(s.delivered) }, { l: "Delivery rate", f: (s) => pct(s.delivery, 2) }, { l: "Bounce", f: (s) => pct(s.bounce, 2) }] },
  { k: "engage", l: "Engagement", cols: [{ l: "Opens", f: (s) => num(s.opens) }, { l: "Open rate", f: (s) => pct(s.open), k: "open" }, { l: "Clicks", f: (s) => num(s.clicks) }, { l: "Click rate", f: (s) => pct(s.click, 2), k: "click" }, { l: "CTOR", f: (s) => pct(s.ctor), k: "ctor" }] },
  { k: "convert", l: "Chuyển đổi", cols: [{ l: "Đơn (placed order)", f: (s) => num(s.orders) }, { l: "CR", f: (s) => pct(s.cr, 2), k: "cr" }, { l: "AOV", f: (s) => usd(s.aov, 2) }] },
  { k: "revenue", l: "Doanh thu", cols: [{ l: "Doanh thu", f: (s) => usd(s.revenue) }, { l: "RPR", f: (s) => usd(s.rpr, 2), k: "rpr" }] },
  { k: "health", l: "Sức khoẻ list", cols: [{ l: "Unsub", f: (s) => num(s.unsubs) }, { l: "Unsub rate", f: (s) => pct(s.unsub, 2), k: "unsub" }, { l: "Spam", f: () => "chờ ĐB" }, { l: "Suppress", f: () => "chờ ĐB" }] },
  { k: "growth", l: "Tăng trưởng list", cols: [{ l: "Đăng ký mới", f: () => "chờ ĐB" }, { l: "Tỉ lệ form", f: () => "chờ ĐB" }, { l: "Net growth", f: () => "chờ ĐB" }] },
];

function NotConnected({ name }: { name: string }) {
  return (
    <div className="hd-empty">
      <b>{name}: chưa kết nối</b>
      <p>Chưa có nguồn dữ liệu {name}. Khi kết nối, kênh này có cùng 6 nhóm chỉ số, bảng đầy đủ, biểu đồ theo thời gian và insight như Flow email.</p>
      <div className="hd-ghost">{GROUPS.map((g) => <span key={g.k} className="hd-ghost__g">{g.l}<i>—</i></span>)}</div>
    </div>
  );
}

function Spark({ series, label, dates }: { series: number[]; label: string; dates?: string[] }) {
  const max = Math.max(...series, 1);
  return (
    <div className="ml-scroll">
      <div className="ml-bars hd-bars" style={{ ["--cols" as string]: series.length, ["--minw" as string]: "34px" }}>
        {series.map((v, i) => (
          <div key={i} className="ml-bar" title={`${dates ? "Tuần " + dates[i] : "Tuần " + (i + 1)}: ${label.includes("$") ? usd(v) : num(v)}`}>
            <b>{v >= 1000 ? (v / 1000).toFixed(1) + "k" : Math.round(v)}</b>
            <i style={{ height: `${Math.max(4, (v / max) * 100)}%` }} />
            <span>{dates ? dates[i].slice(5).replace("-", "/") : `T${i + 1}`}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// chuỗi tuần MINH HOẠ (chưa có flow-series thật): trọng số cố định cộng lại đúng tổng 90 ngày thật
function illustrative(total: number, seed = 7): number[] {
  const w = Array.from({ length: 13 }, (_, i) => 0.8 + 0.35 * Math.sin(i * 0.9 + seed) + 0.12 * Math.cos(i * 2.1 + seed));
  const s = w.reduce((a, b) => a + b, 0);
  return w.map((x) => (x / s) * total);
}

export function Metrics({ ch, onCh }: { ch: Ch; onCh(c: Ch): void }) {
  const [grp, setGrp] = useState<Grp>("engage");
  const [open, setOpen] = useState<string | null>(null);
  const [chartM, setChartM] = useState<"revenue" | "recipients" | "orders">("revenue");
  const g = GROUPS.find((x) => x.k === grp)!;
  const [pd, setPd] = useState<"30" | "60" | "90">("90");
  const [cmp, setCmp] = useState(false);
  const total = { revenue: AVG.revenue, recipients: AVG.recipients, orders: AVG.orders }[chartM];
  const FS = D.flow_series;
  const series = useMemo(() => (FS ? FS[chartM] : illustrative(total, chartM === "revenue" ? 7 : chartM === "orders" ? 3 : 5)), [total, chartM, FS]);
  const P = D.periods;
  const cur: Kpi = (pd === "30" ? P?.d30 : pd === "60" ? P?.d60 : P?.d90) || (AVG as Kpi);
  const prev = pd === "90" && cmp ? P?.prev90 : undefined;
  const msgs = D.flows.flatMap((f) => f.messages.map((m) => ({ ...m, flow: f.name })));
  const ok = msgs.filter((m) => m.stat.recipients >= 300);
  const topRpr = [...ok].sort((a, b) => b.stat.rpr - a.stat.rpr)[0];
  const topUnsub = [...ok].sort((a, b) => b.stat.unsub - a.stat.unsub)[0];
  const lowOpen = [...ok].sort((a, b) => a.stat.open - b.stat.open)[0];
  const top3 = D.flows.slice(0, 3);
  const share = top3.reduce((a, f) => a + f.stat.revenue, 0) / AVG.revenue;
  const per = D.period.label;
  const short = (s: string) => s.split(" (")[0];
  return (
    <div className="ml-view">
      <Mock />
      <div className="hd-tabs" role="tablist">
        {CHANNELS.map(([k, l]) => <button key={k} type="button" className={ch === k ? "on" : ""} onClick={() => onCh(k)}>{l}{k === "sms" || k === "wa" ? <i>chưa kết nối</i> : null}</button>)}
      </div>
      {ch === "sms" && <NotConnected name="SMS" />}
      {ch === "wa" && <NotConnected name="WhatsApp" />}
      {ch === "camp" && (
        <>
          <div className="hd-bar">
            <select className="dl-sort" disabled aria-label="Kỳ"><option>{per}</option></select>
            <span className="ml-dim hd-small">Camp email: chờ đồng bộ campaign-values-report. Bảng dưới là khung số liệu, ô trống có nhãn.</span>
          </div>
          <div className="hd-kpis">{GROUPS.map((x) => <div key={x.k} className="hd-kpi"><span>{x.l}</span><b>—</b><em>chờ đồng bộ Klaviyo</em></div>)}</div>
          <div className="hd-tblw">
            <table className="hd-tbl"><thead><tr><th>Camp</th><th>Gửi</th><th>Người nhận</th><th>Open</th><th>Click</th><th>CTOR</th><th>Đơn</th><th>CR</th><th>Doanh thu</th><th>RPR</th><th>Unsub</th><th>Spam</th></tr></thead>
              <tbody>{D.mails.filter((m) => m.kind === "camp").map((m) => <tr key={m.id}><td className="hd-tn">{m.name}</td><td>{m.used[0].when.slice(5).replace("-", "/")}</td>{Array.from({ length: 10 }).map((_, i) => <td key={i} className="hd-w">chờ ĐB</td>)}</tr>)}</tbody></table>
          </div>
        </>
      )}
      {ch === "flow" && (
        <>
          <div className="hd-bar">
            <select className="dl-sort" aria-label="Kỳ" value={pd} onChange={(e) => { setPd(e.target.value as typeof pd); if (e.target.value !== "90") setCmp(false); }}><option value="30" disabled={!P?.d30}>30 ngày{P?.d30 ? "" : " (chờ đồng bộ)"}</option><option value="60" disabled={!P?.d60}>60 ngày{P?.d60 ? "" : " (chờ đồng bộ)"}</option><option value="90">{per}</option></select>
            <label className="hd-sw"><input type="checkbox" checked={cmp && pd === "90"} disabled={!P?.prev90 || pd !== "90"} onChange={(e) => setCmp(e.target.checked)} /> So cùng kỳ cùng độ dài (90 ngày trước){P?.prev90 ? "" : " — chờ đồng bộ"}</label>
          </div>
          <div className="hd-kpis">
            {([["Người nhận", num(cur.recipients), "recipients", false], ["Open", pct(cur.open), "open", false], ["Click", pct(cur.click, 2), "click", false], ["CR", pct(cur.cr, 2), "cr", false], ["Doanh thu", usd(cur.revenue), "revenue", false], ["RPR", usd(cur.rpr, 2), "rpr", false], ["Unsub", pct(cur.unsub, 2), "unsub", true]] as [string, string, keyof Kpi, boolean][]).map(([l, v, k, lb]) => {
              const pv = prev ? (prev[k] as number) : 0, cv = cur[k] as number, d = prev && pv ? (cv - pv) / pv : null;
              return <div key={l} className="hd-kpi"><span>{l}</span><b>{v}</b><em>tổng tất cả flow</em>{d != null && (Math.abs(d) < 0.005 ? <em className="hd-d hd-d--0">≈ kỳ trước</em> : <em className={`hd-d ${(lb ? d < 0 : d > 0) ? "hd-d--g" : "hd-d--r"}`} title="So với 90 ngày liền trước">{d > 0 ? "▲" : "▼"} {Math.abs(d * 100).toFixed(0)}% vs kỳ trước</em>)}</div>;
            })}
          </div>
          <div className="ml-chart hd-chartc">
            <div className="dl-sec-h"><h3>Theo thời gian (tuần)</h3>
              <select className="dl-sort" value={chartM} onChange={(e) => setChartM(e.target.value as typeof chartM)} aria-label="Chỉ số"><option value="revenue">Doanh thu ($)</option><option value="recipients">Người nhận</option><option value="orders">Đơn</option></select>
            </div>
            <Spark series={series} label={chartM === "revenue" ? "$" : ""} dates={FS?.dates} />
            {!FS && <p className="hd-warn">Biểu đồ minh hoạ: tổng 13 tuần = số thật 90 ngày, nhưng phân bố theo tuần là mẫu (flow-series chưa đồng bộ).</p>}
          </div>
          <div className="dl-sec-h hd-sh"><h3>Bảng đầy đủ theo flow → message</h3></div>
          <div className="hd-gtabs">{GROUPS.map((x) => <button key={x.k} type="button" className={grp === x.k ? "on" : ""} onClick={() => setGrp(x.k)}>{x.l}</button>)}</div>
          <div className="hd-tblw">
            <table className="hd-tbl">
              <thead><tr><th>Flow / message</th>{g.cols.map((c) => <th key={c.l}>{c.l}</th>)}</tr></thead>
              <tbody>
                {D.flows.filter((f) => f.stat.recipients > 0).map((f) => (
                  <FlowRows key={f.id} f={f} g={g} open={open === f.id} toggle={() => setOpen(open === f.id ? null : f.id)} />
                ))}
                <tr className="hd-tot"><td className="hd-tn">Trung bình / tổng tài khoản</td>{g.cols.map((c) => <td key={c.l}>{c.f(AVG as unknown as Stat)}</td>)}</tr>
              </tbody>
            </table>
          </div>
          <div className="dl-sec-h hd-sh"><h3>Theo segment nhận</h3><span className="dl-muted">chỉ số từng segment: chờ đồng bộ</span></div>
          <div className="hd-tblw">
            <table className="hd-tbl hd-tbl--seg">
              <thead><tr><th>Segment</th><th>Vai trò</th><th>Camp dùng</th><th>Open</th><th>Click</th><th>CR</th><th>RPR</th><th>Unsub</th></tr></thead>
              <tbody>{D.segments.map((s) => <tr key={s.id}><td className="hd-tn">{s.name}</td><td>{s.role === "include" ? "Gửi tới" : "Loại trừ"}</td><td>{s.camps.length}</td>{Array.from({ length: 5 }).map((_, i) => <td key={i} className="hd-w">chờ ĐB</td>)}</tr>)}</tbody>
            </table>
          </div>
          <div className="dl-sec-h hd-sh"><h3>Insight</h3><span className="dl-muted">mỗi nhận xét kèm số gốc + kỳ · {per}</span></div>
          <ul className="hd-ins">
            <li><b>RPR cao nhất: “{topRpr.name}” ({short(topRpr.flow)})</b><span>{usd(topRpr.stat.rpr, 2)}/người, gấp {(topRpr.stat.rpr / AVG.rpr).toFixed(1)}× TB {usd(AVG.rpr, 2)} · {num(topRpr.stat.recipients)} người nhận · {per}</span><em>Đề xuất: dùng lại khuôn/ưu đãi này cho message cùng flow có RPR thấp.</em></li>
            <li><b>Unsub cao nhất: “{topUnsub.name}” ({short(topUnsub.flow)})</b><span>{pct(topUnsub.stat.unsub, 2)} ({num(topUnsub.stat.unsubs)}/{num(topUnsub.stat.delivered)}) so TB {pct(AVG.unsub, 2)} · {per}</span><em>Đề xuất: xem lại tần suất/độ liên quan của message này.</em></li>
            <li><b>Open thấp nhất: “{lowOpen.name}” ({short(lowOpen.flow)})</b><span>{pct(lowOpen.stat.open)} so TB {pct(AVG.open)} · {num(lowOpen.stat.recipients)} người nhận · {per}</span><em>Đề xuất: thử subject/preheader mới (A/B).</em></li>
            <li><b>3 flow đầu chiếm {pct(share, 0)} doanh thu flow</b><span>{top3.map((f) => `${short(f.name)} ${usd(f.stat.revenue)}`).join(" · ")} trên tổng {usd(AVG.revenue)} · {per}</span><em>Đề xuất: ưu tiên bảo vệ 3 flow này khi sửa template (giữ bản cũ hiệu quả).</em></li>
          </ul>
        </>
      )}
    </div>
  );
}

function FlowRows({ f, g, open, toggle }: { f: Flow; g: (typeof GROUPS)[number]; open: boolean; toggle(): void }) {
  return (
    <>
      <tr className="hd-fr" onClick={toggle}>
        <td className="hd-tn"><span className="hd-car">{open ? "▾" : "▸"}</span>{f.name.split(" (")[0]} <i>{f.messages.length} message</i></td>
        {g.cols.map((c) => <td key={c.l}>{c.f(f.stat)}{c.k && <Delta k={c.k} v={(f.stat as unknown as Record<string, number | null>)[c.k]} />}</td>)}
      </tr>
      {open && f.messages.map((m) => (
        <tr key={m.id} className="hd-mr">
          <td className="hd-tn hd-tn--m">{m.name}</td>
          {g.cols.map((c) => <td key={c.l}>{c.f(m.stat)}{c.k && <Delta k={c.k} v={(m.stat as unknown as Record<string, number | null>)[c.k]} />}</td>)}
        </tr>
      ))}
    </>
  );
}

export let USED_BY: DashData["used_by"] = D.used_by;
function srcLine(d: DashData) { return d.source === "klaviyo" ? `Số Klaviyo, đồng bộ ${(d.pulled || "").slice(0, 10)} · ${d.period?.label || ""}` : (d.note || "Dữ liệu mẫu 17/12 — chưa đồng bộ Klaviyo"); }
export let DASH_SRC = srcLine(D);
export type { Ch };
