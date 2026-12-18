import { useEffect } from "react";
import { IconClose } from "../../canvas/icons";
import { DASH_SRC } from "./DashViews";
import { fmtDay, mlMedia, modelLabel, occLabel, offerLabel, type MlDetail } from "./api";

export function MailLightbox({ d, onClose, onFilter, usedBy }: { d: MlDetail | null; onClose(): void; onFilter(f: "template" | "occasion" | "offer_type", v: string): void; usedBy?: { template: string; mails: { id: string; name: string; rpr: number | null }[] } | null }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="ml-lb" role="dialog" aria-modal="true" onClick={onClose}>
      <button type="button" className="ml-lb__x" aria-label="Đóng" onClick={onClose}><IconClose size={16} /></button>
      <div className="ml-lb__in" onClick={(e) => e.stopPropagation()}>
        {!d ? (
          <p className="ml-lb__note">Đang tải…</p>
        ) : (
          <>
            <div className="ml-lb__img" tabIndex={0} aria-label="Ảnh toàn mail, cuộn dọc">
              {d.shot ? (
                <img src={mlMedia(d.shot)} alt={d.subject || ""} width={d.shot_w || undefined} height={d.shot_h || undefined} />
              ) : d.html ? (
                <iframe title="Mail" src={mlMedia(d.html)} sandbox="" />
              ) : d.thumb ? (
                <img src={mlMedia(d.thumb)} alt={d.subject || ""} />
              ) : (
                <p className="ml-lb__note">Chưa có ảnh chụp mail này.</p>
              )}
            </div>
            <div className="ml-lb__side">
              <h2 className="ml-lb__h">{d.subject || "(không tiêu đề)"}</h2>
              {d.preheader && <p className="ml-lb__pre">{d.preheader}</p>}
              <dl className="ml-kv">
                <dt>Gửi lúc</dt><dd>{fmtDay(d.sent_date, d.dow)}{d.hour_et != null ? ` · ${String(d.hour_et).padStart(2, "0")}h ET` : ""}</dd>
                <dt>Thương hiệu</dt><dd>{d.brand_name || d.brand}</dd>
                <dt>Khuôn</dt><dd>{d.template ? <button type="button" className="ml-lk" onClick={() => onFilter("template", d.template!)}>{d.template_vi || d.template}</button> : <span className="ml-dim">Chưa gắn</span>}</dd>
                <dt>Dịp</dt><dd>{d.occasion ? <button type="button" className="ml-lk" onClick={() => onFilter("occasion", d.occasion!)}>{occLabel(d.occasion)}</button> : <span className="ml-dim">Chưa gắn</span>}</dd>
                <dt>Ưu đãi</dt>
                <dd>
                  {d.offer_type ? <button type="button" className="ml-lk" onClick={() => onFilter("offer_type", d.offer_type!)}>{offerLabel(d.offer_type)}</button> : <span className="ml-dim">Chưa gắn</span>}
                  {d.offer_value ? <b> {d.offer_value}</b> : null}
                </dd>
                <dt>Hero</dt><dd>{d.hero || <span className="ml-dim">—</span>}</dd>
                <dt>Người mẫu</dt><dd>{d.has_model == null ? <span className="ml-dim">Chưa gắn</span> : modelLabel(String(d.has_model))}</dd>
                <dt>Số CTA</dt><dd>{d.cta_count ?? <span className="ml-dim">—</span>}</dd>
              </dl>
              {usedBy && (
                <div className="ml-blk ml-used">
                  <div className="ml-blk__h">Đã dùng cho mail Handora</div>
                  <p className="ml-notes">Khuôn “{usedBy.template}”: {usedBy.mails.slice(0, 3).map((m) => `${m.name}${m.rpr != null ? ` (RPR $${m.rpr.toFixed(2)})` : " (RPR chờ đồng bộ)"}`).join(" · ")}{usedBy.mails.length > 3 ? ` · +${usedBy.mails.length - 3} mail nữa` : ""}</p>
                  <p className="ml-dim ml-small">{DASH_SRC} · xếp RPR cao trước</p>
                </div>
              )}
              {d.sections.length > 0 && (
                <div className="ml-blk">
                  <div className="ml-blk__h">Các khối</div>
                  <ol className="ml-secs">{d.sections.map((s, i) => <li key={i}>{s}</li>)}</ol>
                </div>
              )}
              {d.palette.length > 0 && (
                <div className="ml-blk">
                  <div className="ml-blk__h">Bảng màu</div>
                  <div className="ml-pal">{d.palette.map((c, i) => <span key={i} className="ml-sw" title={c}><i style={{ background: c }} /><em>{c}</em></span>)}</div>
                </div>
              )}
              {d.notes_vi && (
                <div className="ml-blk">
                  <div className="ml-blk__h">Ghi chú</div>
                  <p className="ml-notes">{d.notes_vi}</p>
                </div>
              )}
              <div className="ml-acts">
                {d.html && <a className="dl-btn" href={mlMedia(d.html)} target="_blank" rel="noreferrer">Mở HTML</a>}
                <a className="dl-btn" href={d.permalink} target="_blank" rel="noreferrer">Mở trên Milled</a>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
