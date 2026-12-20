import React from 'react';
import { AlertTriangle, Cpu, Info, RefreshCw, Trash2 } from 'lucide-react';
import { type AISettings } from '../../ai/aiService.ts';
import type { LocalAiStatus } from '../../services/localAiRuntime.ts';
import type { WebGPUCapabilityReport } from '../../lib/localLlm/capabilities.ts';
import { WebGpuDiagnosticGuide } from '../ai/WebGpuDiagnosticGuide.tsx';
import { Badge, Button, SectionHeading, cn } from '../ui/index.tsx';
import { Input } from '../ui/input.tsx';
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
import { Switch } from '../ui/switch.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

import type { EngineStatus } from '../../lib/localLlm/engine.ts';

/* The old INPUT_CLS metrics restored over shadcn Input/Select (same pattern
   as CourseDetail and GoalsView in passes 2–3). */
const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';
const SELECT_CLS = 'w-full rounded-lg border-line bg-canvas text-body shadow-none dark:bg-canvas';
const LABEL_CLS = 'mb-1 block text-meta font-medium leading-normal text-ink';

export interface LLMConfigSectionProps {
  aiConfig: AISettings;
  onAiConfigChange: (config: AISettings) => void;
  onProviderChange: (provider: any) => void;
  runtimeStatus: LocalAiStatus;
  engineStatus: EngineStatus;
  onActivateLocalAi: () => Promise<void>;
  gpuReport: WebGPUCapabilityReport;
  onGpuReportChange: (report: WebGPUCapabilityReport) => void;
  loadedModel: string | null;
  onReleaseMemory: () => Promise<void>;
  onTryLlama: () => void;
  onSwitchToWasm: () => void;
}

export const LLMConfigSection: React.FC<LLMConfigSectionProps> = ({
  aiConfig,
  onAiConfigChange,
  onProviderChange,
  runtimeStatus,
  engineStatus,
  onActivateLocalAi,
  gpuReport,
  onGpuReportChange,
  loadedModel,
  onReleaseMemory,
  onTryLlama,
  onSwitchToWasm
}) => {
  const { t } = useLanguage();

  return (
    <div className="space-y-4" aria-labelledby="settings-ai">
      <SectionHeading id="settings-ai" title={t('settings.llm.title')} description={t('settings.llm.desc')} />

      <div className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
        <div>
          <Label className={LABEL_CLS} htmlFor="ai-provider">
            {t('settings.llm.providerLabel')}
          </Label>
          <Select value={aiConfig.provider} onValueChange={onProviderChange}>
            <SelectTrigger id="ai-provider" className={cn(SELECT_CLS, 'min-h-[44px]')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="gemini">{t('settings.providerGeminiOption')}</SelectItem>
                <SelectItem value="demo">{t('settings.llm.providerDemo')}</SelectItem>
                <SelectItem value="local">{t('settings.llm.providerLocal')}</SelectItem>
                <SelectItem value="ollama">{t('settings.llm.providerOllama')}</SelectItem>
                <SelectItem value="openai">{t('settings.llm.providerOpenai')}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <p className="type-meta mt-1.5">
            {aiConfig.provider === 'gemini' && t('settings.providerGeminiNote')}
            {aiConfig.provider === 'demo' && t('settings.providerDemoNote')}
            {aiConfig.provider === 'local' && t('settings.providerLocalNote')}
            {aiConfig.provider === 'ollama' && t('settings.providerOllamaNote')}
            {aiConfig.provider === 'openai' && t('settings.providerOpenaiNote')}
          </p>
        </div>

        {aiConfig.provider === 'gemini' && (
          <div className="space-y-3 rounded-lg border border-line bg-canvas p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label className={LABEL_CLS} htmlFor="gemini-model">
                  {t('settings.geminiModel')}
                </Label>
                <Input
                  id="gemini-model"
                  type="text"
                  value={aiConfig.geminiModel || 'gemini-3.5-flash-lite'}
                  onChange={(e) => onAiConfigChange({ ...aiConfig, geminiModel: e.target.value })}
                  placeholder="gemini-3.5-flash-lite"
                  className={cn(FIELD_CLS, 'min-h-[44px]')}
                />
              </div>
              <div>
                <Label className={LABEL_CLS} htmlFor="gemini-proxy-url">
                  {t('settings.geminiProxyUrl')}
                </Label>
                <Input
                  id="gemini-proxy-url"
                  type="text"
                  value={aiConfig.geminiProxyUrl || ''}
                  onChange={(e) => onAiConfigChange({ ...aiConfig, geminiProxyUrl: e.target.value })}
                  placeholder="https://crossedarts-gemini-proxy....workers.dev"
                  spellCheck={false}
                  className={cn(FIELD_CLS, 'min-h-[44px]')}
                />
              </div>
            </div>
            <p className="type-micro text-muted">{t('settings.geminiProxyHint')}</p>

            <div>
              <Label className={LABEL_CLS} htmlFor="gemini-key">
                {t('settings.geminiKeyLabel')}
              </Label>
              <Input
                id="gemini-key"
                type="password"
                value={aiConfig.apiKey}
                onChange={(e) => onAiConfigChange({ ...aiConfig, apiKey: e.target.value })}
                placeholder="AQ.... o AIza..."
                autoComplete="off"
                spellCheck={false}
                className={cn(FIELD_CLS, 'min-h-[44px]')}
              />
              <p className="type-micro text-meta mt-1.5">{t('settings.geminiKeyHint')}</p>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2.5">
              <Switch
                id="gemini-persist-key"
                checked={aiConfig.persistApiKey === true}
                onCheckedChange={(checked) => onAiConfigChange({ ...aiConfig, persistApiKey: checked })}
                className="mt-0.5"
              />
              <Label
                htmlFor="gemini-persist-key"
                className="block cursor-pointer text-meta font-normal leading-normal text-muted"
              >
                {t('settings.llm.rememberKey')}
                <span className="block text-micro text-warning">{t('settings.llm.rememberKeyWarning')}</span>
              </Label>
            </div>
          </div>
        )}

        {aiConfig.provider === 'local' && (
          <div className="space-y-3 rounded-lg border border-accent/30 bg-accent-soft/40 p-4">
            <div className="rounded-lg border border-line bg-surface p-3" role="status" aria-live="polite">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-meta font-semibold text-ink">{t('settings.llm.localTitle')}</span>
                <Badge
                  tone={
                    runtimeStatus.stage === 'ready'
                      ? 'success'
                      : runtimeStatus.stage === 'unsupported' || runtimeStatus.stage === 'error'
                        ? 'error'
                        : 'info'
                  }
                >
                  {runtimeStatus.stage === 'ready'
                    ? t('settings.runtimeReady')
                    : runtimeStatus.stage === 'unsupported'
                      ? t('settings.runtimeUnsupported')
                      : runtimeStatus.stage === 'consent-required'
                        ? t('settings.runtimeConsent')
                        : runtimeStatus.stage === 'error'
                          ? t('settings.runtimeError')
                          : runtimeStatus.stage === 'idle'
                            ? t('settings.runtimeIdle')
                            : t('settings.runtimePreparing')}
                </Badge>
              </div>
              <p className="mt-1 text-secondary text-muted">{runtimeStatus.message}</p>
              {runtimeStatus.stage !== 'ready' && runtimeStatus.stage !== 'unsupported' && (
                <div className="mt-2">
                  <Button
                    size="sm"
                    variant="solid"
                    disabled={engineStatus === 'loading'}
                    onClick={() => void onActivateLocalAi()}
                    className="min-h-[44px]"
                  >
                    {runtimeStatus.stage === 'consent-required'
                      ? t('settings.llm.activateLocal')
                      : t('settings.llm.prepareLocal')}
                  </Button>
                </div>
              )}
              {runtimeStatus.errorAction && <p className="mt-1 text-micro text-muted">{runtimeStatus.errorAction}</p>}
            </div>

            <WebGpuDiagnosticGuide initialReport={gpuReport} onCapabilityChange={onGpuReportChange} className="mt-2" />

            <div className="space-y-2">
              <Label className={LABEL_CLS} htmlFor="local-model">
                {t('settings.llm.modelLabel')}
              </Label>
              <Select
                value={aiConfig.localModelId}
                onValueChange={(value) => onAiConfigChange({ ...aiConfig, localModelId: value })}
                disabled={gpuReport.state !== 'supported' && !gpuReport.hasWasmFallback}
              >
                <SelectTrigger id="local-model" className={cn(SELECT_CLS, 'min-h-[44px]')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel>{t('settings.multilingualGroup')}</SelectLabel>
                    <SelectItem value="Llama-3.2-1B-Instruct-q4f16_1-MLC">{t('settings.llm.modelLlama1b')}</SelectItem>
                    <SelectItem value="Llama-3.2-3B-Instruct-q4f16_1-MLC">{t('settings.llm.modelLlama3b')}</SelectItem>
                    <SelectItem value="Qwen2.5-1.5B-Instruct-q4f16_1-MLC">{t('settings.llm.modelQwen')}</SelectItem>
                  </SelectGroup>
                  <SelectGroup>
                    <SelectLabel>{t('settings.llm.compactGroup')}</SelectLabel>
                    <SelectItem value="SmolLM2-360M-Instruct-q4f16_1-MLC">{t('settings.llm.modelSmol')}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>

              <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas p-2.5 text-meta text-muted">
                <Info size={14} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
                <div className="space-y-1">
                  <p>
                    {t('settings.modelDisclaimer', {
                      model: aiConfig.localModelId || 'Llama 3.2 1B'
                    })}
                  </p>
                  <p className="text-micro text-muted">
                    <strong className="text-ink">{t('settings.llm.cacheTitle')}</strong> {t('settings.llm.cacheBody')}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2 text-meta">
              <span className="text-muted">
                {t('settings.llm.engineStatus')}{' '}
                <strong className="text-ink">
                  {engineStatus === 'ready'
                    ? t('settings.llm.engineLoaded', {
                        model: loadedModel || t('settings.llm.engineUnknownModel')
                      })
                    : engineStatus === 'loading'
                      ? t('settings.llm.engineLoading')
                      : engineStatus === 'error'
                        ? t('settings.llm.engineError')
                        : t('settings.llm.engineNotLoaded')}
                </strong>
              </span>
              {engineStatus === 'ready' && (
                <Button size="sm" variant="quiet" onClick={() => void onReleaseMemory()} className="min-h-[44px]">
                  <Trash2 size={13} aria-hidden="true" /> {t('settings.releaseMemory')}
                </Button>
              )}
            </div>

            {engineStatus === 'error' && (
              <div className="space-y-2 rounded-lg border border-error/30 bg-error-soft p-3 text-meta text-error">
                <div className="flex items-start gap-2">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-error" aria-hidden="true" />
                  <div>
                    <strong className="block text-ink">{t('settings.llm.initFailTitle')}</strong>
                    <p className="mt-0.5 text-muted">{t('settings.llm.initFailBody')}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" variant="outline" onClick={onTryLlama} className="min-h-[44px]">
                    {t('settings.llm.tryLlama')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={onSwitchToWasm} className="min-h-[44px]">
                    <Cpu size={13} aria-hidden="true" /> {t('settings.llm.switchToWasm')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {aiConfig.provider === 'ollama' && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label className={LABEL_CLS} htmlFor="ollama-url">
                {t('settings.llm.ollamaUrl')}
              </Label>
              <Input
                id="ollama-url"
                type="text"
                value={aiConfig.ollamaUrl}
                onChange={(e) => onAiConfigChange({ ...aiConfig, ollamaUrl: e.target.value })}
                placeholder="http://localhost:11434"
                className={cn(FIELD_CLS, 'min-h-[44px]')}
              />
            </div>
            <div>
              <Label className={LABEL_CLS} htmlFor="ollama-model">
                {t('settings.llm.ollamaModel')}
              </Label>
              <Input
                id="ollama-model"
                type="text"
                value={aiConfig.ollamaModel}
                onChange={(e) => onAiConfigChange({ ...aiConfig, ollamaModel: e.target.value })}
                placeholder="llama3:8b"
                className={cn(FIELD_CLS, 'min-h-[44px]')}
              />
            </div>
          </div>
        )}

        {aiConfig.provider === 'openai' && (
          <div className="space-y-3">
            <div>
              <Label className={LABEL_CLS} htmlFor="openai-key">
                {t('settings.llm.openaiKeyLabel')}
              </Label>
              <Input
                id="openai-key"
                type="password"
                value={aiConfig.apiKey}
                onChange={(e) => onAiConfigChange({ ...aiConfig, apiKey: e.target.value })}
                placeholder="sk-..."
                autoComplete="off"
                spellCheck={false}
                className={cn(FIELD_CLS, 'min-h-[44px]')}
              />
              <p className="type-micro text-meta mt-1.5">
                {aiConfig.apiKey ? t('settings.apiKeySet') : t('settings.apiKeyMemory')}
              </p>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5">
              <Switch
                id="openai-persist-key"
                checked={aiConfig.persistApiKey === true}
                onCheckedChange={(checked) => onAiConfigChange({ ...aiConfig, persistApiKey: checked })}
                className="mt-0.5"
              />
              <Label
                htmlFor="openai-persist-key"
                className="block cursor-pointer text-meta font-normal leading-normal text-muted"
              >
                {t('settings.llm.rememberKey')}
                <span className="block text-micro text-warning">{t('settings.llm.rememberKeyWarning')}</span>
              </Label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
