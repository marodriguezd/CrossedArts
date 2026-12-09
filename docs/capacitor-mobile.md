# CrossedArts móvil — diseño del shell Capacitor

> **Estado: spike (andamiaje y diseño).** Esta rama (`feat/spike-capacitor-mobile`)
> solo añade archivos nuevos y dependencias declaradas; no toca ni una línea
> del código de la app. La implementación real (cablear el adaptador de
> datos en la app, primera build en dispositivo, sincronización con el hub)
> se hace cuando los trabajos paralelos sobre la capa de datos estén
> fusionados (puntos 3, 5 y 7 de la auditoría).
>
> El diseño del **adaptador de datos es canónico en `docs/tauri-hub.md`**
> (rama `feat/spike-tauri-desktop`, spike de Tauri en paralelo). Este
> documento no define una segunda interfaz: solo recoge lo que el móvil
> necesita de ese adaptador. En este worktree `docs/tauri-hub.md` aún no
> existe porque el spike de Tauri se está escribiendo en paralelo; la
> referencia es al documento que produce esa rama.

## Qué hay en esta rama

- `frontend/capacitor.config.ts` — configuración del shell Capacitor.
- `frontend/package.json` — dependencias declaradas (no instaladas aquí):
  `@capacitor/core`, `@capacitor/android`, `@capacitor/ios` y, en
  devDependencies, `@capacitor/cli`. Falta correr `npm install` en una
  máquina con red para materializarlas y actualizar `package-lock.json`.
- `frontend/android/` — proyecto nativo Android generado con
  `npx cap add android` (Capacitor 9.1.1).
- `frontend/ios/` — proyecto nativo iOS generado con `npx cap add ios`
  (Capacitor 9.1.1). Generar el proyecto no necesita Xcode; compilarlo sí,
  y solo en un Mac.
- `.gitignore` — artefactos de build y firma de Android/iOS. Los assets web
  copiados (`android/app/src/main/assets/public`, `ios/App/App/public`) ya
  los ignora el `.gitignore` generado dentro de `android/app/`; se
  regeneran con `npx cap sync` y no se confirman.

## Decisiones

| Decisión | Valor | Notas |
|---|---|---|
| Framework móvil | Capacitor 9.1.1 | Maduro para Android/iOS; Tauri Mobile está más verde (ver `docs/tauri-hub.md`) |
| `appId` | `app.crossedarts` | **Provisional.** Debe ser único en las tiendas; se puede cambiar antes de la primera publicación, no después sin migraciones |
| `appName` | `CrossedArts` | Nombre visible |
| `webDir` | `dist` | El mismo build de Vite que se despliega en GitHub Pages; no hay un build web distinto para móvil |
| Android mínimo | API 26 (Android 8.0) | `minSdkVersion = 26` en el proyecto generado; target/compile SDK 37 |
| iOS mínimo | iOS 16.0 | `IPHONEOS_DEPLOYMENT_TARGET = 16.0`; familia 1,2 (iPhone y iPad) |

El shell es una envoltura fina: el WebView sirve los assets locales del
`dist/` copiado al proyecto nativo. No hay `server.url` en la configuración
a propósito: el móvil **no depende del hub para arrancar**.

## Cómo se conecta el móvil al hub

El modelo es: **PC con Tauri = hub autohosteado** (sirve la app y guarda
la verdad de los datos en la red local); **móvil/iPad = cliente** que se
conecta a él. Hay dos modos posibles; la decisión final es de la
implementación y depende del adaptador canónico.

### Modo A (recomendado): shell local + sincronización

- La app móvil es una copia local completa: misma UI, misma base
  (SQLite WASM + IndexedDB dentro del WebView), funciona sin conexión.
- Cuando el hub está alcanzable, el móvil sincroniza con él (export/import
  con fusión por debajo, o el protocolo de sync que defina el adaptador).
- Ventajas: offline real; Clara puede estudiar en el móvil sin Wi-Fi y
  todo se pone al día al llegar a casa; el móvil nunca se queda en blanco
  si el PC está apagado.
- Es el modo coherente con que CrossedArts sea local-first.

### Modo B (alternativa): cliente ligero

- El WebView del móvil carga directamente la URL del hub
  (`http://<ip-del-pc>:<puerto>`) y no guarda nada en local.
- Ventajas: cero sincronización, siempre se ve lo del PC.
- Inconvenientes: sin PC no hay app; Capacitor no permite cambiar
  `server.url` en tiempo de ejecución de serie — haría falta un plugin
  nativo pequeño que recargue el WebView con la URL del hub, o fijar la
  URL en la configuración en cada instalación.
- Queda como alternativa si el modo A resulta demasiado complejo; no es
  la recomendación inicial.

### Red

- **En casa:** misma Wi-Fi; el móvil abre `http://<ip-del-pc>:<puerto>`.
  El hub va por HTTP en la red local, así que hacen falta dos ajustes
  pendientes: en Android, una `networkSecurityConfig` (o
  `usesCleartextTraffic`) que permita el tráfico claro hacia la IP del
  hub; en iOS, una excepción ATS para esa IP. Mejor aún si el hub acaba
  sirviendo HTTPS con certificado local, pero eso es trabajo del hub.
- **Descubrimiento del hub:** pendiente. Opciones: escribir la IP a mano
  en Ajustes (primera versión), o descubrimiento automático por
  mDNS/Bonjour (`_crossedarts._tcp`) cuando el hub lo anuncie.
- **Fuera de casa:** por VPN (Tailscale) o túnel; no se expone el hub a
  internet directamente.

## Qué necesita el shell móvil del adaptador

El adaptador (canónico en `docs/tauri-hub.md`) es la interfaz única de
`storage + archivos + medios` que la app usa en web, escritorio y móvil.
El móvil le pide, además de lo común:

1. **Archivos sin File System Access API.** Esa API no existe en
   WKWebView (iOS) ni en el WebView de Android. En móvil, el acceso a
   archivos pasa por el plugin **Filesystem de Capacitor** (y File Picker
   para elegir/importar desde el dispositivo o la galería). El adaptador
   debe esconder esa diferencia: la app pide "elegir carpeta / leer
   archivo" y el adaptador resuelve con la API del navegador, con Rust
   (Tauri) o con el plugin (Capacitor) según la plataforma.
2. **Medios locales en el dispositivo.** Los vídeos/audios de las
   lecciones pueden vivir en el móvil (importados desde Archivos/Fotos)
   o servirse desde el hub; el adaptador debe distinguir "medio local"
   de "medio remoto del hub" y no persistir nunca URLs `blob:` en
   SQLite (misma regla que en web).
3. **Almacenamiento local cuando no hay hub.** En modo A el móvil es
   autónomo: SQLite WASM + IndexedDB funcionan dentro del WebView
   (contexto seguro: esquema `https` en Android, `capacitor://` en
   iOS). El service worker de la web no es necesario en el shell — los
   assets ya van empaquetados — pero hay que verificar en dispositivo
   que nada del arranque depende de él.
4. **Detección de conectividad.** El plugin **Network** dice si hay red
   y si el hub responde; la UI debe mostrar "sin conexión con el hub,
   trabajando en local" en vez de fallar en silencio.
5. **Preferencias y ajustes del dispositivo.** El plugin
   **Preferences** guarda cosas como la URL del hub, el último hub
   conocido o el modo (local / hub) sin tocar `localStorage` de la web.
6. **Regla de conflictos.** Cuando el móvil y el hub divergen (p. ej.
   Clara repasa en el móvil sin Wi-Fi y Miguel edita en el PC), alguien
   tiene que decidir. Propuesta inicial: el hub manda y el móvil
   conserva copia local; la regla definitiva la fija el adaptador
   canónico, no este documento.

## Plugins previstos (no instalados todavía)

Se añaden en la implementación real, cuando el adaptador los necesite:

- `@capacitor/filesystem` — archivos y medios en el dispositivo.
- `@capacitor/preferences` — URL del hub, modo local/hub, ajustes.
- `@capacitor/network` — detectar red y disponibilidad del hub.
- `@capacitor/app` — ciclo de vida (pasar a segundo plano, volver).
- `@capacitor/share` — compartir/exportar backups desde el móvil.
- `@capacitor/splash-screen` — pantalla de arranque nativa.
- `@capacitor/status-bar` — integrar la barra de estado con el tema.

## Distribución

- **En casa, sin tiendas (primer paso):** Android se instala con el APK
  generado en Android Studio (o `npx cap run android`) y iOS con Xcode
  en los dispositivos propios. No hace falta publicar nada para que
  Clara lo use.
- **Tiendas (paso posterior):** Google Play y App Store exigen cuentas
  de desarrollador, firma de release (el `.keystore` de Android y los
  certificados de Apple **nunca** se confirman; van en `.gitignore`) y
  la revisión de cada tienda. No es necesario para el uso en casa.

## Comandos (implementación real)

```bash
cd frontend
npm install          # materializa las dependencias Capacitor y actualiza package-lock.json
npm run build        # genera dist/ (el mismo build que GitHub Pages)
npx cap sync         # copia dist/ a android/ e ios/ y actualiza los plugins
npx cap open android # abre el proyecto en Android Studio
npx cap open ios     # abre el proyecto en Xcode (solo en Mac)
npx cap run android  # compila e instala en un dispositivo/emulador
```

Requisitos: Android Studio con SDK 37 para Android; Xcode 16 en un Mac
para iOS (iOS no se puede compilar en Linux). En este sandbox no hay ni
Android SDK ni Xcode, por eso los proyectos se generaron pero no se
compilaron; la primera build real se hace en una máquina con las
herramientas instaladas.

## Pendientes para la implementación real (en orden)

1. Adaptador de datos canónico (rama Tauri) y su integración en la app.
2. Cablear el adaptador en el shell móvil: Filesystem en vez de File
   System Access API; Preferences para la URL del hub; Network para el
   estado de conexión.
3. Decidir modo A (recomendado) o modo B y documentarlo en el adaptador.
4. `npm install`, `npm run build`, `npx cap sync` y primera build en
   Android Studio; probar en un dispositivo real (arranque offline,
   IndexedDB, importación de un vídeo desde Archivos).
5. Primera build iOS en un Mac y prueba en iPad.
6. Hub: endpoint de sincronización en el servidor Tauri y descubrimiento
   mDNS; ajustes de cleartext/ATS para la URL del hub.
7. Regla de conflictos móvil ↔ hub (la fija el adaptador).
8. Distribución: APK/IPA para uso en casa; tiendas solo si se decide
   publicar.
