//! Detección local de caras y matrículas con OpenCV en un proceso auxiliar.
//!
//! El runtime (OpenCV headless + NumPy) y el modelo de matrículas se descargan
//! bajo demanda desde Ajustes → Herramientas. El worker lee fotogramas RGB
//! crudos por stdin y devuelve cajas normalizadas por fotograma en JSON.

use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};

pub const WORKER_FILENAME: &str = "vision_worker.py";

pub const WORKER_SCRIPT: &str = r#"import json
import os
import sys

import cv2
import numpy as np


def arg_value(args, name, default=None):
    if name in args:
        index = args.index(name)
        if index + 1 < len(args):
            return args[index + 1]
    return default


def main():
    args = sys.argv[1:]
    mode = arg_value(args, "--mode", "detect")
    width = int(arg_value(args, "--width", "480"))
    height = int(arg_value(args, "--height", "270"))
    frame_count = int(arg_value(args, "--frames", "0"))
    plate_path = arg_value(args, "--plates")
    strength = float(arg_value(args, "--strength", "0.5"))
    frame_bytes = width * height * 3
    if mode == "enhance":
        face_cascade = cv2.CascadeClassifier(
            os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
        )
        min_face = max(16, int(width / 20))
        while True:
            raw = sys.stdin.buffer.read(frame_bytes)
            if len(raw) < frame_bytes:
                break
            frame = np.frombuffer(raw, dtype=np.uint8).reshape((height, width, 3)).copy()
            gray = cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
            gray = cv2.equalizeHist(gray)
            if not face_cascade.empty():
                faces = face_cascade.detectMultiScale(
                    gray, scaleFactor=1.1, minNeighbors=4, minSize=(min_face, min_face)
                )
                for (x, y, w, h) in faces:
                    ex, ey = int(w * 0.18), int(h * 0.18)
                    x0, y0 = max(0, x - ex), max(0, y - ey)
                    x1, y1 = min(width, x + w + ex), min(height, y + h + ey)
                    if x1 - x0 < 8 or y1 - y0 < 8:
                        continue
                    roi = frame[y0:y1, x0:x1]
                    enhanced = cv2.detailEnhance(
                        roi, sigma_s=10 + 35 * strength, sigma_r=0.12 + 0.25 * strength
                    )
                    blend = cv2.addWeighted(roi, 1.0 - strength, enhanced, strength, 0)
                    frame[y0:y1, x0:x1] = blend
            sys.stdout.buffer.write(frame.tobytes())
            sys.stdout.buffer.flush()
        return
    data = sys.stdin.buffer.read()
    available = len(data) // frame_bytes
    count = available if frame_count <= 0 else min(available, frame_count)
    face_cascade = cv2.CascadeClassifier(
        os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
    )
    plate_cascade = None
    if plate_path and os.path.isfile(plate_path):
        plate_cascade = cv2.CascadeClassifier(plate_path)

    def clamp(value, low, high):
        return max(low, min(high, value))

    def add_boxes(boxes, rects, kind, expand):
        for (x, y, w, h) in rects:
            ex = w * expand
            ey = h * expand
            x0 = clamp(x - ex, 0.0, width)
            y0 = clamp(y - ey, 0.0, height)
            x1 = clamp(x + w + ex, 0.0, width)
            y1 = clamp(y + h + ey, 0.0, height)
            if x1 - x0 < 4 or y1 - y0 < 4:
                continue
            boxes.append({
                "kind": kind,
                "x": round(x0 / width, 5),
                "y": round(y0 / height, 5),
                "w": round((x1 - x0) / width, 5),
                "h": round((y1 - y0) / height, 5),
            })

    output = []
    min_face = max(12, int(width / 22))
    for index in range(count):
        start = index * frame_bytes
        raw = data[start:start + frame_bytes]
        frame = np.frombuffer(raw, dtype=np.uint8).reshape((height, width, 3))
        gray = cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
        gray = cv2.equalizeHist(gray)
        boxes = []
        if not face_cascade.empty():
            faces = face_cascade.detectMultiScale(
                gray,
                scaleFactor=1.12,
                minNeighbors=4,
                minSize=(min_face, min_face),
            )
            if len(faces):
                add_boxes(boxes, faces, "face", 0.12)
        if plate_cascade is not None and not plate_cascade.empty():
            plates = plate_cascade.detectMultiScale(
                gray,
                scaleFactor=1.1,
                minNeighbors=4,
                minSize=(max(18, int(width / 14)), max(8, int(height / 35))),
            )
            if len(plates):
                add_boxes(boxes, plates, "plate", 0.1)
        output.append(boxes)
    sys.stdout.write(json.dumps(output))


if __name__ == "__main__":
    main()
"#;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VisionBox {
    /// "face" o "plate".
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl VisionBox {
    pub fn center(&self) -> (f64, f64) {
        (self.x + self.w * 0.5, self.y + self.h * 0.5)
    }

    pub fn area(&self) -> f64 {
        self.w.max(0.0) * self.h.max(0.0)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VisionFrame {
    pub time_sec: f64,
    pub boxes: Vec<VisionBox>,
}

/// Interpreta la salida JSON del worker y asigna tiempos a cada fotograma.
pub fn parse_worker_frames(raw: &str, start_sec: f64, fps: f64) -> Result<Vec<VisionFrame>> {
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|error| Error::Other(format!("Salida del detector inválida: {error}")))?;
    let frames = value
        .as_array()
        .ok_or_else(|| Error::Other("El detector no devolvió una lista de fotogramas.".to_string()))?;
    let fps = if fps.is_finite() && fps > 0.0 { fps } else { 4.0 };
    let mut output = Vec::with_capacity(frames.len());
    for (index, frame) in frames.iter().enumerate() {
        let boxes: Vec<VisionBox> = frame
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| serde_json::from_value::<VisionBox>(item.clone()).ok())
            .filter(|item| item.w > 0.002 && item.h > 0.002)
            .collect();
        output.push(VisionFrame {
            time_sec: start_sec + index as f64 / fps,
            boxes,
        });
    }
    Ok(output)
}

/// Filtra cajas dentro de un rango y con área mínima.
pub fn boxes_in_range(
    frames: &[VisionFrame],
    start_sec: f64,
    end_sec: f64,
    min_area: f64,
) -> Vec<VisionFrame> {
    frames
        .iter()
        .filter(|frame| frame.time_sec >= start_sec && frame.time_sec <= end_sec)
        .map(|frame| VisionFrame {
            time_sec: frame.time_sec,
            boxes: frame
                .boxes
                .iter()
                .filter(|item| item.area() >= min_area)
                .cloned()
                .collect(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsea_fotogramas_y_tiempos() {
        let raw = r#"[[{"kind":"face","x":0.1,"y":0.2,"w":0.3,"h":0.4}],[]]"#;
        let frames = parse_worker_frames(raw, 2.0, 4.0).unwrap();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].time_sec, 2.0);
        assert_eq!(frames[1].time_sec, 2.25);
        assert_eq!(frames[0].boxes.len(), 1);
        let (cx, cy) = frames[0].boxes[0].center();
        assert!((cx - 0.25).abs() < 0.001);
        assert!((cy - 0.4).abs() < 0.001);
    }

    #[test]
    fn ignora_cajas_muy_pequenas() {
        let raw = r#"[[{"kind":"plate","x":0.1,"y":0.1,"w":0.0005,"h":0.0005}]]"#;
        let frames = parse_worker_frames(raw, 0.0, 2.0).unwrap();
        assert!(frames[0].boxes.is_empty());
    }
}
