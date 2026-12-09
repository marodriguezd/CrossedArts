/**
 * Thin wrapper over the Capacitor runtime and the three official
 * plugins the mobile adapter uses (`@capacitor/filesystem`,
 * `@capacitor/preferences`, `@capacitor/network`).
 *
 * Every Capacitor call the adapter and the hub configuration make goes
 * through this module, so tests can inject a fake `CapacitorPlugins`
 * without the adapter ever importing the plugin packages directly.
 * The production implementation below only forwards and normalizes
 * (base64 ↔ bytes for file contents); there is no policy here.
 *
 * The filesystem surface is deliberately small: the subset the adapter
 * needs (list, read, write, mkdir, URI), addressed by a logical
 * directory name plus a `/`-separated relative path, mirroring how the
 * plugin itself is called.
 */

import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';
import { Network } from '@capacitor/network';

/** Logical filesystem roots the adapter addresses (plugin `Directory`). */
export type CapacitorDirectory = 'documents' | 'data' | 'cache';

/** One entry of a directory listing, as the adapter consumes it. */
export interface CapacitorDirEntry {
  name: string;
  kind: 'file' | 'directory';
}

/**
 * The Capacitor surface the adapter depends on. Tests implement this
 * with in-memory fakes; production uses `capacitorPlugins` below.
 */
export interface CapacitorPlugins {
  /** True inside the native shell (false in any browser, incl. mobile web). */
  isNativePlatform(): boolean;
  /** Turns a `file://` URI into a WebView-playable URL (`/_capacitor_file_/…`). */
  convertFileSrc(uri: string): string;
  /** Lists one directory level (not recursive). */
  fsReaddir(dir: CapacitorDirectory, path: string): Promise<CapacitorDirEntry[]>;
  /** Reads a whole file as bytes (the plugin's base64, decoded here). */
  fsReadFile(dir: CapacitorDirectory, path: string): Promise<Uint8Array>;
  /** Writes a whole file from bytes (encoded to the plugin's base64). */
  fsWriteFile(dir: CapacitorDirectory, path: string, bytes: Uint8Array): Promise<void>;
  /** Creates a directory and its parents. */
  fsMkdir(dir: CapacitorDirectory, path: string): Promise<void>;
  /** Absolute `file://` URI of a file, for `convertFileSrc`. */
  fsGetUri(dir: CapacitorDirectory, path: string): Promise<string>;
  /** Preferences read (the plugin's key/value store, not `localStorage`). */
  prefGet(key: string): Promise<string | null>;
  prefSet(key: string, value: string): Promise<void>;
  prefRemove(key: string): Promise<void>;
  /** True when the device reports any network connection. */
  networkConnected(): Promise<boolean>;
}

const PLUGIN_DIRECTORIES: Record<CapacitorDirectory, Directory> = {
  documents: Directory.Documents,
  data: Directory.Data,
  cache: Directory.Cache
};

/** Base64 encode without blowing the stack on multi-megabyte files. */
function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Base64 decode to fresh bytes. */
function base64ToBytes(dataB64: string): Uint8Array {
  const binary = atob(dataB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** The production plugin bridge, over the real Capacitor packages. */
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
    // Native answers base64 text; the web implementation answers a Blob.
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
