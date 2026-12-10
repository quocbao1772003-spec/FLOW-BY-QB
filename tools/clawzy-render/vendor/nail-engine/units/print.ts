/** Print helpers: sticker / decal export is 1:1 at 600 dpi (PHYSICAL-SCALE.md section 4). */

export const MM_PER_INCH = 25.4;
export const PRINT_DPI = 600;

export const mmToPx = (mm: number, dpi: number = PRINT_DPI): number => (mm / MM_PER_INCH) * dpi;
export const pxToMm = (px: number, dpi: number = PRINT_DPI): number => (px / dpi) * MM_PER_INCH;

/** Effective resolution of an image of `srcPx` pixels printed `mm` wide. */
export const effectiveDpi = (srcPx: number, mm: number): number => (mm > 0 ? srcPx / (mm / MM_PER_INCH) : Infinity);

/** Largest width (mm) an image of `srcPx` pixels can be printed at without dropping below `dpi`. */
export const maxPrintMm = (srcPx: number, dpi: number = PRINT_DPI): number => pxToMm(srcPx, dpi);

export interface DpiCheck {
  dpi: number;
  ok: boolean;
  /** widest print size that still meets the required dpi */
  maxMm: number;
}

/** DPI check of a sticker source image at its chosen width. */
export function checkStickerDpi(srcPx: number, widthMm: number, required: number = PRINT_DPI): DpiCheck {
  const dpi = effectiveDpi(srcPx, widthMm);
  return { dpi, ok: dpi >= required - 1e-6, maxMm: maxPrintMm(srcPx, required) };
}
