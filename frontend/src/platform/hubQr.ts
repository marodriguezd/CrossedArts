import { normalizeHubUrl } from './hubConfig.ts';

// Payload del QR de emparejamiento: la URL que el propio hub sirve, con su origen
// repetido en `hub` y el código de 6 dígitos en `code`. Doble vía deliberada:
// escanearlo con la cámara del sistema abre la app servida por el hub ya con los
// datos (la app los detecta al arrancar y empareja sola), y escanearlo DESDE la app
// (Pages o Capacitor) extrae origen + código y reutiliza el flujo pairHub() de
// siempre. El QR solo transporta URL + código efímero: la semántica del código
// (válido hasta que el escritorio genera otro) y del token no cambian.
export interface HubPairingPayload {
  hubUrl: string;
  code: string;
}

const PAIRING_CODE_PATTERN = /^\d{6}$/;

export function isPairingCode(value: string): boolean {
  return PAIRING_CODE_PATTERN.test(value);
}

/** URL completa lista para codificar en el QR; null si el origen o el código no valen. */
export function buildHubPairingUrl(hubUrl: string, code: string): string | null {
  const origin = normalizeHubUrl(hubUrl);
  if (!origin || !isPairingCode(code)) return null;
  return `${origin}/?hub=${encodeURIComponent(origin)}&code=${code}`;
}

/** Interpreta el texto crudo de un QR escaneado. Solo acepta URLs http(s) con un
 * código de 6 dígitos: cualquier otro QR (texto, otra app, un enlace cualquiera)
 * devuelve null y la UI lo reporta como «no es un QR del hub», sin tocar la red. */
export function parseHubPairingPayload(text: string): HubPairingPayload | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const code = url.searchParams.get('code');
  if (!code || !isPairingCode(code)) return null;
  const hubParam = url.searchParams.get('hub');
  const hubUrl = normalizeHubUrl(hubParam ?? `${url.protocol}//${url.host}`);
  if (!hubUrl) return null;
  return { hubUrl, code };
}

/** Detección al arrancar: lee `hub`/`code` de la query de la URL actual. `hubUrl`
 * puede ser null si el QR solo traía el código (entonces el hub es el propio
 * origen que sirve la app); un `hub` presente pero inválido invalida todo el
 * payload, porque emparejar contra un origen no verificado no es aceptable. */
export function readHubPairingParams(
  search: string
): { hubUrl: string | null; code: string } | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return null;
  }
  const code = params.get('code');
  if (!code || !isPairingCode(code)) return null;
  const hubParam = params.get('hub');
  if (hubParam === null) return { hubUrl: null, code };
  const hubUrl = normalizeHubUrl(hubParam);
  if (!hubUrl) return null;
  return { hubUrl, code };
}
