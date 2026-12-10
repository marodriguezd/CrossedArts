# `src/platform/` — the platform seam

The app talks to storage, files and media through **one interface**,
`PlatformAdapter` (`platformAdapter.ts`). Each platform provides an
adapter: `WebAdapter` (`webAdapter.ts`, wraps the existing `dbBridge`
and `localMediaService` by composition — neither was rewritten, and
no behavior changed), `TauriAdapter` (desktop), `HubAdapter` (hub
client) and `CapacitorAdapter` (mobile shell). See the Files table
and Status below.

## Files

| File | What it is |
| --- | --- |
| `platformAdapter.ts` | The canonical interface + shared types (`PlatformKind`, `DatabaseHandle`, `SqlResultSet`, `DirectoryRef`, `FileEntry`, `MediaRef`, `StorageStatusReport`, `StorageState`, `StaleWriteError`, and the init-failure taxonomy `InitState` / `DbInitFailure` / `DatabaseInitializationError`). It must never import `sqliteBridge.ts`. |
| `webAdapter.ts` | `WebAdapter implements PlatformAdapter` + the `webAdapter` singleton. Delegates everything to `dbBridge` / `localMediaService`. |
| `tauriInvoke.ts` | Thin wrapper over `@tauri-apps/api` (`invokeTauri`, `convertFileSrcTauri`, `listenTauri`). Every Tauri call the adapters — and the hub UI (`HubPanel`, regenerate) — make goes through here, so tests can inject a fake `invoke`. Added in step 2. |
| `tauriAdapter.ts` | `TauriAdapter implements PlatformAdapter` + the `tauriAdapter` singleton (native SQLite file + hub server commands). Done in step 2 — **mirror design**: a live sql.js mirror in the webview, whole-file sync with Rust at the async boundaries (`openDatabase` = `db_init` + `db_export`; `persist()` = `db_import` with the mirror bytes). See `docs/tauri-hub.md` §4, point 1, and the header comment of `tauriAdapter.ts`. |
| `hubAdapter.ts` | `HubAdapter implements PlatformAdapter`: hub client over `fetch` (full-database sync, token in `localStorage`, `hub-pairing` failure code). Media resolves against the hub itself: `mediaUrl()` matches the lesson against the `GET /api/media` listing with the shared matcher and returns the streaming URL (`GET /api/media/file/<path>?token=…`). Done in step 2; media serving added later (see `docs/tauri-hub.md` §7). |
| `mediaMatch.ts` | The tiered media-file matcher (`matchMediaFile`) over `FileEntry` names, shared by the Tauri and Capacitor adapters (extracted from `tauriAdapter.ts`, which re-exports it). |
| `capacitorPlugins.ts` | Injectable bridge over the Capacitor plugins the shell needs (`CapacitorPlugins`): native-platform detection, `convertFileSrc`, Filesystem (bytes in/out; the plugin speaks base64), Preferences and Network. Same injection pattern as `tauriInvoke.ts`, so adapter tests run against fakes. |
| `hubConfig.ts` | The mobile hub configuration: the hub URL persisted in Preferences under `crossedarts_hub_url` (its presence IS the mode switch), `normalizeHubUrl` for what the user types, the `/api/status` probe behind the Settings connection status, and token read/clear helpers (the token itself stays in `localStorage`, as for every hub client). |
| `capacitorAdapter.ts` | `CapacitorAdapter implements PlatformAdapter` + the `capacitorAdapter` singleton (mobile shell). Two modes resolved at `openDatabase()`: **local** — the database surface delegates to a composed `WebAdapter`, files/media go through the Filesystem plugin (the pick mounts the fixed `CrossedArts` folder in Documents; lesson media via `mediaMatch.ts` + `convertFileSrc`); **hub** — a configured URL routes the database (and media) to a `HubAdapter` built for that origin. Extras beyond the interface: `getMode()`, `getHubUrl()`, `pairWithHub(code)`, `disconnectHub()`. See `docs/capacitor-mobile.md`. |
| `tauriUpdater.ts` | Injectable bridge over the Tauri updater + process plugins (`TauriUpdaterBridge`): `checkForUpdate()` / `downloadAndInstall(onProgress)` / `relaunch()`. The plugin's `Update` object is a stateful Rust resource, so the bridge holds the pending one internally and only hands out plain metadata; download events are normalized to `{ downloaded, total }`. Plugin imports are dynamic — no desktop code in the web startup path. The policy (when to check, what to offer) lives in `services/appUpdate.ts`, not here. |
| `index.ts` | `platformAdapter` and `getPlatformAdapter()`. Call sites use this selector. It picks `tauriAdapter` when `__TAURI_INTERNALS__` is present, `capacitorAdapter` when `Capacitor.isNativePlatform()`, `hubAdapter` when served from the hub port (18731), else `webAdapter` — pure decision in `resolveAdapterKind(isTauri, port, isCapacitorNative)`. It also exports `platformPairWithHub`: the pairing helper bound to the Capacitor adapter when (and only when) the shell is selected, so `App`'s pairing screen can pair against the user-configured hub origin instead of its own. Same shape for updates: `platformUpdater` is the `tauriUpdater` bridge when (and only when) the Tauri adapter is selected, `undefined` elsewhere. |

## Rules

- **Ask the adapter, never the platform.** No `if (isTauri)` scattered
  through the app; use `adapter.kind` / `adapter.supportsDirectoryPick()`.
- **No domain rule lives here.** SM-2, session scope, note titles, CAS,
  validation before delete and the backup contract stay where they are;
  the adapter only changes where the bytes live.
- **What the web cannot do, it says so.** `getHubLanUrl()` returns
  `null`; a path-based `DirectoryRef` is rejected by `listDirectory()`;
  `mediaUrl()` throws when there is no linked file. Never a false success.
- **Two revisions, on purpose.** `getRevision()` is the persisted CAS
  revision shared across tabs; `getDataRevision()` is the local revision
  that invalidates derived caches (corpus hashes, vector lookups). The
  local one also advances when a write fails or IndexedDB is absent.
- **No `query` / `execute`.** The DAOs use `db.exec(sql)` for reads,
  `db.run(sql, params)` for writes, transactions as
  `exec('BEGIN'/'COMMIT'/'ROLLBACK')` and `getRowsModified()`; that exact
  subset is `DatabaseHandle`, exposed through `getDatabase()`.

## What is NOT in the interface (stays in `dbBridge`)

The IndexedDB handle lifecycle (`closeStorageConnection`,
`hasIndexedDB`) and the `isValidSqliteBuffer` helper are web-specific
or internal: a native adapter has no IndexedDB handle to close. The
module-level UI language setter is in the interface instead
(`setLanguage()`), because adapter error messages
(`StaleWriteError`, init failures) are part of the contract.

## Init failure: how it surfaces through the adapter

Decided in the routing phase. `openDatabase()` rejects with
`DatabaseInitializationError` (moved from `sqliteBridge.ts` into the
interface, with `InitState`, `DbInitFailureCode` and `DbInitFailure`;
the bridge re-exports them). The app reads `err.failure` — code,
user-facing message, `retryable` — exactly as before, so the failure
screen and its retry keep working and a failed open is never silent.
`getInitState()` / `getInitFailure()` expose the same terminal state
for observers that do not catch the rejection (lazy views). The
failure classes themselves are platform-neutral (a native adapter can
report a corrupt file or an unavailable store too); only the
underlying cause differs per platform.

## What stays in `localMediaService` (web implementation, not moved)

The folder scan and lesson matching stay in `localMediaService`:
`pickAndScanDirectory()`, `remapLessons()` / `relinkLessons()`,
`associateIndividualFile()`, the scan reports and the
`MediaRelinkSource` default in `services/mediaRelink.ts`. They are
matching logic over a picked folder, not a storage primitive: a
`TauriAdapter` will implement the same flow against a native directory
(`pickDirectory()` / `listDirectory()` / `readFile()` already exist for
that), and moving the matcher now would only have duplicated it behind
a second name. What the app routes through the adapter today:
`supportsDirectoryPick()` (instead of the `isSupported()` probe),
`mediaUrl({ lessonId })` (instead of `getPlaybackUrl`) and
`revokeMediaUrl()` / `revokeAllMediaUrls()` (instead of
`revokePlaybackUrl` / `revokeAllObjectUrls`), plus
`getMountedDirectoryName()` for the active-folder badge. The adapter
never persists a media URL: `mediaUrl()` throws when there is no
linked file instead of returning a dead URL.

## Status

Step 1 of the data abstraction (interface + `WebAdapter`) is done, and
the routing phase is done too: the DAOs, `exportImport`,
`localIngestion`, the corpus cache, `main.tsx`, `useAppData`, `App`,
`SettingsView`, `KnowledgeGraph`, `DatabaseSection`,
`LessonWorkspace` and `CourseDetail` all go through `platformAdapter`.
No call site imports `dbBridge` or `localMediaService` for storage,
files or media anymore, except the scan/match flow documented above
and one type-only import (`MediaScanReport` in `Library.tsx`).

Step 2 (branch `feat/tauri-hub`) is done: `TauriAdapter` (mirror
design — see the `tauriAdapter.ts` header and `docs/tauri-hub.md` §4,
point 1) + `HubAdapter` + the Rust commands and hub server, and the
hub UI — `HubPanel` / `HubSection` (Settings) / `HubPairing`
(init-failure screen in `App`), the first-run web → desktop
migration notice, and the release workflow draft
(`.github/workflows/tauri-release.yml`, untested). The UI pieces ask
the adapter (`adapter.kind`, `getHubLanUrl()`), never the platform
globals, and regenerate the pairing code through `invokeTauri`
(`hub_regenerate_code`). The canonical contract
for this interface lives in `docs/tauri-hub.md` §4 and in this README
— not in any agent-coordination file (those are git-ignored and never
shipped). Backups of the native database are pruned to the newest 5
(`store.rs`, `MAX_BACKUPS`). See `docs/tauri-hub.md` §6 for the
step-2 status and pendings (no runtime test yet, `icon.icns`,
updater public key, untested release workflow, Windows/macOS).

The Capacitor step (branch `feat/capacitor-adapter`) is done:
`CapacitorAdapter` + the plugin bridge + the hub configuration, the
selector's native branch, and the Settings section for the mobile
hub (`MobileHubSection`, gated on the selected adapter's kind like
`HubSection` is gated on `tauri`). The three plugins the adapter
needs (`@capacitor/filesystem`, `@capacitor/preferences`,
`@capacitor/network`) are installed and `npx cap sync` passes for
android and ios; the native projects allow the plain-HTTP LAN hub
(Android `network_security_config.xml` with base-config cleartext —
the hub address is user-typed, so it cannot be scoped per-domain;
iOS `NSAllowsLocalNetworking`). Not yet verified: native compilation
(no Android SDK or Xcode in the dev environment) and a real-device
run. See `docs/capacitor-mobile.md` for the design and the pendings
(native folder picker, mDNS discovery, the shell
polish plugins `@capacitor/app` / `share` / `splash-screen` /
`status-bar`).

QR pairing (branch `feat/hub-qr`) is done: one payload for every
surface, built and parsed by the pure module `platform/hubQr.ts` —
the hub-served URL carrying `?hub=<origin>&code=<6 digits>`.
`HubPanel` renders it with the `qrcode` package next to the typed
code. Scanning it with the system camera opens the hub-served app,
whose `HubPairing` screen detects the parameters on mount, strips
them from the address bar and pairs on its own; scanning it from
inside the app (the shared `components/hub/QrScanner.tsx`, camera
via the injectable `platform/qrScanner.ts` bridge — `getUserMedia`
+ `jsQR`, no native plugins) pairs in place on the pairing screen,
navigates to the scanned hub's own app when it belongs to another
PC, and connects + saves the hub in `MobileHubSection`. The QR only
transports the URL and the same ephemeral code as the typed flow:
the code stays valid until the desktop regenerates it, and the
token model is unchanged. Not yet verified: a real camera scan on a
device (no camera in the dev environment).

Hub media serving (branch `feat/hub-media`) is done: the hub serves
the desktop media folder — the folder picked on the PC, persisted in
the sidecar as `media_dir` — over `GET /api/media` (listing, Bearer
token) and `GET /api/media/file/<path>` (streaming with Range
support; token as header or `?token=` query, the documented
compromise for `<video>`/`<img>` tags). `HubAdapter.mediaUrl()`
resolves lesson media against that listing with the shared matcher,
so the browser client served by the hub and the Capacitor shell in
hub mode both play the PC's files exactly as the desktop does. The
contract lives in `docs/tauri-hub.md` §7.

In-app update check (branch `feat/updater-check`) is done: the last
mile of the Tauri updater. The Rust plugin was already registered
and `tauri.conf.json` already carried endpoint + pubkey; the
capabilities already granted `updater:default` (check / download /
install / download-and-install) and `process:default` (exit /
restart), so no Rust or capability changes were needed. The JS side
is `@tauri-apps/plugin-updater` 2.14.1 + `@tauri-apps/plugin-process`
2.4.0 (exact matches of the pinned crates), behind the injectable
`platform/tauriUpdater.ts` bridge, exposed by the selector as
`platformUpdater` (only when the Tauri adapter is selected). The
state machine is `services/appUpdate.ts` (`createAppUpdater`,
mirroring `createServiceWorkerUpdater`): a silent check on startup
only OFFERS an update — the App banner and Settings → Hub
(`components/hub/UpdatePanel.tsx`, same shared machine via
`hooks/useAppUpdate.ts`) — and download, install and the
confirm-then-relaunch restart are always explicit user gestures.
Outside Tauri the machine is `unsupported` and every call is a
no-op: web updates through the service worker, mobile through its
install channel. Not yet verified end to end: the configured
endpoint is `releases/latest/download/latest.json`, and GitHub's
`latest` alias excludes pre-releases, so the check can only find an
update once a release is published as Latest — with the current
pre-release-only policy the first real proof needs a Latest
release (or a deliberate endpoint change, not done here).
