import { useState } from "react";
import type { DonePayload, EncodePlan } from "../types";
import { fileName, formatBytes, formatDuration } from "../lib/format";
import {
  IconCheck,
  IconCheckCircle,
  IconFolder,
  IconPlay,
  IconScissors,
  IconSpark,
  IconUpload,
} from "./Icons";
import { UploadValidationDialog } from "./UploadValidationDialog";
import { VmafPanel, type VmafRequest } from "./VmafPanel";

type Props = {
  done: DonePayload;
  plan: EncodePlan;
  onOpenFolder: () => void;
  onPreview: () => void;
  onEdit: () => void;
  onAnother: () => void;
  vmafRequest?: VmafRequest | null;
  vmafDisabledReason?: string | null;
};

export function ResultCard({
  done,
  plan,
  onOpenFolder,
  onPreview,
  onEdit,
  onAnother,
  vmafRequest = null,
  vmafDisabledReason = null,
}: Props) {
  const [uploadOpen, setUploadOpen] = useState(false);
  const tips = checklistFor(plan);
  const canValidateUpload =
    !plan.hdr &&
    ["youtube", "instagram", "tiktok", "facebook"].includes(plan.platform);

  return (
    <section className="panel result-card">
      <div className="result-icon">
        <IconCheckCircle size={34} />
      </div>
      <h2 className="result-title">Tu video está listo</h2>
      <p className="result-sub">
        Máster de subida creado. La plataforma hará su propia compresión desde
        este archivo.
      </p>

      <div className="result-file">
        <div className="result-file-info">
          <div className="result-file-name">{fileName(done.outputPath)}</div>
          <div className="result-file-meta">
            {formatBytes(done.sizeBytes)} · {plan.width}×{plan.height} ·{" "}
            {formatDuration(done.elapsedSec)}
          </div>
        </div>
        <button
          type="button"
          className="result-preview"
          onClick={onPreview}
          title="Reproducir resultado"
        >
          <IconPlay size={13} /> Ver
        </button>
      </div>

      {vmafRequest && (
        <VmafPanel
          request={vmafRequest}
          disabledReason={vmafDisabledReason}
        />
      )}

      <div className="checklist">
        {tips.map((tip) => (
          <div className="checklist-item" key={tip}>
            <IconCheck size={14} />
            <span>{tip}</span>
          </div>
        ))}
      </div>

      <div className="button-row">
        <button
          type="button"
          className="primary-button small"
          onClick={onOpenFolder}
        >
          <IconFolder size={16} /> Abrir carpeta
        </button>
        <button type="button" className="secondary-button" onClick={onEdit}>
          <IconScissors size={15} /> Editar
        </button>
        <button type="button" className="secondary-button" onClick={onAnother}>
          <IconSpark size={15} /> Preparar otro
        </button>
        {canValidateUpload && (
          <button
            type="button"
            className="secondary-button"
            onClick={() => setUploadOpen(true)}
            title="Descargar la versión publicada y compararla con este máster"
          >
            <IconUpload size={15} /> Validar tras publicar
          </button>
        )}
      </div>

      {uploadOpen && (
        <UploadValidationDialog
          masterPath={done.outputPath}
          presetLabel={plan.presetLabel}
          onClose={() => setUploadOpen(false)}
        />
      )}
    </section>
  );
}

function checklistFor(plan: EncodePlan): string[] {
  const vertical = plan.height > plan.width;

  switch (plan.platform) {
    case "youtube":
      return [
        "Sube el MP4 tal cual, sin volver a editarlo.",
        "No lo envíes por WhatsApp ni Telegram: se recomprime.",
        vertical
          ? "Es vertical: YouTube lo tratará como Short."
          : "Si es 4K, YouTube usará VP9/AV1 y más bitrate.",
      ];
    case "instagram":
      return [
        "Activa Ajustes → Calidad de medios → Subir con la mejor calidad.",
        "Sube por Wi-Fi y evita el editor de Instagram.",
        vertical
          ? "El archivo ya tiene el 9:16 y el bitrate para Reels."
          : "El archivo ya tiene el 16:9 y el bitrate para el feed.",
      ];
    case "tiktok":
      return [
        "Sube desde la app de TikTok, no desde el navegador.",
        "Evita editarlo de nuevo dentro de TikTok.",
        vertical
          ? "Si el video es largo, el bitrate ya se ajustó al límite."
          : "TikTok puede mostrar el formato horizontal con barras.",
      ];
    case "facebook":
      return [
        "Sube el archivo original; evita el recorte automático.",
        vertical
          ? "Para Reels, mantén el 9:16."
          : "El formato horizontal está listo para el feed.",
        "Facebook reencodifica: este máster le da margen.",
      ];
    case "whatsapp":
      if (!vertical) {
        return [
          "Envíalo como video o documento; el formato horizontal ya está listo.",
          "WhatsApp recompresiona el video; este máster le da margen.",
          "Si lo quieres como Estado, prepara una versión vertical.",
        ];
      }
      return [
        "Súbelo como Estado; WhatsApp muestra hasta 90 segundos.",
        "El archivo ya está en 9:16 y H.264 para máxima compatibilidad.",
        "WhatsApp recompresiona el Estado; evita reenviarlo varias veces.",
      ];
    default:
      return [
        "Este archivo es para guardar, no para subir.",
        "HEVC reduce el tamaño manteniendo el detalle.",
        "Si lo necesitas para una red, vuelve a prepararlo en modo social.",
      ];
  }
}
