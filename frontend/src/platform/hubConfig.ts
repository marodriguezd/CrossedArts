
import type { CapacitorPlugins } from './capacitorPlugins.ts';
import { HUB_TOKEN_STORAGE_KEY } from './hubAdapter.ts';

// La URL del hub vive en Capacitor Preferences (almacén nativo, no localStorage) y su
// mera presencia es el interruptor de modo: configurada → CapacitorAdapter contra el hub;
// ausente → 100% local en el dispositivo. El token NO va aquí: vive donde lo guardan
// todos los clientes hub (localStorage, HUB_TOKEN_STORAGE_KEY en hubAdapter.ts), para
// que la pantalla de emparejamiento y el adapter coincidan. Todo el módulo recibe el
// puente de plugins por parámetro, para testear con fakes.
export const HUB_URL_PREFERENCE_KEY = 'crossedarts_hub_url';

export interface HubConfig {
  hubUrl: string | null;
}

// Acepta las formas que la app de escritorio muestra y un usuario teclea (host:puerto,
// con esquema, con slash o path pegado); el resultado es siempre el origen pelado: la
// API del hub vive en su raíz, así que cualquier path se descarta a propósito.
export function normalizeHubUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  return `${url.protocol}//${url.host}`;
}

// Un valor guardado que ya no parsea cuenta como «sin hub»: la app debe poder arrancar
// siempre en modo local.
export async function loadHubConfig(plugins: CapacitorPlugins): Promise<HubConfig> {
  const raw = await plugins.prefGet(HUB_URL_PREFERENCE_KEY);
  if (!raw) return { hubUrl: null };
  return { hubUrl: normalizeHubUrl(raw) };
}

export async function saveHubUrl(plugins: CapacitorPlugins, hubUrl: string): Promise<void> {
  await plugins.prefSet(HUB_URL_PREFERENCE_KEY, hubUrl);
}

export async function clearHubConfig(plugins: CapacitorPlugins): Promise<void> {
  await plugins.prefRemove(HUB_URL_PREFERENCE_KEY);
}

export interface HubStatusProbe {
  reachable: boolean;
  paired: boolean;
  revision: number | null;
}

// Un fallo de red (sin ruta, rechazado, timeout) es reachable: false, nunca un throw:
// Ajustes muestra «hub no alcanzable». Sin token, el hub responde 401, que igualmente
// prueba la alcanzabilidad.
export async function fetchHubStatus(
  baseUrl: string,
  token: string | null,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<HubStatusProbe> {
  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/api/status`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
  } catch {
    return { reachable: false, paired: false, revision: null };
  }
  if (res.status === 401) return { reachable: true, paired: false, revision: null };
  if (!res.ok) return { reachable: true, paired: false, revision: null };
  try {
    const body = (await res.json()) as { revision?: unknown; paired?: unknown };
    return {
      reachable: true,
      paired: body.paired === true,
      revision: typeof body.revision === 'number' ? body.revision : null
    };
  } catch {
    return { reachable: true, paired: false, revision: null };
  }
}

export function readHubToken(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(HUB_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function clearHubToken(
  storage: Pick<Storage, 'removeItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null
): void {
  if (!storage) return;
  try {
    storage.removeItem(HUB_TOKEN_STORAGE_KEY);
  } catch {
  }
}
