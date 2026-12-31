import { invokeTauri } from './tauriInvoke.ts';
import { isBackendDeviceRejection, type BackendLibraryStatus } from './backend.ts';

// El despertar del anfitrión (V7b de la visión): con el anfitrión
// dormido se hojea la copia ligera, y al querer reproducir se le
// despierta por Wake-on-LAN. El paquete mágico es broadcast UDP y
// los navegadores no pueden emitirlo: el envío es de la carcasa de
// escritorio (el comando Rust `wake_host`), y este módulo es el
// puente — fuera de Tauri no hay puente (`platformHostWake` en
// `platform/index.ts` es undefined) y la vista lo dice con
// honestidad en vez de fingir un envío. La MAC que se despierta es
// la aprendida del estado del anfitrión (V7a/V7b, en
// `platform/backend.ts`): sin MAC aprendida no hay nada que ofrecer.

/** El puente de despertar de una carcasa que SÍ puede emitir el
 * paquete mágico. La validación de la MAC y la construcción del
 * paquete viven en el Rust; aquí solo se cruza la frontera. */
export interface HostWakeBridge {
  wakeHost(mac: string): Promise<void>;
}

export const tauriHostWake: HostWakeBridge = {
  async wakeHost(mac: string): Promise<void> {
    await invokeTauri('wake_host', { mac });
  }
};

/** El resultado de intentar despertar: `sent` cuando la carcasa
 * emitió el paquete, `unsupported` cuando esta carcasa no puede
 * emitirlo (no hay puente). Un fallo del propio envío (el socket,
 * una MAC que el Rust rechaza) se propaga: quien llama decide, y el
 * veredicto último lo da siempre el sondeo de espera. */
export type HostWakeAttempt = 'sent' | 'unsupported';

export async function attemptHostWake(bridge: HostWakeBridge | undefined, mac: string): Promise<HostWakeAttempt> {
  if (!bridge) return 'unsupported';
  await bridge.wakeHost(mac);
  return 'sent';
}

/** Cómo quedó un sondeo del estado del anfitrión: respondió
 * (`connected`), no respondió (`unreachable` — red caída, anfitrión
 * apagado o dormido) o respondió rechazando a ESTE dispositivo
 * (`rejected`, el 401 del guard). La distinción manda en la oferta:
 * un rechazo no es sueño y no se ofrece despertar contra él. */
export type HostProbeOutcome = 'connected' | 'unreachable' | 'rejected';

export function classifyProbeError(err: unknown): HostProbeOutcome {
  return isBackendDeviceRejection(err) ? 'rejected' : 'unreachable';
}

/** ¿Se ofrece el despertar? Solo ante el estado exacto de la
 * decisión de la visión: el sondeo dice «no alcanzable» Y hay una
 * MAC aprendida que despertar. Sin MAC no hay botón: no se finge. */
export function shouldOfferWake(outcome: HostProbeOutcome, learnedMac: string | null): boolean {
  return outcome === 'unreachable' && learnedMac !== null;
}

export type HostWakePollResult = 'awake' | 'timeout' | 'rejected' | 'cancelled';

export interface HostWakePollOptions {
  /** Cada cuánto se vuelve a sondear el estado (defecto: 3 s). */
  intervalMs?: number;
  /** Hasta cuándo se espera (defecto: 60 s); agotado, `timeout`. */
  timeoutMs?: number;
  /** Inyectable para tests: el sueño entre sondeos. */
  sleep?: (ms: number) => Promise<void>;
  /** Inyectable: la vista lo liga a su desmontaje para no dejar
   * sondeos eternos ni respuestas huérfanas. */
  isCancelled?: () => boolean;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** La espera tras el intento de despertar: sondea el estado cada
 * `intervalMs` hasta que el anfitrión responde (`awake`), hasta
 * agotar `timeoutMs` (`timeout`), hasta que el anfitrión responde
 * rechazando a este dispositivo (`rejected` — despertó, pero este
 * dispositivo ya no es bienvenido: no es lo mismo que seguir
 * dormido) o hasta que quien espera se va (`cancelled`). El primer
 * sondeo espera un intervalo entero: el paquete acaba de salir y la
 * máquina necesita sus segundos para arrancar. */
export async function pollUntilHostAwake(
  probe: () => Promise<BackendLibraryStatus>,
  options: HostWakePollOptions = {}
): Promise<HostWakePollResult> {
  const intervalMs = options.intervalMs ?? 3_000;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const sleep = options.sleep ?? defaultSleep;
  const isCancelled = options.isCancelled ?? ((): boolean => false);
  let waited = 0;
  while (waited < timeoutMs) {
    if (isCancelled()) return 'cancelled';
    await sleep(intervalMs);
    waited += intervalMs;
    if (isCancelled()) return 'cancelled';
    try {
      await probe();
      return 'awake';
    } catch (err) {
      if (isBackendDeviceRejection(err)) return 'rejected';
      // Sigue sin responder: a esperar el siguiente intervalo.
    }
  }
  return 'timeout';
}
