import { useEffect, useRef, useState, type ReactNode } from "react";

// Thành phần dùng chung cho 3 màn Insight / Chân dung / Cấu trúc camp.
export const BE = 1.07, WIN = 1.3;
export const pct = (v: number | null | undefined, d?: number) => (v == null || !isFinite(v) ? "—" : (v * 100).toFixed(d ?? (Math.abs(v) < 0.1 ? 1 : 0)) + "%");
export const num = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : Math.round(v).toLocaleString("en-US"));
export const r2 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : v.toFixed(2));
export const usd = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : "$" + Math.round(v).toLocaleString("en-US"));

export function Conf({ c, short }: { c: string | null | undefined; short?: boolean }) {
  // conf từ backend có thể kèm giải thích trong ngoặc ("thấp (từ ghi chú…)") → nhãn chỉ lấy từ đầu, phần giải thích vào tooltip
  const raw = (c || "").trim();
  const m = raw.match(/^(cao|vừa|thấp|không đủ)/i);
  const k = m ? m[1].toLowerCase() : raw;
  const t = k === "cao" ? "good" : k === "vừa" ? "warn" : "mute";
  return <span className={`al-badge al-b-${t}`} title={raw || undefined}>{raw ? (short ? k : `Tin cậy ${k}`) : "—"}</span>;
}

/** ROAS điều chỉnh + khoảng tin cậy, vạch hoà vốn và thắng. */
export function CiBar({ v, lo, hi, max }: { v: number | null; lo?: number | null; hi?: number | null; max: number }) {
  const P = (x: number) => `${Math.min(100, Math.max(0, (x / max) * 100))}%`;
  return (
    <span className="al-ci" aria-hidden="true">
      {lo != null && hi != null && <i className="al-ci__r" style={{ left: P(lo), width: `${Math.max(1, ((Math.min(hi, max) - lo) / max) * 100)}%` }} />}
      <i className="al-ci__l al-ci__l--be" style={{ left: P(BE) }} />
      <i className="al-ci__l al-ci__l--win" style={{ left: P(WIN) }} />
      {v != null && <i className="al-ci__d" style={{ left: P(v) }} />}
    </span>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="al-note">{children}</p>;
}

export interface Col<T> { k: string; label: string; cell: (r: T) => ReactNode; val?: (r: T) => number | string | null; left?: boolean }

/** Bảng sắp xếp được: bấm tiêu đề để đổi chiều. */
export function SortTable<T>({ rows, cols, rowKey, init, cap, rowCls }: { rows: T[]; cols: Col<T>[]; rowKey: (r: T) => string; init?: string; cap?: number; rowCls?: (r: T) => string }) {
  const [sk, setSk] = useState<string | undefined>(init);
  const [dir, setDir] = useState<1 | -1>(-1);
  const col = cols.find((c) => c.k === sk);
  let list = rows;
  if (col?.val) {
    const f = col.val;
    list = [...rows].sort((a, b) => {
      const x = f(a), y = f(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(String(y)) : (x as number) - (y as number)) * dir;
    });
  }
  if (cap) list = list.slice(0, cap);
  return (
    <div className="al-tblw">
      <table className="al-tbl al-st">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.k} className={c.left ? "al-l" : ""}>
                {c.val ? (
                  <button type="button" className={`al-sb${sk === c.k ? " on" : ""}`} onClick={() => { if (sk === c.k) setDir((d) => (d === 1 ? -1 : 1)); else { setSk(c.k); setDir(c.left ? 1 : -1); } }}>
                    {c.label}<em>{sk === c.k ? (dir === 1 ? "↑" : "↓") : ""}</em>
                  </button>
                ) : c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr key={rowKey(r)} className={rowCls?.(r)}>
              {cols.map((c) => <td key={c.k} className={c.left ? "al-l" : ""}>{c.cell(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function useWidth(min = 240): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null) as React.RefObject<HTMLDivElement>;
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const f = () => setW(Math.max(min, el.clientWidth));
    const ro = new ResizeObserver(f);
    ro.observe(el);
    f();
    return () => ro.disconnect();
  }, [min]);
  return [ref, w];
}

export interface DualProps {
  cats: string[];
  a: (number | null)[]; aKind: "bar" | "line"; aName: string; aFmt: (v: number) => string;
  b?: (number | null)[]; bName?: string; bFmt?: (v: number) => string; showBe?: boolean;
  sparse?: boolean;
}
/** Biểu đồ 2 trục: A (cột hoặc đường, trục trái) + B (đường, trục phải). SVG inline. */
export function DualChart({ cats, a, aKind, aName, aFmt, b, bName, bFmt, showBe, sparse }: DualProps) {
  const [ref, w] = useWidth();
  const [hv, setHv] = useState<number | null>(null);
  const H = w < 420 ? 190 : 230, P = { l: 44, r: b ? 36 : 12, t: 10, b: 24 };
  const iw = w - P.l - P.r, ih = H - P.t - P.b, n = cats.length;
  const maxA = Math.max(...a.map((x) => x ?? 0), 0.0001) * 1.1;
  const maxB = b ? Math.max(...b.map((x) => x ?? 0), BE * 1.15, 0.5) * 1.08 : 1;
  const X = (i: number) => P.l + (n <= 1 ? iw / 2 : ((i + 0.5) / n) * iw);
  const YA = (v: number) => P.t + ih - (v / maxA) * ih;
  const YB = (v: number) => P.t + ih - (v / maxB) * ih;
  const path = (s: (number | null)[], Y: (v: number) => number) => {
    let d = "";
    s.forEach((v, i) => { if (v == null) return; d += `${i > 0 && s[i - 1] != null ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; });
    return d;
  };
  const bw = Math.max(4, Math.min(48, (iw / n) * 0.62));
  const step = sparse ? (w < 520 ? 4 : 2) : 1;
  return (
    <div className="al-chart" ref={ref}>
      <div className="al-legend">
        <span><i className={`al-lg ${aKind === "bar" ? "al-lg--bar" : "al-lg--pk"}`} />{aName}</span>
        {b && <span><i className="al-lg" />{bName}</span>}
        {b && showBe && <span><i className="al-lg al-lg--be" />Hoà vốn {BE}</span>}
      </div>
      <div className="al-chart__box">
        <svg width={w} height={H} role="img" aria-label={aName} onMouseLeave={() => setHv(null)}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={P.l} x2={w - P.r} y1={P.t + ih * (1 - f)} y2={P.t + ih * (1 - f)} stroke="rgba(255,255,255,.07)" />
              <text x={P.l - 6} y={P.t + ih * (1 - f) + 3} textAnchor="end" className="al-ax">{aFmt(maxA * f)}</text>
              {b && bFmt && <text x={w - P.r + 6} y={P.t + ih * (1 - f) + 3} className="al-ax">{bFmt(maxB * f)}</text>}
            </g>
          ))}
          {cats.map((c, i) => (i % step === 0 ? <text key={i} x={X(i)} y={H - 7} textAnchor="middle" className="al-ax">{c}</text> : null))}
          {aKind === "bar" && a.map((v, i) => v != null && <rect key={i} x={X(i) - bw / 2} width={bw} y={YA(v)} height={P.t + ih - YA(v)} rx="2" fill="rgba(242,85,143,.55)" />)}
          {aKind === "line" && <path d={path(a, YA)} fill="none" stroke="#f2558f" strokeWidth="2" strokeLinejoin="round" />}
          {b && showBe && <line x1={P.l} x2={w - P.r} y1={YB(BE)} y2={YB(BE)} stroke="#f66950" strokeDasharray="4 3" />}
          {b && <path d={path(b, YB)} fill="none" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />}
          {b && n <= 12 && b.map((v, i) => v != null && <circle key={i} cx={X(i)} cy={YB(v)} r="3" fill="#fff" />)}
          {cats.map((_, i) => <rect key={i} x={X(i) - iw / n / 2} width={iw / n} y={P.t} height={ih} fill="transparent" onMouseEnter={() => setHv(i)} onClick={() => setHv(i)} />)}
          {hv != null && <line x1={X(hv)} x2={X(hv)} y1={P.t} y2={P.t + ih} stroke="rgba(255,255,255,.3)" />}
        </svg>
        {hv != null && (
          <div className="al-tip" style={{ left: Math.min(Math.max(X(hv), 70), w - 70) }}>
            <b>{cats[hv]}</b>
            <span>{aName}: {a[hv] != null ? aFmt(a[hv] as number) : "—"}</span>
            {b && <span>{bName}: {b[hv] != null && bFmt ? bFmt(b[hv] as number) : "—"}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
