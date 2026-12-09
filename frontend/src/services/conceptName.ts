/**
 * Canonical concept name: `trim` + casefold. Names are compared by NAME in
 * merge-import and the graph DAO, and SQLite TEXT uses BINARY collation, so
 * without this `React` and `react` would be two different concepts.
 * `toLowerCase()`, not `toLocaleLowerCase('es')`: locale-independent and
 * deterministic everywhere; Spanish has no special case mapping here.
 * Deliberately NOT done: accents are preserved (`papá` != `papa`) and no
 * NFC/NFD normalization. An empty name normalizes to `''` and never matches.
 */

export function normalizeConceptName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name.trim().toLowerCase();
}

export function conceptNamesEqual(a: unknown, b: unknown): boolean {
  const left = normalizeConceptName(a);
  if (!left) return false;
  return left === normalizeConceptName(b);
}
