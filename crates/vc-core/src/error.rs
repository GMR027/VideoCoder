use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("ffmpeg no está instalado o no está en PATH")]
    FfmpegNotFound,

    #[error("ffprobe no está instalado o no está en PATH")]
    FfprobeNotFound,

    #[error("no se pudo ejecutar {tool}: {source}")]
    Process {
        tool: String,
        #[source]
        source: std::io::Error,
    },

    #[error("ffprobe falló: {0}")]
    ProbeFailed(String),

    #[error("ffmpeg falló: {0}")]
    EncodeFailed(String),

    #[error("JSON inválido: {0}")]
    Json(#[from] serde_json::Error),

    #[error("error de E/S: {0}")]
    Io(#[from] std::io::Error),

    #[error("archivo no encontrado: {0}")]
    FileNotFound(PathBuf),

    #[error("preset desconocido: {0}")]
    UnknownPreset(String),

    #[error("el archivo no tiene stream de video")]
    NoVideoStream,

    #[error("duración inválida: {0}")]
    InvalidDuration(f64),

    #[error("no hay encoder disponible para {0}")]
    NoEncoder(String),

    #[error("encoder no disponible: {0}")]
    EncoderUnavailable(String),

    #[error("cancelado")]
    Cancelled,

    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, Error>;
