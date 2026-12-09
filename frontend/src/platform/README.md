# `src/platform/` — the platform seam

The app talks to storage, files and media through **one interface**,
`PlatformAdapter` (`platformAdapter.ts`). Each platform provides an
adapter; today there is only the `WebAdapter` (`webAdapter.ts`), which
wraps the existing `dbBridge` and `localMediaService` by composition —
neither was rewritten, and no behavior changed.

## Files

| File | What it is |
| --- | --- |
| `platformAdapter.ts` | The canonical interface + shared types (`PlatformKind`, `DatabaseHandle`, `SqlResultSet`, `DirectoryRef`, `FileEntry`, `MediaRef`, `StorageStatusReport`, `StorageState`, `StaleWriteError`, and the init-failure taxonomy `InitState` / `DbInitFailure` / `DatabaseInitializationError`). It must never import `sqliteBridge.ts`. |
| `webAdapter.ts` | `WebAdapter implements PlatformAdapter` + the `webAdapter` singleton. Delegates everything to `dbBridge` / `localMediaService`. |
| `index.ts` | `platformAdapter` (today always the web one) and `getPlatformAdapter()`. Call sites use this selector. |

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
and one type-only import (`MediaScanReport` in `Library.tsx`). There
is no `TauriAdapter` or hub server yet. See `docs/tauri-hub.md` §4.
