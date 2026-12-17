#!/usr/bin/env bash
set -euo pipefail

# Compara un archivo distorsionado contra su referencia con VMAF.
# Uso:
#   ./lab/vmaf.sh salida.mp4 original.mp4 [salida.json]
#
# Necesita un FFmpeg con libvmaf. Si el `ffmpeg` del PATH no lo tiene:
#   FFMPEG=/ruta/a/ffmpeg-con-libvmaf ./lab/vmaf.sh salida.mp4 original.mp4
#
# El filtro setparams fuerza BT.709 en ambos videos. Sin esto, una fuente sin
# metadatos de color y una salida etiquetada BT.709 se comparan con matrices
# distintas y VMAF puede caer de 98 a 57 sin que la calidad haya cambiado.

DIST="${1:?uso: $0 <distorsionado> <referencia> [salida.json]}"
REF="${2:?uso: $0 <distorsionado> <referencia> [salida.json]}"
OUT="${3:-/tmp/vc-vmaf.json}"
FFMPEG="${FFMPEG:-ffmpeg}"

SET="setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"

"$FFMPEG" -hide_banner -loglevel error -nostats \
  -i "$DIST" -i "$REF" \
  -lavfi "[0:v]$SET[dist];[1:v]$SET[ref];[dist][ref]libvmaf=log_path=$OUT:log_fmt=json" \
  -f null -

python3 - "$OUT" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
metrics = data.get("pooled_metrics", {}).get("vmaf", {})
print(
    "VMAF "
    f"mean={metrics.get('mean', 0):.2f} "
    f"min={metrics.get('min', 0):.2f} "
    f"max={metrics.get('max', 0):.2f}"
)
PY
