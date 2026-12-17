import { useEffect, useRef, useState } from "react";
import type { EditorProject, EditorVideoTrack } from "./types";
import { findAsset } from "./project";
import {
  IconEye,
  IconEyeOff,
  IconLock,
  IconPlus,
  IconTrash,
  IconUnlock,
  IconVideo,
} from "../components/Icons";

type Props = {
  project: EditorProject;
  activeTrackId: string;
  thumbnails: Record<string, string>;
  onSelectTrack: (trackId: string) => void;
  onAddTrack: () => void;
  onRemoveTrack: (trackId: string) => void;
  onRenameTrack: (trackId: string, name: string) => void;
  onToggleTrackHidden: (trackId: string) => void;
  onToggleTrackLocked: (trackId: string) => void;
  onSetTrackOpacity: (trackId: string, opacity: number) => void;
  onOpacityStart: () => void;
  onMoveTrack: (trackId: string, direction: "up" | "down") => void;
};

type LayerNameProps = {
  track: EditorVideoTrack;
  onRename: (name: string) => void;
};

function LayerName({ track, onRename }: LayerNameProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(track.name);

  useEffect(() => {
    if (!editing) {
      setDraft(track.name);
    }
  }, [editing, track.name]);

  const commit = () => {
    const next = draft.trim();
    setEditing(false);
    if (next && next !== track.name) {
      onRename(next.slice(0, 40));
    } else {
      setDraft(track.name);
    }
  };

  if (!editing) {
    return (
      <span
        className="editor-layer-name"
        title="Doble clic para renombrar"
        onDoubleClick={(event) => {
          event.stopPropagation();
          setEditing(true);
        }}
      >
        {track.name}
      </span>
    );
  }

  return (
    <input
      className="editor-layer-name-input"
      value={draft}
      autoFocus
      maxLength={40}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          setDraft(track.name);
          setEditing(false);
        }
      }}
    />
  );
}

export function EditorLayers({
  project,
  activeTrackId,
  thumbnails,
  onSelectTrack,
  onAddTrack,
  onRemoveTrack,
  onRenameTrack,
  onToggleTrackHidden,
  onToggleTrackLocked,
  onSetTrackOpacity,
  onOpacityStart,
  onMoveTrack,
}: Props) {
  const opacityTouched = useRef(false);
  const orderedTracks = [...project.videoTracks].reverse();
  const activeTrack =
    project.videoTracks.find((track) => track.id === activeTrackId) ??
    project.videoTracks[project.videoTracks.length - 1] ??
    null;

  return (
    <div className="editor-layers">
      <div className="editor-layers-actions">
        <button
          type="button"
          className="secondary-button compact"
          onClick={onAddTrack}
        >
          <IconPlus size={14} /> Nueva capa
        </button>
      </div>

      <div className="editor-layers-list">
        {orderedTracks.map((track) => {
          const index = project.videoTracks.findIndex(
            (item) => item.id === track.id,
          );
          const isBase = index === 0;
          const clips = project.clips.filter(
            (clip) => clip.trackId === track.id,
          );
          const firstClip = [...clips].sort(
            (left, right) => left.startSec - right.startSec,
          )[0];
          const asset = firstClip
            ? findAsset(project, firstClip.assetId)
            : null;
          const thumb = asset ? thumbnails[asset.id] : null;
          const active = track.id === activeTrackId;

          return (
            <article
              key={track.id}
              className={`editor-layer-row ${active ? "is-active" : ""} ${
                track.hidden ? "is-hidden" : ""
              } ${track.locked ? "is-locked" : ""}`}
              onClick={() => onSelectTrack(track.id)}
            >
              <div className="editor-layer-thumb">
                {thumb ? <img src={thumb} alt="" /> : <IconVideo size={16} />}
              </div>

              <div className="editor-layer-main">
                <div className="editor-layer-title">
                  <LayerName
                    track={track}
                    onRename={(name) => onRenameTrack(track.id, name)}
                  />
                  {isBase && <span className="editor-layer-base">Base</span>}
                </div>
                <div className="editor-layer-meta">
                  {clips.length}{" "}
                  {clips.length === 1 ? "clip" : "clips"}
                  {track.hidden
                    ? " · oculta"
                    : track.locked
                      ? " · bloqueada"
                      : ""}
                </div>
              </div>

              <div className="editor-layer-actions">
                <button
                  type="button"
                  className="icon-button mini"
                  title={track.hidden ? "Mostrar capa" : "Ocultar capa"}
                  aria-label={
                    track.hidden ? "Mostrar capa" : "Ocultar capa"
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleTrackHidden(track.id);
                  }}
                >
                  {track.hidden ? (
                    <IconEyeOff size={13} />
                  ) : (
                    <IconEye size={13} />
                  )}
                </button>
                <button
                  type="button"
                  className={`icon-button mini ${
                    track.locked ? "is-locked" : ""
                  }`}
                  title={track.locked ? "Desbloquear capa" : "Bloquear capa"}
                  aria-label={
                    track.locked ? "Desbloquear capa" : "Bloquear capa"
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleTrackLocked(track.id);
                  }}
                >
                  {track.locked ? (
                    <IconLock size={13} />
                  ) : (
                    <IconUnlock size={13} />
                  )}
                </button>
              </div>

              {!isBase && (
                <div className="editor-layer-order">
                  <button
                    type="button"
                    className="icon-button mini"
                    title="Subir capa"
                    aria-label="Subir capa"
                    disabled={index >= project.videoTracks.length - 1}
                    onClick={(event) => {
                      event.stopPropagation();
                      onMoveTrack(track.id, "up");
                    }}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="icon-button mini"
                    title="Bajar capa"
                    aria-label="Bajar capa"
                    disabled={index <= 1}
                    onClick={(event) => {
                      event.stopPropagation();
                      onMoveTrack(track.id, "down");
                    }}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="icon-button mini editor-layer-remove"
                    title="Eliminar capa"
                    aria-label="Eliminar capa"
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemoveTrack(track.id);
                    }}
                  >
                    <IconTrash size={13} />
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {activeTrack && (
        <div className="editor-layer-opacity">
          <div className="editor-layer-opacity-head">
            <span>Opacidad · {activeTrack.name}</span>
            <strong>{Math.round(activeTrack.opacity * 100)}%</strong>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round(activeTrack.opacity * 100)}
            onFocus={() => {
              opacityTouched.current = false;
            }}
            onBlur={() => {
              opacityTouched.current = false;
            }}
            onChange={(event) => {
              if (!opacityTouched.current) {
                opacityTouched.current = true;
                onOpacityStart();
              }
              onSetTrackOpacity(
                activeTrack.id,
                Number(event.target.value) / 100,
              );
            }}
            aria-label={`Opacidad de ${activeTrack.name}`}
          />
        </div>
      )}

      <div className="editor-library-foot">
        V1 es la capa base. Las capas superiores se dibujan encima.
      </div>
    </div>
  );
}
