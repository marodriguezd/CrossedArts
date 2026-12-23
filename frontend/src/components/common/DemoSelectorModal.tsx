import React, { useState } from 'react';
import { Sparkles, Brain, BookOpen, Trash2, Eraser, X, CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { Dialog, DialogClose, DialogContent } from '../ui/dialog.tsx';
import { Button, Badge, InlineStatus } from '../ui/index.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { DEMO_PRESETS_META, type DemoPresetId } from '../../db/demoPresets.ts';

export interface DemoSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectPreset: (presetId: DemoPresetId) => Promise<void>;
  onResetClean: () => Promise<void>;
  onRemoveDemoData?: () => Promise<void>;
  hasExistingData?: boolean;
  hasDemoData?: boolean;
}

const PRESET_ICONS: Record<DemoPresetId, React.ReactNode> = {
  full: <Sparkles size={18} className="text-accent" aria-hidden="true" />,
  ai_data: <Brain size={18} className="text-accent" aria-hidden="true" />,
  reading: <BookOpen size={18} className="text-accent" aria-hidden="true" />
};

export const DemoSelectorModal: React.FC<DemoSelectorModalProps> = ({
  isOpen,
  onClose,
  onSelectPreset,
  onResetClean,
  onRemoveDemoData,
  hasExistingData = false,
  hasDemoData = false
}) => {
  const { t } = useLanguage();
  const [selectedPresetToLoad, setSelectedPresetToLoad] = useState<DemoPresetId | null>(null);
  const [isCleanConfirmOpen, setIsCleanConfirmOpen] = useState(false);
  const [isRemoveDemoConfirmOpen, setIsRemoveDemoConfirmOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handlePresetClick = async (presetId: DemoPresetId) => {
    if (hasExistingData) {
      setSelectedPresetToLoad(presetId);
    } else {
      await executeLoadPreset(presetId);
    }
  };

  const executeLoadPreset = async (presetId: DemoPresetId) => {
    try {
      setIsLoading(true);
      setFeedback(null);
      await onSelectPreset(presetId);
      setSelectedPresetToLoad(null);
      onClose();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Error' });
    } finally {
      setIsLoading(false);
    }
  };

  const executeClean = async () => {
    try {
      setIsLoading(true);
      setFeedback(null);
      await onResetClean();
      setIsCleanConfirmOpen(false);
      onClose();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Error' });
    } finally {
      setIsLoading(false);
    }
  };

  const executeRemoveDemo = async () => {
    if (!onRemoveDemoData) return;
    try {
      setIsLoading(true);
      setFeedback(null);
      await onRemoveDemoData();
      setIsRemoveDemoConfirmOpen(false);
      onClose();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Error' });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <>
      <Dialog
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent
          showCloseButton={false}
          role="dialog"
          aria-modal={true}
          aria-labelledby="demo-selector-title"
          aria-describedby="demo-selector-desc"
          className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl gap-0 overflow-y-auto rounded-2xl border-line bg-surface p-5 shadow-pop sm:max-w-2xl sm:p-6"
        >
          <div className="flex flex-col gap-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="demo-selector-title" className="type-title text-ink">
                  {t('presets.modalTitle')}
                </h2>
                <p id="demo-selector-desc" className="type-secondary mt-1">
                  {t('presets.modalDesc')}
                </p>
              </div>
              <DialogClose asChild>
                <button
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-1.5 text-muted hover:bg-canvas hover:text-ink transition-colors"
                  aria-label={t('shell.closeNav')}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </DialogClose>
            </div>

            {feedback && (
              <InlineStatus tone={feedback.type === 'success' ? 'success' : 'error'}>
                {feedback.type === 'success' ? (
                  <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle size={15} className="shrink-0" aria-hidden="true" />
                )}
                <span>{feedback.text}</span>
              </InlineStatus>
            )}

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
              {DEMO_PRESETS_META.map((meta) => (
                <div
                  key={meta.id}
                  className="flex flex-col justify-between rounded-xl border border-line bg-canvas p-4 text-left transition-all hover:border-accent/40 shadow-card"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface">
                        {PRESET_ICONS[meta.id]}
                      </span>
                      <Badge tone="accent">{t(meta.badgeKey as any)}</Badge>
                    </div>
                    <h3 className="type-section mt-3 text-ink">{t(meta.titleKey as any)}</h3>
                    <p className="type-secondary mt-1.5 line-clamp-3 text-xs leading-relaxed">
                      {t(meta.descKey as any)}
                    </p>
                  </div>

                  <div className="mt-4 border-t border-line/60 pt-3">
                    <div className="flex flex-wrap gap-x-2 gap-y-1 text-meta text-muted text-[11px] mb-3">
                      {meta.courseCount > 0 && <span>{t('presets.coursesCount', { n: meta.courseCount })}</span>}
                      {meta.bookCount > 0 && <span>{t('presets.booksCount', { n: meta.bookCount })}</span>}
                      {meta.flashcardCount > 0 && (
                        <span>{t('presets.flashcardsCount', { n: meta.flashcardCount })}</span>
                      )}
                    </div>
                    <Button
                      variant="solid"
                      size="sm"
                      className="min-h-[44px] w-full justify-center"
                      disabled={isLoading}
                      onClick={() => void handlePresetClick(meta.id)}
                    >
                      {isLoading ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
                      {t('presets.loadAction')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            {hasDemoData && onRemoveDemoData && (
              <div className="rounded-xl border border-accent/30 bg-accent-soft/40 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-canvas text-accent">
                    <Eraser size={16} aria-hidden="true" />
                  </span>
                  <div>
                    <h4 className="type-section text-sm text-ink">{t('presets.removeDemoTitle')}</h4>
                    <p className="type-secondary text-xs">{t('presets.removeDemoDesc')}</p>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-[44px] w-full shrink-0 justify-center sm:w-auto"
                  disabled={isLoading}
                  onClick={() => setIsRemoveDemoConfirmOpen(true)}
                >
                  {t('presets.removeDemoAction')}
                </Button>
              </div>
            )}

            <div className="rounded-xl border border-line/80 bg-surface p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-canvas text-muted">
                  <Trash2 size={16} aria-hidden="true" />
                </span>
                <div>
                  <h4 className="type-section text-sm text-ink">{t('presets.cleanTitle')}</h4>
                  <p className="type-secondary text-xs">{t('presets.cleanDesc')}</p>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="min-h-[44px] w-full shrink-0 justify-center text-error border-error/40 hover:bg-error/10 sm:w-auto"
                disabled={isLoading}
                onClick={() => setIsCleanConfirmOpen(true)}
              >
                {t('presets.cleanAction')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        isOpen={selectedPresetToLoad !== null}
        title={t('presets.loadConfirmTitle')}
        consequence={t('presets.loadConfirmConsequence')}
        confirmLabel={t('presets.loadAction')}
        onCancel={() => setSelectedPresetToLoad(null)}
        onConfirm={() => {
          if (selectedPresetToLoad) {
            void executeLoadPreset(selectedPresetToLoad);
          }
        }}
      />

      <ConfirmDialog
        isOpen={isCleanConfirmOpen}
        title={t('presets.cleanConfirmTitle')}
        consequence={t('presets.cleanConfirmConsequence')}
        confirmLabel={t('presets.cleanAction')}
        onCancel={() => setIsCleanConfirmOpen(false)}
        onConfirm={() => void executeClean()}
      />

      <ConfirmDialog
        isOpen={isRemoveDemoConfirmOpen}
        title={t('presets.removeDemoConfirmTitle')}
        consequence={t('presets.removeDemoConfirmConsequence')}
        confirmLabel={t('presets.removeDemoAction')}
        onCancel={() => setIsRemoveDemoConfirmOpen(false)}
        onConfirm={() => void executeRemoveDemo()}
      />
    </>
  );
};
