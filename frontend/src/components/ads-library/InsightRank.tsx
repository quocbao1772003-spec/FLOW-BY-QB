import { useEffect, useState } from "react";
import { alApi2, type AlElements } from "./api2";
import { CiBar, Conf, Note, pct, r2, usd } from "./AlShared";

const WHERE_VI: Record<string, string> = { image: "ảnh", copy: "copy", any: "ảnh + copy" };
interface RowIn { name: string; sub?: string; n_cr?: number; n: number; wins?: number; win_rate?: number | null; spend: number; rs: number | null; lo: number | null; hi: number | null; lift?: number | null; conf: string; rank?: number | null }

function RankTable({ rows, showCr, showLift, max, start = 1 }: { rows: RowIn[]; showCr: boolean; showLift: boolean; max: number; start?: number }) {
  return (
    <div className="al-tblw">
      <table className="al-tbl al-rt">
        <thead>
          <tr>
            <th>#</th><th className="al-l">Tên</th>{showCr && <th>Creative</th>}<th>Test đủ data</th><th>Tỉ lệ thắng</th><th>Chi</th>
            <th className="al-l">ROAS điều chỉnh <small>(khoảng tin cậy)</small></th>{showLift && <th>Lift</th>}<th>Tin cậy</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.name + (r.sub || "") + i}>
              <td className="al-rk__n">{start + i}</td>
              <td className="al-l al-nm2"><b>{r.name}</b>{r.sub && <small>{r.sub}</small>}</td>
              {showCr && <td>{r.n_cr ?? "—"}</td>}
              <td>{r.n}</td>
              <td>{pct(r.win_rate)}</td>
              <td>{usd(r.spend)}</td>
              <td className="al-l">
                <span className="al-cic">
                  <CiBar v={r.rs} lo={r.lo} hi={r.hi} max={max} />
                  <b className={r.rs != null && r.rs >= 1.3 ? "al-g" : r.rs != null && r.rs < 1.07 ? "al-rd" : ""}>{r2(r.rs)}</b>
                  <small>{r.lo != null && r.hi != null ? `${r2(r.lo)}–${r2(r.hi)}` : ""}</small>
                </span>
              </td>
              {showLift && <td className={r.lift != null && r.lift > 0 ? "al-g" : r.lift != null && r.lift < 0 ? "al-rd" : ""}>{r.lift == null ? "—" : `${r.lift > 0 ? "+" : ""}${Math.round(r.lift * 100)}%`}</td>}
              <td><Conf c={r.conf} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="al-fold">
      <summary>{title}</summary>
      {children}
    </details>
  );
}

/** Các khối xếp hạng yếu tố / concept / tổ hợp (dữ liệu /api/al/elements). */
export function InsightRank() {
  const [d, setD] = useState<AlElements | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { alApi2.elements().then(setD).catch(() => setErr(true)); }, []);
  if (err) return <div className="al-ib al-ib--12"><p className="page__empty">Không tải được xếp hạng yếu tố.</p></div>;
  if (!d) return <div className="al-ib al-ib--12"><p className="page__empty">Đang tải xếp hạng…</p></div>;

  // 1 dòng / yếu tố: ưu tiên bản gộp 'any' (ảnh hoặc copy); nếu yếu tố chỉ có 1 nguồn thì lấy nguồn đó.
  // Các bản theo từng nguồn hiện ở dòng phụ để không lặp tên trong bảng xếp hạng.
  const byEl = new Map<string, AlElements["elements"]>();
  d.elements.forEach((e) => byEl.set(e.element, [...(byEl.get(e.element) || []), e]));
  const main = [...byEl.values()].map((g) => g.find((x) => x.where === "any") || [...g].sort((a, b) => b.n_tests_enough - a.n_tests_enough)[0]);
  const srcNote = (el: string) => (byEl.get(el) || []).filter((x) => x.where !== "any" && x.rank != null)
    .map((x) => `${WHERE_VI[x.where] || x.where} ${x.roas_shrunk != null ? x.roas_shrunk.toFixed(2) : "—"} (${x.n_tests_enough} test)`).join(" · ");
  const toRow = (e: AlElements["elements"][number]): RowIn => ({
    name: e.name, sub: srcNote(e.element) || `Xuất hiện ở: ${WHERE_VI[e.where] || e.where}`, n_cr: e.n_creatives, n: e.n_tests_enough, win_rate: e.win_rate,
    spend: e.spend, rs: e.roas_shrunk, lo: e.ci_low, hi: e.ci_high, lift: e.lift_vs_without, conf: e.conf, rank: e.rank,
  });
  const ranked = main.filter((e) => e.rank != null).sort((a, b) => (b.roas_shrunk || 0) - (a.roas_shrunk || 0));
  const low = main.filter((e) => e.rank == null).sort((a, b) => b.spend - a.spend);
  const cRanked = d.concepts.filter((c) => c.rank != null).sort((a, b) => (b.roas_shrunk || 0) - (a.roas_shrunk || 0));
  const cLow = d.concepts.filter((c) => c.rank == null).sort((a, b) => b.spend - a.spend);
  const toC = (c: AlElements["concepts"][number]): RowIn => ({
    name: c.name, n: c.n_tests_enough, spend: c.spend, rs: c.roas_shrunk, lo: c.ci_low, hi: c.ci_high, conf: c.conf, rank: c.rank,
  });
  const winRate = (w: number, n: number) => (n ? w / n : null);
  const pairs = [...d.pairs].sort((a, b) => (b.roas_shrunk || 0) - (a.roas_shrunk || 0));
  const max = Math.max(2, ...ranked.map((e) => e.ci_high || 0), ...cRanked.map((e) => e.ci_high || 0)) * 1.02;

  return (
    <>
      <div className="al-ib al-ib--12">
        <h4>Xếp hạng yếu tố creative</h4>
        <p className="al-s">Chỉ yếu tố đủ tin cậy (vừa / cao) · xếp theo ROAS điều chỉnh · vạch đỏ = hoà vốn 1.07, vạch xanh = thắng 1.30, vạch mờ = khoảng tin cậy</p>
        {ranked.length ? <RankTable rows={ranked.map(toRow)} showCr showLift max={max} /> : <p className="page__empty">Chưa yếu tố nào đủ tin cậy.</p>}
        {low.length > 0 && (
          <Fold title={`Chưa đủ dữ liệu (${low.length} yếu tố)`}>
            <RankTable rows={low.map(toRow)} showCr showLift max={max} start={0} />
          </Fold>
        )}
      </div>
      <div className="al-ib al-ib--12">
        <h4>Xếp hạng concept (có độ tin cậy)</h4>
        <p className="al-s">Cùng cách tính với yếu tố · concept ít test chuyển xuống mục “Chưa đủ dữ liệu”</p>
        {cRanked.length ? <RankTable rows={cRanked.map(toC)} showCr={false} showLift={false} max={max} /> : <p className="page__empty">Chưa concept nào đủ tin cậy.</p>}
        {cLow.length > 0 && (
          <Fold title={`Chưa đủ dữ liệu (${cLow.length} concept)`}>
            <RankTable rows={cLow.map(toC)} showCr={false} showLift={false} max={max} start={0} />
          </Fold>
        )}
      </div>
      <div className="al-ib al-ib--12">
        <h4>Tổ hợp thắng</h4>
        <p className="al-s">Cặp yếu tố cùng xuất hiện trong một ad · xếp theo ROAS điều chỉnh</p>
        <div className="al-tblw">
          <table className="al-tbl">
            <thead><tr><th>Tổ hợp</th><th>Test</th><th>Thắng</th><th>Tỉ lệ thắng</th><th>Chi</th><th>ROAS điều chỉnh</th><th>Tin cậy</th></tr></thead>
            <tbody>
              {pairs.map((p) => (
                <tr key={p.element_a + p.element_b}>
                  <td className="al-l al-nm2"><b>{p.name_a} + {p.name_b}</b></td>
                  <td>{p.n_tests_enough}</td><td>{p.wins}</td><td>{pct(winRate(p.wins, p.n_tests_enough))}</td><td>{usd(p.spend)}</td>
                  <td className={p.roas_shrunk != null && p.roas_shrunk >= 1.3 ? "al-g" : p.roas_shrunk != null && p.roas_shrunk < 1.07 ? "al-rd" : ""}><b>{r2(p.roas_shrunk)}</b></td>
                  <td><Conf c={p.conf} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pairs.length === 0 && <p className="page__empty">Chưa có tổ hợp.</p>}
        <Note>ROAS điều chỉnh = co về trung bình tài khoản khi chi ít; chỉ xếp hạng khi ≥10 test đủ data và chi ≥$1k. Tương quan, không phải nhân quả; một ad có nhiều yếu tố.</Note>
      </div>
    </>
  );
}
