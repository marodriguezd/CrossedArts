import React, { useState, useEffect, useRef } from 'react';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { X, Sparkles, Trash2, Check, AlertCircle, BookOpen } from 'lucide-react';
import type { GeneratedFlashcard, StudyDifficulty } from '../../lib/studyGeneration/types.ts';
import { isTopOverlay, pushOverlay, removeOverlay } from '../../services/overlayStack.ts';
import { aiService } from '../../ai/aiService.ts';
import { dao } from '../../db/dao.ts';
import { Button, InlineStatus, cn } from '../ui/index.tsx';
import { Dialog, DialogClose, DialogContent } from '../ui/dialog.tsx';

/** The modal layer, restated for the overlay it renders with: page dialogs sit
 * above the AI drawer and below the confirmation layer (layering contract 37.3). */
const FLASHCARD_OVERLAY_LAYER = 'fixed inset-0 z-50';

interface FlashcardGenerationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCardsSaved: () => void;
  initialTopic?: string;
  resourceId?: string;
  /** Lesson scope to prioritize its content when generating cards. */
  lessonId?: string;
}

export const FlashcardGenerationModal: React.FC<FlashcardGenerationModalProps> = ({
  isOpen,
  onClose,
  onCardsSaved,
  initialTopic = '',
  resourceId,
  lessonId
}) => {
  const { t } = useLanguage();
  const [topic, setTopic] = useState(initialTopic);
  const [count, setCount] = useState<number>(4);
  const [difficulty, setDifficulty] = useState<StudyDifficulty>('medium');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewCards, setPreviewCards] = useState<GeneratedFlashcard[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [saveSuccessCount, setSaveSuccessCount] = useState<number | null>(null);
  const topicInputRef = useRef<HTMLInputElement>(null);

  // Overlay registry: while this modal is open it holds a stack entry so its
  // Escape guard (and every other overlay's guard) knows who is on top. Radix
  // owns the actual key handling; initial focus is onOpenAutoFocus below.
  useEffect(() => {
    if (!isOpen) return;
    pushOverlay('flashcard-modal');
    return () => {
      removeOverlay('flashcard-modal');
    };
  }, [isOpen]);

  const handleGenerate = async () => {
    setIsGenerating(true);
    setErrorMsg(null);
    setSaveSuccessCount(null);
    setPreviewCards([]);
    setSources([]);

    try {
      const res = await aiService.generateFlashcards({
        count,
        difficulty,
        topic: topic.trim() || undefined,
        resourceId,
        lessonId
      });

      if (res.error) {
        setErrorMsg(res.error);
      } else {
        setPreviewCards(res.cards);
        setSources(res.sourceTitles);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error inesperado al generar tarjetas.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCardChange = (index: number, field: 'front' | 'back', value: string) => {
    setPreviewCards((prev) => {
      const updated = [...prev];
      updated[index] = { ...updated[index], [field]: value };
      return updated;
    });
  };

  const handleDeleteCard = (index: number) => {
    setPreviewCards((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSaveToDeck = async () => {
    if (previewCards.length === 0) return;
    setIsSaving(true);
    setErrorMsg(null);

    try {
      const cardsToPersist = previewCards
        .map((c) => ({
          resource_id: resourceId,
          lesson_id: lessonId,
          front: c.front.trim(),
          back: c.back.trim()
        }))
        .filter((c) => c.front && c.back);

      const inserted = await dao.createFlashcards(cardsToPersist);
      setSaveSuccessCount(inserted.length);
      setPreviewCards([]);
      onCardsSaved();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al guardar las tarjetas en la base de datos.');
    } finally {
      setIsSaving(false);
    }
  };

  const INPUT_CLS =
    'w-full rounded-lg border border-line bg-canvas px-3 py-2 text-body text-ink placeholder:text-faint focus:border-accent/50 focus:outline-none';

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        overlayClassName={FLASHCARD_OVERLAY_LAYER}
        role="dialog"
        aria-modal={true}
        aria-labelledby="gen-cards-title"
        onEscapeKeyDown={(e) => {
          // Only the topmost overlay consumes Escape: a keypress meant for an
          // overlay above must not close this modal (ConfirmDialog pattern).
          if (e.key === 'Escape' && !isTopOverlay('flashcard-modal')) {
            e.preventDefault();
          }
        }}
        onOpenAutoFocus={(e) => {
          // Initial focus goes to the first field, as with the hand-rolled
          // overlay (the same 30 ms beat after the mount paint).
          e.preventDefault();
          setTimeout(() => topicInputRef.current?.focus(), 30);
        }}
        className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl flex-col gap-0 overflow-hidden rounded-xl border-line bg-raised p-0 shadow-pop sm:max-w-2xl"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line bg-surface p-4">
          <div className="flex min-w-0 items-center gap-2">
            <div className="shrink-0 rounded-lg border border-accent/25 bg-accent-soft p-2 text-accent">
              <Sparkles size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="gen-cards-title" className="type-section break-words text-ink">
                Generar flashcards fundamentadas
              </h2>
              <p className="type-meta">Creación pedagógica local basada en tus fuentes y notas</p>
            </div>
          </div>
          <DialogClose asChild>
            <button
              aria-label={t('flashcards.closeDialog')}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-faint transition hover:bg-canvas hover:text-ink"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </DialogClose>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-5">
          <div className="space-y-4 rounded-xl border border-line bg-canvas p-4">
            <div>
              <label className="mb-1 block text-meta font-semibold text-muted" htmlFor="gen-topic">
                Tema o consulta guía
              </label>
              <input
                id="gen-topic"
                ref={topicInputRef}
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="Ej. Hooks en React, Algoritmo SM-2, Estado…"
                className={INPUT_CLS}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-meta font-semibold text-muted" htmlFor="gen-count">
                  Cantidad ({count} tarjetas)
                </label>
                <input
                  id="gen-count"
                  type="range"
                  min="3"
                  max="8"
                  value={count}
                  onChange={(e) => setCount(parseInt(e.target.value, 10))}
                  className="w-full cursor-pointer accent-accent"
                />
                <div className="mt-0.5 flex justify-between text-micro">
                  <span>3</span>
                  <span>5</span>
                  <span>8</span>
                </div>
              </div>

              <div>
                <span className="mb-1 block text-meta font-semibold text-muted" id="gen-difficulty-label">
                  Dificultad
                </span>
                <div
                  className="grid grid-cols-3 gap-1 rounded-xl border border-line bg-surface p-1"
                  role="group"
                  aria-labelledby="gen-difficulty-label"
                >
                  {(['easy', 'medium', 'hard'] as StudyDifficulty[]).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDifficulty(d)}
                      aria-pressed={difficulty === d}
                      className={cn(
                        'min-h-[44px] rounded-lg px-1 py-1.5 text-meta capitalize transition-colors',
                        difficulty === d ? 'bg-ink font-semibold text-canvas' : 'text-muted hover:text-ink'
                      )}
                    >
                      {t(`study.difficulty.${d}`)}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="pt-2">
              <Button variant="solid" className="min-h-[44px] w-full" onClick={handleGenerate} disabled={isGenerating}>
                <Sparkles size={14} className={isGenerating ? 'animate-spin' : ''} aria-hidden="true" />
                {isGenerating ? 'Recuperando contexto y generando…' : 'Generar tarjetas'}
              </Button>
            </div>
          </div>

          {errorMsg && (
            <InlineStatus tone="warning">
              <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                <strong>Aviso pedagógico:</strong> {errorMsg}
              </span>
            </InlineStatus>
          )}

          {saveSuccessCount !== null && (
            <InlineStatus tone="success">
              <Check size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                ¡Se han guardado con éxito <strong>{saveSuccessCount}</strong> flashcards en tu mazo SM-2!
              </span>
            </InlineStatus>
          )}

          {sources.length > 0 && (
            <div className="space-y-1">
              <span className="type-micro">Fuentes de aprendizaje respaldadas:</span>
              <div className="flex flex-wrap gap-1.5">
                {sources.map((s, idx) => (
                  <span
                    key={idx}
                    className="inline-flex min-w-0 max-w-full items-center gap-1 break-words rounded-full border border-line bg-canvas px-2.5 py-0.5 text-meta text-muted"
                  >
                    <BookOpen size={11} aria-hidden="true" /> {s}
                  </span>
                ))}
              </div>
            </div>
          )}

          {previewCards.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-item font-semibold text-ink">
                  Previsualización ({previewCards.length} tarjetas generadas)
                </span>
                <span className="text-micro">Edita cualquier campo antes de guardar</span>
              </div>

              <div className="space-y-3">
                {previewCards.map((c, i) => (
                  <div key={c.id || i} className="relative space-y-2 rounded-xl border border-line bg-canvas p-3.5">
                    <button
                      onClick={() => handleDeleteCard(i)}
                      className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded text-faint transition hover:text-error"
                      title="Descartar esta tarjeta"
                      aria-label={`Descartar tarjeta ${i + 1}`}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                    <div>
                      <label className="text-micro text-accent" htmlFor={`card-front-${i}`}>
                        Anverso (Pregunta)
                      </label>
                      <input
                        id={`card-front-${i}`}
                        type="text"
                        value={c.front}
                        onChange={(e) => handleCardChange(i, 'front', e.target.value)}
                        className="mt-0.5 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-body text-ink focus:border-accent/50 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-micro" htmlFor={`card-back-${i}`}>
                        Reverso (Respuesta)
                      </label>
                      <textarea
                        id={`card-back-${i}`}
                        rows={2}
                        value={c.back}
                        onChange={(e) => handleCardChange(i, 'back', e.target.value)}
                        className="mt-0.5 w-full resize-none rounded-lg border border-line bg-surface px-2.5 py-1.5 text-body text-ink focus:border-accent/50 focus:outline-none"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {previewCards.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-center text-meta text-muted sm:text-left">
              Se programarán con SM-2 (intervalo inicial: 1 día)
            </span>
            <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
              <Button
                size="sm"
                variant="quiet"
                className="min-h-[44px] w-full sm:w-auto"
                onClick={() => setPreviewCards([])}
              >
                Descartar todas
              </Button>
              <Button
                size="sm"
                variant="solid"
                className="min-h-[44px] w-full sm:w-auto"
                onClick={handleSaveToDeck}
                disabled={isSaving}
              >
                <Check size={14} aria-hidden="true" />
                {isSaving ? 'Guardando…' : `Guardar ${previewCards.length} tarjetas en SQLite`}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
