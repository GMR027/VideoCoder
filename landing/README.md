# VC — Landing page

Landing page de **VC**, la suite local de vídeo y audio para Linux (Preparador,
Editor multipista y Estudio de audio).

Diseñada con **Google Stitch** (proyecto `VC — Landing page`,
`projects/15269011272218263270`, pantalla
`projects/15269011272218263270/screens/226db58e6f064a2b8a564cf4952a49c7`) y
preparada como página estática autónoma.

## Contenido

| Archivo | Descripción |
| --- | --- |
| `index.html` | Página completa (HTML + JS: menú móvil, acordeón FAQ y botón de copiar). |
| `styles.css` | Tailwind CSS compilado y minificado (sin CDN en producción). |
| `src/input.css` | Entrada de Tailwind + estilos propios (scroll, tipografía móvil, scrollbar). |
| `tailwind.config.js` | Tokens de color, tipografía y radios del sistema de diseño de Stitch. |
| `downloads/VC_0.1.0_amd64.deb` | Paquete `.deb` local (ignorado por git; se inyecta en la imagen del clúster al desplegar). |

## Ver en local

Abre `index.html` directamente o sírvelo en local:

```bash
python3 -m http.server 8080 -d landing
# http://localhost:8080
```

## Recompilar los estilos

Si editas clases de Tailwind en `index.html` o `src/input.css`:

```bash
cd landing
npx --yes tailwindcss@3.4.17 -c tailwind.config.js -i src/input.css -o styles.css --minify
```

## Publicar

La landing se publica **solo en el clúster** en
`https://videocoder.iguzman.com.mx`; el instalador se sirve desde el propio
clúster en `https://videocoder.iguzman.com.mx/downloads/VC_0.1.0_amd64.deb`
(el `.deb` no se sube a GitHub; está en `.gitignore`).

Desde la raíz del repositorio:

```bash
./deploy.sh
```

Los enlaces de descarga de `index.html` apuntan a la URL del clúster. Las
fuentes (Manrope e Inter) se cargan desde Google Fonts.

Para actualizar la descarga, compila el nuevo `.deb`, cópialo a
`landing/downloads/`, actualiza la versión en los textos y enlaces
(`download="VC_0.1.0_amd64.deb"`) y ejecuta `./deploy.sh`.

El código fuente se guarda en
[GitHub · GMR027/VideoCoder](https://github.com/GMR027/VideoCoder).
