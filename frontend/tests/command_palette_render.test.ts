import test, { afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactElement } from 'react';
import type { CommandPalette as CommandPaletteComponent } from '../src/components/common/CommandPalette.ts';
import type {
  buildPaletteCatalog as BuildPaletteCatalog,
  PaletteCatalogInput
} from '../src/services/commandPalette.ts';
import type { makeCatalogInput as MakeCatalogInput } from './helpers/paletteFixtures.ts';

// La paleta vive sobre Dialog de Radix (Portal) y cmdk: el render estático en
// servidor no produce NADA de un Portal, y la selección de cmdk
// (`aria-activedescendant`, `aria-selected`) solo existe tras sus efectos. Por
// eso estos casos MONTAN la composición real sobre jsdom — el patrón del caso
// 36.6 de `accessibility_hardening.test.ts` — y afirman sobre el DOM vivo. Las
// aserciones son las de la era del render estático; donde el mecanismo de
// marcado cambió (los grupos de cmdk se nombran por `aria-labelledby`, no por
// `aria-label`), la aserción resuelve la referencia en vez de leer el atributo
// viejo. Los globales jsdom se instalan ANTES de importar cualquier módulo que
// toque Radix: si `@radix-ui/react-use-layout-effect` se carga antes, su
// `canUseDOM` queda fijado a falso y los efectos de Radix mueren (la lección
// de 36.6). El idioma se fija a es-ES sobre el `navigator` de jsdom, como el
// fichero hacía con el global: `useLanguage()` resuelve 'auto' desde ahí y las
// aserciones de copy son en español.

type CommandPaletteType = typeof CommandPaletteComponent;
type Root = { render: (el: ReactElement) => void; unmount: () => void };

let windowRef: Window & typeof globalThis;
let createElementFn: typeof import('react').createElement;
let actFn: typeof import('react').act;
let createRootFn: (container: Element) => Root;
let renderToStaticMarkupFn: typeof import('react-dom/server').renderToStaticMarkup;
let CommandPaletteFn: CommandPaletteType;
let buildPaletteCatalogFn: typeof BuildPaletteCatalog;
let emptyCatalog: typeof MakeCatalogInput;

interface Mount {
  html: string;
  root: Root;
  container: HTMLDivElement;
}

let current: Mount | null = null;

async function unmountCurrent(): Promise<void> {
  if (!current) return;
  const { root, container } = current;
  current = null;
  await actFn(async () => {
    root.unmount();
  });
  container.remove();
}

before(async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true
  });
  const { window } = dom;
  windowRef = window as Window & typeof globalThis;

  // El idioma de las aserciones: español, fijado sobre el navigator de jsdom.
  Object.defineProperty(window.navigator, 'language', { value: 'es-ES', configurable: true });
  Object.defineProperty(window.navigator, 'languages', { value: ['es-ES'], configurable: true });

  const install = (name: string, value: unknown) => {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  install('window', window);
  install('document', window.document);
  install('navigator', window.navigator);
  install('HTMLElement', window.HTMLElement);
  install('HTMLButtonElement', window.HTMLButtonElement);
  install('Element', window.Element);
  install('Node', window.Node);
  install('NodeFilter', window.NodeFilter);
  install('SVGElement', window.SVGElement);
  install('MutationObserver', window.MutationObserver);
  install('KeyboardEvent', window.KeyboardEvent);
  install('MouseEvent', window.MouseEvent);
  install('Event', window.Event);
  install('CustomEvent', window.CustomEvent);
  install('getComputedStyle', window.getComputedStyle.bind(window));
  install('requestAnimationFrame', window.requestAnimationFrame.bind(window));
  install('cancelAnimationFrame', window.cancelAnimationFrame.bind(window));
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // Huecos de jsdom que la composición necesita y el navegador da: cmdk mide
  // su lista con ResizeObserver y desplaza la opción activa con
  // scrollIntoView; jsdom no implementa ninguno de los dos.
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  install('ResizeObserver', ResizeObserverStub);
  window.HTMLElement.prototype.scrollIntoView = () => {};

  const React = await import('react');
  createElementFn = React.createElement;
  actFn = React.act;
  const client = await import('react-dom/client');
  createRootFn = client.createRoot as (container: Element) => Root;
  const server = await import('react-dom/server');
  renderToStaticMarkupFn = server.renderToStaticMarkup;
  CommandPaletteFn = (await import('../src/components/common/CommandPalette.ts')).CommandPalette;
  buildPaletteCatalogFn = (await import('../src/services/commandPalette.ts')).buildPaletteCatalog;
  emptyCatalog = (await import('./helpers/paletteFixtures.ts')).makeCatalogInput;
});

afterEach(async () => {
  await unmountCurrent();
});

// defectos de accesibilidad: la cadena `aria-controls` estaba, el árbol no.

interface RenderOptions {
  query?: string;
  items?: PaletteCatalogInput;
}

async function settle(): Promise<void> {
  // Radix mueve el foco y cmdk registra opciones y fija la selección en
  // efectos: dos rondas de pausa bajo `act` dejan el DOM en su estado final.
  await actFn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  await actFn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function render(open: boolean, { query = '', items }: RenderOptions = {}): Promise<Mount> {
  await unmountCurrent();
  const container = windowRef.document.createElement('div');
  windowRef.document.body.appendChild(container);
  const root = createRootFn(container);
  const element = createElementFn(CommandPaletteFn, {
    isOpen: open,
    onClose: () => {},
    onExecute: () => {},
    initialQuery: query,
    items: buildPaletteCatalogFn(items ?? emptyCatalog())
  });
  await actFn(async () => {
    root.render(element);
  });
  await settle();
  const mount: Mount = { html: windowRef.document.body.innerHTML, root, container };
  current = mount;
  return mount;
}

/** Atributo de una etiqueta del HTML renderizado. */
function attr(html: string, tag: string, name: string): string | null {
  const tagMatch = new RegExp(`<${tag}\\b[^>]*>`).exec(html);
  if (!tagMatch) return null;
  return new RegExp(`${name}="([^"]*)"`).exec(tagMatch[0])?.[1] ?? null;
}

/** Atributo de la PRIMERA etiqueta que declara `attrName="attrValue"`. */
function attrOf(html: string, attrName: string, attrValue: string, name: string): string | null {
  const tag = new RegExp(`<[a-z]+\\b[^>]*${attrName}="${attrValue}"[^>]*>`).exec(html);
  if (!tag) return null;
  return new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag[0])?.[1] ?? null;
}

// Texto realmente visible para el usuario: sin etiquetas y con las entidades des-escapadas. Es la lectura honesta del HTML: si una nota trae `<script>`, lo que el ojo ve es literalmente `<script>`, no una etiqueta ejecutable.
function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&amp;/g, '&');
}

/** Nombre accesible de cada grupo: cmdk lo enlaza con `aria-labelledby` al rótulo. */
function groupNames(): string[] {
  return [...windowRef.document.querySelectorAll('[role="group"]')].map((group) => {
    const labelledBy = group.getAttribute('aria-labelledby');
    const fromRef = labelledBy ? windowRef.document.getElementById(labelledBy)?.textContent : null;
    return (fromRef ?? group.getAttribute('aria-label') ?? '').trim();
  });
}

test('19.27 El diálogo se renderiza con su contrato ARIA real', async () => {
  const { html } = await render(true);

  const dialog = /<div[^>]*role="dialog"[^>]*>/.exec(html);
  assert.ok(dialog, 'Debe existir un elemento con role="dialog"');
  assert.ok(html.includes('aria-modal="true"'), 'El diálogo debe ser modal');

  // `aria-labelledby` debe apuntar a un `sr-only` que exista de verdad.
  const labelledBy = attrOf(html, 'role', 'dialog', 'aria-labelledby');
  assert.ok(labelledBy, 'El diálogo debe tener título enlazado');
  assert.ok(
    new RegExp(`id="${labelledBy}"`).test(html),
    `aria-labelledby="${labelledBy}" debe apuntar a un elemento existente`
  );
  assert.ok(html.includes('Paleta de comandos'), 'El diálogo debe tener nombre legible');

  // Patrón combobox completo.
  assert.ok(html.includes('role="combobox"'));
  assert.ok(html.includes('aria-autocomplete="list"'));
  assert.ok(html.includes('role="listbox"'));
  assert.ok(html.includes('role="option"'));
  assert.ok(html.includes('role="group"'), 'Los resultados se agrupan semánticamente');
  assert.ok(html.includes('aria-live="polite"'), 'El número de resultados debe anunciarse');
});

test('19.28 El listbox existe SIEMPRE, aunque no haya nada que mostrar', async () => {
  // Este es el defecto 1, y el más grave: con cero resultados `aria-controls` quedaba apuntando a un id inexistente, justo cuando más se necesita leer.
  const { html } = await render(true, { items: emptyCatalog(), query: 'nada de esto existe' });

  const listboxId = attrOf(html, 'role', 'listbox', 'id');
  assert.ok(listboxId, 'El listbox debe montarse incluso sin resultados');

  const controls = attr(html, 'input', 'aria-controls');
  assert.ok(controls, 'El combobox debe declarar aria-controls');
  assert.equal(controls, listboxId, 'aria-controls debe apuntar al id REAL del listbox, no a uno inventado');

  // Y el mensaje de vacío existe, pero FUERA del listbox: no son opciones. En
  // el DOM vivo se comprueba sobre el elemento, no sobre índices de texto.
  assert.ok(html.includes('Sin resultados'), 'Debe explicarse que no hay resultados');
  const listbox = windowRef.document.querySelector('[role="listbox"]');
  assert.ok(listbox, 'El listbox debe existir en el DOM');
  assert.ok(!listbox.textContent?.includes('Sin resultados'), 'El mensaje de vacío no debe ser contenido del listbox');
});

test('19.29 aria-activedescendant apunta a una option que existe', async () => {
  const { html } = await render(true, { items: emptyCatalog() });

  // cmdk publica el descendiente activo desde su almacén de selección, y ese
  // almacén arranca vacío: el atributo aparece cuando la navegación lo fija,
  // que es exactamente cuando un lector de pantalla lo necesita. El caso
  // navega de verdad (↓ sobre el campo) y afirma sobre ese estado.
  const input = windowRef.document.querySelector('input');
  assert.ok(input, 'El campo debe existir');
  await actFn(async () => {
    input.dispatchEvent(new windowRef.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  });
  await settle();

  const active = windowRef.document.querySelector('input')?.getAttribute('aria-activedescendant');
  assert.ok(active, 'Debe anunciarse el elemento activo');
  const activeEl = windowRef.document.getElementById(active);
  assert.ok(activeEl, `aria-activedescendant="${active}" debe corresponder a una option existente`);
  assert.equal(
    activeEl.getAttribute('role'),
    'option',
    'El elemento activo debe ser una option, no un elemento cualquiera'
  );
  assert.equal(activeEl.getAttribute('aria-selected'), 'true', 'La option activa debe anunciarse seleccionada');
  assert.ok(html.includes('role="option"'), 'Debe haber opciones en el documento');
});

test('19.30 La paleta se sitúa por encima de cualquier otro overlay', async () => {
  const { html } = await render(true);
  // Por encima del cajón IA (z-50) y de ConfirmDialog (z-60).
  assert.ok(html.includes('z-[70]'), 'El overlay debe ir en z-[70]');
});

test('19.31 El resaltado marca el tramo EXACTO, con los acentos intactos', async () => {
  const { html } = await render(true, {
    query: 'react',
    items: {
      ...emptyCatalog(),
      lessons: [
        {
          lessonId: 'l1',
          lessonTitle: 'Introducción a React',
          lessonContent: '',
          durationMinutes: 10,
          moduleTitle: 'Base',
          courseId: 'c1',
          courseTitle: 'Curso'
        }
      ]
    }
  });

  // "Introducción" mide 12 caracteres en NFC y 13 en NFD. Si el resaltado se calculara sobre la forma normalizada, el <mark> se desplazaría y partiría la palabra. Aquí el <mark> contiene exactamente "React".
  assert.ok(html.includes('<mark'), 'El resaltado debe usar <mark>');
  assert.ok(html.includes('>React</mark>'), 'El <mark> debe contener el tramo original');

  // El texto completo debe seguir siendo reconstruible: nada se pierde ni se duplica.
  const text = html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");
  assert.ok(text.includes('Introducción a React'), 'La palabra con tilde debe quedar intacta');
});

test('19.32 Un título con HTML se ESCAPA: se muestra, no se interpreta', async () => {
  const { html } = await render(true, {
    query: 'script',
    items: {
      ...emptyCatalog(),
      notes: [
        {
          id: 'n1',
          title: '<script>alert(1)</script>',
          content: 'cuerpo con <img src=x onerror=alert(1)>',
          resource_id: null,
          lesson_id: null,
          created_at: '',
          updated_at: '',
          tags: []
        }
      ]
    }
  });

  // Lo que el usuario lee es el texto original, punto por punto: el <mark> parte la entidad escapada pero el conjunto es idéntico al título real.
  assert.ok(
    visibleText(html).includes('<script>alert(1)</script>'),
    'El título debe mostrarse literal, sin alterar un solo carácter'
  );

  // Y ninguna etiqueta real llega al DOM.
  assert.ok(!/<script[\s>]/i.test(html), 'No puede aparecer una etiqueta script real');
  assert.ok(!/<img[\s>]/i.test(html), 'No puede aparecer una etiqueta img real');

  // `onerror=` sí aparece, pero como TEXTO escapado. Lo que no puede pasar es que viva dentro de una etiqueta, que es donde el navegador lo ejecutaría.
  const etiquetas = html.match(/<[^>]*>/g) ?? [];
  for (const etiqueta of etiquetas) {
    assert.ok(!/onerror/i.test(etiqueta), `Un manejador sobrevivió dentro de una etiqueta: ${etiqueta}`);
  }
});

test('19.33 El fragmento del cuerpo aparece cuando la coincidencia pasa del resumen', async () => {
  const filler = 'contenido '.repeat(60);
  const { html } = await render(true, {
    query: 'supermemo',
    items: {
      ...emptyCatalog(),
      lessons: [
        {
          lessonId: 'l1',
          lessonTitle: 'Protocolo de repaso',
          lessonContent: `${filler}y aquí aparece SuperMemo-2 al final del documento`,
          durationMinutes: 5,
          moduleTitle: 'Módulo',
          courseId: 'c1',
          courseTitle: 'Curso'
        }
      ]
    }
  });

  // El término está en el cuerpo, muy lejos del título: sin el nivel `body` la paleta no lo encontraría, y sin el fragmento el usuario no sabría por qué sale.
  assert.ok(html.includes('SuperMemo'), 'Debe mostrarse el fragmento que casó');
  assert.ok(html.includes('…'), 'El fragmento se recorta con elipsis');
  assert.ok(!html.includes(filler), 'El cuerpo entero no debe volverse el subtítulo');
});

test('19.34 El subtítulo de una nota es un resumen, no el cuerpo entero', async () => {
  const largo = 'palabra '.repeat(500);
  const { html } = await render(true, {
    items: {
      ...emptyCatalog(),
      notes: [
        {
          id: 'n1',
          title: 'Nota larga',
          content: largo,
          resource_id: null,
          lesson_id: null,
          created_at: '',
          updated_at: '',
          tags: []
        }
      ]
    }
  });

  // El CSS trunca visualmente, pero el cuerpo entero seguiría siendo miles de nodos de texto en el DOM y taparía además el nivel `body`.
  assert.ok(html.includes('palabra'), 'El resumen debe conservar contenido');
  assert.ok(!html.includes(largo), 'El cuerpo completo no debe estar en el DOM');
});

test('19.35 initialQuery siembra el campo al abrir', async () => {
  await render(true, { query: 'aulas' });
  // En el DOM vivo el valor se lee de la propiedad del input: es lo que el
  // usuario ve tecleado (el atributo HTML solo guarda el valor por defecto).
  const input = windowRef.document.querySelector('input');
  assert.equal(input?.value, 'aulas', 'El campo debe abrirse con la consulta inicial');
});

test('19.36 initialQuery es opcional y por defecto abre vacío', async () => {
  await render(true);
  const input = windowRef.document.querySelector('input');
  assert.equal(input?.value, '', 'Sin initialQuery el campo arranca vacío');
});

test('19.37 Cerrada la paleta no renderiza nada', async () => {
  await render(false);
  assert.equal(windowRef.document.querySelector('[role="dialog"]'), null, 'Sin diálogo en el DOM');
  assert.equal(windowRef.document.querySelector('input'), null, 'Sin campo en el DOM');
  assert.equal(windowRef.document.body.textContent, '', 'Un overlay cerrado no debe dejar nodos en el DOM');
});

test('19.38 El contador announced en singular y en plural', async () => {
  const uno = await render(true, {
    query: 'Repasar',
    items: emptyCatalog()
  });
  assert.ok(uno.html.includes('1 resultado'), 'Debe decir "1 resultado" en singular');
  assert.ok(!uno.html.includes('1 resultados'), 'Nunca "1 resultados"');

  const varios = await render(true, { items: emptyCatalog() });
  // El total se deriva del catálogo real: añadir una acción nueva no debe romper el contador ni obligar a cuadrar un número mágico a mano.
  const esperados = buildPaletteCatalogFn(emptyCatalog()).length;
  assert.ok(varios.html.includes(`${esperados} resultados`), `Debe contar todos los resultados (${esperados})`);
});

test('19.39 La leyenda de teclado se renderiza con el estilo del sistema', async () => {
  const { html } = await render(true);
  assert.ok(html.includes('<kbd'), 'La leyenda debe usar elementos kbd');
  for (const atajo of ['navegar', 'abrir', 'cerrar']) {
    assert.ok(html.includes(atajo), `Falta la leyenda "${atajo}"`);
  }
});

test('19.40 Sin resultados no hay referencias ARIA colgantes', async () => {
  const { html } = await render(true, { query: 'zzzzz', items: emptyCatalog() });

  // Cualquier id referenciado por aria-* debe existir en el documento renderizado.
  const referenciados = [...html.matchAll(/aria-(?:controls|labelledby|activedescendant)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter(Boolean);

  for (const id of referenciados) {
    assert.ok(html.includes(`id="${id}"`), `aria-* apunta a "${id}", que no existe`);
  }
});

test('19.41 Ninguna nota puede inyectar etiquetas en el DOM', async () => {
  // El <mark> solo puede salir de un hijo de React. Si alguien reintrodujera `dangerouslySetInnerHTML`, este título volvería a ejecutarse; la reconstrucción del texto visible lo detecta sin depender de una auditoría de fuente.
  const titulo = '<img src=x onerror="alert(1)">';
  const { html } = await render(true, {
    query: 'img',
    items: {
      ...emptyCatalog(),
      notes: [
        {
          id: 'n1',
          title: titulo,
          content: '',
          resource_id: null,
          lesson_id: null,
          created_at: '',
          updated_at: '',
          tags: []
        }
      ]
    }
  });

  assert.ok(!/<img[\s>]/i.test(html), 'Ninguna img real puede aparecer en el DOM');
  assert.ok(visibleText(html).includes(titulo), 'El texto debe conservarse literal');
});

test('19.42 El componente renderiza en el servidor sin tocar el DOM', () => {
  // `renderToStaticMarkup` no ejecuta `useEffect`: si el render tocara `document` o `window` fuera del efecto, esto reventaría. El Portal de Radix no produce marcado en el servidor (eso es diseño, no un error): la garantía que se afirma es que el render es estructuralmente seguro antes de que exista el navegador.
  const el: ReactElement = createElementFn(CommandPaletteFn, {
    isOpen: true,
    onClose: () => {},
    onExecute: () => {},
    items: buildPaletteCatalogFn(emptyCatalog())
  });
  assert.doesNotThrow(() => renderToStaticMarkupFn(el));
});

test('19.43 Un recurso importado se renderiza con su grupo y su icono', async () => {
  // El grupo nuevo obliga a tocar `GROUP_ICONS`: sin entrada ahí, el icono sería `undefined` y React reventaría al renderizar. Esta prueba lo cubre de verdad.
  const { html } = await render(true, {
    query: 'supermemo',
    items: {
      ...emptyCatalog(),
      resources: [
        {
          resourceId: 'r1',
          resourceTitle: 'Repetición espaciada',
          resourceDescription: 'El algoritmo SuperMemo-2 en detalle',
          resourceCategory: 'Aprendizaje',
          resourceType: 'pdf'
        }
      ]
    }
  });

  assert.ok(html.includes('Repetición'), 'El recurso debe mostrarse');
  // La consulta casó con el CUERPO, así que el subtítulo muestra el fragmento que explica el resultado, no la categoría. Es el comportamiento correcto.
  assert.ok(html.includes('SuperMemo'), 'El subtítulo debe ser el fragmento que casó');

  // El grupo se anuncia con su nombre: cmdk lo enlaza por `aria-labelledby`
  // al rótulo, y el nombre resuelto debe ser «Recursos».
  assert.ok(groupNames().includes('Recursos'), 'El grupo debe anunciarse como "Recursos"');
  assert.ok(html.includes('Recursos'), 'Y tener su rótulo visible');

  // Icono presente: un icono real de lucide, no un hueco.
  assert.ok(html.includes('lucide-file-down'), 'El grupo recurso necesita su icono en el mapa');
});

test('19.44 Ningun grupo se queda sin nombre accesible', async () => {
  // Los rótulos visibles se ocultan al lector de pantalla porque el `role="group"` ya los lleva enlazados en `aria-labelledby`. Ninguno debe quedarse mudo.
  await render(true, {
    query: 'repetición',
    items: {
      ...emptyCatalog(),
      resources: [
        {
          resourceId: 'r1',
          resourceTitle: 'Repetición espaciada',
          resourceDescription: 'detalle',
          resourceType: 'pdf'
        }
      ],
      notes: [
        {
          id: 'n1',
          title: 'Repetición y olvido',
          content: 'cuerpo',
          resource_id: null,
          lesson_id: null,
          created_at: '',
          updated_at: '',
          tags: []
        }
      ]
    }
  });

  const grupos = groupNames();
  assert.ok(grupos.length >= 2, 'Debe aparecer más de un grupo');
  for (const g of grupos) {
    assert.ok(g.trim().length > 0, 'Ningún grupo puede quedarse sin nombre accesible');
  }
});
