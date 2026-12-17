#!/usr/bin/env bash
# ===========================================================================
# deploy.sh — construye, publica y despliega VC (landing + instalador .deb).
#
# Uso:
#   ./deploy.sh            # tag auto-incremental (último + 1)
#   ./deploy.sh 7          # usar un tag concreto
#
# Flujo:
#   1. Verifica docker, helm, kubectl, node, curl y sesión de Docker Hub
#   2. Localiza el instalador VC_<versión>_amd64.deb (solo se aloja en el clúster)
#   3. Prepara un contexto limpio con la landing, el .deb y nginx.conf
#   4. Genera downloads/latest.json (versión, tamaño y SHA-256)
#   5. docker build → gmr27/videocoder:<tag> (+ :latest) y docker push
#   6. helm upgrade --install en el namespace videocoder
#   7. Espera rollout y certificado TLS, y verifica el sitio y la descarga
#
# El sitio es estático: no hay base de datos, secretos ni PVC que conservar.
# El código fuente vive en GitHub; el instalador .deb nunca se sube a GitHub.
# ===========================================================================
set -euo pipefail

# --- Configuración ---------------------------------------------------------
REPO="gmr27/videocoder"
NAMESPACE="videocoder"
RELEASE="videocoder"
HOST="videocoder.iguzman.com.mx"
URL="https://videocoder.iguzman.com.mx"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHART_DIR="$ROOT_DIR/helm/videocoder"
TAG_FILE="$ROOT_DIR/.deploy-tag"

# --- Colores ---------------------------------------------------------------
verde()    { printf '\033[32m%s\033[0m\n' "$*"; }
amarillo() { printf '\033[33m%s\033[0m\n' "$*"; }
rojo()     { printf '\033[31m%s\033[0m\n' "$*" >&2; }

# --- Requisitos -------------------------------------------------------------
for cmd in docker helm kubectl node curl sha256sum; do
    command -v "$cmd" >/dev/null 2>&1 || { rojo "Falta '$cmd' en el PATH."; exit 1; }
done

if ! grep -q '"auths"' "$HOME/.docker/config.json" 2>/dev/null \
   || grep -q '"auths"[[:space:]]*:[[:space:]]*{}' "$HOME/.docker/config.json" 2>/dev/null; then
    rojo "No hay credenciales de Docker Hub. Ejecuta primero:  docker login"
    exit 1
fi

[[ -f "$ROOT_DIR/landing/index.html" ]]  || { rojo "Falta landing/index.html"; exit 1; }
[[ -f "$ROOT_DIR/landing/styles.css" ]] || { rojo "Falta landing/styles.css"; exit 1; }

# --- Versión e instalador ---------------------------------------------------
APP_VERSION="$(node -p "require('${ROOT_DIR}/apps/desktop/src-tauri/tauri.conf.json').version" 2>/dev/null || true)"
[[ "$APP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || { rojo "No se pudo leer la versión de apps/desktop/src-tauri/tauri.conf.json"; exit 1; }
DEB_NAME="VC_${APP_VERSION}_amd64.deb"

DEB_SOURCE=""
for candidate in \
    "$ROOT_DIR/landing/downloads/$DEB_NAME" \
    "$ROOT_DIR/apps/desktop/src-tauri/target/release/bundle/deb/$DEB_NAME"; do
    if [[ -f "$candidate" ]]; then
        DEB_SOURCE="$candidate"
        break
    fi
done
if [[ -z "$DEB_SOURCE" ]]; then
    rojo "Falta el instalador $DEB_NAME."
    rojo "Compílalo primero:  cd apps/desktop && npm run tauri build -- --bundles deb"
    rojo "Después cópialo a landing/downloads/$DEB_NAME (o déjalo en target/release/bundle/deb/)."
    exit 1
fi

# --- Tag --------------------------------------------------------------------
if [[ $# -ge 1 ]]; then
    TAG="$1"
    [[ "$TAG" =~ ^[A-Za-z0-9._-]+$ ]] || { rojo "Tag inválido: $TAG"; exit 1; }
else
    ULTIMO=0
    [[ -f "$TAG_FILE" ]] && ULTIMO="$(cat "$TAG_FILE")"
    [[ "$ULTIMO" =~ ^[0-9]+$ ]] || ULTIMO=0
    TAG=$((ULTIMO + 1))
fi
verde "==> Versión de VC: $APP_VERSION · tag de imagen: $TAG"

# --- Namespace --------------------------------------------------------------
kubectl get namespace "$NAMESPACE" >/dev/null 2>&1 \
    || kubectl create namespace "$NAMESPACE"

# --- Contexto de build ------------------------------------------------------
CONTEXTO="$(mktemp -d "${TMPDIR:-/tmp}/videocoder-deploy.XXXXXX")"
DESCARGADO="$(mktemp "${TMPDIR:-/tmp}/videocoder-deb.XXXXXX")"
trap 'rm -rf "$CONTEXTO" "$DESCARGADO"' EXIT

mkdir -p "$CONTEXTO/html/downloads"
cp "$ROOT_DIR/landing/index.html" "$CONTEXTO/html/index.html"
cp "$ROOT_DIR/landing/styles.css" "$CONTEXTO/html/styles.css"
# Otros recursos estáticos de la landing (imágenes, fuentes, iconos…), sin los
# archivos de desarrollo ni la carpeta de descargas local.
find "$ROOT_DIR/landing" -maxdepth 1 -type f \
    ! -name 'index.html' ! -name 'styles.css' \
    ! -name 'README.md' ! -name 'tailwind.config.js' \
    -exec cp {} "$CONTEXTO/html/" \;
cp "$ROOT_DIR/docker/nginx.conf" "$CONTEXTO/nginx.conf"
cp "$DEB_SOURCE" "$CONTEXTO/html/downloads/$DEB_NAME"

DEB_SHA="$(sha256sum "$CONTEXTO/html/downloads/$DEB_NAME" | awk '{print $1}')"
DEB_SIZE="$(stat -c %s "$CONTEXTO/html/downloads/$DEB_NAME")"
verde "==> Instalador incluido: $DEB_NAME ($(du -h "$DEB_SOURCE" | cut -f1), sha256 ${DEB_SHA:0:12}…)"

PUBLIC_URL="$URL" APP_VERSION="$APP_VERSION" DEB_NAME="$DEB_NAME" \
DEB_SHA="$DEB_SHA" DEB_SIZE="$DEB_SIZE" CONTEXTO="$CONTEXTO" \
node <<'NODE'
const fs = require("fs");
const path = require("path");

const env = process.env;
const base = env.PUBLIC_URL.replace(/\/$/, "");
const manifest = {
  name: "VC",
  version: env.APP_VERSION,
  platform: "linux-x86_64",
  publishedAt: new Date().toISOString(),
  downloads: {
    deb: {
      url: `${base}/downloads/${env.DEB_NAME}`,
      file: env.DEB_NAME,
      size: Number(env.DEB_SIZE),
      sha256: env.DEB_SHA,
    },
  },
};

const target = path.join(env.CONTEXTO, "html", "downloads", "latest.json");
fs.writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
NODE

# Mantener appVersion del chart sincronizada con la app.
sed -i "s/^appVersion:.*/appVersion: \"$APP_VERSION\"/" "$CHART_DIR/Chart.yaml"

# --- Build ------------------------------------------------------------------
COMMIT="$(git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo sin-git)"
FECHA_BUILD="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

verde "==> Construyendo imagen $REPO:$TAG..."
docker build \
    -f "$ROOT_DIR/docker/Dockerfile" \
    --label "org.opencontainers.image.revision=$COMMIT" \
    --label "org.opencontainers.image.version=$APP_VERSION" \
    --label "org.opencontainers.image.created=$FECHA_BUILD" \
    --label "org.opencontainers.image.title=videocoder" \
    -t "$REPO:$TAG" \
    -t "$REPO:latest" \
    "$CONTEXTO"

# --- Push -------------------------------------------------------------------
verde "==> Subiendo a Docker Hub..."
docker push "$REPO:$TAG"
docker push "$REPO:latest"

# --- Deploy -----------------------------------------------------------------
verde "==> Desplegando con Helm en el namespace '$NAMESPACE'..."
helm upgrade --install "$RELEASE" "$CHART_DIR" \
    --namespace "$NAMESPACE" \
    --create-namespace \
    -f "$CHART_DIR/values.yaml" \
    --set-string image.tag="$TAG" \
    --timeout 10m

echo "$TAG" > "$TAG_FILE"

# --- Verificación -----------------------------------------------------------
verde "==> Esperando el rollout..."
kubectl rollout status deployment/videocoder -n "$NAMESPACE" --timeout=180s

verde "==> Esperando el certificado TLS..."
kubectl wait --for=condition=Ready certificate/videocoder-cert -n "$NAMESPACE" --timeout=300s 2>/dev/null \
    || amarillo "    El certificado aún puede estar emitiéndose; revisa: kubectl get certificate -n $NAMESPACE"

echo
verde "==> Despliegue completado. Estado actual:"
kubectl get pods,svc,ingress,certificate -n "$NAMESPACE"
echo

if [[ "$(curl -fsS --max-time 10 "$URL/healthz" 2>/dev/null || true)" == "ok" ]]; then
    verde "==> Sitio respondiendo en $URL"
else
    amarillo "==> El sitio aún no responde por HTTPS; revisa DNS, Ingress y certificado."
fi

if [[ "$(curl -fsS -o /dev/null -w '%{http_code}' --max-time 10 "$URL/" 2>/dev/null || true)" == "200" ]]; then
    verde "==> Portada OK (200)"
else
    amarillo "==> La portada no respondió 200."
fi

if MANIFEST="$(curl -fsS --max-time 10 "$URL/downloads/latest.json" 2>/dev/null)"; then
    if printf '%s' "$MANIFEST" | grep -q "\"version\": \"$APP_VERSION\""; then
        verde "==> Manifiesto latest.json sirviendo v$APP_VERSION"
    else
        amarillo "==> latest.json no coincide con la versión $APP_VERSION."
    fi
else
    amarillo "==> No se pudo leer $URL/downloads/latest.json"
fi

if curl -fsSL --max-time 90 "$URL/downloads/$DEB_NAME" -o "$DESCARGADO" 2>/dev/null; then
    REMOTE_SHA="$(sha256sum "$DESCARGADO" | awk '{print $1}')"
    if [[ "$REMOTE_SHA" == "$DEB_SHA" ]]; then
        verde "==> Instalador verificado: $URL/downloads/$DEB_NAME ($DEB_SIZE bytes, sha256 correcto)"
    else
        rojo "==> El instalador descargado no coincide en SHA-256 (local $DEB_SHA, remoto $REMOTE_SHA)."
    fi
else
    amarillo "==> No se pudo descargar $URL/downloads/$DEB_NAME"
fi

echo
verde "URL: $URL"
verde "Instalador: $URL/downloads/$DEB_NAME"
