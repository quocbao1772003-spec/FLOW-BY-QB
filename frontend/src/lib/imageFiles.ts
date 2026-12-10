// Owner 10/12: mọi ô thả ảnh nhận đủ định dạng thường gặp (HEIC/HEIF iPhone,
// AVIF, GIF, BMP, TIFF, JFIF, SVG, đuôi viết hoa, ảnh dán clipboard).
// Server (/api/upload*, services/image_normalize.py) tự chuyển sang JPG/PNG.

/** Giá trị `accept` cho <input type="file">: image/* + đuôi mà Windows/Chrome
 *  không tự map vào image/* (HEIC, AVIF, JFIF...). */
export const IMAGE_ACCEPT =
  "image/*,.heic,.heif,.avif,.gif,.bmp,.dib,.tif,.tiff,.jfif,.pjpeg,.svg,.webp,.jpg,.jpeg,.png";

const IMAGE_EXT = /\.(jpe?g|jfif|pjpeg|png|webp|gif|bmp|dib|tiff?|heic|heif|avif|svg)$/i;

/** HEIC trên Windows thường có File.type rỗng → xét cả đuôi (không phân biệt hoa thường). */
export function isImageFile(f: File | null | undefined): f is File {
  if (!f) return false;
  return (f.type || "").toLowerCase().startsWith("image/") || IMAGE_EXT.test(f.name || "");
}

export function imageFiles(list: FileList | File[] | null | undefined): File[] {
  return Array.from(list || []).filter(isImageFile);
}

/** Ảnh dán từ clipboard (Ctrl+V ảnh chụp màn hình / copy từ web). */
export function clipboardImages(data: DataTransfer | null | undefined): File[] {
  const out: File[] = [];
  for (const it of Array.from(data?.items || [])) {
    if (it.kind !== "file") continue;
    const f = it.getAsFile();
    if (f && (it.type.startsWith("image/") || isImageFile(f))) {
      // Ảnh dán thường tên "image.png" trùng nhau → đặt tên có thời gian.
      out.push(f.name && f.name !== "image.png" ? f : new File([f], `paste-${Date.now()}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }));
    }
  }
  return out;
}

/** Trình duyệt hiển thị trực tiếp được không (Chrome không xem được HEIC/HEIF/TIFF). */
export function browserCanPreview(f: File): boolean {
  const t = (f.type || "").toLowerCase();
  if (/heic|heif|tiff/.test(t)) return false;
  if (/\.(heic|heif|tiff?)$/i.test(f.name || "")) return false;
  return true;
}
