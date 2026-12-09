//! CrossedArts — Tauri desktop shell (spike).
//!
//! This crate is intentionally minimal: it only wires the plugins the
//! desktop app needs (opener, updater, process) and shows the web frontend
//! built by Vite. It does NOT touch the app's data layer.
//!
//! Implementation phase (after the audit fixes land and the storage layer
//! is abstracted behind the `PlatformAdapter` interface described in
//! `docs/tauri-hub.md`) will register here:
//!   - the embedded hub server (axum) that serves the frontend + API on the LAN
//!   - the Tauri commands that implement `PlatformAdapter` on desktop
//!     (native SQLite file, real filesystem access, media linking)

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
