import React from 'react';
import { FileUp, X, AlertTriangle, Loader2, Check } from 'lucide-react';
import type { Course } from '../../types/models.ts';
import type { ParsedDocument, ResourceDestinationType } from '../../lib/localIngestion/types.ts';
import { Button, InlineStatus } from '../ui/index.tsx';
import { Dialog, DialogClose, DialogContent } from '../ui/dialog.tsx';
import { Label } from '../ui/label.tsx';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';
import { Switch } from '../ui/switch.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

const LABEL_CLS = 'mb-1 text-meta text-ink';
const SELECT_CLS = 'w-full rounded-lg border-line bg-canvas text-body shadow-none dark:bg-canvas';

export interface DocumentPreviewData {
  file: File;
  parsed: ParsedDocument;
  isDuplicate: boolean;
  existingResourceId?: string;
}

export interface DocumentImportModalProps {
  previewDoc: DocumentPreviewData | null;
  previewDestinationType: ResourceDestinationType;
  onDestinationTypeChange: (type: ResourceDestinationType) => void;
  previewTargetId: string;
  onTargetIdChange: (id: string) => void;
  previewEnableSemantic: boolean;
  onEnableSemanticChange: (enabled: boolean) => void;
  isImporting: boolean;
  courses: Course[];
  onClose: () => void;
  onConfirm: () => void;
}

export const DocumentImportModal: React.FC<DocumentImportModalProps> = ({
  previewDoc,
  previewDestinationType,
  onDestinationTypeChange,
  previewTargetId,
  onTargetIdChange,
  previewEnableSemantic,
  onEnableSemanticChange,
  isImporting,
  courses,
  onClose,
  onConfirm
}) => {
  const { t } = useLanguage();

  return (
    <Dialog
      open={!!previewDoc}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {previewDoc && (
        <DialogContent
          showCloseButton={false}
          aria-labelledby="preview-title"
          className="max-h-[90vh] w-[calc(100%-2rem)] max-w-lg gap-0 overflow-y-auto rounded-xl border-line bg-raised p-4 shadow-pop sm:max-w-lg sm:p-6"
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
              <h3 id="preview-title" className="type-section flex min-w-0 items-center gap-2 text-ink">
                <FileUp size={17} className="shrink-0 text-accent" aria-hidden="true" /> Previsualización de importación
              </h3>
              <DialogClose asChild>
                <button
                  type="button"
                  aria-label={t('library.closePreview')}
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-2 text-faint hover:text-ink"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </DialogClose>
            </div>

            <div className="space-y-2.5 text-body">
              <dl className="grid grid-cols-1 gap-2 rounded-lg border border-line bg-canvas p-3 text-meta sm:grid-cols-2">
                <div>
                  <dt className="text-faint">Archivo:</dt>
                  <dd className="break-all font-semibold text-ink">{previewDoc.parsed.fileName}</dd>
                </div>
                <div>
                  <dt className="text-faint">Formato:</dt>
                  <dd className="font-semibold uppercase text-accent">{previewDoc.parsed.fileType}</dd>
                </div>
                <div>
                  <dt className="text-faint">Título detectado:</dt>
                  <dd className="break-words font-semibold text-ink">{previewDoc.parsed.title}</dd>
                </div>
                <div>
                  <dt className="text-faint">Autor:</dt>
                  <dd className="break-words text-muted">{previewDoc.parsed.author || 'No especificado'}</dd>
                </div>
                <div>
                  <dt className="text-faint">Páginas/Secciones:</dt>
                  <dd className="font-semibold text-ink">
                    {previewDoc.parsed.pageCount || previewDoc.parsed.sections.length}
                  </dd>
                </div>
                <div>
                  <dt className="text-faint">Palabras aproximadas:</dt>
                  <dd className="font-semibold text-ink">{previewDoc.parsed.estimatedWords || '~'}</dd>
                </div>
              </dl>

              {previewDoc.isDuplicate && (
                <InlineStatus tone="warning">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    <strong>Documento ya existente.</strong> Este archivo tiene la misma huella SHA-256 que un recurso
                    ya registrado en CrossedArts.
                  </span>
                </InlineStatus>
              )}

              <div className="space-y-1.5 pt-1">
                <Label className={LABEL_CLS} htmlFor="preview-destination">
                  Destino del recurso:
                </Label>
                <Select
                  value={previewDestinationType}
                  onValueChange={(value) => onDestinationTypeChange(value as ResourceDestinationType)}
                >
                  <SelectTrigger id="preview-destination" className={SELECT_CLS}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="standalone">Recurso independiente (Standalone)</SelectItem>
                      <SelectItem value="book">Nuevo libro / manual en Biblioteca</SelectItem>
                      <SelectItem value="course">Asociar a curso existente</SelectItem>
                      <SelectItem value="lesson">Asociar a lección existente</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>

              {previewDestinationType === 'course' && (
                <div className="space-y-1">
                  <Label className={LABEL_CLS} htmlFor="preview-target">
                    Selecciona el curso:
                  </Label>
                  <Select value={previewTargetId || undefined} onValueChange={onTargetIdChange}>
                    <SelectTrigger id="preview-target" className={SELECT_CLS}>
                      <SelectValue placeholder="-- Elige un curso --" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {courses.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.title}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-canvas p-2.5">
                <Label htmlFor="preview-semantic" className="text-meta text-ink">
                  Indexación semántica en segundo plano
                </Label>
                <Switch
                  id="preview-semantic"
                  checked={previewEnableSemantic}
                  onCheckedChange={onEnableSemanticChange}
                />
              </div>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-line pt-3 sm:flex-row sm:items-center sm:justify-end">
              <Button variant="quiet" className="w-full sm:w-auto" onClick={onClose}>
                Cancelar
              </Button>
              <Button
                variant="solid"
                className="min-h-[44px] w-full sm:w-auto"
                onClick={onConfirm}
                disabled={isImporting || previewDoc.isDuplicate}
              >
                {isImporting ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Check size={14} aria-hidden="true" />
                )}
                Importar a CrossedArts
              </Button>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
};
