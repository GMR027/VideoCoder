import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  IconCheck,
  IconCheckCircle,
  IconEye,
  IconEyeOff,
  IconImage,
  IconLoader,
  IconLock,
  IconSpark,
  IconWarning,
  IconX,
} from "../components/Icons";
import {
  libraryFolderLabel,
  notifyLibraryChanged,
} from "../library/library";

interface TelegramConnection {
  connected: boolean;
  username: string | null;
  name: string | null;
}

interface TelegramStickerView {
  index: number;
  emoji: string;
  width: number;
  height: number;
  isAnimated: boolean;
  isVideo: boolean;
  thumbnailPath: string | null;
  alreadyImported: boolean;
}

interface TelegramPackView {
  name: string;
  title: string;
  stickerType: string;
  stickers: TelegramStickerView[];
}

interface TelegramImportResult {
  imported: number;
  skipped: number;
  failed: number;
  folder: string;
  errors: string[];
  importedIndices: number[];
  skippedIndices: number[];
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

function isTokenError(message: string): boolean {
  return message.toLowerCase().includes("token");
}

export function TelegramStickerDialog({ onClose }: Props) {
  const [connection, setConnection] = useState<TelegramConnection | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [mode, setMode] = useState<"setup" | "pack">("setup");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [searching, setSearching] = useState(false);
  const [pack, setPack] = useState<TelegramPackView | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<TelegramProgress | null>(null);
  const [result, setResult] = useState<TelegramImportResult | null>(null);
  const linkRef = useRef<HTMLInputElement | null>(null);
  const busy = searching || importing || connecting;
  const connected = Boolean(connection?.connected);

  useEffect(() => {
    let cancelled = false;
    invoke<TelegramConnection>("telegram_connection_status")
      .then((status) => {
        if (cancelled) {
          return;
        }
        setConnection(status);
        setMode(status.connected ? "pack" : "setup");
      })
      .catch(() => {
        if (!cancelled) {
          setConnection({ connected: false, username: null, name: null });
          setMode("setup");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setStatusLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!statusLoading && mode === "pack") {
      const frame = window.requestAnimationFrame(() => linkRef.current?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
  }, [mode, statusLoading]);

  const close = () => {
    if (!importing && !connecting) {
      onClose();
    }
  };

  const openBotFather = async () => {
    setConnectError(null);
    try {
      await invoke("open_telegram_botfather");
    } catch (reason) {
      setConnectError(String(reason));
    }
  };

  const copyNewbotCommand = async () => {
    setConnectError(null);
    try {
      await writeText("/newbot");
      setNotice("Comando /newbot copiado. Pégalo en el chat de @BotFather.");
    } catch (reason) {
      setConnectError(`No se pudo copiar el comando: ${String(reason)}`);
    }
  };

  const pasteToken = async () => {
    setConnectError(null);
    try {
      const text = (await readText())?.trim() ?? "";
      if (!text) {
        setConnectError("El portapapeles está vacío. Copia primero el token de @BotFather.");
        return;
      }
      setToken(text);
    } catch (reason) {
      setConnectError(`No se pudo leer el portapapeles: ${String(reason)}`);
    }
  };

  const connect = async () => {
    if (connecting || searching || importing) {
      return;
    }
    const trimmed = token.trim();
    if (!trimmed) {
      setConnectError("Pega el token que te dio @BotFather.");
      return;
    }
    setConnecting(true);
    setConnectError(null);
    setNotice(null);
    try {
      const status = await invoke<TelegramConnection>("telegram_connect", {
        token: trimmed,
      });
      setConnection(status);
      setMode("pack");
      setToken("");
      setShowToken(false);
      setPack(null);
      setResult(null);
      setError(null);
      setNotice(
        status.username
          ? `Conectado como @${status.username}.`
          : "Bot conectado.",
      );
    } catch (reason) {
      setConnectError(String(reason));
    } finally {
      setConnecting(false);
    }
  };

  const changeBot = () => {
    setMode("setup");
    setToken("");
    setShowToken(false);
    setConnectError(null);
    setNotice(null);
    setError(null);
  };

  const backToPack = () => {
    setMode("pack");
    setConnectError(null);
    setNotice(null);
  };

  const disconnect = async () => {
    if (busy) {
      return;
    }
    try {
      await invoke("telegram_disconnect");
      setConnection({ connected: false, username: null, name: null });
      setMode("setup");
      setToken("");
      setShowToken(false);
      setPack(null);
      setSelected(new Set());
      setResult(null);
      setError(null);
      setConnectError(null);
      setNotice("Telegram desconectado de este equipo.");
    } catch (reason) {
      setError(String(reason));
    }
  };

  const pasteLink = async () => {
    setError(null);
    try {
      const text = (await readText())?.trim() ?? "";
      if (!text) {
        setError("El portapapeles está vacío. Copia el enlace del pack desde Telegram.");
        return;
      }
      setLink(text);
    } catch (reason) {
      setError(`No se pudo leer el portapapeles: ${String(reason)}`);
    }
  };

  const search = async () => {
    if (searching || importing || connecting) {
      return;
    }
    if (!connected) {
      setMode("setup");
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
        token: null,
      });
      setPack(value);
      setSelected(
        new Set(
          value.stickers
            .filter((sticker) => !sticker.alreadyImported)
            .map((sticker) => sticker.index),
        ),
      );
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSearching(false);
    }
  };

  const toggleSticker = (index: number, alreadyImported: boolean) => {
    if (importing || alreadyImported) {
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
      setSelected(
        new Set(
          pack.stickers
            .filter((sticker) => !sticker.alreadyImported)
            .map((sticker) => sticker.index),
        ),
      );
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
      const doneIndices = new Set([
        ...value.importedIndices,
        ...value.skippedIndices,
      ]);
      if (doneIndices.size > 0) {
        setPack((current) =>
          current
            ? {
                ...current,
                stickers: current.stickers.map((sticker) =>
                  doneIndices.has(sticker.index)
                    ? { ...sticker, alreadyImported: true }
                    : sticker,
                ),
              }
            : current,
        );
        setSelected((current) => {
          const next = new Set(current);
          doneIndices.forEach((index) => next.delete(index));
          return next;
        });
      }
      notifyLibraryChanged();
    } catch (reason) {
      setError(String(reason));
    } finally {
      unlisten?.();
      setImporting(false);
    }
  };

  const selectedCount = selected.size;
  const importedCount =
    pack?.stickers.filter((sticker) => sticker.alreadyImported).length ?? 0;
  const availableCount = pack ? pack.stickers.length - importedCount : 0;
  const packTypeLabel =
    pack?.stickerType === "custom_emoji"
      ? "Emojis personalizados"
      : "Stickers";
  const progressPercent =
    progress && progress.total > 0
      ? Math.min(100, (progress.current / progress.total) * 100)
      : 0;
  const connectionLabel = connection?.username
    ? `@${connection.username}`
    : "Bot conectado";
  const tokenExpired = Boolean(error && isTokenError(error));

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
            <div className="telegram-modal-title">
              <span className="modal-title">Stickers de Telegram</span>
              {!statusLoading && connected && mode === "pack" && (
                <span className="telegram-connection-pill">
                  <span className="telegram-connection-dot" />
                  {connectionLabel}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            disabled={importing || connecting}
            aria-label="Cerrar"
          >
            <IconX size={17} />
          </button>
        </div>

        {statusLoading ? (
          <div className="telegram-loading">
            <IconLoader size={18} className="spin" />
            <span>Comprobando conexión con Telegram…</span>
          </div>
        ) : (
          <div className="telegram-body">
            {notice && (
              <div className="telegram-notice">
                <IconCheckCircle size={14} />
                <span>{notice}</span>
              </div>
            )}

            {mode === "setup" ? (
              <>
                {connected && (
                  <div className="telegram-connected-bar">
                    <span>
                      Ya hay un bot conectado: <strong>{connectionLabel}</strong>
                    </span>
                    <button
                      type="button"
                      className="telegram-link-button"
                      onClick={backToPack}
                      disabled={connecting}
                    >
                      Volver
                    </button>
                  </div>
                )}

                <div className="telegram-intro">
                  <span className="telegram-intro-icon">
                    <IconLock size={16} />
                  </span>
                  <div>
                    <strong>Conecta tu bot de Telegram en 3 pasos</strong>
                    <p>
                      Telegram pide un bot gratuito para descargar stickers.
                      Solo se configura una vez: el bot no puede leer tus chats
                      ni publicar nada, y el token se guarda solo en este equipo.
                    </p>
                  </div>
                </div>

                <div className="telegram-steps">
                  <section className="telegram-step">
                    <span className="telegram-step-number">1</span>
                    <div className="telegram-step-main">
                      <div className="telegram-step-title">Abre @BotFather</div>
                      <p>
                        Es la cuenta oficial de Telegram para crear bots. Envía{" "}
                        <code>/newbot</code>, elige un nombre y un usuario que
                        termine en <code>bot</code>.
                      </p>
                      <div className="telegram-step-actions">
                        <button
                          type="button"
                          className="secondary-button compact"
                          onClick={() => void openBotFather()}
                          disabled={connecting}
                        >
                          <IconSpark size={14} /> Abrir @BotFather
                        </button>
                        <button
                          type="button"
                          className="secondary-button compact"
                          onClick={() => void copyNewbotCommand()}
                          disabled={connecting}
                        >
                          Copiar /newbot
                        </button>
                      </div>
                    </div>
                  </section>

                  <section className="telegram-step">
                    <span className="telegram-step-number">2</span>
                    <div className="telegram-step-main">
                      <div className="telegram-step-title">Pega el token del bot</div>
                      <p>
                        BotFather te enviará un mensaje con el token al terminar.
                        Cópialo completo, empieza por números y dos puntos.
                      </p>
                      <div className="telegram-token-row">
                        <div className="telegram-token-input">
                          <input
                            className="text-input"
                            type={showToken ? "text" : "password"}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="123456:ABC-DEF…"
                            value={token}
                            onChange={(event) => setToken(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void connect();
                              }
                            }}
                            disabled={connecting}
                            aria-label="Token del bot de Telegram"
                          />
                          <button
                            type="button"
                            className="icon-button mini telegram-token-eye"
                            onClick={() => setShowToken((current) => !current)}
                            disabled={connecting}
                            title={showToken ? "Ocultar token" : "Mostrar token"}
                            aria-label={showToken ? "Ocultar token" : "Mostrar token"}
                          >
                            {showToken ? (
                              <IconEyeOff size={14} />
                            ) : (
                              <IconEye size={14} />
                            )}
                          </button>
                        </div>
                        <button
                          type="button"
                          className="secondary-button compact"
                          onClick={() => void pasteToken()}
                          disabled={connecting}
                        >
                          Pegar
                        </button>
                      </div>
                    </div>
                  </section>

                  <section className="telegram-step">
                    <span className="telegram-step-number">3</span>
                    <div className="telegram-step-main">
                      <div className="telegram-step-title">Comprueba la conexión</div>
                      <p>
                        VC probará el token con Telegram antes de guardarlo. Si
                        algo no coincide, te lo diremos sin guardar nada.
                      </p>
                      <button
                        type="button"
                        className="primary-button small telegram-connect-button"
                        onClick={() => void connect()}
                        disabled={connecting || !token.trim()}
                      >
                        {connecting ? (
                          <>
                            <IconLoader size={14} className="spin" /> Comprobando…
                          </>
                        ) : (
                          <>
                            <IconCheck size={14} /> Probar y conectar
                          </>
                        )}
                      </button>
                    </div>
                  </section>
                </div>

                {connectError && (
                  <div className="telegram-error">
                    <IconWarning size={14} />
                    <span>{connectError}</span>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="telegram-account-row">
                  <div className="telegram-account">
                    <span className="telegram-account-avatar">
                      <IconCheckCircle size={16} />
                    </span>
                    <div>
                      <strong>Telegram conectado</strong>
                      <span>
                        {connection?.name
                          ? `${connection.name} · ${connectionLabel}`
                          : connectionLabel}
                      </span>
                    </div>
                  </div>
                  <div className="telegram-account-actions">
                    <button
                      type="button"
                      className="telegram-link-button"
                      onClick={changeBot}
                      disabled={busy}
                    >
                      Cambiar bot
                    </button>
                    <button
                      type="button"
                      className="telegram-link-button"
                      onClick={() => void disconnect()}
                      disabled={busy}
                    >
                      Desconectar
                    </button>
                  </div>
                </div>

                <div className="telegram-fields">
                  <label className="telegram-field">
                    <span className="telegram-field-label">
                      Enlace del pack de stickers o emojis
                    </span>
                    <div className="telegram-token-row">
                      <input
                        ref={linkRef}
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
                      <button
                        type="button"
                        className="secondary-button compact"
                        onClick={() => void pasteLink()}
                        disabled={busy}
                      >
                        Pegar
                      </button>
                    </div>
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
                      En Telegram abre el pack, pulsa Compartir → Copiar enlace
                      y pégalo aquí. También puedes escribir el nombre del pack
                      o <code>@nombre</code>. Los stickers se convierten a WebP
                      animado en tu Biblioteca.
                    </span>
                  </div>
                </div>

                {error && (
                  <div className="telegram-error">
                    <IconWarning size={14} />
                    <span>{error}</span>
                    {tokenExpired && (
                      <button
                        type="button"
                        className="telegram-link-button telegram-reconnect-button"
                        onClick={changeBot}
                      >
                        Volver a conectar
                      </button>
                    )}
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
                          {importedCount > 0
                            ? ` · ${importedCount} ya en Biblioteca`
                            : ""}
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
                        const isImported = sticker.alreadyImported;
                        return (
                          <button
                            key={sticker.index}
                            type="button"
                            className={`telegram-sticker-card ${
                              isSelected ? "is-selected" : ""
                            } ${isImported ? "is-imported" : ""}`}
                            aria-pressed={isSelected}
                            aria-disabled={isImported || undefined}
                            title={`${sticker.emoji || `Sticker ${sticker.index + 1}`} · ${stickerKindLabel(sticker)} · ${sticker.width}×${sticker.height}${isImported ? " · Ya importado" : ""}`}
                            onClick={() =>
                              toggleSticker(sticker.index, isImported)
                            }
                            disabled={importing || isImported}
                          >
                            <span className="telegram-sticker-check">
                              {(isSelected || isImported) && (
                                <IconCheck size={10} strokeWidth={3} />
                              )}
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
                              <em>
                                {isImported
                                  ? "Ya importado"
                                  : stickerKindLabel(sticker)}
                              </em>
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
                      Los TGS y WebM se convierten con FFmpeg; los packs grandes
                      tardan unos minutos.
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
                          ? result.skipped > 0 && result.failed === 0
                            ? `${
                                result.skipped === 1
                                  ? "Ese sticker ya estaba"
                                  : "Esos stickers ya estaban"
                              } en la Biblioteca`
                            : "No se pudo importar ningún sticker"
                          : `${result.imported} ${
                              result.imported === 1
                                ? "sticker añadido"
                                : "stickers añadidos"
                            } a la Biblioteca${
                              result.skipped > 0
                                ? ` · ${result.skipped} ya ${
                                    result.skipped === 1 ? "estaba" : "estaban"
                                  }`
                                : ""
                            }`}
                      </span>
                    </div>
                    {(result.imported > 0 || result.skipped > 0) && (
                      <div className="telegram-result-path">
                        {libraryFolderLabel(result.folder)}
                      </div>
                    )}
                    {result.failed > 0 && (
                      <details className="telegram-result-errors">
                        <summary>
                          {result.failed}{" "}
                          {result.failed === 1
                            ? "no se pudo importar"
                            : "no se pudieron importar"}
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
              </>
            )}
          </div>
        )}

        <div className="modal-actions">
          {mode === "setup" && connected && !statusLoading ? (
            <button
              type="button"
              className="secondary-button"
              onClick={backToPack}
              disabled={connecting}
            >
              Volver
            </button>
          ) : (
            <button
              type="button"
              className="secondary-button"
              onClick={close}
              disabled={importing || connecting}
            >
              Cerrar
            </button>
          )}
          {!statusLoading && mode === "pack" && pack && (
            <button
              type="button"
              className="primary-button"
              onClick={() => void importSelected()}
              disabled={
                importing ||
                searching ||
                selectedCount === 0 ||
                availableCount === 0
              }
            >
              {importing ? (
                <>
                  <IconLoader size={14} className="spin" /> Importando…
                </>
              ) : availableCount === 0 ? (
                <>
                  <IconCheck size={14} /> Ya importados
                </>
              ) : selectedCount === 0 ? (
                <>Selecciona stickers</>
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
