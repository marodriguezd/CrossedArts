// Guardarraíl de contrato: las claves de los argumentos de invoke son camelCase.
//
// Tauri v2 resuelve cada argumento buscando en el objeto JS la clave que sale
// de convertir el nombre del parámetro Rust (snake_case) a camelCase:
// `schema_sql` se busca como `schemaSql`, `data_b64` como `dataB64`. Si el
// frontend pasa la clave en snake_case, el comando NI SE EJECUTA y el runtime
// responde «command db_init missing required key schemaSql». Eso es
// exactamente lo que le pasó a la 1.0.0: `db_init` recibía `schema_sql`, la
// base nunca se creaba y la app de escritorio no arrancaba en ninguna
// plataforma, mientras toda la suite pasaba (el invoke falso de los tests de
// contrato aceptaba cualquier clave y la QA visual corre la build web).
//
// Este test cierra la clase de fallo por los dos lados:
//   1. Extrae de `src-tauri/src/commands.rs` los parámetros de datos de cada
//      comando (los inyectados —State, AppHandle…— no cuentan) y los pasa a
//      camelCase: es el contrato que el runtime aplica de verdad.
//   2. Recorre `src/` buscando las llamadas `invokeFn('cmd', { … })` e
//      `invokeTauri('cmd', { … })` y exige que cada clave sea camelCase,
//      pertenezca al contrato del comando y que ningún parámetro obligatorio
//      falte en ningún call site. Un call site con argumentos no literales
//      (variable, spread…) es ofensa: el guardarraíl no lo puede verificar y
//      prefiere fallar en voz alta.
//
// Fuera de alcance a propósito: los campos de las RESPUESTAS. Los structs de
// Rust serializan en snake_case y el frontend los lee tal cual; la conversión
// camelCase solo existe en la dirección JS → Rust de los argumentos.
// El fake de `tauri_adapter.test.ts` reproduce el mismo comportamiento en
// runtime (requiredArg), así el contrato queda pinchado por ambos lados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, relative } from 'node:path';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const COMMANDS_RS = fileURLToPath(new URL('../src-tauri/src/commands.rs', import.meta.url));

const INJECTED_TYPE = /State\s*<|AppHandle|Window|Webview|Command\s*</;
const CAMEL_KEY = /^[a-z][a-zA-Z0-9]*$/;

interface RustCommand {
  required: string[];
  optional: string[];
}

function toCamel(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

// Divide por las comas de nivel superior (depth 0) respetando (), <>, {} y [].
// Sirve para las firmas Rust, cuyos tipos llevan comas dentro de `<>`
// (p. ej. State<'_, Arc<DbConn>>). Las firmas no contienen literales de
// cadena, así que no hace falta seguir comillas aquí.
function splitTopLevelAngles(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if ('(<{['.includes(ch)) depth++;
    if (')>}]'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function rustContract(): Map<string, RustCommand> {
  const rs = readFileSync(COMMANDS_RS, 'utf8');
  const contract = new Map<string, RustCommand>();
  const re = /#\[tauri::command\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([a-z_0-9]+)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(rs)) !== null) {
    const name = match[1];
    // Desde la '(' de la firma hasta su ')' emparejada.
    let i = re.lastIndex;
    let depth = 1;
    let paramsText = '';
    while (i < rs.length && depth > 0) {
      const ch = rs[i];
      if (ch === '(') depth++;
      if (ch === ')') {
        depth--;
        if (depth === 0) break;
      }
      paramsText += ch;
      i++;
    }
    const required: string[] = [];
    const optional: string[] = [];
    for (const param of splitTopLevelAngles(paramsText)) {
      const pm = param.match(/^\s*(?:mut\s+)?([a-z_][a-z0-9_]*)\s*:\s*([\s\S]+)$/);
      if (!pm) continue;
      const [, paramName, paramType] = pm;
      if (INJECTED_TYPE.test(paramType)) continue;
      if (/^Option\s*</.test(paramType.trim())) optional.push(toCamel(paramName));
      else required.push(toCamel(paramName));
    }
    contract.set(name, { required, optional });
  }
  return contract;
}

type Mode = 'code' | 'sq' | 'dq' | 'tpl' | 'line' | 'block';

// Extrae el contenido (sin comentarios) del literal objeto que empieza en la
// posición de '{' y el índice tras su '}' de cierre. Sigue cadenas, templates
// (con ${ }) y comentarios para no contar llaves que no son estructura.
function extractObjectInner(text: string, start: number): { inner: string; end: number } | null {
  let i = start;
  let depth = 0;
  let out = '';
  let mode: Mode = 'code';
  const tplStack: number[] = [];
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1] ?? '';
    if (mode === 'line') {
      if (ch === '\n') mode = 'code';
      i++;
      continue;
    }
    if (mode === 'block') {
      if (ch === '*' && next === '/') {
        mode = 'code';
        i += 2;
      } else i++;
      continue;
    }
    if (mode === 'sq' || mode === 'dq') {
      const quote = mode === 'sq' ? "'" : '"';
      if (ch === '\\') {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === quote) mode = 'code';
      out += ch;
      i++;
      continue;
    }
    if (mode === 'tpl') {
      if (ch === '\\') {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === '`') {
        mode = 'code';
        out += ch;
        i++;
        continue;
      }
      if (ch === '$' && next === '{') {
        tplStack.push(depth);
        depth++;
        mode = 'code';
        out += '${';
        i += 2;
        continue;
      }
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      mode = 'line';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      mode = 'block';
      i += 2;
      continue;
    }
    if (ch === "'") {
      mode = 'sq';
      out += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      mode = 'dq';
      out += ch;
      i++;
      continue;
    }
    if (ch === '`') {
      mode = 'tpl';
      out += ch;
      i++;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') {
      depth++;
      if (depth > 1) out += ch;
      i++;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')') {
      depth--;
      if (ch === '}' && tplStack.length > 0 && depth === tplStack[tplStack.length - 1]) {
        tplStack.pop();
        mode = 'tpl';
        out += ch;
        i++;
        continue;
      }
      if (depth === 0) return { inner: out, end: i + 1 };
      out += ch;
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return null;
}

// Divide el interior de un literal objeto por las comas de nivel superior.
// El contenido ya viene sin comentarios (extractObjectInner los retira).
function splitObjectSegments(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  let mode: Mode = 'code';
  const tplStack: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    const next = inner[i + 1] ?? '';
    if (mode === 'sq' || mode === 'dq') {
      const quote = mode === 'sq' ? "'" : '"';
      if (ch === '\\') {
        current += ch + next;
        i++;
        continue;
      }
      if (ch === quote) mode = 'code';
      current += ch;
      continue;
    }
    if (mode === 'tpl') {
      if (ch === '\\') {
        current += ch + next;
        i++;
        continue;
      }
      if (ch === '`') {
        mode = 'code';
        current += ch;
        continue;
      }
      if (ch === '$' && next === '{') {
        tplStack.push(depth);
        depth++;
        mode = 'code';
        current += '${';
        i++;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "'") mode = 'sq';
    else if (ch === '"') mode = 'dq';
    else if (ch === '`') mode = 'tpl';
    else if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') {
      if (ch === '}' && tplStack.length > 0 && depth - 1 === tplStack[tplStack.length - 1]) {
        tplStack.pop();
        mode = 'tpl';
      }
      depth--;
    } else if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

// La clave de un segmento `clave: valor` o de una clave abreviada `clave`.
// null si el segmento no es una clave simple (spread, método, computada…).
function keyOfSegment(segment: string): string | null {
  const s = segment.trim();
  if (!s || s.startsWith('...')) return null;
  const valued = s.match(/^'([^']+)'\s*:/) ?? s.match(/^"([^"]+)"\s*:/) ?? s.match(/^([A-Za-z_$][\w$]*)\s*:/);
  if (valued) return valued[1];
  const shorthand = s.match(/^([A-Za-z_$][\w$]*)$/);
  if (shorthand) return shorthand[1];
  return null;
}

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      found.push(...sourceFiles(path));
      continue;
    }
    if (['.ts', '.tsx'].includes(extname(path))) found.push(path);
  }
  return found;
}

interface CallSite {
  file: string;
  line: number;
  command: string;
  keys: string[] | null; // null = argumentos no literales o no analizables
  problem?: string;
}

function findCallSites(): CallSite[] {
  const sites: CallSite[] = [];
  const callRe = /\b(?:invokeFn|invokeTauri)\(\s*'([a-z][a-z0-9_]*)'/g;
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, 'utf8');
    const key = relative(SRC, file).split('\\').join('/');
    let match: RegExpExecArray | null;
    callRe.lastIndex = 0;
    while ((match = callRe.exec(text)) !== null) {
      const lineStart = text.lastIndexOf('\n', match.index) + 1;
      const linePrefix = text.slice(lineStart, match.index).trim();
      if (linePrefix.startsWith('//') || linePrefix.startsWith('*')) continue;
      const line = text.slice(0, match.index).split('\n').length;
      const command = match[1];
      let pos = match.index + match[0].length;
      while (pos < text.length && /\s/.test(text[pos])) pos++;
      if (text[pos] === ')') {
        sites.push({ file: key, line, command, keys: [] });
        continue;
      }
      if (text[pos] !== ',') {
        sites.push({ file: key, line, command, keys: null, problem: 'call site no reconocido' });
        continue;
      }
      pos++;
      while (pos < text.length && /\s/.test(text[pos])) pos++;
      if (text[pos] !== '{') {
        sites.push({
          file: key,
          line,
          command,
          keys: null,
          problem: 'los argumentos no son un literal objeto (el guardarraíl no puede verificarlos)'
        });
        continue;
      }
      const extracted = extractObjectInner(text, pos);
      if (!extracted) {
        sites.push({ file: key, line, command, keys: null, problem: 'literal objeto no cerrado' });
        continue;
      }
      const keys: string[] = [];
      let problem: string | undefined;
      for (const segment of splitObjectSegments(extracted.inner)) {
        const k = keyOfSegment(segment);
        if (k === null) {
          if (segment.trim()) problem = `segmento no analizable: ${segment.trim().slice(0, 60)}`;
          continue;
        }
        keys.push(k);
      }
      sites.push({ file: key, line, command, keys, problem });
    }
  }
  return sites;
}

test('tauri invoke args: every call site matches the Rust command contract (camelCase keys)', () => {
  const contract = rustContract();
  const offenders: string[] = [];
  for (const site of findCallSites()) {
    const where = `${site.file}:${site.line} invoke('${site.command}')`;
    if (site.keys === null) {
      offenders.push(`${where}: ${site.problem ?? 'argumentos no verificables'}`);
      continue;
    }
    const cmd = contract.get(site.command);
    if (!cmd) {
      offenders.push(`${where}: el comando no existe en src-tauri/src/commands.rs`);
      continue;
    }
    const allowed = new Set([...cmd.required, ...cmd.optional]);
    for (const key of site.keys) {
      if (!CAMEL_KEY.test(key)) {
        offenders.push(
          `${where}: la clave '${key}' no es camelCase — Tauri v2 busca los argumentos por el nombre del parámetro Rust en camelCase y el comando ni se ejecuta`
        );
      } else if (!allowed.has(key)) {
        offenders.push(
          `${where}: la clave '${key}' no es un parámetro de ${site.command} (esperados: ${[...allowed].join(', ') || 'ninguno'})`
        );
      }
    }
    for (const requiredKey of cmd.required) {
      if (!site.keys.includes(requiredKey)) {
        offenders.push(`${where}: falta el argumento obligatorio '${requiredKey}'`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Contrato de argumentos invoke (Tauri v2: claves camelCase, ver cabecera):\n${offenders.join('\n')}`
  );
});

test('tauri invoke args: the scan finds the known call sites (the guardrail cannot go silently empty)', () => {
  const sites = findCallSites();
  const byCommand = new Map<string, number>();
  for (const site of sites) byCommand.set(site.command, (byCommand.get(site.command) ?? 0) + 1);
  // Los tres comandos con parámetros multi-palabra son los que rompieron la
  // 1.0.0; si el escaneo dejara de verlos, el guardarraíl pasaría en vacío.
  for (const command of ['db_init', 'db_import', 'fs_write_file']) {
    assert.ok(
      (byCommand.get(command) ?? 0) >= 1,
      `el escaneo ya no encuentra llamadas a ${command}: el guardarraíl quedaría vacío`
    );
  }
  assert.ok(sites.length >= 12, `solo ${sites.length} call sites de invoke encontrados (esperados ≥ 12)`);
  const contract = rustContract();
  for (const command of ['db_init', 'db_import', 'db_reset', 'fs_write_file', 'fs_read_file', 'fs_list_directory']) {
    assert.ok(contract.has(command), `commands.rs ya no declara ${command}: revisa el contrato del guardarraíl`);
  }
});
