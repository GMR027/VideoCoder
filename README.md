# VC — Preparador de video para redes

VC prepara videos para que la segunda compresión de YouTube, Instagram, TikTok,
Facebook y WhatsApp no destruya la calidad. No es un compresor agresivo: genera
un **máster de subida** limpio, con la resolución, el frame rate, el color y el
bitrate que cada plataforma espera.

Todo se procesa en el equipo. La app no sube videos a ningún servidor.

## Estado

- [x] Workspace Rust (`vc-core`, `vc-cli`)
- [x] Probe con `ffprobe`
- [x] Presets de subida y planner
- [x] Detección de encoders (NVENC, QSV, AMF, VA-API, software)
- [x] Codificación por hardware con fallback a software
- [x] App Tauri 2 + React
- [x] Cola de un trabajo con progreso, ETA y cancelación
- [x] Lote multi-destino: una entrada → YouTube, Instagram, TikTok, Facebook y WhatsApp
- [x] Lote persistente de varios archivos con un solo destino
- [x] Preset de WhatsApp (9:16 u 16:9, máx. 90 s)
- [x] Modo Nitidez máxima y reproductor integrado
- [x] Orientación horizontal/vertical y fondo difuminado
- [x] Recorte manual con timeline, filmstrip y proxy opcional
- [x] Logo propio y tema visual neutro
- [x] Editor multipista base: biblioteca, timeline, PiP y proyecto en blanco al iniciar
- [x] Editor: reproducción compuesta, audio mezclado y PiP arrastrable
- [x] Editor: exportación base con capas, audio y progreso
- [x] Editor y Estudio: guardar, abrir y recuperar proyectos (`.vcedit` y `.vcaudio`)
- [x] Editor: exportación H.264 por hardware con fallback automático a software
- [x] Editor: cola de exportaciones persistente con pausa, cancelación y reintentos
- [x] Editor: formatos MP4/MKV/WebM con H.264, H.265/HEVC, AV1 y VP9 (10 bits en HEVC y AV1); audio AAC/Opus/FLAC
- [x] Editor: recorte con handles y modal
- [x] Editor: audio multipista con fades, mute y mezcla
- [x] Editor: transiciones de video con crossfade de audio
- [x] Editor: títulos con estilo, posición y fades
- [x] Editor: capas con visibilidad, bloqueo, opacidad y orden
- [x] Editor: audio profesional (loudness, formas de onda, medidor, ducking, efectos de voz y normalización al exportar)
- [x] Preparador: nivelación de voz por lotes (presets, automático y normalización al target)
- [x] Estabilización de imagen (vidstab 2 pasadas + deshake) en Individual, Lote y Editor
- [x] Editor: inspector por pestañas (Clip, Audio/Efectos, Mezcla, Ducking, Estilo…)
- [x] Editor: retiming (velocidad 0.25×–4×, rampas por keyframes, freeze frame y ajuste a duración)
- [x] Editor: transformación animada (keyframes de PiP/opacidad, Ken Burns, recorte, espejo y rotación)
- [x] Editor: auto-reframe con seguimiento local del sujeto, guías y corrección manual
- [x] Editor: color y acabado (ajustes por clip, looks, LUT .cube, auto color y tonemapping HDR→SDR configurable)
- [x] Editor: recursos gráficos (stickers, formas, lower thirds, barra de progreso, GIF/APNG/WebP animado y chroma key)
- [x] Editor: animación de stickers y gráficos con presets y keyframes (rebotes, latidos, giros, deslizamientos, curvas)
- [x] Biblioteca permanente de recursos (video, imagen, audio, LUT y fuentes) reutilizable entre proyectos
- [x] Marca de agua / logo global en el preparador y en el Editor
- [x] Editor: dividir clips, navegación por frames, marcas I/O y ripple delete
- [x] Editor: lienzo configurable con resolución, fps y modo automático
- [x] Editor: imágenes JPG, PNG y WebP con transparencia
- [x] Editor: presets de exportación para redes sociales
- [x] HDR pass-through para YouTube (HDR10/HLG; VA-API y libx265)
- [x] Miniatura, metadata, encuadre rellenar/encajar
- [x] Interfaz de escritorio afinada con el sistema de diseño de Google Stitch
- [x] Paquete `.deb` para Ubuntu/Debian
- [x] VMAF integrado en la UI (análisis bajo demanda)
- [x] Motor de calidad: usa el original aunque se abra el proxy LRV/LRF de la cámara, YouTube en 4K con fuentes ≥1440p, escalado al destino, x264/x265/SVT-AV1 con presets lentos y ajustes psicovisuales
- [x] Calidad por video (VMAF): prueba muestras con varios CRF y elige el archivo más ligero que cumple el objetivo
- [x] Mejoras de imagen: limpieza de ruido según el ruido medido, nitidez adaptativa (CAS), deband y color suave
- [x] IA local (ncnn-Vulkan, AMD/NVIDIA/Intel): superresolución Real-ESRGAN e interpolación RIFE a 60/120 fps, descarga bajo demanda verificada con SHA-256
- [x] Editor: la exportación usa el mismo motor (preset por velocidad, mejoras de imagen, búsqueda VMAF sobre muestras de la composición e IA local sobre la composición montada)
- [x] Estudio: grabación de voz en pista, quitar silencios, auto-ducking voz/música, igualar niveles entre clips, de-esser y puerta de ruido
- [x] Lote: dos trabajos a la vez con reparto GPU/CPU; en modo Rápido, si la GPU está ocupada el siguiente video va por CPU
- [x] Codificación por software con el FFmpeg más nuevo disponible (SVT-AV1 4.x en `~/.local/bin`: 2.2× más rápido que el del sistema)
- [x] IA en NVIDIA con TensorRT/CUDA (ONNX Runtime en un entorno Python aislado, sin pasar fotogramas por disco)
- [x] Ajustes → Herramientas: RNNoise, yt-dlp, Visión local (OpenCV) y detector de matrículas descargables bajo demanda, con avance, cancelación y desinstalación
- [x] Limpieza de ruido de voz con RNNoise en Preparador, Editor y Estudio
- [x] Editor: detectar escenas y dividir el clip seleccionado
- [x] Editor: capítulos, subtítulos suaves SRT/VTT y pistas de audio adicionales incrustadas
- [x] Validación tras publicar: descarga la versión servida y la compara con VMAF frente al máster
- [x] Auto-reframe que mantiene a la persona principal (YuNet), suaviza la cámara y salta en los cortes
- [x] Privacidad: detectar caras y matrículas y crear zonas de desenfoque editables
- [x] Fondo automático sin croma para fondos estáticos (backgroundkey) y modo chroma clásico
- [x] Realzar o quitar el centro de una mezcla estéreo (voz y música) en pistas nuevas del Editor
- [x] Realzar detalle en caras con OpenCV, solo en el tramo usado
- [x] HDR: tonemapping con libplacebo y detección de metadata HDR10+
- [ ] Presets remotos firmados
- [ ] App móvil nativa

## Instalación en Ubuntu/Debian

### Desde el `.deb`

```bash
sudo apt install ./apps/desktop/src-tauri/target/release/bundle/deb/VC_0.1.0_amd64.deb
```

El paquete depende de `ffmpeg`, `libwebkit2gtk-4.1-0` y `libgtk-3-0`. La app
aparece como **VC** en el menú de aplicaciones. Para el análisis **VMAF**, el
FFmpeg debe incluir el filtro `libvmaf`; la app busca uno compatible en el PATH,
`~/.local/bin`, `/usr/local/bin` y `/usr/bin`. También puedes indicar uno con la
variable `VC_FFMPEG_VMAF`.

### Desde el código

Requisitos: Rust 1.85+, Node 20+, npm, FFmpeg/ffprobe y las dependencias de
Tauri para Linux.

```bash
sudo apt install ffmpeg libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev

cd apps/desktop
npm install
npm run tauri dev
```

Para compilar un `.deb`:

```bash
cd apps/desktop
npm run tauri build -- --bundles deb
```

El `.deb` incluye el plugin GStreamer que sirve los archivos `asset://` al
reproductor integrado. El binario suelto de `target/release` no lo lleva: si lo
ejecutas directamente, el `<video>` no podrá abrir el archivo y la app mostrará
el aviso de códec incompatible. Para probar ese binario sin instalar el paquete,
apunta `GST_PLUGIN_PATH` al plugin que descarga Tauri:

```bash
GST_PLUGIN_PATH="$HOME/.cache/tauri/gstreamer-1.0/$(uname -m)" \
  ./apps/desktop/src-tauri/target/release/vc-desktop
```

`npm run tauri dev` también lo carga automáticamente.

## Uso

1. Abre **VC**.
2. Arrastra el video original o haz clic en la zona de carga.
3. Elige el destino: YouTube 1080p, YouTube 4K, Instagram, TikTok, Facebook o
   WhatsApp.
4. Elige la calidad: **Máxima** (máster), **Nitidez máxima** (más bitrate y
   CRF más bajo), **Equilibrada** o **Archivo** (AV1 o HEVC para guardar, no
   para subir).
5. Pulsa **Preparar video** para un solo destino.
6. Sube el archivo resultante tal cual. La app abre la carpeta de salida.

La miniatura tiene un botón de reproducción para revisar el video antes de
procesarlo. Si WebKit no puede decodificar el códec, el reproductor ofrece
**Abrir en el reproductor del sistema**. Al terminar, el botón **Ver** hace lo
mismo con el archivo de salida.

### Archivo: AV1 o HEVC

El modo **Archivo** guarda el video a su resolución original en 10 bits, con un
techo de 30 Mbps:

- **AV1**: mucho más rápido de crear. Necesita un reproductor reciente.
  En escenas con mucho detalle puede superar el techo (37 Mbps medidos en un
  clip 4K).
- **HEVC**: se abre en más equipos y conserva algo más de detalle en 4K, pero
  tarda bastante más.

En **Automático** se codifica por CPU para que el archivo sea pequeño. Si en
**Ajustes** eliges solo GPU, será más rápido y más grande.

### Calidad VMAF

En la tarjeta de resultado, el botón **Calcular VMAF** compara el MP4 exportado
con el original y muestra una puntuación de 0 a 100. La referencia se procesa
con el mismo encuadre, recorte, fondo difuminado y tonemapping que usó la
exportación, así que mide la pérdida de la codificación y no los cambios de
formato.

- **95–100**: excelente, visualmente indistinguible.
- **85–95**: muy buena.
- **70–85**: buena.
- **60–70**: aceptable.
- **< 60**: baja.

El análisis es opcional y puede tardar en videos largos. Solo analiza el video,
no el audio. En las filas del lote y de la cola aparece un botón compacto
**VMAF**; el resultado se muestra en la propia fila. No está disponible para
exportaciones HDR en esta fase. Requiere un FFmpeg compilado con `libvmaf`; la
app busca uno en el sistema y muestra un error claro si no lo encuentra.

### Validar tras publicar

Después de subir un video a YouTube, Instagram, TikTok o Facebook, los botones
**Validar tras publicar** (tarjeta de resultado, cola y lote) piden la URL del
video publicado. La app usa **yt-dlp** para consultar la plataforma, descarga
solo el video servido en la resolución más cercana a tu máster y lo compara con
**VMAF** (por muestreo de fotogramas) contra el máster exportado, no contra el
original.

El informe muestra la nota VMAF, el códec, la resolución, los fps y el bitrate
que sirve la plataforma, el tamaño descargado y avisos si la duración difiere.
Se analiza el video, no el audio. La descarga se borra al terminar y la app no
guarda la URL ni sube nada a ningún servidor. Usa solo videos propios y respeta
las condiciones de cada plataforma; los videos privados o que pidan inicio de
sesión pueden no estar disponibles. No está disponible para másters HDR en esta
fase. Requiere `libvmaf` en FFmpeg y yt-dlp instalado.

### Herramientas descargables

En **Ajustes → Avanzado → Herramientas** se descargan bajo demanda:

- **Modelo de voz RNNoise** (~0,3 MB): necesario para la limpieza de ruido con
  IA del Preparador, Editor y Estudio. Usa el filtro `arnndn` de FFmpeg.
- **yt-dlp** (~40 MB): necesario para Validar tras publicar.
- **Visión local (OpenCV)** (~63 MB; necesita Python 3.10–3.14 en x86_64 o ARM de
  64 bits, sin `pip`): detecta caras para auto-reframe, privacidad y realce.
- **Detector de matrículas OpenCV** (~75 KB): clasificador Haar para privacidad.
- **IA para GPU**: Real-ESRGAN, RIFE y, con NVIDIA, el entorno TensorRT/CUDA.

Cada fila muestra el avance y permite cancelar, actualizar y desinstalar, con el
espacio que ocupa. Los archivos se guardan en `~/.local/share/vc/tools/` (o
`$VC_TOOLS_DIR`) y los modelos de GPU en su propia carpeta. Todas las descargas
tienen versión fijada y se comprueban con SHA-256 antes de instalarse; la única
excepción son los paquetes de Python del entorno NVIDIA, que instala `pip` con
versión fijada pero sin firma propia. Una descarga cancelada o incorrecta no deja
restos ni borra la versión anterior. Desinstalar no toca los programas del
sistema.

### Orientación y encuadre

Cada destino social permite **Horizontal 16:9** o **Vertical 9:16**. Por defecto
se usa la orientación del video fuente. WhatsApp permite 9:16 para Estado o
16:9 para enviarlo como video, siempre con el límite de 90 segundos. YouTube
puede generar un máster horizontal o un Shorts vertical. Instagram y Facebook
generan feed horizontal o Reels vertical. TikTok horizontal se puede crear,
aunque la plataforma puede mostrarlo con barras.

Si la relación de aspecto no coincide, el encuadre por defecto es **Difuminar**:
el video se centra y los lados se rellenan con una copia desenfocada. También
puedes elegir **Recortar** (llena el formato recortando) o **Barras** (conserva
todo el encuadre con bordes negros).

### Recorte

El botón **Ajustar** de la fila Recorte, o la leyenda “Se recortará…”, abre un
modal con reproductor, filmstrip, línea de tiempo y campos de inicio/fin. Para
WhatsApp el rango se limita a 90 segundos. En el lote, cada video tiene su
propio botón de recorte temporal; además, el botón de editar de la fila abre
**Ajustar trabajo** para cambiar destino, calidad, formato y encuadre
(Difuminar, Recortar o Barras, con la sección del recorte) de los trabajos
pendientes. Si WebKit no puede reproducir HEVC/HDR, el modal sigue mostrando el
filmstrip y permite generar un proxy H.264 720p o abrir el video en el
reproductor del sistema.

Para preparar el mismo video para todas las redes de una vez, pulsa
**Preparar para todas las redes**. La app encola YouTube (1080p o 4K según la
fuente), Instagram, TikTok, Facebook y WhatsApp, y los procesa uno a uno para no
saturar la GPU. Al terminar muestra el estado y el tamaño de cada archivo.
WhatsApp se recorta automáticamente a 90 segundos y se genera en la orientación
elegida; el formato vertical es el de Estado.

El botón **Cargar varios videos** abre el lote: eliges un destino y una calidad,
y cada archivo genera un único trabajo.

La carpeta por defecto es `~/Vídeos/VC` si existe `~/Vídeos`, o `~/Videos/VC`
en caso contrario; se puede cambiar en **Ajustes**.

### Lote persistente

La calidad **Archivo** crea AV1 o HEVC de 10 bits en lugar de un máster para
redes; el códec se guarda con cada video al añadirlo.

La pestaña **Lote** permite añadir varios videos con un solo destino y
procesarlos uno a uno. La columna izquierda define destino, formato, encuadre,
calidad, nivelación de voz y estabilización para los videos que añadas; cada
fila muestra la calidad y el encuadre del trabajo, permite editarlo mientras
esté pendiente, ajustar su recorte temporal y, al terminar, reproducirlo o
abrirlo. El botón de editar (lápiz) de cada fila pendiente abre **Ajustar
trabajo** con destino, calidad, formato y encuadre. El lote se guarda en
`~/.config/com.vc.desktop/queue.json`; al cerrar la app los trabajos pendientes
se conservan y se pueden reanudar. Los trabajos que quedaron a medias se marcan
como interrumpidos. También puedes pausar, cancelar el actual, cancelar todo,
reintentar fallidos y limpiar completados. Los ajustes de los controles de la
columna izquierda se aplican a los videos nuevos; para un trabajo ya añadido usa
su botón de editar o las tijeras.

**Preparar para todas las redes** respeta el formato, el encuadre y la sección
de recorte elegidos en el Individual, y guarda esos valores en cada trabajo del
lote.

### Nivelación de voz

La nivelación de voz reduce las diferencias de volumen entre frases y entre
videos: las partes bajas suben y las altas bajan antes de la normalización
final. Está **desactivada por defecto** y se elige por lote en la pestaña
**Lote** o para el video actual en la sección **Audio** del Individual.
**Ajustes** guarda el valor por defecto para ambos. El botón **Analizar voz**
está disponible en Individual, Lote y Editor y sugiere un preset por video.

| Preset | Uso | Ventana | Ganancia máx. | Dispersión objetivo |
| --- | --- | ---: | ---: | ---: |
| **Desactivado** | Comportamiento actual | — | — | — |
| **Solo normalizar** | Videos ya uniformes pero con volúmenes distintos | — | — | — |
| **Suave** | Conservar dinámica y música | 300 ms | +12 dB | ~12 LU |
| **Equilibrado** | Recomendado para la mayoría | 200 ms | +24 dB | ~8 LU |
| **Fuerte** | Voz clara con mucha variación | 150 ms | +30 dB | ~6 LU |
| **Música/ambiente** | Música continua; cambios lentos | 500 ms | +10 dB | ~12 LU |
| **Automático** | Analiza cada archivo y elige | según análisis | según análisis | 6–12 LU |

El análisis mide voz, ruido de fondo, picos y variación. La nivelación se aplica
a la **mezcla completa**, así que también mueve la música. Después se aplica una
ganancia lineal al target del preset social (−14 LUFS) y un limitador de pico.
El resultado real puede quedar unas décimas por debajo del target por el
limitador; todas las exportaciones del lote pasan por el mismo proceso.

El botón **Analizar voces** muestra por fila la variación detectada y el preset
recomendado sin modificar el archivo. Los clips no se suben a ningún servidor y
la caché se guarda en la carpeta de caché de la app.

En el **Editor**, cada clip de video con audio tiene la sección **Nivelación de
voz** en la pestaña **Audio** del Inspector, con los presets Suave,
Equilibrado, Fuerte y Música/ambiente, además de **Analizar voz**. En los clips
de audio externos la sección está en la pestaña **Mezcla**. El A/B **Con
efectos** de la pestaña Efectos incluye la nivelación.

La casilla **Reducción de ruido con IA (RNNoise)** está disponible en los
efectos de audio del Editor y Estudio cuando el modelo está instalado, en la
sección **Audio** del Individual, en **Ajustes → Audio** y en la columna
izquierda del Lote como opción global del lote. Quita ruido constante de fondo
(ventilador, zumbido, aire) antes de nivelar; si el modelo no está instalado la
casilla aparece deshabilitada. Está pensada para voz: conviene no aplicarla a
música sola.

La validación inicial está en [`lab/audio/README.md`](lab/audio/README.md) e
incluye fragmentos de Blender Open Movies y una voz sintética con 28,8 LU de
variación. En esos ejemplos, **Equilibrado** y **Fuerte** reducen la variación
sin superar −1 dBTP.

### Estabilización de imagen

La estabilización reduce el temblor de la cámara en los videos. Está
**desactivada por defecto** y se aplica con **FFmpeg `vidstab` en 2 pasadas**
(`vidstabdetect` + `vidstabtransform`); si el FFmpeg instalado no trae
`libvidstab`, usa **`deshake`** en una pasada como respaldo. Antes de
estabilizar, la fuente se reduce a la resolución y los fps que necesita la
salida. El análisis y el filtro se ejecutan en **CPU**, aunque la GPU decodifica
y reduce cuando hay VA-API; la codificación de salida sigue usando la
aceleración por GPU (VA-API, NVENC, QSV, AMF) cuando está disponible.

Presets:

| Preset | Uso |
| --- | --- |
| **Desactivado** | No se modifica la imagen |
| **Suave** | Vibración ligera; conserva casi todo el encuadre |
| **Equilibrado** | Recomendado para cámara en mano |
| **Fuerte** | Temblor claro o grabación caminando |
| **Acción** | Movimientos rápidos con respuesta más inmediata |
| **Trípode** | Cámara fija; bloquea paneos y movimientos intencionales |

Cada preset se puede afinar con los **ajustes avanzados** (suavizado, zoom
extra, recorte de bordes, desplazamiento y ángulo máximos, interpolación y
modo trípode). La transformación recorta o zoomea ligeramente el encuadre para
ocultar los bordes descubiertos por la compensación. Los presets incluyen
límites de desplazamiento y giro (40–160 px y 0,02–0,07 rad según el preset)
para evitar zoom excesivo en escenas con agua o movimiento caótico; se pueden
desactivar con `-1` en los ajustes avanzados.

- **Analizar vibración**: mide el movimiento con `vidstabdetect` (en caché, sin
  modificar el archivo), muestra la vibración equivalente a 1080p y sugiere un
  preset. Requiere FFmpeg con `libvidstab`.
- **Individual**: sección **Herramientas de imagen** en la columna izquierda.
  El valor por defecto se elige en **Ajustes → Estabilización de imagen**.
- **Lote**: sección **Estabilización de imagen** en la columna de configuración
  de la pestaña Lote. El preset se guarda en `queue.json` por trabajo y
  `Analizar vibración` procesa los videos pendientes.
- **Editor**: sección **Estabilización de imagen** por clip en el inspector
  (pestaña Clip); los ajustes avanzados se muestran en modo Avanzado. La vista
  previa no ejecuta `vidstab`: el filtro se aplica al exportar y se avisa en
  la propia sección.
- El análisis `.trf` se guarda en la caché de la app
  (`~/.cache/com.vc.desktop/stabilize`) con clave por archivo, tamaño, fecha,
  rango, fps y versión, así que se reutiliza al preparar el mismo video para varias
  redes o al repetir exportaciones. Al superar 500 MB se borran los más
  antiguos.
- Si el FFmpeg no incluye `vidstab`/`deshake`, el análisis o la transformación
  fallan, el trabajo termina con error claro y **no se exporta** un video sin
  estabilizar. La validación inicial está en
  [`lab/stabilize/README.md`](lab/stabilize/README.md).

### Seguimiento de zonas (tracking)

En el **Editor**, la pestaña **Seguimiento** del inspector de un clip de video
(o el botón **Seguimiento** de la vista previa) permite marcar una zona y que
algo se mueva pegado a ella. Está disponible en modo Básico y Avanzado.

1. Pon el cabezal dentro del clip y dibuja la zona: **rectángulo**, **elipse**,
   **polígono** (clic en cada punto; Enter o clic en el primero para cerrar) o
   **trazo libre**, que se suaviza en curvas. Con **Editar puntos** se mueven,
   añaden o quitan vértices.
2. Elige el modo: **Objeto** sigue posición, tamaño y giro (caras, placas,
   personas); **Superficie** sigue las 4 esquinas con perspectiva (pantallas,
   carteles).
3. Pulsa **◀ Atrás**, **Todo el clip** o **Adelante ▶**. La zona se mueve en la
   vista previa mientras se analiza y se puede **Detener**.
4. Si el objeto se tapa, sale de cuadro o la zona es demasiado lisa, el análisis
   para, el cabezal salta a ese fotograma y aparece un aviso: recoloca la zona y
   pulsa **Continuar desde aquí**, o **Terminar aquí**. La franja de confianza
   bajo los botones muestra qué tramos están seguidos; un clic en ella lleva a
   ese instante.

**Contenido de la zona**: pixelar, desenfocar, color sólido, imagen o video de
la biblioteca (con **Llenar**, **Encajar** o **Estirar**, inicio y qué hacer al
terminar: repetir, congelar u ocultar). Para la censura se puede **aplicar a
todo menos la zona**. Margen, borde suave y opacidad son comunes a todos. El
video insertado va **sin sonido** y a la misma velocidad que el clip.

**Títulos y gráficos anclados**: en el inspector de un título o gráfico,
**Seguir una zona** los mueve con la zona elegida; opcionalmente también crecen
y giran con ella. **Centrar en la zona** los pone sobre ella. La barra de
progreso no se puede anclar.

Cómo funciona:

- El motor es propio, en Rust y por CPU (`crates/vc-core/src/tracking/`), sin
  OpenCV ni modelos: esquinas Shi-Tomasi, flujo óptico Lucas-Kanade piramidal
  con comprobación ida y vuelta, RANSAC (similitud u homografía) y una
  corrección contra la apariencia de referencia que evita la deriva. Analiza a
  960 px de lado mayor (1920 si la zona es pequeña) sin cargar el clip en
  memoria.
- La zona pertenece al clip y se guarda en coordenadas y tiempos del archivo
  original: dividir, recortar, mover, cambiar velocidad, espejo, giro, PiP o
  zoom no obligan a volver a analizar.
- Al exportar se dibujan capas temporales sin pérdida (FFV1) que FFmpeg compone
  sobre la fuente del clip antes de estabilización, velocidad y encuadre. Se
  borran al terminar, fallar o cancelar.
- `vc track` hace lo mismo desde la terminal (ver [CLI](#cli)). Pruebas y
  medidas en [`lab/tracking/README.md`](lab/tracking/README.md).

### Editor

La pestaña **Editor** es un editor multipista no destructivo. Los resultados de
la compresión tienen un botón **Editar** que los envía directamente al Editor;
también puedes añadir videos desde la biblioteca o desde una carpeta externa.

- Al abrir la app, el Editor y Estudio empiezan siempre con un proyecto en
  blanco. El menú **Proyecto** permite crear, abrir, guardar y guardar como
  (`Ctrl+N`, `Ctrl+O`, `Ctrl+S`, `Ctrl+Mayús+S`) y muestra los recientes. Los
  archivos (`.vcedit` en el Editor, `.vcaudio` en Estudio) guardan la edición y
  las rutas, no copias de los videos.
- Si la app se cierra con cambios sin guardar, la siguiente vez aparece
  **Recuperar proyecto**. Si faltan archivos al abrir, **Localizar** los busca en
  la carpeta que elijas.
- La biblioteca permite añadir videos, imágenes y audio, y quitar elementos con
  el icono de papelera. Si el elemento está en la timeline, la app avisa y
  elimina también sus clips; el archivo original nunca se borra del disco.
- Los videos y audios de la biblioteca tienen un botón de **tijeras** para
  recortar sin modificar el archivo original. El recorte se crea como un clip
  con rango propio y se envía directamente a la pista elegida (V1, V2… o
  A1, A2…), en el cursor actual o al final de la pista. Si el cursor está
  ocupado en esa pista, se coloca al final y se avisa; las pistas bloqueadas no
  se pueden elegir.
- La pestaña **Capas** del panel izquierdo gestiona las pistas de video como
  capas: crear, renombrar, mostrar/ocultar, bloquear, cambiar opacidad y
  reordenar las capas superiores. V1 es la capa base. Una capa bloqueada no
  permite mover, recortar, añadir ni eliminar sus clips.
- El **lienzo** se puede configurar desde el Inspector o desde la cabecera de la
  vista previa. Admite presets 1080p, 1440p, 4K horizontal/vertical, cuadrado y
  resolución personalizada, además de fps comunes o personalizados. En modo
  automático adopta la resolución y los fps del primer clip de la capa base,
  con un máximo de 4K y 60 fps. Cambiar el lienzo no retima los clips; los títulos se reescalan
  para conservar su tamaño relativo.
- La biblioteca admite **JPG, JPEG, PNG y WebP estático**. Las imágenes se
  insertan en la capa activa con 5 segundos de duración inicial, se pueden
  alargar arrastrando sus bordes y tienen un botón para cubrir el resto
  del proyecto. PNG y WebP conservan la transparencia al componer; el MP4 final
  es opaco.
- Los clips viven en pistas de video (V1, V2, V3…). Puedes moverlos en el
  tiempo, cambiarlos de pista y ajustar su encuadre o su posición PiP desde el
  inspector.
- La pista V1 se usa como base; las pistas superiores se componen encima.
- La vista previa reproduce toda la composición: todas las capas activas, el
  audio de los clips y los PiP al mismo tiempo. El PiP seleccionado se puede
  arrastrar y redimensionar directamente sobre el canvas, manteniendo la
  relación de aspecto del video.
- **Estirar y encoger**: arrastra cualquiera de los dos bordes de un clip de
  video o audio. Al encogerlo se recorta; al estirarlo se recupera el material
  recortado sin cambiar la velocidad, hasta el principio o el final del archivo.
  Con `Mayús`, estirar reproduce más lento, hasta **0.25×**. En imágenes,
  títulos y gráficos cambia la duración.
- **Reacomodo automático**: al mover un clip de video sobre otro de la misma
  pista, se inserta antes o después y los demás le dejan sitio. Al estirarlo,
  los siguientes se desplazan. En un espacio libre no se mueve nada más, y los
  audios y títulos no cambian de posición.
- **Títulos y gráficos en la timeline**: se pueden mover arrastrándolos y sus
  esquinas inferiores ajustan la entrada y la salida graduales.
- **Recorte**: arrastra los bordes de un clip en la timeline o pulsa
  **Recortar clip** en el inspector para ajustar el inicio y el fin con el
  modal de recorte, el filmstrip y la vista previa.
- **Dividir y marcas**: pulsa `S` o el botón **Dividir** para partir el clip
  bajo el cursor. El botón **Escenas** de la barra superior analiza el clip de
  video seleccionado con `scdet` y permite dividirlo en las escenas detectadas
  con sensibilidad y duración mínima ajustables; todo se aplica como una sola
  acción deshacible. Las flechas mueven un fotograma (`Mayús` mueve 1 segundo) y
  `Inicio`/`Fin` saltan al principio o al final. `Ctrl + rueda del ratón`
  amplía o reduce el zoom de la timeline manteniendo el punto bajo el cursor.
  Pulsar y arrastrar con la rueda central del ratón desplaza horizontalmente
  las pistas. `I` y `O` marcan entrada y
  salida; el rango se muestra en la timeline y se puede exportar solo ese tramo
  desde el diálogo de exportación. `Mayús + Supr` o **Cerrar hueco** eliminan el
  elemento seleccionado y desplazan los posteriores de su pista para cerrar el
  hueco.
- **Audio multipista**: añade música, voz o efectos en MP3, WAV, M4A, AAC, OGG,
  OPUS, FLAC o AIFF. Cada pista tiene volumen y mute; cada clip tiene volumen,
  recorte, fades de entrada/salida y se puede mover entre pistas. El audio
  original de los videos se puede silenciar por clip o de una vez desde el
  inspector del proyecto.
- **Transiciones**: pulsa el botón entre dos clips de una pista para aplicar
  **Fundido**, **Fundido a negro**, **Fundido a blanco**, **Deslizar** o
  **Barrido** en las cuatro direcciones, **Círculo** o **Zoom suave**. Las
  transiciones tienen aceleración suave y el fundido a negro hace un bajón real
  a negro. Puedes ajustar la duración con deslizador, campo numérico o botones
  rápidos; el máximo es de **10 segundos**, limitado por el solape y la duración
  de los clips. El video y el audio del corte se solapan y se mezclan.
- **Fundidos de clip**: arrastra las esquinas superiores de un clip para
  oscurecer su imagen al inicio o al final; en V1 va a negro y en un PiP deja ver
  la pista inferior. Las esquinas inferiores ajustan los fundidos del audio
  original del clip.
- **Volumen con puntos**: además del volumen base, cada clip de video con audio
  y cada clip de audio permite añadir puntos intermedios de volumen en el
  inspector. La curva se interpola entre puntos, se puede arrastrar y se aplica
  en la vista previa y en el MP4.
- **Audio profesional**: cada clip de audio o video con audio muestra su forma de
  onda en la timeline. El inspector mide loudness integrado, pico real y rango
  (LUFS/dBTP/LU) y avisa de posible clipping. Puedes aplicar presets de efectos
  (**Voz limpia**, **Ambiente** o **Sin cambios**), ajustar pasa-altos, reducción
  de ruido, compresor y EQ, y comparar un fragmento **Original** frente a **Con
  efectos** renderizado con FFmpeg. La vista previa incluye un medidor estéreo
  de la mezcla.
- **Roles y auto-ducking**: las pistas de audio se pueden marcar como **Voz**,
  **Música**, **Efectos** o **Sin rol**. Una pista de música o ambiente puede
  activar **Bajar cuando hable la voz** con reducción, ataque, liberación y
  sensibilidad; la exportación usa la pista de voz como sidechain
  (`sidechaincompress`). El medidor de la vista previa aproxima el ducking.
- **Normalización de loudness al exportar**: el diálogo de exportación permite
  normalizar la mezcla a un objetivo LUFS (por defecto el del preset social,
  −14 LUFS) con techo de pico real configurable (−1 dBTP por defecto). La app
  mide primero la mezcla, aplica una ganancia lineal y termina con un limitador.
- **Ajustes del editor**: el botón **Ajustes** de la barra del proyecto abre un menú desplegable con el tamaño del lienzo (abre el editor de resolución/fps), la resolución de reproducción en el editor (**Automática**, **1080p**, **720p**, **480p**, **360p** u **Original**, que genera proxies ligeros para trabajar más fluido con 4K) y el modo de herramientas (**Básicas** o **Avanzadas**). En modo Básico se ocultan color, efectos de audio, ducking, keyframes, velocidad/rampas, auto-reframe, chroma key, recorte/rotación y gráficos; las preferencias se guardan en el equipo.
- **Vista previa en tiempo real y aceleración por hardware**: los proxies de la vista previa se generan con decodificación, escalado y codificación en GPU cuando está disponible: **NVIDIA** (NVDEC + CUDA + NVENC), **AMD** (VA-API o AMF) e Intel QSV, con respaldo automático a software (`libx264`). Se generan con GOP corto (≈0.5 s), sin B-frames y `faststart` para saltos y scrubbing inmediatos; la caché se comprueba sin relanzar `ffprobe`. La reproducción usa el reloj de pared como referencia, corrige desfases pequeños con `playbackRate` y solo hace resaltos ante retrasos grandes, y muestra un indicador **Tiempo real** con fps y desfase. El ajuste de encoder **Software** de Ajustes fuerza también proxies por CPU. En Linux WebKit/GStreamer recibe ranking alto para decodificadores VA-API y NVDEC instalados, además de permitir la reproducción de los videos ocultos que alimentan el canvas.
- **Inspector por pestañas**: el inspector del editor organiza la información
  para evitar secciones amontonadas. En un clip de video hay pestañas **Clip**
  (pista, tiempo, velocidad, encuadre y fundidos), **Audio** (volumen, fades y
  curva) y **Efectos** (efectos de voz, nivel y comparación). En audio hay
  **Clip**, **Mezcla**, **Ducking** y **Efectos**; en títulos, **Contenido** y
  **Estilo**; sin selección, **Proyecto** y **Atajos**. Las acciones de
  reproducir y quitar quedan fijas al pie del inspector.
- **Velocidad y retiming**: cada clip de video o audio admite velocidad entre
  **0.25× y 4×**. El video usa `setpts` y el audio `atempo` para conservar el
  tono; la duración en la timeline, la división, el recorte y las transiciones
  se recalculan. Las imágenes mantienen velocidad 1×.
- **Rampas de velocidad**: los clips de video admiten una curva por keyframes
  (progreso 0–100 % del contenido original frente a velocidad) con presets
  **Rápido → lento**, **Lento → rápido**, **Rápido → lento → rápido** y **Lento
  → rápido → lento**, o puntos personalizados arrastrables. La exportación
  divide el clip en 24 segmentos por rampa, los concatena y aplica `atempo`
  equivalente al audio.
- **Congelar fotograma**: en Inspector → Clip → **Congelar en el cursor** se
  captura el fotograma actual como PNG en los datos de la app, se inserta como clip de imagen
  en la misma pista y se desplaza lo posterior. La duración se elige antes de
  insertar y se puede ajustar después como cualquier imagen.
- **Ajustar a duración**: en Inspector → Clip se puede fijar una duración
  objetivo (con atajos 15/30/60/90 s) y **Ajustar velocidad** (calcula la
  velocidad necesaria dentro de 0.25×–4×) o **Recortar** (mantiene la velocidad
  y acorta el clip).
- **Transformación animada y Ken Burns**: cada clip admite keyframes de
  transformación (X, Y, ancho, alto y opacidad en segundos del clip). Con
  keyframes activos, arrastrar el PiP o editar los campos del inspector crea o
  actualiza el keyframe bajo el cursor. Las plantillas **Ken Burns** (Zoom in,
  Zoom out, Paneo ←/→ y Zoom + paneo) generan keyframes de inicio y fin
  alrededor del encuadre actual; en la pista base funcionan como zoom/paneo
  sobre el encuadre. La exportación usa expresiones dinámicas de `scale` y
  `overlay` y `geq` para la opacidad.
- **Recorte, espejo y rotación**: recorte normalizado por los cuatro bordes
  (actúa como máscara), espejo horizontal/vertical y rotación de 0°, 90°, 180°
  o 270° por clip, con filtros `crop`, `hflip`/`vflip` y `transpose`.
- **Auto-reframe con seguimiento**: en clips de video de la pista base,
  **Reencuadrar y seguir sujeto** llena el lienzo y sigue a la persona que más
  sale y más grande se ve; no salta a otra salvo que la primera desaparezca más
  de un segundo. La cámara no se mueve con temblores pequeños, suaviza los
  desplazamientos y salta en seco en cada corte. En tomas sin caras, o sin Visión
  local, usa tonos de piel, bordes y movimiento. Pon antes el lienzo en vertical
  (1080×1920). El análisis se guarda en caché y los puntos se pueden editar. Al
  exportar se recorta de la imagen a su tamaño real, sin reducirla antes.
- **Guías y corrección manual**: el botón **Guías** de la vista previa muestra
  la cuadrícula de tercios y los ejes centrales. **Restablecer encuadre**
  devuelve la pista base a un encuadre centrado.
- **Color y acabado**: nueva pestaña **Color** en el inspector de clips con
  brillo, contraste, saturación, temperatura, tinte y nitidez. Incluye looks
  integrados (**Cine**, **Vívido**, **Cálido**, **Frío**, **Blanco y negro**,
  **Suave**), looks propios guardados en el proyecto, **Auto color** (analiza
  fotogramas con `signalstats` y sugiere corrección), carga de **LUT 3D
  `.cube`** con intensidad y botón **Aplicar a todos**. La exportación usa
  `eq`, `colorbalance`, `unsharp` y `lut3d` (con mezcla por intensidad); la
  vista previa aproxima los ajustes básicos y muestra la LUT con su intensidad;
  la nitidez solo se ve al exportar.
- **Tonemapping HDR→SDR configurable**: en el diálogo de exportación, si hay
  clips HDR se puede elegir el algoritmo (**Hable**, **Mobius**, **Reinhard** o
  **Clip**), la desaturación y el pico en nits (0 = automático). La salida del
  editor es siempre SDR BT.709.
- **Recursos gráficos**: la biblioteca incluye una pestaña **Gráficos** con
  stickers integrados (estrella, corazón, flecha, check, campana, fuego,
  suscribirse y nuevo), carga de un **sticker propio** (PNG/WebP/SVG/JPG/GIF),
  formas (**rectángulo**, **círculo**, **línea**), **barra de progreso**
  animada y plantilla de **título inferior (lower third)** con nombre,
  subtítulo, acento y fondo. Los gráficos se añaden en el cursor en la pista
  **G1**, se arrastran en la vista previa y se editan en su propio inspector
  (contenido/estilo, colores, fades, opacidad y tiempos). Al exportar se
  rasterizan como SVG/PNG superpuestos con transparencia; la barra de progreso
  se anima con una capa de recorte temporal.
- **Animación de stickers y gráficos**: pestaña **Animación** en el Inspector
  del gráfico, con presets (**Pop**, **Rebote**, **Latido**, **Vibrar**,
  **Flotar**, **Girar**, **Balanceo**, **Deslizar entrada**, **Deslizar salida**
  y **Zoom lento**), fuerza, duración, retardo y bucle. Se pueden combinar
  varias animaciones y crear una personalizada con **keyframes** (tiempo local,
  desplazamiento X/Y, escala, giro, opacidad y suavizado lineal, acelerar,
  desacelerar, suave, rebote suave o rebote). Con una animación de keyframes
  activa, mover, escalar o rotar el elemento con los controles de la vista
  previa graba o actualiza automáticamente el keyframe en la posición del
  cursor; también se pueden editar los valores en la lista. La rotación base
  del gráfico se edita en esta misma pestaña. Todo es relativo a la posición base y se suma al
  seguimiento anclado. La vista previa y la exportación usan las mismas curvas:
  al exportar, los gráficos animados se pre-renderizan como capas RGBA por
  fotograma y se superponen con FFmpeg, también con GIF/APNG/WebP animados. La
  barra de progreso mantiene su llenado propio y no usa estas animaciones. Al
  añadir un preset se reproduce solo para comprobarlo, y el botón **Probar**
  vuelve a reproducir el gráfico desde el inicio. Al seleccionar un sticker o
  gráfico aparecen controladores sobre la vista previa: cuatro esquinas para
  **escalar** (Mayús mantiene la proporción), un tirador superior para
  **rotar** (Mayús ajusta de 15° en 15°) y un tirador central para **mover**;
  arrastrar cualquier otra parte del elemento también lo mueve.
- **Imágenes animadas**: se admiten **GIF, APNG y WebP animado** en la
  biblioteca. Se tratan como clips de imagen con su duración real y se repiten
  en bucle si se extienden; el MP4 exportado conserva la animación. En la
  vista previa se dibuja el fotograma animado del elemento.
- **Stickers de Telegram**: en **Gráficos**, el botón **Telegram…** abre un
  asistente guiado para conectar un bot de Telegram una sola vez:
  1. Abre **@BotFather** desde la app (o copia el comando `/newbot`) y crea un
     bot gratuito.
  2. Pega el token que te dio BotFather; la app lo valida con `getMe` antes de
     guardarlo y muestra el `@usuario` conectado.
  3. Pega el enlace de un pack público (`t.me/addstickers/...` o
     `t.me/addemoji/...` para emojis personalizados, o el nombre/`@pack`).

  Las siguientes veces se entra directamente al paso del enlace. El token se
  guarda solo en el `settings.json` del equipo (con permisos restringidos en
  Linux) y nunca se vuelve a mostrar en la interfaz. La ventana muestra las
  miniaturas del pack, marca como **Ya importado** los stickers que ya están en
  la Biblioteca y no permite volver a importarlos; deja elegir el resto con
  barra de progreso y los guarda en
  `Biblioteca/imagenes/Telegram/<pack>/` convertidos a **WebP animado** con
  transparencia, disponibles como stickers en cualquier proyecto. En
  **Gráficos**, cada pack importado aparece como un grupo plegable, con buscador
  de stickers y botones Expandir/Ocultar todo, para encontrar rápido un sticker
  entre muchos. Cada grupo permite personalizar su nombre y portada, añadir más
  stickers (imágenes, GIF/APNG/SVG o TGS/WebM convertidos a WebP) y también se
  pueden crear grupos nuevos con nombre, imagen y contenido. Los WebP estáticos
  se conservan tal cual; los `.tgs` (Lottie
  comprimido con gzip) se rasterizan con rlottie y los `.webm` VP9 con alfa se
  decodifican con `libvpx-vp9` antes de pasar por FFmpeg. **Sticker propio…**
  también acepta `.tgs` y `.webm` sueltos y hace la misma conversión.
- **Quitar fondo**: por clip se activa en **Chroma key**. El modo clásico usa
  color clave (verde, azul o personalizado), similitud, suavizado y despill; la
  vista previa procesa el canal alfa por píxel y la exportación usa `chromakey`
  + `despill`. El modo **Automático sin croma (fondo estático)** usa
  `backgroundkey` de FFmpeg para fondos fijos; la vista previa no lo aplica y
  conviene revisar el resultado exportado.
- **Realzar centro / Quitar centro**: en un clip de audio externo del Editor crea
  dos pistas, lo que suena en el centro (casi siempre la voz) y el resto, y
  silencia el clip original. El resto conserva el estéreo y se oye también en
  mono. No reconoce voces: un bajo o una batería centrados se van con la voz. Con
  audio mono avisa, porque no hay nada que separar.
- **Privacidad automática**: **Seguimiento → Detectar caras y matrículas** analiza
  el clip con Visión local y crea una zona de desenfoque editable por cara o
  matrícula. Entre detecciones, y hasta un segundo antes y después, sigue la zona
  con el seguimiento propio; si no lo consigue, la mantiene y marca el tramo en
  rojo como dudoso. Puede fallar con perfiles, gafas, caras muy pequeñas o mala
  luz, y tapar algo que no es una cara: revisa el video completo antes de
  publicar.
- **Realzar detalle en caras**: en el Inspector del clip de video, aumenta el
  contraste fino dentro de cada cara. Crea una copia solo del tramo usado (más un
  segundo por lado), con el mismo color y 10 bits si la fuente los tiene. No
  reconstruye rostros borrosos.
- **Marca de agua / logo global**: en **Ajustes** se elige un logo PNG/SVG/JPG/
  WebP, posición (4 esquinas o centro), tamaño, margen y opacidad. Se aplica
  automáticamente a todas las exportaciones del preparador (Individual y Lote)
  y del Editor. Con marca de agua el preparador usa codificación por software
  para garantizar el overlay.
- **Proyectos versionados**: el proyecto del editor usa el esquema v2; los
  proyectos anteriores se migran al abrirlos con valores por defecto para los
  campos nuevos.
- **Capítulos y subtítulos**: el botón **Capítulos** de la barra superior (o
  hacer clic en una zona vacía de la timeline para deseleccionar) muestra en el
  Inspector las secciones **Capítulos** y **Subtítulos suaves**. Los capítulos
  son marcadores con nombre y tiempo editable que se exportan como capítulos en
  MP4, MKV y WebM. Los subtítulos se importan desde archivos **SRT o VTT**, con
  nombre, idioma, pista predeterminada y forzada; se incrustan como pista suave
  (MP4 `mov_text`, MKV SRT, WebM WebVTT) y se previsualizan en la vista previa.
  Los títulos de la pista T1 se siguen quemando con libass; no se convierten en
  subtítulos suaves.
- **Pistas de audio adicionales**: en el diálogo de exportación, dentro de
  **Audio**, se pueden marcar pistas del proyecto para incrustarlas como
  streams de audio separados además de la mezcla principal. Cada pista se
  renderiza con su volumen, efectos y clips propios, se codifica con el códec y
  bitrate elegidos y lleva el nombre de la pista como título. En el archivo
  final la mezcla principal queda como pista predeterminada.
- **Títulos**: pulsa el botón **+** de la pista T1 o **Título** en la barra de
  herramientas para añadir un texto sobre el video. Puedes editar el contenido,
  la posición (también arrastrándolo en la vista previa), el tamaño, la fuente,
  el color, la negrita, el fondo con su opacidad y los fades de entrada y
  salida. Se queman en el MP4 con libass.
- **Exportar** renderiza la composición completa (MP4 H.264/AAC por defecto), mezclando el
  audio de los videos y las pistas externas. Puedes elegir **Máster** (la
  resolución del lienzo) o un destino social: **YouTube 1080p/4K**,
  **Instagram**, **TikTok**, **Facebook** o **WhatsApp**. Los destinos verticales
  exportan 1080×1920 y puedes **recortar para llenar** o **encajar con bordes
  negros**. Se aplican los límites de bitrate, FPS y audio de cada red, con aviso
  si el video supera la duración recomendada. También puedes elegir entre tres
  calidades (CRF 16, 18 o 20), ver el progreso, estimar el tiempo restante y
  cancelar. El formato de salida se puede cambiar entre **MP4**, **MKV** y
  **WebM**, con H.264, H.265, AV1 o VP9 según el contenedor, y audio **AAC**, **Opus** o
  **FLAC** según el contenedor y bitrate de audio automático o manual.
- **Cola de exportación**: cada configuración se añade a una cola que procesa
  los renders uno a uno. Puedes seguir editando o añadir más destinos mientras
  se exporta. La cola se guarda en `localStorage`, sobrevive al reinicio y
  permite pausar, reanudar, cancelar el trabajo actual o todos, reintentar
  fallidos y limpiar terminados. Si cierras la app a mitad de un render, al
  volver aparecerá como **Interrumpida** para reanudarlo.
- Al terminar puedes abrir la carpeta o reproducir el archivo exportado desde
  la propia app.
- Deshacer y rehacer cubren añadir, mover, recortar, cambiar de pista, mover o
  redimensionar un PiP, aplicar transiciones, editar fundidos o curvas de
  volumen, editar títulos o el inspector y eliminar clips.
- La exportación usa el encoder configurado para el códec elegido (VA-API,
  NVENC, QSV, AMF o software para H.264/H.265; libvpx para VP9) y convierte HDR
  a SDR BT.709. Los destinos sociales cambian resolución, FPS y bitrate, pero no
  publican en la red: descargan el archivo listo para subir.

### Estudio de audio

La pestaña **Estudio** es un estudio de audio multipista para voz, pódcast y
música. Importa audios o videos (de los videos solo se usa el audio), los
coloca en pistas con volumen, mute/solo, recortes, fundidos, velocidad y
efectos, y exporta la mezcla a WAV, MP3, M4A, FLAC u OGG con normalización de
loudness opcional. También puede enviar la mezcla o las pistas separadas al
Editor.

- **Grabar en pista**: el botón de micrófono del transporte abre el diálogo de
  grabación. Elige la entrada (PulseAudio/PipeWire o ALSA predeterminada),
  cuenta atrás opcional y graba en WAV 48 kHz estéreo; al detener se añade un
  clip a la pista activa en la posición del cursor. Usa el FFmpeg del sistema y
  guarda los WAV en la carpeta de datos de la app (`recordings/`). No hay
  monitorización en vivo del micrófono ni mezcla de fondo durante la grabación.
- **Quitar silencios**: desde el inspector de un clip o desde la pista activa.
  Detecta pausas con `silencedetect` (umbral en dBFS, duración mínima y margen
  a conservar) y divide el clip en piezas no destructivas para eliminar los
  silencios. La opción **Compactar pista** cierra el hueco desplazando lo que
  viene después en la misma pista; se puede deshacer.
- **Auto-ducking voz/música**: marca una pista como **Voz** (selector de rol en
  la pista) y activa **Bajar cuando hable la voz** en la pista de música o
  ambiente, con reducción, ataque, liberación y sensibilidad. Se aplica en
  vista previa, exportación y pistas separadas usando la voz como sidechain
  (`sidechaincompress`).
- **Igualar niveles**: mide el loudness de cada clip con su recorte, velocidad y
  efectos (`ebur128`) y ajusta su volumen a un objetivo común pre-máster
  (por defecto −18 LUFS; ganancia limitada a −24/+12 dB y volumen hasta
  400 %). Avisa si el pico real superaría −1 dBTP.
- **De-esser y puerta de ruido**: disponibles en los efectos del clip (también
  en el Editor), con umbral de puerta configurable. La puerta queda apagada por
  defecto.

### Biblioteca permanente

La pestaña **Biblioteca** guarda recursos reutilizables entre proyectos en
`~/Vídeos/VC/Biblioteca` (o `~/Videos/VC/Biblioteca` si no existe `~/Vídeos`),
con carpetas base `videos/`, `imagenes/`, `audio/`, `luts/` y `fuentes/`.

- **Carpetas y subcarpetas**: desde la pestaña Biblioteca se navega por la
  carpeta raíz y sus subcarpetas con migas de pan. **Nueva carpeta** crea una
  subcarpeta dentro de la carpeta actual; las carpetas de usuario se pueden
  renombrar o eliminar cuando están vacías (las carpetas base de tipo están
  reservadas). Un recurso se cambia de carpeta con el botón de carpeta de su
  tarjeta (**Mover a…**). Se pueden mezclar tipos dentro de una misma carpeta
  (por ejemplo `Biblioteca/Boda 2026/` con videos, fotos y audio).
- **Importar archivos**, **Importar carpeta** o arrastrar archivos a la pestaña
  copia los recursos en la carpeta que estés viendo; en la raíz se reparten
  automáticamente por tipo en las carpetas base. Los originales no se mueven ni
  se borran. Si ya existe un archivo con el mismo nombre se guarda como
  `nombre-1.ext`. Formatos: video y audio actuales, imágenes
  JPG/PNG/WebP/GIF/APNG/SVG, LUTs `.cube` y fuentes `.ttf`/`.otf`.
- Los filtros por tipo y la búsqueda muestran resultados de toda la biblioteca
  (incluidas las subcarpetas) con la carpeta de cada recurso indicada en la
  tarjeta.
- Desde cada tarjeta se puede añadir el recurso al Editor o a Estudio, abrirlo
  con el sistema o quitarlo de la biblioteca. La carpeta se puede abrir desde
  la propia cabecera.
- En el panel **Biblioteca** del Editor y de Estudio, el selector **Proyecto |
  Permanente** permite añadir recursos permanentes a la timeline con + o doble
  clic (se referencia el archivo guardado en `Biblioteca`). Los recursos del
  proyecto se pueden guardar en la biblioteca permanente con el botón de
  guardar; si el recurso está en una subcarpeta, su ruta se muestra en los
  metadatos.
- Las fuentes `.ttf` y `.otf` se eligen en **Editor → Título → Estilo → Fuente**,
  grupo **Biblioteca**. Cada grosor es un archivo independiente.
- En **Editor → Color** se pueden aplicar LUTs de la biblioteca y guardar la
  LUT actual en la biblioteca. En **Editor → Gráficos**, las imágenes de la
  biblioteca aparecen como stickers disponibles.
- Quitar un recurso de la biblioteca borra solo la copia guardada en
  `Biblioteca`; si algún proyecto lo estaba usando aparecerá como archivo no
  encontrado. Esta acción no se puede deshacer.

### HDR en YouTube

Si la fuente es HDR10 o HLG y eliges YouTube, la app conserva HDR con HEVC
10-bit, BT.2020 y la metadata de mastering display/content light. En AMD se usa
VA-API por defecto; si no está disponible, libx265. Instagram, TikTok, Facebook
y WhatsApp se convierten a SDR BT.709. Dolby Vision se conserva como capa base
HDR (sin metadata dinámica); el perfil 5 se convierte a SDR.

## Presets incluidos

| ID | Destino | Resolución | Bitrate máx. |
| --- | --- | --- | --- |
| `youtube-1080p` | YouTube | 1920×1080 | 20 Mbps |
| `youtube-4k` | YouTube | 3840×2160 | 68 Mbps |
| `instagram-reels` | Instagram (Reels o feed) | 1080×1920 o 1920×1080 | 24 Mbps |
| `tiktok` | TikTok (9:16 o 16:9) | 1080×1920 o 1920×1080 | 20 Mbps |
| `facebook-reels` | Facebook (Reels o feed) | 1080×1920 o 1920×1080 | 20 Mbps |
| `whatsapp-status` | WhatsApp (Estado o video) | 1080×1920 u 1920×1080 | 8 Mbps, máx. 90 s |
| `archive-av1` | Archivo local | fuente | CRF 32, 30 Mbps, 10 bits |
| `archive-hevc` | Archivo local | fuente | CRF 22, 30 Mbps, 10 bits |

Los presets de YouTube tienen además una variante HDR (HEVC Main10, 15 Mbps en
1080p y 68 Mbps en 4K) que se activa automáticamente cuando la fuente lo es.

Si la fuente es menor que el destino y mantiene el mismo aspecto, no se
reescala: se conserva su resolución nativa. Si la fuente y el destino tienen
distinto aspecto, la app ofrece **Difuminar** (fondo desenfocado, por defecto),
**Recortar** o **Barras negras**. Si el video supera el límite de tamaño de la
plataforma, el bitrate se ajusta automáticamente y se avisa.

## Estrategia de calidad

La app separa dos casos:

1. **Subir**: bitrate 2–4× por encima de lo que sirve la plataforma, CRF con
   techo, GOP cerrado de 2 s, CFR, BT.709 y audio AAC 48 kHz. La plataforma
   reencoda desde un máster limpio. **Nitidez máxima** sube el techo de bitrate
   un 50 % y baja el CRF dos puntos; no cambia el FPS.
2. **Archivar**: AV1 CRF 32 o HEVC CRF 22 para guardar. No se debe subir ese archivo.

El detalle importante: no comprimas el video antes de subirlo. El error más
común es exportar a 4–6 Mbps y luego dejar que Instagram o TikTok lo compriman
otra vez. VC entrega un archivo con margen para que la segunda compresión no
destruya el detalle.

## Validación

El laboratorio está en [`lab/README.md`](lab/README.md). Incluye el corpus, el
procedimiento de subida y el script `lab/vmaf.sh`.

Línea base con un clip sintético 1080p30 de 6 s:

| Encoder | Tamaño | VMAF vs original |
| --- | --- | --- |
| VA-API (AMD RX 6600) | 8.9 MB | 98.10 |
| libx264 CRF 16 | 7.6 MB | 98.74 |

La salida conserva BT.709, `yuv420p`, CFR, audio AAC 48 kHz estéreo y
`faststart`.

Pruebas HDR con clips sintéticos:

| Prueba | Resultado |
| --- | --- |
| HDR10 con VA-API | HEVC Main10, `yuv420p10le`, BT.2020/PQ, mastering display y content light preservados |
| HDR10 con libx265 | Ídem, metadata preservada |
| HLG con VA-API/libx265 | HEVC Main10, `arib-std-b67`, BT.2020 |

El laboratorio HDR está en [`lab/hdr/README.md`](lab/hdr/README.md). Incluye el
procedimiento para clips reales de iPhone/Android y la subida a YouTube.

**Cuidado al medir:** una fuente sin metadatos de color comparada contra una
salida BT.709 puede dar VMAF 57 sin que la calidad haya cambiado. `lab/vmaf.sh`
fuerza BT.709 en ambos videos antes de medir. Ese script es solo para SDR; no
sirve para validar HDR.

## Hardware y FFmpeg

- En Linux la app prefiere `/usr/bin/ffmpeg` para evitar builds estáticos que
  exigen una `libva` más nueva que la del sistema y rompen VA-API.
- Puedes forzar otro binario con `VC_FFMPEG=/ruta/ffmpeg` y
  `VC_FFPROBE=/ruta/ffprobe`.
- En AMD se probó VA-API con una RX 6600 (Mesa 25.2, Ubuntu 24.04), incluido
  HDR10 con `-sei hdr`: la metadata de mastering display y content light se
  conserva.
- En esa GPU, `hevc_vaapi` deja relleno visible cuando el tamaño no encaja en sus
  bloques (1080p sale como 1088 filas). VC mide el relleno y lo recorta con
  `hevc_metadata`.
- NVENC, QSV y AMF se detectan y prueban; si fallan, se usa `libx264`/`libx265`.
  La metadata HDR en NVENC/QSV está pendiente de validar en esas máquinas.
- La vista previa del editor sondea cada pipeline con un clip real (incluida la
  decodificación) y elige el mejor FFmpeg disponible: NVIDIA (CUDA/NVDEC +
  NVENC), AMD (VA-API con decodificación GPU o subida CPU, o AMF) e Intel QSV.
  Si un clip usa un códec que el decoder hardware no soporta, se prueba la
  variante de subida/CPU y, por último, `libx264`.
- Si el encoder por hardware falla durante una codificación, la app reintenta
  automáticamente con software.
- En HDR, la app prefiere hardware (VA-API) y usa libx265 como fallback. El
  ajuste **Software** de Ajustes fuerza libx265 también en HDR.

## Limitaciones actuales

- **HDR**: se conservan HDR10/HLG y la capa base de Dolby Vision. No se conservan
  la metadata dinámica de Dolby Vision/HDR10+ ni el perfil 5 (se convierte a SDR).
- **Móvil**: la app es de escritorio; iOS/Android quedan para la siguiente fase.
- **Lote**: no se reanuda automáticamente al abrir la app; hay que pulsar
  Reanudar. No hay prioridad ni reordenación manual. El lote añade los videos
  con un solo destino a la vez, aunque cada trabajo pendiente puede cambiarse de
  destino desde su fila; destino, formato, calidad y encuadre se fijan al añadir
  cada video y solo se editan desde el botón de editar de la fila. Esos cuatro
  controles de la columna izquierda afectan a los videos nuevos; la nivelación
  de voz, RNNoise y la estabilización actualizan los trabajos pendientes. El
  lote añade como máximo 2 trabajos en paralelo y guarda el estado tras cada
  cambio.
- **Editor**: incluye biblioteca de video y audio, timeline multipista, PiP
  arrastrable, recorte, audio multipista con fades y puntos de volumen,
  transiciones de video con crossfade de audio, fundidos de imagen y audio,
  títulos con estilo y fades, reproducción compuesta, proyecto en blanco al
  iniciar, deshacer/rehacer y exportación a MP4, MKV o WebM con los títulos quemados. La
  exportación ofrece destinos sociales verticales y horizontales con encuadre
  recortar/encajar. Usa el encoder H.264 configurado en Ajustes (VA-API, NVENC,
  QSV, AMF o software) y reintenta con x264 si el hardware falla; convierte HDR
  a SDR.
- **Imágenes**: JPG, PNG y WebP estático. Las imágenes no se animan; para una
  secuencia usa clips de vídeo. El MP4 final no conserva canal alfa.
- **Lienzo y exportación**: si el preset social pide más resolución que el
  lienzo, la salida se amplía; si pide más fps, se limita a los fps del lienzo.
  El diálogo de exportación muestra ambos avisos. Exportar a 4K/60 con H.264
  por software es considerablemente más lento.
- **Auto-reframe**: sigue caras visibles, no cuerpos ni objetos: una persona de
  espaldas cuenta como toma sin caras. Solo se aplica a la pista base y guarda
  hasta 220 puntos por clip; en clips largos con mucho movimiento conviene
  dividirlos. La corrección manual se hace con los campos y keyframes del
  inspector.
- **Retiming**: las rampas de velocidad usan segmentos de 24 pasos (la duración
  se calcula con esos mismos pasos) y la vista previa las aproxima con la
  velocidad instantánea; la exportación los aplica con una sola expresión de
  tiempo, sin acumular redondeos entre segmentos. El freeze frame
  guarda el PNG en los datos de la app. Las rampas solo se aplican a clips de
  video (el audio externo admite velocidad constante).
- **Transformaciones animadas**: en clips PiP con keyframes se omite el fondo
  negro del encuadre cuando la relación de aspecto no coincide y las
  transiciones de zoom no se combinan con keyframes; el resto de transiciones
  siguen funcionando.
- **Gráficos y chroma**: los stickers personalizados y las LUTs se guardan como
  rutas del proyecto; los stickers integrados se escriben en la caché de la
  app. Las animaciones de gráficos se pre-renderizan por exportación a los fps
  del lienzo: un proyecto con muchos stickers animados largos puede tardar más.
  La barra de progreso no admite animaciones de movimiento propias. Los
  keyframes mantienen el último valor después del último keyframe y no aplican
  nada antes del primero.
  El chroma key en la vista previa procesa el fotograma a resolución reducida;
  la exportación es la referencia exacta. Quitar el fondo sin croma solo
  funciona con fondos fijos y no se ve en la vista previa. Las imágenes animadas se muestran en la vista previa
  mediante el elemento de imagen, sin scrubbing fotograma a fotograma.
- **Color y HDR en editor**: solo se admiten LUTs `.cube` del usuario (no se
  empaquetan LUTs por licencias). La vista previa no renderiza la
  nitidez con exactitud y aproxima temperatura/tinte con filtros CSS. El
  tonemapping es configurable, pero la exportación HDR10 nativa del editor
  (10 bits, BT.2020/PQ con overlays y títulos) sigue pendiente como fase
  avanzada; por ahora el editor exporta SDR BT.709.
- **VMAF**: no mide audio y se desactiva para HDR y para salidas con
  estabilización (la referencia sería el video sin estabilizar). Depende de que
  el FFmpeg instalado incluya `libvmaf`; si no, el resto de la app sigue
  funcionando.
- **Audio**: el auto-ducking usa como sidechain las pistas externas marcadas
  como **Voz** (el audio original de los clips de video no actúa como voz). El
  medidor de la vista previa estima el nivel a partir de las formas de onda y la
  comparación A/B renderiza fragmentos con FFmpeg; la mezcla definitiva es la
  exportada. La normalización de loudness hace una pasada rápida de medición de
  audio antes de renderizar y desactiva el limitador si la mezcla está en
  silencio.
- **Nivelación de voz**: actúa sobre la mezcla completa, así que también puede
  mover la música; no separa voces ni instrumentos. El pico real final puede
  quedar ligeramente por debajo de −1 dBTP por el limitador. En videos con
  clipping de origen no se puede recuperar la información perdida.
- **Estabilización**: `vidstab` y `deshake` son filtros de CPU; no hay
  estabilización por GPU en FFmpeg (solo `deshake_opencl`, no usado). El
  análisis decodifica todo el rango una vez y se cachea. La transformación usa
  poco más de un núcleo y es la parte más lenta. `libvidstab` es GPL, con la misma advertencia de licencias que
  x264/x265. La transformación recorta o zoomea ligeramente para ocultar
  bordes. La vista previa no muestra el resultado; se aplica al exportar. Si
  falta el filtro o falla el análisis, el trabajo falla y no se exporta sin
  estabilizar. En el Editor se aplica por clip; las imágenes no se estabilizan.
  En salidas HDR de YouTube la estabilización no está disponible en esta fase
  (se convierte a 8 bits dentro del filtro); en fuentes HDR hacia destinos SDR
  el tonemapping se aplica antes de estabilizar. Los límites de desplazamiento
  y ángulo de los presets evitan zoom excesivo en escenas de agua o movimiento
  caótico; en clips con temblor extremo conviene subirlos o probar varios
  presets.
- **Seguimiento**: zonas lisas, desenfoque de movimiento fuerte, giros
  completos y oclusiones largas hacen parar el análisis y piden corrección. Un
  desenfoque o pixelado suave puede dejar reconocible una cara o una placa: para
  ocultar, usa intensidad alta o color sólido. Los títulos y gráficos anclados
  no conocen la corrección de la estabilización: el inspector lo avisa y no
  permite elegir zonas de clips estabilizados. El video insertado comparte la
  velocidad del clip y no tiene sonido.
- **IA local de visión y separación**: las caras se detectan con YuNet y las
  matrículas con un clasificador Haar, bastante menos fiable. El realce de caras
  es contraste local, no un modelo generativo. Realzar o quitar el centro depende
  de cómo esté hecha la mezcla estéreo; no usa un modelo de separación.
- **HDR**: se detecta HDR10+ y se añade tonemapping con `libplacebo` cuando el
  FFmpeg instalado incluye el filtro; la inyección de metadata dinámica
  Dolby Vision/HDR10+ en el bitstream sigue pendiente de las herramientas
  `dovi_tool`/`hdr10plus_tool` (no se empaquetan todavía).
- **Capítulos, subtítulos y audios extra**: los subtítulos suaves admiten SRT y
  VTT en UTF-8 (máx. 10 MB); MP4 incrusta texto plano (`mov_text`) y pierde
  estilos complejos, MKV usa SRT y WebM usa WebVTT. Las pistas de audio extra se
  limitan a pistas propias del Editor (no pistas de video ni mezclas de varias)
  y comparten el códec/bitrate de la pista principal. Los capítulos en WebM
  pueden no mostrarse en todos los reproductores. La exportación con pistas
  extra o subtítulos no usa la búsqueda de calidad sobre las muestras para esos
  streams, pero sí codifica el video igual.
- **Subida**: la app no publica en las redes; exporta el archivo. **Validar tras
  publicar** descarga la versión servida para comprobarla, pero no automatiza
  subidas ni guarda enlaces.
- **Limpieza de ruido y escenas**: RNNoise requiere el modelo en Ajustes →
  Herramientas y el filtro `arnndn` de FFmpeg; está pensado para voz. La
  detección de escenas usa `scdet` de FFmpeg (sin modelos), no está disponible
  con rampas de velocidad y puede fallar en fundidos suaves; se aplica al clip
  seleccionado, no a toda la timeline. Validar tras publicar no admite HDR
  ni videos privados con inicio de sesión.
- **Licencias**: durante el MVP se usa el FFmpeg del sistema. Antes de distribuir
  la app cerrada hay que decidir entre FFmpeg LGPL + solo hardware, una licencia
  comercial de x264/x265, o abrir el código.

## Estructura

```
apps/desktop/        Tauri 2 + React
apps/desktop/src/stitch.css  tema visual basado en el diseño de Stitch
crates/vc-core/      probe, presets, planner, hardware, encoder, estabilización, seguimiento, progress
crates/vc-cli/       CLI de laboratorio
presets/             presets JSON embebidos en el binario
lab/                 VMAF, HDR, corpus y procedimiento de validación
```

## CLI

```bash
cargo run -p vc-cli -- probe /ruta/video.mp4
cargo run -p vc-cli -- encoders
cargo run -p vc-cli -- presets
cargo run -p vc-cli -- plan /ruta/video.mp4 --preset instagram-reels
cargo run -p vc-cli -- encode /ruta/video.mp4 --preset instagram-reels --out salida.mp4
cargo run -p vc-cli -- encode /ruta/hdr.mp4 --preset youtube-1080p --out hdr.mp4
cargo run -p vc-cli -- voice-analyze /ruta/video.mp4
cargo run -p vc-cli -- encode /ruta/video.mp4 --preset youtube-1080p \
  --voice-level balanced --out salida-nivelada.mp4
# Seguir una zona x,y,ancho,alto (0–1) entre dos instantes
cargo run -p vc-cli --release -- track /ruta/video.mp4 \
  --zone=0.3,0.4,0.2,0.2 --from 2 --to 8 [--surface] [--json]
```

El CLI usa el mismo core que la app; sirve para validar presets y para el
laboratorio.

## Próximos pasos

1. Validación HDR con clips reales de iPhone Dolby Vision y Android HDR10, y
   subida a un canal de YouTube de prueba.
2. VMAF integrado en la app (calidad objetivo, no bitrate fijo).
3. Builds de Windows/macOS con Tauri.
4. App móvil nativa: SwiftUI + VideoToolbox en iOS; Kotlin + Media3/MediaCodec
   en Android.
5. Presets remotos para adaptarse a cambios de las plataformas.
