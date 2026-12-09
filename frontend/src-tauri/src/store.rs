//! Shared desktop storage state for CrossedArts (Tauri, step 2).
//!
//! The native database lives in `~/CrossedArts/crossedarts.sqlite`
//! (the `CrossedArts` folder of the user home on every platform) with a
//! JSON sidecar `crossedarts-meta.json` holding the monotonic revision,
//! the hub pairing code and the hash of the hub token. The revision is
//! the file's truth: `HubState` mirrors it in memory, every bump goes
//! through [`bump_revision`] so the two never drift.
//!
//! The shared state is `Arc<DbConn>` + `Arc<Hub>` managed by Tauri
//! (see `lib.rs`). `DbConn` holds `Option<Connection>` instead of a bare
//! `Connection` because the connection only exists after `db_init`
//! opens (or creates) the file; that is the only deviation from the
//! contract's `Arc<Mutex<Connection>>` wording.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// Hub HTTP port (contract §6).
pub const HUB_PORT: u16 = 18731;

/// First 16 bytes of every SQLite database file.
pub const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

/// Shared native SQLite connection. `None` until `db_init` runs.
pub struct DbConn {
    pub conn: Mutex<Option<Connection>>,
}

/// In-memory hub state, mirrored to the meta sidecar.
#[derive(Debug, Default)]
pub struct HubState {
    pub revision: u64,
    pub pairing_code: Option<String>,
    /// SHA-256 hex of the current hub token, if a device is paired.
    /// The plaintext token is never stored.
    pub token_hash: Option<String>,
    /// True once the sidecar has been loaded into this struct.
    pub loaded: bool,
    /// True once the axum server has been spawned (see `hub.rs`).
    pub server_started: bool,
    pub lan_url: Option<String>,
}

pub struct Hub {
    pub inner: Mutex<HubState>,
}

/// Meta sidecar JSON: `{ "revision": number, "pairing_code"?, "token_hash"? }`.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Meta {
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub pairing_code: Option<String>,
    #[serde(default)]
    pub token_hash: Option<String>,
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/// `~/CrossedArts` (the `CrossedArts` folder of the user home).
#[allow(deprecated)]
pub fn crossedarts_dir() -> Result<PathBuf, String> {
    let home = std::env::home_dir().ok_or("cannot resolve home directory")?;
    Ok(home.join("CrossedArts"))
}

pub fn db_path() -> Result<PathBuf, String> {
    Ok(crossedarts_dir()?.join("crossedarts.sqlite"))
}

pub fn meta_path() -> Result<PathBuf, String> {
    Ok(crossedarts_dir()?.join("crossedarts-meta.json"))
}

/// How many database backups to keep in `~/CrossedArts`.
/// Every `persist()` (and every hub upload / reset) creates one backup,
/// so without a cap the folder would grow by one file per save. Five
/// keeps enough history to recover from a bad replace while bounding
/// disk use; the newest backup is always kept.
pub const MAX_BACKUPS: usize = 5;

/// File-name prefix of the backups created by [`backup_current_file`].
pub const BACKUP_FILE_PREFIX: &str = "crossedarts.sqlite.bak-";

/// `crossedarts.sqlite.bak-<millis-since-epoch>` next to the database.
/// Same-millisecond backups overwrite each other, which is fine: the
/// newest copy is what matters. Old backups are pruned to
/// [`MAX_BACKUPS`] by [`backup_current_file`].
fn backup_path() -> Result<PathBuf, String> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok(crossedarts_dir()?.join(format!("crossedarts.sqlite.bak-{millis}")))
}

// ---------------------------------------------------------------------------
// Meta sidecar
// ---------------------------------------------------------------------------

pub fn load_meta() -> Meta {
    match meta_path().and_then(|p| fs::read_to_string(p).map_err(|e| e.to_string())) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => Meta::default(),
    }
}

/// Atomic sidecar write (temp file + rename).
pub fn save_meta(meta: &Meta) -> Result<(), String> {
    let dir = crossedarts_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create {dir:?}: {e}"))?;
    let path = meta_path()?;
    let tmp = dir.join("crossedarts-meta.json.tmp");
    let text = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| format!("cannot write meta sidecar: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("cannot replace meta sidecar: {e}"))?;
    Ok(())
}

/// Load the sidecar into `HubState` once (no-op afterwards).
pub fn ensure_hub_loaded(hub: &Hub) -> Result<(), String> {
    let mut guard = hub
        .inner
        .lock()
        .map_err(|_| "hub state lock poisoned".to_string())?;
    if guard.loaded {
        return Ok(());
    }
    let meta = load_meta();
    guard.revision = meta.revision;
    guard.pairing_code = meta.pairing_code;
    guard.token_hash = meta.token_hash;
    guard.loaded = true;
    Ok(())
}

/// Persist the in-memory hub state to the sidecar.
pub fn persist_hub(hub: &Hub) -> Result<(), String> {
    let guard = hub
        .inner
        .lock()
        .map_err(|_| "hub state lock poisoned".to_string())?;
    let meta = Meta {
        revision: guard.revision,
        pairing_code: guard.pairing_code.clone(),
        token_hash: guard.token_hash.clone(),
    };
    drop(guard);
    save_meta(&meta)
}

/// Increment the monotonic revision by 1, in memory and on disk.
pub fn bump_revision(hub: &Hub) -> Result<u64, String> {
    {
        let mut guard = hub
            .inner
            .lock()
            .map_err(|_| "hub state lock poisoned".to_string())?;
        guard.revision = guard.revision.saturating_add(1);
    }
    persist_hub(hub)?;
    let guard = hub
        .inner
        .lock()
        .map_err(|_| "hub state lock poisoned".to_string())?;
    Ok(guard.revision)
}

// ---------------------------------------------------------------------------
// SQLite connection helpers
// ---------------------------------------------------------------------------

/// Open the database file with the pragmas the desktop adapter relies on:
/// WAL + `synchronous=NORMAL` (writes land in the file immediately, so
/// there is no separate persist step) and foreign keys on.
pub fn open_connection(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("cannot open database: {e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA foreign_keys=ON; \
         PRAGMA busy_timeout=5000;",
    )
    .map_err(|e| format!("cannot apply database pragmas: {e}"))?;
    Ok(conn)
}

pub fn validate_sqlite_header(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 16 || &bytes[..16] != SQLITE_HEADER {
        return Err("invalid SQLite header: not a SQLite database".to_string());
    }
    Ok(())
}

/// Delete all but the `keep` newest backups in `dir`, plus their
/// `-wal`/`-shm` companions. Backups sort by file name: the suffix is
/// milliseconds since the epoch, fixed-width in practice, so
/// lexicographic order is chronological order. Unrelated files are
/// never touched. Best effort per file: one undeletable file does not
/// stop the rest.
pub fn prune_backups(dir: &Path, keep: usize) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("cannot list {dir:?}: {e}"))?;
    let mut backups: Vec<PathBuf> = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("cannot list {dir:?}: {e}"))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(BACKUP_FILE_PREFIX)
            && !name.ends_with("-wal")
            && !name.ends_with("-shm")
        {
            backups.push(entry.path());
        }
    }
    backups.sort();
    let excess = backups.len().saturating_sub(keep);
    for old in backups.iter().take(excess) {
        let _ = fs::remove_file(old);
        for suffix in ["-wal", "-shm"] {
            let _ = fs::remove_file(PathBuf::from(format!("{}{suffix}", old.to_string_lossy())));
        }
    }
    Ok(())
}

/// Copy the current database file to a `*.bak-<timestamp>` backup, if it
/// exists. Best effort for the `-wal`/`-shm` companions. Prunes older
/// backups to [`MAX_BACKUPS`] afterwards, so one backup per persist
/// cannot fill the folder.
pub fn backup_current_file() -> Result<(), String> {
    let path = db_path()?;
    if !path.exists() {
        return Ok(());
    }
    let backup = backup_path()?;
    fs::copy(&path, &backup).map_err(|e| format!("cannot back up database: {e}"))?;
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{suffix}", path.to_string_lossy()));
        if sidecar.exists() {
            let _ = fs::copy(
                &sidecar,
                PathBuf::from(format!("{}{suffix}", backup.to_string_lossy())),
            );
        }
    }
    // Best effort: a prune failure must never fail the backup itself.
    if let Ok(dir) = crossedarts_dir() {
        let _ = prune_backups(&dir, MAX_BACKUPS);
    }
    Ok(())
}

/// Atomically replace the database file with `bytes` and reopen the
/// shared connection on it. The old connection is closed first (on
/// Windows an open connection locks the file and the rename would
/// fail). The caller owns the revision bump.
pub fn replace_db_bytes(db: &DbConn, bytes: &[u8]) -> Result<(), String> {
    validate_sqlite_header(bytes)?;
    let dir = crossedarts_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create {dir:?}: {e}"))?;
    let path = db_path()?;
    let mut guard = db
        .conn
        .lock()
        .map_err(|_| "database lock poisoned".to_string())?;
    // Close the current connection before touching the file.
    if let Some(conn) = guard.take() {
        drop(conn);
    }
    backup_current_file()?;
    let tmp = dir.join("crossedarts.sqlite.tmp");
    if let Err(e) = (|| -> Result<(), String> {
        fs::write(&tmp, bytes).map_err(|e| format!("cannot write new database: {e}"))?;
        fs::rename(&tmp, &path).map_err(|e| format!("cannot replace database: {e}"))?;
        Ok(())
    })() {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    // Remove stale WAL companions so the new file opens clean.
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{suffix}", path.to_string_lossy())));
    }
    let conn = open_connection(&path)?;
    *guard = Some(conn);
    Ok(())
}

/// Checkpoint the WAL so the file on disk holds every committed write
/// (needed before reading the file raw for `db_export` / hub download).
pub fn checkpoint(db: &DbConn) -> Result<(), String> {
    let guard = db
        .conn
        .lock()
        .map_err(|_| "database lock poisoned".to_string())?;
    if let Some(conn) = guard.as_ref() {
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(|e| format!("cannot checkpoint database: {e}"))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Small pure helpers (unit-tested)
// ---------------------------------------------------------------------------

/// Lowercase hex of raw bytes.
pub fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// First SQL keyword of a statement, uppercased (`SELECT`, `WITH`, ...).
/// Used by `db_exec` to pick the query path (contract §3).
pub fn first_keyword(sql: &str) -> String {
    sql.trim_start()
        .split(|c: char| c.is_whitespace() || c == '(')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase()
}

/// Six-digit pairing code, zero-padded.
pub fn format_pairing_code(n: u32) -> String {
    format!("{:06}", n % 1_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_keyword_trims_and_uppercases() {
        assert_eq!(first_keyword("  select * from t"), "SELECT");
        assert_eq!(
            first_keyword("\nWITH x AS (SELECT 1) SELECT * FROM x"),
            "WITH"
        );
        assert_eq!(first_keyword("pragma quick_check"), "PRAGMA");
        assert_eq!(first_keyword("INSERT INTO t VALUES (1)"), "INSERT");
        assert_eq!(first_keyword(""), "");
    }

    #[test]
    fn pairing_code_is_six_digits() {
        assert_eq!(format_pairing_code(42), "000042");
        assert_eq!(format_pairing_code(999_999), "999999");
        assert_eq!(format_pairing_code(1_000_000), "000000");
    }

    #[test]
    fn hex_encoding() {
        assert_eq!(to_hex(&[0x00, 0xab, 0xff]), "00abff");
        assert_eq!(to_hex(&[]), "");
    }

    #[test]
    fn sqlite_header_validation() {
        let mut good = b"SQLite format 3\0".to_vec();
        good.extend_from_slice(&[0u8; 100]);
        assert!(validate_sqlite_header(&good).is_ok());
        assert!(validate_sqlite_header(b"not sqlite").is_err());
        assert!(validate_sqlite_header(&[]).is_err());
    }

    fn unique_test_dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "crossedarts-prune-test-{}-{name}",
            std::process::id()
        ))
    }

    fn make_backup(dir: &Path, millis: u64, with_companions: bool) {
        let base = dir.join(format!("crossedarts.sqlite.bak-{millis}"));
        fs::write(&base, b"fake backup").unwrap();
        if with_companions {
            fs::write(
                PathBuf::from(format!("{}-wal", base.to_string_lossy())),
                b"wal",
            )
            .unwrap();
        }
    }

    #[test]
    fn prune_backups_keeps_newest_five() {
        let dir = unique_test_dir("keeps-five");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for i in 0u64..7 {
            make_backup(&dir, 1_700_000_000_000 + i, i % 2 == 0);
        }
        fs::write(dir.join("crossedarts.sqlite"), b"live db").unwrap();
        fs::write(dir.join("other.txt"), b"unrelated").unwrap();
        prune_backups(&dir, 5).unwrap();
        let remaining: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        for i in 2u64..7 {
            assert!(
                remaining.contains(&format!("crossedarts.sqlite.bak-{}", 1_700_000_000_000 + i)),
                "newest backup {i} must survive: {remaining:?}"
            );
        }
        assert!(
            !remaining.iter().any(|n| n.contains("bak-1700000000000")),
            "oldest backup must be pruned: {remaining:?}"
        );
        assert!(
            !remaining.iter().any(|n| n.contains("bak-1700000000001")),
            "second-oldest backup must be pruned: {remaining:?}"
        );
        // Companions of pruned backups are gone; companions of kept
        // backups, the live db and unrelated files survive.
        assert!(
            !remaining
                .iter()
                .any(|n| n == "crossedarts.sqlite.bak-1700000000000-wal"),
            "companion of pruned backup must be gone: {remaining:?}"
        );
        assert!(remaining
            .iter()
            .any(|n| n == "crossedarts.sqlite.bak-1700000000002-wal"));
        assert!(remaining.contains(&"crossedarts.sqlite".to_string()));
        assert!(remaining.contains(&"other.txt".to_string()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_backups_keeps_everything_when_fewer_than_keep() {
        let dir = unique_test_dir("keeps-all");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        make_backup(&dir, 1_700_000_000_000, false);
        make_backup(&dir, 1_700_000_000_001, false);
        prune_backups(&dir, 5).unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&dir);
    }
}
