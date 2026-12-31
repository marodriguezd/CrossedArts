
import type { PlatformAdapter } from './platformAdapter.ts';
import { webAdapter } from './webAdapter.ts';
import { tauriAdapter } from './tauriAdapter.ts';
import { hubAdapter } from './hubAdapter.ts';
import { capacitorAdapter } from './capacitorAdapter.ts';
import { capacitorPlugins } from './capacitorPlugins.ts';
import { tauriUpdater, type TauriUpdaterBridge } from './tauriUpdater.ts';
import { tauriHostWake, type HostWakeBridge } from './hostWake.ts';

export { WebAdapter, webAdapter } from './webAdapter.ts';
export { TauriAdapter, tauriAdapter } from './tauriAdapter.ts';
export { HubAdapter, hubAdapter, pairHub, HUB_TOKEN_STORAGE_KEY } from './hubAdapter.ts';
export { CapacitorAdapter, capacitorAdapter, CAPACITOR_MEDIA_FOLDER } from './capacitorAdapter.ts';
export {
  tauriUpdater,
  type AvailableUpdate,
  type TauriUpdaterBridge,
  type UpdateDownloadProgress
} from './tauriUpdater.ts';
export * from './platformAdapter.ts';

export const HUB_PORT = '18731';

// ÚNICO sitio donde se elige adapter por entorno (nunca un if de plataforma en un call
// site): Tauri → TauriAdapter; shell Capacitor nativo → CapacitorAdapter; servido por
// el hub en el puerto 18731 → HubAdapter; el resto → WebAdapter. resolveAdapterKind es
// la forma pura y testeable; el cliente hub reporta kind web porque PlatformKind no
// tiene miembro hub.
export type SelectedAdapter = 'tauri' | 'capacitor' | 'hub' | 'web';

export function resolveAdapterKind(
  isTauri: boolean,
  port: string,
  isCapacitorNative = false
): SelectedAdapter {
  if (isTauri) return 'tauri';
  if (isCapacitorNative) return 'capacitor';
  if (port === HUB_PORT) return 'hub';
  return 'web';
}

function isTauriWindow(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function isCapacitorNativeWindow(): boolean {
  return capacitorPlugins.isNativePlatform();
}

function isHubClientWindow(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.location !== 'undefined' &&
    window.location.port === HUB_PORT
  );
}

export const platformAdapter: PlatformAdapter = isTauriWindow()
  ? tauriAdapter
  : isCapacitorNativeWindow()
    ? capacitorAdapter
    : isHubClientWindow()
      ? hubAdapter
      : webAdapter;

export function getPlatformAdapter(): PlatformAdapter {
  return platformAdapter;
}

// Solo el shell Capacitor necesita entry point de emparejamiento propio: su hub vive en
// otro origen y el POST same-origin de la pantalla nunca lo alcanzaría. Undefined en el resto.
export const platformPairWithHub: ((code: string) => Promise<void>) | undefined =
  platformAdapter === capacitorAdapter
    ? (code: string) => capacitorAdapter.pairWithHub(code)
    : undefined;

// Solo el shell de escritorio puede actualizarse a sí mismo: web se actualiza por el
// service worker y el móvil por su canal de instalación. Undefined fuera de Tauri, y
// services/appUpdate.ts convierte ese undefined en una máquina en `unsupported` (no-op).
export const platformUpdater: TauriUpdaterBridge | undefined =
  platformAdapter === tauriAdapter ? tauriUpdater : undefined;

// Solo el shell de escritorio puede despertar al anfitrión de la biblioteca (V7b):
// el paquete mágico de Wake-on-LAN es broadcast UDP y los navegadores no pueden
// emitirlo. Undefined fuera de Tauri, y el componente de despertar convierte ese
// undefined en el aviso honesto de la carcasa en vez de fingir un envío.
export const platformHostWake: HostWakeBridge | undefined =
  platformAdapter === tauriAdapter ? tauriHostWake : undefined;
