import { useEffect, useRef } from "react";
import { IconPlus } from "../components/Icons";
import type {
  EditorAsset,
  EditorTracker,
  TrackerContent,
  TrackerContentKind,
} from "./types";

type Props = {
  tracker: EditorTracker;
  assets: EditorAsset[];
  /** Instante del clip donde arranca un video recién insertado. */
  anchorSec: number;
  onChange: (tracker: EditorTracker, live?: boolean) => void;
  onSnapshot: () => void;
  onPickFile: (kind: "image" | "video") => Promise<void>;
};

const KINDS: Array<{ kind: TrackerContentKind; label: string }> = [
  { kind: "pixelate", label: "Pixelar" },
  { kind: "blur", label: "Desenfocar" },
  { kind: "solid", label: "Color" },
  { kind: "image", label: "Imagen" },
  { kind: "video", label: "Video" },
  { kind: "none", label: "Nada" },
];

export function TrackerContentControls({
  tracker,
  assets,
  anchorSec,
  onChange,
  onSnapshot,
  onPickFile,
}: Props) {
  const { content } = tracker;
  const media = content.kind === "image" || content.kind === "video";
  const options = assets.filter((asset) => asset.kind === content.kind);
  const setContent = (patch: Partial<TrackerContent>, live = false) =>
    onChange({ ...tracker, content: { ...content, ...patch } }, live);

  // El archivo que se añade desde aquí queda puesto en la zona.
  const pendingRef = useRef<{ trackerId: string; known: Set<string> } | null>(
    null,
  );
  useEffect(() => {
    const pending = pendingRef.current;
    const added =
      pending?.trackerId === tracker.id
        ? options.find((asset) => !pending.known.has(asset.id))
        : undefined;
    if (added) {
      pendingRef.current = null;
      setContent({ assetId: added.id });
    }
  });
  const addFile = async () => {
    const pending = {
      trackerId: tracker.id,
      known: new Set(assets.map((asset) => asset.id)),
    };
    pendingRef.current = pending;
    await onPickFile(content.kind === "video" ? "video" : "image");
    window.setTimeout(() => {
      if (pendingRef.current === pending) {
        pendingRef.current = null;
      }
    }, 1000);
  };

  const slider = (
    label: string,
    value: number,
    min: number,
    max: number,
    apply: (value: number) => void,
  ) => (
    <label className="field-row">
      <span>{label}</span>
      <span className="field-range">
        <input
          type="range"
          min={min}
          max={max}
          step={1}
          value={value}
          onPointerDown={onSnapshot}
          onKeyDown={(event) => {
            if (event.key.startsWith("Arrow") && !event.repeat) {
              onSnapshot();
            }
          }}
          onChange={(event) => apply(Number(event.target.value))}
        />
        <em>{Math.round(value)} %</em>
      </span>
    </label>
  );

  return (
    <div className="inspector-section">
      <div className="inspector-section-title">Contenido de la zona</div>
      <div className="tracking-shapes is-three">
        {KINDS.map(({ kind, label }) => (
          <button
            key={kind}
            type="button"
            aria-pressed={content.kind === kind}
            className={`secondary-button compact ${
              content.kind === kind ? "is-active" : ""
            }`}
            onClick={() => {
              const first = assets.find((asset) => asset.kind === kind);
              const current = assets.find(
                (asset) => asset.id === content.assetId,
              );
              setContent({
                kind,
                assetId:
                  current?.kind === kind
                    ? current.id
                    : ((kind === "image" || kind === "video") && first?.id) ||
                      null,
                anchorSec: media ? content.anchorSec : anchorSec,
              });
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {media && (
        <>
          <div className="field-row">
            <span>Archivo</span>
            <span className="tracking-file">
              <select
                aria-label="Archivo de la zona"
                value={content.assetId ?? ""}
                onChange={(event) =>
                  setContent({ assetId: event.target.value || null })
                }
              >
                <option value="">
                  {options.length === 0 ? "Ninguno todavía" : "Elegir…"}
                </option>
                {options.map((asset) => (
                  <option key={asset.id} value={asset.id}>
                    {asset.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="secondary-button compact"
                aria-label="Añadir archivo al proyecto"
                title="Añadir archivo al proyecto"
                onClick={() => void addFile()}
              >
                <IconPlus size={11} />
              </button>
            </span>
          </div>
          <label className="field-row">
            <span>Ajuste</span>
            <select
              value={content.fit}
              onChange={(event) =>
                setContent({
                  fit: event.target.value as TrackerContent["fit"],
                })
              }
            >
              <option value="cover">Llenar</option>
              <option value="contain">Encajar</option>
              <option value="stretch">Estirar</option>
            </select>
          </label>
        </>
      )}

      {content.kind === "video" && (
        <>
          <label className="field-row">
            <span>Empieza en</span>
            <span className="field-with-unit">
              <input
                type="number"
                min={0}
                step={0.1}
                value={Math.round(content.contentStartSec * 100) / 100}
                onChange={(event) =>
                  setContent({
                    contentStartSec: Math.max(
                      0,
                      Number(event.target.value) || 0,
                    ),
                  })
                }
              />
              <em>s</em>
            </span>
          </label>
          <label className="field-row">
            <span>Al terminar</span>
            <select
              value={content.onEnd}
              onChange={(event) =>
                setContent({
                  onEnd: event.target.value as TrackerContent["onEnd"],
                })
              }
            >
              <option value="loop">Repetir</option>
              <option value="freeze">Congelar</option>
              <option value="hide">Ocultar</option>
            </select>
          </label>
          <span className="field-note">
            El video insertado va sin sonido y a la misma velocidad que el clip.
          </span>
        </>
      )}

      {(content.kind === "pixelate" || content.kind === "blur") && (
        <>
          {slider("Intensidad", content.strength, 1, 100, (strength) =>
            setContent({ strength }, true),
          )}
          {content.strength < 40 && !content.invert && (
            <span className="field-note">
              Para ocultar una cara o una placa, sube la intensidad o usa un
              color: con poca todavía se puede reconocer.
            </span>
          )}
        </>
      )}

      {content.kind === "solid" && (
        <label className="field-row">
          <span>Color</span>
          <input
            type="color"
            value={content.color}
            onFocus={onSnapshot}
            onChange={(event) => setContent({ color: event.target.value }, true)}
          />
        </label>
      )}

      {!media && content.kind !== "none" && (
        <label className="field-check">
          <input
            type="checkbox"
            checked={content.invert}
            onChange={(event) => setContent({ invert: event.target.checked })}
          />
          Aplicar a todo menos la zona
        </label>
      )}

      {content.kind !== "none" && (
        <>
          {slider("Margen", tracker.expand, -50, 100, (expand) =>
            onChange({ ...tracker, expand }, true),
          )}
          {slider("Borde suave", tracker.feather, 0, 100, (feather) =>
            onChange({ ...tracker, feather }, true),
          )}
          {slider("Opacidad", tracker.opacity * 100, 0, 100, (opacity) =>
            onChange({ ...tracker, opacity: opacity / 100 }, true),
          )}
        </>
      )}
    </div>
  );
}
