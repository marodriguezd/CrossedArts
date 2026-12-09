
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { Network } from '@capacitor/network';

export type CapacitorDirectory = 'documents' | 'data' | 'cache';

export interface CapacitorDirEntry {
  name: string;
  kind: 'file' | 'directory';
}

// Toda llamada Capacitor del adapter y de hubConfig pasa por aquí: los tests inyectan un
// fake sin que el adapter importe los paquetes de plugins. La implementación de
// producción solo reenvía y normaliza (base64 ↔ bytes); aquí no hay política. La
// superficie es deliberadamente pequeña: solo la que el adapter necesita.
export interface CapacitorPlugins {
  isNativePlatform(): boolean;
  convertFileSrc(uri: string): string;
  fsReaddir(dir: CapacitorDirectory, path: string): Promise<CapacitorDirEntry[]>;
  fsReadFile(dir: CapacitorDirectory, path: string): Promise<Uint8Array>;
  fsWriteFile(dir: CapacitorDirectory, path: string, bytes: Uint8Array): Promise<void>;
  fsMkdir(dir: CapacitorDirectory, path: string): Promise<void>;
  fsGetUri(dir: CapacitorDirectory, path: string): Promise<string>;
  prefGet(key: string): Promise<string | null>;
  prefSet(key: string, value: string): Promise<void>;
  prefRemove(key: string): Promise<void>;
  networkConnected(): Promise<boolean>;
}

const PLUGIN_DIRECTORIES: Record<CapacitorDirectory, Directory> = {
  documents: Directory.Documents,
  data: Directory.Data,
  cache: Directory.Cache
};

// Por bloques: convertir la cadena entera desbordaba la pila con archivos de varios MB.
function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(dataB64: string): Uint8Array {
  const binary = atob(dataB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const capacitorPlugins: CapacitorPlugins = {
  isNativePlatform(): boolean {
    return Capacitor.isNativePlatform();
  },

  convertFileSrc(uri: string): string {
    return Capacitor.convertFileSrc(uri);
  },

  async fsReaddir(dir, path) {
    const result = await Filesystem.readdir({
      directory: PLUGIN_DIRECTORIES[dir],
      path
    });
    return result.files.map((file) => ({
      name: file.name,
      kind: file.type === 'directory' ? ('directory' as const) : ('file' as const)
    }));
  },

  async fsReadFile(dir, path) {
    const result = await Filesystem.readFile({
      directory: PLUGIN_DIRECTORIES[dir],
      path
    });
    if (typeof result.data === 'string') return base64ToBytes(result.data);
    return new Uint8Array(await result.data.arrayBuffer());
  },

  async fsWriteFile(dir, path, bytes) {
    await Filesystem.writeFile({
      directory: PLUGIN_DIRECTORIES[dir],
      path,
      data: bytesToBase64(bytes),
      recursive: true
    });
  },

  async fsMkdir(dir, path) {
    await Filesystem.mkdir({
      directory: PLUGIN_DIRECTORIES[dir],
      path,
      recursive: true
    });
  },

  async fsGetUri(dir, path) {
    const result = await Filesystem.getUri({
      directory: PLUGIN_DIRECTORIES[dir],
      path
    });
    return result.uri;
  },

  async prefGet(key) {
    const result = await Preferences.get({ key });
    return result.value;
  },

  async prefSet(key, value) {
    await Preferences.set({ key, value });
  },

  async prefRemove(key) {
    await Preferences.remove({ key });
  },

  async networkConnected() {
    const status = await Network.getStatus();
    return status.connected;
  }
};
