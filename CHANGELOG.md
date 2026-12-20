# Changelog

All notable changes to CrossedArts will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.3] - 2026-12-18

### Fixed
- **Hub Client Could Not Pair in Real Browsers**: The web client served by the desktop hub (fixed in 1.0.2) loaded, but pairing died on its first request and no hub call ever reached the desktop app. The hub adapter captured the browser's native `fetch` unbound — as `globalThis.fetch`, detached from `window` — and real browsers reject an unbound native `fetch` with "Illegal invocation", so the pairing request, the status check and every synchronisation call threw before any network traffic. In production the adapter is constructed without an injected `fetchFn`, so the broken default was the only path; the contract tests always injected a fake and never exercised it. The three capture sites (the pairing helper in `hubAdapter.ts`, the `HubAdapter` constructor and the status helper in `hubConfig.ts`) now share one default that delegates to `globalThis.fetch` at call time with the correct receiver, and a new guardrail test (`hub_fetch_binding.test.ts`) exercises that default path against a browser-strict global fetch.

## [1.0.2] - 2026-12-18

### Fixed
- **Desktop Hub Served No Web Interface**: In the packaged desktop app, the hub answered its API but returned 404 to every web client, so a phone or tablet opening the hub address — by QR code or by hand — got an error page instead of CrossedArts. The compiled frontend reaches the installed package only as files on disk, but `frontendDist` alone is embedded in the binary for the webview and never lands on disk; the hub's `resolve_dist_dir` therefore found no `dist/` directory to serve. `tauri.conf.json` now declares `bundle.resources` mapping `../dist` to `dist`, a guardrail test (`hub_bundle_dist.test.ts`) pins that declaration, and the release workflow verifies `dist/index.html` inside the built artifacts on every platform before the updater manifest is composed.

## [1.0.1] - 2026-12-18

### Fixed
- **Desktop App Could Not Start**: The Tauri desktop app failed on first launch with "The local database schema is not valid", before ever creating its database. The frontend passed its native command arguments with snake_case keys (`schema_sql`, `data_b64`), but Tauri v2 resolves invoke arguments by their camelCase names, so `db_init` never ran — and the same defect would have broken every save (`db_import`) and file export (`fs_write_file`) after startup. The keys are now `schemaSql` and `dataB64`, and a new guardrail test (`tauri_invoke_args.test.ts`) cross-checks every invoke call site in the frontend against the parameter contract parsed from `src-tauri/src/commands.rs`, so a mismatched key fails the suite instead of the first launch.

## [1.0.0] - 2026-12-18

### Added
- **New App Icon**: The CrossedArts icon — an open book in cream with the iris X over the spine, on indigo — now ships on every platform: favicon and PWA icons on the web, the full Tauri desktop set, Android adaptive and monochrome icons, and the iOS app icon, all generated from hand-drawn SVG masters by `scripts/generate-icons.mjs`.

### Changed
- **Interface Rebuilt on shadcn and Radix**: Every view with a real correspondence now runs on shadcn components over Radix primitives, themed through the house semantic tokens: Library and the course/resource detail pages, Dashboard, Today, Goals, Analytics, the review centre, study sessions and the practice panel, Notes, the knowledge graph, the lesson workspace, Settings, the AI drawer and the hub surfaces. Behaviour, wording and data are unchanged. The hand-rolled `ModalShell` and `ProgressBar` are retired, and dialogs, the navigation drawer, selects and form controls gained Radix focus trapping and focus return.
- **Tailwind CSS v4, CSS-First**: The design tokens live in `@theme` in `src/index.css` with their values unchanged; the v3 JavaScript config and the PostCSS setup are gone.
- **Latest Stable Stack**: Vite 8.4, React 19.3, TypeScript 7, Capacitor 9.2, sql.js 1.17 (JavaScript glue and the vendored WebAssembly binary upgraded together), pdfjs-dist 6.5 and oxlint 1.98, in the frontend and in every workflow.

### Fixed
- **Secondary Text Restored**: A token collision introduced with the new foundation made Tailwind resolve the house size class `text-secondary` as a colour, so navigation labels, the study timer and several buttons rendered oversized in a pale tint. The unused colour token is removed, the size intent renders as designed, and a guardrail test now fails if a house class name ever collides with a token-generated utility again.
- **Progress Bars Announce Their Value**: The shared catalog `Progress` component did not forward its value to the Radix root, so every migrated bar reported itself as indeterminate to assistive technology. It forwards the value now, and the review session bar announces its counts ("Item N of M") through `aria-valuetext` instead of a percentage.
- **Graph Dialog Focus Return**: Closing the knowledge graph's connection dialog left focus on the document body; focus now returns to the control that opened it.

### Security
- **Content Security Policy Adopted**: One minimal CSP, identical in the web build's meta tag and in the Tauri configuration, justified directive by directive and pinned by tests. Its only remote origin beyond the AI provider endpoints is `https://raw.githubusercontent.com`, in `connect-src` alone, where WebLLM fetches its model-library WebAssembly.

## [0.9.3] - 2026-12-11

### Added
- **Demo Data Lifecycle**: Demo preset content is now tracked in a demo manifest and visibly badged as "Demo" on resource cards in the Library and Dashboard, so sample data is never mistaken for your own.
- **Selective Demo Removal**: A "Remove demo data" action deletes only the rows a demo preset created, in a foreign-key-safe order, leaving user data untouched; databases that already contained demo data are retro-marked by matching the preset contents on open and on import.
- **AI Tutor Demo Fallback**: When the tutor is set to Gemini without an API key or proxy, the AI drawer offers a dismissible one-click switch to the built-in demo provider instead of failing silently.

### Changed
- **Demo Loading Always Confirms**: Loading a demo preset now always asks for confirmation first — the existing-data check counts every data table, so notes-only or cards-only workspaces can no longer be replaced without warning.

### Fixed
- **Demo Session Dates**: Demo study sessions are now dated across the previous week instead of today, so sample data no longer fabricates today's activity or streaks.

### Security
- **Hub Host-Only Destructive Operations**: In hub mode, paired clients can no longer load demo presets or reset the database on the host PC; those destructive operations are restricted to the host.

### Maintenance
- **Node 24 Requirement**: The frontend now requires Node >= 24 (`engines`), and the CI, Pages deploy and visual QA workflows all run on Node 24, matching the Capacitor CLI requirement that previously broke the Android release build.
- **Public Documentation Cleanup**: `docs/PROGRESS.md` (progress semantics spec) moved to a local-only internal document and is git-ignored; AGENTS.md, ABOUT.md and the READMEs were brought up to date, including the synchronization limitation — no cloud sync; multi-device works through the local Tauri hub or manual export/import.

## [1.0.1] - 2026-10-07 (legacy numbering)

> The two entries below date from October 2026, before the 0.9.x line:
> they were numbered 1.0.0 and 1.0.1 at the time, under a numbering the
> project later restarted. The current 1.0 series (December 2026) is at
> the top of this file; these entries are kept, marked as legacy, for
> historical accuracy.

### Security
- **Service Worker Cache Boundaries**: Hardened `sw.js` to strictly exclude dynamic backend routes (`/api/`, `/api/v1/`, `/docs`, `/openapi.json`, `/static/`, `/media/`, `/stream/`, `/content/`), Range streaming, and authenticated requests from Cache Storage, preventing stale API data in same-origin self-hosted deployments.
- **Dependency Security Updates**: Patched build tooling vulnerabilities (Rollup 4.64.1 path traversal GHSA-mw96-cpmx-2vgc, Playwright 1.63.0 SSL certificate validation GHSA-7mvr-c777-76hp, Vite 5.4.21 dev origin check, python-multipart 0.0.20 multipart DoS CVE-2024-53981).
- **Upload Resource Bounds & Cleanup**: Enforced explicit size limits (20 MB for cover images, 2 GB per file, 10 GB batch aggregate) with early stream validation and deterministic temporary directory cleanup on failed uploads.

### Fixed
- **Deployment Quality Gate Consistency**: Updated `.github/workflows/deploy.yml` so production deployments on `main` strictly gate on Ruff linting, Mypy typechecking, Pytest test suite, and frontend quality gates.
- **Cryptographic Fingerprint Equivalence**: Implemented pure TypeScript FIPS 180-4 SHA-256 fallback in `computeBinarySha256` to guarantee identical cryptographic digests across WebCrypto and fallback environments, separating non-cryptographic fast hashing into an explicit utility.
- **Browser Memory Protection**: Introduced explicit 100 MB limits for in-browser PDF/EPUB extraction with clear user-facing error reporting (`file-too-large`).

### Maintenance
- **Backend Dependency Lock Refresh**: Pinned LangChain 0.3.20 ecosystem packages and python-multipart in `backend/requirements.lock`.
- **Semantic Search Bounds**: Clarified and documented the personal-scale 3000-record scan limit (`SEMANTIC_SCAN_LIMIT`) with diagnostic logging and documentation.

## [1.0.0] - 2026-10-07 (legacy numbering)

### Added
- **Local Document Ingestion**: Robust client-side PDF parsing using `pdfjs-dist` worker and EPUB parsing with `fflate` container/manifest/spine traversal, text normalization, and SHA-256 deduplication.
- **On-Device Embeddings & Vector Cache**: Client-side Transformers.js runtime using `onnx-community/embeddinggemma-300m-ONNX` (Matryoshka 256d) with IndexedDB caching and concurrency-safe queue scheduling.
- **Deep Linking & Navigation**: URL hash routing support (`#tab=focus`, `#tab=course_detail`, `#tab=resource_detail`, `#tab=notes`) enabling direct linkability and bookmarking without breaking SPA containment.
- **Practice Work as Knowledge Source**: Practice artifacts now participate as first-class nodes in the knowledge graph, relational links, and RAG context.
- **Automated Quality Gates & CI**: Comprehensive GitHub Actions workflows for frontend test fleet, typechecking, production builds, backend testing, pinned Ruff linting, Mypy typing, and Playwright responsive visual QA.
- **Reproducible Dependency Lockfile**: Deterministic backend dependencies via `backend/requirements.lock` including pinned FastAPI, Starlette with HTTP 206 Range streaming support, Ruff, and Mypy.
- **Legacy Namespace Isolation**: Full backward compatibility translation layer strictly isolated in `backend/app/core/compatibility.py`.

### Changed
- **Relational Integrity & Safety**: `PracticeWork` records are safely preserved with unlinked parent foreign keys upon resource or lesson deletion instead of cascading data loss.
- **RAG & Citation Provenance**: Grounded AI responses and study generators now attach verified source citations (resource, lesson, note, provider, and model).
- **Backend Network Exposure Hardening**: Configured local host defaults and strict CORS origin verification to prevent unauthorized localhost access.
- **Media Streaming**: MIME detection and HTTP 206 Range request handling for video and audio playback.

### Fixed
- Fixed mobile drawer focus restoration and keyboard trapping on overlay dialogs.
- Fixed WCAG AA color contrast ratios across light (cream) and dark (charcoal) semantic theme tokens.
- Fixed Starlette Range request compatibility in backend media streaming.
- Fixed N+1 queries in backend activity and session summarization endpoints.
