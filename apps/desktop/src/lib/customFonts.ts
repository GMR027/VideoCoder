import { invoke } from "@tauri-apps/api/core";

export type CustomFontInfo = {
  family: string;
  dataUrl: string;
};

const registered = new Map<string, Promise<boolean>>();

export async function fetchCustomFont(path: string): Promise<CustomFontInfo> {
  return invoke<CustomFontInfo>("load_custom_font", { path });
}

export function registerCustomFont(
  path: string,
  family: string,
  dataUrl?: string,
): Promise<boolean> {
  const key = `${path}::${family}`;
  const existing = registered.get(key);
  if (existing) {
    return existing;
  }
  const pending = (async () => {
    try {
      if (typeof document === "undefined" || !("fonts" in document)) {
        return false;
      }
      const source = dataUrl ?? (await fetchCustomFont(path)).dataUrl;
      const face = new FontFace(family, `url("${source}")`);
      await face.load();
      document.fonts.add(face);
      return true;
    } catch {
      registered.delete(key);
      return false;
    }
  })();
  registered.set(key, pending);
  return pending;
}
