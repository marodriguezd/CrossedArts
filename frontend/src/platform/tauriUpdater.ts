// Puente del updater de escritorio: mismo patrón inyectable que tauriInvoke.ts /
// capacitorPlugins.ts / qrScanner.ts. Aquí no hay política (cuándo comprobar ni qué
// mostrar es de services/appUpdate.ts): solo se reenvía al plugin oficial y se
// normaliza su evento de descarga a { downloaded, total }.
//
// El objeto Update del plugin es un recurso Rust con estado (su rid vive en el
// backend), así que no puede viajar por la interfaz: el puente guarda la
// actualización pendiente del último checkForUpdate() y la cierra al descartarla
// o al sustituirla por otro chequeo. Los imports del plugin son dinámicos: el
// código de escritorio no entra en el arranque web ni en el runner de tests.
export interface AvailableUpdate {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
}

export interface UpdateDownloadProgress {
  downloaded: number;
  /** null cuando el servidor no anuncia el tamaño (sin Content-Length). */
  total: number | null;
}

export interface TauriUpdaterBridge {
  /** Busca una actualización en el endpoint configurado; null = ya estás en la última. */
  checkForUpdate(): Promise<AvailableUpdate | null>;
  /** Descarga e instala la actualización pendiente del último checkForUpdate(). */
  downloadAndInstall(onProgress?: (progress: UpdateDownloadProgress) => void): Promise<void>;
  /** Reinicia la app para ejecutar la versión recién instalada. */
  relaunch(): Promise<void>;
}

type PluginUpdate = {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  downloadAndInstall: (
    onEvent?: (event: {
      event: 'Started' | 'Progress' | 'Finished';
      data: { contentLength?: number; chunkLength?: number };
    }) => void
  ) => Promise<void>;
  close: () => Promise<void>;
};

let pendingUpdate: PluginUpdate | null = null;

async function loadCheck(): Promise<(options?: { timeout?: number }) => Promise<PluginUpdate | null>> {
  const mod = await import('@tauri-apps/plugin-updater');
  return mod.check as (options?: { timeout?: number }) => Promise<PluginUpdate | null>;
}

async function closePending(): Promise<void> {
  const stale = pendingUpdate;
  pendingUpdate = null;
  if (stale) {
    try {
      await stale.close();
    } catch {
      // El recurso puede estar ya liberado en Rust: cerrar es higiene, no contrato.
    }
  }
}

export const tauriUpdater: TauriUpdaterBridge = {
  async checkForUpdate() {
    const check = await loadCheck();
    const update = await check();
    await closePending();
    if (!update) return null;
    pendingUpdate = update;
    return {
      version: update.version,
      currentVersion: update.currentVersion,
      date: update.date,
      body: update.body
    };
  },

  async downloadAndInstall(onProgress) {
    const update = pendingUpdate;
    if (!update) throw new Error('no pending update: checkForUpdate() must run first');
    let downloaded = 0;
    let total: number | null = null;
    await update.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = typeof event.data.contentLength === 'number' ? event.data.contentLength : null;
        onProgress?.({ downloaded: 0, total });
      } else if (event.event === 'Progress') {
        downloaded += typeof event.data.chunkLength === 'number' ? event.data.chunkLength : 0;
        onProgress?.({ downloaded, total });
      } else if (event.event === 'Finished') {
        onProgress?.({ downloaded: total ?? downloaded, total });
      }
    });
    // Instalada: el recurso ya no sirve (su rid queda consumido por la instalación).
    if (pendingUpdate === update) pendingUpdate = null;
  },

  async relaunch() {
    const mod = await import('@tauri-apps/plugin-process');
    await mod.relaunch();
  }
};
