import React from 'react';
import { Bookmark, X } from 'lucide-react';
import type { LearningResource } from '../../types/models.ts';
import { Button } from '../ui/index.tsx';
import { Dialog, DialogClose, DialogContent } from '../ui/dialog.tsx';

export interface DocumentSourceMeta {
  resource: LearningResource | null;
  sourceType: string;
  fileName?: string;
  fingerprint?: string;
  sectionCount: number;
  notesCount: number;
}

export interface DocumentProvenanceModalProps {
  isOpen: boolean;
  data?: DocumentSourceMeta;
  onClose: () => void;
}

export const DocumentProvenanceModal: React.FC<DocumentProvenanceModalProps> = ({ isOpen, data, onClose }) => {
  return (
    <Dialog
      open={isOpen && !!data}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {data && (
        <DialogContent
          showCloseButton={false}
          aria-labelledby="source-title"
          className="max-h-[90vh] w-[calc(100%-2rem)] max-w-md gap-0 overflow-y-auto rounded-xl border-line bg-raised p-4 shadow-pop sm:max-w-md sm:p-6"
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
              <h3 id="source-title" className="type-section flex min-w-0 items-center gap-2 text-ink">
                <Bookmark size={17} className="shrink-0 text-accent" aria-hidden="true" /> Origen del recurso
              </h3>
              <DialogClose asChild>
                <button
                  type="button"
                  aria-label="Cerrar visor de origen"
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-2 text-faint hover:text-ink"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </DialogClose>
            </div>

            <dl className="space-y-2 rounded-lg border border-line bg-canvas p-3 text-meta">
              <div>
                <dt className="text-faint">Título:</dt>
                <dd className="font-semibold text-ink">{data.resource?.title}</dd>
              </div>
              <div>
                <dt className="text-faint">Tipo de fuente:</dt>
                <dd className="font-semibold text-accent">{data.sourceType}</dd>
              </div>
              {data.fileName && (
                <div>
                  <dt className="text-faint">Archivo original:</dt>
                  <dd className="break-all font-mono text-ink">{data.fileName}</dd>
                </div>
              )}
              {data.fingerprint && (
                <div>
                  <dt className="text-faint">Huella digital (SHA-256):</dt>
                  <dd className="break-all font-mono text-muted">{data.fingerprint}</dd>
                </div>
              )}
              <div>
                <dt className="text-faint">Fragmentos de estudio creados:</dt>
                <dd className="font-semibold text-success">{data.sectionCount} fragmentos</dd>
              </div>
            </dl>

            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <Button variant="outline" className="min-h-[44px] w-full sm:w-auto" onClick={onClose}>
                Cerrar
              </Button>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
};
