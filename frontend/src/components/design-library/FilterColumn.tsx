import { useState } from "react";
import { IconSearch, IconClose, IconCaretDown } from "../../canvas/icons";
import type { DlFacets, DlMeta, DlTag } from "./api";
import { lab } from "./labels";

// Cột 1 — bộ lọc kiểu shop: 8 nhóm (mùa, dịp, trend, hoạ tiết, kỹ thuật, dáng, màu, đối tượng/tuổi), mỗi tag có số mẫu.

export const COLOR_HEX: Record<string, string> = {
  nude: "#D9B79B", pink: "#F0A6BE", red: "#D23A3A", burgundy: "#7A1F33", orange: "#F08A3C", yellow: "#F2D15C", green: "#4FA36B",
  sage: "#9CB59A", teal: "#2F8F8A", blue: "#4A7FD6", navy: "#22325E", purple: "#7A4FB8", lilac: "#C7B2E6", brown: "#6E4A35",
  black: "#1B1B1B", white: "#FFFFFF", cream: "#F2E6CF", gold: "#C9A24A", silver: "#BFC3C8", clear: "#EEF1F3",
  multi: "conic-gradient(#f0a6be,#f2d15c,#4fa36b,#4a7fd6,#f0a6be)",
};

const GROUPS: { id: string; title: string; groups: string[]; show: number }[] = [
  { id: "season", title: "Mùa & ngày lễ", groups: ["season"], show: 6 },
  { id: "occasion", title: "Dịp sử dụng", groups: ["occasion"], show: 6 },
  { id: "trend", title: "Trend (Mỹ)", groups: ["trend"], show: 6 },
  { id: "motif", title: "Hoạ tiết", groups: ["motif"], show: 6 },
  { id: "tech", title: "Kỹ thuật & chi tiết", groups: ["three_d", "technique"], show: 8 },
  { id: "shape", title: "Dáng móng", groups: ["shape"], show: 6 },
  { id: "color", title: "Màu sơn", groups: ["color"], show: 99 },
  { id: "aud", title: "Đối tượng & độ tuổi", groups: ["audience", "age"], show: 8 },
  { id: "more", title: "Bề mặt · style · độ dài · bậc giá", groups: ["finish", "style", "length", "tier"], show: 8 },
];

interface Props {
  meta: DlMeta | null;
  facets: DlFacets | null;
  st: { q: string; tags: string[]; brand: string[]; all: boolean };
  qDraft: string;
  setQDraft: (s: string) => void;
  onSubmitQ: (q: string) => void;
  onApplyMatched: (g: string, k: string) => void;
  onToggleTag: (g: string, k: string) => void;
  onToggleBrand: (b: string) => void;
  onToggleAll: () => void;
  onClear: () => void;
  onClose: () => void;
}

function fmtVol(n: number | null) {
  if (!n) return "";
  return n >= 10000 ? `${Math.round(n / 1000)}k` : `${(n / 1000).toFixed(1)}k`;
}

export function FilterColumn(p: Props) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ more: true });
  const isOn = (g: string, k: string) => p.st.tags.includes(`${g}:${k}`);
  const f = p.facets?.groups || {};

  const row = (g: string, t: DlTag) => (
    <button key={`${g}:${t.key}`} type="button" className={`dl-opt${isOn(g, t.key) ? " on" : ""}`} onClick={() => p.onToggleTag(g, t.key)}>
      <span className="dl-opt__box" />
      <span className="dl-opt__lb">{lab(g, t.key)}</span>
      {g === "trend" && <span className="dl-opt__vol" title="Lượt tìm/tháng ở Mỹ">{fmtVol(t.searches)}</span>}
      <span className="dl-opt__n">{t.n}</span>
    </button>
  );

  const matched = (p.facets?.matched_tags || []).filter((m) => !isOn(m.grp, m.key));

  return (
    <>
      <div className="dl-f-head">
        <form className="dl-search" onSubmit={(e) => { e.preventDefault(); p.onSubmitQ(p.qDraft); }}>
          <IconSearch size={14} />
          <input value={p.qDraft} onChange={(e) => p.setQDraft(e.target.value)} placeholder="Tên, mã (HD-FL-0087), từ khoá…" aria-label="Tìm mẫu" />
          {p.qDraft && (
            <button type="button" aria-label="Xoá" onClick={() => { p.setQDraft(""); p.onSubmitQ(""); }}>
              <IconClose size={12} />
            </button>
          )}
        </form>
        <button type="button" className="dl-f-close" onClick={p.onClose} aria-label="Đóng bộ lọc"><IconClose size={14} /></button>
      </div>
      <p className="dl-hint">Gõ "hoa nặn 3D", "cat eye", "HD-"… rồi Enter. Hiểu cả tiếng Việt lẫn tiếng Anh.</p>
      {p.st.q && matched.length > 0 && (
        <div className="dl-matched">
          <span>Dùng làm bộ lọc:</span>
          {matched.map((m) => (
            <button key={`${m.grp}:${m.key}`} type="button" className="dl-lk" onClick={() => p.onApplyMatched(m.grp, m.key)}>
              + {lab(m.grp, m.key)}
            </button>
          ))}
        </div>
      )}
      {(p.st.tags.length > 0 || p.st.brand.length > 0 || p.st.q) && (
        <div className="dl-active">
          {p.st.q && <span className="dl-chip">“{p.st.q}”<button type="button" aria-label="Bỏ tìm" onClick={() => { p.setQDraft(""); p.onSubmitQ(""); }}><IconClose size={11} /></button></span>}
          {p.st.tags.map((t) => {
            const [g, k] = t.split(":");
            return (
              <span key={t} className="dl-chip">
                {lab(g, k)}
                <button type="button" aria-label="Bỏ lọc" onClick={() => p.onToggleTag(g, k)}><IconClose size={11} /></button>
              </span>
            );
          })}
          {p.st.brand.map((b) => (
            <span key={b} className="dl-chip">
              {lab("brand", b)}
              <button type="button" aria-label="Bỏ lọc" onClick={() => p.onToggleBrand(b)}><IconClose size={11} /></button>
            </span>
          ))}
          <button type="button" className="dl-clear" onClick={p.onClear}>Xoá hết</button>
        </div>
      )}
      <button type="button" className="dl-toggle" onClick={p.onToggleAll} role="switch" aria-checked={!p.st.all}>
        <span>
          Chỉ mẫu đã phân tích DNA
          <small>{p.meta ? `${p.meta.analysed.toLocaleString("vi")}/${p.meta.products.toLocaleString("vi")} mẫu` : ""}</small>
        </span>
        <i className={`dl-sw${p.st.all ? " off" : ""}`} />
      </button>

      {GROUPS.map((G) => {
        const items: [string, DlTag][] = [];
        for (const g of G.groups) for (const t of f[g] || []) {
          if (G.id === "tech" && t.key === "other") continue;
          items.push([g, t]);
        }
        if (G.id === "tech") items.sort((a, b) => b[1].n - a[1].n);
        const isCol = collapsed[G.id];
        const full = open[G.id];
        const shown = full ? items : items.slice(0, G.show);
        return (
          <div key={G.id} className="dl-fg">
            <button type="button" className="dl-fg__h" onClick={() => setCollapsed({ ...collapsed, [G.id]: !isCol })} aria-expanded={!isCol}>
              <span>{G.title}</span>
              <span className={`dl-caret${isCol ? " dl-rot" : ""}`}><IconCaretDown size={12} /></span>
            </button>
            {!isCol && (
              G.id === "color" ? (
                <div className="dl-swatches">
                  {items.map(([g, t]) => (
                    <button key={t.key} type="button" className={`dl-swatch${isOn(g, t.key) ? " on" : ""}`} onClick={() => p.onToggleTag(g, t.key)} title={`${lab(g, t.key)} · ${t.n}`}>
                      <i style={{ background: COLOR_HEX[t.key] || "#999" }} />
                      <span>{lab(g, t.key)}</span>
                      <em>{t.n}</em>
                    </button>
                  ))}
                </div>
              ) : items.length === 0 ? (
                <p className="dl-pending">
                  {G.id === "aud" ? "Đang phân tích (stage u3 trên máy phụ): nhóm khách + độ tuổi suy từ review, giá, style, collection, có căn cứ + mức tin cậy." : "Không có mục nào với bộ lọc hiện tại."}
                </p>
              ) : (
                <>
                  {shown.map(([g, t]) => row(g, t))}
                  {items.length > G.show && (
                    <button type="button" className="dl-more" onClick={() => setOpen({ ...open, [G.id]: !full })}>
                      {full ? "Thu gọn" : `+ ${items.length - G.show} mục khác`}
                    </button>
                  )}
                </>
              )
            )}
          </div>
        );
      })}

      <div className="dl-fg">
        <div className="dl-fg__h"><span>Brand</span></div>
        {(f.brand || []).map((t) => (
          <button key={t.key} type="button" className={`dl-opt${p.st.brand.includes(t.key) ? " on" : ""}`} onClick={() => p.onToggleBrand(t.key)}>
            <span className="dl-opt__box" />
            <span className="dl-opt__lb">{lab("brand", t.key)}</span>
            <span className="dl-opt__n">{t.n}</span>
          </button>
        ))}
      </div>
    </>
  );
}
