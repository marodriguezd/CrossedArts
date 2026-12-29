<div align="center">
  <img src="frontend/public/favicon.svg" alt="logotipo de CrossedArts" height="96" />
</div>

# CrossedArts - Learning Operating System

[![Despliegue en GitHub Pages](https://github.com/marodriguezd/CrossedArts/actions/workflows/deploy.yml/badge.svg)](https://github.com/marodriguezd/CrossedArts/actions/workflows/deploy.yml)
[![Licencia: GPL-3.0](https://img.shields.io/badge/Licencia-GPL--3.0-blue.svg)](LICENSE)

**Aplicación en vivo:** [https://marodriguezd.github.io/CrossedArts/](https://marodriguezd.github.io/CrossedArts/)

[English](README.md) · Español · [Deutsch](README_DE.md) · [Français](README_FR.md) · [Italiano](README_IT.md) · [中文](README_ZH.md)

---

## Capturas de pantalla

![Panel](docs/screenshots/dashboard.png)

![Vista Hoy / Focus](docs/screenshots/today-focus.png)

![Grafo de conocimiento](docs/screenshots/knowledge-graph.png)

![Vista Mountain](docs/screenshots/mountain.png)

![Espacio de práctica](docs/screenshots/practice-workspace.png)

## Qué Es

CrossedArts es una **plataforma visual de aprendizaje y conocimiento, personal y *local-first***. Se ejecuta en el navegador, como aplicación de escritorio y en el móvil, siempre contra una base de datos SQLite local sin requerir servidor backend. Reúne en un mismo entorno cursos, libros, documentos importados, notas, conceptos y el trabajo que tú produces.

Todo se organiza como se estudia de verdad: una galería en el **Panel** con lo que estás aprendiendo, un **grafo de conocimiento** con cómo se relacionan las piezas, una **montaña** de progreso con ámbito y el **trabajo práctico** que registra lo que has producido. Es deliberadamente **agnóstica al dominio**: funciona igual para matemáticas, música, programación o arte.

La aplicación está diseñada para estudiantes que desean control total sobre sus datos de estudio sin depender de servicios en la nube ni suscripciones.

## Inicio Rápido

### Requisitos

- Node.js 24 o superior
- Navegador Chrome, Edge o Brave

### Instalación y Desarrollo

```bash
git clone https://github.com/marodriguezd/CrossedArts.git
cd CrossedArts/frontend
npm install
npm run dev
```

Abre `http://localhost:5173` en tu navegador.

### Pruebas

```bash
cd frontend
npm test
```

La suite de pruebas cubre la inicialización de SQLite, el algoritmo SM-2, sesiones de estudio, grafo de conocimiento (incluida la analítica estructural), RAG y procedencia de citas, ingestión de documentos, proveedores de IA, proyección de artefactos de aprendizaje, ámbito de la montaña, conflictos de paquetes de curso, metas de aprendizaje, analítica, planificación del enfoque, el espacio de trabajo práctico, contraste WCAG del tema y legibilidad del estado deshabilitado.

#### QA visual y responsivo (obligatorio para despliegue, opcional en local)

La capa de render se verifica de forma programática con Playwright contra la build de producción: tres viewports (escritorio 1280×800, tableta 834×1112, móvil 390×844), comprobando desbordamiento horizontal, errores de consola, encabezados esperados por vista, la paleta de comandos, el cambio de tema y el espacio de trabajo práctico:

```bash
cd frontend
npx playwright install chromium   # una vez
npm run build
npm run preview:qa &             # sirve la build en 127.0.0.1:4173
QA_URL=http://127.0.0.1:4173 npm run qa:visual
```

Las capturas se escriben en `/tmp/crossedarts-qa` (nunca se versionan). El ejecutable devuelve un código distinto de cero si falla alguna comprobación objetiva.

> [!WARNING]
> Usar `npm run preview:qa` en lugar de flags sueltos evita que npm ignore argumentos.

### Compilación

```bash
cd frontend
npm run build
```

Los activos de producción se generan en `frontend/dist/`.

### Aplicaciones de escritorio y móviles

Las builds pre-release para Windows, macOS y Linux, junto con un APK de Android, se publican en la página de [Releases](https://github.com/marodriguezd/CrossedArts/releases). La aplicación de escritorio también puede alojar un hub en tu red local (puerto 18731): un teléfono o una tableta se empareja con él escaneando un código QR o introduciendo un código de seis dígitos, y entonces lee y escribe la misma base de datos. La aplicación móvil también funciona por su cuenta, con su propia base de datos local. El contrato del hub está en `docs/tauri-hub.md`.

### Instalar la app web (PWA)

El cliente web también se instala como app (una PWA), sin tiendas ni cuentas de Apple: es la vía en iPhone y iPad, y también funciona en Android. Abre la app web en el navegador — el sitio publicado o, en iPhone/iPad, la dirección del hub de tu escritorio — y:

- **Android (Chrome o Brave):** acepta el aviso de instalación, o usa el menú del navegador → «Instalar app».
- **iPhone/iPad (Safari o Brave):** Compartir → «Añadir a pantalla de inicio», con «Abrir como app web» activado. No hay aviso automático: es un gesto manual, una sola vez.

Dos notas honestas:

- Empareja con el hub **dentro** de la app ya instalada. Su almacén es independiente del navegador, así que el emparejamiento hecho en una pestaña no vale dentro del icono.
- La app instalada guarda sus datos en su propia caja: borrar la caché del navegador no la elimina; borrar el icono, sí.

## Capacidades

- Galería del Panel: Punto de entrada visual y curado a tu aprendizaje: cursos, libros, documentos importados y trabajo práctico, agrupados por propósito (continuar aprendiendo, recursos importados, trabajo práctico)
- Hoy / Enfoque: Una única respuesta determinista a «¿qué hago ahora?»: la próxima lección, los repasos vencidos, el trabajo práctico pendiente, las metas sin cumplir y los recursos estudiados recientemente, cada uno con el motivo por el que aparece
- Cursos y Lecciones: Estructura jerárquica con módulos, lecciones y contenido Markdown editable
- Libros y Recursos: Catálogo de biblioteca con progreso de lectura, documentos importados (PDF, EPUB, TXT, MD) y organización de recursos
- Sesiones de Estudio: Repaso unificado de tarjetas (SM-2), preguntas de práctica y modos mixtos con seguimiento de progreso local
- Trabajo Práctico: Ejercicios, proyectos, ensayos, dibujos o código que tú produces, ligados al recurso, la lección o el concepto que demuestran, en cualquier disciplina. Cada elemento abre un **espacio de trabajo** con contenido Markdown, lista de verificación persistida, autoevaluación y el contexto al que pertenece
- Metas de Aprendizaje: Metas explícitas definidas por ti (curso, libro, práctica, hábito) con fecha objetivo; su progreso se deriva solo de progreso medido, nunca inventado
- Análisis: Serie diaria de estudio, precisión, actividad por recurso, comparación por rango (7/30/90 días/todo) y racha, calculados a partir de sesiones y repasos reales
- Grafo de Conocimiento: Visualización interactiva 2D de cursos, libros, módulos, lecciones, notas, conceptos, trabajo práctico y sus relaciones, más **analítica estructural** (grado, componentes, nodos poco conectados y recientes) que describe topología y nunca ordena importancia
- Progreso de montaña: Indicador de recorrido, global o con ámbito de curso, con progreso medido real y los módulos del curso como hitos
- Paquetes de curso: Exporta el *material educativo* de un recurso (temario y trabajo propuesto, nunca tu progreso ni tus notas) como paquete JSON portable, para compartirlo e importarlo de forma aditiva
- Medios Locales: Reproducción de vídeo y audio desde carpetas locales mediante la File System Access API
- Búsqueda Local: Búsqueda determinista basada en SQL en todo el contenido, más una paleta de comandos global (Ctrl+K)
- Ingestión de Documentos: Análisis en el navegador de archivos PDF, EPUB, TXT y MD con deduplicación SHA-256
- Proveedores de IA: Inferencia local en dispositivo (WebLLM/WebGPU), modo demo heurístico, Ollama, OpenAI o la API de Gemini. Las respuestas incluyen **citas de fuentes** que remiten al recurso, la lección o la nota exactos en los que se fundamentaron, además del proveedor y modelo que las generó
- Copia de Seguridad: Exportación/importación binaria SQLite y respaldo JSON con validación de esquema
- PWA: Capa de aplicación sin conexión con service worker

## Modelo Local-First

CrossedArts utiliza una arquitectura de doble almacenamiento:

- **SQLite WASM** (`sql.js`): La base de datos relacional canónica que se ejecuta en el navegador. Almacena todos los datos de aprendizaje: cursos, lecciones, notas, tarjetas, conceptos, sesiones y recursos.
- **IndexedDB**: Capa de persistencia que sobrevive a reinicios del navegador. La base de datos SQLite se serializa en IndexedDB en cada mutación.

**Qué funciona sin backend:**
- Todas las actividades de aprendizaje (cursos, lecciones, notas, tarjetas, sesiones de estudio)
- Reproducción de medios locales
- Ingestión de documentos y búsqueda
- Visualización del grafo de conocimiento
- Copias de seguridad y restauración

**Qué requiere acceso a red:**
- Descarga inicial de modelos de IA local (pesos WebLLM, modelo de embeddings)
- Llamadas a las API de OpenAI y Gemini (opt-in)
- Conexión a Ollama (opt-in, servidor local)

## IA y Búsqueda

CrossedArts admite cinco modos de proveedor de IA:

| Modo | Descripción | Red requerida |
|------|-------------|---------------|
| **Local (WebLLM)** | Inferencia en dispositivo vía WebGPU. Modelos: Qwen3 1.7B (por defecto), Llama 3.2 1B, SmolLM2 1.7B, Qwen3 0.6B | Solo primera descarga |
| **Demo** | Respuestas heurísticas basadas en contenido local. Sin modelo de IA | No |
| **Ollama** | Conexión a un servidor Ollama local en `http://localhost:11434` | Red local |
| **OpenAI** | Usa la API de OpenAI con almacenamiento de clave en memoria | Sí |
| **Gemini** | API de Google Gemini con tu propia clave de API (modelo por defecto: Gemini 3.5 Flash-Lite). En la build web publicada, las peticiones pasan por el proxy de Cloudflare del proyecto | Sí |

**Embeddings y RAG:**
- Embeddings locales con Transformers.js y `onnx-community/embeddinggemma-300m-ONNX` (768 dimensiones nativas, almacenadas como 256d mediante Matryoshka Representation Learning)
- Recuperación híbrida que combina búsqueda léxica y embeddings semánticos
- Vectores cacheados en IndexedDB con hashing SHA-256 y versionado de pipeline (`v2.1-substantive-anchors`)
- Todo el cálculo de embeddings ocurre en el dispositivo; el export ONNX de EmbeddingGemma 300M está verificado para Transformers.js y el frontend prioriza WASM por corrección

## Semántica del progreso

CrossedArts registra varias cosas que se llaman "progreso". Nunca se mezclan en silencio: el progreso medido (lecciones completadas, páginas leídas) se muestra como porcentaje; el estado grueso (`sin empezar` / `en progreso` / `completado`) se muestra como estado y nunca como un porcentaje inventado. El progreso de práctica, la maestría de concepto y la actividad de estudio son conceptos distintos con su propio significado.

## Limitaciones

- No es un LMS completo: CrossedArts no tiene clases, matrículas, calificaciones, cuentas de profesor ni aula remota. Los paquetes de curso son *material educativo* portable, no un sistema de gestión.
- Soporte de navegador: Se requiere Chrome, Edge o Brave para las funciones de medios locales (File System Access API). Otros navegadores pueden usar todas las funciones sin medios.
- Hardware de IA local: Se recomienda GPU con soporte WebGPU para inferencia LLM local. La CPU está disponible como alternativa más lenta.
- Primera descarga: El uso inicial de IA local requiere descargar los pesos del modelo; el modelo de embeddings se descarga bajo demanda y lo cachea el navegador.
- Copia de seguridad de medios: Los archivos de medios locales no se incluyen en las copias de seguridad SQLite. Solo se respalda la base de datos; los medios deben revincularse tras restaurar.
- Sin sincronización en la nube: No hay sincronización en la nube. El uso en varios dispositivos funciona mediante el hub local de Tauri en tu propia red, o por exportación/importación manual.
- Un solo usuario: Sin soporte multiusuario ni autenticación.

## Arquitectura

CrossedArts es un monorepo con dos componentes independientes:

- **`frontend/`**: Aplicación de una sola página con React 19 + TypeScript + Vite. Se despliega en GitHub Pages.
- **`backend/`**: Servidor Python FastAPI opcional para ingesta por lotes y análisis avanzado.

El frontend es completamente funcional sin el backend. El backend proporciona servicios adicionales para flujos de trabajo de procesamiento pesado.

> **El backend es un almacén paralelo, no un destino de sincronización.** Mantiene su propia
> base de datos SQLite (`<data_dir>/crossedarts.db`) con sus propias copias de cursos,
> notas, sesiones, cuestionarios y el resto, y el navegador nunca lo lee (ni
> el frontend llama al backend en absoluto). Las dos copias pueden divergir:
> no hay sincronización, ni está prevista. El navegador sigue siendo la
> única fuente de verdad del estado de aprendizaje. Véase la decisión de producto en
> `docs/ARCHITECTURE.md` §1.7.

## Backend Complementario

El backend opcional de Python proporciona:

- Ingestión masiva de documentos (PDF, EPUB)
- Extracción de metadatos y generación de miniaturas
- Embeddings con Sentence Transformers
- Flujos de trabajo LLM con LangChain

Configuración:

```bash
uv sync --project backend
PYTHONPATH=. uv run --project backend alembic -c backend/alembic.ini upgrade head
PYTHONPATH=. uv run --project backend python -m backend.app.main
```

El servidor API se ejecuta en `http://127.0.0.1:8080` con documentación interactiva en `/docs`.

### La exposición en red es opt-in

> [!CAUTION]
> La API escucha en `127.0.0.1` por defecto, y arrancarla en una interfaz no local
> (p. ej. `HOST=0.0.0.0`) se **rechaza** salvo que definas explícitamente
> `ALLOW_NETWORK_ACCESS=true`. En ese modo red la API **sí tiene autenticación**:
> todas las rutas `/api/*` salvo `/api/health` exigen
> `Authorization: Bearer <API_TOKEN>`, con un secreto de al menos 16 caracteres
> (en modo red el servidor no arranca sin él), y las peticiones se limitan por
> cliente (`NETWORK_RATE_LIMIT_PER_MINUTE`, 60/min por defecto). Solo se protegen
> esas rutas: el shell estático (`/`, `/assets/*`, `/static/*`,
> `manifest.json`, `sw.js`),
> `/docs` y `/openapi.json` siguen públicos porque no contienen datos de usuario y
> un navegador no puede adjuntar `Authorization` en una navegación. Aun así,
> restringe el puerto con un cortafuegos o un reverse proxy si lo expones. Si usas
> Ollama, define `OLLAMA_ORIGINS` con tu origen exacto (p. ej.
> `http://localhost:5173`) en lugar de `"*"`.

## Copia de Seguridad

Dentro de la vista de Ajustes:

- Exportar SQLite: Descarga un archivo de base de datos `.sqlite` estándar
- Importar SQLite: Restaura desde una copia de seguridad `.sqlite` previa
- Exportar JSON: Genera un volcado estructurado de todas las tablas
- Importar JSON: Restaura desde una copia de seguridad JSON (validada antes de cualquier cambio)

## Avisos de terceros

Las dependencias de terceros conservan sus respectivas licencias:
- `onnx-community/embeddinggemma-300m-ONNX`: Gemma Terms of Use
- `Xenova/multilingual-e5-small`: MIT
- WebLLM (`@mlc-ai/web-llm`): Apache-2.0
- Transformers.js (`@huggingface/transformers`): Apache-2.0
- SQLite WASM (`sql.js`): MIT

## Licencia

CrossedArts es software libre, distribuido bajo la Licencia Pública General GNU v3.0. Consulta [LICENSE](LICENSE) para el texto completo.
