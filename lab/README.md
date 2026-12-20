# Laboratorio de calidad

`bench.sh` mide tiempo, bitrate y VMAF de AV1 y HEVC, y la vibración residual de
la estabilización, con tus propios clips (`lab/bench.sh clip.mp4@5`).

El laboratorio de audio y nivelación de voz está en
[`lab/audio/README.md`](audio/README.md), y el del seguimiento de zonas en
[`lab/tracking/README.md`](tracking/README.md).

El objetivo del laboratorio es validar los presets con datos, no con intuición.
La app puede generar un archivo limpio, pero la calidad final depende de la
segunda compresión de cada plataforma.

## Corpus mínimo

20–30 clips propios, sin material de terceros:

- talking head con fondo detallado
- deporte o movimiento rápido
- grabación de pantalla con texto pequeño
- poca luz y sombras
- degradados de cielo o fondos oscuros
- texto sobreimpreso
- vertical 9:16 y horizontal 16:9
- HDR de iPhone, si está disponible

## Procedimiento

1. Exportar el clip con cada preset y encoder:

   ```bash
   cargo run -p vc-cli -- encode input.mp4 --preset instagram-reels --out reels.mp4
   cargo run -p vc-cli -- encode input.mp4 --preset youtube-1080p --out yt.mp4
   cargo run -p vc-cli -- encode input.mp4 --preset youtube-1080p --encoder libx264 --out yt-sw.mp4
   ```

2. Medir la calidad **antes de subir**:

   ```bash
   FFMPEG=/ruta/a/ffmpeg-con-libvmaf ./lab/vmaf.sh reels.mp4 input.mp4
   ```

3. Subir a cuentas de prueba en YouTube, Instagram, TikTok y Facebook.
   Usar la configuración de máxima calidad de cada app (por ejemplo, Instagram
   → Ajustes → Calidad de medios → Subir con la mejor calidad).

4. Descargar la versión servida por la plataforma (yt-dlp para YouTube y
   Facebook; para Instagram/TikTok, manual o herramientas no oficiales) y
   comparar contra el original.

5. Anotar: VMAF pre-subida, VMAF post-plataforma, tamaño, tiempo de codificación
   y cualquier artefacto visible.

## Criterios de aceptación

- VMAF pre-subida ≥ 95 en 1080p (idealmente 97–98).
- Caída post-plataforma ≤ 3 puntos frente a una referencia grabada en iPhone.
- Sin desincronización de audio.
- Color y contraste estables entre el original y la versión servida.
- El archivo se reproduce en la app de la plataforma sin errores.

## El detalle de los metadatos de color

En la primera medición, un clip de prueba sin metadatos de color obtuvo VMAF 57
mientras el archivo de salida, etiquetado BT.709, se veía prácticamente igual.
El problema era la comparación: FFmpeg aplicaba matrices distintas a cada
video. Al forzar BT.709 en ambos con `setparams`, el VMAF subió a 98.1 (VA-API)
y 98.7 (libx264).

Por eso `lab/vmaf.sh` siempre fuerza BT.709. Si algún día se añade HDR, habrá
que usar los metadatos del espacio de color correspondiente o convertir ambos
videos al mismo espacio antes de medir.

## Línea base actual

Clip sintético 1920×1080, 30 fps, 6 s, audio AAC:

| Encoder | Tamaño | VMAF vs original |
| --- | --- | --- |
| VA-API (AMD RX 6600) | 8.9 MB | 98.10 |
| libx264 CRF 16 | 7.6 MB | 98.74 |

La salida conserva BT.709, `yuv420p`, 30 fps CFR, audio AAC 48 kHz estéreo y
`moov` al principio (`faststart`).

## HDR

Para HDR10, HLG y Dolby Vision, ver [`hdr/README.md`](hdr/README.md).
`lab/vmaf.sh` fuerza BT.709 y **no sirve para HDR**; en HDR se valida la
metadata, la reproducción en un display HDR y la subida a YouTube.

## Advertencia

No automatizar subidas masivas ni usar cuentas ajenas. Las plataformas pueden
tratarlo como abuso y los ToS no lo permiten. El laboratorio se hace con clips
propios y cuentas de prueba.
