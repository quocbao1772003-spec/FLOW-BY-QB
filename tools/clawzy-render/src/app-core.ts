/**
 * Clawzy headless renderer — dùng CHÍNH engine + bộ vẽ của app Nail Studio (Clawzy):
 * StudioDocument (schema zod), reducers, catalog gel, French/Dots/Ombré/Pattern, paintLayout.
 * Mọi tham số đi qua đúng giới hạn UI người dùng thật (thanh trượt French theo % kiểu, dots 1–4 mm,
 * màu chỉ lấy từ catalog gel, ombré khoá cùng nhóm finish với nền, dots chỉ Cream/Matte, pattern vector).
 */
import { Skia } from '@shopify/react-native-skia';
import {
  addDecor,
  applyBase,
  applyDots,
  applyFrench,
  applyOmbre,
  baseFromGel,
  createDocument,
  frameFor,
  validate,
  type Base,
  type DecorInput,
  type Fill,
  type StudioDocument,
} from '@/engine/document';
import { FRENCH_STYLE_BOUNDS, FRENCH_STYLES } from '@/engine/french';
import { OMBRE_STYLES } from '@/engine/document';
import { PATTERNS, isPatternId, patternDef } from '@/engine/pattern';
import { NAIL_KEYS, SHAPE_IDS, LENGTH_IDS, type NailKey } from '@/engine/shape/ids';
import { layoutForDocument } from '@/render/geometry';
import { paintLayout } from '@/render/paintNail';
import { nearestGelInGroup } from '@/features/studio/ombreFinishLock';
import { finishGroupOf, BASE_GEL_GROUPS } from '@/features/studio/studioSelectors';
import { withPatternBase } from '@/features/studio/patternSync';
import { patternCoverMm, PATTERN_MIN_OF_COVER } from '@/features/studio/panels/gestureMath';
import { GELS } from '@nailstudio/nail-finish';
import { buildDecor, buildStickers, charmSizeLadder, charmSku } from '@/engine/catalog';

/** Charm 3D vẽ procedural của app (đá, ngọc trai, bi, sao, nơ, hoa) — không cần ảnh. */
const CHARMS = buildDecor().map((d: any) => d.id as string);
/** Sticker 2D vector của app (sao, tim, nơ, hoa...). */
const STICKERS = buildStickers().map((d: any) => d.id as string);
const STICKER_MM = { min: 3, max: 8 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
const HEX = /^#[0-9a-fA-F]{6}$/;
const hexOf = (h: unknown, d = '#FFFFFF') => (typeof h === 'string' && HEX.test(h.trim()) ? h.trim().toUpperCase() : d);

/* ---- giới hạn UI (sao từ ArtPanel / studioStore / dotsRules của app) ---- */
const FRENCH_DEPTH_MM = { min: 0.5, max: 20 };
const DOT_TIP_MM = { min: 1, max: 4 };
const DOTS_GROUPS = ['cream', 'matte'];
const VECTOR_PATTERNS = PATTERNS.filter((p: any) => !p.raster && (p.slots?.length ?? 0) > 0);

function frenchDepthMm(lengthMm: number, style: string, pct: number): number {
  const b = (FRENCH_STYLE_BOUNDS as any)[style];
  const len = Math.max(1, lengthMm);
  const min = Math.min(FRENCH_DEPTH_MM.max, Math.max(FRENCH_DEPTH_MM.min, len * b.minH));
  const max = Math.max(min + 0.05, Math.min(FRENCH_DEPTH_MM.max, len * b.maxH));
  return min + (clamp(pct, 0, 100) / 100) * (max - min);
}
function frenchCurve(style: string, pct: number): number {
  const b = (FRENCH_STYLE_BOUNDS as any)[style];
  return b.minCurve + (clamp(pct, 0, 100) / 100) * (b.maxCurve - b.minCurve);
}

/** Gel gần màu nhất trong nhóm finish (đúng hàm app dùng cho ombré/dots). */
function gelFill(hex: string, group: string): Fill {
  const g = (BASE_GEL_GROUPS as readonly string[]).includes(group) ? group : 'cream';
  const gel = nearestGelInGroup(hexOf(hex), `group:${g}`) ?? nearestGelInGroup(hexOf(hex), 'group:cream');
  const base = gel ? baseFromGel(gel.id) : null;
  return (base && base.kind === 'gel' ? base : { kind: 'color', hex: hexOf(hex) }) as Fill;
}
const groupOfBase = (b: Base): string => (b.kind === 'gel' ? finishGroupOf(b.finish).key.slice(6) : 'cream');

export interface Applied { key: NailKey; notes: string[] }

/** spec (JSON Claude điền) -> StudioDocument hợp lệ của app. Trả kèm ghi chú những gì bị kẹp/đổi. */
export function buildDocument(spec: any): { doc: StudioDocument; notes: string[] } {
  const notes: string[] = [];
  const shape = (SHAPE_IDS as readonly string[]).includes(spec.shape) ? spec.shape : 'almond';
  const length = (LENGTH_IDS as readonly string[]).includes(spec.length) ? spec.length : 'medium';
  const size = ['XS', 'S', 'M', 'L'].includes(spec.size) ? spec.size : 'M';
  let doc = createDocument({ id: String(spec.id || 'flowboard'), name: String(spec.name || ''), mode: 'set10', shape, length, size, appVersion: 'flowboard', createdAt: new Date().toISOString() } as any);
  const rows: any[] = [...(spec.top || []).slice(0, 5), ...(spec.bottom || []).slice(0, 5)];
  const keys = NAIL_KEYS as readonly NailKey[];
  let patSeq = 0;
  rows.forEach((n: any, i: number) => {
    if (!n || i >= keys.length) return;
    const k = keys[i];
    const frame = frameFor(shape, length, size, k);
    const tag = `#${i + 1}`;
    // nền: luôn là gel trong catalog
    const bg = String(n.base?.group || 'cream');
    const base = gelFill(n.base?.hex, bg) as Base;
    doc = applyBase(doc, [k], base);
    const baseGroup = groupOfBase(base);
    // French: kiểu + % độ sâu/độ cong + góc -45..45 như thanh trượt
    if (n.french) {
      const style = (FRENCH_STYLES as readonly string[]).includes(n.french.style) ? n.french.style : 'classic';
      if (style !== n.french.style) notes.push(`${tag} french style -> ${style}`);
      const depthMm = frenchDepthMm(frame.lengthMm, style, n.french.depth ?? 50);
      const angle = clamp(n.french.angle ?? 0, -45, 45);
      doc = applyFrench(doc, [k], {
        style,
        depthMm: Math.round(depthMm * 100) / 100,
        slant: (angle / 45) * 30,
        curve: frenchCurve(style, n.french.curve ?? 50),
        fill: gelFill(n.french.hex, String(n.french.group || 'cream')),
      } as any);
    }
    // Ombré: nhóm finish khoá theo nền (ombreFinishLock)
    if (n.ombre) {
      const style = (OMBRE_STYLES as readonly string[]).includes(n.ombre.style) ? n.ombre.style : 'tipFade';
      doc = applyOmbre(doc, [k], {
        style,
        position: clamp(n.ombre.position ?? 0.5, 0.1, 0.9),
        blend: clamp(n.ombre.blend ?? 0.6, 0.1, 1),
        fill: gelFill(n.ombre.hex, baseGroup),
      } as any);
    }
    // Dots: đầu chấm 1–4 mm, mật độ 1–10, vùng tip chỉ khi có French, sơn Cream/Matte
    if (n.dots) {
      const hasFrench = doc.nails[k].french !== null;
      let zone = ['all', 'tip', 'body'].includes(n.dots.zone) ? n.dots.zone : 'all';
      if (zone !== 'all' && !hasFrench) { zone = 'all'; notes.push(`${tag} dots zone -> all (không có French)`); }
      const g = DOTS_GROUPS.includes(n.dots.group) ? n.dots.group : 'cream';
      doc = applyDots(doc, [k], {
        tipMm: Math.round(clamp(n.dots.size ?? 1.5, DOT_TIP_MM.min, DOT_TIP_MM.max) * 10) / 10,
        density: Math.round(clamp(n.dots.density ?? 5, 1, 10)),
        offset: 0,
        fill: gelFill(n.dots.hex, g),
        pattern: n.dots.grid ? 'grid' : 'stagger',
        zone,
      } as any);
    }
    // Pattern: chỉ pattern vector của thư viện, phủ cả móng như nút Pattern của app
    if (n.pattern) {
      const id = String(n.pattern.id || '');
      const def: any = isPatternId(id) ? patternDef(id) : undefined;
      if (!def || def.raster) notes.push(`${tag} pattern ${id} không có -> bỏ`);
      else {
        const wMm = patternCoverMm(frame.widthMm);
        // thiếu màu cho slot nào thì dùng lại màu cuối đã cho (không để lộ màu mặc định tối của pattern)
        const given = (Array.isArray(n.pattern.colors) ? n.pattern.colors : []).filter((c: any) => HEX.test(String(c).trim()));
        const colors = given.length
          ? def.slots.map((_: any, j: number) => hexOf(given[Math.min(j, given.length - 1)]))
          : [];
        const scope = n.pattern.scope === 'french' && doc.nails[k].french ? 'french' : 'all';
        const item: DecorInput = {
          id: `pat${++patSeq}`, kind: 'sticker2d', assetId: id, xMm: 0, yMm: Math.round(frame.lengthMm * 0.5 * 10) / 10,
          rot: clamp(n.pattern.rot ?? 0, -180, 180), flipX: false, flipY: false, wMm, hMm: wMm, scalable: true,
          minMm: Math.max(3, Math.round(wMm * PATTERN_MIN_OF_COVER * 10) / 10), bgOff: true,
          ...(colors.length ? { layerColors: colors } : {}), ...(scope === 'french' ? { scope } : {}),
        } as any;
        doc = withPatternBase(addDecor(doc, [k], item), [k]);
      }
    }
    // Charm 3D: đúng SKU theo thang size của app, tối đa 3 / móng
    const pos = (p: any) => ({
      xMm: Math.round(clamp(Number(p.x ?? 0), -1, 1) * frame.widthMm * 0.38 * 10) / 10,
      yMm: Math.round(clamp(Number(p.y ?? 0.5), 0.08, 0.92) * frame.lengthMm * 10) / 10,
    });
    let dz = 0;
    for (const c of (Array.isArray(n.charms) ? n.charms : []).slice(0, 3)) {
      if (!CHARMS.includes(c?.id)) { notes.push(`${tag} charm ${c?.id} không có -> bỏ`); continue; }
      const ladder = charmSizeLadder(c.id);
      const s = ladder[Math.min(ladder.length - 1, c.size === 'l' ? ladder.length - 1 : c.size === 'm' ? Math.floor(ladder.length / 2) : 0)];
      doc = addDecor(doc, [k], {
        id: `ch${i}-${++dz}`, kind: 'decor3d', assetId: c.id, ...pos(c), rot: 0, flipX: false, flipY: false,
        sku: charmSku(c.id, s), sizeMm: { w: s.w, h: s.h, thickness: s.thickness }, scalable: false,
      } as any);
    }
    // Sticker 2D: 3–8 mm, không quá 60% bề ngang móng như app, tối đa 2 / móng
    for (const st of (Array.isArray(n.stickers) ? n.stickers : []).slice(0, 2)) {
      if (!STICKERS.includes(st?.id)) { notes.push(`${tag} sticker ${st?.id} không có -> bỏ`); continue; }
      const wMm = Math.round(Math.min(clamp(Number(st.mm ?? 6), STICKER_MM.min, STICKER_MM.max), frame.widthMm * 0.6) * 10) / 10;
      doc = addDecor(doc, [k], {
        id: `st${i}-${++dz}`, kind: 'sticker2d', assetId: st.id, ...pos(st), rot: clamp(Number(st.rot ?? 0), -180, 180),
        flipX: false, flipY: false, wMm, hMm: wMm, scalable: true, minMm: 3,
        ...(st.colorize && HEX.test(String(st.colorize)) ? { colorize: hexOf(st.colorize) } : {}),
      } as any);
    }
  });
  return { doc: validate(doc), notes };
}

export function render(doc: StudioDocument, size: number): Uint8Array {
  const layout = layoutForDocument({ doc, width: size, height: size, mode: 'set10', margin: Math.round(size * 0.07) } as any);
  const surf = Skia.Surface.Make(size, size)!;
  const c = surf.getCanvas();
  c.clear(Skia.Color('#FFFFFF'));
  paintLayout(c, doc, layout, { shadow: 0 });
  surf.flush();
  return surf.makeImageSnapshot().encodeToBytes();
}

/** Danh mục lựa chọn hợp lệ (để đưa vào prompt cho Claude). */
export function catalog(): any {
  return {
    shapes: SHAPE_IDS, lengths: LENGTH_IDS, groups: BASE_GEL_GROUPS,
    french: Object.fromEntries((FRENCH_STYLES as readonly string[]).map((s) => [s, (FRENCH_STYLE_BOUNDS as any)[s]])),
    ombre: OMBRE_STYLES, dots: { sizeMm: DOT_TIP_MM, density: [1, 10], zones: ['all', 'tip', 'body'], groups: DOTS_GROUPS },
    patterns: VECTOR_PATTERNS.map((p: any) => ({ id: p.id, group: p.group, slots: p.slots.length })),
    charms: CHARMS, stickers: STICKERS,
    gels: GELS.length,
  };
}
