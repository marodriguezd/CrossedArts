import type { PaletteCatalogInput } from '../../src/services/commandPalette.ts';

/** Catálogo vacío válido para la paleta: cada test rellena solo lo que ejercita. */
export function makeCatalogInput(overrides: Partial<PaletteCatalogInput> = {}): PaletteCatalogInput {
  return {
    courses: [],
    books: [],
    notes: [],
    lessons: [],
    concepts: [],
    resources: [],
    practiceWork: [],
    pendingReviews: 0,
    continueTarget: null,
    isDarkTheme: false,
    ...overrides
  };
}
