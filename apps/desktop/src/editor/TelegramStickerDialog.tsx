import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  IconCheck,
  IconCheckCircle,
  IconImage,
  IconLoader,
  IconSpark,
  IconWarning,
  IconX,
} from "../components/Icons";
import {
  libraryFolderLabel,
  notifyLibraryChanged,
} from "../library/library";

interface TelegramStickerView {
  index: number;
  emoji: string;
  width: number;
  height: number;
  isAnimated: boolean;
  isVideo: boolean;
  thumbnailPath: string | null;
}

interface TelegramPackView {
  name: string;
  title: string;
  stickerType: string;
  stickers: TelegramStickerView[];
}

interface TelegramImportResult {
  imported: number;
  failed: number;
  folder: string;
  errors: string[];
}

interface TelegramProgress {
  current: number;
  total: number;
  label: string;
}

type Props = {
  onClose: () => void;
};

function stickerKindLabel(sticker: TelegramStickerView): string {
  if (sticker.isVideo) {
    return "Video";
  }
  return sticker.isAnimated ? "Animado" : "Fijo";
}

export function TelegramStickerDialog({ onClose }: Props) {
  const [token, setToken] = useState("");
  const [hasSavedToken, setHasSavedToken] = useState(false);
  const [link, setLink] = useState("");
  const [searching, setSearching] = useState(false);
  const [pack, setPack] = useState<TelegramPackView | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<TelegramProgress | null>(null);
  const [result, setResult] = useState<TelegramImportResult | null>(null);
  const busy = searching || importing;

  useEffect(() => {
    let cancelled = false;
    invoke<string | null>("telegram_get_token")
      .then((saved) => {
        if (!cancelled && saved) {
          setToken(saved);
          setHasSavedToken(true);
        }
      })
      .catch(() => {
        // Sin token guardado: se pedirá al buscar.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const close = () => {
    if (!importing) {
      onClose();
    }
  };

  const forgetToken = async () => {
    try {
      await invoke("telegram_forget_token");
      setToken("");
      setHasSavedToken(false);
    } catch (reason) {
      setError(String(reason));
    }
  };

  const search = async () => {
    if (searching || importing) {
      return;
    }
    const trimmedLink = link.trim();
    if (!trimmedLink) {
      setError(
        "Pega el enlace de un pack: t.me/addstickers/<pack> o t.me/addemoji/<pack>.",
      );
      return;
    }
    setSearching(true);
    setError(null);
    setPack(null);
    setResult(null);
    setProgress(null);
    try {
      const value = await invoke<TelegramPackView>("telegram_list_stickers", {
        link: trimmedLink,
        token: token.trim() || null,
      });
      setPack(value);
      setSelected(new Set(value.stickers.map((sticker) => sticker.index)));
      if (token.trim()) {
        setHasSavedToken(true);
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSearching(false);
    }
  };

  const toggleSticker = (index: number) => {
    if (importing) {
      return;
    }
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const selectAll = () => {
    if (pack && !importing) {
      setSelected(new Set(pack.stickers.map((sticker) => sticker.index)));
    }
  };

  const clearSelection = () => {
    if (!importing) {
      setSelected(new Set());
    }
  };

  const importSelected = async () => {
    if (!pack || selected.size === 0 || importing || searching) {
      return;
    }
    const indices = Array.from(selected).sort((left, right) => left - right);
    setImporting(true);
    setError(null);
    setResult(null);
    setProgress({ current: 0, total: indices.length, label: "" });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<TelegramProgress>(
        "telegram-import-progress",
        (event) => setProgress(event.payload),
      );
      const value = await invoke<TelegramImportResult>(
        "telegram_import_stickers",
        {
          packName: pack.name,
          indices,
        },
      );
      setResult(value);
      notifyLibraryChanged();
    } catch (reason) {
      setError(String(reason));
    } finally {
      unlisten?.();
      setImporting(false);
    }
  };

  const selectedCount = selected.size;
  const packTypeLabel =
    pack?.stickerType === "custom_emoji"
      ? "Emojis personalizados"
      : "Stickers";
  const progressPercent =
    progress && progress.total > 0
      ? Math.min(100, (progress.current / progress.total) * 100)
      : 0;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          close();
        }
      }}
    >
      <div
        className="modal editor-telegram-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Traer stickers de Telegram"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconSpark size={17} />
            </span>
            <span className="modal-title">Stickers de Telegram</span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            disabled={importing}
            aria-label="Cerrar"
          >
            <IconX size={17} />
          </button>
        </div>

        <div className="telegram-fields">
          <label className="telegram-field">
            <span className="telegram-field-label">
              <span>Token del bot (@BotFather)</span>
              {hasSavedToken && !busy && (
                <button
                  type="button"
                  className="telegram-forget"
                  onClick={() => void forgetToken()}
                >
                  Olvidar
                </button>
              )}
            </span>
            <input
              className="text-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="123456:ABC-DEF…"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              disabled={busy}
            />
          </label>
          <label className="telegram-field">
            <span className="telegram-field-label">
              Enlace del pack de stickers o emojis
            </span>
            <input
              className="text-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://t.me/addstickers/… o https://t.me/addemoji/…"
              value={link}
              onChange={(event) => setLink(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void search();
                }
              }}
              disabled={busy}
            />
          </label>
          <div className="telegram-search-row">
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => void search()}
              disabled={busy || !link.trim()}
            >
              {searching ? (
                <IconLoader size={14} className="spin" />
              ) : (
                <IconSpark size={14} />
              )}
              {searching ? "Buscando…" : "Buscar pack"}
            </button>
            <span className="telegram-hint">
              Necesitas un bot propio: crea uno con @BotFather (/newbot) y pega
              su token. Se guarda solo en este equipo. Los stickers se
              convierten a WebP animado en tu Biblioteca.
            </span>
          </div>
        </div>

        {error && (
          <div className="telegram-error">
            <IconWarning size={14} />
            <span>{error}</span>
          </div>
        )}

        {pack && (
          <div className="telegram-pack">
            <div className="telegram-pack-head">
              <div className="telegram-pack-title">
                <strong>{pack.title}</strong>
                <span>
                  {packTypeLabel} · {pack.stickers.length}{" "}
                  {pack.stickers.length === 1 ? "elemento" : "elementos"}
                </span>
              </div>
              <div className="telegram-pack-actions">
                <button
                  type="button"
                  className="telegram-link-button"
                  onClick={selectAll}
                  disabled={importing}
                >
                  Todos
                </button>
                <button
                  type="button"
                  className="telegram-link-button"
                  onClick={clearSelection}
                  disabled={importing}
                >
                  Ninguno
                </button>
              </div>
            </div>
            <div className="telegram-grid">
              {pack.stickers.map((sticker) => {
                const isSelected = selected.has(sticker.index);
                return (
                  <button
                    key={sticker.index}
                    type="button"
                    className={`telegram-sticker-card ${
                      isSelected ? "is-selected" : ""
                    }`}
                    aria-pressed={isSelected}
                    title={`${sticker.emoji || `Sticker ${sticker.index + 1}`} · ${stickerKindLabel(sticker)} · ${sticker.width}×${sticker.height}`}
                    onClick={() => toggleSticker(sticker.index)}
                    disabled={importing}
                  >
                    <span className="telegram-sticker-check">
                      {isSelected && <IconCheck size={10} strokeWidth={3} />}
                    </span>
                    <span className="telegram-sticker-thumb">
                      {sticker.thumbnailPath ? (
                        <img
                          src={convertFileSrc(sticker.thumbnailPath)}
                          alt=""
                          loading="lazy"
                          draggable={false}
                        />
                      ) : sticker.emoji ? (
                        <span className="telegram-sticker-emoji">
                          {sticker.emoji}
                        </span>
                      ) : (
                        <IconImage size={18} />
                      )}
                    </span>
                    <span className="telegram-sticker-meta">
                      <span className="telegram-sticker-name">
                        {sticker.emoji || `#${sticker.index + 1}`}
                      </span>
                      <em>{stickerKindLabel(sticker)}</em>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {importing && progress && (
          <div className="telegram-progress">
            <div className="telegram-progress-top">
              <span>
                Importando{" "}
                {progress.label ? progress.label : "stickers"}…
              </span>
              <span>
                {progress.current}/{progress.total}
              </span>
            </div>
            <div className="telegram-progress-track">
              <div
                className="telegram-progress-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="telegram-hint">
              Los TGS y WebM se convierten con FFmpeg; los packs grandes tardan
              unos minutos.
            </div>
          </div>
        )}

        {result && (
          <div
            className={`telegram-result ${
              result.failed > 0 ? "has-errors" : ""
            }`}
          >
            <div className="telegram-result-title">
              <IconCheckCircle size={15} />
              <span>
                {result.imported === 0
                  ? "No se pudo importar ningún sticker"
                  : `${result.imported} ${
                      result.imported === 1 ? "sticker añadido" : "stickers añadidos"
                    } a la Biblioteca`}
              </span>
            </div>
            {result.imported > 0 && (
              <div className="telegram-result-path">
                {libraryFolderLabel(result.folder)}
              </div>
            )}
            {result.failed > 0 && (
              <details className="telegram-result-errors">
                <summary>
                  {result.failed}{" "}
                  {result.failed === 1 ? "no se pudo importar" : "no se pudieron importar"}
                </summary>
                <ul>
                  {result.errors.map((message, index) => (
                    <li key={index}>{message}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={close}
            disabled={importing}
          >
            Cerrar
          </button>
          {pack && (
            <button
              type="button"
              className="primary-button"
              onClick={() => void importSelected()}
              disabled={importing || searching || selectedCount === 0}
            >
              {importing ? (
                <>
                  <IconLoader size={14} className="spin" /> Importando…
                </>
              ) : (
                <>
                  <IconCheck size={14} /> Importar {selectedCount}{" "}
                  {selectedCount === 1 ? "sticker" : "stickers"}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
