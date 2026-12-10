/**
 * Comprobación de actualizaciones de la app de escritorio (updater de Tauri).
 *
 * La app nunca se actualiza sola en silencio: comprobar al arrancar solo OFRECE
 * la actualización (banner discreto / sección de Ajustes); descargar, instalar y
 * reiniciar son siempre gestos explícitos del usuario. Sin puente (web,
 * Capacitor) la máquina vive en `unsupported` y todo es un no-op: esas
 * superficies se actualizan por su propio canal (service worker, sideload).
 *
 * El puente se inyecta (platform/tauriUpdater.ts) para que la máquina se pruebe
 * con un fake, igual que createServiceWorkerUpdater. Mismo cuidado que allí:
 * un listener que lanza no rompe el ciclo, y dispose() hace que cualquier
 * finalización tardía sea ignorada.
 */
import type {
  AvailableUpdate,
  TauriUpdaterBridge,
  UpdateDownloadProgress
} from '../platform/tauriUpdater.ts';

export type AppUpdateStatus =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'installing'
  | 'installed'
  | 'error';

export interface AppUpdateState {
  status: AppUpdateStatus;
  /** Versión ofrecida por el servidor (solo en available/installing/installed). */
  availableVersion: string | null;
  /** Versión en ejecución, cuando un chequeo con actualización la ha reportado. */
  currentVersion: string | null;
  /** Progreso de la descarga en curso; null fuera de `installing`. */
  progress: UpdateDownloadProgress | null;
  /** Último error legible; la UI decide si lo enseña según el estado. */
  error: string | null;
}

export interface AppUpdater {
  /**
   * Comprueba si hay actualización. Con `silent: true` (arranque) un fallo
   * vuelve a `idle` sin dejar estado de error: nadie ha pedido nada todavía.
   */
  check(options?: { silent?: boolean }): Promise<void>;
  /** Descarga e instala la actualización disponible. No-op fuera de available/error-con-disponible. */
  install(): Promise<void>;
  /** Reinicia la app tras instalar. No-op fuera de installed. */
  restart(): Promise<void>;
  getState(): AppUpdateState;
  subscribe(listener: (state: AppUpdateState) => void): () => void;
  dispose(): void;
}

const INITIAL: AppUpdateState = {
  status: 'idle',
  availableVersion: null,
  currentVersion: null,
  progress: null,
  error: null
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** ¿Merece la pena emitir este progreso? Con tamaño conocido, solo al cambiar el
 * punto porcentual entero; sin tamaño, cada 256 KB. Evita un render por chunk. */
function progressWorthEmitting(
  last: UpdateDownloadProgress | null,
  next: UpdateDownloadProgress
): boolean {
  if (!last) return true;
  if (next.total !== null && last.total === next.total && next.total > 0) {
    return Math.floor((next.downloaded / next.total) * 100) !== Math.floor((last.downloaded / next.total) * 100);
  }
  if (next.total === null) {
    return next.downloaded - last.downloaded >= 256 * 1024 || next.downloaded === 0;
  }
  return true;
}

export function createAppUpdater(bridge: TauriUpdaterBridge | undefined): AppUpdater {
  const listeners = new Set<(state: AppUpdateState) => void>();
  let state: AppUpdateState = bridge ? { ...INITIAL } : { ...INITIAL, status: 'unsupported' };
  let pending: AvailableUpdate | null = null;
  let checking = false;
  let installing = false;
  let disposed = false;

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (err) {
        console.error('App update listener failed:', err);
      }
    }
  };

  const setState = (next: Partial<AppUpdateState>) => {
    state = { ...state, ...next };
    emit();
  };

  const check = async (options?: { silent?: boolean }): Promise<void> => {
    if (!bridge || disposed || checking || installing) return;
    checking = true;
    setState({ status: 'checking', error: null });
    try {
      const update = await bridge.checkForUpdate();
      if (disposed) return;
      pending = update;
      if (update) {
        setState({
          status: 'available',
          availableVersion: update.version,
          currentVersion: update.currentVersion,
          progress: null,
          error: null
        });
      } else {
        setState({
          status: 'up-to-date',
          availableVersion: null,
          progress: null,
          error: null
        });
      }
    } catch (err) {
      if (disposed) return;
      pending = null;
      if (options?.silent) {
        // Arranque: el fallo no es noticia; la sección de Ajustes puede reintentar.
        setState({ status: 'idle', availableVersion: null, progress: null, error: errorText(err) });
      } else {
        setState({ status: 'error', availableVersion: null, progress: null, error: errorText(err) });
      }
    } finally {
      checking = false;
    }
  };

  const install = async (): Promise<void> => {
    if (!bridge || disposed || installing || checking) return;
    // Reintentable tras un error de instalación: la versión disponible se conserva.
    if (!pending || (state.status !== 'available' && state.status !== 'error')) return;
    installing = true;
    let lastProgress: UpdateDownloadProgress | null = null;
    setState({ status: 'installing', progress: { downloaded: 0, total: null }, error: null });
    try {
      await bridge.downloadAndInstall((progress) => {
        if (disposed) return;
        if (progressWorthEmitting(lastProgress, progress)) {
          lastProgress = progress;
          setState({ progress });
        }
      });
      if (disposed) return;
      pending = null;
      setState({ status: 'installed', progress: null, error: null });
    } catch (err) {
      if (disposed) return;
      // `pending` se conserva a propósito: instalar de nuevo es el reintento.
      setState({ status: 'error', progress: null, error: errorText(err) });
    } finally {
      installing = false;
    }
  };

  const restart = async (): Promise<void> => {
    if (!bridge || disposed) return;
    if (state.status !== 'installed') return;
    try {
      await bridge.relaunch();
      // relaunch() reinicia el proceso: en la práctica no se vuelve de aquí.
    } catch (err) {
      if (disposed) return;
      // La actualización YA está instalada: se queda en installed con el error
      // visible y el botón de reinicio disponible para reintentar.
      setState({ error: errorText(err) });
    }
  };

  return {
    check,
    install,
    restart,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      try {
        listener(state);
      } catch (err) {
        console.error('App update listener failed:', err);
      }
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      listeners.clear();
    }
  };
}
