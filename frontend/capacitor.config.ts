import type { CapacitorConfig } from '@capacitor/cli';

/**
 * CrossedArts — shell móvil (Capacitor 9).
 *
 * El mismo build web que se despliega en GitHub Pages (`npm run build`
 * en `frontend/`, salida `dist/`) se empaqueta dentro de las apps
 * nativas de Android e iOS. La app es local-first: el WebView sirve los
 * assets locales y los datos viven en el dispositivo (SQLite WASM +
 * IndexedDB), igual que en el navegador.
 *
 * La conexión con el hub de escritorio (Tauri) NO se configura aquí:
 * el modo hub se resuelve en tiempo de ejecución a través del adaptador
 * de datos (ver `docs/tauri-hub.md`, documento canónico del adaptador,
 * y `docs/capacitor-mobile.md` para el diseño móvil). No hay `server.url`
 * porque el shell no depende del hub para arrancar.
 */
const config: CapacitorConfig = {
  appId: 'com.marodriguezd.crossedarts',
  appName: 'CrossedArts',
  webDir: 'dist',
  // Color de fondo del WebView mientras carga la app; coincide con el
  // lienzo claro de la app para evitar un destello blanco.
  backgroundColor: '#F6F7F9',
  server: {
    // Los assets locales se sirven con esquema https en Android, lo que
    // mantiene el contexto seguro que exigen IndexedDB y el resto de
    // APIs web que usa la app.
    androidScheme: 'https'
  }
};

export default config;
