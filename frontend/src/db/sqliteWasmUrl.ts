
// Vite resuelve sql.js por su condición browser, que pide sql-wasm-browser.wasm: un
// archivo que NO desplegamos (public/ lleva sql-wasm.wasm, el mismo binario) y que dio
// 404 en producción. Resolver contra document.baseURI ancla al directorio desplegado sin
// hardcodear el nombre del repo.
export const SQLITE_WASM_FILENAME = 'sql-wasm.wasm';

export function deployedSqliteWasmFilename(requested: string): string {
  return /\.wasm$/i.test(requested) ? SQLITE_WASM_FILENAME : requested;
}

export function resolveSqliteWasmUrl(fileName: string, baseUrl: string): string {
  return new URL(fileName, baseUrl).href;
}
