# CrossedArts — Hub Tauri (escritorio) y adaptador de datos

> **Estado: spike (diseño + andamiaje) + paso 1 de la abstracción de
> datos hecho + paso 2 hecho (rama `feat/tauri-hub`).** El paso 2
> trae el `TauriAdapter` + comandos Rust + servidor del hub (§1, §6),
> el `HubAdapter` cliente, la UI del hub (panel, migración web →
> escritorio, emparejamiento en el móvil) y el workflow de release
> (borrador). El andamiaje vive en `frontend/src-tauri/` y el paso 1
> (rama `feat/data-adapter`) define la interfaz canónica y el
> `WebAdapter` en `frontend/src/platform/` sin tocar todavía ningún punto
> de uso: la app sigue hablando directamente con `dbBridge`. El
> `TauriAdapter`, el servidor del hub y el `HubAdapter` se construyen
> en el paso 2 (rama `feat/tauri-hub`). El contrato canónico de esta
> interfaz vive en la §4 de este documento y en
> `frontend/src/platform/README.md` — no en ningún archivo de
> coordinación de agentes (esos no se commitean). El spike de Capacitor
> (`feat/spike-capacitor-mobile`) referencia este documento y no duplica
> la interfaz.

## 0. Decisiones del spike

| Decisión | Valor | Por qué |
| --- | --- | --- |
| Tauri | v2 | v1 está en mantenimiento; v2 trae updater, opener y process como plugins oficiales y soporte móvil si hiciera falta |
| Ubicación | `frontend/src-tauri/` | La app web vive en `frontend/` (`package.json`, Vite, `dist/`). Con `src-tauri/` en la raíz del repo, los comandos `beforeDev`/`beforeBuild` tendrían que saltar de directorio; dentro de `frontend/` todo queda junto y `frontendDist` es `../dist` |
| Versión | `1.0.1` | La misma que `frontend/package.json` |
| Identificador | `com.marodriguezd.crossedarts` | Reverse-domain con el patrón estándar de Miguel (`com.marodriguezd.<app>`); fijado antes de la primera release pública |
| Updater | `tauri-plugin-updater` v2, endpoint en GitHub Releases | Una única release actualiza todos los escritorios (ver §2) |
| `vite.config.ts` `base: './'` | Sin tocar | Sigue siendo necesario para GitHub Pages; Tauri sirve `dist/` y las rutas relativas funcionan igual |

## 1. El hub: el PC como servidor casero

### La idea en una frase

La app de escritorio no es solo "la web empaquetada": lleva dentro un
pequeño servidor que sirve CrossedArts en la red local, de modo que el
móvil o el iPad se conectan al PC y ven sus cosas sin instalar nada.

### Cómo funciona

1. **El PC arranca CrossedArts (Tauri).** Dentro de la app, además del
   visor web, corre un servidor embebido en Rust (propuesto: `axum` +
   `tokio`) que escucha en un puerto local (p. ej. `http://<IP-del-PC>:18731`).
2. **El servidor sirve dos cosas:**
   - el mismo frontend compilado (`dist/`) que hoy se publica en
     GitHub Pages, y
   - una pequeña API (`/api/...`) para leer y escribir los datos del hub.
3. **El móvil / iPad, en el mismo Wi-Fi, abre el navegador** y pone la
   dirección del PC (la app de escritorio la muestra como URL y como QR
   para no teclearla). No hay que instalar nada en el móvil para este
   primer paso; la app de Capacitor vendría después, como cliente nativo
   opcional del mismo hub.
4. **La verdad de los datos vive en el PC.** En escritorio la base deja
   de ser SQLite WASM serializada en IndexedDB (`CrossedArts_IDB`) y
   pasa a ser un archivo SQLite nativo (p. ej.
   `~/CrossedArts/crossedarts.sqlite`, con su backup automático).
   Antes de cada reemplazo de la base se guarda una copia
   `crossedarts.sqlite.bak-<millis>`; se conservan solo las 5
   últimas (poda en `frontend/src-tauri/src/store.rs`, tras cada
   backup), para que un backup por cada guardado no llene la carpeta. El
   móvil no guarda la verdad: la consulta al hub. Por eso ya no hace
   falta exportar e importar archivos a mano entre PC y móvil: esa
   sincronización manual la sustituye el hub.

### Seguridad en la LAN (mínimo viable, no negociable)

- **Emparejamiento con código:** la primera vez que un dispositivo se
  conecta, la app de escritorio muestra un código (p. ej. 6 dígitos) que
  hay que introducir en el móvil. El código genera un token guardado en
  el dispositivo; sin token, el hub no sirve nada.
- **Solo red local por defecto:** el servidor escucha en la LAN, no se
  expone a internet. Nada de abrir puertos en el router.
- **Sin cuentas ni nube:** no hay registro de usuarios ni servidor
  central. Cada PC es su propio hub.

### Fuera de casa (paso posterior, no implementado aquí)

Con el hub en casa, fuera del Wi-Fi haría falta un túnel. La opción
prevista es **Tailscale** (o WireGuard): el PC y el móvil entran en la
misma red privada y el móvil sigue viendo el hub como si estuviera en
casa. No se implementa en este spike; solo se deja anotado para no
diseñar nada que lo impida (el hub no debe asumir que el cliente está
en la misma subred física, solo que es alcanzable).

### Qué cambia y qué no cambia para el usuario

- **No cambia:** la app web de GitHub Pages sigue existiendo igual, con
  sus datos en el navegador. Quien quiera seguir usándola así, puede.
- **Cambia (a mejor):** en escritorio, acceso real al sistema de
  archivos (adiós a las limitaciones de la File System Access API: solo
  Chromium, permisos que se pierden, carpetas que hay que re-vincular),
  SQLite nativo en archivo, autoactualizaciones, y el móvil conectado al
  hub en vez de copias manuales.
- **Usuarios:** el hub está pensado para un hogar (Miguel y Clara). El
  multiusuario con perfiles separados es un paso posterior: primero un
  único usuario por hub; los perfiles se diseñan cuando se toque, no
  ahora.

## 2. Autoactualizaciones con una única release de GitHub

### Flujo completo

```
1. Se publica la versión (p. ej. v1.1.0) como Release en GitHub
   └─ el workflow de release compila para Windows, macOS y Linux
      y sube a la release: los instaladores + `latest.json`
2. La app instalada, al arrancar (y periódicamente), pide
   https://github.com/marodriguezd/CrossedArts/releases/latest/download/latest.json
3. Si `latest.json` anuncia una versión mayor que la instalada:
   - descarga el instalador firmado de su plataforma
   - verifica la firma con la clave pública embebida en la app
   - lo instala y reinicia sola (modo `passive` en Windows: sin asistente)
4. El móvil no se actualiza: lo que ve lo sirve el hub, así que al
   actualizar el PC, el móvil ve la versión nueva al instante.
```

### Piezas ya puestas en este spike

- `frontend/src-tauri/tauri.conf.json` → `plugins.updater`:
  `endpoints` apunta al `latest.json` de la release; `windows.installMode`
  es `passive`.
- `frontend/src-tauri/src/lib.rs` registra `tauri_plugin_updater` y
  `tauri_plugin_process` (el reinicio tras instalar lo hace el plugin
  de proceso).
- `frontend/src-tauri/capabilities/default.json` da los permisos
  `updater:default` y `process:default`.

### Piezas pendientes (implementación, no spike)

- **Claves de firma:** generarlas con
  `npx @tauri-apps/cli signer generate --write-keys <ruta>` y poner la
  clave **pública** en `tauri.conf.json` (hoy hay un `TODO`). La clave
  **privada** vive solo como secreto de GitHub
  `TAURI_SIGNING_PRIVATE_KEY` (y su contraseña como
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). **Nunca se commitea.**
  El `.gitignore` ya cubre `**/src-tauri/*.pem` y `**/src-tauri/*.key`.
- **Workflow de release** (`.github/workflows/tauri-release.yml`):
  existe como **borrador sin probar** (escrito en el paso 2, rama
  `feat/tauri-hub`): disparado al publicar una release (o manual, con
  tag), compila en `windows-latest`, `macos-latest` y `ubuntu-latest` con
  `tauri-apps/tauri-action`, sube los instaladores y genera el
  `latest.json`. **No se sube por snapshot-push** (GitHub rechaza crear
  archivos `.github/workflows/*` por la API de git-data): va por el
  navegador. Antes de la primera release real: comprobar los inputs del
  action contra su README, poner los secretos de firma y generar
  `icon.icns` (ver §6, pendientes). Probarlo con una release de prueba
  (draft) antes de anunciar ninguna versión.
- **Icono macOS:** `frontend/src-tauri/icons/icon.icns` no se pudo
  generar en este entorno (hace falta macOS `iconutil` o `png2icns`).
  Sin él, el bundle de macOS falla. Los PNG y el `.ico` de Windows ya
  están generados desde `frontend/public/icons/icon-512.png`.

## 3. Qué hay en el andamiaje (y qué no)

### Creado en este spike

- `frontend/src-tauri/Cargo.toml` — paquete `crossedarts` 1.0.1,
  dependencias `tauri 2`, `tauri-plugin-opener`,
  `tauri-plugin-updater`, `tauri-plugin-process`, `serde`, `serde_json`.
- `frontend/src-tauri/src/main.rs` / `src/lib.rs` — arranque mínimo:
  solo plugins, sin comandos propios todavía. Los comentarios marcan
  dónde irán el servidor del hub y los comandos del adaptador.
- `frontend/src-tauri/tauri.conf.json` — `frontendDist: ../dist`,
  `devUrl: http://localhost:5173`, `beforeDevCommand` /
  `beforeBuildCommand` con `cd ..` (los comandos se ejecutan desde el
  directorio de `src-tauri/`), ventana 1280×800, updater configurado.
- `frontend/src-tauri/capabilities/default.json` — permisos mínimos.
- `frontend/src-tauri/icons/` — `32x32.png`, `128x128.png`,
  `128x128@2x.png`, `icon.png`, `icon.ico` (desde `icon-512.png`).
  Falta `icon.icns` (ver §2).
- `frontend/package.json` — solo añadidos: scripts `tauri`,
  `tauri:dev`, `tauri:build` y la devDependency `@tauri-apps/cli@^2`
  (hay que correr `npm install` en la implementación; este spike no
  tocó `package-lock.json`).
- `.gitignore` — `**/src-tauri/target/`, `**/src-tauri/gen/`,
  `**/src-tauri/*.pem`, `**/src-tauri/*.key`.

### No creado a propósito

- **Ningún cambio en el código de la app** (`frontend/src/`,
  `frontend/index.html`, `frontend/vite.config.ts`,
  `frontend/public/sql-wasm.wasm` intactos).
- **Ningún comando Tauri ni servidor del hub.** Eso es implementación
  y depende de la interfaz de la §4.
- **Ningún workflow de release.** Se escribe en la implementación,
  con toolchain real.

## 4. Propuesta canónica del adaptador de datos (la interfaz)

> **Esta es la interfaz canónica.** El spike de Capacitor la referencia;
> no se duplica ni se redefine allí. Si cambia, cambia aquí.

### El problema que resuelve

Hoy la app habla directamente con tres APIs del navegador:

| Hoy (web) | Qué hace |
| --- | --- |
| SQLite WASM (`sql.js`) en memoria + serializado en IndexedDB `CrossedArts_IDB` con CAS multi-pestaña | Toda la verdad de aprendizaje (13 tablas) |
| IndexedDB `CrossedArts_Embeddings` | Caché de vectores |
| File System Access API (`showDirectoryPicker`) | Medios locales, solo Chromium; handles y `blob:` nunca persistidos |
| `exportImport.ts` / `mergeImport.ts` | Backup JSON v2, `.sqlite`, import con fusión |

En Tauri y en Capacitor esas APIs no existen igual (o no existen).
Para no reescribir la app tres veces, la app debe hablar con **una
interfaz** y cada plataforma aporta su **adaptador**:

```
App (React) ──► PlatformAdapter ──► WebAdapter     (lo que hay hoy)
                                  ─► TauriAdapter  (Rust + SQLite nativo)
                                  ─► CapacitorAdapter (plugins nativos)
```

### La interfaz canónica (implementada en el paso 1, `frontend/src/platform/`)

La definición que manda es `frontend/src/platform/platformAdapter.ts`
(`WebAdapter` en `webAdapter.ts`, selector en `index.ts`). Lo que sigue
es esa interfaz, no un borrador:

```ts
type PlatformKind = 'web' | 'tauri' | 'capacitor';

type SqlValue = string | number | Uint8Array | null;

interface SqlResultSet {
  columns: string[];
  values: SqlValue[][];
}

/** El subconjunto exacto de la base que usan los DAO (ver ajuste 1). */
interface DatabaseHandle {
  exec(sql: string, params?: SqlValue[]): SqlResultSet[];
  run(sql: string, params?: SqlValue[]): void;
  getRowsModified(): number;
  export(): Uint8Array;
}

type DemoPresetId = 'full' | 'ai_data' | 'reading';

type DirectoryRef =
  | { kind: 'directory-handle'; name: string; handle: FileSystemDirectoryHandle }
  | { kind: 'path'; name: string; path: string };

interface FileEntry {
  name: string;
  relativePath: string;
  kind: 'file' | 'directory';
}

type MediaRef = { lessonId: string } | { path: string };

interface PlatformAdapter {
  readonly kind: PlatformKind;

  // --- Base de datos -------------------------------------------------
  openDatabase(): Promise<void>;
  getDatabase(): DatabaseHandle;
  ensureInitialized(): Promise<DatabaseHandle>;
  ensureFresh(): Promise<void>;
  persist(): Promise<void>;
  exportDatabase(): Uint8Array;
  importDatabase(bytes: Uint8Array): Promise<void>;
  getRevision(): number;
  getDataRevision(): number;
  onExternalChange(cb: () => void): () => void;
  subscribeStorage(listener: (report: StorageStatusReport) => void): () => void;
  getStorageReport(): StorageStatusReport;
  getStorageEstimate(): Promise<{ usage?: number; quota?: number } | null>;
  requestPersistentStorage(): Promise<boolean>;
  resetDemo(presetId?: DemoPresetId): Promise<void>;
  loadDemoPreset(presetId?: DemoPresetId): Promise<void>;
  resetClean(): Promise<void>;
  exportPersistedRecovery(): Promise<string | null>;
  getDatabaseForRecovery(): DatabaseHandle | null;

  // --- Sistema de archivos -------------------------------------------
  supportsDirectoryPick(): boolean;
  pickDirectory(): Promise<DirectoryRef | null>;
  listDirectory(dir: DirectoryRef): Promise<FileEntry[]>;
  readFile(entry: FileEntry): Promise<Uint8Array>;
  writeFile(name: string, bytes: Uint8Array): Promise<void>;

  // --- Medios ----------------------------------------------------------
  mediaUrl(ref: MediaRef): Promise<string>;
  revokeMediaUrl(url: string): void;

  // --- Solo escritorio (el hub) ---------------------------------------
  getHubLanUrl(): Promise<{ url: string; pairingCode: string } | null>;
}
```

### Ajustes respecto al borrador del spike (paso 1)

1. **Sin `query` / `execute`: hay `getDatabase(): DatabaseHandle`.**
   El borrador proponía `query(sql, params)` / `execute(sql, params)`,
   pero el código real no usa esa forma: los DAO usan `db.exec(sql)` →
   `{columns, values}[]`, `db.run(sql, params)` para escrituras,
   transacciones con `exec('BEGIN'/'COMMIT'/'ROLLBACK')` y
   `getRowsModified()` (cero usos de `prepare()`). Inventar
   `query`/`execute` habría obligado a reescribir todos los DAO para
   nada. `DatabaseHandle` refleja exactamente ese subconjunto, así que
   la fase de enrutado solo cambia de dónde sale el handle, no cómo se
   usa. **Diseño espejo (decisión del paso 2, documentada en
   `frontend/src/platform/tauriAdapter.ts`):** el borrador preveía un
   `invoke` por llamada (`db_exec` / `db_run`), pero eso es inviable —
   el IPC de Tauri v2 es solo asíncrono y `exec` / `run` son
   síncronos, con el resultado usado en la línea siguiente por los
   DAO. El `TauriAdapter` mantiene un espejo sql.js vivo en el
   webview (el mismo objeto que entrega el bridge web, así que ningún
   DAO cambia) y sincroniza el archivo completo con Rust en los
   límites que ya son asíncronos: `openDatabase()` = `db_init` +
   `db_export` (carga el espejo); `persist()` = `db_import` con los
   bytes del espejo (valida la cabecera, hace backup, reemplaza
   atómicamente, sube la revisión persistida en 1). Los comandos
   `db_exec` / `db_run` existen en Rust (los usan el servidor del hub
   y el diagnóstico) pero el adaptador nunca los llama para el handle;
   si un futuro `DatabaseHandle` se vuelve asíncrono, el diseño
   por llamada puede volver. `export()` / `exportDatabase()` son
   llamadas `db.export()` en vivo sobre el espejo (síncronas, siempre
   actuales): no hay caché de bytes que servir. `getRowsModified()`
   sale gratis del espejo, igual que en web.
2. **Dos revisiones, no una: `getRevision()` y `getDataRevision()`.**
   `getRevision()` es la revisión persistida CAS del bridge (la
   inter-pestaña, la que se comparte). `getDataRevision()` es la local,
   que invalida cachés derivadas como el corpus: también avanza cuando
   una escritura falla o cuando la app corre sin IndexedDB, así que una
   caché nunca sobrevive a sus datos. Confundirlas haría que un fallo
   de escritura dejara cachés viejas como válidas. En escritorio,
   `getRevision()` es el contador del sidecar
   `crossedarts-meta.json` y sube en 1 en cada `db_import` con éxito
   (cada `persist()`, cada subida del hub, cada reset);
   `getDataRevision()` vive solo en el adaptador TS y avanza en cada
   intento de `persist()` y en cada recarga del espejo.
3. **`onExternalChange(cb)` se implementa sobre `subscribeStorage`.**
   Dispara en la transición a `stale-other-tab`, que es exactamente el
   informe que el bridge emite cuando otra pestaña persistió una
   revisión más nueva. Sin payload: el llamador re-lee con
   `getStorageReport()` / `ensureFresh()`.
4. **El adaptador es la fachada única de almacenamiento.** Además de
   `openDatabase` / `persist` / `exportDatabase` / `importDatabase`,
   expone el ciclo de vida que hoy usa la app: `ensureInitialized()`,
   `ensureFresh()`, `getStorageReport()`, `getStorageEstimate()`,
   `requestPersistentStorage()`, `resetDemo` / `loadDemoPreset` /
   `resetClean`, `exportPersistedRecovery()` y
   `getDatabaseForRecovery()`. El `TauriAdapter` del paso 2 los
   implementará con el archivo nativo.
5. **`exportDatabase()` sigue siendo síncrono**, como `db.export()`
   hoy. Es una restricción consciente para el `TauriAdapter` (paso 2),
   resuelta con el diseño espejo (punto 1): el adaptador lo sirve
   desde el espejo sql.js en vivo, sin pasar por IPC.
6. **Archivos/medios con tipos opacos y errores claros, nunca falsos
   éxitos.** `DirectoryRef` es una unión: `directory-handle` (web, el
   handle elegido) o `path` (nativo); el `WebAdapter` rechaza la
   variante por ruta. `readFile(entry)` resuelve dentro de la carpeta
   montada; `mediaUrl({ lessonId })` delega en `localMediaService` y
   `mediaUrl({ path })` resuelve dentro de la carpeta montada (la
   variante por ruta es lo que pedía el móvil: distinguir medio local
   de medio del hub sin persistir nunca la URL). Cuando no hay carpeta
   montada, no hay archivo vinculado o el usuario no tiene el medio,
   el adaptador lanza un error claro. `writeFile` usa el diálogo de
   guardar (`showSaveFilePicker`) con fallback a descarga, como hace
   hoy `exportSqliteFile`; cancelar el diálogo termina en silencio.
   `revokeMediaUrl` solo revoca URLs emitidas por el propio adaptador:
   una URL desconocida se ignora en vez de revocar algo que otro dueño
   pueda seguir usando.
7. **`getHubLanUrl()` devuelve `null` en web**, como decía el borrador.
8. **Los tipos compartidos viven en la interfaz.** `StorageState`,
   `StorageStatusReport` y `StaleWriteError` se movieron de
   `sqliteBridge.ts` a `platformAdapter.ts` (el bridge los re-exporta,
   así que los imports existentes siguen funcionando). `StaleWriteError`
   es parte del contrato — todos los adaptadores deben rechazar igual
   en conflicto CAS —, no un detalle web. La interfaz sigue sin importar
   `sqliteBridge.ts`.
9. **Fallo de inicio (decisión de la fase de enrutado).**
   `openDatabase()` rechaza con `DatabaseInitializationError` y la app
   lee `err.failure` (código, mensaje, `retryable`) como hacía con
   `dbBridge.init()`; además la interfaz expone `getInitState()` /
   `getInitFailure()` para los observadores que no capturan el rechazo.
   La taxonomía (`InitState`, `DbInitFailureCode`, `DbInitFailure`) se
   movió del bridge a la interfaz (el bridge la re-exporta): las
   clases de fallo son neutras de plataforma — un adaptador nativo
   puede informar de un archivo corrupto o un almacén no disponible
   igual que la web —, solo cambia la causa subyacente.
10. **Idioma del adaptador.** `setLanguage(lang)` entra en la interfaz
    (`WebAdapter` delega en `dbBridge.setDbLanguage`, que a su vez
    sincroniza el idioma de `StaleWriteError`): los mensajes de error
    del adaptador son parte del contrato y la app ya no importa el
    bridge para cambiarlos.
11. **Huecos revelados por el enrutado.** `getMountedDirectoryName()`
    (nombre de la carpeta montada para el distintivo de la vista de
    curso) y `revokeAllMediaUrls()` (liberar todas las URLs emitidas al
    salir de una vista) no existían y se añadieron a la interfaz; el
    `WebAdapter` los resuelve contra su carpeta montada y
    `localMediaService`. La lógica de escaneo/emparejamiento
    (`pickAndScanDirectory`, `remapLessons`/`relinkLessons`,
    `associateIndividualFile`) se queda en `localMediaService` como
    implementación web detrás de la superficie de archivos del
    adaptador (ver `frontend/src/platform/README.md`): es lógica de
    emparejamiento sobre una carpeta elegida, no un primitivo de
    almacenamiento, y el `TauriAdapter` la implementará contra un
    directorio nativo con `pickDirectory()` / `listDirectory()` /
    `readFile()`.

### Qué queda fuera de la interfaz (sigue en `dbBridge`)

- **`closeStorageConnection()` y `hasIndexedDB()`**: ciclo de vida del
  handle de IndexedDB y sonda web; no hay equivalente nativo.
- **`isValidSqliteBuffer()`**: ayudante puro de validación, no
  comportamiento de plataforma.

### Reglas de la interfaz

1. **La app nunca detecta la plataforma con `if (isTauri)` por el
   código.** Pregunta al adaptador (`adapter.kind`,
   `adapter.supportsDirectoryPick()`). Un `if` de plataforma en un
   componente es un fallo de diseño.
2. **Las reglas de dominio no se mueven.** SM-2, session scope
   (`lesson`/`resource`/`global`), títulos de notas derivados, CAS y
   validación antes de borrar siguen donde están; el adaptador solo
   cambia *dónde* viven los bytes.
3. **El contrato de backup no cambia.** JSON v2, `.sqlite` e import con
   fusión siguen funcionando igual en las tres plataformas; el
   adaptador solo aporta `exportDatabase`/`importDatabase`.
4. **La web sigue siendo la referencia.** Si algo funciona en web y no
   en Tauri (o al revés), es un bug del adaptador, no una diferencia
   aceptada.
5. **Migración de datos web → escritorio:** la primera vez que se abre
   la app Tauri, debe poder importar la base que hoy vive en IndexedDB
   (vía el export `.sqlite` o JSON que ya existe). No se pierde ni una
   lección al cambiar de plataforma.

### Orden de implementación (cuando toque)

1. ~~Extraer la interfaz y el `WebAdapter` del código actual, sin cambiar
   comportamiento (los tests actuales deben seguir en verde).~~ **Hecho
   en el paso 1 (rama `feat/data-adapter`):** interfaz en
   `frontend/src/platform/platformAdapter.ts`, `WebAdapter` en
   `webAdapter.ts` envolviendo `dbBridge` por composición, selector en
   `index.ts`. Sin tocar ningún punto de uso y sin cambiar
   comportamiento (suite en verde). **Fase de enrutado también hecha
   en la misma rama:** DAO, `exportImport`, ingesta local, corpus,
   `main.tsx`, `useAppData`, `App` y las vistas pasan por el adaptador;
   contrato cubierto por `frontend/tests/platform_adapter.test.ts`.
2. ~~`TauriAdapter` + comandos Rust + servidor del hub (§1).~~
   **Hecho en el paso 2 (rama `feat/tauri-hub`):** `TauriAdapter`
   con diseño espejo (ver punto 1 de los ajustes), `HubAdapter`
   cliente por `fetch`, 15 comandos Rust, servidor axum en 18731 con
   emparejamiento, panel del hub y aviso de migración. Suite
   1120/1120, `cargo check` / `cargo test` en verde, binario release
   + `.deb` / `.rpm` compilados en Linux.
3. ~~Release de prueba con updater (§2) y migración de datos web →
   escritorio (§4, regla 5).~~ **Migración hecha** (aviso de primera
   ejecución en Ajustes, reutilizando export/import); **release de
   prueba pendiente** (workflow en borrador sin probar, clave pública
   del updater como TODO, `icon.icns` pendiente).
4. Capacitor contra el mismo hub (su spike lo detalla).

## 5. Verificación hecha en este spike

- **Toolchain Rust: no disponible.** No hay `cargo`, `rustc` ni
  `rustup` en el PATH ni en `~/.cargo`/`~/.rustup` en este entorno.
  Por tanto **no se pudo compilar** el andamiaje. Para compilar hace
  falta instalar Rust (`rustup`, toolchain estable) y, en Linux,
  las dependencias de sistema de Tauri (`libwebkit2gtk-4.1-dev`,
  `libayatana-appindicator3-dev`, `librsvg2-dev`, entre otras; ver la
  guía oficial de Tauri v2 para Debian/Ubuntu).
- `tauri.conf.json` y `capabilities/default.json` validados como JSON.
- `npx @tauri-apps/cli info` (CLI 2.13.0, descargado con npx): leyó bien
  `tauri.conf.json` (`frontendDist: ../dist`, `devUrl:
  http://localhost:5173`, framework React) y detectó en `Cargo.toml`
  tauri 2 y los plugins updater 2, process 2 y opener 2. Falta todo el
  toolchain: `rustc`, `Cargo` y `rustup` no instalados, y tampoco las
  librerías de sistema `webkit2gtk-4.1` ni `rsvg2`. Sin eso no hay build.
- `npm run typecheck` y `npm test` en `frontend/` del worktree: la
  app no se tocó, así que deben seguir en verde (base 956 tests en
  `main` `c1bf7b9`).
- **Pendiente para la implementación real:** instalar el toolchain
  (`rustup`, toolchain estable) y las librerías de sistema,
  `npm install` (para `@tauri-apps/cli`; cuando el frontend empiece a
  llamar a comandos Tauri y al updater hará falta también
  `@tauri-apps/api` y `@tauri-apps/plugin-updater`), `npm run tauri:dev` y
  `npm run tauri:build` en Linux/Windows/macOS, generar la clave de
  firma y el `icon.icns`, escribir el workflow de release y hacer una
  release draft de prueba.

> **Actualización (paso 2):** el toolchain ya está instalado en este
> entorno (Rust 1.100.1 + librerías de sistema, 9 dic 2026),
> `@tauri-apps/api` está en `package.json`, el workflow existe como
> borrador y el build de Linux está hecho. Lo que sigue pendiente
> (clave de firma, `icon.icns`, release draft, Windows/macOS) está
> en la §6.

## 6. Paso 2: estado (rama `feat/tauri-hub`; contrato canónico en la
§4 de este documento y en `frontend/src/platform/README.md`)

Trabajo en paralelo de tres agentes en la misma rama; cada pieza tiene
su dueño y sus archivos. Lo que sigue es el estado de la UI + docs +
workflow; el adaptador TS y Rust llevan su propio estado en sus
archivos.

### Hecho (UI + docs + workflow)

- **Panel del hub** (`frontend/src/components/hub/HubPanel.tsx`):
  visible solo cuando `platformAdapter.kind === 'tauri'`. Muestra la
  URL LAN y el código de 6 dígitos de `platformAdapter.getHubLanUrl()`,
  botones de copiar (con fallback sin `navigator.clipboard`) y de
  regenerar el código, que llama al comando `hub_regenerate_code` a
  través del `invokeTauri` de `platform/tauriInvoke.ts` (contrato §7;
  la interfaz no tiene método de regenerar a propósito). Estados:
  cargando, error (sin hub), listo. Sin QR.
- **Sección en Ajustes** (`frontend/src/components/settings/HubSection.tsx`,
  montada en `SettingsView.tsx` justo después de la sección de base de
  datos): solo en escritorio, mismo criterio `kind === 'tauri'`.
- **Migración web → escritorio (primera ejecución)**: aviso en la
  sección del hub cuando la base nativa está vacía — conteo de lecciones
  = 0 tras `openDatabase()` (el `fresh` de `db_init` no llega a TS) y
  flag `localStorage` `crossedarts_tauri_migrated` para preguntar una
  sola vez. Tres acciones: importar base de la web (`.sqlite`, vía
  `importSqliteFile` → `platformAdapter.importDatabase`), importar
  backup JSON (vía `parseJsonBackupText` / `validateJsonBackup` /
  `importJsonBackup`, restauración total, correcta porque la base está
  vacía) y empezar de cero / con demo (solo cierra el aviso; la demo se
  carga desde el selector de demo que ya existe en la sección de base
  de datos). Reutiliza `exportImport.ts`, no reescribe la lógica.
- **Emparejamiento en el móvil** (`frontend/src/components/hub/HubPairing.tsx`,
  enganchado en `App.tsx` en la pantalla de fallo de inicio): cuando
  `openDatabase()` rechaza con código `hub-pairing`, la app muestra el
  campo de 6 dígitos y el botón de emparejar en vez del error genérico.
  El emparejamiento hace `POST /api/pair` en el mismo origen (el
  cliente del hub es servido por el propio hub) y guarda el token en
  `localStorage` (`crossedarts_hub_token`); al emparejar, reintenta el
  inicio. El código `hub-pairing` ya está en `DbInitFailureCode` y el
  `HubAdapter` lo emite (agente del adaptador).
- **i18n**: 32 claves nuevas bajo `hub.*` en los 6 idiomas
  (`es/en/de/fr/it/zh`), con traducciones reales.
- **Workflow de release**: `.github/workflows/tauri-release.yml`
  (borrador sin probar, ver §2).
- **Diseño espejo del `TauriAdapter`** (ver §4, punto 1): el
  adaptador mantiene un espejo sql.js vivo en el webview y sincroniza
  el archivo completo con Rust en los límites asíncronos
  (`openDatabase` = `db_init` + `db_export`; `persist()` =
  `db_import`); `db_exec` / `db_run` existen en Rust para el hub y el
  diagnóstico, pero el adaptador no los llama.
- **Retención de backups**: `store.rs` poda a las 5 últimas copias
  tras cada backup (`MAX_BACKUPS = 5`, con tests Rust); un backup por
  cada guardado ya no llena `~/CrossedArts`.
- **Build real de Tauri en Linux**: `npm run tauri:build` compilado
  en este entorno (binario release + `.deb` y `.rpm`); `cargo check`
  y `cargo test` en verde. Sin prueba en ejecución real (no hay
  servidor X aquí): el flujo de emparejamiento y la sincronización
  con el móvil están implementados pero no verificados en runtime.
- **Toolchain Rust disponible en este entorno** (desde el 9 dic 2026):
  `cargo`/`rustc` 1.100.1 estable vía rustup en `~/.cargo/bin` y
  librerías de sistema de Tauri v2 instaladas por apt
  (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`,
  `librsvg2-dev`, `build-essential`, `libxdo-dev`, `libssl-dev`). El
  lado Rust se compila de verdad (`cargo check`, `cargo test` y
  `npm run tauri:build` en verde en Linux).

### Pendientes del paso 2 (no hechos aquí)

- **QR de la dirección del hub**: el panel lo anota como pendiente
  (`hub.qrPending`); falta el componente de QR.
- **`icon.icns`**: `frontend/src-tauri/icons/icon.icns` sigue sin
  existir (hace falta macOS `iconutil` o `png2icns`). Sin él, el
  bundle de macOS falla.
- **Claves de firma**: generarlas y poner la pública en
  `tauri.conf.json` (sigue el TODO) y la privada como secretos de
  GitHub (`TAURI_SIGNING_PRIVATE_KEY` /
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). Nunca commitearlas.
- **Build en Windows/macOS y release draft**: el build de Linux ya
  está hecho (ver arriba); faltan Windows y macOS sin verificar y una
  release draft de prueba con el workflow borrador antes de anunciar
  ninguna versión.

## 7. Medios servidos por el hub (post-paso 2, rama `feat/hub-media`)

El hub no servía archivos: un cliente conectado veía los datos pero
ningún vídeo se reproducía, porque los medios viven como ficheros en
el PC y no había ruta para entregarlos. Esto lo cierra sin tocar el
modelo de almacenamiento:

- **La carpeta de medios es la de siempre**: la que el usuario elige
  en la app de escritorio con el selector nativo. Al elegirla, el
  comando `fs_pick_directory` la persiste en el sidecar
  (`crossedarts-meta.json`, campo `media_dir`) y el hub la lee de
  `HubState` **en cada petición**: elegir otra carpeta surte efecto
  sin reiniciar el servidor, y la carpeta sobrevive a reinicios de la
  app aunque el frontend aún no la haya vuelto a montar.
- **`GET /api/media`** (token Bearer): lista recursiva de la carpeta
  con la misma forma que el comando `fs_list_directory`
  (`{ rootName, files: [{ name, relativePath, kind }] }`); el walker
  es uno solo, compartido en `store.rs` (`list_directory_entries`),
  con la misma regla de contención (los symlinks que escapan no se
  listan). Sin carpeta elegida (o si la carpeta desapareció) responde
  404 `{ error: "no-media-dir" }`.
- **`GET /api/media/file/<ruta relativa>`**: sirve un archivo en
  streaming con `ServeFile` (tower-http): soporta **Range** (206,
  `Accept-Ranges: bytes`, `Content-Range`) para el seek de vídeo y
  pone el Content-Type por extensión. La ruta se canonicaliza y debe
  quedar bajo la raíz canonicalizada y ser un archivo: `..`, rutas
  absolutas y symlinks que escapan responden 404, sin filtrar qué
  existe fuera.
- **Autenticación**: el mismo token del emparejamiento. La lista
  exige la cabecera `Authorization: Bearer`; el archivo acepta
  además `?token=` en la query. **Compromiso consciente**: las
  etiquetas `<video>`/`<img>` no pueden poner cabeceras, así que la
  URL de reproducción lleva el token; puede quedar en el historial
  del navegador del cliente. Se acepta porque el hub es solo-LAN, de
  un único hogar, y el token muere al regenerar el código de
  emparejamiento. Ninguna otra ruta acepta el token por query.
- **Cliente**: `HubAdapter.mediaUrl()` replica el flujo del
  `TauriAdapter` — busca la lección en su espejo, pide la lista al
  hub, empareja con el matcher compartido (`mediaMatch.ts`) y
  construye la URL de streaming; la variante `{ path }` valida contra
  la lista sin filtrar, igual que escritorio. Nunca devuelve una URL
  sin comprobar que el archivo existe en la lista. El `CapacitorAdapter`
  en modo hub delega en el `HubAdapter`, así que el móvil queda
  cubierto sin cambios, y el cliente web servido por el propio hub
  también.
