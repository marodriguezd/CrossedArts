import React from 'react';
import ReactDOM from 'react-dom/client';
import '../../src/index.css';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '../../src/components/ui/dialog.tsx';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '../../src/components/ui/select.tsx';

// Spike desechable (pasada 0, D4): monta dialog y select REALES de shadcn/Radix
// fuera de la app (la entrada de build de la app es /index.html; esta página
// nunca entra en su bundle ni en su navegación). El tema llega por query
// (?theme=dark) para poder contrastar los estilos computados en ambos temas.

if (new URLSearchParams(window.location.search).get('theme') === 'dark') {
  document.documentElement.setAttribute('data-theme', 'dark');
}

function Spike() {
  return (
    <main className="grid gap-6 p-6">
      <h1 className="type-title">Spike Radix + CSP</h1>

      <section className="flex items-center gap-4">
        <Dialog>
          <DialogTrigger asChild>
            <button
              id="open-dialog"
              type="button"
              className="h-9 rounded-lg border border-line-strong bg-surface px-4 text-secondary font-medium text-ink"
            >
              Abrir diálogo
            </button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Diálogo de prueba</DialogTitle>
              <DialogDescription>Verifica foco atrapado, Escape y retorno de foco.</DialogDescription>
            </DialogHeader>
            <label className="grid gap-1 text-secondary text-muted">
              Campo dentro del diálogo
              <input id="spike-input" className="h-9 rounded-md border border-line bg-surface px-2 text-ink" />
            </label>
            <DialogFooter showCloseButton>
              <button id="spike-confirm" type="button" className="h-9 rounded-lg bg-accent px-4 text-secondary font-medium text-on-accent">
                Confirmar
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Select defaultValue="b">
          <SelectTrigger id="spike-select-trigger" className="w-48">
            <SelectValue placeholder="Elige una opción" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>Opciones</SelectLabel>
              <SelectItem value="a">Opción A</SelectItem>
              <SelectItem value="b">Opción B</SelectItem>
              <SelectItem value="c">Opción C</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </section>

      <section className="grid max-w-xl gap-2">
        <div id="probe-background" className="bg-background p-2 text-foreground">background / foreground</div>
        <div id="probe-card" className="bg-card p-2 text-card-foreground">card / card-foreground</div>
        <div id="probe-popover" className="bg-popover p-2 text-popover-foreground">popover / popover-foreground</div>
        <div id="probe-primary" className="bg-primary p-2 text-primary-foreground">primary / primary-foreground</div>
        <div id="probe-secondary" className="bg-secondary p-2 text-secondary-foreground">secondary / secondary-foreground</div>
        <div id="probe-muted" className="bg-muted p-2 text-muted-foreground">muted / muted-foreground</div>
        <div id="probe-destructive" className="bg-destructive p-2 text-destructive-foreground">destructive</div>
        <div id="probe-accent" className="bg-accent p-2 text-accent-foreground">accent / accent-foreground</div>
        <div id="probe-border" className="border-2 border-border p-2">border</div>
        <div id="probe-ring" className="p-2 ring-2 ring-ring">ring</div>
      </section>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Spike />
  </React.StrictMode>
);
