//! Tauri commands implementing the desktop `PlatformAdapter` (contract §3).
//!
//! Errors are `Result<_, String>` with a technical message in English;
//! the TS adapter classifies them into `DbInitFailureCode` (looking for
//! `corrupt`, `not a database`, `schema`, `no such table`, ...). No UI
//! text ever comes from Rust.
//!
//! SQL values cross the wire as JSON (contract §2):
//! `SqlParam = string | number | number[] | null`, where `number[]` is
//! a byte array (`Uint8Array` on the TS side).

use std::fs;
use std::net::{SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::Engine as _;
use rand::Rng;
use rusqlite::types::Value as SqlValue;
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::hub;
use crate::store::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SqlResultSetJson {
    pub columns: Vec<String>,
    pub values: Vec<Vec<JsonValue>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbExecResult {
    pub results: Vec<SqlResultSetJson>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbRunResult {}

#[derive(Debug, Clone, Serialize)]
pub struct DbInitResult {
    pub revision: u64,
    #[serde(rename = "size_bytes")]
    pub size_bytes: u64,
    #[serde(rename = "db_path")]
    pub db_path: String,
    pub fresh: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbExportResult {
    #[serde(rename = "data_b64")]
    pub data_b64: String,
    pub revision: u64,
    #[serde(rename = "size_bytes")]
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbRevisionResult {
    pub revision: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbStatusResult {
    pub revision: u64,
    #[serde(rename = "size_bytes")]
    pub size_bytes: u64,
    #[serde(rename = "db_path")]
    pub db_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    #[serde(rename = "relativePath")]
    pub relative_path: String,
    pub kind: String, // "file" | "directory"
}

#[derive(Debug, Clone, Serialize)]
pub struct PickDirectoryResult {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReadFileResult {
    #[serde(rename = "data_b64")]
    pub data_b64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WriteFileResult {
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HubInfoResult {
    pub url: String,
    #[serde(rename = "pairing_code")]
    pub pairing_code: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairingCodeResult {
    #[serde(rename = "pairing_code")]
    pub pairing_code: String,
}

fn json_to_sql_param(value: &JsonValue) -> Result<SqlValue, String> {
    match value {
        JsonValue::Null => Ok(SqlValue::Null),
        JsonValue::Bool(_) => Err("boolean SQL params are not supported".to_string()),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(SqlValue::Integer(i))
            } else if let Some(u) = n.as_u64() {
                if u > i64::MAX as u64 {
                    Err(format!("integer SQL param out of range: {u}"))
                } else {
                    Ok(SqlValue::Integer(u as i64))
                }
            } else if let Some(f) = n.as_f64() {
                Ok(SqlValue::Real(f))
            } else {
                Err("unsupported numeric SQL param".to_string())
            }
        }
        JsonValue::String(s) => Ok(SqlValue::Text(s.clone())),
        JsonValue::Array(items) => {
            let mut bytes = Vec::with_capacity(items.len());
            for item in items {
                match item.as_u64() {
                    Some(b) if b <= 255 => bytes.push(b as u8),
                    _ => return Err("byte array SQL params must contain numbers 0-255".to_string()),
                }
            }
            Ok(SqlValue::Blob(bytes))
        }
        JsonValue::Object(_) => Err("object SQL params are not supported".to_string()),
    }
}

fn sql_value_to_json(value: SqlValue) -> JsonValue {
    match value {
        SqlValue::Null => JsonValue::Null,
        SqlValue::Integer(i) => JsonValue::from(i),
        SqlValue::Real(f) => serde_json::Number::from_f64(f)
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null),
        SqlValue::Text(s) => JsonValue::String(s),
        SqlValue::Blob(bytes) => {
            JsonValue::Array(bytes.iter().map(|b| JsonValue::from(*b)).collect())
        }
    }
}

fn params_or_empty(params: &Option<Vec<JsonValue>>) -> Result<Vec<SqlValue>, String> {
    match params {
        Some(list) => list.iter().map(json_to_sql_param).collect(),
        None => Ok(Vec::new()),
    }
}

/// Open (or create) the native database file. If the file does not exist
/// or is empty, apply `schema_sql` (TS is the single source: `db/schema.ts`)
/// and report `fresh: true`; otherwise validate the SQLite header and run
/// `PRAGMA quick_check` (failure -> `corrupt-storage` error).
#[tauri::command]
pub fn db_init(
    db: State<'_, Arc<DbConn>>,
    hub: State<'_, Arc<Hub>>,
    schema_sql: String,
) -> Result<DbInitResult, String> {
    ensure_hub_loaded(&hub)?;
    let dir = crossedarts_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create {dir:?}: {e}"))?;
    let path = db_path()?;
    let size_before = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let fresh = size_before == 0;

    let mut guard = db
        .conn
        .lock()
        .map_err(|_| "database lock poisoned".to_string())?;
    if fresh {
        if let Some(conn) = guard.take() {
            drop(conn);
        }
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|e| format!("cannot remove empty database file: {e}"))?;
        }
        let conn = open_connection(&path)?;
        conn.execute_batch(&schema_sql)
            .map_err(|e| format!("schema error: {e}"))?;
        *guard = Some(conn);
    } else {
        let header = fs::read(&path)
            .map_err(|e| format!("cannot read database file: {e}"))?
            .into_iter()
            .take(16)
            .collect::<Vec<u8>>();
        if header.len() < 16 || header.as_slice() != SQLITE_HEADER {
            return Err("corrupt-storage: invalid SQLite header".to_string());
        }
        if guard.is_none() {
            *guard = Some(open_connection(&path)?);
        }
        let conn = guard.as_mut().expect("connection just opened");
        let check: String = conn
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .map_err(|e| format!("corrupt-storage: quick_check failed: {e}"))?;
        if check != "ok" {
            return Err(format!("corrupt-storage: quick_check failed: {check}"));
        }
    }
    drop(guard);

    let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok(DbInitResult {
        revision: load_meta().revision,
        size_bytes,
        db_path: path.to_string_lossy().into_owned(),
        fresh,
    })
}

/// Run SQL. SELECT/WITH/PRAGMA (first keyword, case-insensitive) go
/// through prepare+query and return rows; anything else goes through
/// `execute_batch` (including BEGIN/COMMIT/ROLLBACK, CREATE and
/// multi-statement SQL). With `params` present, always a single
/// statement through prepare.
#[tauri::command]
pub fn db_exec(
    db: State<'_, Arc<DbConn>>,
    sql: String,
    params: Option<Vec<JsonValue>>,
) -> Result<DbExecResult, String> {
    let guard = db
        .conn
        .lock()
        .map_err(|_| "database lock poisoned".to_string())?;
    let conn = guard
        .as_ref()
        .ok_or("database not initialized: call db_init first")?;
    let has_params = params.as_ref().map(|p| !p.is_empty()).unwrap_or(false);
    let keyword = first_keyword(&sql);

    if has_params || matches!(keyword.as_str(), "SELECT" | "WITH" | "PRAGMA") {
        let sql_params = params_or_empty(&params)?;
        let mut stmt = conn.prepare(&sql).map_err(|e| format!("SQL error: {e}"))?;
        let columns: Vec<String> = stmt.column_names().iter().map(|c| c.to_string()).collect();
        let mut rows = stmt
            .query(rusqlite::params_from_iter(sql_params.iter()))
            .map_err(|e| format!("SQL error: {e}"))?;
        let mut values: Vec<Vec<JsonValue>> = Vec::new();
        while let Some(row) = rows.next().map_err(|e| format!("SQL error: {e}"))? {
            let mut record = Vec::with_capacity(columns.len());
            for i in 0..columns.len() {
                let value: SqlValue = row.get(i).map_err(|e| format!("SQL error: {e}"))?;
                record.push(sql_value_to_json(value));
            }
            values.push(record);
        }
        Ok(DbExecResult {
            results: vec![SqlResultSetJson { columns, values }],
        })
    } else {
        conn.execute_batch(&sql)
            .map_err(|e| format!("SQL error: {e}"))?;
        Ok(DbExecResult { results: vec![] })
    }
}

#[tauri::command]
pub fn db_run(
    db: State<'_, Arc<DbConn>>,
    sql: String,
    params: Option<Vec<JsonValue>>,
) -> Result<DbRunResult, String> {
    let guard = db
        .conn
        .lock()
        .map_err(|_| "database lock poisoned".to_string())?;
    let conn = guard
        .as_ref()
        .ok_or("database not initialized: call db_init first")?;
    let sql_params = params_or_empty(&params)?;
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("SQL error: {e}"))?;
    stmt.execute(rusqlite::params_from_iter(sql_params.iter()))
        .map_err(|e| format!("SQL error: {e}"))?;
    Ok(DbRunResult {})
}

/// Export the database file as base64 (after a WAL checkpoint so the
/// file holds every committed write). Does NOT bump the revision.
#[tauri::command]
pub fn db_export(db: State<'_, Arc<DbConn>>) -> Result<DbExportResult, String> {
    checkpoint(&db)?;
    let path = db_path()?;
    let bytes = fs::read(&path).map_err(|e| format!("cannot read database file: {e}"))?;
    Ok(DbExportResult {
        data_b64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        revision: load_meta().revision,
        size_bytes: bytes.len() as u64,
    })
}

/// Replace the database with the given bytes (validates the SQLite
/// header, backs the current file up, replaces atomically, reopens the
/// connection) and bump the revision by 1.
#[tauri::command]
pub fn db_import(
    db: State<'_, Arc<DbConn>>,
    hub: State<'_, Arc<Hub>>,
    data_b64: String,
) -> Result<DbRevisionResult, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64)
        .map_err(|e| format!("invalid base64 database: {e}"))?;
    // Inside the revision protocol: hold the hub write gate across
    // replace + bump, so a hub client's POST cannot slip its own
    // check/replace between the two and silently lose (or be lost to)
    // this write. A poisoned gate degrades to the ungated behavior
    // rather than failing the host's persist.
    let _write_guard = hub.write_gate.lock().ok();
    replace_db_bytes(&db, &bytes)?;
    let revision = bump_revision(&hub)?;
    Ok(DbRevisionResult { revision })
}

/// Current revision, file size and path, without touching the database.
#[tauri::command]
pub fn db_status(hub: State<'_, Arc<Hub>>) -> Result<DbStatusResult, String> {
    ensure_hub_loaded(&hub)?;
    let path = db_path()?;
    let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok(DbStatusResult {
        revision: load_meta().revision,
        size_bytes,
        db_path: path.to_string_lossy().into_owned(),
    })
}

/// Replace the database with an empty one and run `sql` (SCHEMA_SQL +
/// seed SQL from TS) inside a transaction. Backs the current file up
/// first and bumps the revision by 1.
#[tauri::command]
pub fn db_reset(
    db: State<'_, Arc<DbConn>>,
    hub: State<'_, Arc<Hub>>,
    sql: String,
) -> Result<DbRevisionResult, String> {
    // Same protocol as db_import: the whole destructive section
    // (close, replace file, apply SQL, bump) runs under the hub write
    // gate, atomic against hub client saves.
    let _write_guard = hub.write_gate.lock().ok();
    let dir = crossedarts_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create {dir:?}: {e}"))?;
    let path = db_path()?;
    let mut guard = db
        .conn
        .lock()
        .map_err(|_| "database lock poisoned".to_string())?;
    if let Some(conn) = guard.take() {
        drop(conn);
    }
    backup_current_file()?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("cannot remove database file: {e}"))?;
    }
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{suffix}", path.to_string_lossy())));
    }
    let conn = open_connection(&path)?;
    let result = (|| -> Result<(), String> {
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| format!("SQL error: {e}"))?;
        match conn.execute_batch(&sql) {
            Ok(()) => conn
                .execute_batch("COMMIT")
                .map_err(|e| format!("SQL error: {e}")),
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(format!("SQL error: {e}"))
            }
        }
    })();
    // Leave the (empty, schema-less) file behind; the next db_init
    // treats a zero-statement file as fresh only if it is empty, so
    // surface the error and let the caller retry the reset.
    result?;
    *guard = Some(conn);
    drop(guard);
    let revision = bump_revision(&hub)?;
    Ok(DbRevisionResult { revision })
}

/// Increment only the persisted revision in the sidecar (used by the
/// adapter's `persist()`: the bytes are already in the file, WAL makes
/// the write durable; this just moves the revision forward).
#[tauri::command]
pub fn db_bump_revision(hub: State<'_, Arc<Hub>>) -> Result<DbRevisionResult, String> {
    ensure_hub_loaded(&hub)?;
    let revision = bump_revision(&hub)?;
    Ok(DbRevisionResult { revision })
}

/// Native directory picker (tauri-plugin-dialog). `null` on cancel.
/// A successful pick also becomes the hub media folder (persisted in
/// the sidecar): it is the one media folder of the app, and the hub
/// serves lesson files from it. A sidecar write failure is only
/// logged — the pick itself succeeded and the folder stays mounted
/// in the adapter either way.
#[tauri::command]
pub fn fs_pick_directory(
    app: AppHandle,
    hub: State<'_, Arc<Hub>>,
) -> Result<Option<PickDirectoryResult>, String> {
    let picked = app.dialog().file().blocking_pick_folder();
    let Some(picked) = picked else {
        return Ok(None);
    };
    let Some(path) = picked.as_path() else {
        return Ok(None);
    };
    if let Err(e) = set_media_dir(&hub, path) {
        eprintln!("hub: cannot persist the picked media folder: {e}");
    }
    Ok(Some(PickDirectoryResult {
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string_lossy().into_owned()),
        path: path.to_string_lossy().into_owned(),
    }))
}

/// Recursive listing of `path`. `relativePath` uses `/` separators.
/// Symlinks escaping `path` are skipped (never list outside the root).
/// The walker itself lives in `store.rs`, shared with the hub media
/// endpoints.
#[tauri::command]
pub fn fs_list_directory(path: String) -> Result<Vec<FileEntry>, String> {
    let entries = list_directory_entries(Path::new(&path))?;
    Ok(entries
        .into_iter()
        .map(|entry| FileEntry {
            name: entry.name,
            relative_path: entry.relative_path,
            kind: if entry.is_dir {
                "directory".to_string()
            } else {
                "file".to_string()
            },
        })
        .collect())
}

/// Read a file as base64. Rust only checks that the path exists and is
/// a file; the adapter owns the mounted-directory containment check.
#[tauri::command]
pub fn fs_read_file(path: String) -> Result<ReadFileResult, String> {
    let file = PathBuf::from(&path);
    if !file.is_file() {
        return Err(format!("not a file: {path}"));
    }
    let bytes = fs::read(&file).map_err(|e| format!("cannot read file {path}: {e}"))?;
    Ok(ReadFileResult {
        data_b64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// Native save dialog (tauri-plugin-dialog). Returns `{ path: null }`
/// when the user cancels, instead of an error.
#[tauri::command]
pub fn fs_write_file(
    app: AppHandle,
    name: String,
    data_b64: String,
) -> Result<WriteFileResult, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64)
        .map_err(|e| format!("invalid base64 data: {e}"))?;
    let picked = app
        .dialog()
        .file()
        .set_file_name(&name)
        .blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(WriteFileResult { path: None });
    };
    let Some(path) = file_path.as_path() else {
        return Ok(WriteFileResult { path: None });
    };
    fs::write(path, bytes).map_err(|e| format!("cannot write file {path:?}: {e}"))?;
    Ok(WriteFileResult {
        path: Some(path.to_string_lossy().into_owned()),
    })
}

/// Start the hub server if it is not running (idempotent) and return
/// the LAN URL + the current pairing code.
#[tauri::command]
pub async fn hub_info(app: AppHandle, hub: State<'_, Arc<Hub>>) -> Result<HubInfoResult, String> {
    ensure_hub_loaded(&hub)?;
    {
        let mut guard = hub
            .inner
            .lock()
            .map_err(|_| "hub state lock poisoned".to_string())?;
        if guard.pairing_code.is_none() {
            guard.pairing_code = Some(new_pairing_code());
            drop(guard);
            persist_hub(&hub)?;
        }
    }
    let (pairing_code, already_started, lan_url) = {
        let guard = hub
            .inner
            .lock()
            .map_err(|_| "hub state lock poisoned".to_string())?;
        (
            guard.pairing_code.clone().unwrap_or_default(),
            guard.server_started,
            guard.lan_url.clone(),
        )
        // Guard dropped here: it must not be held across the await below
        // (std MutexGuard is not Send, and Tauri async commands must be).
    };
    let url = if already_started {
        lan_url.unwrap_or_else(|| format!("http://127.0.0.1:{HUB_PORT}"))
    } else {
        hub::ensure_server_started(&app, &hub).await?
    };
    Ok(HubInfoResult {
        url,
        pairing_code,
        port: HUB_PORT,
    })
}

/// Generate a new 6-digit pairing code, persist it in the sidecar and
/// invalidate the current hub token (a token is only valid until the
/// code is regenerated, contract §6).
#[tauri::command]
pub fn hub_regenerate_code(hub: State<'_, Arc<Hub>>) -> Result<PairingCodeResult, String> {
    ensure_hub_loaded(&hub)?;
    let code = new_pairing_code();
    {
        let mut guard = hub
            .inner
            .lock()
            .map_err(|_| "hub state lock poisoned".to_string())?;
        guard.pairing_code = Some(code.clone());
        guard.token_hash = None;
    }
    persist_hub(&hub)?;
    Ok(PairingCodeResult { pairing_code: code })
}

fn new_pairing_code() -> String {
    let n: u32 = rand::thread_rng().gen_range(0..1_000_000);
    format_pairing_code(n)
}

// ---------------------------------------------------------------------------
// Wake-on-LAN (V7b de la visión). El envío del paquete mágico es de la
// carcasa: los navegadores no pueden emitir broadcast UDP, así que la
// app de escritorio lo manda desde aquí. El frontend aprende la MAC
// del anfitrión del estado del backend (`wake_mac`, V7a) y pide el
// despertar con esa dirección; la validación y la construcción del
// paquete viven junto al envío, para que el formato de cable tenga
// una sola casa.
// ---------------------------------------------------------------------------

/// Parsea una MAC en la forma que publica el backend (`aa:bb:cc:…`) o
/// con guiones, en cualquier caso de hex. Cualquier otra cosa se
/// rechaza: un paquete a una dirección mal formada es un despertar
/// que nunca llega, y es mejor decirlo que fingir el envío.
pub fn parse_mac_address(mac: &str) -> Result<[u8; 6], String> {
    let separator = if mac.contains(':') {
        ':'
    } else if mac.contains('-') {
        '-'
    } else {
        return Err(format!("invalid MAC address: {mac:?}"));
    };
    let parts: Vec<&str> = mac.split(separator).collect();
    if parts.len() != 6 {
        return Err(format!("invalid MAC address: {mac:?}"));
    }
    let mut bytes = [0u8; 6];
    for (index, part) in parts.iter().enumerate() {
        if part.len() != 2 {
            return Err(format!("invalid MAC address: {mac:?}"));
        }
        bytes[index] =
            u8::from_str_radix(part, 16).map_err(|_| format!("invalid MAC address: {mac:?}"))?;
    }
    Ok(bytes)
}

/// El paquete mágico de Wake-on-LAN: 6 bytes 0xFF y la MAC repetida
/// 16 veces — 102 bytes exactos, sin opciones ni contraseña.
pub fn build_magic_packet(mac: &[u8; 6]) -> [u8; 102] {
    let mut packet = [0u8; 102];
    packet[..6].fill(0xff);
    for chunk in packet[6..].chunks_mut(6) {
        chunk.copy_from_slice(mac);
    }
    packet
}

fn send_magic_packet(packet: &[u8], target: SocketAddr) -> Result<(), String> {
    let socket =
        UdpSocket::bind("0.0.0.0:0").map_err(|err| format!("wake socket bind failed: {err}"))?;
    socket
        .set_broadcast(true)
        .map_err(|err| format!("wake socket broadcast failed: {err}"))?;
    socket
        .send_to(packet, target)
        .map_err(|err| format!("wake packet send failed: {err}"))?;
    Ok(())
}

/// Despierta al anfitrión de la biblioteca en la LAN: paquete mágico
/// en broadcast UDP al puerto 9, el puerto WoL clásico que las
/// tarjetas escuchan por defecto (el otro puerto histórico, el 7, no
/// se usa: un solo destino, declarado).
#[tauri::command]
pub fn wake_host(mac: String) -> Result<(), String> {
    let mac_bytes = parse_mac_address(&mac)?;
    let packet = build_magic_packet(&mac_bytes);
    send_magic_packet(&packet, SocketAddr::from(([255, 255, 255, 255], 9)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn wake_host_packet_matches_the_protocol_vector() {
        let mac = parse_mac_address("00:11:22:33:44:55").expect("valid MAC");
        let packet = build_magic_packet(&mac);
        let mut expected = vec![0xffu8; 6];
        for _ in 0..16 {
            expected.extend_from_slice(&[0x00, 0x11, 0x22, 0x33, 0x44, 0x55]);
        }
        assert_eq!(packet.len(), 102);
        assert_eq!(packet.as_slice(), expected.as_slice());
    }

    #[test]
    fn wake_host_parse_accepts_colon_dash_and_uppercase() {
        let expected = [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];
        assert_eq!(parse_mac_address("aa:bb:cc:dd:ee:ff"), Ok(expected));
        assert_eq!(parse_mac_address("AA-BB-CC-DD-EE-FF"), Ok(expected));
        assert_eq!(parse_mac_address("Aa:Bb:Cc:Dd:Ee:Ff"), Ok(expected));
    }

    #[test]
    fn wake_host_parse_rejects_malformed_addresses() {
        for bad in [
            "",
            "00:11:22:33:44",       // five octets
            "00:11:22:33:44:55:66", // seven octets
            "00:11:22:33:44:5g",    // non-hex digit
            "00:11:22:33:44:5",     // short group
            "001122334455",         // no separator
            "00-11:22:33:44:55",    // mixed separators
        ] {
            assert!(parse_mac_address(bad).is_err(), "accepted {bad:?}");
        }
    }

    #[test]
    fn wake_host_send_reaches_a_loopback_listener() {
        let listener = UdpSocket::bind("127.0.0.1:0").expect("bind listener");
        listener
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("set read timeout");
        let target = listener.local_addr().expect("listener addr");
        let mac = parse_mac_address("00:11:22:33:44:55").expect("valid MAC");
        let packet = build_magic_packet(&mac);
        send_magic_packet(&packet, target).expect("send over loopback");
        let mut buffer = [0u8; 2048];
        let (received, _) = listener.recv_from(&mut buffer).expect("receive packet");
        assert_eq!(&buffer[..received], packet.as_slice());
    }
}
