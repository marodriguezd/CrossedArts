
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// Toda llamada Tauri de los adapters pasa por aquí: los tests inyectan un invoke falso
// sin que los adapters importen @tauri-apps/api. Producción solo reenvía; no hay lógica
// que pueda divergir de la API real.
export type TauriInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export type TauriConvertFileSrcFn = (filePath: string, protocol?: string) => string;

export type TauriListenFn = (
  event: string,
  handler: (event: { payload: unknown }) => void
) => Promise<() => void>;

export async function invokeTauri(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  return invoke(cmd, args);
}

export function convertFileSrcTauri(filePath: string, protocol = 'asset'): string {
  return convertFileSrc(filePath, protocol);
}

export async function listenTauri(
  event: string,
  handler: (event: { payload: unknown }) => void
): Promise<() => void> {
  return listen(event, handler);
}
