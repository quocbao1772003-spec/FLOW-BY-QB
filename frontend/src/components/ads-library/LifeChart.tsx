import { useEffect, useMemo, useRef, useState } from "react";
import type { AlDay, AlLife, AlMeta } from "./api";
import { money, roasFmt } from "./labels";

// Biểu đồ vòng đời: cột chi/ngày + ROAS 7 ngày lăn + CTR; tô vùng học / đỉnh / mỏi cho lần test chi nhiều nhất.
const LIFE_VI: Record<string, string> = {
  win_late_off: "Thắng nhưng tắt muộn", win_healthy: "Thắng, không mỏi", fatigued: "Mỏi", flat: "Phẳng", no_peak: "Không có đỉnh",
};
const T = (d: string) => Date.parse(d + "T00:00:00Z");
const DAY = 86400000;
const PAD = { l: 44, r: 40, t: 12, b: 24 };
const BC: Record<string, string> = { learn: "rgba(237,189,68,.13)", peak: "rgba(96,219,176,.14)", fat: "rgba(246,105,80,.13)" };

export function LifeChart({ days, life, meta }: { days: AlDay[]; life: AlLife[]; meta: AlMeta | null }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  const [hv, setHv] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(260, el.clientWidth)));
    ro.observe(el);
    setW(Math.max(260, el.clientWidth));
    return () => ro.disconnect();
  }, []);
  const H = w < 420 ? 200 : 240;

  const m = useMemo(() => {
    if (days.length === 0) return null;
    const t0 = T(days[0].d), t1 = T(days[days.length - 1].d);
    const span = Math.max(t1 - t0, DAY);
    const byT = new Map(days.map((x) => [T(x.d), x]));
    const roll = days.map((x) => {
      const t = T(x.d);
      let sp = 0, v = 0;
      for (let k = 0; k < 7; k++) { const y = byT.get(t - k * DAY); if (y) { sp += y.spend; v += y.value; } }
      return sp >= 5 ? v / sp : null;
    });
    const main = life[0];
    const bands: { a: number; b: number; k: "learn" | "peak" | "fat" }[] = [];
    if (main && main.d0 && main.d1) {
      const sd = days.filter((x) => x.d >= main.d0! && x.d <= main.d1! && x.spend > 0).map((x) => T(x.d));
      const at = (i: number) => (i >= 0 && i < sd.length ? sd[i] : null);
      if (sd.length) bands.push({ a: sd[0], b: sd[Math.min(2, sd.length - 1)], k: "learn" });
      if (main.peak_start != null) {
        const a = at(main.peak_start), b = at(main.peak_start + 6) ?? sd[sd.length - 1];
        if (a != null && b != null) bands.push({ a, b, k: "peak" });
      }
      if (main.fatigue_day != null) {
        const a = at(main.fatigue_day);
        if (a != null) bands.push({ a, b: sd[sd.length - 1], k: "fat" });
      }
    }
    const maxSp = Math.max(...days.map((x) => x.spend), 1);
    const be = meta?.breakeven ?? 1, win = meta?.win_roas ?? 1.3;
    const maxR = Math.max(...roll.map((x) => x ?? 0), win * 1.15, be * 1.3, 1);
    const maxC = Math.max(...days.map((x) => x.ctr ?? 0), 0.1);
    return { t0, span, roll, bands, maxSp, maxR, maxC, be, win };
  }, [days, life, meta]);

  if (!m) return <p className="page__empty">Chưa có dữ liệu theo ngày.</p>;
  const iw = w - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
  const X = (t: number) => PAD.l + ((t - m.t0) / m.span) * iw;
  const Ys = (v: number) => PAD.t + ih - (v / m.maxSp) * ih;
  const Yr = (v: number) => PAD.t + ih - (v / m.maxR) * ih;
  const Yc = (v: number) => PAD.t + ih - (v / m.maxC) * ih;
  const bw = Math.max(1.5, Math.min(14, (iw / Math.max(m.span / DAY, 1)) * 0.7));
  const line = (f: (i: number) => number | null, Y: (v: number) => number) => {
    let d = "";
    days.forEach((x, i) => {
      const v = f(i);
      if (v == null) return;
      d += `${i > 0 && f(i - 1) != null ? "L" : "M"}${X(T(x.d)).toFixed(1)},${Y(v).toFixed(1)}`;
    });
    return d;
  };
  const fmtD = (t: number) => new Date(t).toISOString().slice(5, 10);
  const ticks = [0, 1, 2, 3].map((i) => m.t0 + (m.span * i) / 3);
  const hx = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = m.t0 + ((e.clientX - r.left - PAD.l) / iw) * m.span;
    let bi = 0, bd = Infinity;
    days.forEach((x, i) => { const dd = Math.abs(T(x.d) - t); if (dd < bd) { bd = dd; bi = i; } });
    setHv(bi);
  };
  const hd = hv != null ? days[hv] : null;
  const tipX = hd ? X(T(hd.d)) : 0;

  return (
    <div className="al-chart" ref={wrap}>
      <div className="al-legend">
        <span><i className="al-lg al-lg--bar" />Chi/ngày</span>
        <span><i className="al-lg al-lg--roas" />ROAS 7 ngày</span>
        <span><i className="al-lg al-lg--ctr" />CTR</span>
        <span><i className="al-lg al-lg--be" />Hoà vốn {m.be}</span>
        <span><i className="al-lg al-lg--win" />Thắng {m.win}</span>
        <span><i className="al-lg al-lg--sq" style={{ background: BC.learn, borderColor: "#edbd44" }} />Học</span>
        <span><i className="al-lg al-lg--sq" style={{ background: BC.peak, borderColor: "#60dbb0" }} />Đỉnh</span>
        <span><i className="al-lg al-lg--sq" style={{ background: BC.fat, borderColor: "#f66950" }} />Mỏi</span>
      </div>
      <div className="al-chart__box">
        <svg width={w} height={H} onMouseMove={hx} onMouseLeave={() => setHv(null)} role="img" aria-label="Biểu đồ vòng đời creative">
          {m.bands.map((b, i) => (
            <rect key={i} x={X(b.a) - bw / 2} width={Math.max(X(b.b) - X(b.a) + bw, 3)} y={PAD.t} height={ih} fill={BC[b.k]} />
          ))}
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={PAD.l} x2={w - PAD.r} y1={PAD.t + ih * (1 - f)} y2={PAD.t + ih * (1 - f)} stroke="rgba(255,255,255,.07)" />
              <text x={PAD.l - 6} y={PAD.t + ih * (1 - f) + 3} textAnchor="end" className="al-ax">{money(m.maxSp * f)}</text>
              <text x={w - PAD.r + 6} y={PAD.t + ih * (1 - f) + 3} className="al-ax">{(m.maxR * f).toFixed(1)}</text>
            </g>
          ))}
          {ticks.map((t, i) => <text key={i} x={X(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 3 ? "end" : "middle"} className="al-ax">{fmtD(t)}</text>)}
          {days.map((x) => <rect key={x.d} x={X(T(x.d)) - bw / 2} width={bw} y={Ys(x.spend)} height={PAD.t + ih - Ys(x.spend)} fill="rgba(242,85,143,.45)" />)}
          <line x1={PAD.l} x2={w - PAD.r} y1={Yr(m.be)} y2={Yr(m.be)} stroke="#f66950" strokeDasharray="4 3" />
          <line x1={PAD.l} x2={w - PAD.r} y1={Yr(m.win)} y2={Yr(m.win)} stroke="#60dbb0" strokeDasharray="4 3" />
          <path d={line((i) => days[i]?.ctr ?? null, Yc)} fill="none" stroke="#8aa0ff" strokeWidth="1.2" strokeDasharray="2 2" opacity=".9" />
          <path d={line((i) => m.roll[i], Yr)} fill="none" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
          {hd && <line x1={tipX} x2={tipX} y1={PAD.t} y2={PAD.t + ih} stroke="rgba(255,255,255,.35)" />}
        </svg>
        {hd && hv != null && (
          <div className="al-tip" style={{ left: Math.min(Math.max(tipX, 90), w - 90) }}>
            <b>{hd.d}</b>
            <span>Chi {money(hd.spend)} · {hd.pur} đơn</span>
            <span>ROAS 7d {roasFmt(m.roll[hv])} · CTR {hd.ctr != null ? hd.ctr.toFixed(2) + "%" : "—"}</span>
            {hd.freq != null && <span>Tần suất {hd.freq}</span>}
          </div>
        )}
      </div>
      {life.length > 0 && (
        <div className="al-tblw">
          <table className="al-tbl">
            <thead><tr><th>Ad set</th><th>Ngày chạy</th><th>Đỉnh ROAS</th><th>Mỏi</th><th>Chi sau mỏi</th><th>Nhãn</th></tr></thead>
            <tbody>
              {life.map((l) => (
                <tr key={l.adset_id}>
                  <td className="al-nm">{l.adset || l.adset_id}</td>
                  <td>{l.days ?? "—"}</td>
                  <td>{roasFmt(l.peak_roas)}</td>
                  <td>{l.fatigue_date ? l.fatigue_date.slice(5) : "—"}</td>
                  <td>{l.post_spend ? money(l.post_spend) : "—"}</td>
                  <td><span className={`al-badge al-b-${l.label === "win_healthy" ? "good" : l.label === "win_late_off" || l.label === "fatigued" ? "warn" : "mute"}`}>{LIFE_VI[l.label || ""] || l.label || "—"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
