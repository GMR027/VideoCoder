# Despliegue de VC en el clúster

## URLs y recursos

- **Sitio:** https://videocoder.iguzman.com.mx
- **Instalador:** https://videocoder.iguzman.com.mx/downloads/VC_0.1.0_amd64.deb
- **Manifiesto:** https://videocoder.iguzman.com.mx/downloads/latest.json
- **Código fuente:** https://github.com/GMR027/VideoCoder
- Namespace: `videocoder`
- Release Helm: `videocoder`
- Imagen: `gmr27/videocoder:<tag>` y `gmr27/videocoder:latest`
- Ingress: clase `public`, TLS automático con `cert-manager` (`ClusterIssuer letsencrypt-prod`)

> VC es una app Tauri local-first. Lo que se publica en el clúster es su
> **landing pública y el instalador `.deb`**, no la app de escritorio.
>
> El **código fuente vive en GitHub**. El **instalador `.deb` se aloja solo en
> el clúster** (va dentro de la imagen nginx); nunca se sube a GitHub
> (`landing/downloads/*.deb` está en `.gitignore`).

No hay base de datos, secretos ni volúmenes persistentes: todo el sitio vive
en la imagen.

## Archivos

| Archivo | Función |
|---|---|
| `landing/` | HTML, CSS y configuración de Tailwind de la landing |
| `docker/Dockerfile` | nginx Alpine con la landing, el instalador y `nginx.conf` |
| `docker/nginx.conf` | Sitio estático, gzip, cachés, cabeceras y `/healthz` |
| `helm/videocoder/` | Chart con Deployment, Service e Ingress/TLS |
| `deploy.sh` | Compila, publica la imagen y despliega con Helm |
| `apps/desktop/src-tauri/tauri.conf.json` | Fuente de la versión de la app |

## Desplegar o actualizar

```bash
cd ~/Documentos/programacion/VC
./deploy.sh          # tag autoincremental (último + 1)
./deploy.sh 7        # o un tag explícito
```

El script:

1. Verifica Docker, Helm, kubectl, node, curl y la sesión de Docker Hub.
2. Lee la versión de `tauri.conf.json` y localiza `VC_<versión>_amd64.deb`
   (primero en `landing/downloads/`, luego en
   `apps/desktop/src-tauri/target/release/bundle/deb/`).
3. Prepara un contexto temporal limpio con la landing, el `.deb` y `nginx.conf`.
4. Calcula tamaño y SHA-256 del `.deb` y genera `downloads/latest.json`.
5. Construye y sube `gmr27/videocoder:<tag>` y `:latest`.
6. Ejecuta `helm upgrade --install` en el namespace `videocoder`.
7. Espera el rollout y el certificado TLS y verifica por HTTPS `/healthz`, la
   portada, `latest.json` y la descarga del instalador (tamaño y SHA-256).

## Publicar una nueva versión

```bash
# 1. Subir la versión en la app (package.json, tauri.conf.json, Cargo.toml)
cd apps/desktop
npm run tauri build -- --bundles deb

# 2. Actualizar textos de la landing si cambia la versión (3,3 MB, etc.),
#    copiar el instalador y desplegar
cp src-tauri/target/release/bundle/deb/VC_<versión>_amd64.deb ../../landing/downloads/
cd ../..
./deploy.sh

# 3. Guardar el código en GitHub
git add -A && git commit -m "VC <versión>" && git push
```

Los enlaces de descarga de la landing apuntan a
`https://videocoder.iguzman.com.mx/downloads/VC_0.1.0_amd64.deb`. Si cambia el
nombre del archivo, actualiza los enlaces de `landing/index.html` y reconstruye
los estilos:

```bash
cd landing
npx --yes tailwindcss@3.4.17 -c tailwind.config.js -i src/input.css -o styles.css --minify
```

## Verificación rápida

```bash
kubectl get pods,svc,ingress,certificate -n videocoder
helm list -n videocoder
curl -I https://videocoder.iguzman.com.mx/
curl -s  https://videocoder.iguzman.com.mx/healthz
curl -s  https://videocoder.iguzman.com.mx/downloads/latest.json
curl -I https://videocoder.iguzman.com.mx/downloads/VC_0.1.0_amd64.deb
```

## Rollback

```bash
# Volver a la revisión anterior de la imagen
kubectl rollout undo deployment/videocoder -n videocoder

# O fijar un tag concreto ya publicado
helm upgrade videocoder ./helm/videocoder \
  --namespace videocoder \
  -f helm/videocoder/values.yaml \
  --set-string image.tag=<tag-anterior>
```

## Notas

- TLS automático con `cert-manager`; el secreto es `videocoder-cert`.
- El DNS `*.iguzman.com.mx` ya resuelve al clúster a través de Cloudflare.
- Los cambios de contenido requieren un despliegue nuevo; no hay PVC que editar.
- `deploy.sh` no toca `cotizaciones` ni ningún otro namespace.
