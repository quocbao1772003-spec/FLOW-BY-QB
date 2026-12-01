import { useEffect, useState } from "react";
import { IconExternal, IconCopy } from "../../canvas/icons";
import { dlImg, type DlColor, type DlElement, type DlNails, type DlProduct } from "./api";
import { lab } from "./labels";
import { COLOR_HEX } from "./FilterColumn";

// Cột 2 — Thẻ DNA: ảnh hero + ảnh phụ, mã riêng, giá, số liệu bán, tag đủ nhóm (link bấm được),
// ý nghĩa/biểu tượng (chỉ brand tự nói), element theo móng, bảng màu, độ khó, review, SEO.

const ROWS: [string, string][] = [
  ["season", "Mùa & lễ"], ["occasion", "Dịp sử dụng"], ["trend", "Trend tìm kiếm (Mỹ)"], ["motif", "Hoạ tiết"],
  ["technique", "Kỹ thuật"], ["three_d", "Chi tiết 3D"], ["shape", "Dáng"], ["length", "Độ dài"],
  ["color", "Màu sơn"], ["finish", "Bề mặt"], ["style", "Style"], ["vibe", "Vibe"],
];
const CAT_SHORT: Record<string, string> = { "3d_sculpted": "3D", "3d_charms": "Gắn", "2d_motifs": "2D", french_variants: "French", finishes: "Bề mặt" };
const CAT_ORDER = ["3d_sculpted", "3d_charms", "2d_motifs", "french_variants", "finishes"];
const ELEMENT_GROUPS = new Set(["three_d", "technique", "motif", "finish", "style"]);

interface Props {
  p: DlProduct;
  onTag: (g: string, k: string) => void;
  onElement: (el: DlElement) => void;
}

export function DnaCard({ p, onTag, onElement }: Props) {
  const [img, setImg] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => setImg(0), [p.uid]);
  const imgs = [p.img ? dlImg(p.img.replace(/^p\//, "pl/")) : null, ...(p.images || []).slice(1, 6).map((s) => `${s}${s.includes("?") ? "&" : "?"}width=480`)].filter(Boolean) as string[];

  // mỗi móng 1 ô: ưu tiên loại element giá trị nhất
  const byPos = new Map<string, DlElement>();
  for (const e of p.elements) {
    const c = byPos.get(e.position);
    if (!c || CAT_ORDER.indexOf(e.category) < CAT_ORDER.indexOf(c.category)) byPos.set(e.position, e);
  }
  const nails = [...byPos.values()].sort((a, b) => a.position.localeCompare(b.position, undefined, { numeric: true }));
  const pal: DlColor[] = Array.isArray(p.palette) ? p.palette
    : p.palette ? (["dominant", "secondary", "accent"] as const).map((k) => (p.palette as Record<string, DlColor>)?.[k]).filter(Boolean) as DlColor[] : [];
  const n8 = p.nails && !Array.isArray(p.nails) && (p.nails as DlNails).v === 8 ? (p.nails as DlNails) : null;
  const confOf = (g: string, k: string) => n8 ? (g === "technique" ? n8.tech_conf : g === "three_d" ? n8.td_conf : null)?.[k] : undefined;
  const diff = ({ easy: 1, medium: 2, hard: 3, very_hard: 4 } as Record<string, number>)[p.difficulty || ""] || 0;
  const aud = p.audience;
  const dist = p.reviews?.dist || {};
  const nRev = Object.values(dist).reduce((a, b) => a + b, 0);
  const avg = nRev ? Object.entries(dist).reduce((a, [k, v]) => a + Number(k) * v, 0) / nRev : null;
  const topPct = p.popularity_pct != null ? Math.max(1, Math.round((1 - p.popularity_pct) * 100)) : null;

  const tagBtn = (g: string, k: string, hot = false, searches?: number | null) => {
    const isEl = ELEMENT_GROUPS.has(g) && !!p.tags[g]?.find((t) => t.key === k)?.has_elements;
    return (
      <button key={`${g}:${k}`} type="button" className={`dl-lk${hot ? " hot" : ""}`} onClick={() => onTag(g, k)} title={searches ? `${searches.toLocaleString("vi")} lượt tìm/tháng ở Mỹ · bấm để lọc` : confOf(g, k) ? `Tin cậy ${Math.round((confOf(g, k)?.conf || 0) * 100)}% · móng ${confOf(g, k)?.nails.join(", ")}` : isEl ? "Mở thư viện element" : "Lọc mẫu cùng tag"}>
        {g === "color" ? <i style={{ background: COLOR_HEX[k] || "#999" }} /> : isEl ? <span className="dl-lk__el" aria-hidden="true" /> : null}
        {lab(g, k)}
        {confOf(g, k) ? <small className="dl-lk__n">{confOf(g, k)?.nails.length}/{n8?.n}</small> : null}
      </button>
    );
  };

  return (
    <article className="dl-card">
      <div className="dl-gal">
        <div className="dl-gal__main">{imgs[img] ? <img src={imgs[img]} alt={p.title} /> : <span className="dl-noimg">Chưa có ảnh hero</span>}</div>
        {imgs.length > 1 && (
          <div className="dl-gal__th">
            {imgs.map((s, i) => (
              <button key={s} type="button" className={i === img ? "on" : ""} onClick={() => setImg(i)} aria-label={`Ảnh ${i + 1}`}>
                <img src={i === 0 && p.img ? dlImg(p.img) : s} alt="" loading="lazy" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="dl-cd">
        <div className="dl-cd__row">
          <div className="dl-cd__left">
            <h2 className="dl-cd__name">{p.title}</h2>
            <div className="dl-cd__meta">
              <button type="button" className="dl-sku" title="Copy mã" onClick={() => { void navigator.clipboard?.writeText(p.sku); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>
                {copied ? "Đã copy" : p.sku}<IconCopy size={11} />
              </button>
              <span className="dl-pill">{lab("brand", p.brand)}</span>
              {p.price_tier && <span className="dl-pill">{lab("tier", p.price_tier)}</span>}
              {p.complexity && <span className="dl-pill">{lab("complex", p.complexity)}{p.three_d_level && p.three_d_level !== "none" ? ` · ${p.three_d_level === "heavy" ? "3D dày" : "3D nhẹ"}` : ""}</span>}
            </div>
          </div>
          <div className="dl-price">
            {p.price != null && <b>${p.price.toFixed(2)}</b>}
            {p.compare_at && p.price && p.compare_at > p.price ? <s>${p.compare_at.toFixed(2)}</s> : null}
            <a className="dl-shop" href={p.url} target="_blank" rel="noreferrer">Xem trên web <IconExternal size={11} /></a>
          </div>
        </div>
        <div className="dl-kpis">
          <div className="dl-kpi"><span className="dl-kpi__l">Bán chạy</span><span className="dl-kpi__v">{p.best_rank ? `#${p.best_rank}` : "—"}</span><span className="dl-kpi__s">{p.brand === "handora" ? `/${p.rank_of ?? "—"} mẫu Handora` : "thứ hạng web brand"}</span></div>
          <div className="dl-kpi"><span className="dl-kpi__l">Đã bán 90 ngày</span><span className="dl-kpi__v">{p.units_90d ?? "—"}</span><span className="dl-kpi__s">{p.units_365d != null ? `365 ngày: ${p.units_365d}` : "chỉ có số Handora"}</span></div>
          <div className="dl-kpi"><span className="dl-kpi__l">Độ phổ biến</span><span className="dl-kpi__v">{p.popularity != null ? `${Math.round(p.popularity)}/100` : "—"}</span><span className="dl-kpi__s">{topPct ? `top ${topPct}% brand` : "—"}</span></div>
          <div className="dl-kpi"><span className="dl-kpi__l">Review</span><span className="dl-kpi__v">{avg ? avg.toFixed(1) : "—"}</span><span className="dl-kpi__s">{nRev ? `${nRev} review` : "chưa có"}</span></div>
        </div>
      </div>

      <div className="dl-blk">
        <div className="dl-blk__h">Tag DNA <em>tag có dấu ô mở thư viện element · tag khác thêm vào bộ lọc</em></div>
        {!p.analysed ? (
          <p className="dl-empty"><b>Mẫu chưa phân tích ảnh.</b> Pipeline đang chạy dần cho mọi brand. Khi có dữ liệu, thư viện sẽ tự cập nhật ở lần import kế tiếp.</p>
        ) : (
          <div className="dl-tg">
            {ROWS.map(([g, title]) => {
              const list = (p.tags[g] || []).filter((t) => t.key !== "none");
              if (!list.length) return null;
              return (
                <div className="dl-tg__row" key={g}>
                  <div className="dl-tg__l">{title}</div>
                  <div className="dl-tg__v">{(g === "trend" ? [...list].sort((a, b) => (b.searches || 0) - (a.searches || 0)) : list).map((t) => tagBtn(g, t.key, g === "three_d" && t.key.startsWith("sculpted"), g === "trend" ? t.searches : null))}</div>
                </div>
              );
            })}
            <div className="dl-tg__row">
              <div className="dl-tg__l">Đối tượng · tuổi</div>
              <div className="dl-tg__v">
                {aud && (aud.audiences.length || aud.age_bands.length) ? (
                  <>
                    {aud.audiences.map((a) => tagBtn("audience", a))}
                    {aud.age_bands.map((a) => tagBtn("age", a))}
                    <span className={`dl-conf dl-conf--${aud.confidence}`}>tin cậy {aud.confidence === "high" ? "cao" : aud.confidence === "medium" ? "vừa" : "thấp"}</span>
                  </>
                ) : (
                  <span className="dl-todo">đang phân tích (u3)</span>
                )}
              </div>
            </div>
          </div>
        )}
        {aud?.persona_vi && (
          <details className="dl-evid">
            <summary>{aud.persona_vi}</summary>
            <ul>{aud.evidence.map((e, i) => <li key={i}><b>{e.source}</b> {e.detail}</li>)}</ul>
            <p className="dl-muted">{aud.n_reviews ? `Dựa trên ${aud.n_reviews} review + giá, style, collection.` : "Chưa có review, chỉ suy từ giá, style, collection, mô tả brand."}</p>
          </details>
        )}
      </div>

      {(p.story || p.inspiration || p.mood || p.symbols.length > 0) && (
        <div className="dl-blk">
          <div className="dl-blk__h">Ý nghĩa & câu chuyện</div>
          {p.story && <p className="dl-story">{p.story}</p>}
          <dl className="dl-kv">
            {p.inspiration && (<><dt>Cảm hứng</dt><dd>{p.inspiration}</dd></>)}
            {p.mood && (<><dt>Cảm xúc</dt><dd>{p.mood}</dd></>)}
            {p.target_customer && (<><dt>Brand nhắm tới</dt><dd>{p.target_customer}</dd></>)}
          </dl>
          {p.symbols.length > 0 && (
            <div className="dl-sym">{p.symbols.map((s) => <div key={s.element}><b>{s.element}</b> → {s.meanings.split("|")[0]}</div>)}</div>
          )}
          <p className="dl-muted">Ý nghĩa/biểu tượng lấy nguyên lời brand trên web, không để AI suy diễn.</p>
        </div>
      )}

      {n8 && n8.items.some((x) => x.img) ? (
        <div className="dl-blk">
          <div className="dl-blk__h">Móng trong mẫu <em>{n8.n} móng · cắt từ ảnh {n8.source_kind === "tray" ? "khay" : n8.source_kind === "box_open" ? "hộp mở" : "sản phẩm"}</em></div>
          <div className="dl-els">
            {n8.items.map((x) => (
              <div key={x.position} className="dl-els__it" title={[x.base, ...x.tech, ...x.td].filter(Boolean).join(" · ")}>
                <span className="dl-els__ph dl-els__ph--nail">{x.img ? <img src={dlImg(x.img)} alt="" loading="lazy" /> : null}</span>
                <b>{x.position}</b>
                <span>{x.base || ""}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {nails.length > 0 && (
        <div className="dl-blk">
          <div className="dl-blk__h">Element trong mẫu <em>{nails.length} móng · {p.elements.length} crop · bấm để xem chi tiết</em></div>
          <div className="dl-els">
            {nails.map((e) => (
              <button key={e.id} type="button" onClick={() => onElement(e)} title={e.shape_desc || ""}>
                <span className="dl-els__ph">{e.img ? <img src={dlImg(e.img)} alt="" loading="lazy" /> : null}</span>
                <b>{e.position}</b>
                <span>{CAT_SHORT[e.category] || ""} · {e.what || lab("sub", e.subtype)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {p.analysed ? (
        <div className="dl-blk">
          <div className="dl-blk__h">Bảng màu · kỹ thuật · độ khó</div>
          {pal.length > 0 && (
            <>
              <div className="dl-pal">
                {pal.map((c) => <div key={c.hex} style={{ background: c.hex, flex: Math.max(c.pct, 0.08) }} />)}
              </div>
              <ul className="dl-pal-list">
                {pal.map((c) => (
                  <li key={c.hex}>
                    <i style={{ background: c.hex }} />
                    <code>{c.hex}</code>
                    <span>{Math.round(c.pct * (c.pct <= 1 ? 100 : 1))}%</span>
                    {c.effects?.length ? <em>{c.effects.map((e) => lab("finish", e)).join(", ")}</em> : null}
                    {c.nails?.length ? <small>{c.nails.length === n8?.n ? "mọi móng" : c.nails.join(" ")}</small> : null}
                  </li>
                ))}
              </ul>
            </>
          )}
          <dl className="dl-kv">
            <dt>Phối màu</dt><dd>{lab("harmony", p.color_harmony)}</dd>
            <dt>Bố cục</dt><dd>{p.hero_nails != null ? `${p.hero_nails} móng · ` : ""}{lab("layout", p.layout)}</dd>
            <dt>Độ khó</dt>
            <dd><span className="dl-diff">{[1, 2, 3, 4].map((i) => <i key={i} className={i <= diff ? "on" : ""} />)}</span>{lab("diff", p.difficulty)} · đối chiếu bậc giá {p.price_tier || "—"}</dd>
          </dl>
        </div>
      ) : null}

      <div className="dl-blk">
        <div className="dl-blk__h">Review</div>
        {nRev ? (
          <>
            <div className="dl-stars">
              {[5, 4, 3, 2, 1].map((s) => (
                <div key={s} className="dl-stars__row"><span>{s}★</span><i><b style={{ width: `${((dist[String(s)] || 0) / nRev) * 100}%` }} /></i><em>{dist[String(s)] || 0}</em></div>
              ))}
            </div>
            {p.reviews.items.slice(0, 3).map((r) => (
              <blockquote key={r.id} className="dl-quote">
                <span>{"★".repeat(r.rating)}{r.verified ? " · đã mua" : ""}{r.date ? ` · ${r.date}` : ""}</span>
                {r.body}
              </blockquote>
            ))}
          </>
        ) : (
          <p className="dl-empty">Chưa có review của mẫu này trong CSDL.</p>
        )}
      </div>

      <div className="dl-blk">
        <div className="dl-blk__h">SEO</div>
        <dl className="dl-kv">
          <dt>SEO name</dt><dd>{p.seo_name || "—"}</dd>
          <dt>Title</dt><dd>{p.seo_title || "—"}</dd>
          {p.meta_desc && (<><dt>Meta</dt><dd>{p.meta_desc}</dd></>)}
          <dt>Kiểu tên</dt><dd>{lab("name", p.name_type)}</dd>
        </dl>
      </div>
      <div className="dl-cov">
        <i className={p.analysed ? "ok" : ""} />
        {p.analysed ? `Đủ DNA · phân tích ${p.analysis_mode === "deep" ? "sâu" : "nhanh"} · tin cậy ${p.confidence ?? "—"}` : "Chưa phân tích ảnh"} · {p.uid}
      </div>
    </article>
  );
}
