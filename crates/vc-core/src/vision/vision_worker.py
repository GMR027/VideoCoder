"""Detección y realce de caras y matrículas con OpenCV para VC.

Lee fotogramas RGB24 por stdin. En `detect` escribe una línea JSON por
fotograma con las cajas (0-1); en `enhance` devuelve los fotogramas.
"""

import json
import os
import sys

import cv2
import numpy as np

FACE_SCORE = 0.6
ENHANCE_DETECT_SIDE = 960


def option(name, default=None):
    args = sys.argv[1:]
    if name in args[:-1]:
        return args[args.index(name) + 1]
    return default


class FaceDetector:
    """YuNet; si no carga, el clasificador Haar que trae OpenCV."""

    def __init__(self, model, width, height):
        self.min_side = max(12, max(width, height) // 40)
        self.yunet = None
        self.haar = None
        try:
            self.yunet = cv2.FaceDetectorYN.create(
                model, "", (width, height), FACE_SCORE, 0.3, 5000
            )
        except (AttributeError, cv2.error) as error:
            print(f"YuNet no disponible: {error}", file=sys.stderr)
            self.haar = cv2.CascadeClassifier(
                os.path.join(
                    cv2.data.haarcascades, "haarcascade_frontalface_default.xml"
                )
            )

    def detect(self, rgb):
        """Lista de (x, y, ancho, alto, confianza) en píxeles."""
        if self.yunet is not None:
            faces = self.yunet.detect(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))[1]
            if faces is None:
                return []
            return [(*map(float, face[:4]), float(face[14])) for face in faces]
        gray = cv2.equalizeHist(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY))
        faces = self.haar.detectMultiScale(
            gray, scaleFactor=1.12, minNeighbors=4, minSize=(self.min_side,) * 2
        )
        return [(*map(float, face), 0.6) for face in faces]


def frames(width, height, dtype=np.uint8):
    size = width * height * 3 * np.dtype(dtype).itemsize
    while True:
        raw = sys.stdin.buffer.read(size)
        if len(raw) < size:
            return
        yield np.frombuffer(raw, dtype=dtype).reshape((height, width, 3))


def detect(width, height):
    detector = FaceDetector(option("--faces", ""), width, height)
    plates = None
    plate_path = option("--plates")
    if plate_path and os.path.isfile(plate_path):
        plates = cv2.CascadeClassifier(plate_path)
        if plates.empty():
            plates = None
    long_side = max(width, height)
    plate_size = (max(18, long_side // 24), max(8, long_side // 80))

    for frame in frames(width, height):
        found = [("face", *box) for box in detector.detect(frame)]
        if plates is not None:
            gray = cv2.equalizeHist(cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY))
            found += [
                ("plate", *map(float, box), 0.6)
                for box in plates.detectMultiScale(
                    gray, scaleFactor=1.1, minNeighbors=4, minSize=plate_size
                )
            ]
        boxes = []
        for kind, x, y, w, h, score in found:
            x0, y0 = max(0.0, x), max(0.0, y)
            x1, y1 = min(float(width), x + w), min(float(height), y + h)
            if x1 - x0 < 2 or y1 - y0 < 2:
                continue
            boxes.append(
                {
                    "kind": kind,
                    "x": round(x0 / width, 5),
                    "y": round(y0 / height, 5),
                    "w": round((x1 - x0) / width, 5),
                    "h": round((y1 - y0) / height, 5),
                    "score": round(min(1.0, score), 3),
                }
            )
        sys.stdout.write(json.dumps(boxes) + "\n")
        sys.stdout.flush()


class SteadyFaces:
    """Suaviza cajas y presencia: el realce no parpadea si falla la detección."""

    def __init__(self):
        self.faces = []  # [caja (x, y, w, h), nivel 0-1]

    def update(self, found):
        pending = [np.array(face[:4], dtype=np.float64) for face in found]
        kept = []
        for box, level in self.faces:
            center = box[:2] + box[2:] / 2
            gaps = [np.abs(new[:2] + new[2:] / 2 - center).max() for new in pending]
            nearest = int(np.argmin(gaps)) if gaps else -1
            if nearest >= 0 and gaps[nearest] < max(box[2:]) * 0.6:
                new = pending.pop(nearest)
                kept.append((box + (new - box) * 0.6, min(1.0, level + 0.15)))
            elif level > 0.08:
                kept.append((box, level - 0.08))
        self.faces = kept + [(box, 0.15) for box in pending]
        return self.faces


def enhance(width, height, strength, deep):
    scale = min(1.0, ENHANCE_DETECT_SIDE / max(width, height))
    small = (max(16, round(width * scale)), max(16, round(height * scale)))
    detector = FaceDetector(option("--faces", ""), *small)
    steady = SteadyFaces()
    dtype, unit, top = (np.uint16, 257.0, 65535) if deep else (np.uint8, 1.0, 255)
    for source in frames(width, height, dtype):
        frame = source.copy()
        view = source
        if scale < 1.0:
            view = cv2.resize(source, small, interpolation=cv2.INTER_AREA)
        if deep:
            view = (view >> 8).astype(np.uint8)
        for box, level in steady.update(detector.detect(view)):
            x, y, w, h = box * np.array([width / small[0], height / small[1]] * 2)
            x0, y0 = max(0, int(x - w * 0.25)), max(0, int(y - h * 0.25))
            x1 = min(width, int(x + w * 1.25))
            y1 = min(height, int(y + h * 1.25))
            if x1 - x0 < 8 or y1 - y0 < 8:
                continue
            roi = frame[y0:y1, x0:x1]
            base = np.ascontiguousarray((roi >> 8).astype(np.uint8) if deep else roi)
            sharp = cv2.detailEnhance(
                base, sigma_s=10 + 35 * strength, sigma_r=0.12 + 0.25 * strength
            )
            # Solo cambia la luz (no el tono) y con borde suave en óvalo.
            light = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
            detail = (sharp.astype(np.float32) - base) @ light
            grid_y = np.linspace(-1, 1, y1 - y0, dtype=np.float32)[:, None]
            grid_x = np.linspace(-1, 1, x1 - x0, dtype=np.float32)[None, :]
            radius = np.sqrt(grid_x**2 + grid_y**2)
            mask = np.clip((1.0 - radius) / 0.35, 0.0, 1.0) * strength * level
            blended = roi + (detail * mask * unit)[..., None]
            frame[y0:y1, x0:x1] = np.clip(blended + 0.5, 0, top).astype(dtype)
        sys.stdout.buffer.write(frame.data)
    sys.stdout.buffer.flush()


def main():
    width, height = int(option("--width")), int(option("--height"))
    try:
        if option("--mode", "detect") == "enhance":
            enhance(
                width,
                height,
                float(option("--strength", "0.5")),
                option("--depth", "8") == "16",
            )
        else:
            detect(width, height)
    except BrokenPipeError:
        # VC canceló el trabajo.
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())


if __name__ == "__main__":
    main()
