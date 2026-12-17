use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodeProgress {
    pub frame: Option<u64>,
    pub fps: Option<f64>,
    pub bitrate_kbps: Option<f64>,
    pub total_size: Option<u64>,
    pub out_time_sec: Option<f64>,
    pub speed: Option<f64>,
    pub percent: Option<f64>,
    pub done: bool,
}

pub struct ProgressParser {
    duration: f64,
    current: EncodeProgress,
}

impl ProgressParser {
    pub fn new(duration: f64) -> Self {
        Self {
            duration,
            current: EncodeProgress::default(),
        }
    }

    pub fn feed(&mut self, line: &str) -> &EncodeProgress {
        let line = line.trim();
        let Some((key, value)) = line.split_once('=') else {
            return &self.current;
        };

        match key {
            "frame" => self.current.frame = value.parse().ok(),
            "fps" => self.current.fps = value.parse().ok(),
            "bitrate" => self.current.bitrate_kbps = parse_bitrate(value),
            "total_size" => self.current.total_size = value.parse().ok(),
            "out_time" => {
                if let Some(seconds) = parse_time(value) {
                    self.current.out_time_sec = Some(seconds);
                    self.update_percent();
                }
            }
            "out_time_us" => {
                if let Ok(microseconds) = value.parse::<f64>() {
                    self.current.out_time_sec = Some(microseconds / 1_000_000.0);
                    self.update_percent();
                }
            }
            "speed" => {
                self.current.speed = value.trim_end_matches('x').parse().ok();
            }
            "progress" if value == "end" => {
                self.current.done = true;
                self.current.percent = Some(100.0);
            }
            _ => {}
        }

        &self.current
    }

    fn update_percent(&mut self) {
        if self.duration > 0.0
            && let Some(time) = self.current.out_time_sec
        {
            self.current.percent = Some((time / self.duration * 100.0).clamp(0.0, 100.0));
        }
    }
}

fn parse_bitrate(value: &str) -> Option<f64> {
    let value = value.trim().trim_end_matches("kbits/s");
    value.parse().ok()
}

fn parse_time(value: &str) -> Option<f64> {
    if value == "N/A" {
        return None;
    }
    let parts: Vec<&str> = value.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let hours: f64 = parts[0].parse().ok()?;
    let minutes: f64 = parts[1].parse().ok()?;
    let seconds: f64 = parts[2].parse().ok()?;
    Some(hours * 3600.0 + minutes * 60.0 + seconds)
}
