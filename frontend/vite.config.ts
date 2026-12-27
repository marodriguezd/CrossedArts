import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Directory (relative to `dist`) where the ONNX Runtime WASM artifacts are
 * emitted with STABLE names.
 */
const ORT_RUNTIME_DIRECTORY = 'ort';

/**
 * Artifacts copied from `node_modules/onnxruntime-web/dist`.
 *
 * `asyncify` is the build the Transformers.js v4 WebGPU runtime
 * (`onnxruntime-web/webgpu`) requests by name; the plain threaded build is
 * kept as the CPU fallback (it is the name the WASM-only loader and
 * upstream's pre-26 Safari fallback use). Both keep their upstream
 * filenames because ONNX Runtime derives the request name from the build
 * it was compiled with.
 */
const ORT_RUNTIME_FILES = ['ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.wasm'];

/**
 * JS glue that pairs with the binaries. `wasmPaths` is a DIRECTORY, so ONNX
 * Runtime `import()`s `<wasmPaths>ort-wasm-simd-threaded.asyncify.mjs` at runtime;
 * unserved, neither the pipeline nor the `wasm.proxy` worker can start.
 */
const ORT_RUNTIME_GLUE_FILES = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.mjs'];

/** Everything the browser may request under `ort/`. */
const ORT_RUNTIME_SERVED_FILES = [...ORT_RUNTIME_FILES, ...ORT_RUNTIME_GLUE_FILES];

const ORT_DIST_DIRECTORY = fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/', import.meta.url));

/**
 * Serves the ONNX Runtime artifacts from the local install in `vite dev`, so
 * development and production resolve the same relative `ort/` path.
 */
function serveOrtRuntimeInDev(): Plugin {
  return {
    name: 'crossedarts:serve-ort-runtime',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0];
        const prefix = `/${ORT_RUNTIME_DIRECTORY}/`;
        if (!pathname.startsWith(prefix)) return next();

        const file = pathname.slice(prefix.length);
        if (!ORT_RUNTIME_SERVED_FILES.includes(file)) return next();

        readFile(path.join(ORT_DIST_DIRECTORY, file))
          .then((body) => {
            res.setHeader('Content-Type', file.endsWith('.mjs') ? 'text/javascript' : 'application/wasm');
            res.setHeader('Content-Length', String(body.byteLength));
            res.end(body);
          })
          .catch(() => next());
      });
    }
  };
}

/**
 * Emits the ONNX Runtime artifacts under `dist/ort/` with stable names and
 * drops Rollup's hashed duplicate of the same 21 MB binary, which every
 * pipeline already resolves through the stable directory.
 */
function emitOrtRuntime(): Plugin {
  return {
    name: 'crossedarts:emit-ort-runtime',
    apply: 'build',
    async generateBundle(_options, bundle) {
      for (const fileName of ORT_RUNTIME_SERVED_FILES) {
        let source: Buffer;
        try {
          source = await readFile(path.join(ORT_DIST_DIRECTORY, fileName));
        } catch (err) {
          this.warn(`No se pudo leer el runtime ONNX ${fileName}: ${String(err)}`);
          continue;
        }
        this.emitFile({
          type: 'asset',
          fileName: `${ORT_RUNTIME_DIRECTORY}/${fileName}`,
          source
        });
      }

      // Rollup emits the statically referenced WASM with a content hash. It is
      // the same binary just emitted under a stable name above.
      for (const chunkName of Object.keys(bundle)) {
        if (/^assets\/ort-wasm-.*\.wasm$/.test(chunkName)) {
          delete bundle[chunkName];
        }
      }
    }
  };
}

/**
 * Rewrites the artifact base Transformers.js hard-codes at import time
 * (`cdn.jsdelivr.net/npm/onnxruntime-web@<version>/dist/`, the v4 default for
 * its ONNX Runtime WASM artifacts) to the relative `./ort/`: a new entry point
 * that forgets the runtime override would otherwise reach the network
 * silently. Relative also survives a subdirectory deploy.
 */
const TRANSFORMERS_CDN_BASE = /https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@[^`"']*\/dist\//g;

function localizeTransformersArtifactBase(): Plugin {
  return {
    name: 'crossedarts:localize-transformers-artifacts',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@huggingface/transformers')) return null;
      if (!code.includes('cdn.jsdelivr.net')) return null;
      const rewritten = code.replace(TRANSFORMERS_CDN_BASE, './ort/');
      return rewritten === code ? null : { code: rewritten, map: null };
    },
    /**
     * The inference worker is bundled in its own Rollup pass, so the `transform`
     * hook above does not see it. The emitted chunks are swept once the build
     * has finished; the sweep is idempotent and only rewrites the CDN default.
     */
    async closeBundle() {
      const assetsDir = path.join(fileURLToPath(new URL('.', import.meta.url)), 'dist', 'assets');
      let entries: string[];
      try {
        entries = await readdir(assetsDir);
      } catch {
        return;
      }
      for (const name of entries) {
        if (!name.endsWith('.js')) continue;
        const filePath = path.join(assetsDir, name);
        const content = await readFile(filePath, 'utf8');
        if (!content.includes('cdn.jsdelivr.net')) continue;
        const rewritten = content.replace(TRANSFORMERS_CDN_BASE, './ort/');
        if (rewritten !== content) await writeFile(filePath, rewritten);
      }
    }
  };
}

/** Everything the shell needs offline, independent of the emitted chunks. */
const STATIC_SHELL_ASSETS = ['./', './index.html', './favicon.svg', './manifest.json', './sql-wasm.wasm'];

/**
 * Injects the real chunk list into `dist/sw.js`.
 *
 * The worker is copied verbatim from `public/` and cannot import the Vite
 * manifest; without the list it only knows what `index.html` references, so a
 * lazy view opened offline failed because its chunk was never requested. The
 * build id makes `sw.js` byte-different per deploy, which is what triggers the
 * browser's update check.
 */
function injectServiceWorkerManifest(): Plugin {
  return {
    name: 'crossedarts:inject-sw-manifest',
    apply: 'build',
    async closeBundle() {
      const root = fileURLToPath(new URL('.', import.meta.url));
      const distDir = path.join(root, 'dist');
      const manifestPath = path.join(distDir, '.vite', 'manifest.json');

      let manifest: Record<string, { file?: string; css?: string[]; assets?: string[] }>;
      try {
        manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      } catch (err) {
        this.warn(`No se pudo leer el manifest de Vite; el precache queda incompleto: ${String(err)}`);
        return;
      }

      const chunks = new Set<string>();
      // The manifest describes the module graph (entry + lazy chunks); the
      // directory scan also catches bundles Rollup emits outside that graph,
      // such as the inference worker (`wasmWorker-*.js`).
      for (const entry of Object.values(manifest)) {
        if (entry?.file && /\.(?:js|mjs|css)$/.test(entry.file)) chunks.add(`./${entry.file}`);
        for (const css of entry?.css ?? []) chunks.add(`./${css}`);
        for (const asset of entry?.assets ?? []) {
          if (/\.(?:js|mjs|css|woff2?|svg|png)$/.test(asset)) chunks.add(`./${asset}`);
        }
      }
      try {
        for (const file of await readdir(path.join(distDir, 'assets'))) {
          if (/\.(?:js|mjs|css)$/.test(file)) chunks.add(`./assets/${file}`);
        }
      } catch {
        /* sin assets no hay nada extra que precachear */
      }

      const assets = Array.from(chunks).sort();
      const buildId = createHash('sha256')
        .update([...STATIC_SHELL_ASSETS, ...assets].join('\n'))
        .digest('hex')
        .slice(0, 12);

      const swPath = path.join(distDir, 'sw.js');
      let sw = await readFile(swPath, 'utf8');
      sw = sw.replace("/*__BUILD_ID__*/ 'dev'", JSON.stringify(buildId));
      sw = sw.replace('/*__PRECACHE_ASSETS__*/ []', JSON.stringify(assets));
      await writeFile(swPath, sw);
    }
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BROWSER_LOCALE_LOADER = path.resolve(__dirname, 'src/i18n/localeLoader.browser.ts');

/**
 * Redirects `dictionaries.ts`'s `./localeLoader.ts` import to the dynamic
 * browser loader in Vite builds/dev, while keeping Node tests synchronous.
 */
function browserLocaleSplitPlugin(): Plugin {
  return {
    name: 'browser-locale-split',
    enforce: 'pre',
    resolveId(source, importer) {
      if (
        source === './localeLoader.ts' &&
        importer &&
        importer.split('?')[0].replace(/\\/g, '/').endsWith('/src/i18n/dictionaries.ts')
      ) {
        return BROWSER_LOCALE_LOADER;
      }
      return null;
    }
  };
}

export default defineConfig({
  plugins: [
    browserLocaleSplitPlugin(),
    react(),
    tailwindcss(),
    serveOrtRuntimeInDev(),
    emitOrtRuntime(),
    localizeTransformersArtifactBase(),
    injectServiceWorkerManifest()
  ],
  base: './', // Vital para GitHub Pages (rutas relativas)
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src')
    }
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    // El service worker necesita la lista completa de chunks emitidos para
    // precachear también las vistas perezosas.
    manifest: true,
    rollupOptions: {
      output: {
        // Separa las dependencias pesadas (LLM local, transformers, grafo, sql.js, epub)
        // y los diccionarios de idioma en chunks propios: mantiene pequeño el bundle
        // inicial y permite que cada motor se cargue bajo demanda.
        manualChunks(id: string): string | undefined {
          const normalized = id.replace(/\\/g, '/');
          const localeMatch = normalized.match(/\/src\/i18n\/locales\/(es|de|fr|it|zh)\.ts$/);
          if (localeMatch) return `locale-${localeMatch[1]}`;
          if (!normalized.includes('node_modules')) return undefined;
          if (normalized.includes('@mlc-ai/web-llm')) return 'vendor-webllm';
          if (normalized.includes('@huggingface/transformers') || normalized.includes('onnxruntime')) {
            return 'vendor-transformers';
          }
          if (normalized.includes('vis-network') || normalized.includes('vis-data')) return 'vendor-graph';
          if (normalized.includes('pdfjs-dist')) return 'vendor-pdfjs';
          if (normalized.includes('sql.js')) return 'vendor-sqljs';
          if (
            normalized.includes('/fflate/') ||
            normalized.includes('/htmlparser2/') ||
            normalized.includes('/domhandler/') ||
            normalized.includes('/domutils/') ||
            normalized.includes('/entities/')
          ) {
            return 'vendor-epub';
          }
          if (normalized.includes('lucide-react')) return 'vendor-icons';
          if (
            normalized.includes('react-dom') ||
            normalized.includes('/react/') ||
            normalized.includes('/tailwind-merge/') ||
            normalized.includes('/clsx/')
          ) {
            return 'vendor-react';
          }
          return undefined;
        }
      }
    }
  }
});
