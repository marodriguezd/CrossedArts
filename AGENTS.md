# CrossedArts — Engineering Guide

One command verifies everything, locally and in CI:

```bash
cd frontend && npm run gauntlet
```

It runs the steps below in order and stops at the first failure. CI
(`.github/workflows/ci.yml`, job **Frontend checks**) runs the same command
on every PR, then `npm run build`. Every rule a machine can enforce lives
in the gauntlet; this manual only maps each mechanism and lists what
remains **discipline only**. Product documentation lives in
`docs/ARCHITECTURE.md`, `docs/tauri-hub.md` and
`docs/capacitor-mobile.md`; this file is not a history log.

## The project's skill set

The set under `skills/` is part of this project, not an external
extra (provenance and pins in `skills/PROVENANCE.md`). It applies
as ongoing practice:

- **UI and styles**: `shadcn`, `tailwindcss` and `react` — all
  three checked against the house system: the indigo/iris identity
  and the semantic tokens in `src/index.css`. Where a skill
  disagrees with this repo's identity or invariants, the repo
  wins.
- **Web tests and build**: `vitest` and `vite`.
- **Shells**: `tauri` and `capacitor-expert`.
- **Rust (desktop hub)**: `rust-async-patterns` — the Tokio/axum
  side of `frontend/src-tauri`.
- **Python backend**: `uv-package-manager`.
- **TypeScript core**: `typescript-advanced-types`.
- **Accessibility**: `wcag-audit-patterns`.

The set is updated by re-vendoring from upstream and bumping the
pin in `skills/PROVENANCE.md`; a vendored skill is never edited
in place. Local adaptations belong in this AGENTS.md or in a
project-owned skill under a different name.

## Prototypes (@preview)

Interface prototypes are real renders of this codebase, never
pictures: Storybook is the prototype surface of the web app.
`cd frontend && npm run storybook` opens the catalog;
`npm run build-storybook` emits the static catalog to
`storybook-static/` (git-ignored). Every app screen has a story
under `Pantallas/` — the real `App`, booted by the harness in
`src/stories/harness.ts` (active locale loaded, web-adapter
database opened and seeded with the demo preset when empty) and
pointed at the view through the app's own URL-hash routing — and
the component catalog lives under `Componentes/`. The theme
toolbar drives the app's own `data-theme` mechanism, and the
catalog language is the persisted app language (Spanish on a
fresh profile). Present prototype options from these renders.

Adoption record (fleet dependency policy): Storybook 11.0.7
(`storybook` and `@storybook/react-vite`, both MIT) was added on
2026-12-21 as devDependencies only. The install added 79 packages
and changed no existing version; every added package@version was
checked against the OSV advisory database and none has a known
vulnerability. (The `npm audit` endpoint is unreachable from the
maintainer VM — the registry proxy refuses the audit POST — so
the OSV check stands as the recorded equivalent.)

Adoption record (fleet dependency policy): cmdk 1.1.1 (MIT) was
added on 2026-12-23 as a runtime dependency for the command
palette: `src/components/ui/command.tsx` is the catalog
composition over it, and `src/components/common/CommandPalette.ts`
composes the same cmdk primitives inside a Radix Dialog (the
`ui/drawer.ts` pattern — a `.ts` module the test runner can
import). The install added exactly 1 package and changed no
existing version (its `@radix-ui/*` dependencies were already in
the tree); the added package@version was checked against the OSV
advisory database and has no known vulnerability (same `npm audit`
caveat as the Storybook record above).

## The gauntlet

| # | Step | Mechanism | Enforces |
|---|------|-----------|----------|
| 1 | format | Prettier + ratchet (`scripts/check-format.mjs`; baseline `scripts/format-baseline.json`) | New files are born formatted; the legacy debt list only shrinks |
| 2 | lint | oxlint `--deny-warnings` (`.oxlintrc.json`) | Correctness rules for TS/TSX, incl. `react-hooks/rules-of-hooks` |
| 3 | typecheck | `tsc --noEmit` (tsconfig `strict: true`) | Type safety |
| 4 | test | `node --test tests/*.test.ts` — 1195 tests (1195 pass) | Every contract in the map below |
| 5 | versions | `scripts/check-versions.mjs` | One version and one identity in all their homes |
| 6 | rustfmt | `cargo fmt --check` (`frontend/src-tauri/`) | Rust formatting |
| 7 | clippy | `cargo clippy -- -D warnings` | Rust lints |
| 8 | rusttest | `cargo test` — 13 tests | Hub/store contracts (Rust) |

Run a subset with `npm run gauntlet -- lint test`; each frontend step is
also an npm script of its own (`format:check`, `lint`, `typecheck`,
`test`, `check:versions`). The backend has its own CI job (**Backend
checks**) and is uv-only: dependencies are declared in
`backend/pyproject.toml`, pinned in `backend/uv.lock` and installed
with `uv sync --locked --project backend --python 3.14.11`; the checks
run as `uv run --project backend ruff check backend/app`,
`PYTHONPATH=. uv run --project backend mypy backend/app` and
`env -u PORT PYTHONPATH=. uv run --project backend pytest
backend/tests -q` (the shell exports `PORT=0`, which the suite must
not inherit). A CI guardrail fails the job if a
`backend/requirements*` file reappears: pip does not come back.

Why oxlint and not ESLint: typescript-eslint supports TypeScript < 6.1
and this project is on TypeScript 7, so ESLint cannot parse this codebase
today; revisit when typescript-eslint supports TS 7. The lint calibration
is deliberate: off are `no-unused-vars` (mirrors tsconfig's
`noUnusedLocals`/`noUnusedParameters: false`), `no-control-regex`
(deliberate control-character handling in the text/markdown parsers),
`no-useless-escape` (its suggestion for `(\-{3,}|\*{3,}|_{3,})` in
`MarkdownViewer.tsx` is a syntax error — the escapes are load-bearing),
`react-hooks/exhaustive-deps` (12 effects rely on run-once semantics
against the DB bridge; changing their deps changes behaviour) and the
React Compiler rule family (`set-state-in-effect`, `refs`, `purity`,
`preserve-manual-memoization`, `no-did-update-set-state` — 40 hits in
code that predates the compiler; adopting it is its own refactor).
`tests/**` gets a narrower override for five fixture-only rules. The full
record is in `.oxlintrc.json` and the gauntlet PR.

Format debt: the inherited codebase is hand-formatted (signatures broken
by hand at inconsistent widths); no Prettier config reproduces it, and
the closest (`.prettierrc.json`: single quotes, no trailing commas,
printWidth 120) still differs on 293 files. That list is the baseline and
it only shrinks: format the files you touch with `npm run format` and
drop them from `scripts/format-baseline.json` in the same PR.

## What the mechanisms enforce (map)

- **Platform adapters and selector order** (Tauri → Capacitor → hub on
  port 18731 → web), adapter failure modes (a configured-but-unreachable
  hub never falls back silently; hub wins conflicts; destructive DB
  operations are host-only in hub mode): `platform_adapter.test.ts`,
  `platform_adapter_smoke.test.ts`, `platform_selector.test.ts`,
  `tauri_adapter.test.ts`, `capacitor_adapter.test.ts`,
  `hub_adapter.test.ts`, `hub_config.test.ts`, `hub_qr.test.ts`,
  `demo_data_lifecycle.test.ts`. The hub client's default fetch stays
  bound to the window — an unbound native `fetch` is rejected with
  «Illegal invocation» by real browsers — so the default path (no
  injected `fetchFn`) is exercised against a browser-strict global
  fetch: `hub_fetch_binding.test.ts`. Tauri invoke argument keys are the
  camelCase of the Rust parameter names (the runtime resolves them that
  way; a snake_case key means the command never runs):
  `tauri_invoke_args.test.ts`, cross-checked against
  `src-tauri/src/commands.rs`, and the contract fake in
  `tauri_adapter.test.ts` enforces the same lookup.
- **Platform confinement**: no environment probing outside
  `src/platform/`; the hub port agrees between the TS selector and
  `hub.rs`: `platform_confinement.test.ts`.
- **Version and identity**: package.json and package-lock.json,
  `tauri.conf.json`, `Cargo.toml` and `Cargo.lock`, `build.gradle`
  (versionName; versionCode = major*10000 + minor*100 + patch),
  `capacitor.config.ts` and the iOS bundle id all agree — version from
  package.json, identity `com.marodriguezd.crossedarts`: gauntlet step 5
  (`scripts/check-versions.mjs`).
- **Styles and presentation**: Tailwind v4, CSS-first — the design
  tokens live in `src/index.css` (`@theme inline` over the `--c-*`
  variables); there is no JS or PostCSS config. Components are shadcn
  on Radix in `src/components/ui/`, themed through that semantic layer,
  never factory greys. No Tailwind palette literals anywhere in `src/`;
  colours come from the semantic tokens; dark theme via
  `[data-theme="dark"]`, never a `.dark` class; no house class name may
  collide with a token-generated utility (`theme_contrast.test.ts`
  30.7): `palette_literal_guard.test.ts`, `theme_contrast.test.ts`,
  `minor_theme_color.test.ts`, `p2-standards-debt.test.ts`.
- **Rendered UI contracts**: behaviour, not source — the navigation
  drawer's focus trap, Escape and focus return, mounted in jsdom
  (`accessibility_hardening.test.ts` 36.6); the progress bars' ARIA
  value and visual fill from one clamped source (`resolveProgress`):
  the gallery bar (`dashboard_gallery.test.ts` 27.19/27.20) and the
  review session bar, which announces counts, not percents
  (`review_center_render.test.ts` 12.9.2, 12.9.11–12.9.13).
- **Navigation themes**: two appearance themes share every view —
  `legacy` (the sidebar + hamburger drawer; the default) and `new`
  (the fleet's canonical `FleetNavBar` on mobile, its vertical
  `FleetNavRail` on desktop) — switched in Settings → Appearance and
  persisted in localStorage (`hooks/useNavTheme.ts`, orthogonal to
  light/dark). `FleetNavBar` is a vendored copy of Zen's canonical
  module, never edited locally (SHA-256 pinned; it is themed only
  through the `--fleetnav-*` variables in `src/index.css`, bound to
  the house `--c-*` tokens in both themes; the file is exempt from
  local Prettier via `.prettierignore`, like every vendored file):
  `fleet_nav.test.ts`.
- **vis-network**: imported only as `vis-network/esnext` /
  `vis-data/esnext` (the peer/umd builds bundle a core-js `Set` without
  `Symbol.iterator` and break `new Network()`):
  `vis_network_esnext.test.ts`.
- **Database lifecycle**: single shared init promise, terminal states,
  multi-tab compare-and-swap persistence (`StaleWriteError`),
  `PRAGMA foreign_keys` re-asserted after persist/export/import:
  `initialization_lifecycle.test.ts`, `p0-persistence-queue.test.ts`,
  `multi_tab_cas.test.ts`, `multi_tab_coordination.test.ts`,
  `multi_tab_stale_recovery.test.ts`, `schema_and_ddl.test.ts`.
- **Schema and migrations**: `SCHEMA_SQL` ⇔ `getDatabaseTables()`
  exactly; idempotent migrations land on the fresh-install schema
  (columns, FKs with their `ON DELETE`, CHECKs, indexes):
  `schema_parity.test.ts`, `backup_table_contract.test.ts`,
  `backend/tests/test_migrations.py`.
- **Backup contract**: every registered table declares
  `id TEXT PRIMARY KEY` as its first column; a JSON import passes
  `validateJsonBackup()` before any `DELETE` and rolls back completely
  on failure; media files are never part of a backup and are re-linked
  after a restore: `backup_table_contract.test.ts`,
  `export_import_integrity.test.ts`, `import_atomicity.test.ts`,
  `merge_import.test.ts`, `media_relink_after_restore.test.ts`.
- **Domain contracts**: canonical study-session predicate
  (`SESSION_STUDY_PREDICATE` in `db/dao/sessionQueries.ts`:
  `status = 'completed' AND ended_at IS NOT NULL`); session scope
  (stored scope is history, effective scope derived on read, case table
  shared with the backend via `shared/session-scope-cases.json`); note
  title contract and its three mirrors; SM-2 floors (ease ≥ 1.30, grade
  < 3 resets); backend `DomainError` codes (an unclassified failure stays
  a 500); recent-activity honesty: `metrics_completed_sessions.test.ts`,
  `session_scope_contract.test.ts`, `session_scope_parity.test.ts`,
  `dao_crud_and_metrics.test.ts`, `sm2_spaced_repetition.test.ts`,
  `backend/tests/test_session_scope_parity.py`, `test_note_contract.py`,
  `test_note.py`, `test_note_error_contract.py`,
  `test_session_error_contract.py`, `test_progress_error_contract.py`,
  `test_recent_activity_contract.py`,
  `test_session_history_preservation.py`.
- **Demo data lifecycle**: presets record every created row in
  `demo_manifest`; demo content is badged; «Remove demo data» deletes
  exactly the manifest rows and pre-manifest databases are retro-marked
  on open/import; loading always confirms first (`hasAnyData` counts
  every data table); demo sessions are dated across the previous week;
  a fresh start is clean (no auto-seed): `demo_data_lifecycle.test.ts`,
  `demo_presets_and_clean_state.test.ts`.
- **i18n**: six locales (`en` source; `es`, `de`, `fr`, `it`, `zh`) at
  exact key parity, no blanks, no dropped placeholders; no UI copy in
  components, attributes included (per-file Spanish-literal ratchet):
  `i18n_locales.test.ts`, `i18n_literal_guard.test.ts`,
  `i18n_copy_migration.test.ts`.
- **Offline and protected assets**: core features need zero network; the
  local `frontend/public/sql-wasm.wasm` is never modified nor loaded from
  a CDN; `index.html` loads no external scripts or fonts; Vite `base`
  stays `'./'`: `offline_security_audit.test.ts`,
  `sqlite_wasm_url.test.ts`, `service_worker_cache.test.ts`. The CSP
  adopted with the shadcn migration is a single identical string in the
  web meta and in `tauri.conf.json` (`app.security.csp`), hash-pinned to
  the inline theme script: `csp_policy.test.ts`. Its only remote origin
  beyond the AI endpoints is `https://raw.githubusercontent.com`, in
  `connect-src` alone — WebLLM fetches its model-library WASM from
  there — and the same test (CSP.5) pins that it enters no other
  directive.
- **Desktop hub (Rust)**: DB at the fixed path
  `~/CrossedArts/crossedarts.sqlite` (atomic replace, WAL, at most 5
  rotating backups, header validation); hub serves on `0.0.0.0:18731`,
  LAN only, on demand; pairing is a 6-digit code and the hub stores only
  the token's SHA-256 (accepted limitation, documented in
  `docs/tauri-hub.md`: no expiry, not single-use); media routes stream
  with Range (206) and also accept the token as a query parameter
  (documented compromise, `docs/tauri-hub.md` §7): `cargo test` in
  `frontend/src-tauri/` (`store.rs`, `hub.rs`), `hub_qr.test.ts`,
  `hub_bundle_dist.test.ts` — the compiled frontend reaches the
  installed package only because `bundle.resources` in
  `tauri.conf.json` maps `../dist` to `dist` (`frontendDist` alone is
  embedded for the webview and never lands on disk; without the
  declaration the packaged hub 404s every web client), and the
  release workflow verifies `dist/index.html` inside the built
  artifacts per platform. Because tauri-build validates that the
  declared resource path exists, the gauntlet creates the empty
  `dist/` directory when it is missing — inside the step loop, only
  once the test step has already run, so the suite's build-artifact
  tests keep their skip-without-a-build semantics — and the cargo
  steps pass from a fresh clone; the real build fills the directory.
- **In-app updates**: updater configured in `tauri.conf.json`
  (`plugins.updater`, `bundle.createUpdaterArtifacts: true`); the state
  machine in `services/appUpdate.ts` over `platform/tauriUpdater.ts` is a
  no-op reporting `unsupported` outside Tauri: `app_update.test.ts`.
- **Backend isolation**: legacy DomestiK compatibility lives only in
  `backend/app/core/compatibility.py`; playback telemetry never completes
  a lesson nor moves course progress:
  `backend/tests/test_compatibility.py`,
  `test_media_progress_contract.py`.

## Pitfalls (one line each; enforcement in the map)

1. Chunk boundaries are offsets inside the chunk's window, not absolute
   positions (`semantic_corpus_manifest.test.ts`,
   `p2-bounded-retrieval.test.ts`).
2. Lexical ranking needs both halves: `tokenizeQuery` decides candidacy,
   `computeLexicalIdf` decides weight (`rag-lexical-idf.test.ts`).
3. Never re-add an anchor CHECK on `learning_session`: SQLite evaluates
   CHECKs on the internal UPDATE performed by `ON DELETE SET NULL`, so
   deleting a resource would fail and history would be lost
   (`schema_parity.test.ts`, `session_scope_contract.test.ts`,
   `schema_and_ddl.test.ts`).
4. sql.js expects `sql-wasm-browser.wasm`; the project deploys
   `sql-wasm.wasm` (identical binary) and `locateFile` normalises the
   name against `document.baseURI` (`sqlite_wasm_url.test.ts`).
5. `node:fs`/`node:path` in `sqliteBridge.ts` serve the test environment
   only, guarded by `typeof window === 'undefined'` — the suite runs
   under Node while the build targets the browser; both run in CI.

## Releases (workflow facts)

- A release PR bumps the version in all its homes (map above), adds the
  `CHANGELOG.md` section; gauntlet step 5 verifies the bump.
- Tagging `v*` runs `.github/workflows/tauri-release.yml`:
  `create-release` creates the pre-release once; the desktop matrix
  (Windows/macOS/Linux) builds the signed installers and `.sig` files
  with `includeUpdaterJson: false`; job `updater-json` composes
  `latest.json` from the signatures with
  `.github/scripts/compose-updater-json.py` (it fails loudly if a primary
  platform is missing) and uploads it with `gh release upload --clobber`;
  job `android` builds the signed APK (Node 24, JDK 21, Android SDK
  `platforms;android-37.0` from the canary channel).

## Discipline only

What no mechanism enforces today. Each item is a candidate for a future
guardrail, not for more prose.

1. **Source of truth.** The browser's SQLite is the single source of
   truth for learning state; the Python backend is an optional parallel
   store that never becomes the source of truth, and no synchronisation
   with the browser is planned (decision in `docs/ARCHITECTURE.md`
   §1.7).
2. **DDL single source.** `learning_session` and `practice_work` each
   have one DDL source — `buildLearningSessionTableSql(tableName)` and
   `buildPracticeWorkTableSql(tableName)` in `schema.ts`, used by both
   `SCHEMA_SQL` and the existing-database rebuild in `sqliteBridge.ts`.
   The convergence is enforced (`schema_parity.test.ts`); the
   single-source shape itself is not scanned.
3. **Media handles.** `FileSystemHandle`s and `blob:` URLs are never
   persisted to SQLite, and object URLs are revoked on lesson change or
   view exit.
4. **Dormant updater.** The updater endpoint reads the **latest**
   release, and GitHub excludes pre-releases from it: while every release
   is a pre-release (item 5), the in-app circuit is wired but dormant by
   design.
5. **Release policy.** Every release is published as a pre-release and
   stays one until it has been tested on real devices and promoted by
   decision; nothing becomes Latest automatically. Signing material
   lives only as GitHub secrets (`TAURI_SIGNING_PRIVATE_KEY`,
   `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
   `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) — never in the repo
   (`.gitignore` covers `*.key`, `*.pem`, `**/src-tauri/*.key`).
6. **Git hygiene.** Never commit agent logs, plans or working diaries:
   `.gitignore` covers `.agents/`, `.omg/`, `.opencode/`, `PLAN.md`,
   `HANDOFF.md` and `docs/PROGRESS.md` (internal documents live only in
   local copies). Beyond what `.gitignore` bites, this is discipline.
7. **Branch workflow.** One task, one `feat` branch, one PR. Merging and
   deleting the branch are decided case by case with the project owner,
   even when CI is green.

## Other verification

Visual QA (Playwright, desktop/tablet/mobile; on PRs and manually, not a
required gate): `npm run build`, then `npm run preview:qa`
(127.0.0.1:4173) in one terminal and
`QA_URL=http://localhost:4173 npm run qa:visual` in another.
`npm run qa:embeddings` is an opt-in local smoke test (real model
download, never part of CI).
