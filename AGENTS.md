# CrossedArts — Engineering Guide

This manual describes the code as it is today (version 0.9.3). Every rule
carries its enforcement: the exact test, lint or CI step that makes it hold.
A rule with no mechanism is marked **discipline only** — it holds because the
person changing the code honours it, and the honest fix is a guardrail, not
more prose. Product documentation lives in `docs/ARCHITECTURE.md`,
`docs/tauri-hub.md` and `docs/capacitor-mobile.md`; this file is the
engineering contract, not a history log.

## 1. Shape of the project

- One web application (React 19 + TypeScript + Vite, `frontend/`) runs on
  three surfaces: the browser (GitHub Pages), the Tauri desktop shell
  (`frontend/src-tauri/`) and the Capacitor mobile shell (`frontend/android`,
  `frontend/ios`). There is no separate native codebase.
  Enforcement: the platform adapter contract is shared by all three —
  `frontend/tests/platform_adapter.test.ts` and
  `frontend/tests/platform_adapter_smoke.test.ts`.
- The browser's SQLite database is the single source of truth for learning
  state. The Python backend (`backend/`, FastAPI) is an optional parallel
  store with its own SQLite for batch ingestion and server-side analysis; it
  never becomes the source of truth and no synchronisation with the browser
  is planned (decision recorded in `docs/ARCHITECTURE.md` §1.7).
  Enforcement: **discipline only** (architectural boundary; the backend's own
  contracts are tested in `backend/tests/`).
- App identity is `com.marodriguezd.crossedarts` on every surface (Tauri
  `identifier` in `frontend/src-tauri/tauri.conf.json`, Capacitor `appId` in
  `frontend/capacitor.config.ts`, Android namespace/applicationId, iOS bundle
  id). Enforcement: **discipline only** (checked at release time).

## 2. Platform adapters (`frontend/src/platform/`)

- All data access goes through the `PlatformAdapter` interface
  (`platformAdapter.ts`). The adapter is chosen in exactly one place,
  `resolveAdapterKind` in `frontend/src/platform/index.ts`, in this order:
  Tauri → Capacitor native → hub (served on port 18731) → web.
  Enforcement: `frontend/tests/platform_selector.test.ts` («platform
  selector: Tauri wins, then the hub port, then the web», «the Capacitor
  shell outranks the hub port, not Tauri»).
- No call site outside `frontend/src/platform/` may probe the environment:
  no `window.__TAURI_INTERNALS__`, no `window.Capacitor`, no
  `isNativePlatform`, no direct imports of `@tauri-apps/*` or `@capacitor/*`.
  Enforcement: `frontend/tests/platform_confinement.test.ts` («platform
  confinement: no platform probing outside src/platform/»), which scans the
  sources.
- The hub port is 18731 on both sides of the boundary (TS `HUB_PORT` in
  `platform/index.ts`, Rust `HUB_PORT` in `frontend/src-tauri/src/hub.rs`).
  Enforcement: `frontend/tests/platform_confinement.test.ts` («the hub port
  agrees between the TS selector and the Rust hub»).
- Each adapter honours the same contract, including its failure modes: a
  configured-but-unreachable hub reports unreachable, never a silent local
  fallback; in hub mode the hub wins conflicts.
  Enforcement: `frontend/tests/tauri_adapter.test.ts`,
  `frontend/tests/capacitor_adapter.test.ts`,
  `frontend/tests/hub_adapter.test.ts`, `frontend/tests/hub_config.test.ts`.
- Destructive database operations are host-only in hub mode: a paired client
  cannot load demo presets or reset the database on the host PC
  (`HubAdapter.supportsDatabaseReset()` is false; the UI consumes the
  capability, it does not branch on platform).
  Enforcement: `frontend/tests/demo_data_lifecycle.test.ts` and
  `frontend/tests/hub_adapter.test.ts`.

## 3. Local database and persistence

- The canonical store is SQLite (sql.js/WASM) running in the client; the
  serialized database persists to IndexedDB (`CrossedArts_DB`) and embedding
  vectors to a separate store (`CrossedArts_Embeddings`).
  Enforcement: `frontend/tests/schema_and_ddl.test.ts` (1.1) and
  `frontend/tests/p1-embedding-backup.test.ts`.
- `dbBridge.init()` shares a single promise between all callers; terminal
  states are `idle` / `initializing` / `ready` / `failed`; lazy views call
  `dbBridge.ensureInitialized()` before reading; every mutation ends in
  `await dbBridge.persist()`.
  Enforcement: `frontend/tests/initialization_lifecycle.test.ts` (16.1–16.5)
  and `frontend/tests/p0-persistence-queue.test.ts`.
- Persistence is multi-tab safe via compare-and-swap on a coordinator
  revision: a stale tab's write is rejected with `StaleWriteError` instead of
  overwriting a fresher tab.
  Enforcement: `frontend/tests/multi_tab_cas.test.ts` (B.1–B.4),
  `frontend/tests/multi_tab_coordination.test.ts`,
  `frontend/tests/multi_tab_stale_recovery.test.ts`.
- `db.export()` resets `PRAGMA foreign_keys`; it is re-asserted after each
  persist/export/import.
  Enforcement: `frontend/tests/schema_and_ddl.test.ts` (1.3 «PRAGMA
  foreign_keys stays enforced after persist, export and import»).

## 4. Schema and migrations

- The browser schema is `SCHEMA_SQL` in `frontend/src/db/schema.ts` (14
  tables). The registry of tables that exist for backup purposes is
  `getDatabaseTables()` in `frontend/src/db/exportImport.ts`; the two must
  agree exactly.
  Enforcement: `frontend/tests/backup_table_contract.test.ts` (both
  directions: registered ⇒ created, created ⇒ registered).
- Adding a table or column means updating `SCHEMA_SQL`,
  `getDatabaseTables()` and, if the table can hold demo rows, the demo
  manifest capture. Migrations are idempotent, and a migrated database must
  land on the same schema a fresh `SCHEMA_SQL` creates — columns, foreign
  keys with their `ON DELETE`, CHECKs and indexes.
  Enforcement: `frontend/tests/schema_parity.test.ts` (I8.1 «fresh install
  and migrated legacy install build the same schema, table by table», I8.2,
  I8.3) and, on the backend, `backend/tests/test_migrations.py`
  (`test_fresh_create_all_and_migrated_schema_agree`).
- `learning_session` and `practice_work` each have a single DDL source —
  `buildLearningSessionTableSql(tableName)` and
  `buildPracticeWorkTableSql(tableName)` in `schema.ts` — used by both
  `SCHEMA_SQL` and the existing-database rebuild in `sqliteBridge.ts`.
  Enforcement: the convergence result is enforced by
  `frontend/tests/schema_parity.test.ts` (I8.2); the single-source shape
  itself is **discipline only**.
- Never re-add an anchor CHECK on `learning_session`
  (`CHECK (scope <> 'resource' OR resource_id IS NOT NULL)`): SQLite
  evaluates CHECKs on the internal UPDATE performed by `ON DELETE SET
  NULL`, so deleting a resource would fail and the history would be lost.
  Both session anchors are nullable and unlink with `ON DELETE SET NULL`,
  in the browser schema and in the backend (model + Alembic).
  Enforcement: `frontend/tests/schema_parity.test.ts` (I8.2 rebuilds a
  database still carrying the retired CHECK),
  `frontend/tests/session_scope_contract.test.ts`,
  `frontend/tests/schema_and_ddl.test.ts` (1.4) and
  `backend/tests/test_session_history_preservation.py`.

## 5. Domain contracts

- **Canonical study-session predicate.** Study time, streaks and analytics
  count only sessions matching `SESSION_STUDY_PREDICATE` in
  `frontend/src/db/dao/sessionQueries.ts`:
  `status = 'completed' AND ended_at IS NOT NULL`. Cancelled sessions and
  completed-but-unstamped legacy rows are history, not study. Backend
  readers use the equivalent formulation `finalized AND ended_at IS NOT
  NULL` (e.g. `backend/app/services/dashboard.py`).
  Enforcement: `frontend/tests/metrics_completed_sessions.test.ts`.
- **Session scope.** `learning_session.scope` is `lesson`, `resource` or
  `global`; global review is a first-class scope, not a missing anchor. The
  stored scope is history and is never rewritten when an anchor disappears;
  the effective scope is derived on read. The case table is shared:
  `shared/session-scope-cases.json` is read by both suites, so the frontend
  (`frontend/src/services/sessionScope.ts`) and the backend
  (`resolve_session_scope`) cannot drift apart.
  Enforcement: `frontend/tests/session_scope_parity.test.ts`,
  `backend/tests/test_session_scope_parity.py`,
  `frontend/tests/session_scope_contract.test.ts`.
- **Notes.** `note.resource_id` is nullable: a standalone note is valid, and
  deleting a resource or lesson unlinks (`ON DELETE SET NULL`) instead of
  destroying user work; no placeholder resources are ever created.
  `note.title` is contract: NOT NULL, derived from the first non-empty line
  of the content (255 max, neutral fallback «Nota»). The rule has mirrors
  that must change together: `derive_note_title` in
  `backend/app/models/activity.py` (applied by the model on insert/update),
  `deriveNoteTitle` in `frontend/src/db/dao/notes.ts`, and the backfill in
  backend migration `d2e3f4a5b6c7`.
  Enforcement: `backend/tests/test_note_contract.py`,
  `backend/tests/test_note.py`, `frontend/tests/dao_crud_and_metrics.test.ts`.
- **SM-2.** Ease factor never drops below 1.30; grades below 3 reset
  `repetition_count = 0` and `interval_days = 1`; grades 3–5 grow the
  interval by the ease factor. Implementation: `frontend/src/services/sm2.ts`.
  Enforcement: `frontend/tests/sm2_spaced_repetition.test.ts`.
- **Backend error codes.** Every domain failure carries its own
  `code`/`http_status` (`DomainError` in `backend/app/core/errors.py`,
  subclassed per failure mode); routers only forward it, and an unclassified
  failure stays a 500 — never guess a code from the message.
  Enforcement: `backend/tests/test_note_error_contract.py`,
  `backend/tests/test_session_error_contract.py`,
  `backend/tests/test_progress_error_contract.py`.
- **Recent activity honesty.** `RecentActivityItem.resource_id` is a real
  resource id or `None` — never the session's own id, never an invented
  `resource_type`; every item carries its own `title`, and `scope` appears
  only on session items.
  Enforcement: `backend/tests/test_recent_activity_contract.py`.

## 6. Backup contract

- Every table in `getDatabaseTables()` declares `id TEXT PRIMARY KEY` as
  its first column. `validateJsonBackup()` in
  `frontend/src/db/exportImport.ts` requires it of every table in a backup.
  Enforcement: `frontend/tests/backup_table_contract.test.ts` («every
  registered table exists in SCHEMA_SQL with a text id primary key»).
- A JSON backup import passes `validateJsonBackup()` before any `DELETE`,
  and a failed restore rolls back completely.
  Enforcement: `frontend/tests/export_import_integrity.test.ts` (4.3, 4.4),
  `frontend/tests/import_atomicity.test.ts`,
  `frontend/tests/schema_and_ddl.test.ts` (1.11),
  `frontend/tests/merge_import.test.ts`.
- Media files are never part of a backup; after a restore they are
  re-linked against the local media folder.
  Enforcement: `frontend/tests/media_relink_after_restore.test.ts`.

## 7. Demo data lifecycle

- Loading a demo preset records every row it creates in the `demo_manifest`
  table (see §6 for its `id` contract); demo content is badged «Demo» in the
  Library and Dashboard, and «Remove demo data» deletes exactly the manifest
  rows, in foreign-key-safe order, leaving user data untouched. Databases
  that already held demo data are retro-marked by matching the preset
  contents on open and on import.
  Enforcement: `frontend/tests/demo_data_lifecycle.test.ts` («loading a
  preset captures the manifest over every seeded row», «removeDemoData
  deletes only demo rows and preserves user data», «a database with
  pre-manifest demo data is backfilled on import»).
- Loading a preset always asks for confirmation first: the existing-data
  check (`hasAnyData`) counts every data table, so a notes-only or
  cards-only workspace cannot be replaced silently.
  Enforcement: `frontend/tests/demo_data_lifecycle.test.ts` («hasAnyData is
  true with ONLY a note (confirmation cannot be skipped)»).
- Demo study sessions are dated across the previous week, never today, so
  sample data fabricates no activity or streaks.
  Enforcement: `frontend/tests/demo_data_lifecycle.test.ts` («demo sessions
  are dated in the past and keep the canonical predicate»).
- A fresh start is clean by default: the demo no longer auto-seeds; it is
  offered, not imposed.
  Enforcement: `frontend/tests/demo_presets_and_clean_state.test.ts`.

## 8. Internationalisation

- Six locales — `en`, `es`, `de`, `fr`, `it`, `zh` — in
  `frontend/src/i18n/locales/`; `LocaleKey` is derived from `en`, so every
  locale exposes exactly the English key set, with no blank values and no
  dropped placeholders.
  Enforcement: `frontend/tests/i18n_locales.test.ts` («every locale exposes
  exactly the English key set», «no blank values and no key echoes», «no
  placeholder is dropped in any locale»).
- No UI copy lives in components — including `aria-label`, `title` and
  `placeholder` attributes. Copy belongs to the locale dictionaries and is
  resolved through `translateKey`/`useLanguage`.
  Enforcement: `frontend/tests/i18n_literal_guard.test.ts`, a per-file
  ratchet over Spanish literals in `components/`, `pages/` and `services/`:
  new files must have zero, and a file's budget only ever goes down (the
  current sole budget is `services/commandPalette.ts`: 1, a tokenizer
  separator, not copy). Also `frontend/tests/i18n_copy_migration.test.ts`.

## 9. Styles and theme

- Colours come from the semantic CSS tokens (`--c-canvas`, `--c-ink`,
  `--c-accent`, …) defined in `frontend/src/index.css`; the dark theme is
  selected by `[data-theme="dark"]` (Tailwind `darkMode: ['selector',
  '[data-theme="dark"]']` in `frontend/tailwind.config.js`), never by a
  `.dark` class. Theme is persisted in `localStorage`.
  Enforcement: `frontend/tests/theme_contrast.test.ts`,
  `frontend/tests/minor_theme_color.test.ts`, and
  `frontend/tests/p2-standards-debt.test.ts` («la variante `dark:` de
  Tailwind resuelve con data-theme, no con una clase»; palette literals in
  the image-occlusion editor).
- No literal palette classes (`slate-*`, `purple-*`, `indigo-*`, …) in JSX
  outside the files the tests above cover.
  Enforcement: **discipline only** (when grepping, use `/\bslate-\d/` —
  `translate-x-`/`translate-y-` contain the substring `slate-`).

## 10. Offline and protected assets

- Core learning features work with zero network access. The SQLite WASM
  binary is the local `frontend/public/sql-wasm.wasm` — never modify it,
  never load it from a CDN. `frontend/index.html` loads no external scripts
  or fonts. The Vite `base` in `frontend/vite.config.ts` stays `'./'`
  (GitHub Pages serves the app from a subpath).
  Enforcement: `frontend/tests/offline_security_audit.test.ts` (6.2 «Local
  sql-wasm.wasm exists», 6.3 «vite.config.ts enforces relative base path»,
  6.4 «index.html has no untracked external scripts or stylesheets»),
  `frontend/tests/sqlite_wasm_url.test.ts`,
  `frontend/tests/service_worker_cache.test.ts`.
- Local media is accessed on demand through the File System Access API;
  `FileSystemHandle`s and `blob:` URLs are never persisted to SQLite, and
  object URLs are revoked on lesson change or view exit.
  Enforcement: **discipline only** (the API surface is exercised by
  `frontend/tests/local_media_matcher.test.ts` and the hub media tests in
  §11, but the never-persist rule itself has no scanner).

## 11. Desktop hub (Tauri / Rust)

- The Rust side (`frontend/src-tauri/src/`) owns the hub: `store.rs` keeps
  the database at the fixed path `~/CrossedArts/crossedarts.sqlite`
  (atomic replace, WAL, at most 5 rotating backups, SQLite header
  validation); `hub.rs` serves the built web app and the JSON API on
  `0.0.0.0:18731` (LAN only, started on demand); `commands.rs` exposes the
  Tauri commands the `TauriAdapter` calls.
  Enforcement: `cargo test` in `frontend/src-tauri/` — 13 tests
  (`store.rs`: `pairing_code_is_six_digits`, `sqlite_header_validation`,
  `prune_backups_keeps_newest_five`, …; `hub.rs`:
  `media_list_requires_the_pairing_token`,
  `media_file_answers_range_requests_with_206`,
  `media_file_rejects_traversal_and_missing_files`, …).
- Pairing uses a 6-digit code (QR payload built by
  `frontend/src/platform/hubQr.ts`); the hub stores only the SHA-256 of the
  pairing token, never the token itself. Known limitation, accepted and
  documented in `docs/tauri-hub.md`: the code has no time expiry and is not
  single-use — it stays valid until the host regenerates it.
  Enforcement: `frontend/tests/hub_qr.test.ts`,
  `frontend/tests/hub_adapter.test.ts`, and the Rust hub tests above.
- Hub media routes stream files from the host's media folder with HTTP
  Range (206). Because `<video>`/`<img>` cannot set headers, the file route
  also accepts the token as a query parameter — a documented compromise for
  a LAN-only hub (`docs/tauri-hub.md` §7).
  Enforcement: Rust tests `media_file_streams_with_the_query_token` and
  `media_file_answers_range_requests_with_206` in `hub.rs`;
  `frontend/tests/hub_adapter.test.ts` for `HubAdapter.mediaUrl()`.

## 12. In-app updates (Tauri)

- The updater is configured in `frontend/src-tauri/tauri.conf.json`
  (`plugins.updater` endpoint
  `https://github.com/marodriguezd/CrossedArts/releases/latest/download/latest.json`,
  minisign public key, `bundle.createUpdaterArtifacts: true`). The frontend
  state machine is `frontend/src/services/appUpdate.ts` over the
  `platform/tauriUpdater.ts` bridge: silent check at startup, banner on
  availability, full card in Settings → Hub. Outside Tauri the service is a
  no-op reporting `unsupported`.
  Enforcement: `frontend/tests/app_update.test.ts` («sin puente
  (web/Capacitor) todo es un no-op en unsupported», «chequeo con
  actualización → available con ambas versiones», …).
- The updater endpoint reads the **latest** release, and GitHub excludes
  pre-releases from it: while every release is a pre-release (project
  policy, §14), the in-app circuit is wired but dormant by design.
  Enforcement: **discipline only** (release policy; the endpoint behaviour
  is GitHub's).

## 13. Backend (`backend/`, optional)

- FastAPI + SQLAlchemy + Alembic, its own SQLite. Setup:
  `pip install -r backend/requirements.lock`,
  `PYTHONPATH=. alembic -c backend/alembic.ini upgrade head`,
  `python -m backend.app.main`.
- All legacy DomestiK compatibility (settings, database files, directory
  paths, the `DomestiKSettings` alias) is isolated in
  `backend/app/core/compatibility.py`; new code never references legacy
  namespaces.
  Enforcement: `backend/tests/test_compatibility.py`.
- Playback telemetry is not learning state: `POST /media/{id}/progress`
  writes the resume position and its own `is_watched` flag; it never
  completes a lesson nor moves course progress.
  Enforcement: `backend/tests/test_media_progress_contract.py`.
- Quality gates (same as CI): `python -m ruff check backend/app`,
  `PYTHONPATH=. python -m mypy backend/app`,
  `env -u PORT PYTHONPATH=. python -m pytest backend/tests -q`
  (the shell exports `PORT=0`, which the suite must not inherit; and
  `pyproject.toml` sets `addopts = "--tb=short -q"`, under which pytest
  prints no `N passed` summary line — read the exit status, or rerun with
  `-o addopts="" --tb=no` to see the count).

## 14. Releases

- One version, five homes: `frontend/package.json` (+ `package-lock.json`),
  `frontend/src-tauri/tauri.conf.json`, `frontend/src-tauri/Cargo.toml`
  (+ `Cargo.lock`), and `frontend/android/app/build.gradle`
  (`versionName`, and `versionCode` = 9000 + patch for 0.9.x: 0.9.3 → 9003).
  A release PR bumps all of them and adds the `CHANGELOG.md` section.
  Enforcement: **discipline only** (release checklist).
- Tagging `v*` runs `.github/workflows/tauri-release.yml`: job
  `create-release` creates the pre-release once; the `desktop` matrix
  (Windows/macOS/Linux) builds the signed installers and `.sig` files with
  `includeUpdaterJson: false`; job `updater-json` then composes
  `latest.json` from the signatures with
  `.github/scripts/compose-updater-json.py` (it fails loudly if a primary
  platform is missing) and uploads it with `gh release upload --clobber`;
  job `android` builds the signed APK (Node 24, JDK 21, Android SDK
  `platforms;android-37.0` from the canary channel).
- Every release is published as a **pre-release** and stays one until it
  has been tested on real devices and promoted by decision; nothing becomes
  Latest automatically. Signing material lives only as GitHub secrets
  (`TAURI_SIGNING_PRIVATE_KEY`, `ANDROID_KEYSTORE_BASE64`,
  `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`)
  — never in the repo.
  Enforcement: **discipline only** (policy), backed by `.gitignore`
  (`*.key`, `*.pem`, `**/src-tauri/*.key`).

## 15. Verification

```bash
# Frontend (Node >= 24, per engines in frontend/package.json)
cd frontend && npm ci
npm run typecheck   # tsc --noEmit
npm test            # 1172 tests in 122 files (1166 pass, 2 skipped, +4 guardrails)
npm run build       # production build to dist/

# Rust hub
cd frontend/src-tauri && cargo test   # 13 tests

# Backend
env -u PORT PYTHONPATH=. python -m pytest backend/tests -q
python -m ruff check backend/app
PYTHONPATH=. python -m mypy backend/app
```

CI (`.github/workflows/ci.yml`, on PRs to `main`) runs jobs **Frontend
checks** (Install dependencies → Typecheck → Test → Build) and **Backend
checks** (Lint (Ruff) → Typecheck (Mypy) → Test), consolidated by the
**Required quality gate** job. `.github/workflows/deploy.yml` (pushes to
`main`) re-runs backend quality, frontend quality + build + visual QA, and
only then deploys to GitHub Pages. `.github/workflows/visual-qa.yml`
(Playwright, desktop/tablet/mobile) runs on PRs and manually; it is not a
required gate. The visual QA can also be run locally:

```bash
cd frontend
npm run build
npm run preview:qa   # 127.0.0.1:4173, one terminal
QA_URL=http://localhost:4173 npm run qa:visual   # another terminal
```

`npm run qa:embeddings` is an opt-in local smoke test (real model download,
never part of CI).

## 16. Git hygiene

- Never commit agent logs, plans or working diaries: `.gitignore` covers
  `.agents/`, `.omg/`, `.opencode/`, `PLAN.md`, `HANDOFF.md` and
  `docs/PROGRESS.md` (internal documents live only in local copies; GitHub
  shows the public face — README, ABOUT, product docs).
  Enforcement: `.gitignore` itself (`git check-ignore` confirms a rule
  bites); the rest is **discipline only**.
- One task, one `feat` branch, one PR. Merging and deleting the branch are
  decided case by case with the project owner, even when CI is green.
  Enforcement: **discipline only** (workflow agreement).

## 17. Pitfalls that cost real debugging time

1. **Chunk boundaries are offsets, not absolute positions.**
   `splitAtBoundary` measures candidate cuts inside the window that starts
   at the chunk's `cursor`; comparing absolute indices collapsed long notes
   into hundreds of degenerate fragments.
   Enforcement: `frontend/tests/semantic_corpus_manifest.test.ts` and
   `frontend/tests/p2-bounded-retrieval.test.ts`.
2. **Lexical ranking needs both halves.** `tokenizeQuery` decides what is a
   candidate (closed-class Spanish function words are filtered out);
   `computeLexicalIdf` (BM25 IDF over the retrieval's own documents)
   decides how much each surviving term weighs. Removing either half
   reopens the noise: a rare grammatical word outranks real content.
   Enforcement: `frontend/tests/rag-lexical-idf.test.ts`.
3. **vis-network stays on the `esnext` build.** `KnowledgeGraph.tsx`
   imports `vis-network/esnext` and `vis-data/esnext` on purpose: the
   `peer`/`umd` builds bundle a core-js `Set` without `Symbol.iterator`,
   which breaks `new Network()`. Do not "tidy" these imports back.
   Enforcement: **discipline only**.
4. **SQLite WASM filename.** sql.js expects `sql-wasm-browser.wasm`; the
   project deploys `sql-wasm.wasm` (identical binary) and `locateFile`
   normalises the name against `document.baseURI`.
   Enforcement: `frontend/tests/sqlite_wasm_url.test.ts`.
5. **Node.js imports in the bridge.** `node:fs`/`node:path` in
   `sqliteBridge.ts` serve the test environment only, guarded by
   `typeof window === 'undefined'`. Enforcement: the frontend suite runs
   under Node while the build targets the browser; both are in CI
   (`.github/workflows/ci.yml`, Frontend checks).
