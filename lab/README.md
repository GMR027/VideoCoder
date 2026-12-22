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

## Motor de calidad

```bash
# Velocidad: fast (GPU), quality (CPU, por defecto) o monster.
cargo run -p vc-cli -- encode VID_….mp4 --preset instagram-reels --speed quality --out reels.mp4
# Sin búsqueda por VMAF ni mejoras (comportamiento anterior):
cargo run -p vc-cli -- encode VID_….mp4 --preset instagram-reels --no-vmaf-search --no-enhance --out base.mp4
# IA local:
cargo run -p vc-cli -- ai status
cargo run -p vc-cli -- ai install upscale        # Real-ESRGAN, 45 MB
cargo run -p vc-cli -- ai install interpolate    # RIFE v4.6, 411 MB (solo se conserva el modelo v4.6)
cargo run -p vc-cli -- encode proxy.mp4 --preset instagram-reels --ai-upscale --fps 60 --out ia.mp4
```

Si se abre un `LRV_*.lrv` (Insta360), `GL*.LRV` (GoPro) o `*.LRF` (DJI), la app
usa el original de la misma carpeta.

Para medir VMAF, empareja los fotogramas por índice
(`settb=1/90000,setpts=N*3000`), no con `setpts=N/FRAME_RATE/TB`: con 29.97 fps
el redondeo desplaza parejas y da caídas falsas cada pocos fotogramas.

Medido con `VID_20261219_171735_001.mp4` (Insta360, 4K vertical HEVC, 52.7 Mbps, 18 s):

| Salida | Peso | VMAF |
|---|---|---|
| Antes: desde el LRV, `h264_vaapi` | 720×1280, 7.9 Mbps | — (proxy 720p) |
| Instagram 1080×1920, x264 `slower` | 26.4 Mbps (techo de la plataforma) | 99.0 (6 s) |
| VA-API a 24 Mbps, mismo tramo | 23.9 Mbps | 94.1 |
| Archivo final AV1 10 bits 4K, CRF por VMAF | 15.3 Mbps, 28 % del original | 95.4 (p5 92.8) |

### Velocidad del motor (2026-12-20)

Mismo clip, Archivo final AV1 4K completo (18 s):

| | Búsqueda | Codificación | Total | Resultado |
|---|---|---|---|---|
| Antes (FFmpeg del sistema, SVT-AV1 1.7) | 188 s | 173 s | 361 s | CRF 35, 34.9 MB, VMAF 95.4 |
| FFmpeg local (SVT-AV1 4.3) + pruebas sobre la referencia filtrada | 112 s | 48 s | 162 s | CRF 38, 31.0 MB (25 %), VMAF 95.3 (p5 91.5) |
| + muestras de 1.5 s en 4K | 100 s | 48–60 s | ~160 s | CRF 38, mismo resultado |

- SVT-AV1 en un tramo 4K de 2 s: preset 6 → 7.2 s, 8 → 4.1 s, 10 → 3.3 s. El 8 da casi el mismo
  VMAF que el 6 (−0.01); el 10 queda 0.4–1 punto por debajo, por eso las pruebas usan el 8.
- RX 6600 con VA-API: `-quality` y `-bf` no cambian nada en H.264 (mismo VMAF). A 24 Mbps:
  h264_vaapi 95.5 frente a x264 `slower` 98. El motor de video (VCN) ya va al límite: decodificar
  4K HEVC y codificar 1080p ocupan ~2.3 s por 6 s de video, tres procesos en paralelo solo ganan
  un 16 %. Los monitores de GPU muestran el motor 3D, que el video no usa; lo que sí aprovecha
  ambos es repartir: un video por GPU y otro por CPU a la vez (lo hace el lote).
- `scale_vaapi` en AMD ignora el rango de color (rango completo sale como 0–255 marcado limitado),
  así que las fuentes `yuvj420p` se escalan por CPU.

### IA en AMD (probado en RX 6600, RADV)

- Real-ESRGAN x4plus (45 MB) y RIFE v4.6 (411 MB) de ncnn-Vulkan corren en la GPU AMD sin CUDA ni Python; ambos se instalan verificados con SHA-256.
- `vc encode clip.mp4 --preset youtube-1080p --ai-upscale --fps 60 --no-enhance` usa los dos modelos (la IA ya no depende de que las mejoras de imagen estén activas).
- En el Editor, la IA se aplica a la composición ya montada: primero se renderiza a FFV1 + FLAC (títulos, efectos, seguimiento y audio), después se escala/interpola en la GPU y por último se codifica con el formato elegido. La superresolución actúa cuando el destino supera la resolución del lienzo; las exportaciones de 10 bits se hacen sin IA para no perder precisión.
- La pasada de IA ocupa el mismo carril GPU que la codificación: si otro trabajo la está usando, el siguiente espera y lo indica.

### IA en NVIDIA

`vc ai install nvidia` crea `~/.local/share/vc/models/nvidia/venv` con `onnxruntime-gpu[cuda,cudnn]`
y, si se puede, TensorRT; descarga Real-ESRGAN x4 ONNX (SceneWorks, entrada `[1,3,h,w]`) y RIFE
v4.25 (vs-mlrt `rife_v2`, entrada `[N,7,H,W]`), ambos con SHA-256. El worker
`crates/vc-core/src/quality/ai/vc_nvidia_ai.py` recibe RGB24 por stdin y entrega por stdout;
TensorRT guarda los motores en `trt-cache/` (la primera vez tarda unos minutos). Si TensorRT no
carga, usa CUDA; si la cadena falla, la app reintenta con ncnn-Vulkan. Falta probarlo en una
tarjeta NVIDIA real; en esta máquina solo se validaron modelos y lógica con pruebas.

## Motor de codificación: mediciones (2026-12-21)

Ryzen 5 8600G (6c/12t, AVX-512), RX 6600, clip 4K HEVC de cámara de 23 s.
`VC_TRACE=1 vc encode …` imprime el tiempo de cada paso de la búsqueda.

| Medición | Resultado | Decisión |
| --- | --- | --- |
| Segmentos en paralelo (2 procesos) | SVT-AV1 +7 %, x265 +12 % | descartado: un proceso ya usa 760–990 % de CPU |
| Decodificar en GPU (VA-API) | ahorra ~6 % de CPU | descartado; además el FFmpeg estático de `~/.local/bin` aborta con la libva del sistema |
| Referencia de la búsqueda en y4m en vez de FFV1 | prueba −36 %, VMAF −48 %, mismo puntaje | **activo** |
| Búsqueda Archivo AV1 | 59 s → 38 s; 0 s con caché | **activo** |
| Búsqueda Instagram con techo de 24 Mbps | 48 s (4 pruebas) → 29 s (2) | **activo**: detecta cuándo manda el techo |
| `scale_vaapi` → encoder VA-API | perdía los últimos 12 fotogramas | **corregido** (hwdownload/hwupload tras escalar) |
| h264_vaapi para "Subir a red" | VMAF 97 en 1080p pide ~48 Mbps; en 4K a 69 Mbps queda en 88.8 (x264: 96.4 a 41 Mbps) | opcional (`--gpu-verify`), apagado por defecto |
| Síntesis de grano SVT-AV1 (mismo CRF) | −4 a −9 % de tamaño, +65 % de tiempo | descartado |

### Segunda compresión: el máster no decide (2026-12-21)

Simulación de Instagram (x264 medium a 3.5 Mbps, techo 5 Mbps) sobre el clip
del mar, medido contra la fuente:

| Máster subido | Peso | VMAF tras la plataforma |
| --- | --- | --- |
| Fuente sin comprimir | 2.2 GB | 66.1 |
| x264 slower CRF 16 (antes) | 85 MB | 65.9 |
| x264 medium CRF 16 (ahora) | 87 MB | 66.3 |
| h264_vaapi QP 14 | 139 MB | 65.8 |
| Limpieza y/o nitidez (5 variantes) | 73–89 MB | 65.7–66.4 |

Por eso «Subir a red» ya no busca CRF y usa el preset rápido en modo Calidad:
Instagram pasó de 99 s a 18 s con el mismo peso. Falta calibrar con subidas
reales (descargar con yt-dlp y medir), porque la simulación es aproximada.

### Aplicado tras la calibración (2026-12-21)

- YouTube real (720p H.264 servido): subir 4K o 1080p dio VMAF 38.2 frente a
  37.8; techo a ese bitrate 43.7. El máster no decide.
- «Subir a red» usa siempre el preset rápido, también en Monstruo (el lento
  daba +0.05 VMAF en Instagram con 2.4× más tiempo).
- Instagram baja su techo a 20 Mbps, igual que TikTok y Facebook: los tres
  generan la misma orden y en un lote se codifica una vez y se copia.
- Pendiente de datos reales (no aplicado): techos más bajos para subir más
  rápido y quitar el paso a 4K de YouTube (faltan las versiones VP9/AV1).
