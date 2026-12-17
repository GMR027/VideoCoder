# Laboratorio de nivelación de voz

Este laboratorio valida el motor de nivelación con videos reales de internet.
Los clips **no se versionan** en el repositorio: solo se guardan las URLs, la
licencia y los resultados en este documento.

## Requisitos

- `ffmpeg` y `ffprobe`.
- `yt-dlp` para descargar fragmentos de YouTube.
- El CLI de VC: `cargo run -p vc-cli -- ...`.

Instalación local de `yt-dlp` sin tocar el sistema:

```bash
python3 -m pip install --user yt-dlp
```

## Corpus

Se priorizan videos con licencia **Creative Commons** o de **dominio público**.
Cada clip debe ser de 20–60 segundos y cubrir una de estas categorías:

1. Entrevista con dos voces, una baja y otra alta.
2. Vlog donde la persona se aleja y se acerca del micrófono.
3. Voz con música continua de fondo.
4. Entrevista en calle con ruido.
5. Susurro/grito o variación dramática.
6. Audio de teléfono mono.
7. Clip ya normalizado (control).
8. Clip con clipping.
9. Música/ambiente para detectar pumping.
10. Voz con reverberación o eco.

Ejemplo con un fragmento de *Tears of Steel* (Blender Foundation, CC BY 3.0):

```bash
mkdir -p lab/audio/corpus
yt-dlp -f "bv*[height<=720]+ba/b[height<=720]" \
  --download-sections "*00:02:00-00:03:00" \
  -o "lab/audio/corpus/tears.%(ext)s" \
  "https://www.youtube.com/watch?v=R6MlUcmOul8"
```

El script `fetch.sh` envuelve este comando y comprueba que el archivo se haya
creado.

## Análisis

```bash
cargo run -p vc-cli -- voice-analyze lab/audio/corpus/tears.webm
cargo run -p vc-cli -- voice-analyze lab/audio/corpus/tears.webm --json
```

Métricas que se registran:

- LUFS integrado, LRA y true peak.
- Dispersión p10–p90 de loudness a corto plazo.
- Porcentaje de voz, ruido de fondo y SNR.
- Muestras con clipping.
- Recomendación del modo Automático.

## Procesado por preset

```bash
for preset in soft balanced strong music auto; do
  cargo run -p vc-cli -- encode lab/audio/corpus/tears.webm \
    --preset youtube-1080p --quality balanced \
    --voice-level "$preset" \
    --out "lab/audio/corpus/tears-$preset.mp4"
done
```

Después se mide cada salida:

```bash
ffmpeg -hide_banner -nostats -i lab/audio/corpus/tears-balanced.mp4 \
  -af ebur128=peak=true -f null - 2>&1 | grep -E "^    (I|LRA|Peak):"
```

## Criterios de aceptación

- Reducción media de dispersión ≥ 50 % con **Equilibrado**.
- Reducción ≥ 70 % con **Fuerte** en clips limpios.
- Loudness final dentro de ±1 LU del target social (−14 LUFS).
- True peak ≤ −1 dBTP (con margen de codificación AAC).
- Al menos 8 de 10 clips “mejor o igual” en A/B, ninguno “mucho peor”.
- Sin desincronización audio/vídeo.
- Con **Desactivado**, el resultado no cambia respecto al comportamiento actual.

## Resultados

Completar esta tabla al validar:

| Clip | Licencia | Categoría | Original I/LRA/TP | Equilibrado I/LRA/TP | Fuerte I/LRA/TP | A/B |
| --- | --- | --- | --- | --- | --- | --- |
| Tears of Steel (fragmento) | CC BY 3.0 | Voz + música + efectos | −15,8 / 20,5 / −0,5 | −14,1 / 6,7 / −2,1 | −14,1 / 5,0 / −1,5 | Mejor |
| Cosmos Laundromat (fragmento) | CC BY 4.0 | Voz + música, poca variación | −20,1 / 2,8 / −3,6 | Solo normalizar: −14,3 / 2,4 / −2,2 | — | Igual |
| Voz TTS con 4 niveles | Sintético | 28,8 LU de variación | −24,3 / 22,5 / −1,9 | −14,9 / 6,2 / −2,9 | −14,3 / 3,1 / −2,3 | Mejor |

En el clip ya uniforme (Cosmos) el modo Automático recomienda **Solo
normalizar**, no nivelación dinámica. En Tears el modo Automático elige
**Suave**; para reducir más la variación se puede forzar **Equilibrado**.


## Notas

- YouTube puede aplicar su propia normalización al reproducir, pero el archivo
  descargado conserva la mezcla subida. Para medir se usa el archivo, no la
  reproducción web.
- Los clips de prueba se borran o se mantienen fuera del control de versiones.
- La nivelación actúa sobre la mezcla completa, así que la música también se
  mueve. Ese es el comportamiento acordado para el Preparador.
