#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;
mod system;

use std::io::Cursor;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{Emitter, Manager};
use zip::ZipArchive;

static PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/payload.zip"));
const VERSION: &str = env!("CARGO_PKG_VERSION");

fn payload() -> Result<ZipArchive<Cursor<&'static [u8]>>, String> {
    ZipArchive::new(Cursor::new(PAYLOAD)).map_err(|e| format!("The setup file is damaged: {e}"))
}

fn uninstalling() -> bool {
    std::env::args().any(|a| a == "--uninstall")
}

#[derive(Serialize)]
struct Info {
    version: &'static str,
    uninstall: bool,
    folder: PathBuf,
    installed: Option<engine::Manifest>,
    providers: Vec<engine::Provider>,
}

#[tauri::command]
fn info() -> Result<Info, String> {
    let existing = system::installed_folder();
    let installed = existing.as_deref().and_then(engine::read_manifest);
    let folder = match (&installed, existing) {
        (Some(_), Some(dir)) => dir,
        _ => system::default_folder(),
    };
    Ok(Info { version: VERSION, uninstall: uninstalling(), folder, installed, providers: engine::providers(&mut payload()?)? })
}

fn perform_install(folder: &Path, components: &[String], desktop: bool, progress: impl FnMut(usize, usize)) -> Result<(), String> {
    engine::install(&mut payload()?, folder, VERSION, components, progress)?;
    system::register(folder, VERSION, desktop)
}

fn perform_uninstall(remove_data: bool) -> Result<(), String> {
    let folder = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
        .filter(|d| engine::read_manifest(d).is_some())
        .or_else(system::installed_folder)
        .ok_or("Beehive is not installed")?;
    engine::uninstall(&folder)?;
    system::unregister();
    if remove_data {
        // Saved connections and history. Passwords stay in Windows Credential Manager.
        let _ = std::fs::remove_dir_all(system::data_folder());
    }
    system::remove_self(&folder);
    Ok(())
}

#[tauri::command]
async fn install(app: tauri::AppHandle, folder: PathBuf, components: Vec<String>, desktop: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        perform_install(&folder, &components, desktop, |done, total| {
            let _ = app.emit("progress", done as f64 / total.max(1) as f64);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn uninstall(remove_data: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || perform_uninstall(remove_data)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn launch(app: tauri::AppHandle, folder: PathBuf) -> Result<(), String> {
    std::process::Command::new(folder.join("Beehive.exe")).current_dir(&folder).spawn().map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

/// `--silent [--dir=PATH]` installs or uninstalls without a window, for scripts and the build's own test.
fn silent() -> Result<(), String> {
    if uninstalling() {
        return perform_uninstall(false);
    }
    let folder = std::env::args()
        .find_map(|a| a.strip_prefix("--dir=").map(PathBuf::from))
        .or_else(system::installed_folder)
        .unwrap_or_else(system::default_folder);
    let components = match engine::read_manifest(&folder) {
        Some(m) => m.components,
        None => engine::providers(&mut payload()?)?.into_iter().map(|p| p.id).collect(),
    };
    perform_install(&folder, &components, false, |_, _| {})
}

fn main() {
    if std::env::args().any(|a| a == "--silent") {
        std::process::exit(match silent() {
            Ok(()) => 0,
            Err(message) => {
                eprintln!("{message}");
                1
            }
        });
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![info, install, uninstall, launch])
        .run(tauri::generate_context!())
        .expect("failed to start setup");
}
