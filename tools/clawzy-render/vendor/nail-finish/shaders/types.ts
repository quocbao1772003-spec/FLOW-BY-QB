export type UniformType = 'float' | 'float2' | 'float4';

export interface UniformDef {
  name: string;
  type: UniformType;
  /** default value, flat array (float=1, float2=2, float4=4 numbers) */
  default: number | number[];
  min?: number;
  max?: number;
  doc?: string;
}

export interface ShaderDef {
  id: string;
  /** SkSL source for Skia RuntimeEffect (`half4 main(float2 p)`). */
  sksl: string;
  /** Uniforms in declaration order (order matters for packing). */
  uniforms: UniformDef[];
}

const WIDTH: Record<UniformType, number> = { float: 1, float2: 2, float4: 4 };

/** Flatten uniform values (by name) into the array order expected by RuntimeEffect. */
export function packUniforms(def: ShaderDef, values: Record<string, number | number[]> = {}): number[] {
  const out: number[] = [];
  for (const u of def.uniforms) {
    const v = values[u.name] ?? u.default;
    const dflt = Array.isArray(u.default) ? u.default : [u.default];
    const arr = Array.isArray(v) ? v : [v];
    for (let i = 0; i < WIDTH[u.type]; i++) out.push(arr[i] ?? dflt[i] ?? 0);
  }
  return out;
}

/** Object of default values keyed by uniform name. */
export function defaultsOf(def: ShaderDef): Record<string, number[]> {
  const o: Record<string, number[]> = {};
  for (const u of def.uniforms) o[u.name] = Array.isArray(u.default) ? [...u.default] : [u.default];
  return o;
}

/** Convert '#RRGGBB' to [r,g,b,a] in 0..1. */
export function hexToRgba(hex: string, alpha = 1): [number, number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, alpha];
}
