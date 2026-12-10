# CrossedArts móvil — diseño del shell Capacitor

> **Estado: adaptador implementado (rama `feat/capacitor-adapter`).**
> El `CapacitorAdapter` está cableado en el selector de plataforma, el
> modo hub del móvil funciona contra el `HubAdapter` existente y la
> sección de Ajustes para configurar el hub está en la app. Quedan
> pendientes de verificación real: la compilación nativa (en este
> entorno no hay Android SDK ni Xcode) y la prueba en un dispositivo.
> El detalle está en «Estado de la implementación» y «Pendientes».
>
> El diseño del **adaptador de datos es canónico en `docs/tauri-hub.md`**
> §4 y `frontend/src/platform/README.md`. Este documento no define una
> segunda interfaz: solo recoge lo que el móvil necesita de ese
> adaptador y cómo se resolvió.

## Qué hay en el repo

- `frontend/capacitor.config.ts` — configuración del shell Capacitor.
- `frontend/package.json` — `@capacitor/core`, `@capacitor/android`,
  `@capacitor/ios` y, en devDependencies, `@capacitor/cli` (Capacitor
  9.1.1), más los tres plugins que usa el adaptador:
  `@capacitor/filesystem`, `@capacitor/preferences` y
  `@capacitor/network` (línea 9.x, instalados y en `package-lock.json`).
- `frontend/android/` — proyecto nativo Android generado con
  `npx cap add android` (Capacitor 9.1.1), con la
  `networkSecurityConfig` del hub (ver «Red»).
- `frontend/ios/` — proyecto nativo iOS generado con
  `npx cap add ios` (Capacitor 9.1.1), con la excepción ATS de red
  local en `Info.plist`. Generar el proyecto no necesita Xcode;
  compilarlo sí, y solo en un Mac.
- `frontend/src/platform/capacitorAdapter.ts` — el adaptador del shell
  (ver «Estado de la implementación»).
- `.gitignore` — artefactos de build y firma de Android/iOS. Los assets web
  copiados (`android/app/src/main/assets/public`, `ios/App/App/public`) ya
  los ignora el `.gitignore` generado dentro de `android/app/`; se
  regeneran con `npx cap sync` y no se confirman.

## Decisiones

| Decisión | Valor | Notas |
|---|---|---|
| Framework móvil | Capacitor 9.1.1 | Maduro para Android/iOS; Tauri Mobile está más verde (ver `docs/tauri-hub.md`) |
| `appId` | `com.marodriguezd.crossedarts` | Patrón estándar de Miguel (`com.marodriguezd.<app>`), fijado antes de la primera publicación; cambiarlo después haría que la app se instalara como nueva, sin migrar datos |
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
conecta a él. Se implementó el **modo A**; el modo B queda descartado
como vía inicial.

### Modo A (implementado): shell local + sincronización con el hub

- La app móvil es una copia local completa: misma UI, misma base
  (SQLite WASM + IndexedDB dentro del WebView), funciona sin conexión.
- El modo se decide al abrir la base de datos: si hay una URL de hub
  guardada en Preferences, el adaptador delega la base de datos en el
  `HubAdapter` existente (sincronización de base completa por
  `GET`/`POST /api/database` con revisión; es el mismo protocolo que
  usa el cliente web del hub). Sin URL guardada, todo es local.
- Ventajas: offline real; Clara puede estudiar en el móvil sin Wi-Fi y
  todo se pone al día al llegar a casa; el móvil nunca se queda en blanco
  si el PC está apagado.
- Es el modo coherente con que CrossedArts sea local-first.
- **Regla de conflictos (la del adaptador canónico):** el hub manda.
  Si la revisión del servidor se movió, `persist()` rechaza con
  `StaleWriteError` y el cliente recarga la copia del hub; no hay
  fusión automática. En modo hub el móvil no conserva carpeta de
  medios local: los medios los sirve el hub (pendiente en el servidor,
  ver «Pendientes»).

### Modo B (descartado como vía inicial): cliente ligero

- El WebView del móvil carga directamente la URL del hub
  (`http://<ip-del-pc>:<puerto>`) y no guarda nada en local.
- Ventajas: cero sincronización, siempre se ve lo del PC.
- Inconvenientes: sin PC no hay app; Capacitor no permite cambiar
  `server.url` en tiempo de ejecución de serie — haría falta un plugin
  nativo pequeño que recargue el WebView con la URL del hub, o fijar la
  URL en la configuración en cada instalación.
- No es la recomendación; se documenta por si el modo A no bastara.

### Red

- **En casa:** misma Wi-Fi; el móvil abre `http://<ip-del-pc>:18731`.
  El hub va por HTTP en la red local, así que los dos ajustes ya están
  hechos: en Android, `android/app/src/main/res/xml/network_security_config.xml`
  permite tráfico claro en la configuración base — no puede acotarse
  por dominio porque la dirección del hub la escribe el usuario y
  cambia en cada red doméstica; es un compromiso deliberado y
  documentado en el propio archivo — y en iOS, `Info.plist` declara
  `NSAppTransportSecurity` → `NSAllowsLocalNetworking`, que solo
  relaja ATS para la red local. Mejor aún si el hub acaba sirviendo
  HTTPS con certificado local, pero eso es trabajo del hub.
- **Descubrimiento del hub:** la primera versión es manual — la URL se
  escribe en Ajustes (sección «Hub en el móvil») junto con el código de
  emparejamiento de 6 dígitos. El descubrimiento automático por
  mDNS/Bonjour (`_crossedarts._tcp`) sigue pendiente: el hub aún no lo
  anuncia.
- **Fuera de casa:** por VPN (Tailscale) o túnel; no se expone el hub a
  internet directamente.

## Qué necesita el shell móvil del adaptador

El adaptador (canónico en `docs/tauri-hub.md`) es la interfaz única de
`storage + archivos + medios` que la app usa en web, escritorio y móvil.
El móvil le pide, además de lo común:

1. **Archivos sin File System Access API.** Esa API no existe en
   WKWebView (iOS) ni en el WebView de Android. En móvil, el acceso a
   archivos pasa por el plugin **Filesystem de Capacitor**. El plugin
   no ofrece un selector de carpeta nativo, así que el «pick» del
   adaptador monta una carpeta fija de la app, `CrossedArts` dentro de
   Documentos (se crea si no existe), y el usuario deja ahí sus vídeos
   con el gestor de archivos del sistema. El adaptador esconde la
   diferencia: la app pide "elegir carpeta / leer archivo" y el
   adaptador resuelve con la API del navegador, con Rust (Tauri) o con
   el plugin (Capacitor) según la plataforma.
2. **Medios locales en el dispositivo.** Los vídeos/audios de las
   lecciones pueden vivir en el móvil (en la carpeta anterior) o
   servirse desde el hub; el adaptador distingue "medio local" de
   "medio remoto del hub" (en modo hub delega y hoy el hub aún no sirve
   medios) y no persiste nunca URLs `blob:` en SQLite (misma regla que
   en web). Las URLs locales se generan con `Filesystem.getUri` +
   `Capacitor.convertFileSrc`, nunca se guardan.
3. **Almacenamiento local cuando no hay hub.** En modo A el móvil es
   autónomo: SQLite WASM + IndexedDB funcionan dentro del WebView
   (contexto seguro: esquema `https` en Android, `capacitor://` en
   iOS). El service worker de la web no es necesario en el shell — los
   assets ya van empaquetados — pero hay que verificar en dispositivo
   que nada del arranque depende de él.
4. **Detección de conectividad.** El plugin **Network** dice si hay
   red; la sección de Ajustes lo combina con una sonda a
   `/api/status` del hub y muestra el estado real (conectado, hub no
   alcanzable, sin red, token no aceptado) en vez de fallar en
   silencio. Un hub configurado pero apagado se muestra como tal: no
   hay repliegue silencioso a local, porque eso partiría los datos en
   dos.
5. **Preferencias y ajustes del dispositivo.** El plugin
   **Preferences** guarda la URL del hub; su sola presencia ES el
   interruptor de modo. El token de emparejamiento sigue en
   `localStorage` bajo la misma clave que usan todos los clientes del
   hub (`crossedarts_hub_token`), porque el `HubAdapter` compartido lo
   lee de ahí.
6. **Regla de conflictos.** La fija el adaptador canónico: el hub
   manda (ver «Modo A»).

## Estado de la implementación

- `frontend/src/platform/capacitorPlugins.ts` — puente inyectable sobre
  los plugins (Filesystem, Preferences, Network y `convertFileSrc`),
  con los bytes normalizados (el plugin habla en base64; el resto de la
  app, en `Uint8Array`). Mismo patrón que `tauriInvoke.ts`.
- `frontend/src/platform/hubConfig.ts` — la URL del hub en Preferences
  (`crossedarts_hub_url`), normalización de lo que el usuario escribe
  (añade `http://` si falta, descarta rutas), sonda de estado a
  `/api/status` y helpers del token.
- `frontend/src/platform/capacitorAdapter.ts` — `CapacitorAdapter`
  (`kind: 'capacitor'`). En local compone el `WebAdapter` para la base
  de datos y pone los archivos/medios por el plugin Filesystem; en
  modo hub delega base de datos y medios en un `HubAdapter`
  construido con la URL configurada. `writeFile` y la exportación de
  recuperación escriben en Documentos vía Filesystem en ambos modos
  (las descargas DOM no hacen nada en un WebView).
- `frontend/src/platform/mediaMatch.ts` — el emparejador de medios por
  niveles, extraído del adaptador Tauri para compartirlo sin cambios
  de comportamiento.
- Selector (`frontend/src/platform/index.ts`): Tauri → Capacitor →
  hub → web, con `resolveAdapterKind(isTauri, port, isCapacitorNative)`.
  Fuera del selector no hay ningún `if` de plataforma nuevo.
  `platformPairWithHub` expone el emparejamiento contra la URL
  configurada para la pantalla de emparejamiento de `App.tsx` (su POST
  same-origin no puede alcanzar un hub en otro origen desde el shell).
- Ajustes: `MobileHubSection` (solo se renderiza si el adaptador
  seleccionado es el de Capacitor) con el formulario de conexión
  (URL + código; empareja primero y solo guarda la URL si el código es
  aceptado), el estado de la conexión en modo hub y el botón de
  desconexión. Textos `hub.mobile.*` en los 6 idiomas.
- `npx cap sync` pasa limpio en android e ios con los tres plugins.

## Plugins

Instalados (los que usa el adaptador):

- `@capacitor/filesystem` — archivos y medios en el dispositivo.
- `@capacitor/preferences` — URL del hub (el interruptor de modo).
- `@capacitor/network` — detectar red para el estado de conexión.

Previstos, aún no instalados (pulido del shell, no los necesita el
adaptador):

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

## Comandos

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
Android SDK ni Xcode, por eso los proyectos se generaron y se
sincronizaron pero no se compilaron; la primera build real se hace en
una máquina con las herramientas instaladas.

## Pendientes

1. **Compilación nativa y prueba en dispositivo real** (bloqueante
   para dar el móvil por bueno): primera build en Android Studio;
   probar arranque offline, IndexedDB dentro del WebView, que nada del
   arranque dependa del service worker, importación de un vídeo a la
   carpeta `CrossedArts` de Documentos y reproducción, y el flujo
   completo contra un hub real (emparejar, estudiar, desconectar).
   Primera build iOS en un Mac y prueba en iPad.
2. **Medios servidos por el hub:** ~~en modo hub, `mediaUrl` delega en
   el `HubAdapter`, que hoy rechaza los medios locales; falta que el
   servidor del hub sirva los archivos de medios (trabajo del hub, no
   de este adaptador).~~ **Hecho** (rama `feat/hub-media`): el hub
   sirve la carpeta de medios del PC con streaming y Range, y el
   `HubAdapter` resuelve los medios contra él; el contrato está en
   `docs/tauri-hub.md` §7.
3. **Selector de carpeta nativo:** el plugin Filesystem no tiene
   picker; si se quiere elegir carpeta de verdad haría falta un plugin
   de file picker. De momento, carpeta fija `CrossedArts` en
   Documentos.
4. **Descubrimiento mDNS** del hub (`_crossedarts._tcp`) para no
   escribir la IP a mano; el hub aún no lo anuncia.
5. **Plugins de pulido del shell:** `@capacitor/app`, `share`,
   `splash-screen` y `status-bar` (ver «Plugins»).
6. **Distribución:** APK/IPA para uso en casa; tiendas solo si se
   decide publicar.
