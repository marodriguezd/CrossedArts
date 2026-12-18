import React from 'react';
import { Database, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { EMBEDDING_MODELS_REGISTRY } from '../../lib/localEmbeddings/registry.ts';
import type { EmbeddingRuntimeBackend, EmbeddingEngineStatus } from '../../lib/localEmbeddings/engine.ts';
import { Badge, Button, cn } from '../ui/index.tsx';
import { Label } from '../ui/label.tsx';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '../ui/select.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

/* The old INPUT_CLS metrics restored over the shadcn Select (same pattern
   as CourseDetail and GoalsView in passes 2–3). */
const SELECT_CLS = 'w-full rounded-lg border-line bg-canvas text-body shadow-none dark:bg-canvas';
const LABEL_CLS = 'mb-1 block text-meta font-medium leading-normal text-ink';

export interface SemanticIndexSectionProps {
  selectedEmbeddingModel: string;
  onSelectEmbeddingModel: (modelId: string) => void;
  selectedEmbeddingModelDef: (typeof EMBEDDING_MODELS_REGISTRY)[number] | undefined;
  embBackend: EmbeddingRuntimeBackend;
  embStatus: EmbeddingEngineStatus;
  embCount: number;
  onReleaseMemory: () => void;
  onClearCache: () => void;
  onCancelIndexing: () => void;
  onBuildIndex: () => void;
  indexingText: string | null;
  embError: string | null;
}

export const SemanticIndexSection: React.FC<SemanticIndexSectionProps> = ({
  selectedEmbeddingModel,
  onSelectEmbeddingModel,
  selectedEmbeddingModelDef,
  embBackend,
  embStatus,
  embCount,
  onReleaseMemory,
  onClearCache,
  onCancelIndexing,
  onBuildIndex,
  indexingText,
  embError
}) => {
  const { t } = useLanguage();

  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="flex items-center gap-1.5 text-item text-ink">
            <Database size={14} className="text-accent" aria-hidden="true" />
            {t('settings.semantic.title')}
          </h4>
          <p className="type-meta mt-0.5 max-w-xl">{t('settings.semantic.desc')}</p>
        </div>
        <div className="flex items-center gap-2 text-meta">
          <span className="font-mono text-muted">{embCount}</span>
          <span className="text-faint">{t('settings.semantic.cachedFragments')}</span>
        </div>
      </div>

      <div className="space-y-2">
        <Label className={LABEL_CLS} htmlFor="embedding-model">
          {t('settings.semantic.modelLabel')}
        </Label>
        <Select value={selectedEmbeddingModel} onValueChange={onSelectEmbeddingModel}>
          <SelectTrigger id="embedding-model" className={cn(SELECT_CLS, 'min-h-[44px]')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>{t('settings.semantic.recommendedGroup')}</SelectLabel>
              {EMBEDDING_MODELS_REGISTRY.filter((m) => m.recommended || m.tier === 'advanced').map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name} · {m.downloadSizeApprox} ({m.dimensions || m.dimension}d)
                  {m.recommended ? t('settings.semantic.recommendedSuffix') : ''}
                </SelectItem>
              ))}
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>{t('settings.semantic.otherGroup')}</SelectLabel>
              {EMBEDDING_MODELS_REGISTRY.filter((m) => !m.recommended && m.tier !== 'advanced').map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name} · {m.downloadSizeApprox} ({m.dimensions || m.dimension}d)
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {selectedEmbeddingModelDef && (
          <div className="rounded-lg border border-line bg-canvas p-3 text-meta text-muted">
            <p className="text-ink">{selectedEmbeddingModelDef.description}</p>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-micro text-faint">
              <Badge tone={embBackend === 'webgpu' ? 'accent' : 'neutral'}>
                {embBackend === 'webgpu'
                  ? 'WebGPU (GPU)'
                  : embBackend === 'wasm'
                    ? 'CPU · WASM'
                    : t('settings.semantic.backendNotLoaded')}
              </Badge>
              {selectedEmbeddingModelDef.preferredBackend === 'wasm' && <span>{t('settings.semantic.wasmOnly')}</span>}
            </p>
            <p className="mt-1 text-micro text-faint">
              {t('settings.semantic.modelMeta', {
                dimension: selectedEmbeddingModelDef.dimensions || selectedEmbeddingModelDef.dimension,
                languages: selectedEmbeddingModelDef.languages,
                license: selectedEmbeddingModelDef.license
              })}
            </p>
          </div>
        )}
      </div>

      <div className="space-y-2 rounded-lg border border-line bg-canvas p-3 text-meta text-muted">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <strong className="text-ink">{t('settings.semantic.isolationTitle')}</strong>{' '}
            {t('settings.semantic.isolationBodyStart')}
            <span className="font-mono text-accent">CrossedArts_Embeddings</span>
            {t('settings.semantic.isolationBodyEnd')}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {embStatus === 'ready' && (
              <Button size="sm" variant="quiet" onClick={onReleaseMemory} className="min-h-[44px]">
                <Trash2 size={12} aria-hidden="true" /> {t('settings.releaseMemory')}
              </Button>
            )}
            {embCount > 0 && (
              <Button size="sm" variant="quiet" onClick={onClearCache} className="min-h-[44px]">
                <Trash2 size={12} aria-hidden="true" /> {t('settings.semantic.clearCache')}
              </Button>
            )}
            {embStatus === 'embedding' ? (
              <Button size="sm" variant="danger" onClick={onCancelIndexing} className="min-h-[44px]">
                <RotateCcw size={12} aria-hidden="true" /> {t('settings.semantic.cancelIndexing')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="solid"
                disabled={embStatus === 'loading'}
                onClick={onBuildIndex}
                className="min-h-[44px]"
              >
                {embStatus === 'loading' ? (
                  <RefreshCw size={12} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Database size={12} aria-hidden="true" />
                )}
                {embStatus === 'loading' ? t('settings.semantic.preparing') : t('settings.semantic.reindex')}
              </Button>
            )}
          </div>
        </div>

        {indexingText && (
          <div className="flex items-center gap-1.5 pt-1 text-accent">
            <RefreshCw size={12} className="animate-spin" aria-hidden="true" />
            <span>{indexingText}</span>
          </div>
        )}

        {embError && <div className="pt-1 text-error">⚠️ {embError}</div>}
      </div>
    </div>
  );
};
