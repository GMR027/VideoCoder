import { IconLoader, IconUpload } from "./Icons";

type Props = {
  dragging: boolean;
  loading: boolean;
  onPick: () => void;
};

export function DropZone({ dragging, loading, onPick }: Props) {
  return (
    <div
      className={`dropzone ${dragging ? "is-dragging" : ""} ${loading ? "is-loading" : ""}`}
      role="button"
      tabIndex={0}
      aria-busy={loading}
      onClick={() => {
        if (!loading) {
          onPick();
        }
      }}
      onKeyDown={(event) => {
        if (!loading && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onPick();
        }
      }}
    >
      <div className="dropzone-icon">
        {loading ? <IconLoader className="spin" size={27} /> : <IconUpload size={27} />}
      </div>
      <div className="dropzone-title">
        {loading ? "Leyendo video…" : dragging ? "Suelta el video" : "Arrastra tu video aquí"}
      </div>
      <div className="dropzone-sub">
        {loading ? "Estamos preparando la vista previa" : "o haz clic para elegir un archivo"}
      </div>
      <div className="dropzone-formats">MP4 · MOV · MKV · WEBM · AVI</div>
    </div>
  );
}
