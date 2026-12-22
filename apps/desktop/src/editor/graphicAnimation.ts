import type {
  EditorGraphic,
  EditorGraphicAnimation,
  EditorGraphicAnimationPreset,
  EditorGraphicEasing,
  EditorGraphicKeyframe,
  EditorGraphicTransform,
} from "./types";

export const GRAPHIC_PRESET_OPTIONS: Array<{
  preset: EditorGraphicAnimationPreset;
  label: string;
  hint: string;
  loop: boolean;
  durationSec: number;
}> = [
  { preset: "pop", label: "Pop", hint: "Aparece creciendo con rebote", loop: false, durationSec: 0.7 },
  { preset: "bounce", label: "Rebote", hint: "Cae y rebota al entrar", loop: false, durationSec: 0.9 },
  { preset: "pulse", label: "Latido", hint: "Crece y encoge suavemente", loop: true, durationSec: 1.1 },
  { preset: "wiggle", label: "Vibrar", hint: "Se mueve y gira rápido", loop: true, durationSec: 0.45 },
  { preset: "float", label: "Flotar", hint: "Sube y baja con vaivén", loop: true, durationSec: 2.4 },
  { preset: "spin", label: "Girar", hint: "Una vuelta completa", loop: true, durationSec: 1.8 },
  { preset: "swing", label: "Balanceo", hint: "Se inclina de un lado a otro", loop: true, durationSec: 1.4 },
  { preset: "slideIn", label: "Deslizar entrada", hint: "Entra desde la izquierda", loop: false, durationSec: 0.7 },
  { preset: "slideOut", label: "Deslizar salida", hint: "Sale hacia la derecha al final", loop: false, durationSec: 0.7 },
  { preset: "zoom", label: "Zoom lento", hint: "Se acerca poco a poco", loop: false, durationSec: 2.5 },
];

export const GRAPHIC_EASING_OPTIONS: Array<{
  value: EditorGraphicEasing;
  label: string;
}> = [
  { value: "linear", label: "Lineal" },
  { value: "easeIn", label: "Acelerar" },
  { value: "easeOut", label: "Desacelerar" },
  { value: "easeInOut", label: "Suave" },
  { value: "backOut", label: "Rebote suave" },
  { value: "bounceOut", label: "Rebote" },
];

const PRESETS = new Set<string>(GRAPHIC_PRESET_OPTIONS.map((item) => item.preset));
const EASINGS = new Set<string>(GRAPHIC_EASING_OPTIONS.map((item) => item.value));

export function presetMeta(preset: EditorGraphicAnimationPreset) {
  return (
    GRAPHIC_PRESET_OPTIONS.find((item) => item.preset === preset) ??
    GRAPHIC_PRESET_OPTIONS[0]
  );
}

export function identityGraphicTransform(): EditorGraphicTransform {
  return { dx: 0, dy: 0, scale: 1, rotation: 0, opacity: 1 };
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function newAnimationId(): string {
  return `ganim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function parseGraphicAnimations(value: unknown): EditorGraphicAnimation[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const animations: EditorGraphicAnimation[] = [];
  for (const entry of value.slice(0, 16)) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    const kind = source.kind === "keyframes" ? "keyframes" : "preset";
    const preset: EditorGraphicAnimationPreset =
      typeof source.preset === "string" && PRESETS.has(source.preset)
        ? (source.preset as EditorGraphicAnimationPreset)
        : "pop";
    const keyframes: EditorGraphicKeyframe[] = [];
    if (Array.isArray(source.keyframes)) {
      for (const raw of source.keyframes.slice(0, 64)) {
        if (!raw || typeof raw !== "object") {
          continue;
        }
        const item = raw as Record<string, unknown>;
        const easing: EditorGraphicEasing =
          typeof item.easing === "string" && EASINGS.has(item.easing)
            ? (item.easing as EditorGraphicEasing)
            : "easeInOut";
        keyframes.push({
          timeSec: clamp(num(item.timeSec, 0), 0, 3600),
          dx: clamp(num(item.dx, 0), -2, 2),
          dy: clamp(num(item.dy, 0), -2, 2),
          scale: clamp(num(item.scale, 1), 0.01, 5),
          rotation: clamp(num(item.rotation, 0), -720, 720),
          opacity: clamp(num(item.opacity, 1), 0, 1),
          easing,
        });
      }
      keyframes.sort((left, right) => left.timeSec - right.timeSec);
      const deduped: EditorGraphicKeyframe[] = [];
      for (const keyframe of keyframes) {
        const previous = deduped[deduped.length - 1];
        if (previous && Math.abs(previous.timeSec - keyframe.timeSec) <= 0.02) {
          deduped[deduped.length - 1] = keyframe;
        } else {
          deduped.push(keyframe);
        }
      }
      keyframes.splice(0, keyframes.length, ...deduped);
    }
    animations.push({
      id:
        typeof source.id === "string" && source.id.trim()
          ? source.id
          : newAnimationId(),
      name:
        typeof source.name === "string" && source.name.trim()
          ? source.name.trim().slice(0, 60)
          : kind === "keyframes"
            ? "Keyframes"
            : presetMeta(preset).label,
      kind,
      enabled: source.enabled !== false,
      preset,
      startSec: clamp(num(source.startSec, 0), 0, 3600),
      durationSec: clamp(num(source.durationSec, 1.2), 0.05, 60),
      loop: Boolean(source.loop),
      strength: clamp(num(source.strength, 1), 0, 3),
      keyframes,
    });
  }
  return animations;
}

export function makePresetAnimation(
  preset: EditorGraphicAnimationPreset,
  graphicDurationSec: number,
): EditorGraphicAnimation {
  const meta = presetMeta(preset);
  const duration = Math.max(0.05, graphicDurationSec);
  const startSec =
    preset === "slideOut"
      ? Math.max(0, duration - Math.min(meta.durationSec, Math.max(0.1, duration * 0.45)))
      : 0;
  return {
    id: newAnimationId(),
    name: meta.label,
    kind: "preset",
    enabled: true,
    preset,
    startSec: Math.round(startSec * 100) / 100,
    durationSec: Math.min(meta.durationSec, Math.max(0.05, duration)),
    loop: meta.loop,
    strength: 1,
    keyframes: [],
  };
}

export function makeKeyframeAnimation(graphicDurationSec: number): EditorGraphicAnimation {
  return {
    id: newAnimationId(),
    name: "Keyframes",
    kind: "keyframes",
    enabled: true,
    preset: "pop",
    startSec: 0,
    durationSec: Math.max(0.05, graphicDurationSec),
    loop: false,
    strength: 1,
    keyframes: [],
  };
}

function easeLinear(t: number): number {
  return t;
}

function easeInCubic(t: number): number {
  return t * t * t;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function easeOutBounce(t: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (t < 1 / d1) {
    return n1 * t * t;
  }
  if (t < 2 / d1) {
    const x = t - 1.5 / d1;
    return n1 * x * x + 0.75;
  }
  if (t < 2.5 / d1) {
    const x = t - 2.25 / d1;
    return n1 * x * x + 0.9375;
  }
  const x = t - 2.625 / d1;
  return n1 * x * x + 0.984375;
}

export function applyEasing(easing: EditorGraphicEasing, t: number): number {
  const value = clamp01(t);
  switch (easing) {
    case "linear":
      return easeLinear(value);
    case "easeIn":
      return easeInCubic(value);
    case "easeOut":
      return easeOutCubic(value);
    case "easeInOut":
      return easeInOutCubic(value);
    case "backOut":
      return easeOutBack(value);
    case "bounceOut":
      return easeOutBounce(value);
  }
}

function presetTransform(
  preset: EditorGraphicAnimationPreset,
  phase: number,
  strength: number,
): EditorGraphicTransform {
  const p = clamp01(phase);
  const s = clamp(strength, 0, 3);
  const identity = identityGraphicTransform();
  const tau = Math.PI * 2;
  switch (preset) {
    case "pop": {
      const e = easeOutBack(p);
      return {
        ...identity,
        scale: 0.25 + 0.75 * e,
        opacity: clamp01(p * 4),
      };
    }
    case "bounce": {
      const e = easeOutBounce(p);
      return {
        ...identity,
        dy: -0.1 * s * (1 - e),
        scale: 0.72 + 0.28 * e,
        opacity: clamp01(p * 5),
      };
    }
    case "pulse": {
      const wave = Math.sin(tau * p);
      return { ...identity, scale: 1 + 0.14 * s * wave };
    }
    case "wiggle": {
      const wave = Math.sin(tau * 2 * p);
      return {
        ...identity,
        dx: 0.012 * s * wave,
        rotation: 6 * s * wave,
      };
    }
    case "float": {
      const wave = Math.sin(tau * p);
      return {
        ...identity,
        dy: -0.03 * s * wave,
        rotation: 2.5 * s * wave,
      };
    }
    case "spin":
      return { ...identity, rotation: 360 * s * p };
    case "swing":
      return { ...identity, rotation: 12 * s * Math.sin(tau * p) };
    case "slideIn": {
      const e = easeOutCubic(p);
      return {
        ...identity,
        dx: -0.35 * s * (1 - e),
        opacity: clamp01(p * 3),
      };
    }
    case "slideOut": {
      const e = easeInCubic(p);
      return {
        ...identity,
        dx: 0.4 * s * e,
        opacity: 1 - e,
      };
    }
    case "zoom": {
      const e = easeInOutCubic(p);
      return { ...identity, scale: 1 + 0.15 * s * e };
    }
  }
}

function composeTransform(
  total: EditorGraphicTransform,
  part: EditorGraphicTransform,
): void {
  total.dx += part.dx;
  total.dy += part.dy;
  total.scale *= part.scale;
  total.rotation += part.rotation;
  total.opacity *= part.opacity;
}

function evaluateKeyframes(
  keyframes: EditorGraphicKeyframe[],
  localTime: number,
): EditorGraphicTransform {
  const identity = identityGraphicTransform();
  if (keyframes.length === 0) {
    return identity;
  }
  const sorted = [...keyframes].sort((left, right) => left.timeSec - right.timeSec);
  if (localTime < sorted[0].timeSec) {
    return identity;
  }
  const last = sorted[sorted.length - 1];
  if (localTime >= last.timeSec) {
    return {
      dx: last.dx,
      dy: last.dy,
      scale: last.scale,
      rotation: last.rotation,
      opacity: last.opacity,
    };
  }
  let left = sorted[0];
  let right = sorted[sorted.length - 1];
  for (let index = 0; index < sorted.length - 1; index += 1) {
    if (
      localTime >= sorted[index].timeSec &&
      localTime <= sorted[index + 1].timeSec
    ) {
      left = sorted[index];
      right = sorted[index + 1];
      break;
    }
  }
  const span = right.timeSec - left.timeSec;
  const raw = span > 1e-6 ? (localTime - left.timeSec) / span : 1;
  const t = applyEasing(left.easing, raw);
  const lerp = (a: number, b: number) => a + (b - a) * t;
  return {
    dx: lerp(left.dx, right.dx),
    dy: lerp(left.dy, right.dy),
    scale: lerp(left.scale, right.scale),
    rotation: lerp(left.rotation, right.rotation),
    opacity: lerp(left.opacity, right.opacity),
  };
}

export function evaluateGraphicAnimation(
  animation: EditorGraphicAnimation,
  localTime: number,
): EditorGraphicTransform {
  if (!animation.enabled) {
    return identityGraphicTransform();
  }
  return evaluateAnimation(animation, localTime) ?? identityGraphicTransform();
}

/** Añade o actualiza un keyframe en el instante dado (tiempo local al gráfico). */
export function upsertGraphicKeyframe(
  animation: EditorGraphicAnimation,
  localTime: number,
  transform: EditorGraphicTransform,
  easing: EditorGraphicEasing = "easeInOut",
): EditorGraphicAnimation {
  if (animation.kind !== "keyframes") {
    return animation;
  }
  const timeSec = Math.max(0, Math.round(localTime * 100) / 100);
  const existing = animation.keyframes.find(
    (keyframe) => Math.abs(keyframe.timeSec - timeSec) <= 0.035,
  );
  const keyframes = animation.keyframes.filter(
    (keyframe) => Math.abs(keyframe.timeSec - timeSec) > 0.035,
  );
  keyframes.push({
    ...transform,
    timeSec: existing ? existing.timeSec : timeSec,
    easing: existing?.easing ?? easing,
  });
  keyframes.sort((left, right) => left.timeSec - right.timeSec);
  return { ...animation, keyframes: keyframes.slice(0, 48) };
}

/** Primera animación de keyframes activa del gráfico, si existe. */
export function activeKeyframesAnimation(
  graphic: EditorGraphic,
): EditorGraphicAnimation | null {
  if (graphic.kind === "progress") {
    return null;
  }
  return (
    (graphic.animations ?? []).find(
      (animation) => animation.enabled && animation.kind === "keyframes",
    ) ?? null
  );
}

function evaluateAnimation(
  animation: EditorGraphicAnimation,
  localTime: number,
): EditorGraphicTransform | null {
  if (!animation.enabled) {
    return null;
  }
  if (animation.kind === "keyframes") {
    return evaluateKeyframes(animation.keyframes ?? [], localTime);
  }
  if (localTime < animation.startSec) {
    return null;
  }
  const elapsed = localTime - animation.startSec;
  const duration = Math.max(0.05, animation.durationSec);
  const raw = elapsed / duration;
  const phase = animation.loop
    ? raw - Math.floor(raw)
    : clamp(raw, 0, 1);
  return presetTransform(animation.preset ?? "pop", phase, animation.strength);
}

/**
 * Transformación combinada de todas las animaciones del gráfico en un instante
 * de la timeline. Devuelve valores relativos a la posición y tamaño base.
 */
export function evaluateGraphicAnimations(
  graphic: EditorGraphic,
  timeSec: number,
): EditorGraphicTransform {
  const total = identityGraphicTransform();
  if (graphic.kind === "progress" || !graphic.animations?.length) {
    return total;
  }
  const localTime = timeSec - graphic.startSec;
  for (const animation of graphic.animations) {
    const part = evaluateAnimation(animation, localTime);
    if (part) {
      composeTransform(total, part);
    }
  }
  total.opacity = clamp01(total.opacity);
  total.scale = Math.max(0.001, total.scale);
  return total;
}
