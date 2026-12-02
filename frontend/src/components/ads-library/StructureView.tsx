import { useEffect, useState } from "react";
import { alApi2, type AlAdset, type AlStructure } from "./api2";
import { BE, CiBar, Conf, Note, SortTable, pct, r2, usd, num, type Col } from "./AlShared";

const DIM_VI: Record<string, string> = {
  budget_mode: "Kiểu ngân sách", objective: "Mục tiêu camp", optimization_goal: "Tối ưu cho", bid_strategy: "Chiến lược giá thầu",
  attribution: "Cửa sổ attribution", audience_type: "Loại đối tượng", age_target: "Khoảng tuổi", geo: "Địa lý (top 10)",
  placements: "Vị trí", n_ads_per_adset: "Số ad / ad set", budget_per_day: "Ngân sách / ngày", prospecting_vs_retarget: "Khách mới vs retarget",
};
const DIM_ORDER = ["budget_mode", "objective", "optimization_goal", "bid_strategy", "attribution", "audience_type", "prospecting_vs_retarget", "budget_per_day", "n_ads_per_adset", "age_target", "placements", "geo"];
const SEC_NOTE: Record<string, string> = { "1": "Test creative mới", "2": "Scale creative thắng", "3": "Retarget / khách cũ" };
const GEN: Record<string, string> = { "[2]": "Nữ", "[1]": "Nam", "[1, 2]": "Nam + Nữ", "[1,2]": "Nam + Nữ" };

function secName(s: string) { const k = s.trim().charAt(0); return SEC_NOTE[k] || s.replace(/^\d+\.\s*/, ""); }

function AdsetTable({ rows }: { rows: AlAdset[] }) {
  const cols: Col<AlAdset>[] = [
    { k: "n", label: "Ad set", left: true, cell: (r) => <b className="al-trunc" title={r.name}>{r.name}</b> },
    { k: "bm", label: "Mode", cell: (r) => r.budget_mode || "—" },
    { k: "bu", label: "Ngân sách", cell: (r) => (r.budget == null ? "—" : usd(r.budget)) },
    { k: "ob", label: "Objective", cell: (r) => (r.objective || "—").replace("OUTCOME_", "") },
    { k: "op", label: "Tối ưu", cell: (r) => r.optimization_goal || "—" },
    { k: "bi", label: "Bid", cell: (r) => (r.bid_strategy || "—").replace(/_/g, " ").toLowerCase() },
    { k: "at", label: "Attribution", cell: (r) => r.attribution || "—" },
    { k: "au", label: "Đối tượng", cell: (r) => r.audience_type || "—" },
    { k: "ag", label: "Tuổi", cell: (r) => (r.age_min != null ? `${r.age_min}–${r.age_max ?? "?"}` : "—") },
    { k: "ge", label: "Giới", cell: (r) => (r.genders ? GEN[r.genders] || r.genders : "Tất cả") },
    { k: "go", label: "Geo", cell: (r) => r.geo || "—" },
    { k: "pl", label: "Vị trí", cell: (r) => r.placements || "—" },
    { k: "na", label: "Số ad", cell: (r) => (r.n_ads_active_avg == null ? "—" : r.n_ads_active_avg.toFixed(1)) },
    { k: "sp", label: "Chi", cell: (r) => usd(r.spend) },
    { k: "ro", label: "ROAS", cell: (r) => <b className={r.roas != null && r.roas >= 1.3 ? "al-g" : r.roas != null && r.roas < BE ? "al-rd" : ""}>{r2(r.roas)}</b> },
    { k: "cp", label: "CPA", cell: (r) => usd(r.cpa) },
    { k: "da", label: "Ngày chạy", cell: (r) => num(r.days) },
  ];
  return <SortTable rows={rows} cols={cols} rowKey={(r) => r.id} />;
}

export function StructureView() {
  const [d, setD] = useState<AlStructure | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { alApi2.structure().then(setD).catch(() => setErr(true)); }, []);
  if (err) return <div className="al-ins"><p className="page__empty">Không tải được cấu trúc camp.</p></div>;
  if (!d) return <div className="al-ins"><p className="page__empty">Đang tải…</p></div>;

  const secs = [...new Set(d.reco.map((r) => r.section))].sort();
  const upd = d.reco.map((r) => r.updated_at).sort().pop();
  const dims = DIM_ORDER.filter((k) => d.rank[k]?.length);
  const roasMax = Math.max(2, ...Object.values(d.rank).flat().map((r) => r.roas || 0)) * 1.05;

  return (
    <div className="al-ins">
      <section className="al-sec">
        <h3 className="al-h3">Đề xuất setup camp <small>cập nhật mỗi đêm{upd ? ` · lần gần nhất ${upd}` : ""}</small></h3>
        <div className="al-reco">
          {secs.map((s) => (
            <div key={s} className="al-ib">
              <h4>{secName(s)}</h4>
              <div className="al-reco__l">
                {d.reco.filter((r) => r.section === s).sort((a, b) => a.rank - b.rank).map((r) => (
                  <div key={s + r.rank} className="al-rc">
                    <div className="al-rc__h"><b>{r.title}</b><Conf c={r.conf} /></div>
                    <p>{r.detail}</p>
                    <small>{r.evidence}</small>
                    <em>Cập nhật {r.updated_at}</em>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="al-sec">
        <h3 className="al-h3">Xếp hạng theo cài đặt <small>ROAS có vạch đỏ = hoà vốn {BE}, vạch xanh = thắng 1.30</small></h3>
        <div className="al-ig">
          {dims.map((k) => {
            const rows = d.rank[k].slice(0, k === "geo" ? 10 : undefined);
            const cols: Col<(typeof rows)[number]>[] = [
              { k: "k", label: "Giá trị", left: true, cell: (r) => <b className="al-trunc" title={r.key}>{r.key}</b>, val: (r) => r.key },
              { k: "n", label: "Ad set", cell: (r) => num(r.n_adsets), val: (r) => r.n_adsets },
              { k: "s", label: "Chi", cell: (r) => usd(r.spend), val: (r) => r.spend },
              { k: "r", label: "ROAS", cell: (r) => <span className="al-cic"><CiBar v={r.roas} max={roasMax} /><b className={r.roas != null && r.roas >= 1.3 ? "al-g" : r.roas != null && r.roas < BE ? "al-rd" : ""}>{r2(r.roas)}</b></span>, val: (r) => r.roas },
              { k: "c", label: "CPA", cell: (r) => usd(r.cpa), val: (r) => r.cpa },
              { k: "w", label: "Tỉ lệ thắng", cell: (r) => pct(r.win_rate, 0), val: (r) => r.win_rate },
              { k: "f", label: "Tin cậy", cell: (r) => <Conf c={r.conf} short /> },
            ];
            return (
              <div key={k} className="al-ib">
                <h4>{DIM_VI[k] || k}</h4>
                <SortTable rows={rows} cols={cols} rowKey={(r) => r.key} init="s" />
              </div>
            );
          })}
        </div>
      </section>

      <section className="al-sec">
        <h3 className="al-h3">Ad set hiệu quả nhất vs kém nhất <small>chi ≥ $1k · cuộn ngang trong khung</small></h3>
        <div className="al-ib al-ib--12">
          <h4>Hiệu quả nhất ({d.top.length})</h4>
          <AdsetTable rows={d.top} />
        </div>
        <div className="al-ib al-ib--12 al-mt12">
          <h4>Kém nhất ({d.bottom.length})</h4>
          <AdsetTable rows={d.bottom} />
        </div>
        <Note>Tương quan, không phải nhân quả: ad set tốt thường cũng có creative tốt hơn. Dùng để chọn cấu hình khởi đầu, không thay cho test.</Note>
      </section>
    </div>
  );
}
