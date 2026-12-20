# Laboratorio de seguimiento de zonas

Este laboratorio valida el motor de seguimiento (`crates/vc-core/src/tracking/`)
y su exportación. Los clips **no se versionan** en el repositorio.

## Pruebas automáticas

```bash
cargo test -p vc-core tracking          # motor: geometría, flujo, RANSAC, parada
cargo test -p vc-core --test tracking_export
```

`tracking_export` genera un video con un cuadrado blanco que se mueve 4 px por
fotograma, lo exporta de verdad con FFmpeg y comprueba **fotograma a
fotograma** que nunca asoma:

| Caso | Qué cubre |
| --- | --- |
| Clip entero | Capa de color sólido sobre la zona |
| Recorte entre fotogramas | Inicio del clip a mitad de un fotograma |
| Cámara lenta y rampa | La capa va antes de la velocidad |
| Espejo y PiP | La capa va antes del encuadre |
| Video de celular | Archivo girado con metadato de rotación |
| Inversión | Se tapa todo menos la zona |
| Desenfoque y pixelado | El cuadrado se disuelve y el resto no cambia |
| Imagen | Sigue a la zona y se ve derecha aunque el clip esté en espejo |
| Gráfico anclado | Recorrido de un gráfico dibujado a tamaño de lienzo |

El guion ASS de los títulos anclados se prueba en `editor.rs`
(`anchored_title_writes_one_event_per_frame`).

## Precisión del motor

`synthetic.py` crea un clip 1080p de 150 fotogramas en el que una zona con
textura se traslada, gira y escala, con las esquinas reales de cada fotograma.
`error.py` compara el resultado de `vc track` con esa verdad.

```bash
cargo build --release -p vc-cli
python3 lab/tracking/synthetic.py /tmp/vc-track/rot.mp4
target/release/vc track /tmp/vc-track/rot.mp4 \
  --zone=0.1667,0.3704,0.1667,0.1852 --from 0 --to 5 --json \
  | python3 lab/tracking/error.py /tmp/vc-track/rot.mp4
```

Resultado medido (12 hilos, 2026-12):

| Modo | Error medio | Error máximo | Velocidad |
| --- | --- | --- | --- |
| Objeto | 0.53 px | 0.64 px | ~73 fps |
| Superficie | 0.54 px | 0.64 px | ~73 fps |

Seguir hacia atrás da el mismo resultado que hacia adelante (diferencia máxima
0.02 px).

## Vista previa frente a exportación

La vista previa compone las zonas en Canvas 2D (`trackingPreview.ts`) y la
exportación en Rust + FFmpeg (`tracking/render.rs`). Se compararon píxel a
píxel en **WebKitGTK**, el motor de la app, para pixelado, desenfoque, borde
suave, inversión, imagen con perspectiva y elipse: la diferencia media es de
3–4 niveles sobre 255, la de la compresión del archivo exportado.

WebKitGTK no implementa `ctx.filter`, así que el desenfoque y el borde suave de
la vista previa se calculan a mano sobre una imagen reducida, con tres medias
móviles por eje (casi una gaussiana).

Los títulos y gráficos anclados no repiten el cálculo en Rust: el editor guarda
su recorrido fotograma a fotograma (`anchorPath`) al mandar el proyecto a la
cola, con las mismas funciones que la vista previa. Se comprobó que una forma
anclada tapa el objetivo con recorte, espejo, giro de 90° y 270°, PiP, zoom y
movimiento animados, cámara lenta y rampa de velocidad.

## Detalles de FFmpeg que importan

- **Matroska guarda milisegundos.** Una capa a 29,97 fps llega hasta medio
  milisegundo tarde. Cada capa va **un cuarto de fotograma por delante** del
  video: así `overlay` elige la buena tanto si toma la anterior como la más
  cercana (este FFmpeg hace lo segundo en algunos grafos).
- **`format` tras un `scale` con `eval=frame` congela el tamaño.** Por eso la
  opacidad animada se aplica antes del escalado. Antes de este cambio el zoom
  animado no se veía en la exportación.
- **Las rampas de velocidad** se aplican con una sola expresión `setpts` por
  tramos. Cortarlas en 24 trozos con su propio `fps` redondeaba cada trozo y el
  video se desfasaba hasta varios fotogramas respecto al audio.
- `alphamerge` sigue emitiendo mientras dure la máscara; el `overlay` de la capa
  usa `shortest=1` para no alargar el clip.

## Pendiente

- Probar en la app de escritorio (`npm run tauri dev`): hasta ahora la interfaz
  se ha probado en Chromium con Tauri simulado y el dibujo en WebKitGTK.
- Clips reales: caras, placas en movimiento, pantallas con reflejos.
