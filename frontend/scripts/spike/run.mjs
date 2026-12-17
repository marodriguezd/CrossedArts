/**
 * Runner del spike Radix/CSP (pasada 0, D4). Construye la página desechable
 * de scripts/spike con su config propia, la sirve en 4174 y la verifica con
 * Playwright/Chromium en dos variantes: A) sin CSP (la meta se retira por
 * interceptación de ruta: veredicto puro de las primitivas) y B) con la CSP
 * exacta que la PR propone para la app (mismas comprobaciones + cero errores
 * de consola CSP). Con `--app-check` verifica la app real (preview en 4173,
 * ya construida con la meta CSP): el script en línea del tema se ejecuta
 * bajo la CSP (tema oscuro aplicado antes de que cargue el bundle, que se
 * retrasa a propósito) y no aparece ningún error CSP al cargar el shell.
 *
 * Uso: node scripts/spike/run.mjs [--app-check]
 * Sale con código 1 si alguna comprobación falla; imprime un JSON por variante.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const spikeDir = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(spikeDir, '../..');
const SPIKE_URL = 'http://127.0.0.1:4174/scripts/spike/index.html';
const APP_URL = process.env.QA_URL || 'http://127.0.0.1:4173';

const EXPECTED = {
  light: {
    'probe-background': { backgroundColor: 'rgb(246, 247, 249)', color: 'rgb(24, 28, 36)' },
    'probe-card': { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(24, 28, 36)' },
    'probe-popover': { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(24, 28, 36)' },
    'probe-primary': { backgroundColor: 'rgb(67, 56, 202)', color: 'rgb(255, 255, 255)' },
    'probe-secondary': { backgroundColor: 'rgb(238, 242, 255)', color: 'rgb(67, 56, 202)' },
    'probe-muted': { backgroundColor: 'rgb(238, 242, 255)', color: 'rgb(85, 93, 108)' },
    'probe-destructive': { backgroundColor: 'rgb(153, 27, 27)', color: 'rgb(255, 255, 255)' },
    'probe-accent': { backgroundColor: 'rgb(67, 56, 202)', color: 'rgb(255, 255, 255)' },
    'probe-border': { borderTopColor: 'rgb(226, 230, 238)' },
    'probe-ring': { boxShadowContains: 'rgb(67, 56, 202)' }
  },
  dark: {
    'probe-background': { backgroundColor: 'rgb(18, 20, 24)', color: 'rgb(241, 243, 249)' },
    'probe-card': { backgroundColor: 'rgb(26, 29, 36)', color: 'rgb(241, 243, 249)' },
    'probe-popover': { backgroundColor: 'rgb(36, 40, 50)', color: 'rgb(241, 243, 249)' },
    'probe-primary': { backgroundColor: 'rgb(147, 151, 255)', color: 'rgb(18, 20, 24)' },
    'probe-secondary': { backgroundColor: 'rgb(33, 36, 67)', color: 'rgb(147, 151, 255)' },
    'probe-muted': { backgroundColor: 'rgb(33, 36, 67)', color: 'rgb(175, 182, 198)' },
    'probe-destructive': { backgroundColor: 'rgb(248, 113, 113)', color: 'rgb(18, 20, 24)' },
    'probe-accent': { backgroundColor: 'rgb(147, 151, 255)', color: 'rgb(18, 20, 24)' },
    'probe-border': { borderTopColor: 'rgb(48, 54, 67)' },
    'probe-ring': { boxShadowContains: 'rgb(147, 151, 255)' }
  }
};

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: frontendDir, stdio: 'inherit', ...options });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} → ${code}`))));
    child.on('error', reject);
  });
}

async function waitForUrl(url, timeoutMs = 30000) {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* aún no */
    }
    if (Date.now() - start > timeoutMs) throw new Error(`Sin respuesta de ${url}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function checkProbes(page, theme, failures) {
  const values = await page.evaluate((ids) => {
    const out = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el) continue;
      const cs = getComputedStyle(el);
      out[id] = {
        backgroundColor: cs.backgroundColor,
        color: cs.color,
        borderTopColor: cs.borderTopColor,
        boxShadow: cs.boxShadow
      };
    }
    return out;
  }, Object.keys(EXPECTED[theme]));
  for (const [id, expected] of Object.entries(EXPECTED[theme])) {
    const actual = values[id];
    if (!actual) {
      failures.push(`${theme}/${id}: sonda ausente`);
      continue;
    }
    for (const [prop, want] of Object.entries(expected)) {
      if (prop === 'boxShadowContains') {
        if (!actual.boxShadow.includes(want))
          failures.push(`${theme}/${id}: boxShadow «${actual.boxShadow}» no contiene ${want}`);
      } else if (actual[prop] !== want) {
        failures.push(`${theme}/${id}: ${prop} = ${actual[prop]}, esperado ${want}`);
      }
    }
  }
}

async function checkPrimitives(page, failures) {
  // --- Dialog: apertura, foco dentro, trampa de Tab, Escape, retorno de foco.
  await page.focus('#open-dialog');
  await page.click('#open-dialog');
  const content = page.locator('[data-slot="dialog-content"]');
  await content.waitFor({ state: 'visible' });
  const focusInside = await page.evaluate(() => {
    const el = document.querySelector('[data-slot="dialog-content"]');
    return Boolean(el && el.contains(document.activeElement));
  });
  if (!focusInside) failures.push('dialog: el foco no entró en el contenido al abrir');
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => {
      const el = document.querySelector('[data-slot="dialog-content"]');
      return Boolean(el && el.contains(document.activeElement));
    });
    if (!inside) failures.push(`dialog: el foco escapó de la trampa en el Tab ${i + 1}`);
  }
  await page.keyboard.press('Escape');
  await content.waitFor({ state: 'detached' }).catch(async () => {
    await content.waitFor({ state: 'hidden' });
  });
  const backOnTrigger = await page.evaluate(
    () => document.activeElement && document.activeElement.id === 'open-dialog'
  );
  if (!backOnTrigger) failures.push('dialog: el foco no volvió al trigger tras Escape');

  // --- Dialog: cierre desde el botón del footer (el botón de la casa interino).
  await page.click('#open-dialog');
  await content.waitFor({ state: 'visible' });
  await page.locator('[data-slot="dialog-footer"] >> text=Close').click();
  await content.waitFor({ state: 'detached' }).catch(async () => {
    await content.waitFor({ state: 'hidden' });
  });

  // --- Select: portal fuera de #root, alineación item-aligned, teclado, Escape.
  const trigger = page.locator('#spike-select-trigger');
  await trigger.click();
  const selectContent = page.locator('[data-slot="select-content"]');
  await selectContent.waitFor({ state: 'visible' });
  // Radix monta el contenido y enfoca/resalta el ítem seleccionado en un
  // efecto posterior al montaje: sin esta pausa, las teclas llegan antes que
  // ese efecto y la navegación por teclado parece rota sin estarlo.
  await page.waitForTimeout(200);
  const inPortal = await page.evaluate(() => {
    const el = document.querySelector('[data-slot="select-content"]');
    const root = document.getElementById('root');
    return Boolean(el && root && !root.contains(el) && document.body.contains(el));
  });
  if (!inPortal) failures.push('select: el contenido no se renderizó en un portal fuera de #root');
  const triggerBox = await trigger.boundingBox();
  const checkedBox = await page.locator('[data-slot="select-item"][data-state="checked"]').boundingBox();
  if (triggerBox && checkedBox) {
    // position="item-aligned": el ítem seleccionado se superpone al trigger;
    // el contenido entero queda desplazado hacia arriba por los ítems que
    // preceden al seleccionado, así que la caja a contrastar es la del ítem.
    const drift = Math.abs(checkedBox.y - triggerBox.y);
    if (drift > 4) {
      failures.push(`select: el ítem seleccionado no se superpone al trigger (deriva vertical ${drift.toFixed(1)}px)`);
    }
  } else {
    failures.push('select: sin bounding box del trigger o del ítem seleccionado');
  }
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await selectContent.waitFor({ state: 'detached' }).catch(async () => {
    await selectContent.waitFor({ state: 'hidden' });
  });
  const triggerText = (await trigger.innerText()).trim();
  if (!triggerText.includes('Opción C'))
    failures.push(`select: tras ArrowDown+Enter el trigger muestra «${triggerText}», no «Opción C»`);
  await trigger.click();
  await selectContent.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await selectContent.waitFor({ state: 'detached' }).catch(async () => {
    await selectContent.waitFor({ state: 'hidden' });
  });
}

async function spikeVariant(browser, label, stripCsp) {
  const failures = [];
  const cspErrors = [];
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.text().includes('Content Security Policy')) cspErrors.push(msg.text());
  });
  page.on('pageerror', (err) => failures.push(`${label}: pageerror: ${err.message}`));
  if (stripCsp) {
    await page.route('**/scripts/spike/index.html**', async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/<meta[^>]*Content-Security-Policy[^>]*>/, '');
      await route.fulfill({ response, body });
    });
  }
  await page.goto(`${SPIKE_URL}?theme=light`, { waitUntil: 'networkidle' });
  await checkProbes(page, 'light', failures);
  await checkPrimitives(page, failures);
  await page.goto(`${SPIKE_URL}?theme=dark`, { waitUntil: 'networkidle' });
  await checkProbes(page, 'dark', failures);
  await context.close();
  console.log(JSON.stringify({ variant: label, failures, cspErrors }, null, 2));
  return failures.length === 0 && (stripCsp || cspErrors.length === 0);
}

async function appCheck(browser) {
  const failures = [];
  const cspErrors = [];
  const context = await browser.newContext();
  await context.addInitScript(() => {
    try {
      localStorage.setItem('crossedarts-theme', 'dark');
    } catch {
      /* el propio script del tema tolera el fallo */
    }
  });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.text().includes('Content Security Policy')) cspErrors.push(msg.text());
  });
  page.on('pageerror', (err) => failures.push(`app: pageerror: ${err.message}`));
  await page.route('**/assets/*.js', async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    await route.continue();
  });
  await page.goto(APP_URL, { waitUntil: 'commit' });
  await page.waitForTimeout(800);
  const themeBeforeBundle = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (themeBeforeBundle !== 'dark') {
    failures.push(
      `app: data-theme antes del bundle = ${themeBeforeBundle}; el script en línea del tema no se ejecutó bajo la CSP`
    );
  }
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  const rootChildren = await page.evaluate(() => document.getElementById('root')?.childElementCount ?? 0);
  if (rootChildren === 0) failures.push('app: el shell no renderizó tras cargar el bundle');
  await context.close();
  console.log(JSON.stringify({ variant: 'app-check', failures, cspErrors }, null, 2));
  return failures.length === 0 && cspErrors.length === 0;
}

async function main() {
  const browser = await chromium.launch();
  try {
    if (process.argv.includes('--app-check')) {
      const ok = await appCheck(browser);
      process.exit(ok ? 0 : 1);
    }
    await run('npx', ['vite', 'build', '--config', 'scripts/spike/vite.spike.config.ts']);
    const preview = spawn('npx', ['vite', 'preview', '--config', 'scripts/spike/vite.spike.config.ts'], {
      cwd: frontendDir,
      detached: true,
      stdio: 'ignore'
    });
    try {
      await waitForUrl(SPIKE_URL);
      const okA = await spikeVariant(browser, 'A-sin-csp', true);
      const okB = await spikeVariant(browser, 'B-con-csp', false);
      process.exit(okA && okB ? 0 : 1);
    } finally {
      process.kill(-preview.pid, 'SIGTERM');
    }
  } finally {
    await browser.close();
  }
}

await main();
