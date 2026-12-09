/**
 * Concept-name normalization (audit point 12, graph block 1).
 *
 * Concept names are compared by NAME in two places: the merge-import index
 * (`services/mergeImport.ts`, `conceptByName`) and the graph DAO lookup
 * (`db/dao/graph.ts`, `getConceptByName`). SQLite compares TEXT with BINARY
 * collation by default, so without normalization `React` and `react` are two
 * different concepts and a merge treats the second one as a name conflict.
 *
 * Canonical form: `trim` + casefold. Two names that differ only in
 * surrounding whitespace or letter case are the same concept name.
 *
 * Why `toLowerCase()` and not `toLocaleLowerCase('es')`:
 *  - Deterministic: `toLowerCase()` is locale-independent, so the same pair
 *    of names compares the same way in every browser and in Node, with no
 *    dependence on ICU / runtime locale data.
 *  - Spanish has no locale-specific case mapping that matters here (unlike
 *    Turkish `i` / `İ`): `toLowerCase()` folds `Á` to `á` exactly as the
 *    Spanish locale would.
 *
 * What is deliberately NOT done:
 *  - Accents are preserved: `Árbol` folds to `árbol`, so it matches `árbol`
 *    but NOT `arbol`. Stripping diacritics would conflate distinct words
 *    (`papá` / `papa`) and is a semantic decision, not a case decision.
 *  - No Unicode normalization (NFC/NFD): stored names come from the same
 *    input paths, so combining sequences are not expected to differ; adding
 *    `.normalize('NFC')` would be harmless but is out of scope for this fix.
 *  - An empty (or whitespace-only) name normalizes to `''`, which never
 *    matches a real concept: callers must not index or look up `''`.
 */

export function normalizeConceptName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name.trim().toLowerCase();
}

/** Case- and whitespace-insensitive concept-name equality. */
export function conceptNamesEqual(a: unknown, b: unknown): boolean {
  const left = normalizeConceptName(a);
  if (!left) return false;
  return left === normalizeConceptName(b);
}
