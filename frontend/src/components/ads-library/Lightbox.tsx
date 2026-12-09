import { useEffect } from "react";
import { IconClose } from "../../canvas/icons";
import { alMedia, type AlDetail } from "./api";
import { EditLayersButton } from "../layer-editor/LayerEditor";

export function Lightbox({ d, onClose }: { d: AlDetail; onClose(): void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const vid = d.kind === "video";
  const img = d.file && !vid ? d.file : d.thumb;
  return (
    <div className="al-lb" role="dialog" aria-modal="true" onClick={onClose}>
      <button type="button" className="al-lb__x" aria-label="Đóng" onClick={onClose}><IconClose size={16} /></button>
      {img && !vid && <div className="al-lb__edit" onClick={(e) => e.stopPropagation()}><EditLayersButton src={alMedia(img)} title={d.concept_name || ""} /></div>}
      <div className="al-lb__in" onClick={(e) => e.stopPropagation()}>
        {vid && d.file ? (
          <video src={alMedia(d.file)} poster={d.thumb ? alMedia(d.thumb) : undefined} controls autoPlay playsInline />
        ) : (
          <>
            {vid && <p className="al-lb__note">Chưa tải video — đang xem ảnh thumbnail.</p>}
            {img ? <img src={alMedia(img)} alt="" /> : <p className="al-lb__note">Không có ảnh.</p>}
          </>
        )}
      </div>
    </div>
  );
}
