import type { LanguageCode } from './languages.ts';
import { en, type LocaleKey } from './locales/en.ts';

export { en, type LocaleKey };

type LocaleTable = Record<LocaleKey, string>;

const loadedLocales: Partial<Record<LanguageCode, LocaleTable>> = {
  en,
};

const inFlight: Partial<Record<LanguageCode, Promise<void>>> = {};
const listeners = new Set<() => void>();
let version = 0;

const LOADERS: Record<Exclude<LanguageCode, 'en'>, () => Promise<LocaleTable>> = {
  es: () => import('./locales/es.ts').then((m) => m.es),
  de: () => import('./locales/de.ts').then((m) => m.de),
  fr: () => import('./locales/fr.ts').then((m) => m.fr),
  it: () => import('./locales/it.ts').then((m) => m.it),
  zh: () => import('./locales/zh.ts').then((m) => m.zh),
};

export function getLoadedLocale(code: LanguageCode): LocaleTable | undefined {
  return loadedLocales[code];
}

export function isLocaleLoaded(code: LanguageCode): boolean {
  return Boolean(loadedLocales[code]);
}

export async function ensureLocaleLoaded(code: LanguageCode): Promise<void> {
  if (loadedLocales[code] || code === 'en') return;
  const existing = inFlight[code];
  if (existing) return existing;

  const loader = LOADERS[code];
  if (!loader) return;

  const promise = loader()
    .then((table) => {
      loadedLocales[code] = table;
      version += 1;
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          /* isolated listener */
        }
      }
    })
    .finally(() => {
      delete inFlight[code];
    });

  inFlight[code] = promise;
  return promise;
}

export function subscribeLocaleLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLocaleVersion(): number {
  return version;
}

export function dictionaryKeys(): LocaleKey[] {
  return Object.keys(en) as LocaleKey[];
}
