<div align="center">
  <img src="frontend/public/favicon.svg" alt="CrossedArts logo" height="96" />
</div>

# CrossedArts - Learning Operating System

[![Deploy to GitHub Pages](https://github.com/marodriguezd/CrossedArts/actions/workflows/deploy.yml/badge.svg)](https://github.com/marodriguezd/CrossedArts/actions/workflows/deploy.yml)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)

**Live application:** [https://marodriguezd.github.io/CrossedArts/](https://marodriguezd.github.io/CrossedArts/)

English · [Español](README_ES.md) · [Deutsch](README_DE.md) · [Français](README_FR.md) · [Italiano](README_IT.md) · [中文](README_ZH.md)

---

## Screenshots

![Dashboard](docs/screenshots/dashboard.png)

![Today / Focus view](docs/screenshots/today-focus.png)

![Knowledge graph](docs/screenshots/knowledge-graph.png)

![Mountain view](docs/screenshots/mountain.png)

![Practice workspace](docs/screenshots/practice-workspace.png)

## What It Is

CrossedArts is a personal, **local-first visual learning and knowledge platform**. It runs in the browser, as a desktop app and on mobile, always against a local SQLite database with no required backend server. It brings courses, books, imported documents, notes, concepts and the work you produce into one environment.

Everything is organised the way a learner actually studies: a **Dashboard** gallery of what you are learning, a **knowledge graph** of how those pieces relate, a **mountain** progress view of a learning context, and **practice work** that records what you produced. It is deliberately **domain-neutral**: it works the same for mathematics, music, programming or art.

The application is designed for learners who want full ownership of their study data without depending on cloud services or subscriptions.

## Quick Start

### Prerequisites

- Node.js 24 or higher
- Chrome, Edge, or Brave browser

### Installation & Development

```bash
git clone https://github.com/marodriguezd/CrossedArts.git
cd CrossedArts/frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

### Testing

```bash
cd frontend
npm test
```

The test suite covers SQLite initialization, the SM-2 algorithm, study sessions, knowledge graph (including structural analytics), RAG and citation provenance, document ingestion, AI providers, learning-artifact projection, mountain scoping, course-package conflicts, learning goals, analytics, focus planning, the practice workspace, WCAG theme contrast and disabled-state legibility.

#### Visual & responsive QA (mandatory for deployment, optional locally)

The render layer is verified programmatically with Playwright against the production build: three viewports (desktop 1280×800, tablet 834×1112, mobile 390×844), checking horizontal overflow, console errors, expected headings per view, the command palette, the theme toggle and the practice workspace:

```bash
cd frontend
npx playwright install chromium   # once
npm run build
npm run preview:qa &             # serves the build on 127.0.0.1:4173
QA_URL=http://127.0.0.1:4173 npm run qa:visual
```

Screenshots are written to `/tmp/crossedarts-qa` (never committed). The runner exits non-zero if any objective check fails.

Running this suite on your machine is optional. `npm test` covers the functional behaviour. **Passing it is not optional**: it runs against the exact production build that is published, and the `Deploy to Pages` job declares `needs: [build-frontend, validate-backend]`, so a failing Visual QA check blocks the deployment to GitHub Pages. It also runs on every pull request against `main` and manually via `workflow_dispatch`.

> [!WARNING]
> Use `npm run preview:qa` rather than `npm run preview -- --port …`: npm does not forward trailing arguments to Vite, so the port and `--strictPort` flags would be silently dropped.

### Build

```bash
cd frontend
npm run build
```

Production assets are generated in `frontend/dist/`.

### Desktop and mobile apps

Pre-release builds for Windows, macOS and Linux, plus an Android APK, are published on the [Releases](https://github.com/marodriguezd/CrossedArts/releases) page. The desktop app can also host a hub on your local network (port 18731): a phone or tablet pairs with it by scanning a QR code or entering a six-digit code, and then reads and writes the same database. The mobile app also works on its own, with its own local database. The hub contract lives in `docs/tauri-hub.md`.

### Install the web app (PWA)

The web client also installs as an app (a PWA), with no app store and no Apple account — this is the route on iPhone and iPad, and it works on Android too. Open the web app in the browser — the published site, or, on iPhone/iPad, your desktop hub's address — and:

- **Android (Chrome or Brave):** accept the install prompt, or use the browser menu → "Install app".
- **iPhone/iPad (Safari or Brave):** Share → "Add to Home Screen", with "Open as Web App" turned on. There is no automatic prompt: it is a one-time manual gesture.

Two honest notes:

- Pair with the hub **inside** the installed app. Its storage is separate from the browser's, so a pairing done in a browser tab does not carry over to the home-screen icon.
- The installed app keeps its data in its own store: clearing the browser cache does not remove it; deleting the icon does.

## Capabilities

- Dashboard gallery: A curated, visual entry point to your learning: courses, books, imported documents and practice work, grouped by purpose (continue learning, imported resources, practice work)
- Today / Focus: A single, deterministic answer to "what should I do now?": the next lesson, due reviews, pending practice work, unmet goals and recently studied resources, each with the reason it is listed
- Courses & Lessons: Hierarchical course structure with modules, lessons, and editable Markdown content
- Books & Resources: Library catalog with reading progress, imported documents (PDF, EPUB, TXT, MD), and resource organization
- Study Sessions: Unified flashcard review (SM-2), practice questions, and mixed modes with local progress tracking
- Practice Work: Exercises, projects, essays, drawings or code that you produce, linked to the resource, lesson or concept it demonstrates, in any discipline. Each item opens a **practice workspace** with Markdown content, a persisted checklist, a self-rating and the context it belongs to
- Learning Goals: Explicit, user-defined goals (course, book, practice, habit) with target dates; goal progress is derived from measured progress only, never invented
- Analytics: Daily study series, accuracy, per-resource activity, range comparison (7/30/90 days/all) and streak, computed from real study sessions and reviews
- Knowledge Graph: Interactive 2D visualization of courses, books, modules, lessons, notes, concepts, practice work and their relationships, plus **structural analytics** (degree, components, weakly connected and recently touched nodes) that describe topology and never rank importance
- Mountain progress: A journey indicator, global or scoped to a course, using real measured progress and real course modules as milestones
- Course packages: Export the *educational material* of a resource (syllabus and proposed work, never your progress or notes) as a portable JSON package to share and import additively
- Local Media: Video and audio playback from local folders via the File System Access API
- Local Search: Deterministic SQL-based search across all content, plus a global command palette (Ctrl+K)
- Document Ingestion: In-browser parsing of PDF, EPUB, TXT, and MD files with SHA-256 deduplication
- AI Providers: Local on-device inference (WebLLM/WebGPU), heuristic demo mode, Ollama, OpenAI or the Gemini API. Answers carry **source citations** back to the exact resource, lesson or note they were grounded in, plus the provider and model that produced them
- Backup & Export: Binary SQLite export/import and JSON backup with schema validation
- PWA: Offline-capable app shell with service worker caching

## Local-First Model

CrossedArts uses a dual-storage architecture:

- **SQLite WASM** (`sql.js`): The canonical relational database running in the browser. Stores all learning data: courses, lessons, notes, flashcards, concepts, sessions, and resources.
- **IndexedDB**: Persistence layer that survives browser restarts. The SQLite database is serialized to IndexedDB on every mutation.

**What works without a backend:**
- All learning activities (courses, lessons, notes, flashcards, study sessions)
- Local media playback
- Document ingestion and search
- Knowledge graph visualization
- Backup and restore

**What requires network access:**
- Initial download of local AI models (WebLLM weights, embedding model)
- OpenAI and Gemini API calls (opt-in)
- Ollama connection (opt-in, local server)

## AI & Search

CrossedArts supports five AI provider modes:

| Mode | Description | Network Required |
|------|-------------|-----------------|
| **Local (WebLLM)** | On-device inference via WebGPU. Models: Qwen3 1.7B (default), Llama 3.2 1B, SmolLM2 1.7B, Qwen3 0.6B | First download only |
| **Demo** | Heuristic responses based on local content. No AI model loaded | No |
| **Ollama** | Connects to a local Ollama server at `http://localhost:11434` | Local network |
| **OpenAI** | Uses OpenAI API with in-memory key storage | Yes |
| **Gemini** | Google Gemini API with your own API key (default model: Gemini 3.5 Flash-Lite). In the published web build, requests route through the project's Cloudflare proxy | Yes |

**Embeddings & RAG:**
- Local embeddings via Transformers.js with `onnx-community/embeddinggemma-300m-ONNX` (768 native dimensions, stored as 256d via Matryoshka Representation Learning)
- Hybrid retrieval combining lexical search and semantic embeddings
- Vectors cached in IndexedDB with SHA-256 content hashing and pipeline versioning (`v2.1-substantive-anchors`)
- All embedding computation happens on-device; the browser integration uses the verified ONNX EmbeddingGemma 300M export and currently prefers WASM for correctness

## Progress Semantics

CrossedArts tracks several different things that are all called "progress". They are never mixed silently: measured progress (completed lessons, pages read) is shown as a percentage; coarse status (`not started` / `in progress` / `completed`) is shown as a status and never as an invented percentage. Practice completion, concept mastery and study activity are separate concepts with their own meaning.

## Limitations

- Not a full LMS: CrossedArts has no classes, enrolment, grading, teacher accounts or remote classroom. Course packages are portable *educational material*, not a management system.
- Browser support: Chrome, Edge, or Brave required for local media features (File System Access API). Other browsers can use all non-media features.
- Local AI hardware: WebGPU-capable GPU recommended for local LLM inference. CPU fallback is available but slower.
- First download: Initial use of local AI requires downloading model weights; the embedding model is fetched on demand and cached by the browser.
- Media backup: Local media files are not included in SQLite backups. Only the database is backed up; media must be re-linked after restore.
- No cloud sync: There is no cloud synchronization. Multi-device use works through the local Tauri hub on your own network, or by manual export/import.
- Single-user: No multi-user support or authentication.

## Architecture

CrossedArts is a monorepo with two independent components:

- **`frontend/`**: React 19 + TypeScript + Vite single-page application. Deploys to GitHub Pages.
- **`backend/`**: Optional Python FastAPI server for batch ingestion and advanced analysis.

The frontend is fully functional without the backend. The backend provides additional services for heavy processing workflows.

> **The backend is a parallel store, not a sync target.** It keeps its own
> SQLite database (`<data_dir>/crossedarts.db`) with its own copies of courses,
> notes, sessions, quizzes and the rest, and the browser never reads it (nor
> does the frontend call the backend at all). The two copies can diverge:
> there is no synchronization, and none is planned.
> The browser stays the single source of truth for learning state. See the product decision in
> `docs/ARCHITECTURE.md` §1.7.

## Backend Companion

The optional Python backend provides:

- Batch document ingestion (PDF, EPUB)
- Metadata extraction and thumbnail generation
- Sentence Transformers embeddings
- LangChain LLM workflows

Setup:

```bash
uv sync --project backend
PYTHONPATH=. uv run --project backend alembic -c backend/alembic.ini upgrade head
PYTHONPATH=. uv run --project backend python -m backend.app.main
```

The API server runs at `http://127.0.0.1:8080` with interactive documentation at `/docs`.

### Network exposure is opt-in

> [!CAUTION]
> The API binds to `127.0.0.1` by default, and starting it on a non-loopback
> interface (e.g. `HOST=0.0.0.0`) is **refused** unless you explicitly set
> `ALLOW_NETWORK_ACCESS=true`. In that network mode the API is **authenticated**:
> every `/api/*` route except `/api/health` requires
> `Authorization: Bearer <API_TOKEN>`, where `API_TOKEN` is a secret of at least
> 16 characters (the server refuses to start in network mode without one), and
> requests are throttled per client (`NETWORK_RATE_LIMIT_PER_MINUTE`, 60/min by
> default). Only those routes are protected: the static shell (`/`, `/assets/*`,
> `/static/*`, `manifest.json`, `sw.js`), `/docs` and `/openapi.json` stay public because they
> carry no user data and a browser cannot attach an `Authorization` header to a
> navigation. Even so, restrict the port with a firewall or a reverse proxy if
> you expose it. When using Ollama, set `OLLAMA_ORIGINS` to your exact origin
> (e.g. `http://localhost:5173`) rather than `"*"`.

## Data Backup

Inside the Settings view:

- Export SQLite: Download a standard `.sqlite` database file
- Import SQLite: Restore from a previous `.sqlite` backup
- Export JSON: Generate a structured dump of all tables
- Import JSON: Restore from a JSON backup (validated before any changes)

## Third-Party Notices

Third-party dependencies retain their respective licenses:
- `onnx-community/embeddinggemma-300m-ONNX`: Gemma Terms of Use
- `Xenova/multilingual-e5-small`: MIT
- WebLLM (`@mlc-ai/web-llm`): Apache-2.0
- Transformers.js (`@huggingface/transformers`): Apache-2.0
- SQLite WASM (`sql.js`): MIT

## License

Copyright (C) 2026 Miguel Ángel Rodríguez Dalí (@marodriguezd)

CrossedArts is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, version 3 of the License. See [LICENSE](LICENSE) for the full text.
