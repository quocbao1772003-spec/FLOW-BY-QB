import { PartViewer, ResultViewer, sortedParts, viewable, downloadMany } from "./ResultViewer";
import { TwinPair } from "./TwinPair";
import { useEffect, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, asMedia, type AsCampaign, type AsItem, type AsJob, type AsParams, type AsPreset, type AsProduct, type ScaleAction } from "./api";

export type Act = (a: ScaleAction, e?: Partial<AsParams>, l?: string) => Promise<AsJob | null>;

const valStr = (v: unknown): string => (v == null ? "" : typeof v === "string" ? v : Array.isArray(v) ? v.map(valStr).filter(Boolean).join(" · ") : typeof v === "object" ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${valStr(x)}`).join(" · ") : String(v));
/** Mô tả ref cần (string hoặc object {type,pose,n_nails_min}) thành chữ. */
const refNeedStr = (v: unknown): string => {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const ty: Record<string, string> = { white: "Ảnh nền trắng", hand: "Ảnh tay đeo", box: "Ảnh hộp" };
    return [o.type ? ty[String(o.type)] || valStr(o.type) : "", o.n_nails_min ? `≥${valStr(o.n_nails_min)} móng` : "", o.pose ? valStr(o.pose) : ""].filter(Boolean).join(" · ") || valStr(v);
  }
  return valStr(v);
};

const PRESET_ICONS = ["trend", "up", "clock", "sparkle", "cart", "snow", "layers", "palette", "box", "link"];
const STAGES = ["Ảnh thành phần", "Tách nền", "Ghép", "Chữ", "QA"];
const ITEM_DONE: Record<string, number> = { pending: 0, gen: 2, qa: 4, ready: 5, approved: 5, rejected: 5, redo: 0, failed: 0 };
export const eta = (s?: number | null) => (s ? (s >= 90 ? `còn khoảng ${Math.round(s / 60)} phút` : `còn ${Math.round(s)} giây`) : "");
const usd = (n?: number | null) => `$${(n || 0).toFixed(2)}`;

function Opt({ on, icon, h, p, onClick }: { on: boolean; icon: string; h: string; p: string; onClick(): void }) {
  return (
    <button type="button" className={`as-opt2${on ? " as-on" : ""}`} onClick={onClick}>
      <div className="as-opt2__h"><AsIcon n={icon} size={18} />{h}<span className="as-rd" /></div>
      <p>{p}</p>
    </button>
  );
}
function Kp({ l, v, s, g }: { l: string; v: string; s: string; g?: boolean }) {
  return <div className="as-kp"><span className="as-kp__l">{l}</span><span className={`as-kp__v${g ? " as-g" : ""}`}>{v}</span><span className="as-kp__s">{s}</span></div>;
}

export function Step1({ job, cl, busy, setHasProd, onRe }: { job: AsJob; cl: boolean; busy: boolean; setHasProd(v: boolean): void; onRe(): void }) {
  const src = job.params_json?.src || {};
  const an = job.analysis_json;
  const hp = !!job.has_product;
  const conf = an?.confidence != null ? Math.round(an.confidence <= 1 ? an.confidence * 100 : an.confidence) : null;
  return (
    <div className="as-s1">
      <div className="as-card2 as-src1">
        <div className="as-src1__img">{src.thumb ? <img src={asMedia(src.thumb)} alt="" /> : null}<span className={`as-cc__sc${cl ? "" : " as-hi"}`}>{cl ? src.brand : `Win ${src.win_score ?? ""}`}</span></div>
        <div className="as-src1__m">{cl ? <span className="as-chip as-chip--bad">Đối thủ · chỉ tham chiếu</span> : <><span className="as-chip as-chip--ok">ROAS {(src.roas ?? 0).toFixed(2)}</span><span className="as-chip">Chi ${Math.round(src.spend ?? 0).toLocaleString("en")}</span></>}</div>
        <div>
          <div className="as-ff__h" style={{ marginBottom: 8 }}>Template nhận diện</div>
          <div className="as-src1__m"><span className="as-chip as-chip--ind"><AsIcon n="sparkle" />{valStr(an?.template) || valStr(src.tpl) || "Đang nhận diện…"}</span>{conf != null && <span className="as-chip as-chip--src">AI · tin cậy {conf}%</span>}</div>
        </div>
      </div>
      <div>
        <div className="as-sech">
          <div><h2 className="as-h2">{cl ? "Giữ bố cục/kỹ thuật, đổi sang Handora" : "Loại scale"}</h2><p className="as-sub">{cl ? "AI đã nhận diện loại ad. Có thể đổi nếu sai." : "AI tự nhận diện từ ảnh gốc. Đổi lại nếu nhận diện sai."}</p></div>
          <span className="as-sp" /><button className="as-btn" disabled={busy} onClick={onRe}><AsIcon n="refresh" />Phân tích lại</button>
        </div>
        {cl && <div className="as-note as-info" style={{ marginBottom: 12 }}><AsIcon n="shield" size={16} /><span><b>Giữ bố cục/kỹ thuật, đổi SP-màu-chữ-logo sang Handora; không chép logo/tên/ảnh SP đối thủ.</b> Ảnh gốc chỉ dùng làm tham chiếu, không đưa vào creative mới.</span></div>}
        <div className="as-opts2">
          <Opt on={hp} icon="box" h="Creative có SP" p="Ad có ảnh móng/SP Handora. Chạy đủ 5 bước: chọn tệp SP, kiểm ảnh ref, thông tin chiến dịch, tạo." onClick={() => setHasProd(true)} />
          <Opt on={!hp} icon="image" h="Chỉ đồ hoạ + chữ" p="Ad typography/sale không có SP. Bước 2 và 3 được bỏ qua, nhảy thẳng tới thông tin chiến dịch." onClick={() => setHasProd(false)} />
        </div>
        <div className="as-note as-mt"><AsIcon n="info" size={16} /><span>{hp ? <>Đã nhận diện <b>Creative có SP</b>: mỗi SP trong tệp sẽ có 1 creative riêng.</> : <>Đã nhận diện <b>Chỉ đồ hoạ + chữ</b>: chỉ đổi chữ ưu đãi, màu, bố cục theo mùa.</>}</span></div>
        <div className="as-kp4 as-mt">
          <Kp l="Điểm win" v={cl ? "—" : String(src.win_score ?? "—")} g s={cl ? "Đối thủ" : "Trong thư viện"} />
          <Kp l="ROAS" v={cl ? "—" : (src.roas ?? 0).toFixed(2)} s={cl ? "Không có số liệu" : "Hoà vốn 1.07"} />
          <Kp l="Chi tiêu" v={cl ? "—" : `$${Math.round(src.spend ?? 0).toLocaleString("en")}`} s={cl ? "Không có số liệu" : "Toàn thời gian"} />
          <Kp l="Biến thể" v={valStr(an?.variants) || "—"} s="Cùng khuôn" />
        </div>
      </div>
    </div>
  );
}

const ROLE_LB: Record<string, string> = { product: "Sản phẩm", headline: "Tiêu đề", text: "Chữ", logo: "Logo", badge: "Huy hiệu", cta: "Nút CTA", background: "Nền", model: "Người mẫu", offer: "Ưu đãi" };

/** Bước 1 cho job "Mẫu ngoài": ảnh gốc + khung vùng AI nhận diện + bảng mô tả. */
export function StepExt1({ job, busy, onRe }: { job: AsJob; busy: boolean; onRe(): void }) {
  const p = job.params_json || {};
  const an = job.analysis_json;
  const regs = (an?.regions || []).filter((r) => Array.isArray(r.bbox) && r.bbox.length === 4);
  const [hi, setHi] = useState<number | null>(null);
  const pm = valStr(an?.product_mapping);
  return (
    <div className="as-s1 as-ext1">
      <div className="as-card2 as-src1">
        <div className="as-ext__stage">
          {p.thumb ? <img src={asMedia(p.thumb)} alt="" /> : null}
          {regs.map((r, i) => {
            const [x0, y0, x1, y1] = r.bbox as number[];
            return <span key={i} className={`as-reg${hi === i ? " as-on" : ""}`} style={{ left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` }} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)}><b>{i + 1}</b></span>;
          })}
        </div>
        <div className="as-src1__m"><span className="as-chip as-chip--ind"><AsIcon n="upload" />Mẫu ngoài · chỉ tham chiếu</span>{p.src_url && <span className="as-chip as-chip--src as-ellip"><AsIcon n="link" size={12} />{p.src_url}</span>}</div>
      </div>
      <div>
        <div className="as-sech">
          <div><h2 className="as-h2">Phân tích mẫu</h2><p className="as-sub">AI đọc ảnh mẫu và map từng vùng sang móng Handora, kể cả khi mẫu thuộc ngành khác.</p></div>
          <span className="as-sp" /><button className="as-btn" disabled={busy} onClick={onRe}><AsIcon n="refresh" />Phân tích lại</button>
        </div>
        <div className="as-note as-info" style={{ marginBottom: 12 }}><AsIcon n="shield" size={16} /><span><b>Giữ bố cục và phong cách, đổi sang SP móng Handora.</b> Không chép logo, tên hay ảnh sản phẩm của mẫu gốc.</span></div>
        {!an && <div className="as-empty">Máy đang phân tích…</div>}
        {an && (
          <>
            <div className="as-kp4">
              <Kp l="Ngành" v={valStr(an.industry) || "—"} s="Nhận diện" />
              <Kp l="Tone" v={valStr(an.tone) || "—"} s="Màu / cảm xúc" />
              <Kp l="Bố cục" v={valStr(an.layout) || "—"} s="Cấu trúc" />
              <Kp l="Vùng" v={String(regs.length)} s="Đã khoanh" />
            </div>
            {pm && <div className="as-note as-mt"><AsIcon n="info" size={16} /><span><b>Map sang Handora:</b> {pm}</span></div>}
            {regs.length > 0 && (
              <div className="as-card2 as-mt">
                {regs.map((r, i) => (
                  <div key={i} className={`as-regrow${hi === i ? " as-on" : ""}`} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)}>
                    <span className="as-regn">{i + 1}</span>
                    <span className="as-pn"><b>{ROLE_LB[r.role || ""] || valStr(r.role) || "Vùng"}</b><span>{valStr(r.desc)}</span></span>
                    {r.map_to && <span className="as-chip as-chip--ind">{valStr(r.map_to)}</span>}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function Step2({ job, setJob, presets, busy, act }: { job: AsJob; setJob(j: AsJob): void; presets: AsPreset[]; busy: boolean; act: Act }) {
  const p = job.params_json || {};
  const preset = p.preset || "P1";
  const n = p.n || 10;
  const custom = preset === "P10";
  const [urls, setUrls] = useState((p.custom_urls || []).join("\n"));
  const list = presets.length ? presets : Array.from({ length: 10 }, (_, i) => ({ id: `P${i + 1}`, name: `Preset ${i + 1}`, desc: "", icon: "" }));
  const prods = job.products_json || [];
  const setP = (patch: Partial<AsParams>) => setJob({ ...job, params_json: { ...p, ...patch } });
  const preview = () => act("products", { preset, n, custom_urls: urls.split(/\s+/).filter(Boolean) }, "Máy đang chọn tệp SP…");
  const flip = (i: number) => setJob({ ...job, products_json: prods.map((x, k) => (k === i ? { ...x, picked: x.picked === false } : x)) });
  return (
    <div>
      <div className="as-sech">
        <div><h2 className="as-h2">Chọn tệp SP</h2><p className="as-sub">Mỗi SP tạo 1 creative theo khuôn của ad gốc.</p></div><span className="as-sp" />
        <div className="as-qty"><span className="as-sub" style={{ margin: 0 }}>Số lượng</span><input className="as-inp" type="number" value={n} min={1} max={20} onChange={(e) => setP({ n: Math.max(1, Math.min(20, +e.target.value || 1)) })} /></div>
      </div>
      <div className="as-pgrid">
        {list.map((x, i) => (
          <button key={x.id} type="button" className={`as-pre${preset === x.id ? " as-on" : ""}`} onClick={() => setP({ preset: x.id })}>
            <span className="as-pre__ic"><AsIcon n={PRESET_ICONS[i] || "grid"} size={18} /></span>
            <span className="as-pre__t"><b>{x.id === "P10" ? "CUSTOM" : x.name}</b><span>{x.id === "P10" ? "Dán link SP" : x.desc}</span></span><span className="as-rd" />
          </button>
        ))}
      </div>
      {custom && <div className="as-mt"><div className="as-ff__h" style={{ marginBottom: 8 }}>Link SP (mỗi dòng 1 link)</div><textarea className="as-inp as-ta" rows={3} value={urls} onChange={(e) => setUrls(e.target.value)} placeholder="https://handoranails.com/products/…" /></div>}
      <div className="as-sech as-mt">
        <h2 className="as-h2" style={{ fontSize: 14 }}>Xem trước · {list.find((x) => x.id === preset)?.name || preset}</h2><span className="as-sp" />
        <span className="as-chip as-chip--ind">Bỏ tick để loại SP</span>
        <button className="as-btn" disabled={busy || (custom && !urls.trim())} onClick={preview}><AsIcon n="refresh" />{prods.length ? "Cập nhật danh sách" : "Xem trước"}</button>
      </div>
      <div className="as-card2">
        <div className="as-pr as-head"><span /><span /><span>Sản phẩm</span><span className="as-num">Đơn 30d</span><span className="as-num as-c-atc">Thêm giỏ</span><span className="as-num as-c-rate">Tỉ lệ</span></div>
        {prods.length === 0 && <div className="as-empty">Chưa có danh sách. Bấm “Xem trước” để máy chọn SP theo preset.</div>}
        {prods.map((x: AsProduct, i) => {
          const off = x.picked === false;
          const rate = x.rate != null ? x.rate : x.orders30 && x.atc ? (x.orders30 / x.atc) * 100 : null;
          return (
            <div key={x.handle + i} className={`as-pr${off ? " as-off" : ""}`}>
              <button type="button" className={`as-cb${off ? "" : " as-on"}`} aria-label="Chọn" onClick={() => flip(i)}><AsIcon n="check" /></button>
              <span className="as-th">{x.image ? <img src={asMedia(x.image)} alt="" /> : null}</span>
              <span className="as-pn"><b>{x.title}</b><span>{x.sku || x.handle}{x.collection ? ` · ${x.collection}` : ""}</span></span>
              <span className="as-num">{x.orders30 ?? "—"}</span><span className="as-num as-c-atc">{x.atc ?? "—"}</span><span className="as-num as-h as-c-rate">{rate != null ? `${rate.toFixed(1)}%` : "—"}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Step3({ job, busy, onRe }: { job: AsJob; busy: boolean; onRe(): void }) {
  const items = job.items || [];
  const prods = job.products_json || [];
  const cnt = (s: string[]) => items.filter((i) => s.includes(i.ref_status || "")).length;
  const need = refNeedStr(job.analysis_json?.ref_need) || "ref đúng loại tay/tư thế";
  return (
    <div>
      <div className="as-sech">
        <div><h2 className="as-h2">Kiểm ảnh ref</h2><p className="as-sub">Mỗi SP cần ảnh ref đúng loại tay/tư thế. Thiếu thì tự thay bằng SP kế tiếp trong top.</p></div><span className="as-sp" />
        <div className="as-sumbar"><span className="as-chip as-chip--ok"><AsIcon n="check" />{cnt(["ok"])} đủ</span><span className="as-chip as-chip--warn"><AsIcon n="alert" />{cnt(["weak"])} tạm</span><span className="as-chip as-chip--bad"><AsIcon n="x" />{cnt(["miss", "replaced"])} thay</span></div>
        <button className="as-btn" disabled={busy} onClick={onRe}><AsIcon n="refresh" />Kiểm lại</button>
      </div>
      <div className="as-card2">
        <div className="as-rf as-head"><span>Sản phẩm</span><span>Ref cần (từ creative gốc)</span><span>Ref tốt nhất tìm được</span><span>Trạng thái</span></div>
        {items.length === 0 && <div className="as-empty">Chưa có kết quả kiểm ref.</div>}
        {items.map((it) => {
          const pr = prods.find((x) => x.handle === it.product_handle);
          const st = it.ref_status || "ok";
          const cls = { ok: "", weak: "as-w", miss: "as-b", replaced: "as-b" }[st];
          const chip = st === "ok" ? <span className="as-chip as-chip--ok"><AsIcon n="check" />Đủ</span> : st === "weak" ? <span className="as-chip as-chip--warn"><AsIcon n="alert" />Tạm</span> : <span className="as-chip as-chip--bad"><AsIcon n="x" />{st === "replaced" ? "Đã thay" : "Thiếu"}</span>;
          return (
            <div key={it.id} className="as-rf">
              <div className="as-rfc"><span className="as-th">{pr?.image ? <img src={asMedia(pr.image)} alt="" /> : null}</span><span className="as-t"><b>{pr?.title || it.product_handle}</b><span>{pr?.sku || it.product_handle}</span></span></div>
              <div className="as-rfc"><span className="as-t"><b>Cần ref: {need}</b><span>Từ ảnh creative gốc</span></span></div>
              <div className="as-rfc"><span className="as-th">{it.ref_url ? <img src={asMedia(it.ref_url)} alt="" /> : null}</span><span className="as-t"><b>Khớp {it.ref_score ?? 0}%</b><span>{st === "replaced" ? "Đã thay bằng SP kế tiếp" : st === "weak" ? "Ref tạm" : "Ảnh SP / bộ ref chính thức"}</span><div className={`as-mt-bar ${cls}`}><i style={{ width: `${it.ref_score ?? 0}%` }} /></div></span></div>
              <div className="as-rf__st">{chip}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Step4({ camp, setCamp, saveCamp, busy, onRe, prompt, setPrompt }: { camp: AsCampaign; setCamp(p: Partial<AsCampaign>): void; saveCamp(): void; busy: boolean; onRe(): void; prompt: string; setPrompt(v: string): void }) {
  // webscan trả offers là object {title,type,summary,ends_at}: chỉ render chữ, giữ nguyên object khi lưu (runner đọc được cả 2 dạng).
  const lb = (o: unknown): string => (o && typeof o === "object" && !Array.isArray(o) ? valStr((o as Record<string, unknown>).summary || (o as Record<string, unknown>).title) : valStr(o));
  // Luật Handora: free ship chỉ từ $69 -> không đưa vào ưu đãi ACTIVE / headline trống mốc (cùng regex BANNED của copywriter).
  const FS = /free\s*ship/i, FS_OK = /free shipping (?:over|on orders over|for orders over) \$/i;
  const curOff = ((camp.offers || []) as unknown[]).filter((o) => !FS.test(lb(o)));
  const offersAll = Array.from(new Map([...((camp.offers_all || []) as unknown[]), ...curOff].map((o) => [lb(o), o] as const)).entries()).filter(([k]) => k && !FS.test(k));
  const heads = (camp.headlines && camp.headlines.length ? camp.headlines : camp.headline ? [camp.headline] : camp.headline_ideas || []).map(valStr).filter((h) => h && (!FS.test(h) || FS_OK.test(h)));
  const colName = camp.collection || (camp.collections || []).find((c) => c.handle === camp.collection_key)?.title || "";
  const src = camp.sources || {};
  const [add, setAdd] = useState("");
  const toggle = (k: string, o: unknown) => { setCamp({ offers: (curOff.some((x) => lb(x) === k) ? curOff.filter((x) => lb(x) !== k) : [...curOff, o]) as string[] }); };
  const fld = (l: string, s: string, body: React.ReactNode) => (
    <div className="as-fld"><div className="as-fld__l">{l}</div><div className="as-fld__v">{body}<div className="as-fld__src"><span className="as-chip as-chip--src"><AsIcon n="link" size={12} />{s}</span></div></div></div>
  );
  const row = (v: string | undefined, k: keyof AsCampaign) => (
    <div className="as-fld__row"><input className="as-inp" value={valStr(v)} onChange={(e) => setCamp({ [k]: e.target.value })} onBlur={saveCamp} /><span className="as-ibtn" aria-hidden="true"><AsIcon n="edit" size={16} /></span></div>
  );
  return (
    <div>
      <div className="as-sech"><div><h2 className="as-h2">Thông tin chiến dịch</h2><p className="as-sub">AI điền sẵn từ dữ liệu thật. Mỗi trường có nguồn và có thể sửa.</p></div><span className="as-sp" /><button className="as-btn" disabled={busy} onClick={onRe}><AsIcon n="refresh" />Đọc lại web</button></div>
      <div className="as-card2">
        {fld("Trước mùa", src.season || "Lịch mùa Handora", row(camp.season, "season"))}
        {fld("Collection chính", src.collection || "Shopify collection", row(colName, "collection"))}
        {fld("Ưu đãi đang ACTIVE", src.offers || "Shopify discount · active", (
          <div className="as-chips">
            {offersAll.map(([k, o]) => <button key={k} type="button" className={`as-chip${curOff.some((x) => lb(x) === k) ? " as-on" : ""}`} onClick={() => toggle(k, o)}>{k}</button>)}
            <input className="as-inp" style={{ width: 160, height: 32 }} placeholder="+ Thêm ưu đãi" value={add} onChange={(e) => setAdd(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && add.trim()) { setCamp({ offers: [...curOff, add.trim()] as string[], offers_all: [...offersAll.map(([, o]) => o), add.trim()] as string[] }); setAdd(""); } }} />
          </div>
        ))}
        {fld("Key bắt buộc", "Quy tắc creative Handora", <div className="as-chips">{(camp.keys && camp.keys.length ? camp.keys : ["BUY 2 GET 1 FREE", "Free size exchange 30 days"]).map(valStr).map((k) => <span key={k} className="as-chip as-chip--ind"><AsIcon n="lock" size={13} />{k}</span>)}</div>)}
        {fld("Headline gợi ý", "Claude · từ ưu đãi + key", (
          <>
            {heads.map((h) => <button key={h} type="button" className={`as-hl${camp.headline === h ? " as-on" : ""}`} onClick={() => setCamp({ headline: h })}><span>{h}</span><span className="as-rd" /></button>)}
            <input className="as-inp" placeholder="Hoặc tự nhập headline" value={camp.headline || ""} onChange={(e) => setCamp({ headline: e.target.value })} onBlur={saveCamp} />
          </>
        ))}
        {fld("Yêu cầu riêng (prompt tự do)", "Ghi chú của bạn · gửi kèm cho máy", (
          <textarea className="as-inp as-ta" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} onBlur={saveCamp} placeholder="Ví dụ: nền kem ấm, chữ lớn hơn, giữ cảm giác tối giản, không dùng màu đỏ…" />
        ))}
      </div>
    </div>
  );
}

const LIVE_ST: Record<string, string> = { pending: "Chờ", gen: "Đang tạo ảnh", qa: "Đang QA", ready: "Xong", approved: "Đã duyệt", rejected: "Từ chối", redo: "Làm lại", failed: "Lỗi" };

export function Step5({ job, setJob, generating, hasProd }: { job: AsJob; setJob?(j: AsJob): void; generating: boolean; hasProd: boolean }) {
  const items = job.items || [];
  const pr = job.progress_json || {};
  const prods = job.products_json || [];
  const n = items.length || (hasProd ? prods.filter((p) => p.picked !== false).length : job.params_json?.n || 5);
  const done = items.filter((i) => ["ready", "approved", "rejected"].includes(i.status)).length;
  const logs = pr.log || [];
  const pct = pr.pct ?? (n ? Math.round((done / n) * 100) : 0);
  const [open, setOpen] = useState<number | null>(null);
  const [exp, setExp] = useState<Record<string, boolean>>({});
  const [pv, setPv] = useState<{ it: AsItem; i: number } | null>(null);
  const imgs = viewable(job);
  // 09/12: bản tự chỉnh NB3 có thể còn dựng sau khi GPT xong/lỗi -> tự đọc lại; job lỗi QA dừng ở bước này nên hiện luôn 2 bản ở đây
  const twinRun = items.some((i) => i.twin?.status === "running" || i.twin?.status === "queued");
  useEffect(() => {
    if (!twinRun || generating || !setJob) return;
    const t = setInterval(() => asApi.job(job.id).then(setJob).catch(() => undefined), 5000);
    return () => clearInterval(t);
  }, [twinRun, generating, job.id, setJob]);
  const patchIt = (n: AsItem) => setJob?.({ ...job, items: items.map((x) => (x.id === n.id ? { ...x, ...n } : x)) });
  const rows: { h: string; t: string; sku: string; img?: string | null; d: number; it?: AsItem }[] = items.length
    ? items.map((i) => { const p = prods.find((x) => x.handle === i.product_handle); return { h: i.id, t: p?.title || i.product_handle || `Creative ${i.idx + 1}`, sku: p?.sku || i.product_handle || "", img: p?.image, d: ITEM_DONE[i.status] ?? 0, it: i }; })
    : prods.filter((p) => p.picked !== false).map((p) => ({ h: p.handle, t: p.title, sku: p.sku || p.handle, img: p.image, d: 0 }));
  return (
    <div>
      <div className="as-sech"><div><h2 className="as-h2">Tạo creative</h2><p className="as-sub">Chạy song song 6 luồng GPT Image 2.6. Tách nền Canva dùng lại cache nếu SP đã có.</p></div></div>
      <div className="as-kp4">
        <Kp l="Creative" v={String(n)} s="1080×1350" />
        <Kp l="Thời gian ước tính" v={pr.eta_s ? eta(pr.eta_s).replace("còn ", "") : n ? `${Math.max(1, Math.round(n * 1.4))}–${Math.round(n * 1.8)} phút` : "—"} s="6 luồng song song" />
        <Kp l="Chi phí" v={pr.cost_usd || job.cost_usd ? usd(pr.cost_usd || job.cost_usd) : `~${usd(n * 0.42)}`} s={generating ? "Đã chi tới giờ" : "Ước tính"} />
        <Kp l="Cache tách nền" v={pr.cache != null ? `${pr.cache}/${n}` : "—"} g s="Không tốn Canva" />
      </div>
      <div className="as-card2 as-mt">
        <div className="as-gt as-head"><span>Creative · Sản phẩm</span>{STAGES.map((s) => <span key={s}>{s}</span>)}</div>
        {rows.length === 0 && <div className="as-empty">Không có SP — creative đồ hoạ sẽ được tạo theo khuôn.</div>}
        {rows.map((r) => (
          <div key={r.h} className="as-gt">
            <div className="as-rfc">
              {r.it?.image_path ? (
                <button type="button" className="as-gcr" title="Xem phóng to · tải ảnh" onClick={() => setOpen(Math.max(0, imgs.findIndex((x) => x.id === r.it!.id)))}>
                  <img src={asMedia(r.it.image_path)} alt={`Creative ${r.t}`} loading="lazy" />
                  {r.it.qa_score != null && <span className={`as-gcr__qa${r.it.qa_score >= 80 ? " as-hi" : ""}`}>QA {r.it.qa_score}</span>}
                </button>
              ) : (
                <span className="as-gcr as-gcr--sk">
                  {r.img ? <img src={asMedia(r.img)} alt="" className="as-gcr__ref" /> : null}
                  <span className="as-gcr__st">{generating && (r.it?.status === "gen" || r.it?.status === "qa") ? <span className="as-spin" /> : null}{r.it ? LIVE_ST[r.it.status] || r.it.status : "Chờ"}</span>
                </span>
              )}
              <span className="as-t"><b>{r.t}</b><span>{r.sku}</span>{r.it?.image_path ? <span>Bấm ảnh để xem · tải</span> : null}
                {r.it?.twin ? <span className={`as-twin__mini${r.it.twin.status === "failed" ? " as-bad" : ""}`}><AsIcon n="layers" size={12} />{r.it.twin.source === "opus" ? "Bản tự chỉnh (ghép lớp)" : "Bản tự chỉnh (NB3 lớp)"}: {r.it.twin.status === "done" ? "xong" : r.it.twin.status === "running" ? "đang dựng" : r.it.twin.status === "queued" ? "chờ runner" : `lỗi — ${r.it.twin.error || ""}`}</span> : null}
                {r.it && sortedParts(r.it).length > 0 && (
                  <button type="button" className="as-btn as-btn--sm as-gparts-b" aria-expanded={!!exp[r.h]} onClick={() => setExp((e) => ({ ...e, [r.h]: !e[r.h] }))}>
                    <AsIcon n="layers" />{exp[r.h] ? "Ẩn" : "Xem"} ảnh trung gian ({sortedParts(r.it).length})
                  </button>
                )}
              </span>
            </div>
            {STAGES.map((s, k) => {
              const c = k < r.d ? "as-done" : generating && k === r.d ? "as-run" : "";
              return <span key={s} className={`as-st ${c}`}>{c === "as-done" ? <AsIcon n="check" /> : c === "as-run" ? <AsIcon n="clock" /> : null}{c === "as-done" ? "Xong" : c === "as-run" ? "Đang chạy" : "Chờ"}</span>;
            })}
            {r.it && (r.it.image_path || r.it.twin) && (
              <div className="as-gtwin"><TwinPair it={r.it} job={job} onItem={patchIt} onOpen={() => setOpen(Math.max(0, imgs.findIndex((x) => x.id === r.it!.id)))} /></div>
            )}
            {r.it && exp[r.h] && sortedParts(r.it).length > 0 && (
              <div className="as-gparts">
                {sortedParts(r.it).map((p, k) => (
                  <button key={p.path} type="button" className="as-gpart" title={p.label || p.kind} onClick={() => setPv({ it: r.it!, i: k })}>
                    <img src={asMedia(p.path)} alt={p.label || p.kind} loading="lazy" />
                    <span>{k + 1}. {p.label || p.kind}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="as-mt">
        <div className="as-pbar"><i style={{ width: `${generating ? Math.max(pct, 3) : pct}%` }} /></div>
        <p className="as-sub">{generating ? `Đang tạo ảnh ${Math.min(done + 1, n)}/${n} · xong ${done}${pr.eta_s ? ` · ${eta(pr.eta_s)}` : ""}` : items.length ? `Đã tạo ${done}/${n}` : "Chưa bắt đầu · sẽ không tạo hay bật ads trên Meta"}</p>
      </div>
      {logs.length > 0 && (
        <div className="as-mt">
          <h3 className="as-h3">Nhật ký</h3>
          <ol className="as-log" aria-live="polite">{logs.slice(-8).map((l, k) => <li key={k}>{l}</li>)}</ol>
        </div>
      )}
      {open !== null && imgs.length > 0 && <ResultViewer job={job} items={imgs} index={Math.min(open, imgs.length - 1)} onClose={() => setOpen(null)} />}
      {pv && <PartViewer job={job} it={pv.it} index={pv.i} onClose={() => setPv(null)} />}
    </div>
  );
}

function ItemCard({ it, job, setJob, act, busy, sel, onSel, onOpen }: { it: AsItem; job: AsJob; setJob(j: AsJob): void; act: Act; busy: boolean; sel?: boolean; onSel?(v: boolean): void; onOpen?(): void }) {
  const [rej, setRej] = useState(false);
  const [reason, setReason] = useState("");
  const [er, setEr] = useState("");
  const patch = (n: AsItem) => setJob({ ...job, items: (job.items || []).map((x) => (x.id === n.id ? { ...x, ...n } : x)) });
  const sc = (it.qa_score ?? 0) >= 80;
  const st = it.status;
  return (
    <article className={`as-rc as-rc--twin${st === "approved" ? " as-ok" : st === "rejected" ? " as-no" : ""}${sel ? " as-rc--sel" : ""}`}>
      <TwinPair it={it} job={job} onItem={patch} onOpen={onOpen} gptChips={<>
        {it.image_path && onSel ? <label className="as-rc__sel" title="Chọn để tải"><input type="checkbox" checked={!!sel} onChange={(e) => onSel(e.target.checked)} /></label> : null}
        <span className={`as-cc__sc${sc ? " as-hi" : ""}`}>QA {it.qa_score ?? "—"}</span>
        {st === "approved" ? <span className="as-chip as-chip--ok"><AsIcon n="check" />Đã duyệt</span> : st === "rejected" ? <span className="as-chip as-chip--bad"><AsIcon n="x" />Từ chối</span> : st === "redo" ? <span className="as-chip as-chip--ind"><AsIcon n="refresh" />Làm lại</span> : st === "failed" ? <span className="as-chip as-chip--bad">Lỗi</span> : <span className="as-chip as-chip--warn">Chờ duyệt</span>}
      </>} />
      <div className="as-rc__b">
        <div className="as-qa">{(it.qa_json || []).map((q) => <div key={q.code} className={q.pass ? "as-p" : q.hard === false ? "as-s" : "as-f"} title={q.hard === false && !q.pass ? "Tiêu chí mềm: không chặn gửi" : undefined}><AsIcon n={q.pass ? "check" : q.hard === false ? "alert" : "x"} /><span className="as-qn">{q.name}</span>{!q.pass && q.why ? <span className="as-why">{q.why}</span> : null}</div>)}</div>
        {st === "rejected" && it.reason && <div className="as-reason"><AsIcon n="alert" size={14} /><span>Lý do: {it.reason}</span></div>}
        {rej && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <textarea className="as-inp as-ta" rows={2} placeholder="Lý do từ chối (bắt buộc)" value={reason} onChange={(e) => { setReason(e.target.value); setEr(""); }} />
            {er && <span className="as-reason">{er}</span>}
          </div>
        )}
        <div className="as-rc__act">
          {st === "rejected" ? (
            <button className="as-btn as-btn--blk" disabled={busy} onClick={async () => { await asApi.redo(it.id); await act("redo", {}, "Máy đang làm lại…"); }}><AsIcon n="undo" />Làm lại theo lý do</button>
          ) : st === "approved" ? (
            <button className="as-btn as-btn--blk" disabled><AsIcon n="check" />Đã duyệt</button>
          ) : rej ? (
            <>
              <button className="as-btn as-btn--bad" onClick={async () => { if (!reason.trim()) { setEr("Cần nhập lý do"); return; } patch(await asApi.decide(it.id, "reject", reason)); setRej(false); }}><AsIcon n="x" />Xác nhận</button>
              <button className="as-btn" onClick={() => setRej(false)}>Huỷ</button>
            </>
          ) : (
            <>
              <button className="as-btn as-btn--ok" disabled={st === "failed" || st === "redo"} onClick={async () => patch(await asApi.decide(it.id, "approve"))}><AsIcon n="check" />Duyệt</button>
              <button className="as-btn as-btn--bad" disabled={st === "redo"} onClick={() => setRej(true)}><AsIcon n="x" />Từ chối</button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

function OrigCard({ thumb, label }: { thumb: string; label: string }) {
  return (
    <article className="as-rc as-orig">
      <div className="as-rc__img">
        <img src={asMedia(thumb)} alt="Creative gốc" />
        <span className="as-chip as-chip--ind"><AsIcon n="image" />Ảnh gốc</span>
      </div>
      <div className="as-rc__b"><div className="as-sub" style={{ margin: 0 }}>{label} · chỉ để so sánh, không gửi chạy</div></div>
    </article>
  );
}

export function Step6({ job, setJob, act, busy }: { job: AsJob; setJob(j: AsJob): void; act: Act; busy: boolean }) {
  const items = job.items || [];
  const approved = items.filter((i) => i.status === "approved");
  const [copy, setCopy] = useState({ primary: "", headline: "", description: "" });
  const [sent, setSent] = useState(false);
  const imgs = viewable(job);
  const [selIds, setSelIds] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  const [dlMsg, setDlMsg] = useState("");
  const selected = imgs.filter((x) => selIds.has(x.id));
  const allSel = imgs.length > 0 && selected.length === imgs.length;
  const toggle = (id: string, v: boolean) => setSelIds((p) => { const n = new Set(p); if (v) n.add(id); else n.delete(id); return n; });
  const dlSel = async () => {
    setDlMsg(`Đang tải 0/${selected.length}…`);
    try { await downloadMany(job, selected, (d) => setDlMsg(`Đang tải ${d}/${selected.length}…`)); setDlMsg(`Đã tải ${selected.length} ảnh`); }
    catch (e: any) { setDlMsg(String(e?.message || e)); }
  };
  const first = approved[0] || items[0];
  useEffect(() => {
    const c = first?.copy_json;
    if (c) setCopy({ primary: c.primary || "", headline: c.headline || "", description: c.description || "" });
  }, [first?.id, JSON.stringify(first?.copy_json || null)]); // eslint-disable-line react-hooks/exhaustive-deps
  // 03/12: máy viết sẵn copy riêng từng creative; chỉ ghi đè cả bộ khi Owner thực sự sửa ô (tránh xoá biến thể khi chỉ blur)
  const saveCopy = async () => {
    const c0 = first?.copy_json || {};
    if ((c0.primary || "") === copy.primary && (c0.headline || "") === copy.headline && (c0.description || "") === copy.description) return;
    for (const it of approved.length ? approved : items) await asApi.patchItem(it.id, { copy_json: copy }).catch(() => undefined);
  };
  const redoing = items.some((i) => i.status === "redo" || i.twin?.status === "running" || i.twin?.status === "queued");
  useEffect(() => {
    if (!redoing) return;
    const t = setInterval(() => asApi.job(job.id).then(setJob).catch(() => undefined), 3000);
    return () => clearInterval(t);
  }, [redoing, job.id, setJob]);
  // Ảnh creative GỐC (mẫu ngoài / ad đối thủ / ad win) đặt cạnh creative mới để so sánh khi duyệt
  const pj = job.params_json || {};
  const origThumb: string | undefined = pj.thumb || pj.src?.thumb || undefined;
  const origLabel = job.source_key.startsWith("ext:") ? "Mẫu ngoài" : job.kind === "clone" ? `Đối thủ${pj.src?.brand ? ` · ${pj.src.brand}` : ""}` : "Ad win gốc";
  const qaOk = items.length > 0 && items.every((i) => (i.qa_score ?? 0) >= 80 || i.status === "approved");
  return (
    <div>
      <div className="as-sech">
        <div><h2 className="as-h2">Kết quả · {items.length} creative mới</h2><p className="as-sub">Mỗi creative có 2 bản cạnh nhau: <b>Bản đẹp (GPT)</b> và <b>Bản tự chỉnh (ghép lớp)</b> (Opus bóc lớp ảnh ref, tạo lại từng ảnh thành phần, chữ sửa được) — tải riêng từng bản. 1080×1350 · QA chấm bản GPT.</p></div><span className="as-sp" />
        <button className="as-btn as-btn--pri" disabled={busy || sent || approved.length === 0 || !qaOk} onClick={async () => { await saveCopy(); await act("notify", {}, "Đang gửi Owner…"); setSent(true); }}><AsIcon n="send" />{sent ? "Đã gửi Owner" : "Gửi Owner duyệt (Tele)"}</button>
      </div>
      {imgs.length > 0 && (
        <div className="as-selbar">
          <label className="as-jtoggle"><input type="checkbox" checked={allSel} onChange={(e) => setSelIds(e.target.checked ? new Set(imgs.map((x) => x.id)) : new Set())} />Chọn tất cả ({imgs.length})</label>
          <span className="as-sub" style={{ margin: 0 }}>{selected.length ? `Đã chọn ${selected.length}` : "Bấm ảnh để xem phóng to"}</span>
          <span className="as-sp" />
          {dlMsg && <span className="as-sub" style={{ margin: 0 }}>{dlMsg}</span>}
          <button type="button" className="as-btn" disabled={!selected.length} onClick={dlSel}><AsIcon n="download" />Tải ảnh đã chọn{selected.length ? ` (${selected.length})` : ""}</button>
        </div>
      )}
      <div className="as-rgrid">{origThumb && <OrigCard thumb={origThumb} label={origLabel} />}{items.map((it) => <ItemCard key={it.id} it={it} job={job} setJob={setJob} act={act} busy={busy} sel={selIds.has(it.id)} onSel={(v) => toggle(it.id, v)} onOpen={() => setOpen(Math.max(0, imgs.findIndex((x) => x.id === it.id)))} />)}</div>
      {open !== null && imgs.length > 0 && <ResultViewer job={job} items={imgs} index={open} onClose={() => setOpen(null)} />}
      {items.length === 0 && <div className="as-empty">Chưa có creative.</div>}
      <div className="as-sech as-mt">
        <div><h2 className="as-h2">Ads copy · máy viết sẵn</h2><p className="as-sub">Mỗi creative có bản copy riêng theo SP; sửa ô dưới đây sẽ áp cho cả bộ. Không tạo/bật ads trên Meta.</p></div><span className="as-sp" />
        <button className="as-btn" disabled={busy} onClick={() => act("copy", {}, "Máy đang viết copy…")}><AsIcon n="sparkle" />Viết lại copy</button>
      </div>
      <div className="as-card2" style={{ padding: 16 }}>
        <div className="as-cp3">
          <label className="as-w2">Primary text<textarea className="as-inp as-ta" rows={3} value={copy.primary} onChange={(e) => setCopy({ ...copy, primary: e.target.value })} onBlur={saveCopy} /></label>
          <label>Headline<input className="as-inp" value={copy.headline} onChange={(e) => setCopy({ ...copy, headline: e.target.value })} onBlur={saveCopy} /></label>
          <label>Description<input className="as-inp" value={copy.description} onChange={(e) => setCopy({ ...copy, description: e.target.value })} onBlur={saveCopy} /></label>
        </div>
        <div className="as-note as-info as-mt"><AsIcon n="shield" size={16} /><span>Handora chỉ <b>tạo creative và copy</b>. Việc đăng/bật ad trên Meta do Owner tự làm.</span></div>
      </div>
    </div>
  );
}
