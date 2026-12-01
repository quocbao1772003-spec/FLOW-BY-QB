import { useEffect, useState } from "react";
import { dlApi, dlImg, type DlCard, type DlElement, type DlProduct } from "./api";
import { lab } from "./labels";
import type { Col3 } from "./DesignLibraryPage";

// Cột 3 — mặc định: lưới mẫu tương đồng (điểm %, lý do khớp).
// Bấm tag trong thẻ DNA → thư viện element đã crop đúng loại đó (+ nút quay lại).
// Bấm 1 element → chi tiết element: ảnh, thuộc tính, ảnh gốc có khung crop, các mẫu chứa nó.

interface Props {
  prod: DlProduct | null;
  similar: DlCard[] | null;
  col3: Col3;
  onBackSim: () => void;
  onBackEls: () => void;
  onWhat: (w: string | undefined) => void;
  onProduct: (sku: string) => void;
  onElement: (el: DlElement | { id: string }) => void;
}

const WEIGHTS = ["Kỹ thuật 20%", "Hoạ tiết 20%", "Chi tiết 3D 15%", "Màu 15%", "Style 10%", "Mùa · dịp 10%", "Dáng 5%", "Bậc giá 5%"];
const Back = ({ onClick, label }: { onClick: () => void; label: string }) => (
  <button type="button" className="dl-crumb" onClick={onClick}>
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m15 18-6-6 6-6" /></svg>
    {label}
  </button>
);

function ProductTile({ c, onProduct }: { c: DlCard; onProduct: (sku: string) => void }) {
  return (
    <button type="button" className="dl-tile" onClick={() => onProduct(c.sku)}>
      <span className="dl-tile__img">
        {c.img ? <img src={dlImg(c.img)} alt="" loading="lazy" /> : <span className="dl-noimg">{c.brand}</span>}
        {c.score != null && <span className={`dl-score${c.score >= 65 ? " hi" : ""}`}>{c.score}%</span>}
      </span>
      <span className="dl-tile__b">
        <span className="dl-tile__t">{c.title}</span>
        <span className="dl-tile__m">{c.sku}{c.price != null ? ` · $${c.price.toFixed(2)}` : ""}</span>
        {c.why && c.why.length > 0 && <span className="dl-tile__w">Khớp: {c.why.map(([g, k]) => lab(g, k)).join(", ")}</span>}
      </span>
    </button>
  );
}

function Similar({ prod, similar, onProduct }: Pick<Props, "prod" | "similar" | "onProduct">) {
  if (!prod) return <p className="page__empty">Chọn 1 mẫu để xem mẫu tương đồng.</p>;
  return (
    <>
      <h3 className="dl-c3h">Mẫu tương đồng</h3>
      <p className="dl-c3s">Xếp theo độ trùng tag có trọng số với <b>{prod.title}</b>. Điểm % là độ khớp, dòng dưới là lý do khớp.</p>
      <div className="dl-weights">{WEIGHTS.map((w) => <span key={w}>{w}</span>)}</div>
      {similar === null ? (
        <div className="dl-grid-tiles">{Array.from({ length: 6 }, (_, i) => <span key={i} className="dl-tile dl-skel" />)}</div>
      ) : similar.length === 0 ? (
        <p className="dl-empty">{prod.analysed ? "Chưa tìm được mẫu tương đồng." : "Mẫu chưa phân tích ảnh nên chưa tính được độ tương đồng."}</p>
      ) : (
        <div className="dl-grid-tiles">{similar.map((c) => <ProductTile key={c.uid} c={c} onProduct={onProduct} />)}</div>
      )}
    </>
  );
}

function Elements({ tag, what, onBackSim, onWhat, onElement }: { tag: string; what?: string } & Pick<Props, "onBackSim" | "onWhat" | "onElement">) {
  const [data, setData] = useState<Awaited<ReturnType<typeof dlApi.elements>> | null>(null);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<DlElement[]>([]);
  useEffect(() => {
    setPage(1);
    setItems([]);
    setData(null);
  }, [tag, what]);
  useEffect(() => {
    let off = false;
    dlApi.elements({ tag, what, page, per: 60 }).then((d) => {
      if (off) return;
      setData(d);
      setItems((prev) => (page === 1 ? d.items : [...prev, ...d.items]));
    }).catch(() => !off && setData({ total: 0, products: 0, category: null, subtype: null, whats: [], items: [] }));
    return () => {
      off = true;
    };
  }, [tag, what, page]);
  const [g, k] = tag.split(":");
  return (
    <>
      <Back onClick={onBackSim} label="Lưới tương đồng" />
      <h3 className="dl-c3h">{lab(g, k)}</h3>
      <p className="dl-c3s">
        {data ? `${data.total.toLocaleString("vi")} element đã crop từ ${data.products.toLocaleString("vi")} mẫu` : "Đang tải…"}
        {data?.category ? ` · loại ${lab("cat", data.category)}${data.subtype ? ` / ${lab("sub", data.subtype)}` : ""}` : ""} · đã lọc IP · ưu tiên crop chất lượng A/B, mỗi mẫu tối đa 2 crop đầu tiên.
      </p>
      {data && data.whats.length > 0 && (
        <div className="dl-subs">
          <button type="button" className={!what ? "on" : ""} onClick={() => onWhat(undefined)}>Tất cả</button>
          {data.whats.map((w) => (
            <button key={w.key} type="button" className={what === w.key ? "on" : ""} onClick={() => onWhat(w.key)}>
              {w.key} <em>{w.n}</em>
            </button>
          ))}
        </div>
      )}
      {data && data.whats.length === 0 && <p className="dl-muted">Lọc theo loài/kiểu cụ thể (cúc, lan, mèo…) đang được AI gắn dần (stage u2 trên máy phụ).</p>}
      <div className="dl-egrid">
        {items.map((e) => (
          <button key={e.id} type="button" className="dl-etile" onClick={() => onElement(e)} title={e.shape_desc || ""}>
            <span className="dl-etile__ph">
              {e.img && <img src={dlImg(e.img)} alt="" loading="lazy" />}
              {e.quality && <span className="dl-q">{e.quality.toUpperCase()}</span>}
            </span>
            <span className="dl-etile__b">{e.what_key || e.what || e.code}</span>
          </button>
        ))}
        {!data && Array.from({ length: 9 }, (_, i) => <span key={i} className="dl-etile dl-skel" />)}
      </div>
      {data && items.length < data.total && (
        <button type="button" className="dl-loadmore" onClick={() => setPage(page + 1)}>Xem thêm ({data.total - items.length})</button>
      )}
    </>
  );
}

function ElementDetail({ id, hasList, onBackSim, onBackEls, onProduct, onElement }: { id: string; hasList: boolean } & Pick<Props, "onBackSim" | "onBackEls" | "onProduct" | "onElement">) {
  const [e, setE] = useState<DlElement | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let off = false;
    setE(null);
    setErr(false);
    dlApi.element(id).then((d) => !off && setE(d)).catch(() => !off && setErr(true));
    return () => {
      off = true;
    };
  }, [id]);
  const back = hasList ? <Back onClick={onBackEls} label="Thư viện element" /> : <Back onClick={onBackSim} label="Lưới tương đồng" />;
  if (err) return <>{back}<p className="dl-empty">Không tải được element.</p></>;
  if (!e) return <>{back}<div className="dl-ed"><span className="dl-ed__img dl-skel" /></div></>;
  const bb = e.bbox && e.bbox.length === 4 ? e.bbox : null;
  const todo = (s: string) => <span className="dl-todo">{s}</span>;
  const list = (g: string, xs: string[]) => (xs.length ? xs.map((x) => lab(g, x)).join(", ") : null);
  return (
    <>
      {back}
      <div className="dl-ed">
        <div className="dl-ed__img">{e.img && <img src={dlImg(e.img)} alt="" />}</div>
        <dl className="dl-attrs">
          <dt>Mã element</dt><dd><span className="dl-sku">{e.code}</span></dd>
          <dt>Là gì</dt><dd>{e.what || todo("u2: loài/kiểu cụ thể")}</dd>
          <dt>Mô tả</dt><dd>{e.shape_desc || "—"}</dd>
          <dt>Loại</dt><dd>{lab("cat", e.category)} / {lab("sub", e.subtype)}</dd>
          <dt>Kiểu làm</dt><dd>{e.make ? `${lab("make", e.make)}${e.paint_style && e.paint_style !== "n/a" ? ` · ${lab("paint", e.paint_style)}` : ""}` : todo("u2: kiểu làm + style vẽ")}</dd>
          <dt>Màu</dt>
          <dd className="dl-attrs__colors">
            {e.colors.map((c) => <i key={c} title={c} style={{ background: c }} />)}
            {e.color_pairing.length ? <span>phối: {e.color_pairing.join(", ")}</span> : todo("u2: màu phối")}
          </dd>
          <dt>Bề mặt · cỡ · vị trí</dt><dd>{lab("finish", e.finish)} · {({ s: "nhỏ", m: "vừa", l: "lớn" } as Record<string, string>)[e.size || ""] || "—"} · {e.placement || "—"}</dd>
          <dt>Dịp</dt><dd>{list("occasion", e.occasions) || todo("u2")}</dd>
          <dt>Mùa · lễ</dt><dd>{list("season", [...e.seasons, ...e.holidays]) || todo("u2")}</dd>
          <dt>Nhóm khách · tuổi</dt><dd>{e.audience.length || e.age_band.length ? [list("audience", e.audience), list("age", e.age_band)].filter(Boolean).join(" · ") : todo("u2")}</dd>
          <dt>Chất lượng crop</dt><dd>{(e.quality || "—").toUpperCase()} (A tốt nhất, dùng training){e.confidence != null ? ` · tin cậy ${e.confidence}` : ""}</dd>
          <dt>Toạ độ crop</dt><dd className="dl-mono">{bb ? bb.map((x) => x.toFixed(3)).join(" | ") : "—"} {bb && "(x0|y0|x1|y1, 0–1)"}</dd>
          <dt>Mẫu nguồn</dt><dd className="dl-mono">{e.source?.sku} · {e.position}</dd>
        </dl>
      </div>
      {e.source?.img_large && (
        <>
          <div className="dl-sec-h"><h3>Ảnh gốc</h3><span className="dl-muted">{e.position} trên ảnh hero</span></div>
          <div className="dl-cropbox">
            <img src={dlImg(e.source.img_large)} alt="" />
            {bb && <i style={{ left: `${bb[0] * 100}%`, top: `${bb[1] * 100}%`, width: `${(bb[2] - bb[0]) * 100}%`, height: `${(bb[3] - bb[1]) * 100}%` }} />}
          </div>
        </>
      )}
      <div className="dl-sec-h"><h3>Mẫu chứa element này</h3><span className="dl-muted">{e.what_key ? `cùng "${e.what_key}"` : "cùng loại"}</span></div>
      {e.source && (
        <button type="button" className="dl-src" onClick={() => onProduct(e.source!.sku)}>
          {e.source.img && <img src={dlImg(e.source.img)} alt="" />}
          <span><b>{e.source.title}</b><span>{e.source.sku} · nguồn</span></span>
        </button>
      )}
      {(e.also_in || []).map((c) => (
        <div key={c.uid} className="dl-src-row">
          <button type="button" className="dl-src" onClick={() => onProduct(c.sku)}>
            {c.img && <img src={dlImg(c.img)} alt="" />}
            <span><b>{c.title}</b><span>{c.sku} · {lab("brand", c.brand)}</span></span>
          </button>
          {c.element_id && <button type="button" className="dl-src__el" onClick={() => onElement({ id: c.element_id! })}>Xem crop</button>}
        </div>
      ))}
    </>
  );
}

export function RelatedColumn(p: Props) {
  if (p.col3.mode === "els") return <Elements tag={p.col3.tag} what={p.col3.what} onBackSim={p.onBackSim} onWhat={p.onWhat} onElement={p.onElement} />;
  if (p.col3.mode === "el")
    return <ElementDetail id={p.col3.id} hasList={!!p.col3.tag} onBackSim={p.onBackSim} onBackEls={p.onBackEls} onProduct={p.onProduct} onElement={p.onElement} />;
  return <Similar prod={p.prod} similar={p.similar} onProduct={p.onProduct} />;
}
