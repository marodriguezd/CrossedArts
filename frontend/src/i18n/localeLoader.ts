import type { LanguageCode } from './languages.ts';
import { en, type LocaleKey } from './locales/en.ts';
import { es } from './locales/es.ts';
import { de } from './locales/de.ts';
import { fr } from './locales/fr.ts';
import { it } from './locales/it.ts';
import { zh } from './locales/zh.ts';

export { en, type LocaleKey };

const dictionaries: Record<LanguageCode, Record<LocaleKey, string>> = {
  en,
  es,
  de,
  fr,
  it,
  zh,
};

export function getLoadedLocale(code: LanguageCode): Record<LocaleKey, string> | undefined {
  return dictionaries[code];
}

export function isLocaleLoaded(code: LanguageCode): boolean {
  return Boolean(dictionaries[code]);
}

export async function ensureLocaleLoaded(_code: LanguageCode): Promise<void> {
  // Node/SSR/test environment loads all locale tables synchronously.
}

export function subscribeLocaleLoaded(_listener: () => void): () => void {
  return () => {};
}

export function getLocaleVersion(): number {
  return 0;
}

export function dictionaryKeys(): LocaleKey[] {
  return Object.keys(en) as LocaleKey[];
}
