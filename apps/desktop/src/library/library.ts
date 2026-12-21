import { invoke } from "@tauri-apps/api/core";

export type LibraryKind = "video" | "image" | "audio" | "lut" | "font";

export interface LibraryItem {
  path: string;
  name: string;
  kind: LibraryKind;
  folder: string;
  sizeBytes: number;
  modifiedMs: number;
}

export interface LibraryScanResult {
  items: LibraryItem[];
  folders: string[];
}

export interface LibraryImportResult {
  items: LibraryItem[];
  errors: string[];
}

export const LIBRARY_DEFAULT_FOLDER: Record<LibraryKind, string> = {
  video: "videos",
  image: "imagenes",
  audio: "audio",
  lut: "luts",
  font: "fuentes",
};

export const LIBRARY_BASE_FOLDERS = [
  "videos",
  "imagenes",
  "audio",
  "luts",
  "fuentes",
] as const;

const LIBRARY_FOLDER_LABELS: Record<string, string> = {
  videos: "Videos",
  imagenes: "Imágenes",
  audio: "Audio",
  luts: "LUTs",
  fuentes: "Fuentes",
};

export function libraryFolderName(folder: string): string {
  const index = folder.lastIndexOf("/");
  return index === -1 ? folder : folder.slice(index + 1);
}

export function libraryParentFolder(folder: string): string {
  const index = folder.lastIndexOf("/");
  return index === -1 ? "" : folder.slice(0, index);
}

export function libraryFolderLabel(folder: string): string {
  if (!folder) {
    return "Biblioteca";
  }
  const segments = folder.split("/");
  const first = LIBRARY_FOLDER_LABELS[segments[0]];
  if (segments.length === 1) {
    return first ?? segments[0];
  }
  return [first ?? segments[0], ...segments.slice(1)].join(" / ");
}

export function isReservedLibraryFolder(folder: string): boolean {
  return (
    !folder.includes("/") &&
    (LIBRARY_BASE_FOLDERS as readonly string[]).includes(folder)
  );
}

export const LIBRARY_CHANGED_EVENT = "vc-library-changed";

export const LIBRARY_KIND_LABELS: Record<LibraryKind, string> = {
  video: "Video",
  image: "Imagen",
  audio: "Audio",
  lut: "LUT",
  font: "Fuente",
};

export const LIBRARY_FILTERS = [
  {
    name: "Recursos VC (video, imagen, audio, LUT, fuentes)",
    extensions: [
      "mp4",
      "mov",
      "mkv",
      "webm",
      "avi",
      "m4v",
      "ts",
      "mts",
      "m2ts",
      "jpg",
      "jpeg",
      "png",
      "webp",
      "gif",
      "apng",
      "svg",
      "mp3",
      "wav",
      "m4a",
      "aac",
      "ogg",
      "opus",
      "flac",
      "aiff",
      "aif",
      "alac",
      "cube",
      "ttf",
      "otf",
    ],
  },
  {
    name: "Video",
    extensions: [
      "mp4",
      "mov",
      "mkv",
      "webm",
      "avi",
      "m4v",
      "ts",
      "mts",
      "m2ts",
    ],
  },
  {
    name: "Imagen",
    extensions: ["jpg", "jpeg", "png", "webp", "gif", "apng", "svg"],
  },
  {
    name: "Audio",
    extensions: [
      "mp3",
      "wav",
      "m4a",
      "aac",
      "ogg",
      "opus",
      "flac",
      "aiff",
      "aif",
      "alac",
    ],
  },
  {
    name: "LUT 3D (.cube)",
    extensions: ["cube"],
  },
  {
    name: "Fuente de texto (.ttf, .otf)",
    extensions: ["ttf", "otf"],
  },
];

export function libraryKindLabel(kind: LibraryKind): string {
  return LIBRARY_KIND_LABELS[kind] ?? "Recurso";
}

export function isSvgLibraryItem(item: LibraryItem): boolean {
  return item.kind === "image" && item.name.toLowerCase().endsWith(".svg");
}

export function isInsideLibrary(
  path: string | null | undefined,
  root: string | null | undefined,
): boolean {
  if (!path || !root) {
    return false;
  }
  const normalizedRoot = root.replace(/[\\/]+$/, "");
  return (
    path === normalizedRoot ||
    path.startsWith(`${normalizedRoot}/`) ||
    path.startsWith(`${normalizedRoot}\\`)
  );
}

export function notifyLibraryChanged(): void {
  window.dispatchEvent(new Event(LIBRARY_CHANGED_EVENT));
}

export function subscribeLibraryChanged(listener: () => void): () => void {
  window.addEventListener(LIBRARY_CHANGED_EVENT, listener);
  return () => window.removeEventListener(LIBRARY_CHANGED_EVENT, listener);
}

export async function libraryDir(): Promise<string> {
  return invoke<string>("library_dir");
}

export async function libraryScan(): Promise<LibraryScanResult> {
  return invoke<LibraryScanResult>("library_scan");
}

export async function libraryImport(
  paths: string[],
  folder?: string,
): Promise<LibraryImportResult> {
  return invoke<LibraryImportResult>("library_import", {
    paths,
    folder: folder || null,
  });
}

export async function libraryDelete(path: string): Promise<void> {
  await invoke("library_delete", { path });
}

export async function libraryCreateFolder(
  parent: string,
  name: string,
): Promise<string> {
  return invoke<string>("library_create_folder", { parent, name });
}

export async function libraryRenameFolder(
  path: string,
  name: string,
): Promise<string> {
  return invoke<string>("library_rename_folder", { path, name });
}

export async function libraryDeleteFolder(path: string): Promise<void> {
  await invoke("library_delete_folder", { path });
}

export async function libraryMoveItem(
  path: string,
  folder: string,
): Promise<LibraryItem> {
  return invoke<LibraryItem>("library_move_item", { path, folder });
}
