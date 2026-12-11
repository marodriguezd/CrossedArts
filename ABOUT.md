# About CrossedArts

CrossedArts is a local-first learning application: a personal library of
courses, books, documents and notes, with spaced repetition, study sessions,
a knowledge graph and an on-device AI tutor. It is built for one learner who
wants to own their study data outright — no account, no subscription, no
server that has to exist for the app to work.

Current version: **0.9.3** (published as a pre-release).

## Where it runs

The same web application runs on three surfaces:

- **Browser** — served as static files from GitHub Pages; this is the
  reference surface and it is fully functional on its own.
- **Desktop (Tauri)** — the same app in a native shell for Windows, macOS
  and Linux, with signed installers and an in-app updater. The desktop app
  can also act as a **hub**: it serves the app and its database over the
  home LAN (port 18731), so a phone or a tablet on the same network can
  pair with a 6-digit code (or a QR scan) and study against the PC's data,
  including streaming the PC's media files.
- **Mobile (Capacitor)** — the same app in an Android/iOS shell. It works
  standalone with its own local database, or connected to a desktop hub;
  a configured hub is never silently replaced by the local copy when it is
  unreachable.

## Why local-first

All learning data lives on the user's device. The canonical database is
SQLite compiled to WebAssembly, persisted to IndexedDB in the browser (and
mirrored to a file by the desktop shell). This means:

- No account creation or authentication required.
- No data leaves the device unless the user explicitly chooses an external
  AI provider.
- Full data ownership: the whole library exports to a standard SQLite file
  or a JSON backup, and imports back, at any time.
- No vendor lock-in or subscription dependency.

The trade-off is that there is no cloud behind it. Multi-device use is
deliberate and local: run the desktop hub on your own network, or move a
backup by hand.

## Study model

CrossedArts uses the SuperMemo-2 (SM-2) algorithm for spaced repetition:

- **Grade scale:** 0–5 (0 = complete blackout, 5 = perfect recall).
- **Ease factor:** starts at 2.5, never below 1.30, adjusted by recall
  quality.
- **Intervals:** failed reviews (grade < 3) reset to 1 day; successful ones
  grow exponentially.
- **Sessions:** study time is counted only from completed sessions with an
  end stamp; cancelled or unfinished sessions are history, not study time.

The algorithm is deterministic. There are no recommendation scores and no
adaptive learning paths.

## Learning model

CrossedArts models learning as a small, explicit chain:

```
LEARNING CONTENT  →  RELATIONSHIPS  →  PROGRESS  →  PRACTICE / EVIDENCE  →  OPTIONAL SHARING
```

- **Content** is a course, a book, an imported document, a note or a
  concept.
- **Relationships** are stored as real edges (foreign keys and explicit
  `knowledge_connection` rows) and shown in the knowledge graph.
- **Progress** is measured where the data supports it (lessons completed,
  pages read) and shown as a status where it does not. The two are never
  mixed silently.
- **Practice work** is what the learner produces (exercise, project, essay,
  drawing, code). It is evidence linked to the resource, lesson or concept
  it demonstrates.
- **Sharing** is the course package: portable *educational material*
  (syllabus plus proposed practice work), transferred teacher → student. It
  never carries personal study state — no progress, notes or sessions.

Demo content follows the same honesty rule: sample data loaded from a demo
preset is tracked, visibly badged as demo, and can be removed on its own
without touching the user's own data.

## AI boundaries

The tutor answers from the learner's own material (retrieval over the local
library, with citations) and can generate flashcards and practice questions
from it. Providers, in order of privacy:

- **Demo:** no network calls, heuristic responses only — always available.
- **WebLLM:** fully local inference after a one-time model download.
- **Ollama:** the user's own machine or local network only.
- **Gemini / OpenAI:** external APIs; they require the user's own key and
  send the retrieved context to that provider. Keys are kept in memory by
  default and persisted only with explicit opt-in.

Local AI cannot access knowledge beyond the local library, cannot guarantee
factual accuracy (the system validates answers against the retrieved
sources and shows citations), and needs network access once to download
its models.

## Media trade-offs

Local media is played from the user's own files — through the File System
Access API in the browser, from a fixed folder in the mobile shell, or
streamed from the desktop hub — never copied into the database.

- **Advantage:** large video libraries cost no storage duplication.
- **Limitation:** the browser media features need a Chromium-based
  browser; other browsers keep every non-media feature.
- **Backup boundary:** media files are not included in SQLite backups.
  After restoring on a new device, the media folder is re-linked.

## The optional backend

The repository also contains a Python (FastAPI) backend for batch work
that is impractical in a browser: bulk ingestion, PDF/EPUB extraction,
transcripts, server-side embeddings. It keeps its own database, is not
required for daily use, and is not a sync target: the browser remains the
single source of truth for learning state.

## Non-goals

CrossedArts is explicitly **not**:

- A cloud-sync platform (no automatic multi-device synchronisation;
  multi-device works through the local Tauri hub or manual export/import).
- A collaborative tool (single user; no shared workspaces, no accounts).
- A separate native mobile codebase (one web application, three shells).
- An adaptive learning system (no recommendation algorithms, no learning
  path optimisation).
- A content authoring platform (no WYSIWYG editor, no video creation).
- A complete LMS (no classes, enrolment, grading or teacher
  administration), nor a replacement for formal education accreditation.

## License

CrossedArts is licensed under [GPL-3.0-only](LICENSE). The software is free
to use, modify, and distribute under the terms of the GNU General Public
License v3.0.

Third-party dependencies retain their original licenses:

- `onnx-community/embeddinggemma-300m-ONNX`: Gemma Terms of Use
- `Xenova/multilingual-e5-small`: MIT
- WebLLM (`@mlc-ai/web-llm`): Apache-2.0
- Transformers.js (`@huggingface/transformers`): Apache-2.0
- SQLite WASM (`sql.js`): MIT
