import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { X, Upload, Plus, Trash2, Image as ImageIcon, Eye, Layers, Check, AlertCircle } from 'lucide-react';
import type { ImageOcclusionData, OcclusionMask } from '../../types/models.ts';
import { isTopOverlay, pushOverlay, removeOverlay } from '../../services/overlayStack.ts';
import { dao } from '../../db/dao.ts';
import { Button, Kbd, cn } from '../ui/index.tsx';
import { Dialog, DialogClose, DialogContent } from '../ui/dialog.tsx';

/** The editor layer, restated for the overlay it renders with: page dialogs sit
 * above the AI drawer and below the confirmation layer (layering contract 37.3).
 * The scrim keeps this editor's darker ink/60 — the Dialog default is ink/40. */
const OCCLUSION_OVERLAY_LAYER = 'fixed inset-0 z-50 bg-ink/60';

interface ImageOcclusionEditorProps {
  isOpen: boolean;
  onClose: () => void;
  onCardSaved: (cardId: string) => void;
  resourceId?: string;
  lessonId?: string;
}

interface DragBox {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

export const ImageOcclusionEditor: React.FC<ImageOcclusionEditorProps> = ({
  isOpen,
  onClose,
  onCardSaved,
  resourceId,
  lessonId
}) => {
  const { t } = useLanguage();
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [mode, setMode] = useState<'hide_all_reveal_one' | 'hide_one_reveal_one'>('hide_all_reveal_one');
  const [masks, setMasks] = useState<OcclusionMask[]>([]);
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [dragBox, setDragBox] = useState<DragBox | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleProcessImage = useCallback(
    (file: File) => {
      if (!file.type.startsWith('image/')) {
        setErrorMsg(t('occlusion.errInvalidImage'));
        return;
      }
      setErrorMsg(null);
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        setImageDataUrl(result);
        if (!front) {
          setFront(`Identifica los elementos: ${file.name.replace(/\.[^/.]+$/, '')}`);
        }
      };
      reader.readAsDataURL(file);
    },
    [front, t]
  );

  // Paste support (Ctrl+V)
  useEffect(() => {
    if (!isOpen) return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const file = items[i].getAsFile();
          if (file) {
            handleProcessImage(file);
            break;
          }
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [isOpen, handleProcessImage]);

  // Overlay registry: while the editor is open it holds a stack entry so its
  // Escape guard (and every other overlay's guard) knows who is on top. Radix
  // owns the actual key handling.
  useEffect(() => {
    if (!isOpen) return;
    pushOverlay('occlusion-editor');
    return () => {
      removeOverlay('occlusion-editor');
    };
  }, [isOpen]);

  // Mask coordinates are relative to the image container, expressed as 0..100 percent
  const getRelativeCoordinates = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return { x: 0, y: 0 };
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    return { x, y };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!imageDataUrl) return;
    // If the click landed directly on a button or input, do not start a new drawing
    if ((e.target as HTMLElement).closest('button, input')) return;
    const coords = getRelativeCoordinates(e);
    setDragBox({
      startX: coords.x,
      startY: coords.y,
      currentX: coords.x,
      currentY: coords.y
    });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    const coords = getRelativeCoordinates(e);
    setDragBox((prev) => (prev ? { ...prev, currentX: coords.x, currentY: coords.y } : null));
  };

  const handleMouseUp = () => {
    if (!dragBox) return;
    const minX = Math.min(dragBox.startX, dragBox.currentX);
    const minY = Math.min(dragBox.startY, dragBox.currentY);
    const width = Math.abs(dragBox.currentX - dragBox.startX);
    const height = Math.abs(dragBox.currentY - dragBox.startY);

    // Ignore accidental tiny clicks (< 2% width or height)
    if (width >= 2 && height >= 2) {
      const newMask: OcclusionMask = {
        id: `mask_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        x: Math.round(minX * 100) / 100,
        y: Math.round(minY * 100) / 100,
        width: Math.round(width * 100) / 100,
        height: Math.round(height * 100) / 100,
        label: `Elemento ${masks.length + 1}`,
        orderIndex: masks.length + 1
      };
      setMasks((prev) => [...prev, newMask]);
      setSelectedMaskId(newMask.id);
    }
    setDragBox(null);
  };

  const handleDeleteMask = (id: string) => {
    setMasks((prev) => prev.filter((m) => m.id !== id));
    if (selectedMaskId === id) setSelectedMaskId(null);
  };

  const handleUpdateMaskLabel = (id: string, label: string) => {
    setMasks((prev) => prev.map((m) => (m.id === id ? { ...m, label } : m)));
  };

  const handleSave = async () => {
    if (!imageDataUrl) {
      setErrorMsg(t('occlusion.errNoImage'));
      return;
    }
    if (masks.length === 0) {
      setErrorMsg(t('occlusion.errNoMask'));
      return;
    }
    if (!front.trim()) {
      setErrorMsg(t('occlusion.errNoFront'));
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);

    try {
      // The bitmap is stored ONCE, as a media asset. `extra_data` only keeps the
      // id: embedding the data URL there too duplicated every image inside the
      // SQLite file (and inside every JSON backup).
      const mediaId = await dao.saveMediaAsset({
        mime_type: imageDataUrl.startsWith('data:image/svg') ? 'image/svg+xml' : 'image/png',
        data: imageDataUrl
      });

      const occlusionData: ImageOcclusionData = {
        imageId: mediaId,
        mode,
        masks
      };

      const labelsSummary = masks.map((m, i) => `${i + 1}. ${m.label || 'Sin etiqueta'}`).join('\n');
      const finalBack = back.trim() ? `${back.trim()}\n\n---\n${labelsSummary}` : labelsSummary;

      const res = await dao.createFlashcard({
        resource_id: resourceId,
        lesson_id: lessonId,
        front: front.trim(),
        back: finalBack,
        card_type: 'image_occlusion',
        extra_data: JSON.stringify(occlusionData)
      });

      if (!res.success || !res.id) {
        throw new Error(res.error || 'No se pudo guardar la tarjeta');
      }

      onCardSaved(res.id);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || t('occlusion.errSave'));
    } finally {
      setIsSaving(false);
    }
  };

  // Temporary drag rectangle
  const getTempBoxStyle = () => {
    if (!dragBox) return null;
    const minX = Math.min(dragBox.startX, dragBox.currentX);
    const minY = Math.min(dragBox.startY, dragBox.currentY);
    const width = Math.abs(dragBox.currentX - dragBox.startX);
    const height = Math.abs(dragBox.currentY - dragBox.startY);
    return {
      left: `${minX}%`,
      top: `${minY}%`,
      width: `${width}%`,
      height: `${height}%`
    };
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        overlayClassName={OCCLUSION_OVERLAY_LAYER}
        role="dialog"
        aria-modal={true}
        aria-labelledby="occlusion-editor-title"
        onEscapeKeyDown={(e) => {
          // Only the topmost overlay consumes Escape: a keypress meant for an
          // overlay above must not close this editor (ConfirmDialog pattern).
          if (e.key === 'Escape' && !isTopOverlay('occlusion-editor')) {
            e.preventDefault();
          }
        }}
        className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-5xl flex-col gap-0 overflow-hidden rounded-2xl border-[var(--c-line)] bg-[var(--c-canvas)] p-0 text-[var(--c-ink)] shadow-2xl sm:max-w-5xl"
      >
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--c-line)] bg-[var(--c-surface)] sm:px-6 sm:py-4">
          <div className="flex min-w-0 items-center gap-2">
            <div className="p-2 rounded-lg bg-[var(--c-accent)]/15 text-[var(--c-accent)] shrink-0">
              <Layers className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="occlusion-editor-title" className="text-base font-semibold break-words">
                Crear Tarjeta de Oclusión de Imagen
              </h2>
              <p className="text-xs text-[var(--c-muted)]">
                Pega (Ctrl+V) o arrastra una imagen, dibuja rectángulos y define las respuestas.
              </p>
            </div>
          </div>
          <DialogClose asChild>
            <button
              type="button"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--c-muted)] hover:bg-[var(--c-raised)] hover:text-[var(--c-ink)] cursor-pointer"
              aria-label="Cerrar editor"
            >
              <X className="w-5 h-5" />
            </button>
          </DialogClose>
        </div>

        {errorMsg && (
          <div
            className="mx-4 mt-4 p-3 rounded-lg border border-error/30 bg-error-soft text-meta text-error flex items-center gap-2 sm:mx-6"
            role="alert"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 overflow-y-auto sm:gap-6 sm:p-6">
          <div className="lg:col-span-7 flex flex-col items-center justify-center">
            {imageDataUrl ? (
              <div className="flex flex-col items-center w-full">
                <div
                  ref={containerRef}
                  onMouseDown={handleMouseDown}
                  onMouseMove={handleMouseMove}
                  onMouseUp={handleMouseUp}
                  className="relative inline-block max-w-full overflow-hidden rounded-xl border-2 border-[var(--c-line)] bg-[var(--c-surface)] shadow-inner cursor-crosshair select-none"
                >
                  <img
                    src={imageDataUrl}
                    alt={t('occlusion.canvasAlt')}
                    className="block max-h-[50vh] max-w-full object-contain pointer-events-none"
                  />

                  {/* In-progress rectangle */}
                  {dragBox && (
                    <div
                      style={getTempBoxStyle()!}
                      className="absolute border-2 border-[var(--c-accent)] bg-[var(--c-accent)]/30 rounded pointer-events-none"
                    />
                  )}

                  {/* Existing masks */}
                  {masks.map((mask, idx) => {
                    const isSelected = mask.id === selectedMaskId;
                    return (
                      <div
                        key={mask.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedMaskId(mask.id);
                        }}
                        style={{
                          left: `${mask.x}%`,
                          top: `${mask.y}%`,
                          width: `${mask.width}%`,
                          height: `${mask.height}%`
                        }}
                        className={cn(
                          'absolute rounded flex items-center justify-center cursor-pointer transition-all border-2 text-xs font-bold',
                          isSelected
                            ? 'border-[var(--c-accent)] bg-[var(--c-accent)]/40 shadow-lg ring-2 ring-[var(--c-accent)]/50 text-[var(--c-on-accent)]'
                            : 'border-[var(--c-line-strong,var(--c-line))] bg-[var(--c-raised)]/80 text-[var(--c-ink)] hover:bg-[var(--c-raised)]'
                        )}
                      >
                        <span className="px-1.5 py-0.5 rounded bg-[var(--c-canvas)]/85 text-[11px] truncate max-w-[90%]">
                          {idx + 1}. {mask.label}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 w-full text-xs text-[var(--c-faint)]">
                  <span className="min-w-0 break-words">
                    Arrastra el ratón sobre la imagen para crear una nueva máscara
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setImageDataUrl(null);
                      setMasks([]);
                      setSelectedMaskId(null);
                    }}
                    className="text-error hover:underline cursor-pointer"
                  >
                    Cambiar imagen
                  </button>
                </div>
              </div>
            ) : (
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files?.[0];
                  if (file) handleProcessImage(file);
                }}
                onClick={() => fileInputRef.current?.click()}
                className="flex flex-col items-center justify-center w-full h-64 sm:h-80 rounded-2xl border-2 border-dashed border-[var(--c-line)] hover:border-[var(--c-accent)] bg-[var(--c-surface)]/50 hover:bg-[var(--c-surface)] transition-all cursor-pointer p-6 text-center"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleProcessImage(file);
                  }}
                />
                <div className="p-4 rounded-full bg-[var(--c-raised)] text-[var(--c-accent)] mb-3 shadow-sm">
                  <Upload className="w-8 h-8" />
                </div>
                <p className="text-sm font-semibold text-[var(--c-ink)]">
                  Arrastra una imagen aquí o haz clic para seleccionarla
                </p>
                <p className="text-xs text-[var(--c-muted)] mt-1">
                  También puedes presionar <Kbd>Ctrl+V</Kbd> para pegar desde el portapapeles
                </p>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 flex flex-col gap-4">
            <div>
              <label className="block text-xs font-semibold text-[var(--c-ink)] mb-1">
                Pregunta o Título del Anverso *
              </label>
              <input
                type="text"
                value={front}
                onChange={(e) => setFront(e.target.value)}
                placeholder={t('occlusion.titlePlaceholder')}
                className="w-full px-3 py-2 rounded-lg border border-[var(--c-line)] bg-[var(--c-canvas)] text-xs text-[var(--c-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--c-accent)]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--c-ink)] mb-1">Modo de Revelación SM-2</label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setMode('hide_all_reveal_one')}
                  className={cn(
                    'p-2.5 rounded-lg border text-left text-xs transition-all cursor-pointer',
                    mode === 'hide_all_reveal_one'
                      ? 'border-[var(--c-accent)] bg-[var(--c-accent)]/10 font-semibold text-[var(--c-accent)]'
                      : 'border-[var(--c-line)] bg-[var(--c-surface)] text-[var(--c-muted)]'
                  )}
                >
                  <p className="font-semibold text-xs">Ocultar todos</p>
                  <p className="text-[10px] opacity-80 mt-0.5">Tapa todas las áreas y destapa la activa.</p>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('hide_one_reveal_one')}
                  className={cn(
                    'p-2.5 rounded-lg border text-left text-xs transition-all cursor-pointer',
                    mode === 'hide_one_reveal_one'
                      ? 'border-[var(--c-accent)] bg-[var(--c-accent)]/10 font-semibold text-[var(--c-accent)]'
                      : 'border-[var(--c-line)] bg-[var(--c-surface)] text-[var(--c-muted)]'
                  )}
                >
                  <p className="font-semibold text-xs">Ocultar uno</p>
                  <p className="text-[10px] opacity-80 mt-0.5">Tapa solo el área activa dejando contexto.</p>
                </button>
              </div>
            </div>

            <div className="flex-1 flex flex-col min-h-[160px]">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-semibold text-[var(--c-ink)]">Áreas de Oclusión ({masks.length})</label>
                {masks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMasks([])}
                    className="text-micro text-error hover:underline cursor-pointer"
                  >
                    Borrar todas
                  </button>
                )}
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto max-h-56 pr-1">
                {masks.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-[var(--c-line)] text-center text-xs text-[var(--c-faint)]">
                    No hay máscaras creadas todavía. Arrastra sobre la imagen para añadir una.
                  </div>
                ) : (
                  masks.map((mask, idx) => (
                    <div
                      key={mask.id}
                      onClick={() => setSelectedMaskId(mask.id)}
                      className={cn(
                        'flex items-center gap-2 p-2 rounded-lg border transition-all',
                        selectedMaskId === mask.id
                          ? 'border-[var(--c-accent)] bg-[var(--c-accent)]/5'
                          : 'border-[var(--c-line)] bg-[var(--c-surface)]'
                      )}
                    >
                      <span className="w-5 h-5 flex items-center justify-center rounded-full bg-[var(--c-raised)] text-[10px] font-bold text-[var(--c-ink)] shrink-0">
                        {idx + 1}
                      </span>
                      <input
                        type="text"
                        value={mask.label || ''}
                        onChange={(e) => handleUpdateMaskLabel(mask.id, e.target.value)}
                        placeholder={`Respuesta ${idx + 1}`}
                        className="flex-1 min-w-0 px-2 py-1 rounded border border-[var(--c-line)] bg-[var(--c-canvas)] text-xs text-[var(--c-ink)] focus:outline-none focus:ring-1 focus:ring-[var(--c-accent)]"
                      />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteMask(mask.id);
                        }}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded text-faint hover:text-error cursor-pointer"
                        aria-label={`Eliminar máscara ${idx + 1}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--c-ink)] mb-1">
                Notas adicionales de explicación (opcional)
              </label>
              <textarea
                value={back}
                onChange={(e) => setBack(e.target.value)}
                rows={2}
                placeholder={t('occlusion.contextPlaceholder')}
                className="w-full px-3 py-1.5 rounded-lg border border-[var(--c-line)] bg-[var(--c-canvas)] text-xs text-[var(--c-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--c-accent)] resize-none"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2 px-4 py-3 border-t border-[var(--c-line)] bg-[var(--c-surface)] sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <Button
            variant="quiet"
            size="sm"
            className="min-h-[44px] w-full sm:w-auto"
            onClick={onClose}
            disabled={isSaving}
          >
            Cancelar
          </Button>

          <Button
            variant="solid"
            size="sm"
            className="min-h-[44px] w-full sm:w-auto"
            onClick={handleSave}
            disabled={isSaving || !imageDataUrl || masks.length === 0 || !front.trim()}
          >
            {isSaving ? 'Guardando...' : `Guardar Tarjeta (${masks.length} máscaras)`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
