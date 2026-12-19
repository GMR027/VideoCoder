# Laboratorio de estabilización de imagen

Este laboratorio valida el motor de estabilización (`vidstab` en 2 pasadas y
`deshake` como respaldo) con clips temblorosos reales y sintéticos. Los clips
**no se versionan** en el repositorio.

## Requisitos

- `ffmpeg` y `ffprobe` con `vidstabdetect` y `vidstabtransform` (paquete
  Ubuntu/Debian con `libvidstab`) y, opcionalmente, `deshake`.
- La app compila el motor en `crates/vc-core/src/stabilize.rs` y expone
  `Analizar vibración` en Individual, Lote y Editor.

Comprobación rápida del FFmpeg que usa la app:

```bash
/usr/bin/ffmpeg -hide_banner -filters | grep -E "vidstabdetect|vidstabtransform|deshake"
ffmpeg -hide_banner -h filter=vidstabdetect | head -30
```

> `vidstabdetect` guarda un `.trf` binario `TRF1` por defecto. La app no usa
> `fileformat=ascii` porque FFmpeg 6.x de Ubuntu no incluye esa opción; el
> analizador de VC lee tanto `TRF1` como ASCII.

## Clip sintético tembloroso

Genera un clip con una vibración sinusoidal conocida (movimiento de encuadre
de ±4/±1.5 px a 15 fps):

```bash
mkdir -p /tmp/vc-stab-lab
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=320x180:rate=30:duration=2" \
  -vf "crop=300:168:x='10+6*sin(37*t)':y='6+5*cos(43*t)'" \
  -c:v libx264 -pix_fmt yuv420p /tmp/vc-stab-lab/shaky.mp4
```

Flujo equivalente al de la app (mismos parámetros de detección fijos):

```bash
ffmpeg -hide_banner -loglevel error -y \
  -ss 0 -i /tmp/vc-stab-lab/shaky.mp4 -t 1.5 -an \
  -vf "vidstabdetect=shakiness=6:accuracy=12:stepsize=6:mincontrast=0.250:result='/tmp/vc-stab-lab/test.trf'" \
  -f null -

ffmpeg -hide_banner -loglevel error -y \
  -ss 0 -i /tmp/vc-stab-lab/shaky.mp4 -t 1.5 -an \
  -vf "vidstabtransform=input='/tmp/vc-stab-lab/test.trf':smoothing=15:optalgo=opt:maxshift=80:maxangle=0.035:crop=keep:relative=1:zoom=0.00:optzoom=1:zoomspeed=0.25:interpol=bicubic:tripod=0,scale=300:168,format=yuv420p" \
  -c:v libx264 /tmp/vc-stab-lab/stable.mp4
```

Prueba también el respaldo de una pasada:

```bash
ffmpeg -hide_banner -loglevel error -y -i /tmp/vc-stab-lab/shaky.mp4 \
  -vf "deshake=rx=16:ry=16:edge=mirror:blocksize=8:contrast=125:search=exhaustive,format=yuv420p" \
  -c:v libx264 /tmp/vc-stab-lab/deshake.mp4
```

## Pruebas automáticas

```bash
cargo test -p vc-core stabilize
cargo test -p vc-core
```

Los tests cubren:

- Selección de motor (`vidstab` → `deshake` → error claro).
- Presets y ajustes avanzados, incluido el modo trípode.
- Argumentos de detección y filtros de transformación/deshake.
- Lectura y métricas de `.trf` binario `TRF1` y ASCII, y sugerencia de preset.
- Inserción del filtro al inicio de la cadena en el preparador (simple, blur,
  watermark y encoder hardware) y por clip en el Editor.
- Ejecución real con FFmpeg del par `vidstabdetect` + `vidstabtransform` y de
  `deshake` si el binario está disponible.

## Checklist de validación manual

1. **Individual**: carga `shaky.mp4`, elige *Equilibrado* y pulsa
   *Analizar vibración*; revisa la sugerencia y prepara el video. La salida
   debe tener la misma duración, resolución y fps, y verse más estable.
2. **Caché**: pulsa *Preparar para todas las redes* con el mismo archivo y
   preset; la segunda exportación no debe repetir el mensaje de análisis en la
   primera pasada.
3. **Lote**: añade varios videos, aplica un preset por lote y comprueba que
   `queue.json` guarda `stabilization`; el estado por fila muestra la nota de
   estabilización. Prueba *Analizar vibración* y el chip de sugerencia por fila.
4. **Editor**: añade un video, activa *Estabilización de imagen* en el clip,
   exporta y comprueba que el graph incluye `vidstabtransform` antes de
   `setpts`/geometría/color. Prueba un clip con velocidad distinta de 1× y una
   rampa de velocidad.
5. **Errores**: con un clip inexistente o un FFmpeg sin `vidstab`/`deshake`,
   el trabajo debe quedar en error claro y no generar salida sin estabilizar.
6. **Cancelación**: cancela durante el análisis y durante la codificación;
   no deben quedar `.trf.tmp` ni archivos parciales.
7. **Calidad**: compara visualmente el original y la salida (recorte/zoom,
   bordes, detalle) y anota los presets recomendados para el README.
