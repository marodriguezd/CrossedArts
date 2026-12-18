import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { ProgressBar, resolveProgress, type ProgressBarProps } from '../src/components/ui/primitives.ts';
import { es } from '../src/i18n/locales/es.ts';

const render = (props: ProgressBarProps): string => renderToStaticMarkup(createElement(ProgressBar, props));

/* -------------------------------------------------------------------------- */
/* ProgressBar: el valor ARIA y el visual salen de la MISMA fuente acotada     */
/* -------------------------------------------------------------------------- */

test('36.1 ProgressBar acota aria-valuenow al rango visual (sin ARIA contradictoria)', () => {
  const over = render({ value: 150, max: 100, label: 'Progreso' });
  assert.match(over, /aria-valuenow="100"/, 'Un valor por encima del máximo se acota');
  assert.match(over, /aria-valuemax="100"/);
  assert.match(over, /width:100%/, 'El ancho visible coincide con el valor anunciado');

  const under = render({ value: -20, max: 100, label: 'Progreso' });
  assert.match(under, /aria-valuenow="0"/, 'Un valor negativo se acota a 0');
  assert.match(under, /width:0%/);
});

test('36.2 ProgressBar mantiene la proporción cuando el máximo no es 100', () => {
  const half = render({ value: 30, max: 60, label: 'Progreso' });
  assert.match(half, /aria-valuenow="30"/);
  assert.match(half, /aria-valuemax="60"/);
  assert.match(half, /width:50%/, 'El porcentaje visual deriva del mismo valor acotado');
});

test('36.3 resolveProgress es puro y maneja valores inválidos de forma determinista', () => {
  assert.deepEqual(resolveProgress(Number.NaN, 100), { value: 0, max: 100, percent: 0 });
  assert.deepEqual(resolveProgress(50, 0), { value: 50, max: 100, percent: 50 });
  assert.deepEqual(resolveProgress(10, 10), { value: 10, max: 10, percent: 100 });
  assert.deepEqual(resolveProgress(Number.POSITIVE_INFINITY, 100), { value: 0, max: 100, percent: 0 });
});

test('36.4 toda barra de progreso expone nombre y rango completos', () => {
  const html = render({ value: 5, label: 'Avance del curso' });
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-label="Avance del curso"/);
  assert.match(html, /aria-valuemin="0"/);
  assert.match(html, /aria-valuemax="100"/);
  assert.match(html, /aria-valuenow="5"/);
});

/* -------------------------------------------------------------------------- */
/* Shell: salto al contenido y diálogo móvil con foco confinado                */
/* -------------------------------------------------------------------------- */

test('36.5 el shell ofrece salto al contenido principal', () => {
  const source = readFileSync(new URL('../src/components/layout/Shell.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('href="#main-content"'), 'Debe existir un enlace "Saltar al contenido principal"');
  assert.ok(source.includes('id="main-content"'), 'El destino del salto debe existir en el DOM');
  assert.ok(source.includes("t('shell.skipLink')"), 'El enlace usa la clave de idioma shell.skipLink');
  assert.equal(
    es['shell.skipLink'],
    'Saltar al contenido principal',
    'El enlace debe tener texto visible al enfocarse'
  );
});

test('36.6 el cajón de navegación móvil atrapa el foco, cierra con Escape y lo restaura', async () => {
  // Hasta P1.3 este caso LEÍA la fuente de Shell.tsx y pineaba la trampa
  // artesanal (mobileNavRef, el listener de Tab, previouslyFocused). La trampa
  // ahora es de Radix (ui/drawer.ts) y el caso la verifica MONTANDO la misma
  // composición que usa el Shell — Drawer + DrawerTrigger + DrawerContent con
  // el botón de cierre marcado — sobre un DOM real (jsdom, devDependency solo
  // de test). Es el único caso de la suite que monta un componente con
  // efectos: su contrato ES un efecto (mover el foco), no un render estático.
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true
  });
  const { window } = dom;

  const globalSlot = globalThis as unknown as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (name: string, value: unknown) => {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    // defineProperty, no asignación: `navigator` y otros globales de Node 24
    // son getter-only y asignarlos lanzaría en modo estricto.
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

  const restoreGlobals = () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalSlot[name];
    }
  };

  const React = await import('react');
  const { createElement, useState } = React;
  const { createRoot } = await import('react-dom/client');
  const { Drawer, DrawerTrigger, DrawerContent } = await import('../src/components/ui/drawer.ts');
  const { act } = React;

  // La misma composición que monta Shell.tsx: disparador plano (Radix le pone
  // aria-expanded/aria-controls y le devuelve el foco al cerrar), contenido con
  // id y nombre accesible, y el botón de cierre marcado con data-drawer-close
  // (es el foco inicial, como el autoFocus del cajón artesanal).
  const Harness = () => {
    const [open, setOpen] = useState(false);
    return createElement(
      Drawer,
      { open, onOpenChange: setOpen },
      createElement(
        DrawerTrigger,
        { asChild: true },
        createElement('button', { type: 'button', 'aria-label': 'Abrir navegación' }, 'Abrir navegación')
      ),
      createElement(
        DrawerContent,
        { id: 'mobile-nav', 'aria-modal': true, 'aria-label': 'Navegación' },
        createElement(
          'button',
          {
            type: 'button',
            'data-drawer-close': true,
            'aria-label': 'Cerrar navegación',
            onClick: () => setOpen(false)
          },
          'Cerrar'
        ),
        createElement('button', { type: 'button' }, 'Panel'),
        createElement('button', { type: 'button' }, 'Biblioteca')
      )
    );
  };

  const container = window.document.createElement('div');
  window.document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  };
  const pressKey = async (key: string, shiftKey = false) => {
    const active = window.document.activeElement;
    assert.ok(active instanceof window.HTMLElement, 'Debe haber un elemento enfocado al pulsar la tecla');
    await act(async () => {
      active.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    });
    await settle();
  };

  try {
    await act(async () => {
      root.render(createElement(Harness));
    });
    const trigger = window.document.querySelector<HTMLButtonElement>('button[aria-label="Abrir navegación"]');
    assert.ok(trigger, 'El disparador del cajón debe existir');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'El disparador nace contraído');

    await act(async () => {
      trigger.focus();
      trigger.click();
    });
    await settle();

    const drawer = window.document.querySelector('[role="dialog"]');
    assert.ok(drawer, 'Al abrirse, el cajón se renderiza como diálogo');
    assert.equal(drawer.getAttribute('aria-modal'), 'true', 'Es un diálogo modal');
    assert.equal(drawer.id, 'mobile-nav', 'El diálogo conserva su id');
    assert.equal(drawer.getAttribute('aria-label'), 'Navegación', 'El diálogo conserva su nombre accesible');
    assert.equal(trigger.getAttribute('aria-controls'), 'mobile-nav', 'El disparador declara el diálogo que controla');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'El disparador se anuncia expandido');

    const buttons = Array.from(drawer.querySelectorAll<HTMLButtonElement>('button'));
    const closeButton = drawer.querySelector<HTMLButtonElement>('[data-drawer-close]');
    const lastButton = buttons[buttons.length - 1];
    assert.ok(closeButton && lastButton, 'El cajón debe contener botones enfocables');
    assert.equal(window.document.activeElement, closeButton, 'El foco inicial cae en el botón de cierre');

    // La trampa: el foco envuelve en los dos bordes y nunca sale del cajón.
    await act(async () => {
      lastButton.focus();
    });
    await pressKey('Tab');
    assert.equal(window.document.activeElement, closeButton, 'Tab desde el último devuelve el foco al primero');
    await pressKey('Tab', true);
    assert.equal(window.document.activeElement, lastButton, 'Shift+Tab desde el primero lleva el foco al último');

    // Escape cierra y el foco vuelve al disparador.
    await pressKey('Escape');
    assert.equal(window.document.querySelector('[role="dialog"]'), null, 'Escape cierra el cajón');
    assert.equal(window.document.activeElement, trigger, 'Al cerrar con Escape, el foco vuelve al disparador');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'El disparador vuelve a anunciarse contraído');

    // Reapertura y cierre con el botón de cierre: el foco también vuelve.
    await act(async () => {
      trigger.click();
    });
    await settle();
    const reopenedClose = window.document.querySelector<HTMLButtonElement>('[role="dialog"] [data-drawer-close]');
    assert.ok(reopenedClose, 'El cajón debe poder reabrirse');
    await act(async () => {
      reopenedClose.click();
    });
    await settle();
    assert.equal(window.document.querySelector('[role="dialog"]'), null, 'El botón de cierre cierra el cajón');
    assert.equal(window.document.activeElement, trigger, 'Tras cerrar con el botón, el foco vuelve al disparador');
  } finally {
    await act(async () => {
      root.unmount();
    });
    restoreGlobals();
  }
});
