import { en } from '../../src/i18n/locales/en.ts';
import { es } from '../../src/i18n/locales/es.ts';
import { de } from '../../src/i18n/locales/de.ts';
import { fr } from '../../src/i18n/locales/fr.ts';
import { it } from '../../src/i18n/locales/it.ts';
import { zh } from '../../src/i18n/locales/zh.ts';

/** Los seis diccionarios, en el orden canónico de la app. */
export const LOCALES: Array<[string, Record<string, string>]> = [
  ['en', en as Record<string, string>],
  ['es', es as Record<string, string>],
  ['de', de as Record<string, string>],
  ['fr', fr as Record<string, string>],
  ['it', it as Record<string, string>],
  ['zh', zh as Record<string, string>]
];
