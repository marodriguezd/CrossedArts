import type { LanguageCode } from './languages.ts';
import {
  en,
  getLoadedLocale,
  ensureLocaleLoaded,
  isLocaleLoaded,
  subscribeLocaleLoaded,
  getLocaleVersion,
  dictionaryKeys,
  type LocaleKey
} from './localeLoader.ts';

export {
  ensureLocaleLoaded,
  isLocaleLoaded,
  subscribeLocaleLoaded,
  getLocaleVersion,
  dictionaryKeys,
  type LocaleKey
};

/**
 * Looks up a UI string with cascading fallback (active language → English
 * → key). `{name}` placeholders are substituted from `params`.
 */
export function translateKey(
  code: LanguageCode,
  key: string,
  params?: Record<string, string | number | null | undefined>,
): string {
  const table = getLoadedLocale(code) ?? en;
  let value: string =
    (table as Record<string, string>)[key] ??
    (en as Record<string, string>)[key] ??
    key;
  if (params) {
    for (const [name, v] of Object.entries(params)) {
      value = value.split(`{${name}}`).join(String(v ?? ''));
    }
  }
  return value;
}
