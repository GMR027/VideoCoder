//! Fotogramas en gris desde FFmpeg, hacia adelante o hacia atrás.

use super::flow::Gray;
use crate::error::{Error, Result};
use std::collections::VecDeque;
use std::io::Read;
use std::process::{Child, ChildStdout, Command, Stdio};

/// Fotogramas por bloque al recorrer el video al revés.
const BACKWARD_CHUNK: i64 = 48;

/// Fracción exacta para los fps NTSC; decimal en el resto.
pub fn fps_ratio(fps: f64) -> String {
    for base in [24.0, 30.0, 48.0, 60.0, 120.0] {
        if (fps - base * 1000.0 / 1001.0).abs() < 0.002 {
            return format!("{}/1001", base as u32 * 1000);
        }
    }
    if (fps - fps.round()).abs() < 0.0005 {
        format!("{}", fps.round())
    } else {
        format!("{fps:.5}")
    }
}

/// fps reales tras `fps_ratio`, para que los tiempos no se desfasen.
pub fn exact_fps(fps: f64) -> f64 {
    let ratio = fps_ratio(fps);
    match ratio.split_once('/') {
        Some((top, bottom)) => {
            top.parse::<f64>().unwrap_or(fps) / bottom.parse::<f64>().unwrap_or(1.0)
        }
        None => ratio.parse().unwrap_or(fps),
    }
}

pub struct FrameSource {
    ffmpeg: std::path::PathBuf,
    path: String,
    fps: f64,
    width: usize,
    height: usize,
    /// Próximo fotograma que se entregará.
    cursor: i64,
    backward: bool,
    stream: Option<(Child, ChildStdout)>,
    buffered: VecDeque<(i64, Vec<u8>)>,
}

impl FrameSource {
    pub fn new(
        ffmpeg: &std::path::Path,
        path: &str,
        fps: f64,
        width: usize,
        height: usize,
        first: i64,
        backward: bool,
    ) -> Self {
        Self {
            ffmpeg: ffmpeg.to_path_buf(),
            path: path.to_string(),
            fps: exact_fps(fps),
            width,
            height,
            cursor: first,
            backward,
            stream: None,
            buffered: VecDeque::new(),
        }
    }

    fn open(&self, first: i64, count: Option<i64>) -> Result<(Child, ChildStdout)> {
        let mut command = Command::new(&self.ffmpeg);
        command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
        if first > 0 {
            // Un cuarto de fotograma antes: el redondeo no salta el que buscamos.
            let seek = (first as f64 - 0.25) / self.fps;
            command.args(["-ss", &format!("{seek:.6}")]);
        }
        command.args(["-i", &self.path, "-an", "-sn", "-dn", "-map", "0:v:0"]);
        if let Some(count) = count {
            command.args(["-frames:v", &count.to_string()]);
        }
        let mut child = command
            .args([
                "-vf",
                &format!(
                    "fps={},scale={}:{}:flags=area,format=gray",
                    fps_ratio(self.fps),
                    self.width,
                    self.height
                ),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "gray",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|source| Error::Process {
                tool: "ffmpeg".to_string(),
                source,
            })?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| Error::Other("FFmpeg no entregó fotogramas.".to_string()))?;
        Ok((child, stdout))
    }

    fn close(&mut self) {
        if let Some((mut child, stdout)) = self.stream.take() {
            drop(stdout);
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    /// Siguiente fotograma en el sentido pedido, o `None` al acabarse el video.
    pub fn next_frame(&mut self) -> Result<Option<(i64, Gray)>> {
        let found = if self.backward {
            self.next_backward()?
        } else {
            self.next_forward()?
        };
        Ok(found.map(|(index, bytes)| {
            (index, Gray::from_bytes(self.width, self.height, &bytes))
        }))
    }

    fn next_forward(&mut self) -> Result<Option<(i64, Vec<u8>)>> {
        if self.stream.is_none() {
            self.stream = Some(self.open(self.cursor, None)?);
        }
        let Some((_, stdout)) = self.stream.as_mut() else {
            return Ok(None);
        };
        let mut bytes = vec![0; self.width * self.height];
        if stdout.read_exact(&mut bytes).is_err() {
            return Ok(None);
        }
        let index = self.cursor;
        self.cursor += 1;
        Ok(Some((index, bytes)))
    }

    fn next_backward(&mut self) -> Result<Option<(i64, Vec<u8>)>> {
        if self.buffered.is_empty() && self.cursor >= 0 {
            let first = (self.cursor - BACKWARD_CHUNK + 1).max(0);
            let count = self.cursor - first + 1;
            self.stream = Some(self.open(first, Some(count))?);
            for index in first..=self.cursor {
                let mut bytes = vec![0; self.width * self.height];
                let Some((_, stdout)) = self.stream.as_mut() else {
                    break;
                };
                if stdout.read_exact(&mut bytes).is_err() {
                    break;
                }
                self.buffered.push_back((index, bytes));
            }
            self.close();
            self.cursor = first - 1;
        }
        Ok(self.buffered.pop_back())
    }
}

impl Drop for FrameSource {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ntsc_rates_are_exact() {
        assert_eq!(fps_ratio(29.97), "30000/1001");
        assert_eq!(fps_ratio(23.976023), "24000/1001");
        assert_eq!(fps_ratio(25.0), "25");
        assert!((exact_fps(59.94) - 60000.0 / 1001.0).abs() < 1e-9);
    }
}
