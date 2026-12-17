# Validación HDR

Alcance: HDR10 y HLG para YouTube, y conversión a SDR para Instagram, TikTok y
Facebook. La app conserva la capa base de Dolby Vision; no conserva metadata
dinámica.

## Qué se valida

1. Que el probe detecte HDR y su formato.
2. Que el plan use HEVC Main10, 10 bits y los tags BT.2020 correctos.
3. Que el archivo final conserve mastering display y content light si la fuente
   los trae.
4. Que YouTube lo reconozca como HDR.
5. Que las redes sociales sigan recibiendo SDR BT.709.

## Clips sintéticos

HDR10 (PQ):

```bash
ffmpeg -y -f lavfi -i testsrc2=size=640x360:rate=30 \
  -f lavfi -i sine=frequency=440:sample_rate=48000 -t 2 \
  -vf "format=yuv420p10le" -c:v libx265 -preset ultrafast \
  -x265-params "hdr-opt=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400" \
  -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc \
  -pix_fmt yuv420p10le -c:a aac -b:a 128k -shortest /tmp/vc-hdr10.mp4
```

HLG:

```bash
ffmpeg -y -f lavfi -i testsrc2=size=640x360:rate=30 \
  -f lavfi -i sine=frequency=440:sample_rate=48000 -t 2 \
  -vf "format=yuv420p10le" -c:v libx265 -preset ultrafast \
  -x265-params "repeat-headers=1:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc" \
  -color_primaries bt2020 -color_trc arib-std-b67 -colorspace bt2020nc \
  -pix_fmt yuv420p10le -c:a aac -b:a 128k -shortest /tmp/vc-hlg.mp4
```

Estos clips sirven para probar el pipeline y la metadata. Para validar el look
real hacen falta clips de cámara.

## Probe

```bash
ffprobe -v error -select_streams v:0 \
  -show_entries stream=codec_name,profile,pix_fmt,color_space,color_transfer,color_primaries,color_range,codec_tag_string \
  -of default=nw=1 salida.mp4
```

La metadata de mastering display y content light está en los frames, no en
`-show_streams`:

```bash
ffprobe -v error -select_streams v:0 -read_intervals '%+#1' \
  -show_frames -show_entries frame=side_data_list -print_format json salida.mp4
```

Salida esperada para HDR10:

- `codec_name=hevc`
- `profile=Main 10`
- `pix_fmt=yuv420p10le`
- `color_transfer=smpte2084`
- `color_primaries=bt2020`
- `color_space=bt2020nc`
- `codec_tag_string=hvc1`
- `Mastering display metadata` y `Content light level metadata` en el frame

Para HLG, `color_transfer=arib-std-b67`; no hace falta mastering display.

## Encode con el CLI

```bash
# VA-API (rápido; en RX 6600 conserva la metadata)
cargo run -p vc-cli -- encode /tmp/vc-hdr10.mp4 --preset youtube-1080p \
  --out /tmp/vc-hdr10-vaapi.mp4

# libx265 (más lento; fallback de calidad)
cargo run -p vc-cli -- encode /tmp/vc-hdr10.mp4 --preset youtube-1080p \
  --encoder libx265 --out /tmp/vc-hdr10-x265.mp4
```

En la app, la calidad **Máxima** y el ajuste **Automático** usan hardware HDR si
está disponible; **Software** fuerza libx265.

## Clips reales

Necesarios para cerrar la validación:

- iPhone con HDR/Dolby Vision (perfil 8.4 suele ser HLG en la capa base)
- Android con HDR10
- HLG de cámara o consola, si está disponible

Procedimiento:

1. Copiar los clips a una carpeta local.
2. `cargo run -p vc-cli -- probe clip.mp4 --json` y revisar `hdr`.
3. Codificar con YouTube 1080p y 4K.
4. Verificar con `ffprobe` y reproducir en un display HDR.
5. Subir a un canal de prueba de YouTube y comprobar el badge HDR.
6. Comparar visualmente contra el original.

## Limitaciones conocidas

- Dolby Vision: se conserva la capa base HDR, pero no la metadata dinámica.
  YouTube no acepta Dolby Vision.
- Dolby Vision perfil 5: no tiene capa base compatible; se convierte a SDR.
- HDR10+: se conserva como HDR10 base, sin metadata dinámica.
- NVENC/QSV: la metadata HDR está pendiente de validar en esas máquinas.
- `lab/vmaf.sh` fuerza BT.709; **no usar para HDR**. La validación HDR es
  metadata + reproducción en display HDR + subida a YouTube.

## Resultados en este equipo

- RX 6600 / Mesa 25.2 / FFmpeg 6.1.1:
  - HDR10 por VA-API con `-sei hdr`: HEVC Main10, BT.2020/PQ, mastering display
    y content light preservados.
  - HDR10 por libx265: ídem.
  - HLG por ambos: HEVC Main10, `arib-std-b67`.
- El fallback automático a software funciona si el encoder HDR falla.
