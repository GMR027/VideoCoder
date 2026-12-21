"""Worker de IA para GPUs NVIDIA (ONNX Runtime con TensorRT o CUDA).

Lee fotogramas RGB24 crudos por stdin y escribe por stdout los fotogramas
procesados, sin pasar por disco:

  run --width W --height H [--upscale-model M.onnx] [--rife-model R.onnx
      --multiplier N] --cache DIR

- Superresolución Real-ESRGAN x4 por teselas de tamaño fijo (un solo motor
  TensorRT, memoria acotada) con margen de contexto para que no haya costuras.
- Interpolación RIFE v4.25 (variante v2 de vs-mlrt: entrada [N, 7, H, W] =
  imagen A, imagen B, instante). En cortes de escena repite el fotograma en
  vez de inventar una mezcla fantasma.

El avance va a stderr como `frame N`. Lo instala y lo ejecuta VC.
"""

import argparse
import ctypes
import glob
import os
import sys

import numpy as np

# Margen de contexto de cada tesela y tamaño útil.
TILE = 256
PAD = 16
# RIFE necesita dimensiones múltiplo de 64.
RIFE_MULTIPLE = 64
# Diferencia media (0-255) a partir de la cual se considera corte de escena.
SCENE_CUT = 40.0


def log(message):
    sys.stderr.write(message + "\n")
    sys.stderr.flush()


def preload_tensorrt():
    """Carga las bibliotecas de TensorRT instaladas por pip, si las hay."""
    try:
        import tensorrt_libs  # noqa: F401
    except Exception:
        return False
    base = os.path.dirname(sys.modules["tensorrt_libs"].__file__)
    for lib in sorted(glob.glob(os.path.join(base, "libnvinfer*.so*"))):
        try:
            ctypes.CDLL(lib, mode=ctypes.RTLD_GLOBAL)
        except OSError:
            pass
    return True


class Runner:
    """Sesión de ONNX Runtime: TensorRT (fp16) si está, si no CUDA."""

    def __init__(self, path, cache):
        import onnxruntime as ort

        self.ort = ort
        self.path = path
        self.cache = cache
        if hasattr(ort, "preload_dlls"):
            try:
                ort.preload_dlls()
            except Exception:
                pass
        self.trt = preload_tensorrt() and "TensorrtExecutionProvider" in ort.get_available_providers()
        self.session = self._open(self.trt)

    def _open(self, trt):
        providers = []
        if trt:
            os.makedirs(self.cache, exist_ok=True)
            providers.append(
                (
                    "TensorrtExecutionProvider",
                    {
                        "trt_fp16_enable": True,
                        "trt_engine_cache_enable": True,
                        "trt_engine_cache_path": self.cache,
                        "trt_timing_cache_enable": True,
                    },
                )
            )
        providers += ["CUDAExecutionProvider", "CPUExecutionProvider"]
        try:
            session = self.ort.InferenceSession(self.path, providers=providers)
        except Exception as error:
            if not trt:
                raise
            log(f"TensorRT no disponible ({error}); se usa CUDA")
            self.trt = False
            return self._open(False)
        log(f"backend {session.get_providers()[0]} {os.path.basename(self.path)}")
        if session.get_providers()[0] == "CPUExecutionProvider":
            log("aviso: sin CUDA; la IA irá por CPU (muy lenta)")
        self.input = session.get_inputs()[0].name
        return session

    def __call__(self, tensor):
        try:
            return self.session.run(None, {self.input: tensor})[0]
        except Exception as error:
            if not self.trt:
                raise
            # El motor TensorRT se construye en la primera ejecución.
            log(f"TensorRT falló ({error}); se usa CUDA")
            self.trt = False
            self.session = self._open(False)
            return self.session.run(None, {self.input: tensor})[0]


def to_tensor(image):
    """uint8 HxWx3 → float32 1x3xHxW en 0-1."""
    return np.ascontiguousarray(image.transpose(2, 0, 1)[None].astype(np.float32) / 255.0)


def to_image(tensor):
    """float32 1x3xHxW → uint8 HxWx3."""
    return (np.clip(tensor[0].transpose(1, 2, 0), 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)


def upscale_frame(image, infer, scale=4, tile=TILE, pad=PAD):
    """Escala por teselas fijas de (tile + 2·pad) con contexto en los bordes."""
    height, width = image.shape[:2]
    extra_y = (tile - height % tile) % tile
    extra_x = (tile - width % tile) % tile
    padded = np.pad(image, ((pad, pad + extra_y), (pad, pad + extra_x), (0, 0)), mode="edge")
    out = np.empty(((height + extra_y) * scale, (width + extra_x) * scale, 3), dtype=np.uint8)
    size = tile + 2 * pad
    for y in range(0, height + extra_y, tile):
        for x in range(0, width + extra_x, tile):
            result = to_image(infer(to_tensor(padded[y : y + size, x : x + size])))
            out[y * scale : (y + tile) * scale, x * scale : (x + tile) * scale] = result[
                pad * scale : (pad + tile) * scale, pad * scale : (pad + tile) * scale
            ]
    return out[: height * scale, : width * scale]


def interpolate_frame(first, second, instant, infer, multiple=RIFE_MULTIPLE):
    """Fotograma intermedio en `instant` (0-1) entre dos imágenes."""
    height, width = first.shape[:2]
    extra_y = (multiple - height % multiple) % multiple
    extra_x = (multiple - width % multiple) % multiple
    pad = ((0, extra_y), (0, extra_x), (0, 0))
    a = to_tensor(np.pad(first, pad, mode="edge"))
    b = to_tensor(np.pad(second, pad, mode="edge"))
    t = np.full((1, 1) + a.shape[2:], instant, dtype=np.float32)
    result = infer(np.concatenate([a, b, t], axis=1))
    return to_image(result[:, :3, : height, : width])


def is_scene_cut(first, second):
    small_a = first[::8, ::8].astype(np.int16)
    small_b = second[::8, ::8].astype(np.int16)
    return float(np.abs(small_a - small_b).mean()) > SCENE_CUT


def process(read, write, width, height, upscale=None, interpolate=None, multiplier=1, progress=None):
    """Bucle principal. Devuelve los fotogramas escritos (entrada × multiplicador)."""
    frame_bytes = width * height * 3
    previous = None
    written = 0
    index = 0
    while True:
        raw = read(frame_bytes)
        if len(raw) < frame_bytes:
            break
        current = np.frombuffer(raw, dtype=np.uint8).reshape(height, width, 3)
        if upscale is not None:
            current = upscale(current)
        if multiplier > 1 and previous is not None:
            cut = is_scene_cut(previous, current)
            for step in range(1, multiplier):
                middle = previous if cut else interpolate(previous, current, step / multiplier)
                write(middle.tobytes())
                written += 1
        write(current.tobytes())
        written += 1
        previous = current
        index += 1
        if progress is not None:
            progress(index)
    # El último fotograma ocupa su intervalo completo: se repite.
    if multiplier > 1 and previous is not None:
        for _ in range(1, multiplier):
            write(previous.tobytes())
            written += 1
    return written


def read_exact(stream):
    def read(size):
        chunks = []
        remaining = size
        while remaining > 0:
            chunk = stream.read(remaining)
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    return read


def extract(archive, member, destination):
    import py7zr
    import shutil
    import tempfile

    with tempfile.TemporaryDirectory(dir=os.path.dirname(destination)) as temp:
        with py7zr.SevenZipFile(archive, mode="r") as source:
            source.extract(path=temp, targets=[member])
        shutil.move(os.path.join(temp, member), destination)


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run")
    run.add_argument("--width", type=int, required=True)
    run.add_argument("--height", type=int, required=True)
    run.add_argument("--upscale-model")
    run.add_argument("--rife-model")
    run.add_argument("--multiplier", type=int, default=1)
    run.add_argument("--cache", required=True)
    unpack = commands.add_parser("extract")
    unpack.add_argument("archive")
    unpack.add_argument("member")
    unpack.add_argument("destination")
    probe = commands.add_parser("probe")
    probe.add_argument("model")
    probe.add_argument("--cache", required=True)
    args = parser.parse_args()

    if args.command == "extract":
        extract(args.archive, args.member, args.destination)
        return
    if args.command == "probe":
        Runner(args.model, args.cache)
        return

    upscale = None
    if args.upscale_model:
        upscaler = Runner(args.upscale_model, args.cache)
        upscale = lambda image: upscale_frame(image, upscaler)  # noqa: E731
    interpolate = None
    if args.rife_model and args.multiplier > 1:
        rife = Runner(args.rife_model, args.cache)
        interpolate = lambda a, b, t: interpolate_frame(a, b, t, rife)  # noqa: E731

    def write(data):
        sys.stdout.buffer.write(data)

    def progress(index):
        if index % 4 == 0:
            log(f"frame {index}")

    written = process(
        read_exact(sys.stdin.buffer),
        write,
        args.width,
        args.height,
        upscale,
        interpolate,
        args.multiplier if interpolate else 1,
        progress,
    )
    sys.stdout.buffer.flush()
    log(f"done {written}")


if __name__ == "__main__":
    main()
