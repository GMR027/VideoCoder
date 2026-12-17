import { convertFileSrc, invoke } from "@tauri-apps/api/core";

let mediaBaseUrl: string | null = null;
let initPromise: Promise<void> | null = null;

/**
 * Inicializa la URL del servidor HTTP local de medios de la app. Debe
 * llamarse antes de montar React para que los elementos `<video>`/`<audio>`
 * reciban URLs reproducibles por WebKitGTK desde el primer render.
 */
export function initMediaServer(): Promise<void> {
  if (initPromise) {
    return initPromise;
  }
  initPromise = invoke<string | null>("media_base_url")
    .then((url) => {
      if (typeof url === "string" && url.startsWith("http://127.0.0.1:")) {
        mediaBaseUrl = url;
      }
    })
    .catch(() => {
      initPromise = null;
    });
  return initPromise;
}

/** URL reproducible de un archivo local para elementos multimedia. */
export function mediaUrl(path: string): string {
  if (mediaBaseUrl) {
    return `${mediaBaseUrl}/media/${encodeURIComponent(path)}`;
  }
  return convertFileSrc(path);
}
