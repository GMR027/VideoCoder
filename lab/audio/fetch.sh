#!/usr/bin/env bash
set -euo pipefail

# Descarga un fragmento de un video para el laboratorio de nivelación.
# Uso: ./fetch.sh <url> <inicio> <fin> <nombre>
# Ejemplo: ./fetch.sh "https://www.youtube.com/watch?v=R6MlUcmOul8" 00:02:00 00:03:00 tears
#
# Usa solo videos con licencia Creative Commons o de dominio público y no
# distribuyas los clips con la aplicación.

if ! command -v yt-dlp >/dev/null 2>&1; then
  echo "Falta yt-dlp. Instálalo con: python3 -m pip install --user yt-dlp" >&2
  exit 1
fi

url="${1:?URL requerida}"
start="${2:?Inicio requerido, por ejemplo 00:02:00}"
end="${3:?Fin requerido, por ejemplo 00:03:00}"
name="${4:?Nombre requerido}"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$root/corpus"

yt-dlp \
  -f "bv*[height<=720]+ba/b[height<=720]" \
  --download-sections "*${start}-${end}" \
  --force-keyframes-at-cuts \
  -o "$root/corpus/${name}.%(ext)s" \
  "$url"

ls -lh "$root/corpus/${name}."*
