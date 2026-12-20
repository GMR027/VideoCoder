#!/usr/bin/env bash
# Mide tiempo, bitrate y VMAF de los códecs de Archivo, y la vibración residual
# de la estabilización, con clips propios. No escribe nada en el repositorio.
#
#   lab/bench.sh clip.mp4@5 otro.mp4@12        # @segundo de inicio (opcional)
#   DUR=2 AV1_CRF="28 32" HEVC_CRF="" lab/bench.sh clip.mp4
#   STAB=1 AV1_CRF="" HEVC_CRF="" lab/bench.sh clip.mp4@5
#
# Variables: DUR (s), AV1_CRF, HEVC_CRF, STAB, FFMPEG, VMAF_FFMPEG, VC.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
ffmpeg="${FFMPEG:-/usr/bin/ffmpeg}"
vmaf_ffmpeg="${VMAF_FFMPEG:-$HOME/.local/bin/ffmpeg}"
vc="${VC:-$root/target/debug/vc}"
dur="${DUR:-1}"
av1_crf="${AV1_CRF-28 32 36}"
hevc_crf="${HEVC_CRF-20 22 24}"
detect="vidstabdetect=shakiness=6:accuracy=12:stepsize=6:mincontrast=0.25"

if [ "$#" -eq 0 ]; then
  sed -n '2,10p' "$0"
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

measure() { # etiqueta argumentos-de-encoder...
  local label="$1" begin end bits score
  shift
  begin=$(date +%s.%N)
  "$ffmpeg" -v error -y -i "$work/ref.mkv" -an "$@" -f matroska "$work/out.mkv" 2>"$work/log" \
    || { tail -5 "$work/log" >&2; return 1; }
  end=$(date +%s.%N)
  bits=$(($(stat -c %s "$work/out.mkv") * 8))
  # setpts=N empareja por número de fotograma: los tiempos de MKV se redondean.
  score=$("$vmaf_ffmpeg" -hide_banner -nostats -i "$work/out.mkv" -i "$work/ref.mkv" -filter_complex \
    "[0:v]setpts=N,format=yuv420p[d];[1:v]setpts=N,format=yuv420p[r];[d][r]libvmaf=n_threads=$(nproc):n_subsample=3" \
    -f null - 2>&1 | sed -n 's/.*VMAF score: //p')
  LC_ALL=C awk -v l="$label" -v t="$(echo "$end - $begin" | bc)" -v b="$bits" -v d="$dur" -v s="${score:-0}" \
    'BEGIN { printf "  %-14s %6.1f s  %6.1f Mbps  VMAF %.1f\n", l, t, b / d / 1e6, s }'
}

# Media del cambio de movimiento entre fotogramas, en píxeles a 1080p.
jitter() {
  "$ffmpeg" -v error -y -i "$1" -an -vf "scale=1920:1080:flags=area,$detect:result=$work/q.trf" -f null -
  LC_ALL=C awk '/^Frame/ {
    n = split($0, m, /\(LM /); if (n < 2) next
    x = y = 0
    for (i = 2; i <= n; i++) { split(m[i], v, " "); x += v[1]; y += v[2] }
    x /= n - 1; y /= n - 1
    if (seen++) { total += sqrt((x - px)^2 + (y - py)^2); count++ }
    px = x; py = y
  } END { printf "%.2f px\n", count ? total / count : 0 }' "$work/q.trf"
}

for item in "$@"; do
  clip="${item%@*}"
  start=0
  [[ "$item" == *@* ]] && start="${item##*@}"
  echo "$(basename "$clip") @ ${start}s"
  if [ -n "$av1_crf$hevc_crf" ]; then
    "$ffmpeg" -v error -y -ss "$start" -i "$clip" -t "$dur" -an -vf scale=out_range=tv,format=yuv420p \
      -c:v libx264 -preset ultrafast -qp 0 "$work/ref.mkv"
  fi
  for crf in $av1_crf; do
    measure "AV1 crf $crf" -c:v libsvtav1 -preset 8 -crf "$crf" -g 300 -pix_fmt yuv420p10le
  done
  for crf in $hevc_crf; do
    measure "HEVC crf $crf" -c:v libx265 -preset slow -crf "$crf" -profile:v main10 -pix_fmt yuv420p10le \
      -x265-params keyint=300:open-gop=0
  done
  if [ -n "${STAB:-}" ]; then
    "$vc" encode "$clip" --preset youtube-1080p --stabilize balanced --trim-start "$start" \
      --trim-end "$(echo "$start + $dur" | bc)" --out "$work/stab.mp4" | tr '\r' '\n' | grep -E 'Estabiliz|Listo' | sed 's/^/  /'
    "$ffmpeg" -v error -y -ss "$start" -i "$clip" -t "$dur" -an -vf scale=1920:1080 \
      -c:v libx264 -preset ultrafast -qp 5 "$work/orig.mp4"
    echo "  vibración: original $(jitter "$work/orig.mp4") · estabilizado $(jitter "$work/stab.mp4")"
  fi
done
