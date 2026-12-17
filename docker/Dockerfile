# ===========================================================================
# Dockerfile — VC (landing estática + descarga del instalador .deb)
#
# El contexto de build lo prepara deploy.sh: contiene `html/` con la landing,
# el instalador VC_<versión>_amd64.deb, `downloads/latest.json` y `nginx.conf`.
# El instalador vive solo en el clúster; GitHub guarda únicamente el código.
# ===========================================================================

FROM nginx:stable-alpine

LABEL org.opencontainers.image.title="videocoder" \
      org.opencontainers.image.description="VC · landing y descarga del instalador para Linux" \
      org.opencontainers.image.url="https://videocoder.iguzman.com.mx"

RUN rm -rf /usr/share/nginx/html/*

COPY html/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
