//! Embedded hub server (contract §6).
//!
//! Serves the compiled frontend (`dist/`, SPA fallback to `index.html`)
//! plus the JSON API on port 18731, bound to `0.0.0.0` (LAN, never
//! internet; the client IP is never validated, so Tailscale/WireGuard
//! keep working). The server shares the `Arc<DbConn>` and `Arc<Hub>`
//! with the Tauri commands, so desktop and mobile see the same database.
//!
//! Media: the hub also serves the files of the desktop media folder
//! (the folder picked in the desktop app, persisted as `media_dir` in
//! the sidecar). `GET /api/media` lists it (Bearer token, same shape
//! as `fs_list_directory`); `GET /api/media/file/<relative path>`
//! streams one file with HTTP Range support (video seeking) and
//! accepts the token as a `?token=` query parameter too, because
//! `<video>`/`<img>` tags cannot set an `Authorization` header. The
//! trade-off is documented in `docs/tauri-hub.md` §7: the token can
//! leak into browser history on the client, so it stays LAN-only and
//! dies when the pairing code is regenerated.
//!
//! Startup decision: the server starts **on demand**, on the first
//! `hub_info` call, idempotently. Rationale: binding a LAN port (and
//! triggering the OS firewall prompt) at every launch would be noisy
//! for users who never use the hub; the hub panel calls `hub_info`
//! (`getHubLanUrl()`), so the server is up exactly when the URL is
//! After a successful `POST /api/database` the server emits the Tauri
//! event `hub-database-changed` (payload `{ "revision": number }`) so
//! the desktop adapter can reload (`db_export` + bump `dataRevision`).
//!
//! `dist/` resolution order (first directory containing `index.html`
//! wins); the order is a documented fallback because Tauri does not
//! expose the served frontend directory directly:
//! 1. `$CROSSEDARTS_DIST` (escape hatch for dev/tests)
//! 2. `<cwd>/../dist` — `tauri dev` / `cargo run` from `src-tauri/`
//! 3. `<cwd>/dist`
//! 4. `<exe-dir>/../dist`, `<exe-dir>/dist`
//! 5. `<resource-dir>/dist`, `<resource-dir>/_up_/dist` (bundled app:
//!    the dist arrives as a declared bundle resource —
//!    `bundle.resources` in `tauri.conf.json`; `frontendDist` alone is
//!    only embedded for the webview and never lands on disk)

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine as _;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Digest;
use tauri::{AppHandle, Emitter, Manager};
use tower::ServiceExt;
use tower_http::services::{ServeDir, ServeFile};

use crate::store::*;

const HUB_PORT: u16 = 18731;

/// Body cap for `POST /api/database`. The client uploads the WHOLE
/// database on every persist and the covers live inside it as base64,
/// so axum's 2 MiB default silently turned the hub read-only (every
/// save failed with HTTP 413) once a library grew past it. 256 MiB is
/// years of courses on a token-guarded LAN route; a cap still
/// applies because the handler holds the body in memory.
const MAX_DATABASE_UPLOAD_BYTES: usize = 256 * 1024 * 1024;
const TOKEN_BYTES: usize = 32;

#[derive(Clone)]
pub struct ApiState {
    pub db: Arc<DbConn>,
    pub hub: Arc<Hub>,
    pub app: AppHandle,
}

/// LAN IP without sending any traffic: a UDP `connect` only picks the
/// route to 8.8.8.8 and reads the local address of that route.
pub fn lan_ip() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("8.8.8.8:80")?;
            socket.local_addr()
        })
        .map(|addr| addr.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

pub fn resolve_dist_dir(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(from_env) = std::env::var("CROSSEDARTS_DIST") {
        candidates.push(PathBuf::from(from_env));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("../dist"));
        candidates.push(cwd.join("dist"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("../dist"));
            candidates.push(dir.join("dist"));
        }
    }
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(resources.join("dist"));
        candidates.push(resources.join("_up_/dist"));
    }
    candidates
        .into_iter()
        .find(|dir| dir.join("index.html").is_file())
}

/// Start the hub server once. Returns the LAN URL. Idempotent: later
/// calls return the stored URL without binding again. The `Hub` mutex
/// is never held across an await (a std `MutexGuard` is not `Send`,
/// and this future is spawned on the async runtime).
pub async fn ensure_server_started(app: &AppHandle, hub: &Arc<Hub>) -> Result<String, String> {
    {
        let guard = hub
            .inner
            .lock()
            .map_err(|_| "hub state lock poisoned".to_string())?;
        if guard.server_started {
            return Ok(guard
                .lan_url
                .clone()
                .unwrap_or_else(|| format!("http://127.0.0.1:{HUB_PORT}")));
        }
    }
    let ip = lan_ip();
    let url = format!("http://{ip}:{HUB_PORT}");
    let dist_dir = resolve_dist_dir(app);
    let state = ApiState {
        db: app.state::<Arc<DbConn>>().inner().clone(),
        hub: Arc::clone(hub),
        app: app.clone(),
    };
    let router = build_router(state, dist_dir.clone());
    let listener = match tokio::net::TcpListener::bind(format!("0.0.0.0:{HUB_PORT}")).await {
        Ok(listener) => listener,
        Err(e) => {
            // Another concurrent `hub_info` may have won the race and
            // bound the port first; then the stored URL is the answer.
            let guard = hub
                .inner
                .lock()
                .map_err(|_| "hub state lock poisoned".to_string())?;
            if guard.server_started {
                if let Some(url) = &guard.lan_url {
                    return Ok(url.clone());
                }
            }
            return Err(format!("cannot bind hub server on port {HUB_PORT}: {e}"));
        }
    };
    let mut guard = hub
        .inner
        .lock()
        .map_err(|_| "hub state lock poisoned".to_string())?;
    if guard.server_started {
        return Ok(guard
            .lan_url
            .clone()
            .unwrap_or_else(|| format!("http://127.0.0.1:{HUB_PORT}")));
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = axum::serve(listener, router).await {
            eprintln!("hub server error: {e}");
        }
    });
    guard.server_started = true;
    guard.lan_url = Some(url.clone());
    if dist_dir.is_none() {
        eprintln!("hub server: no dist/ directory found; API works, the frontend will 404");
    }
    Ok(url)
}

fn build_router(state: ApiState, dist_dir: Option<PathBuf>) -> Router {
    let hub = Arc::clone(&state.hub);
    let api = Router::new()
        .route("/status", get(api_status))
        .route("/pair", post(api_pair))
        .route(
            "/database",
            get(api_get_database).merge(
                post(api_post_database).layer(DefaultBodyLimit::max(MAX_DATABASE_UPLOAD_BYTES)),
            ),
        )
        .route("/revision", get(api_revision));
    let mut router = Router::new().nest("/api", api);
    if let Some(dir) = dist_dir {
        let index = dir.join("index.html");
        // ServeDir handles the static files; a missing file falls back
        // to index.html so the SPA router owns every non-/api route.
        let files = ServeDir::new(dir).not_found_service(ServeFile::new(index));
        router = router.fallback_service(files);
    }
    // The media routes carry their own state (only the hub), so they
    // merge in after `with_state`; the SPA fallback above stays the
    // only custom fallback, which is what `merge` requires.
    router.with_state(state).merge(media_router(hub))
}

fn hash_token(token: &str) -> String {
    to_hex(&sha2::Sha256::digest(token.as_bytes()))
}

fn bearer_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(|t| t.trim().to_string())
}

fn token_matches(hub: &Hub, token: &str) -> bool {
    let guard = match hub.inner.lock() {
        Ok(g) => g,
        Err(_) => return false,
    };
    match &guard.token_hash {
        Some(expected) => hash_token(token) == *expected,
        None => false,
    }
}

fn token_is_valid(hub: &Hub, headers: &HeaderMap) -> bool {
    let Some(token) = bearer_token(headers) else {
        return false;
    };
    token_matches(hub, &token)
}

fn require_auth(hub: &Hub, headers: &HeaderMap) -> Result<(), Response> {
    if token_is_valid(hub, headers) {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        )
            .into_response())
    }
}

fn error_json(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

#[derive(Debug, Serialize)]
struct StatusResponse {
    app: &'static str,
    version: &'static str,
    revision: u64,
    paired: bool,
}

/// `GET /api/status` — no auth; `paired` says whether *this* request
/// carries a valid token.
async fn api_status(State(state): State<ApiState>, headers: HeaderMap) -> Json<StatusResponse> {
    ensure_hub_loaded(&state.hub).ok();
    let (revision, paired) = {
        let guard = state.hub.inner.lock().map(|g| g.revision).unwrap_or(0);
        (guard, token_is_valid(&state.hub, &headers))
    };
    Json(StatusResponse {
        app: "crossedarts",
        version: env!("CARGO_PKG_VERSION"),
        revision,
        paired,
    })
}

#[derive(Debug, Deserialize)]
struct PairRequest {
    code: String,
}

#[derive(Debug, Serialize)]
struct PairResponse {
    token: String,
}

/// `POST /api/pair` `{ code }` -> `{ token }` or 401. The token is
/// 32 random bytes (hex); only its SHA-256 is stored, in the sidecar.
async fn api_pair(
    State(state): State<ApiState>,
    Json(body): Json<PairRequest>,
) -> Result<Json<PairResponse>, Response> {
    ensure_hub_loaded(&state.hub).map_err(|e| error_json(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    let expected = {
        let guard = state.hub.inner.lock().map_err(|_| {
            error_json(StatusCode::INTERNAL_SERVER_ERROR, "hub state lock poisoned")
        })?;
        guard.pairing_code.clone()
    };
    if expected.as_deref() != Some(body.code.trim()) {
        return Err(error_json(StatusCode::UNAUTHORIZED, "invalid pairing code"));
    }
    let mut bytes = [0u8; TOKEN_BYTES];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token = base64::engine::general_purpose::STANDARD.encode(bytes);
    {
        let mut guard = state.hub.inner.lock().map_err(|_| {
            error_json(StatusCode::INTERNAL_SERVER_ERROR, "hub state lock poisoned")
        })?;
        guard.token_hash = Some(hash_token(&token));
    }
    persist_hub(&state.hub).map_err(|e| error_json(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    Ok(Json(PairResponse { token }))
}

/// `GET /api/database` — raw SQLite bytes, token required.
async fn api_get_database(State(state): State<ApiState>, headers: HeaderMap) -> Response {
    if let Err(resp) = require_auth(&state.hub, &headers) {
        return resp;
    }
    if let Err(e) = checkpoint(&state.db) {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, &e);
    }
    let path = match db_path() {
        Ok(p) => p,
        Err(e) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    match fs::read(&path) {
        Ok(bytes) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/x-sqlite3")],
            bytes,
        )
            .into_response(),
        Err(_) => error_json(StatusCode::NOT_FOUND, "no-database"),
    }
}

#[derive(Debug, Serialize)]
struct RevisionResponse {
    revision: u64,
}

/// `GET /api/revision` — token required.
async fn api_revision(State(state): State<ApiState>, headers: HeaderMap) -> Response {
    if let Err(resp) = require_auth(&state.hub, &headers) {
        return resp;
    }
    ensure_hub_loaded(&state.hub).ok();
    let revision = state.hub.inner.lock().map(|g| g.revision).unwrap_or(0);
    (StatusCode::OK, Json(RevisionResponse { revision })).into_response()
}

/// `POST /api/database` — replace the database, token required.
/// `X-Hub-Base-Revision` must match the current revision or the call
/// fails with 409 `{ error: "revision-conflict", revision }`.
async fn api_post_database(
    State(state): State<ApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = require_auth(&state.hub, &headers) {
        return resp;
    }
    let base_revision: u64 = match headers
        .get("X-Hub-Base-Revision")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse().ok())
    {
        Some(rev) => rev,
        None => return error_json(StatusCode::BAD_REQUEST, "missing-revision"),
    };
    ensure_hub_loaded(&state.hub).ok();
    // Hold the write gate across check → replace → bump: without it,
    // two concurrent saves carrying the same base revision both passed
    // the check and the later replace silently overwrote the earlier
    // one (no 409, revision advanced by 2). A poisoned gate degrades
    // to the pre-gate behavior rather than failing the save outright.
    let _write_guard = state.hub.write_gate.lock().ok();
    let current = state.hub.inner.lock().map(|g| g.revision).unwrap_or(0);
    if base_revision != current {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "revision-conflict", "revision": current })),
        )
            .into_response();
    }
    if let Err(e) = replace_db_bytes(&state.db, &body) {
        // A bad header reads as "not a SQLite database"; surface it as
        // a 400, anything else as a 500.
        let status = if e.contains("invalid SQLite header") {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return error_json(status, &e);
    }
    let revision = match bump_revision(&state.hub) {
        Ok(rev) => rev,
        Err(e) => return error_json(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    // A failed emit is only logged: the write already succeeded.
    if let Err(e) = state
        .app
        .emit("hub-database-changed", json!({ "revision": revision }))
    {
        eprintln!("hub: failed to emit hub-database-changed: {e}");
    }
    (StatusCode::OK, Json(RevisionResponse { revision })).into_response()
}

// ---------------------------------------------------------------------------
// Media files (contract §7). The media root is the folder picked in the
// desktop app, persisted in the sidecar (`media_dir`); it is read from
// the hub state on every request, so picking a folder after the server
// started takes effect immediately.
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct MediaState {
    pub hub: Arc<Hub>,
}

fn media_router(hub: Arc<Hub>) -> Router {
    Router::new()
        .route("/api/media", get(api_media_list))
        .route("/api/media/file/*path", get(api_media_file))
        .with_state(MediaState { hub })
}

/// The configured media folder, if it still exists. A folder that was
/// moved or deleted answers exactly like no folder at all.
fn current_media_root(hub: &Hub) -> Option<PathBuf> {
    let dir = hub_media_dir(hub)?;
    dir.is_dir().then_some(dir)
}

#[derive(Debug, Serialize)]
struct MediaEntryJson {
    name: String,
    #[serde(rename = "relativePath")]
    relative_path: String,
    kind: String,
}

#[derive(Debug, Serialize)]
struct MediaListResponse {
    #[serde(rename = "rootName")]
    root_name: String,
    files: Vec<MediaEntryJson>,
}

/// `GET /api/media` — recursive listing of the media folder, token
/// required (Bearer header; this route is only called via `fetch`).
/// Same entry shape as the `fs_list_directory` command, so the client
/// adapters match files with the one shared matcher.
async fn api_media_list(State(state): State<MediaState>, headers: HeaderMap) -> Response {
    if let Err(resp) = require_auth(&state.hub, &headers) {
        return resp;
    }
    let Some(root) = current_media_root(&state.hub) else {
        return error_json(StatusCode::NOT_FOUND, "no-media-dir");
    };
    let root_name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned());
    match list_directory_entries(&root) {
        Ok(entries) => (
            StatusCode::OK,
            Json(MediaListResponse {
                root_name,
                files: entries
                    .into_iter()
                    .map(|entry| MediaEntryJson {
                        name: entry.name,
                        relative_path: entry.relative_path,
                        kind: if entry.is_dir {
                            "directory".to_string()
                        } else {
                            "file".to_string()
                        },
                    })
                    .collect(),
            }),
        )
            .into_response(),
        Err(e) => error_json(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

#[derive(Debug, Deserialize)]
struct MediaFileQuery {
    token: Option<String>,
}

/// Media auth: the Bearer header, or the `?token=` query parameter.
/// The query form exists for `<video>`/`<img>` tags, which cannot set
/// headers; the compromise (token visible in the client's browser
/// history, LAN-only, revoked by regenerating the pairing code) is
/// documented in `docs/tauri-hub.md` §7.
fn media_token_is_valid(hub: &Hub, headers: &HeaderMap, query_token: Option<&str>) -> bool {
    if token_is_valid(hub, headers) {
        return true;
    }
    match query_token {
        Some(token) => token_matches(hub, token),
        None => false,
    }
}

/// Resolve `rel` (the wildcard path, already percent-decoded by axum)
/// inside `root`. The candidate is canonicalized and must stay under
/// the canonical root and be a file: `..`, absolute paths and escaping
/// symlinks all answer 404, so nothing outside the media folder is
/// ever served and the response does not leak what exists elsewhere.
fn resolve_media_path(root: &Path, rel: &str) -> Result<PathBuf, StatusCode> {
    let rel = rel.trim_start_matches('/');
    if rel.is_empty() {
        return Err(StatusCode::NOT_FOUND);
    }
    let canonical_root = root.canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;
    let canonical = root
        .join(rel)
        .canonicalize()
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !canonical.starts_with(&canonical_root) || !canonical.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(canonical)
}

/// Stream one resolved file with `ServeFile`, which answers `Range`
/// requests with 206 (video seeking) and guesses the Content-Type
/// from the extension. Only the conditional/range headers are copied
/// into the file request; everything else about the client request is
/// irrelevant to serving a file.
async fn serve_media_file(path: &Path, request_headers: &HeaderMap) -> Response {
    let mut req = Request::new(Body::empty());
    for name in [
        header::RANGE,
        header::IF_MATCH,
        header::IF_NONE_MATCH,
        header::IF_MODIFIED_SINCE,
        header::IF_UNMODIFIED_SINCE,
    ] {
        if let Some(value) = request_headers.get(&name) {
            req.headers_mut().insert(name, value.clone());
        }
    }
    match ServeFile::new(path).oneshot(req).await {
        Ok(response) => response.map(Body::new),
        Err(e) => error_json(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("cannot serve media file: {e}"),
        ),
    }
}

/// `GET /api/media/file/<relative path>` — stream one media file,
/// token required (header or `?token=`).
async fn api_media_file(
    State(state): State<MediaState>,
    AxumPath(raw_path): AxumPath<String>,
    Query(query): Query<MediaFileQuery>,
    headers: HeaderMap,
) -> Response {
    if !media_token_is_valid(&state.hub, &headers, query.token.as_deref()) {
        return error_json(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let Some(root) = current_media_root(&state.hub) else {
        return error_json(StatusCode::NOT_FOUND, "no-media-dir");
    };
    let resolved = match resolve_media_path(&root, &raw_path) {
        Ok(path) => path,
        Err(status) => return error_json(status, "not-found"),
    };
    serve_media_file(&resolved, &headers).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    const TEST_TOKEN: &str = "test-token-0123456789";

    fn test_hub(media_dir: Option<PathBuf>) -> Arc<Hub> {
        let hub = Hub {
            inner: Mutex::new(HubState::default()),
            write_gate: Mutex::new(()),
        };
        {
            let mut guard = hub.inner.lock().unwrap();
            // `loaded` keeps ensure_hub_loaded from reading the real
            // sidecar of the machine running the tests.
            guard.loaded = true;
            guard.token_hash = Some(hash_token(TEST_TOKEN));
            guard.media_dir = media_dir;
        }
        Arc::new(hub)
    }

    /// Media root `<tmp>/media` with one video inside a subfolder, and
    /// a `secret.txt` in the PARENT directory that must never be
    /// served. Returns the temp base dir and the media root.
    fn test_media_tree(name: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!(
            "crossedarts-hub-media-test-{}-{name}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("media");
        fs::create_dir_all(root.join("Curso 01")).unwrap();
        fs::write(root.join("Curso 01").join("intro.mp4"), b"0123456789").unwrap();
        fs::write(base.join("secret.txt"), b"fuera del root").unwrap();
        (base, root)
    }

    async fn get(
        router: &Router,
        uri: &str,
        headers: &[(&str, String)],
    ) -> (StatusCode, HeaderMap, Bytes) {
        let mut builder = Request::builder().uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, value.clone());
        }
        let response = router
            .clone()
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, headers, body)
    }

    fn bearer() -> [(&'static str, String); 1] {
        [("authorization", format!("Bearer {TEST_TOKEN}"))]
    }

    #[tokio::test]
    async fn media_list_requires_the_pairing_token() {
        let (base, root) = test_media_tree("list-auth");
        let router = media_router(test_hub(Some(root)));

        let (status, _, _) = get(&router, "/api/media", &[]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        let (status, _, _) = get(
            &router,
            "/api/media",
            &[("authorization", "Bearer wrong-token".to_string())],
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        let (status, _, body) = get(&router, "/api/media", &bearer()).await;
        assert_eq!(status, StatusCode::OK);
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed["rootName"], "media");
        let files = parsed["files"].as_array().unwrap();
        assert!(files
            .iter()
            .any(|f| f["relativePath"] == "Curso 01/intro.mp4"
                && f["name"] == "intro.mp4"
                && f["kind"] == "file"));
        assert!(files
            .iter()
            .any(|f| f["relativePath"] == "Curso 01" && f["kind"] == "directory"));
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn media_file_streams_with_the_query_token() {
        let (base, root) = test_media_tree("file-query-token");
        let router = media_router(test_hub(Some(root)));
        let uri = format!("/api/media/file/Curso%2001/intro.mp4?token={TEST_TOKEN}");

        let (status, _, _) = get(&router, "/api/media/file/Curso%2001/intro.mp4", &[]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        let (status, headers, body) = get(&router, &uri, &[]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body.as_ref(), b"0123456789");
        assert_eq!(headers[header::CONTENT_TYPE], "video/mp4");

        // The Bearer header works too (fetch clients).
        let (status, _, body) =
            get(&router, "/api/media/file/Curso%2001/intro.mp4", &bearer()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body.as_ref(), b"0123456789");
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn media_file_answers_range_requests_with_206() {
        let (base, root) = test_media_tree("file-range");
        let router = media_router(test_hub(Some(root)));
        let uri = format!("/api/media/file/Curso%2001/intro.mp4?token={TEST_TOKEN}");

        let (status, headers, body) =
            get(&router, &uri, &[("range", "bytes=2-5".to_string())]).await;
        assert_eq!(status, StatusCode::PARTIAL_CONTENT);
        assert_eq!(headers[header::CONTENT_RANGE], "bytes 2-5/10");
        assert_eq!(headers[header::ACCEPT_RANGES], "bytes");
        assert_eq!(body.as_ref(), b"2345");
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn media_file_rejects_traversal_and_missing_files() {
        let (base, root) = test_media_tree("file-traversal");
        let router = media_router(test_hub(Some(root)));

        // `secret.txt` exists in the parent of the media root; neither
        // encoded nor plain traversal may reach it.
        for uri in [
            format!("/api/media/file/..%2Fsecret.txt?token={TEST_TOKEN}"),
            format!("/api/media/file/%2e%2e%2fsecret.txt?token={TEST_TOKEN}"),
            format!("/api/media/file/..%2f..%2fsecret.txt?token={TEST_TOKEN}"),
            format!("/api/media/file/no-existe.mp4?token={TEST_TOKEN}"),
        ] {
            let (status, _, body) = get(&router, &uri, &[]).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "uri: {uri}");
            assert!(
                !body.as_ref().windows(5).any(|w| w == b"fuera"),
                "uri: {uri}"
            );
        }
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn media_routes_answer_404_without_a_media_folder() {
        let router = media_router(test_hub(None));

        let (status, _, body) = get(&router, "/api/media", &bearer()).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed["error"], "no-media-dir");

        let uri = format!("/api/media/file/intro.mp4?token={TEST_TOKEN}");
        let (status, _, _) = get(&router, &uri, &[]).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }
}
