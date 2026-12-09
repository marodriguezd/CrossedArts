# CrossedArts — Technical Architecture & Hardened System Design

## 1. Core Principles & Non-Negotiable Contracts

CrossedArts is a **local-first, offline-capable learning operating system**.

1. **Client-Side Source of Truth**:
   - SQLite WASM running inside client memory is the single authoritative source of truth for all user entities (courses, books, lessons, flashcards, notes, concepts, knowledge relations, practice work, and learning goals).
   - IndexedDB (`CrossedArts_DB`) holds the binary serialized copy of the SQLite database.
   - Concurrency uses Compare-And-Swap (CAS) based on monotonic coordinator revisions (`saveToStorageWithCas`) across tabs.
2. **Deterministic Lifecycle & Storage Safety**:
   - Snapshot loading -> Byte normalization -> SQLite header validation -> SQLite integrity check (`PRAGMA quick_check`) -> Ordered legacy migrations (`applyMigrationsAndCompleteSchema`) -> Schema completion -> Dependent indexes -> Ready.
   - Unknown/unsupported snapshot payloads never resolve to empty databases; errors are raised explicitly to prevent accidental data erasure.
   - User-authored data is sacred: derived caches (embeddings, vector indexes) can be invalidated and re-indexed deterministically, while user entities are never destroyed.
3. **Canonical Knowledge Document Model**:
   - Unified `KnowledgeDocument` abstraction (`frontend/src/ai/knowledge/types.ts`) represents domain entities (resources, lessons, notes, flashcards, practice work, graph concepts) with content-addressed SHA-256 signatures.
   - Adapters (`frontend/src/ai/knowledge/adapters.ts`) convert SQLite domain entities into canonical documents for semantic chunking and indexation.
4. **Hybrid RAG & Honest Provenance**:
   - Multi-tier retrieval combining BM25-like lexical scoring with on-device Matryoshka embeddings (`embeddinggemma-300m-ONNX`, 256d).
   - Graph scope resolution expands hard boundaries (1-hop connected nodes) without arbitrary global leakage.
   - Deterministic Reciprocal Rank Fusion (RRF) and source diversification (max 2 chunks per entity).
   - Every generated answer includes structured citations (`RagSourceCitation`) and honest model identification (`modelUsed`).
5. **Modular AI Strategy & Model Runtime**:
   - AI provider strategies (`frontend/src/ai/providers/`): Local on-device (WebLLM / WebGPU / WASM fallback), Ollama (local server), OpenAI (in-memory opt-in key), and Demo (zero-network offline heuristic).
   - Task selector (`selectBestLocalModelForTask` en `frontend/src/lib/localLlm/selection.ts`) pairs workloads (tutor, summarization, flashcards, questions) with right-sized models based on hardware capabilities.
6. **Zero-Web-Access Static Deployment**:
   - Static SPA (React 19 + TypeScript + Vite) deployed to GitHub Pages (`main -> GitHub Actions -> GitHub Pages`).
   - SQLite WASM (`sql-wasm.wasm`) is shipped locally in `frontend/public/`—zero external CDN script dependencies.
   - Optional Python FastAPI backend for offline batch processing and heavy metadata extraction.
7. **Backend as a parallel store — product decision (Dec 2026)**:
   - The backend keeps its **own** SQLite database (`<data_dir>/crossedarts.db`, see `backend/app/core/settings.py`) with its own copies of: content structure (`course`, `module`, `lesson`, `task`, `learning_resource`, `book`, `media_asset`), learning activity (`learning_session`, `note`, `media_progress`, `quiz`), knowledge (`concept`, `knowledge_connection`), AI/derived data (`extracted_metadata`, `transcript`, `transcript_segment`, `content_index`, `embedding_record`), and planning (`learning_path`, `learning_path_item`, `study_plan`). Progress is derived from sessions/lessons, not stored as a separate table.
   - The browser never reads the backend database and the backend never reads the browser's IndexedDB. The frontend makes no HTTP calls to the backend at all — its only outbound calls are to the configured AI providers (Gemini proxy/direct, Ollama, OpenAI).
   - The two copies can diverge, silently, by design: there is **no synchronization and no warning**. A note created in the browser does not exist in the backend database, and a batch ingestion run on the backend does not appear in the browser.
   - **Decision: no synchronization is planned.** The browser (SQLite WASM + IndexedDB) remains the single canonical source of truth for learning state (principle 1). The backend stays an optional helper for batch ingestion and server-side LLM orchestration; its database is its own working copy, not a replica. This resolves the audit finding "backend is a second, disconnected learning-state store" (audit 2026-12-09) without writing sync code.
   - If synchronization is ever reconsidered, it must be an explicit, user-approved export/import using the existing JSON backup format (v2 / merge import), never silent or automatic, one direction at a time, and the decision must be recorded here before any code is written. No frontend wiring to the backend until then.

---

## 2. Subsystem Architecture

```mermaid
flowchart TD
    subgraph Browser_Client ["Browser Client (Authoritative)"]
        UI["React 19 UI / Views / Components"]
        DAO["DAO Facade & Domain Services"]
        WASM_DB["SQLite WASM (Memory Source of Truth)"]
        IDB_SQL["IndexedDB: CrossedArts_DB (CAS Revisions)"]
        
        KDOC["Knowledge Document Layer (SHA-256 Hashed)"]
        RAG["Hybrid RAG (Lexical + Semantic + Graph Scope)"]
        VCACHE["IndexedDB: CrossedArts_Embeddings (v3 MRL 256d)"]
        AI_STRAT["AI Providers (Local WebLLM / Ollama / OpenAI / Demo)"]
    end

    subgraph Optional_Backend ["Optional Backend (Batch Ingestion / LLM Helper)"]
        API["FastAPI Endpoints"]
        LANGCHAIN["LangChain Orchestration & Vector Store"]
        SQL_BACKEND["SQLAlchemy & Alembic Migrations"]
    end

    UI --> DAO
    DAO --> WASM_DB
    WASM_DB <--> IDB_SQL
    
    DAO --> KDOC
    KDOC --> RAG
    RAG --> VCACHE
    RAG --> AI_STRAT
    AI_STRAT --> UI
```

---

## 3. Database Migration & Integrity Pipeline

```mermaid
flowchart LR
    A["Persisted Payload (IDB)"] --> B["Normalize Bytes"]
    B --> C["Validate SQLite Header"]
    C --> D["PRAGMA quick_check"]
    D --> E["applyMigrationsAndCompleteSchema()"]
    E --> F["Rebuild Dependent Indexes & Foreign Keys"]
    F --> G["Ready State"]
```

### Migration Invariants:
- All legacy schema columns are added **before** composite indexes referencing them are constructed.
- Table rebuilds preserve row counts, check constraints, and foreign key integrity.
- Failed migrations never overwrite the persisted IndexedDB snapshot.

---

## 4. RAG Retrieval & Citation Pipeline

1. **Scope Resolution**: Extracts anchor resource/lesson and 1-hop graph neighbors via `dao.getRelatedNodeIds`.
2. **Parallel Candidate Gathering**:
   - Lexical matching across courses, modules, lessons, notes, flashcards, graph concepts, and practice work.
   - Semantic retrieval using on-device embedding cache (Matryoshka 256d vectors).
3. **Staleness Filtering**: Compares candidate `contentHash` with current SQLite entity hash. Stale vectors are dropped immediately.
4. **Scoring & Fusion**: Combines lexical score and semantic similarity using RRF (`computeRrfScore`) and applies deterministic `SCOPE_BOOST` (0.15) to in-scope items.
5. **Diversification & Slicing**: Caps chunks per source to 2, ensuring varied context.
6. **Provenance Attribution**: Generates structured citations with navigable breadcrumb paths (`[Course, Module, Lesson]`).
