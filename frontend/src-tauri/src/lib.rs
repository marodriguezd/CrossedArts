//! CrossedArts — Tauri desktop shell.
//!
//! Wires the plugins, the commands implementing `PlatformAdapter` on
//! desktop (see `commands.rs` and `docs/tauri-hub.md` §4) and the
//! embedded hub server (`hub.rs`), which starts on demand on the first
//! `hub_info` call (see `hub::ensure_server_started` for the rationale).

mod commands;
mod hub;
mod store;

use std::sync::{Arc, Mutex};

use store::{DbConn, Hub};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(DbConn {
            conn: Mutex::new(None),
        }))
        .manage(Arc::new(Hub {
            inner: Mutex::new(store::HubState::default()),
            write_gate: Mutex::new(()),
        }))
        .invoke_handler(tauri::generate_handler![
            commands::db_init,
            commands::db_exec,
            commands::db_run,
            commands::db_export,
            commands::db_import,
            commands::db_status,
            commands::db_reset,
            commands::db_bump_revision,
            commands::fs_pick_directory,
            commands::fs_list_directory,
            commands::fs_read_file,
            commands::fs_write_file,
            commands::hub_info,
            commands::hub_regenerate_code,
            commands::wake_host,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
