import { invoke } from "@tauri-apps/api/core";

export type CubeLut = {
  size: number;
  /** Valores RGB 0–1 con el rojo como eje más rápido, igual que en el .cube. */
  data: Float32Array;
  scale: [number, number, number];
};

/** Lee un .cube 3D con las mismas reglas que el filtro lut3d de FFmpeg. */
export function parseCubeLut(text: string): CubeLut {
  let size = 0;
  let data: Float32Array | null = null;
  let offset = 0;
  const min = [0, 0, 0];
  const max = [1, 1, 1];
  for (const rawLine of text.split(/\r\n|\n|\r/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts[0] === "LUT_3D_SIZE") {
      size = Number(parts[1]);
      if (!Number.isInteger(size) || size < 2 || size > 256) {
        throw new Error("El tamaño de la LUT no es válido.");
      }
      data = new Float32Array(size * size * size * 3);
      continue;
    }
    if (parts[0] === "LUT_1D_SIZE") {
      throw new Error("Es una LUT 1D; solo se admiten LUT 3D.");
    }
    if (parts[0] === "DOMAIN_MIN" || parts[0] === "DOMAIN_MAX") {
      const target = parts[0] === "DOMAIN_MIN" ? min : max;
      for (let channel = 0; channel < 3; channel += 1) {
        target[channel] = Number(parts[channel + 1]);
      }
      continue;
    }
    if (!data || !/^[-+.\d]/.test(parts[0])) {
      continue;
    }
    if (parts.length < 3 || offset + 3 > data.length) {
      throw new Error("El contenido de la LUT no coincide con su tamaño.");
    }
    for (let channel = 0; channel < 3; channel += 1) {
      const value = Number(parts[channel]);
      if (!Number.isFinite(value)) {
        throw new Error("La LUT contiene valores no válidos.");
      }
      data[offset + channel] = value;
    }
    offset += 3;
  }
  if (!data) {
    throw new Error("El archivo no contiene una LUT 3D.");
  }
  if (offset !== data.length) {
    throw new Error("La LUT está incompleta.");
  }
  const scaleFor = (channel: number) => {
    const value = 1 / (max[channel] - min[channel]);
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
  };
  return { size, data, scale: [scaleFor(0), scaleFor(1), scaleFor(2)] };
}

/** Aplica la LUT (interpolación tetraédrica) mezclada con el original. */
export function applyLutToPixels(
  pixels: Uint8ClampedArray,
  lut: CubeLut,
  intensity: number,
): void {
  const { size, data, scale } = lut;
  const last = size - 1;
  const axis = (channel: number) => {
    const base = new Int32Array(256);
    const fraction = new Float32Array(256);
    for (let value = 0; value < 256; value += 1) {
      const position = (value / 255) * scale[channel] * last;
      const index = Math.min(last - 1, Math.floor(position));
      base[value] = index;
      fraction[value] = position - index;
    }
    return { base, fraction };
  };
  const red = axis(0);
  const green = axis(1);
  const blue = axis(2);
  const stepR = 3;
  const stepG = size * 3;
  const stepB = size * size * 3;
  const keep = 1 - intensity;
  const gain = intensity * 255;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] === 0) {
      continue;
    }
    const r = pixels[index];
    const g = pixels[index + 1];
    const b = pixels[index + 2];
    const fr = red.fraction[r];
    const fg = green.fraction[g];
    const fb = blue.fraction[b];
    const c000 = red.base[r] * stepR + green.base[g] * stepG + blue.base[b] * stepB;
    const c111 = c000 + stepR + stepG + stepB;
    // Los tres ejes se recorren de mayor a menor fracción.
    let high: number;
    let mid: number;
    let low: number;
    let first: number;
    let second: number;
    if (fr > fg) {
      if (fg > fb) {
        high = fr; mid = fg; low = fb;
        first = c000 + stepR; second = first + stepG;
      } else if (fr > fb) {
        high = fr; mid = fb; low = fg;
        first = c000 + stepR; second = first + stepB;
      } else {
        high = fb; mid = fr; low = fg;
        first = c000 + stepB; second = first + stepR;
      }
    } else if (fb > fg) {
      high = fb; mid = fg; low = fr;
      first = c000 + stepB; second = first + stepG;
    } else if (fb > fr) {
      high = fg; mid = fb; low = fr;
      first = c000 + stepG; second = first + stepB;
    } else {
      high = fg; mid = fr; low = fb;
      first = c000 + stepG; second = first + stepR;
    }
    const w0 = 1 - high;
    const w1 = high - mid;
    const w2 = mid - low;
    for (let channel = 0; channel < 3; channel += 1) {
      const value =
        w0 * data[c000 + channel] +
        w1 * data[first + channel] +
        w2 * data[second + channel] +
        low * data[c111 + channel];
      pixels[index + channel] = pixels[index + channel] * keep + value * gain;
    }
  }
}

const pending = new Map<string, Promise<CubeLut>>();
const ready = new Map<string, CubeLut>();

/** Carga la LUT una sola vez; si falla, se podrá reintentar. */
export function loadLut(path: string): Promise<CubeLut> {
  const existing = pending.get(path);
  if (existing) {
    return existing;
  }
  const request = invoke<string>("load_lut", { path })
    .then((text) => {
      const lut = parseCubeLut(text);
      ready.set(path, lut);
      return lut;
    })
    .catch((error) => {
      pending.delete(path);
      throw error;
    });
  pending.set(path, request);
  return request;
}

export function loadedLut(path: string | null | undefined): CubeLut | null {
  return path ? (ready.get(path) ?? null) : null;
}
