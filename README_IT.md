<div align="center">
  <img src="frontend/public/favicon.svg" alt="logo CrossedArts" height="96" />
</div>

# CrossedArts - Learning Operating System

[![Deploy to GitHub Pages](https://github.com/marodriguezd/CrossedArts/actions/workflows/deploy.yml/badge.svg)](https://github.com/marodriguezd/CrossedArts/actions/workflows/deploy.yml)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)

**Applicazione live:** [https://marodriguezd.github.io/CrossedArts/](https://marodriguezd.github.io/CrossedArts/)

[English](README.md) · [Español](README_ES.md) · [Deutsch](README_DE.md) · [Français](README_FR.md) · Italiano · [中文](README_ZH.md)

---

## Schermate

![Dashboard](docs/screenshots/dashboard.png)

![Vista Oggi / Focus](docs/screenshots/today-focus.png)

![Grafo della conoscenza](docs/screenshots/knowledge-graph.png)

![Vista Mountain](docs/screenshots/mountain.png)

![Spazio di pratica](docs/screenshots/practice-workspace.png)

## Cos'è

CrossedArts è una piattaforma personale, **locale prima di tutto, visiva, di apprendimento e conoscenza**. Gira nel browser, come app desktop e su mobile, sempre contro un database SQLite locale senza server di backend richiesto. Riunisce corsi, libri, documenti importati, note, concetti e i lavori che produci in un unico ambiente.

Tutto è organizzato come uno studente studia davvero: una galleria **Dashboard** di ciò che stai imparando, un **grafo di conoscenza** di come quei pezzi si relazionano, una vista **montagna** dell'avanzamento di un contesto di apprendimento, e **lavori pratici** che registrano ciò che hai prodotto. È deliberatamente **neutrale al dominio**: funziona uguale per matematica, musica, programmazione o arte.

L'applicazione è pensata per studenti che vogliono la piena proprietà dei propri dati di studio senza dipendere da servizi cloud o abbonamenti.

## Avvio rapido

### Prerequisiti

- Node.js 24 o superiore
- Browser Chrome, Edge o Brave

### Installazione & Sviluppo

```bash
git clone https://github.com/marodriguezd/CrossedArts.git
cd CrossedArts/frontend
npm install
npm run dev
```

Apri `http://localhost:5173` nel browser.

### Test

```bash
cd frontend
npm test
```

La suite di test copre inizializzazione SQLite, algoritmo SM-2, sessioni di studio, grafo di conoscenza (inclusa analitica strutturale), provenienza RAG e citazioni, ingestione documenti, provider IA, proiezione artefatti di apprendimento, scoping montagna, conflitti pacchetti corso, obiettivi di apprendimento, analitica, pianificazione focus, workspace pratico, contrasto tema WCAG e leggibilità stati disabilitati.

#### QA visivo & responsive (obbligatorio per il deploy, opzionale in locale)

Il layer di rendering è verificato programmaticamente con Playwright contro la build di produzione: tre viewport (desktop 1280×800, tablet 834×1112, mobile 390×844), controllando overflow orizzontale, errori console, titoli attesi per vista, palette comandi, toggle tema e workspace pratico:

```bash
cd frontend
npx playwright install chromium   # una volta
npm run build
npm run preview:qa &             # serve la build su 127.0.0.1:4173
QA_URL=http://127.0.0.1:4173 npm run qa:visual
```

Gli screenshot sono scritti in `/tmp/crossedarts-qa` (mai committati). Il runner esce non-zero se un check oggettivo fallisce.

Eseguire questa suite sulla propria macchina è opzionale. `npm test` copre il comportamento funzionale. **Passarla non lo è**: gira contro la build di produzione esatta pubblicata, e il job `Deploy to Pages` dichiara `needs: [build-frontend, validate-backend]`, quindi un check Visual QA fallito blocca il deploy su GitHub Pages. Gira anche su ogni pull request contro `main` e manualmente via `workflow_dispatch`.

> [!WARNING]
> Usa `npm run preview:qa` invece di `npm run preview -- --port …`: npm non inoltra gli argomenti finali a Vite, quindi i flag di porta e `--strictPort` sarebbero scartati silenziosamente.

### Build

```bash
cd frontend
npm run build
```

Gli asset di produzione sono generati in `frontend/dist/`.

### App desktop e mobile

Build pre-release per Windows, macOS e Linux, più un APK Android, sono pubblicate sulla pagina [Releases](https://github.com/marodriguezd/CrossedArts/releases). L'app desktop può anche ospitare un hub sulla tua rete locale (porta 18731): un telefono o un tablet si abbina scansionando un codice QR o inserendo un codice a sei cifre, e poi legge e scrive lo stesso database. L'app mobile funziona anche da sola, con il proprio database locale. Il contratto dell'hub è in `docs/tauri-hub.md`.

### Installare l'app web (PWA)

Il client web si installa anche come app (una PWA), senza store e senza account Apple: è la strada su iPhone e iPad, e funziona anche su Android. Apri l'app web nel browser — il sito pubblicato o, su iPhone/iPad, l'indirizzo dell'hub sul tuo computer — e:

- **Android (Chrome o Brave):** accetta l'avviso di installazione, oppure usa il menu del browser → «Installa app».
- **iPhone/iPad (Safari o Brave):** Condividi → «Aggiungi a schermata Home», con «Apri come app web» attivo. Non c'è nessun avviso automatico: è un gesto manuale, una sola volta.

Due note oneste:

- Abbina l'hub **dentro** l'app già installata. Il suo spazio di archiviazione è indipendente da quello del browser, quindi l'abbinamento fatto in una scheda non vale dentro l'icona.
- L'app installata conserva i suoi dati nella propria casella: svuotare la cache del browser non la elimina; eliminare l'icona, sì.

## Funzionalità

- Galleria Dashboard: un punto di ingresso visivo e curato al tuo apprendimento: corsi, libri, documenti importati e lavori pratici, raggruppati per scopo (continua a imparare, risorse importate, lavori pratici)
- Oggi / Focus: una risposta singola e deterministica a "cosa devo fare ora?": la prossima lezione, i ripassi dovuti, i lavori pratici in sospeso, gli obiettivi non raggiunti e le risorse studiate di recente, ciascuno con il motivo per cui è elencato
- Corsi & Lezioni: struttura gerarchica dei corsi con moduli, lezioni e contenuto Markdown modificabile
- Libri & Risorse: catalogo biblioteca con avanzamento lettura, documenti importati (PDF, EPUB, TXT, MD) e organizzazione risorse
- Sessioni di studio: ripasso flashcard unificato (SM-2), domande di pratica e modalità miste con tracciamento locale dell'avanzamento
- Lavori pratici: esercizi, progetti, saggi, disegni o codice che produci, collegati alla risorsa, lezione o concetto che dimostrano, in qualsiasi disciplina. Ogni elemento apre un **workspace pratico** con contenuto Markdown, checklist persistita, autovalutazione e il suo contesto
- Obiettivi di apprendimento: obiettivi espliciti definiti dall'utente (corso, libro, pratica, abitudine) con date target; l'avanzamento obiettivi è derivato solo da avanzamento misurato, mai inventato
- Analitica: serie di studio giornaliere, accuratezza, attività per risorsa, confronto intervalli (7/30/90 giorni/tutto) e streak, calcolati da vere sessioni di studio e ripassi
- Grafo di conoscenza: visualizzazione 2D interattiva di corsi, libri, moduli, lezioni, note, concetti, lavori pratici e loro relazioni, più **analitica strutturale** (grado, componenti, nodi debolmente connessi e toccati di recente) che descrive la topologia e non classifica mai l'importanza
- Avanzamento montagna: un indicatore di percorso, globale o centrato su un corso, con vero avanzamento misurato e veri moduli del corso come traguardi
- Pacchetti corso: esporta il *materiale didattico* di una risorsa (programma e lavoro proposto, mai il tuo avanzamento o le tue note) come pacchetto JSON portabile da condividere e importare additivamente
- Media locali: riproduzione video e audio da cartelle locali via File System Access API
- Ricerca locale: ricerca deterministica SQL su tutti i contenuti, più palette comandi globale (Ctrl+K)
- Ingestione documenti: parsing nel browser di file PDF, EPUB, TXT e MD con deduplicazione SHA-256
- Provider IA: inferenza locale on-device (WebLLM/WebGPU), modalità demo euristica, Ollama, OpenAI o l'API Gemini. Le risposte portano **citazioni delle fonti** alla risorsa, lezione o nota esatta su cui sono fondate, più provider e modello che le hanno prodotte
- Backup & Export: export/import SQLite binario e backup JSON con validazione schema
- PWA: app shell capace offline con caching service worker

## Modello locale prima di tutto

CrossedArts usa un'architettura di storage duale:

- **SQLite WASM** (`sql.js`): il database relazionale canonico nel browser. Archivia tutti i dati di apprendimento: corsi, lezioni, note, flashcard, concetti, sessioni e risorse.
- **IndexedDB**: livello di persistenza che sopravvive ai riavvii del browser. Il database SQLite è serializzato in IndexedDB a ogni mutazione.

**Cosa funziona senza backend:**
- Tutte le attività di apprendimento (corsi, lezioni, note, flashcard, sessioni di studio)
- Riproduzione media locali
- Ingestione documenti e ricerca
- Visualizzazione grafo di conoscenza
- Backup e ripristino

**Cosa richiede accesso rete:**
- Download iniziale dei modelli IA locali (pesi WebLLM, modello embedding)
- Chiamate API OpenAI e Gemini (opt-in)
- Connessione Ollama (opt-in, server locale)

## IA & Ricerca

CrossedArts supporta cinque modalità di provider IA:

| Modalità | Descrizione | Rete richiesta |
|------|-------------|---------------|
| **Locale (WebLLM)** | Inferenza on-device via WebGPU. Modelli: Qwen3 1.7B (default), Llama 3.2 1B, SmolLM2 1.7B, Qwen3 0.6B | Solo primo download |
| **Demo** | Risposte euristiche basate sui contenuti locali. Nessun modello IA caricato | No |
| **Ollama** | Si collega a un server Ollama locale su `http://localhost:11434` | Rete locale |
| **OpenAI** | Usa API OpenAI con chiave in memoria | Sì |
| **Gemini** | API Google Gemini con la tua chiave API (modello predefinito: Gemini 3.5 Flash-Lite). Nella build web pubblicata, le richieste passano attraverso il proxy Cloudflare del progetto | Sì |

**Embedding & RAG:**
- Embedding locali via Transformers.js con `onnx-community/embeddinggemma-300m-ONNX` (768 dimensioni native, archiviate come 256d via Matryoshka Representation Learning)
- Retrieval ibrido che combina ricerca lessicale ed embedding semantici
- Vettori in cache in IndexedDB con hashing contenuto SHA-256 e versionamento pipeline (`v2.1-substantive-anchors`)
- Tutto il calcolo embedding avviene on-device; l'integrazione browser usa l'export ONNX EmbeddingGemma 300M verificato e attualmente preferisce WASM per correttezza

## Semantica dell'avanzamento

CrossedArts traccia diverse cose tutte chiamate "avanzamento". Non sono mai mescolate silenziosamente: l'avanzamento misurato (lezioni completate, pagine lette) è mostrato come percentuale; lo stato grezzo (`not started` / `in progress` / `completed`) è mostrato come stato e mai come percentuale inventata. Completamento pratica, padronanza concetti e attività di studio sono concetti separati con proprio significato.

## Limitazioni

- Non un LMS completo: CrossedArts non ha classi, iscrizioni, voti, account docenti o aula remota. I pacchetti corso sono *materiale didattico* portabile, non un sistema gestionale.
- Supporto browser: Chrome, Edge o Brave richiesti per le funzioni media locali (File System Access API). Gli altri browser possono usare tutte le funzioni non-media.
- Hardware IA locale: GPU compatibile WebGPU raccomandata per l'inferenza LLM locale. Il fallback CPU esiste ma è più lento.
- Primo download: il primo uso dell'IA locale richiede il download dei pesi del modello; il modello embedding è recuperato su domanda e cachato dal browser.
- Backup media: i file media locali non sono inclusi nei backup SQLite. Solo il database è salvato; i media vanno ricollegati dopo il ripristino.
- Nessuna sync cloud: non esiste sincronizzazione cloud. L'uso su più dispositivi avviene tramite l'hub Tauri locale sulla propria rete, o con export/import manuale.
- Mono-utente: nessun supporto multi-utente né autenticazione.

## Architettura

CrossedArts è un monorepo con due componenti indipendenti:

- **`frontend/`**: single-page application React 19 + TypeScript + Vite. Deployata su GitHub Pages.
- **`backend/`**: server Python FastAPI opzionale per ingestion batch e analisi avanzata.

Il frontend è pienamente funzionale senza backend. Il backend fornisce servizi aggiuntivi per workflow di elaborazione pesante.

> **Il backend è un archivio parallelo, non una destinazione di sincronizzazione.** Conserva il proprio
> database SQLite (`<data_dir>/crossedarts.db`) con le proprie copie di corsi,
> note, sessioni, quiz e il resto, e il browser non lo legge mai (il
> frontend non chiama affatto il backend). Le due copie possono divergere:
> non esiste sincronizzazione, né è prevista. Il browser resta l'unica
> fonte di verità per lo stato di apprendimento. Vedi la decisione di prodotto in
> `docs/ARCHITECTURE.md` §1.7.

## Companion backend

Il backend Python opzionale fornisce:

- Ingestione documenti batch (PDF, EPUB)
- Estrazione metadati e generazione miniature
- Embedding Sentence Transformers
- Workflow LLM LangChain

Setup:

```bash
uv sync --project backend
PYTHONPATH=. uv run --project backend alembic -c backend/alembic.ini upgrade head
PYTHONPATH=. uv run --project backend python -m backend.app.main
```

Il server API gira su `http://127.0.0.1:8080` con documentazione interattiva su `/docs`.

### L'esposizione di rete è opt-in

> [!CAUTION]
> L'API fa bind su `127.0.0.1` di default, e avviarla su un'interfaccia
> non-loopback (es. `HOST=0.0.0.0`) è **rifiutato** a meno di impostare
> esplicitamente `ALLOW_NETWORK_ACCESS=true`. In quella modalità rete l'API **ha
> autenticazione**: tutte le rotte `/api/*` tranne `/api/health` richiedono
> `Authorization: Bearer <API_TOKEN>`, un segreto di almeno 16 caratteri (senza
> token il server non parte in modalità rete), e le richieste sono limitate per
> client (`NETWORK_RATE_LIMIT_PER_MINUTE`, 60/min di default). Solo quelle rotte
> sono protette: la shell statica (`/`, `/assets/*`, `/static/*`,
> `manifest.json`, `sw.js`),
> `/docs` e `/openapi.json` restano pubbliche perché non contengono dati utente e
> un browser non può aggiungere l'header `Authorization` a una navigazione. Limita
> comunque la porta con firewall o reverse proxy se la esponi. Con Ollama, imposta
> `OLLAMA_ORIGINS` alla tua origin esatta (es. `http://localhost:5173`) invece di
> `"*"`.

## Backup dati

Nella vista Impostazioni:

- Export SQLite: scarica un file database `.sqlite` standard
- Import SQLite: ripristina da un backup `.sqlite` precedente
- Export JSON: genera un dump strutturato di tutte le tabelle
- Import JSON: ripristina da un backup JSON (validato prima di ogni modifica)

## Avvisi di terze parti

Le dipendenze di terze parti mantengono le rispettive licenze:
- `onnx-community/embeddinggemma-300m-ONNX`: Termini d'uso Gemma
- `Xenova/multilingual-e5-small`: MIT
- WebLLM (`@mlc-ai/web-llm`): Apache-2.0
- Transformers.js (`@huggingface/transformers`): Apache-2.0
- SQLite WASM (`sql.js`): MIT

## Licenza

CrossedArts è software libero, distribuito sotto la GNU General Public License v3.0. Vedi [LICENSE](LICENSE) per il testo completo.
