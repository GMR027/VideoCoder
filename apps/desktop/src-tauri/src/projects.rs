//! Proyectos del Editor y de Estudio en disco: guardar, abrir, recientes,
//! archivos que ya no están donde estaban y copia de recuperación.
//!
//! El archivo es JSON con una envoltura (`format`, `version`, `project`). El
//! contenido de `project` lo valida y migra la interfaz al normalizarlo.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

const FILE_VERSION: u64 = 1;
const MAX_PROJECT_BYTES: u64 = 128 * 1024 * 1024;
const MAX_RECENTS: usize = 12;
/// Límites al buscar archivos perdidos en una carpeta.
const RELINK_MAX_DEPTH: usize = 6;
const RELINK_MAX_ENTRIES: usize = 50_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectKind {
    Editor,
    Studio,
}

impl ProjectKind {
    fn slug(self) -> &'static str {
        match self {
            Self::Editor => "editor",
            Self::Studio => "studio",
        }
    }

    fn format(self) -> &'static str {
        match self {
            Self::Editor => "vc-editor",
            Self::Studio => "vc-studio",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Editor => "vcedit",
            Self::Studio => "vcaudio",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProject {
    path: String,
    project: Value,
    /// Rutas que usa el proyecto y no existen.
    missing: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    path: String,
    name: String,
    /// Milisegundos desde 1970.
    modified_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryState {
    /// Archivo en el que se guardó por última vez, si lo hay.
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    saved_at_ms: u64,
    project: Value,
}

/// Escribe `contents` de forma que el archivo anterior siga intacto si algo
/// falla: se escribe al lado, se asegura en disco y se reemplaza.
pub fn write_atomic(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".tmp");
    let temporary = path.with_file_name(name);
    let written = fs::File::create(&temporary)
        .and_then(|mut file| {
            file.write_all(contents.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&temporary, path));
    written.map_err(|error| {
        let _ = fs::remove_file(&temporary);
        error.to_string()
    })
}

/// Añade la extensión si falta. Al añadirla, el selector ya no ha preguntado
/// por ese nombre: no se sobrescribe un archivo existente sin avisar.
fn target_path(kind: ProjectKind, raw: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(raw.trim());
    let Some(name) = path.file_name().filter(|_| path.is_absolute()) else {
        return Err("La ruta del proyecto no es válida.".to_string());
    };
    let has_extension = path
        .extension()
        .is_some_and(|value| value.eq_ignore_ascii_case(kind.extension()));
    if has_extension {
        return Ok(path);
    }
    let mut name = name.to_os_string();
    name.push(format!(".{}", kind.extension()));
    let path = path.with_file_name(name);
    if path.exists() {
        return Err(format!(
            "Ya existe «{}». Elige ese archivo en la lista para reemplazarlo o usa otro nombre.",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    Ok(path)
}

fn write_project(kind: ProjectKind, raw_path: &str, project: &Value) -> Result<PathBuf, String> {
    if !project.is_object() {
        return Err("El proyecto no es válido.".to_string());
    }
    let path = target_path(kind, raw_path)?;
    let document = serde_json::json!({
        "format": kind.format(),
        "version": FILE_VERSION,
        "project": project,
    });
    let text = serde_json::to_string(&document).map_err(|error| error.to_string())?;
    write_atomic(&path, &text)?;
    Ok(path)
}

fn read_project(kind: ProjectKind, path: &Path) -> Result<Value, String> {
    let metadata =
        fs::metadata(path).map_err(|_| "El archivo del proyecto ya no existe.".to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_PROJECT_BYTES {
        return Err("El archivo no parece un proyecto de VC.".to_string());
    }
    let raw = fs::read_to_string(path).map_err(|error| error.to_string())?;
    let mut document: Value = serde_json::from_str(&raw)
        .map_err(|_| "El archivo del proyecto está dañado o no es de VC.".to_string())?;
    match document.get("format").and_then(Value::as_str) {
        Some(format) if format == kind.format() => {}
        Some("vc-editor") => return Err("Es un proyecto del Editor: ábrelo desde el Editor.".into()),
        Some("vc-studio") => return Err("Es un proyecto de Estudio: ábrelo desde Estudio.".into()),
        _ => return Err("El archivo no es un proyecto de VC.".to_string()),
    }
    if document.get("version").and_then(Value::as_u64).unwrap_or(0) > FILE_VERSION {
        return Err("El proyecto se guardó con una versión más nueva de VC.".to_string());
    }
    let project = document
        .get_mut("project")
        .map(Value::take)
        .unwrap_or_default();
    if !project.is_object() {
        return Err("El archivo del proyecto está incompleto.".to_string());
    }
    Ok(project)
}

/// Recorre los campos `path`, `lutPath`, `fontPath`… con una ruta absoluta.
fn visit_paths(value: &mut Value, visit: &mut dyn FnMut(&mut String)) {
    match value {
        Value::Array(items) => {
            for item in items {
                visit_paths(item, visit);
            }
        }
        Value::Object(fields) => {
            for (key, field) in fields.iter_mut() {
                match field {
                    Value::String(text)
                        if (key == "path" || key.ends_with("Path"))
                            && Path::new(text.as_str()).is_absolute() =>
                    {
                        visit(text);
                    }
                    _ => visit_paths(field, visit),
                }
            }
        }
        _ => {}
    }
}

fn missing_paths(project: &mut Value) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut missing = Vec::new();
    visit_paths(project, &mut |path| {
        if seen.insert(path.clone()) && !Path::new(path.as_str()).is_file() {
            missing.push(path.clone());
        }
    });
    missing
}

fn replace_paths(project: &mut Value, found: &HashMap<String, String>) {
    visit_paths(project, &mut |path| {
        if let Some(replacement) = found.get(path.as_str()) {
            *path = replacement.clone();
        }
    });
}

/// Busca por nombre los archivos perdidos dentro de `directory`. Si hay varios
/// con el mismo nombre gana el que comparte más carpetas finales con la ruta
/// original; si empatan no se adivina.
fn find_missing(directory: &Path, missing: &[String], max_depth: usize) -> HashMap<String, String> {
    let wanted: HashSet<_> = missing
        .iter()
        .filter_map(|path| Path::new(path).file_name().map(ToOwned::to_owned))
        .collect();
    let mut candidates: HashMap<_, Vec<PathBuf>> = HashMap::new();
    let mut pending = vec![(directory.to_path_buf(), 0usize)];
    let mut visited = 0usize;
    'walk: while let Some((current, depth)) = pending.pop() {
        let Ok(entries) = fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > RELINK_MAX_ENTRIES {
                break 'walk;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                if depth < max_depth {
                    pending.push((path, depth + 1));
                }
            } else if wanted.contains(&entry.file_name()) && path.is_file() {
                candidates.entry(entry.file_name()).or_default().push(path);
            }
        }
    }
    let shared_tail = |left: &Path, right: &Path| {
        left.components()
            .rev()
            .zip(right.components().rev())
            .take_while(|(a, b)| a == b)
            .count()
    };
    let mut found = HashMap::new();
    for original in missing {
        let source = Path::new(original);
        let Some(options) = source.file_name().and_then(|name| candidates.get(name)) else {
            continue;
        };
        let best = options
            .iter()
            .map(|path| shared_tail(source, path))
            .max()
            .unwrap_or(0);
        let mut winners = options
            .iter()
            .filter(|path| shared_tail(source, path) == best);
        if let (Some(path), None) = (winners.next(), winners.next()) {
            found.insert(original.clone(), path.to_string_lossy().to_string());
        }
    }
    found
}

fn opened(path: String, mut project: Value) -> OpenedProject {
    let missing = missing_paths(&mut project);
    OpenedProject {
        path,
        project,
        missing,
    }
}

fn state_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join("proyectos"))
        .map_err(|error| error.to_string())
}

fn read_recents(path: &Path) -> Vec<String> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn remember(list: &Path, project: &str) {
    let mut recents = read_recents(list);
    recents.retain(|item| item != project);
    recents.insert(0, project.to_string());
    recents.truncate(MAX_RECENTS);
    // Los recientes son una comodidad: si no se pueden guardar, se sigue.
    if let Ok(text) = serde_json::to_string(&recents) {
        let _ = write_atomic(list, &text);
    }
}

fn recents_path(app: &AppHandle, kind: ProjectKind) -> Result<PathBuf, String> {
    Ok(state_dir(app)?.join(format!("recientes-{}.json", kind.slug())))
}

fn recovery_paths(directory: &Path, kind: ProjectKind) -> (PathBuf, PathBuf) {
    (
        directory.join(format!("sin-guardar-{}.json", kind.slug())),
        directory.join(format!("recuperar-{}.json", kind.slug())),
    )
}

/// Lo que quedó sin guardar en la sesión anterior pasa a «recuperar», para que
/// los cambios de esta sesión no lo pisen mientras el usuario decide.
fn take_recovery(directory: &Path, kind: ProjectKind) -> Option<RecoveryState> {
    let (current, pending) = recovery_paths(directory, kind);
    if current.is_file() {
        let _ = fs::rename(&current, &pending);
    }
    fs::read_to_string(&pending)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

/// Carpeta sugerida para guardar (`…/VC/Proyectos`).
#[tauri::command]
pub fn project_default_dir() -> Result<String, String> {
    let directory = crate::default_vc_dir().join("Proyectos");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.to_string_lossy().to_string())
}

/// Guarda el proyecto y devuelve la ruta final (con extensión).
#[tauri::command]
pub fn project_save(
    app: AppHandle,
    kind: ProjectKind,
    path: String,
    project: Value,
) -> Result<String, String> {
    let saved = write_project(kind, &path, &project)?
        .to_string_lossy()
        .to_string();
    remember(&recents_path(&app, kind)?, &saved);
    Ok(saved)
}

/// Abre un proyecto. Los archivos perdidos que estén junto al proyecto se
/// enlazan solos (proyecto y material movidos juntos).
#[tauri::command]
pub async fn project_open(
    app: AppHandle,
    kind: ProjectKind,
    path: String,
) -> Result<OpenedProject, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Los stickers integrados viven en la caché: se regeneran si faltan.
        let _ = crate::ensure_builtin_stickers(&app);
        let file = PathBuf::from(&path);
        let mut project = read_project(kind, &file)?;
        let missing = missing_paths(&mut project);
        if let (false, Some(parent)) = (missing.is_empty(), file.parent()) {
            replace_paths(&mut project, &find_missing(parent, &missing, 1));
        }
        remember(&recents_path(&app, kind)?, &path);
        Ok(opened(path, project))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Vuelve a localizar en `directory` los archivos que faltan.
#[tauri::command]
pub async fn project_relink(
    path: String,
    mut project: Value,
    directory: String,
) -> Result<OpenedProject, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let missing = missing_paths(&mut project);
        let found = find_missing(Path::new(&directory), &missing, RELINK_MAX_DEPTH);
        replace_paths(&mut project, &found);
        Ok(opened(path, project))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn project_recents(app: AppHandle, kind: ProjectKind) -> Result<Vec<RecentProject>, String> {
    Ok(read_recents(&recents_path(&app, kind)?)
        .into_iter()
        .filter_map(|path| {
            let metadata = fs::metadata(&path).ok()?;
            let modified_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|value| value.as_millis() as u64)
                .unwrap_or(0);
            let name = Path::new(&path).file_stem()?.to_string_lossy().to_string();
            Some(RecentProject {
                path,
                name,
                modified_ms,
            })
        })
        .collect())
}

/// Copia de los cambios sin guardar. `state` nulo la borra.
#[tauri::command]
pub fn project_recovery_save(
    app: AppHandle,
    kind: ProjectKind,
    state: Option<RecoveryState>,
) -> Result<(), String> {
    let (current, _) = recovery_paths(&state_dir(&app)?, kind);
    match state {
        Some(state) => {
            let text = serde_json::to_string(&state).map_err(|error| error.to_string())?;
            write_atomic(&current, &text)
        }
        None => match fs::remove_file(&current) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        },
    }
}

/// Cambios sin guardar de la sesión anterior, si los hay.
#[tauri::command]
pub fn project_recovery_take(
    app: AppHandle,
    kind: ProjectKind,
) -> Result<Option<RecoveryState>, String> {
    Ok(take_recovery(&state_dir(&app)?, kind))
}

/// Olvida los cambios recuperables (recuperados o descartados).
#[tauri::command]
pub fn project_recovery_discard(app: AppHandle, kind: ProjectKind) -> Result<(), String> {
    let (_, pending) = recovery_paths(&state_dir(&app)?, kind);
    match fs::remove_file(pending) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("vc-proyectos-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn file(&self, relative: &str) -> String {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"x").unwrap();
            path.to_string_lossy().to_string()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn guarda_y_abre_el_mismo_proyecto() {
        let dir = TempDir::new("ida-vuelta");
        let project = json!({"name": "Boda", "clips": [{"id": "c1", "startSec": 1.25}]});
        let target = dir.0.join("Boda").to_string_lossy().to_string();
        let saved = write_project(ProjectKind::Editor, &target, &project).unwrap();
        assert_eq!(saved.file_name().unwrap(), "Boda.vcedit");
        assert_eq!(read_project(ProjectKind::Editor, &saved).unwrap(), project);
        // Guardar otra vez en el mismo archivo lo reemplaza sin restos.
        let saved_text = saved.to_string_lossy().to_string();
        write_project(ProjectKind::Editor, &saved_text, &json!({"name": "B"})).unwrap();
        assert_eq!(read_project(ProjectKind::Editor, &saved).unwrap()["name"], "B");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    #[test]
    fn no_pisa_un_archivo_al_completar_la_extension() {
        let dir = TempDir::new("extension");
        dir.file("Boda.vcedit");
        let target = dir.0.join("Boda").to_string_lossy().to_string();
        assert!(write_project(ProjectKind::Editor, &target, &json!({})).is_err());
        assert!(target_path(ProjectKind::Editor, "relativa.vcedit").is_err());
    }

    #[test]
    fn rechaza_archivos_ajenos_danados_o_mas_nuevos() {
        let dir = TempDir::new("rechazos");
        let path = dir.0.join("p.vcedit");
        for text in [
            "{roto",
            "{}",
            r#"{"format":"vc-studio","version":1,"project":{}}"#,
            r#"{"format":"vc-editor","version":99,"project":{}}"#,
            r#"{"format":"vc-editor","version":1}"#,
        ] {
            fs::write(&path, text).unwrap();
            assert!(read_project(ProjectKind::Editor, &path).is_err(), "{text}");
        }
    }

    #[test]
    fn localiza_archivos_movidos_y_cambia_todas_sus_referencias() {
        let dir = TempDir::new("mover");
        let moved = dir.file("nuevo/dia1/clip.mp4");
        dir.file("nuevo/dia2/clip.mp4");
        let lut = dir.file("cine.cube");
        let mut project = json!({
            "assets": [{"id": "a", "path": "/no/existe/dia1/clip.mp4"}],
            "clips": [{"lutPath": lut, "tracker": {"kind": "path"}}],
            "graphics": [{"assetPath": "/no/existe/logo.png", "text": "/no/es/ruta"}],
        });
        let missing = missing_paths(&mut project);
        assert_eq!(missing, ["/no/existe/dia1/clip.mp4", "/no/existe/logo.png"]);
        let found = find_missing(&dir.0, &missing, RELINK_MAX_DEPTH);
        replace_paths(&mut project, &found);
        assert_eq!(project["assets"][0]["path"], json!(moved));
        assert_eq!(missing_paths(&mut project), ["/no/existe/logo.png"]);
    }

    #[test]
    fn no_adivina_entre_archivos_con_el_mismo_nombre() {
        let dir = TempDir::new("ambiguo");
        dir.file("a/clip.mp4");
        dir.file("b/clip.mp4");
        let missing = vec!["/no/existe/c/clip.mp4".to_string()];
        assert!(find_missing(&dir.0, &missing, RELINK_MAX_DEPTH).is_empty());
    }

    #[test]
    fn la_recuperacion_no_se_pisa_con_la_sesion_nueva() {
        let dir = TempDir::new("recuperar");
        let kind = ProjectKind::Editor;
        let (current, pending) = recovery_paths(&dir.0, kind);
        assert!(take_recovery(&dir.0, kind).is_none());
        fs::write(&current, r#"{"path":null,"savedAtMs":5,"project":{"name":"A"}}"#).unwrap();
        assert_eq!(take_recovery(&dir.0, kind).unwrap().project["name"], "A");
        // Otra sesión sin cambios lo sigue ofreciendo.
        assert_eq!(take_recovery(&dir.0, kind).unwrap().saved_at_ms, 5);
        assert!(pending.is_file() && !current.exists());
    }

    #[test]
    fn los_recientes_no_se_repiten_y_tienen_limite() {
        let dir = TempDir::new("recientes");
        let list = dir.0.join("lista.json");
        for index in 0..20 {
            remember(&list, &format!("/p/{index}.vcedit"));
        }
        remember(&list, "/p/15.vcedit");
        let recents = read_recents(&list);
        assert_eq!(recents.len(), MAX_RECENTS);
        assert_eq!(recents[0], "/p/15.vcedit");
        assert_eq!(recents.iter().filter(|item| *item == "/p/15.vcedit").count(), 1);
    }
}
