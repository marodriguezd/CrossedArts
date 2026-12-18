import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { translateKey } from '../../i18n/dictionaries.ts';
import type { LanguageCode } from '../../i18n/languages.ts';
import {
  X,
  Send,
  Bot,
  Sparkles,
  User,
  RefreshCw,
  Cpu,
  Database,
  AlertCircle,
  ArrowUpRight,
  Settings
} from 'lucide-react';
import { aiService, AIChatMessage, AssistantResponse, type AISettings, type AIProvider } from '../../ai/aiService.ts';
import { isTopOverlay, pushOverlay, removeOverlay } from '../../services/overlayStack.ts';
import type { RagSourceCitation } from '../../lib/localRag/contextBuilder.ts';
import { localLlmEngine } from '../../lib/localLlm/engine.ts';
import { cn, Button, resolveProgress } from '../ui/index.tsx';
import { Progress } from '../ui/progress.tsx';
import { Input } from '../ui/input.tsx';
import { Dialog, DialogContent } from '../ui/dialog.tsx';
import { MessageBody, SourceTitle } from './MarkdownMessage.ts';
import { localAiRuntime, type LocalAiStatus } from '../../services/localAiRuntime.ts';
import { detectWebGPUCapability, type WebGPUCapabilityReport } from '../../lib/localLlm/capabilities.ts';
import { describeTrimNotice, resolveContextBudget, trimChatHistory } from '../../lib/localLlm/contextBudget.ts';

interface MessageItem extends AIChatMessage {
  sources?: string[];
  isLocalOnDevice?: boolean;
  retrievalMode?: 'hybrid' | 'lexical' | 'semantic';
  citations?: RagSourceCitation[];
  modelUsed?: string;
  provider?: AIProvider;
  hasSubstantiveContext?: boolean;
}

interface AIAssistantDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeContext: string;
  activeResourceId?: string;
  activeLessonId?: string;
  onOpenCitation?: (citation: RagSourceCitation) => void;
  onOpenSettings?: () => void;
}

function citationTypeLabel(type: RagSourceCitation['sourceType'], lang: LanguageCode): string {
  return translateKey(lang, `ai.citation.${type}`);
}

const PROVIDER_LABELS: Record<AIProvider, string> = {
  gemini: 'Google Gemini',
  demo: 'Modo demo local',
  local: 'IA local en tu dispositivo',
  ollama: 'Ollama local',
  openai: 'OpenAI'
};

/** Tutoring drawer: keeps active context, RAG sources and the REAL provider visible;
 * never implies a remote-provider interaction happens on the device. */
export const AIAssistantDrawer: React.FC<AIAssistantDrawerProps> = ({
  isOpen,
  onClose,
  activeContext,
  activeResourceId,
  activeLessonId,
  onOpenCitation,
  onOpenSettings
}) => {
  const { t, effective } = useLanguage();
  const retrievalScope =
    activeResourceId || activeLessonId ? { resourceId: activeResourceId, lessonId: activeLessonId } : undefined;
  const [messages, setMessages] = useState<MessageItem[]>([
    {
      role: 'assistant',
      content: t('ai.greeting')
    }
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [contextNotice, setContextNotice] = useState<string | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<LocalAiStatus>(localAiRuntime.getStatus());
  const [consentDismissed, setConsentDismissed] = useState(false);
  const [demoOfferDismissed, setDemoOfferDismissed] = useState(false);
  const [currentSettings, setCurrentSettings] = useState<AISettings>(aiService.getSettings());
  const [gpuReport, setGpuReport] = useState<WebGPUCapabilityReport | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Cancellation token of the in-flight answer: closing the drawer (or Detener) aborts
   * REAL work — the local engine stops and the CPU worker is discarded. */
  const abortRef = useRef<AbortController | null>(null);

  const cancelGeneration = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => () => cancelGeneration(), [cancelGeneration]);

  const handleClose = useCallback(() => {
    cancelGeneration();
    onClose();
  }, [cancelGeneration, onClose]);

  useEffect(() => aiService.subscribeSettings(setCurrentSettings), []);

  useEffect(() => {
    if (!isOpen) return;
    void detectWebGPUCapability().then(setGpuReport);
  }, [isOpen]);

  // Overlay registration tied to open/close ONLY: re-registering on every render would push
  // the drawer back on top, so an Escape meant for a dialog above it would close this instead.
  useEffect(() => {
    if (!isOpen) return;
    pushOverlay('ai-drawer');
    inputRef.current?.focus();
    return () => removeOverlay('ai-drawer');
  }, [isOpen]);

  // Escape closes the drawer only while it is the TOPMOST overlay.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isTopOverlay('ai-drawer')) return;
      handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, handleClose]);

  // The first-download consent dialog registers as 'confirm-dialog' (z-[60]) so Escape
  // dismisses consent first without closing the conversation underneath. The dialog
  // itself is the shadcn Dialog (see the render below): it owns the Escape key with
  // the same topmost guard, so this effect only registers the overlay and remembers
  // where focus must return to.
  const isConsentModalOpen =
    isOpen && currentSettings.provider === 'local' && runtimeStatus.stage === 'consent-required' && !consentDismissed;
  const consentPreviouslyFocused = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!isConsentModalOpen) return;
    consentPreviouslyFocused.current = (
      typeof document !== 'undefined' ? document.activeElement : null
    ) as HTMLElement | null;
    pushOverlay('confirm-dialog');
    return () => {
      removeOverlay('confirm-dialog');
    };
  }, [isConsentModalOpen]);

  useEffect(() => localAiRuntime.subscribe(setRuntimeStatus), []);

  useEffect(() => {
    if (!isOpen) return;
    if (currentSettings.provider !== 'local') return;
    void localAiRuntime.prepareForTutor('local');
    // Only when opening the drawer / switching provider: never downloads on app start.
  }, [isOpen, currentSettings.provider]);

  if (!isOpen) return null;

  const isOnDevice = currentSettings.provider === 'local' || currentSettings.provider === 'demo';
  const isRemote = currentSettings.provider === 'openai' || currentSettings.provider === 'gemini';
  const isLocalServer = currentSettings.provider === 'ollama';

  const isLocalProvider = currentSettings.provider === 'local';
  const preparingLocal = isLocalProvider && ['preparing', 'downloading', 'compiling'].includes(runtimeStatus.stage);
  const needsConsent = isLocalProvider && runtimeStatus.stage === 'consent-required';
  const localUnavailable = isLocalProvider && runtimeStatus.stage === 'unsupported';
  const sendBlocked = needsConsent;

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || loading) return;

    const userMsg: MessageItem = { role: 'user', content: input };
    const newHistory = [...messages, userMsg];
    setMessages(newHistory);
    setInput('');
    setLoading(true);

    // CONTEXT BUDGET: the local window is 2k-4k tokens; the whole conversation silently
    // overflowed it, so the oldest turns are dropped here and the UI says so.
    let outgoing = newHistory.map((m) => ({ role: m.role, content: m.content }));
    if (isLocalProvider) {
      const fitted = trimChatHistory(
        outgoing,
        resolveContextBudget(localLlmEngine.getLoadedModelId() || currentSettings.localModelId)
      );
      outgoing = fitted.messages;
      setContextNotice(describeTrimNotice(fitted));
    } else {
      setContextNotice(null);
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      let streamingText = '';
      const response: AssistantResponse = await aiService.askTutor(
        outgoing,
        activeContext,
        // STREAMING CONTRACT: each callback delivers a DELTA (new text only), hence concatenation.
        (tokenChunk) => {
          streamingText += tokenChunk;
          setMessages([
            ...newHistory,
            {
              role: 'assistant',
              content: streamingText,
              isLocalOnDevice: isOnDevice
            }
          ]);
        },
        retrievalScope,
        {
          signal: controller.signal,
          // REPLACEMENT EVENT: the on-device backend rewrote already-streamed text, so the
          // accumulated text is discarded instead of rendering stale characters.
          onReplace: (replacement) => {
            streamingText = replacement;
            setMessages([
              ...newHistory,
              {
                role: 'assistant',
                content: streamingText,
                isLocalOnDevice: isOnDevice
              }
            ]);
          }
        }
      );
      setMessages([
        ...newHistory,
        {
          role: 'assistant',
          content: response.answer || streamingText,
          sources: response.sources,
          isLocalOnDevice: response.isLocalOnDevice,
          retrievalMode: response.retrievalMode,
          hasSubstantiveContext: response.hasSubstantiveContext,
          citations: response.citations,
          modelUsed: response.modelUsed,
          provider: response.providerUsed
        }
      ]);
    } catch (err: any) {
      const cancelled = controller.signal.aborted || err?.name === 'AbortError';
      setMessages([
        ...newHistory,
        {
          role: 'assistant',
          // A cancellation is not an error: it says exactly what happened.
          content: cancelled
            ? 'Respuesta detenida. Puedes volver a preguntar cuando quieras.'
            : `Error consultando al tutor: ${err?.message || 'Error desconocido'}`
        }
      ]);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('ai.tutorLabel')}
      className="fixed inset-y-0 right-0 z-[45] flex w-full animate-slide-left flex-col border-l border-line bg-surface shadow-pop sm:w-[440px]"
    >
      <div className="flex items-center justify-between border-b border-line bg-raised p-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="rounded-lg border border-accent/25 bg-accent-soft p-2 text-accent">
            <Bot size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="type-section text-ink">Tutor pedagógico</h3>
              {currentSettings.provider === 'local' ? (
                <span className="flex items-center gap-1 rounded-full border border-success/30 bg-success-soft px-1.5 py-0.5 text-micro font-semibold text-success">
                  <Cpu size={10} aria-hidden="true" />{' '}
                  {localLlmEngine.getLoadedModelId()?.includes('onnx') ||
                  localLlmEngine.getLoadedModelId()?.includes('SmolLM2-360M') ||
                  currentSettings.localModelId?.includes('onnx') ||
                  currentSettings.localModelId?.includes('SmolLM2-360M')
                    ? 'On-Device CPU (WASM)'
                    : 'On-Device WebLLM'}
                </span>
              ) : currentSettings.provider === 'demo' ? (
                <span className="rounded-full border border-line bg-canvas px-1.5 py-0.5 text-micro font-semibold text-muted">
                  Demo local
                </span>
              ) : currentSettings.provider === 'gemini' ? (
                <span className="max-w-[200px] truncate rounded-full border border-accent/30 bg-accent-soft px-1.5 py-0.5 text-micro font-semibold text-accent">
                  Gemini · {currentSettings.geminiModel || 'gemini-3.5-flash-lite'}
                </span>
              ) : (
                <span className="rounded-full border border-warning/30 bg-warning-soft px-1.5 py-0.5 text-micro font-semibold text-warning">
                  {isRemote ? 'Proveedor remoto' : 'Ollama local'}
                </span>
              )}
            </div>
            <p className="truncate text-meta">Contexto: {activeContext || 'General'}</p>
            <p className="mt-0.5 flex items-center gap-1 text-micro">
              <AlertCircle size={10} aria-hidden="true" />
              {isOnDevice
                ? t('ai.privacyOnDevice')
                : isLocalServer
                  ? t('ai.privacyOllama')
                  : currentSettings.provider === 'gemini'
                    ? t('ai.privacyGemini', { model: currentSettings.geminiModel || 'gemini-3.5-flash-lite' })
                    : t('ai.privacyOpenai')}
            </p>
          </div>
        </div>
        <button
          onClick={handleClose}
          aria-label="Cerrar panel del tutor"
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-1.5 text-faint transition hover:bg-canvas hover:text-ink"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {currentSettings.provider === 'gemini' &&
        !currentSettings.apiKey.trim() &&
        !(currentSettings.geminiProxyUrl || '').trim() &&
        !demoOfferDismissed && (
          <div
            data-testid="ai-drawer-no-key-notice"
            className="flex items-center justify-between gap-2 border-b border-line bg-warning-soft px-4 py-2 text-micro"
            role="status"
          >
            <div className="flex min-w-0 items-center gap-1.5 text-muted">
              <AlertCircle size={12} className="shrink-0 text-warning" aria-hidden="true" />
              <span>{t('ai.noKeyNotice')}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => aiService.saveSettings({ ...currentSettings, provider: 'demo' })}
                className="flex min-h-[44px] items-center px-1 font-medium text-accent hover:underline focus-visible:underline"
              >
                {t('ai.useDemoProvider')}
              </button>
              <button
                type="button"
                onClick={() => setDemoOfferDismissed(true)}
                aria-label={t('shell.closeNav')}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-1.5 text-faint transition hover:bg-canvas hover:text-ink"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

      {currentSettings.provider === 'local' && gpuReport && gpuReport.state !== 'supported' && (
        <div
          data-testid="ai-drawer-webgpu-notice"
          className="flex items-center justify-between gap-2 border-b border-line bg-canvas px-4 py-2 text-micro"
        >
          <div className="flex items-center gap-1.5 text-muted">
            <Cpu size={12} className="shrink-0 text-accent" aria-hidden="true" />
            <span>WebGPU inactivo · Inferencia en CPU (WASM)</span>
          </div>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex min-h-[44px] shrink-0 items-center px-1 font-medium text-accent hover:underline focus-visible:underline"
            >
              Activar WebGPU
            </button>
          )}
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.map((m, idx) => (
          <div key={idx} className={cn('flex flex-col', m.role === 'user' ? 'items-end' : 'items-start')}>
            <div className={cn('flex max-w-[90%] gap-2.5', m.role === 'user' ? 'justify-end' : 'justify-start')}>
              {m.role === 'assistant' && (
                <div className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                  <Bot size={12} aria-hidden="true" />
                </div>
              )}
              <div
                className={cn(
                  'rounded-2xl p-3 text-body leading-relaxed',
                  m.role === 'user'
                    ? 'rounded-tr-none bg-accent text-on-accent'
                    : 'rounded-tl-none border border-line bg-canvas text-ink'
                )}
              >
                {/* Assistant renders safe Markdown; the user keeps plain text. */}
                <MessageBody role={m.role} content={m.content} />

                {m.citations !== undefined && (
                  <div className="mt-2.5 border-t border-line pt-2 text-micro">
                    <span className="mb-1 flex items-center justify-between gap-1 font-semibold">
                      <span className="flex items-center gap-1 text-muted">
                        <Database size={11} className="text-accent" aria-hidden="true" />
                        {m.citations.length > 0 ? 'Fuentes recuperadas:' : 'Sin fuentes recuperadas'}
                      </span>
                      {m.retrievalMode && (
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 font-medium',
                            m.retrievalMode === 'hybrid'
                              ? 'border border-accent/30 bg-accent-soft text-accent'
                              : m.retrievalMode === 'semantic'
                                ? 'border border-success/30 bg-success-soft text-success'
                                : 'border border-line bg-canvas text-muted'
                          )}
                        >
                          {m.retrievalMode === 'hybrid'
                            ? t('ai.retrievalHybrid')
                            : m.retrievalMode === 'semantic'
                              ? t('ai.retrievalSemantic')
                              : t('ai.retrievalLexical')}
                        </span>
                      )}
                    </span>
                    {m.citations.length === 0 ? (
                      <p className="text-muted">
                        Esta respuesta no se apoyó en material recuperado de tu biblioteca: no hay fuentes que citar.
                      </p>
                    ) : (
                      <ul className="space-y-1">
                        {m.citations.map((citation) => {
                          const breadcrumb =
                            citation.path && citation.path.length > 0
                              ? citation.path.join(' › ')
                              : citationTypeLabel(citation.sourceType, effective);
                          const canNavigate = Boolean(citation.navigate) && Boolean(onOpenCitation);
                          return (
                            <li key={citation.key} className="flex flex-col gap-0.5">
                              {canNavigate ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenCitation?.(citation)}
                                  className="text-left font-semibold text-accent hover:underline focus-visible:underline"
                                  title={t('ai.openCitation', {
                                    type: citationTypeLabel(citation.sourceType, effective).toLowerCase()
                                  })}
                                >
                                  <SourceTitle title={citation.title} />
                                  <ArrowUpRight size={10} className="ml-0.5 inline align-baseline" aria-hidden="true" />
                                </button>
                              ) : (
                                <span className="font-semibold text-ink">
                                  <SourceTitle title={citation.title} />
                                </span>
                              )}
                              <span className="text-faint">
                                Fuente: {breadcrumb}
                                {citation.chapter ? ` › ${citation.chapter}` : ''}
                                {citation.page ? ` · pág. ${citation.page}` : ''}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {/* Explicit provenance: which model produced the answer. */}
                    {m.modelUsed && m.provider && (
                      <p className="mt-1.5 border-t border-line pt-1.5 text-faint">
                        Respuesta generada por {PROVIDER_LABELS[m.provider]} · {m.modelUsed}
                      </p>
                    )}
                  </div>
                )}
                {m.citations === undefined && m.sources && m.sources.length > 0 && (
                  <div className="mt-2.5 border-t border-line pt-2 text-micro">
                    <span className="mb-1 flex items-center justify-between gap-1 font-semibold">
                      <span className="flex items-center gap-1 text-muted">
                        <Database size={11} className="text-accent" aria-hidden="true" /> Fuentes locales consultadas:
                      </span>
                    </span>
                    <ul className="list-inside list-disc space-y-0.5 text-muted">
                      {m.sources.map((s, sIdx) => (
                        <li key={sIdx}>
                          <SourceTitle title={s} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              {m.role === 'user' && (
                <div className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line bg-canvas text-muted">
                  <User size={12} aria-hidden="true" />
                </div>
              )}
            </div>
          </div>
        ))}
        {contextNotice && (
          <p className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-micro text-muted" role="status">
            {contextNotice}
          </p>
        )}
        {loading && (
          <div className="flex items-center gap-2 p-2 text-meta text-accent">
            <RefreshCw size={14} className="animate-spin" aria-hidden="true" />
            <span className="flex-1">Consultando y recuperando contexto local…</span>
            <button
              type="button"
              onClick={cancelGeneration}
              className="min-h-[44px] shrink-0 rounded-md border border-line-strong px-3 py-1.5 text-meta font-medium text-ink transition-colors hover:bg-canvas"
            >
              Detener
            </button>
          </div>
        )}
      </div>

      {isLocalProvider && (preparingLocal || localUnavailable) && (
        <div className="border-t border-line bg-canvas px-4 py-2" role="status" aria-live="polite">
          <div className="flex items-center gap-2 text-meta text-accent">
            {preparingLocal && <RefreshCw size={13} className="animate-spin" aria-hidden="true" />}
            <span className="min-w-0 flex-1 truncate">{runtimeStatus.message}</span>
            {runtimeStatus.stage === 'downloading' && (
              <span className="shrink-0 font-semibold">{runtimeStatus.progress}%</span>
            )}
          </div>
          {runtimeStatus.stage === 'downloading' && (
            <Progress
              value={resolveProgress(runtimeStatus.progress).percent}
              aria-label={t('ai.localPrepProgress')}
              className="mt-1.5 h-1.5"
            />
          )}
          {localUnavailable && runtimeStatus.errorAction && (
            <p className="mt-0.5 text-micro text-muted">{runtimeStatus.errorAction}</p>
          )}
        </div>
      )}

      {isConsentModalOpen && (
        <Dialog
          open={isConsentModalOpen}
          onOpenChange={(open) => {
            if (!open) setConsentDismissed(true);
          }}
        >
          <DialogContent
            overlayClassName="fixed inset-0 z-[60] bg-ink/20 backdrop-blur-[2px]"
            showCloseButton={false}
            role="dialog"
            aria-modal={true}
            aria-labelledby="local-ai-consent-title"
            aria-describedby="local-ai-consent-description"
            onPointerDownOutside={(e) => e.preventDefault()}
            onInteractOutside={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => {
              // Only the topmost overlay consumes Escape (same guard the hand-rolled
              // dialog applied): a keypress meant for an overlay above must not
              // dismiss the consent underneath. When this dialog DOES consume it,
              // the event must not travel further: Radix flushes the dismissal
              // before the keydown reaches window, where the drawer's own Escape
              // listener would otherwise see the stack already popped and close
              // the drawer with the same keypress.
              if (!isTopOverlay('confirm-dialog')) {
                e.preventDefault();
              } else {
                e.stopPropagation();
              }
            }}
            onOpenAutoFocus={(e) => {
              // The hand-rolled dialog focused «Activar IA local» (autoFocus); the
              // house Button takes no ref, so the control opts in by data attribute
              // (the DrawerContent pattern in ui/drawer.ts).
              e.preventDefault();
              (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-consent-confirm]')?.focus();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              consentPreviouslyFocused.current?.focus?.();
            }}
            className="z-[60] max-h-[90dvh] w-[calc(100%-2rem)] max-w-md gap-0 overflow-y-auto rounded-2xl border-line bg-surface p-5 shadow-pop sm:max-w-md"
          >
            <div className="flex items-start gap-3">
              <div className="shrink-0 rounded-xl border border-accent/25 bg-accent-soft p-2.5 text-accent">
                <Cpu size={19} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h4 id="local-ai-consent-title" className="type-section text-ink">
                  Activar IA local
                </h4>
                <p id="local-ai-consent-description" className="mt-1.5 text-secondary leading-relaxed text-muted">
                  {runtimeStatus.downloadSize
                    ? 'La primera vez necesitamos descargar aproximadamente ' + runtimeStatus.downloadSize + '.'
                    : 'La primera vez necesitamos descargar los recursos de la IA.'}{' '}
                  Después podrás usarla sin conexión.
                </p>
                <p className="mt-2 text-micro leading-relaxed text-muted">
                  Las respuestas se generan en tu dispositivo. No se envían tus preguntas a servidores externos mediante
                  este modo.
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <Button size="sm" variant="quiet" onClick={() => setConsentDismissed(true)} className="min-h-[44px]">
                Ahora no
              </Button>
              <Button
                size="sm"
                variant="solid"
                data-consent-confirm=""
                onClick={() => {
                  localAiRuntime.grantConsent();
                  void localAiRuntime.prepareForTutor('local');
                }}
                className="min-h-[44px]"
              >
                Activar IA local
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {needsConsent && consentDismissed && (
        <div className="border-t border-line bg-accent-soft/40 px-4 py-2.5" role="status" aria-live="polite">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-meta text-muted">
              La IA local necesita permiso para descargar sus recursos.
            </span>
            <Button
              size="sm"
              variant="solid"
              onClick={() => {
                localAiRuntime.grantConsent();
                void localAiRuntime.prepareForTutor('local');
              }}
              className="min-h-[44px]"
            >
              Activar
            </Button>
          </div>
        </div>
      )}

      {activeContext &&
        activeContext !== 'General' &&
        activeContext !== 'dashboard' &&
        activeContext !== 'settings' && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-canvas px-3 pb-2 pt-2">
            <button
              type="button"
              onClick={async () => {
                if (loading) return;
                const userMsg: MessageItem = { role: 'user', content: `📖 Explicar este recurso: "${activeContext}"` };
                const newHistory = [...messages, userMsg];
                setMessages(newHistory);
                setLoading(true);
                try {
                  const response = await aiService.explainResource(activeContext, undefined, retrievalScope);
                  setMessages([
                    ...newHistory,
                    {
                      role: 'assistant',
                      content: response.answer,
                      sources: response.sources,
                      isLocalOnDevice: response.isLocalOnDevice,
                      retrievalMode: response.retrievalMode,
                      hasSubstantiveContext: response.hasSubstantiveContext,
                      citations: response.citations,
                      modelUsed: response.modelUsed,
                      provider: response.providerUsed
                    }
                  ]);
                } catch (err: any) {
                  setMessages([
                    ...newHistory,
                    {
                      role: 'assistant',
                      content: `Error al explicar recurso: ${err?.message || 'Error desconocido'}`
                    }
                  ]);
                } finally {
                  setLoading(false);
                }
              }}
              disabled={loading}
              className="flex min-h-[44px] items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-meta font-medium text-muted transition hover:bg-accent-soft/60 hover:text-ink disabled:pointer-events-none disabled:bg-surface disabled:border-line disabled:text-faint"
            >
              <Sparkles size={12} className="text-accent" aria-hidden="true" />
              <span>Explicar este recurso</span>
            </button>
            <span className="max-w-[160px] truncate text-micro">{activeContext}</span>
          </div>
        )}

      <form onSubmit={handleSend} className="flex gap-2 border-t border-line bg-raised p-3">
        <label htmlFor="ai-chat-input" className="sr-only">
          Pregunta sobre tus cursos, libros o notas
        </label>
        <Input
          id="ai-chat-input"
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Pregunta sobre tus cursos, libros o notas…"
          className="min-h-[44px] h-auto flex-1 rounded-lg border-line bg-canvas px-3 py-2 text-body text-ink shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas"
        />
        <button
          type="submit"
          disabled={loading || !input.trim() || sendBlocked}
          aria-label="Enviar mensaje"
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-accent p-2.5 text-on-accent transition hover:opacity-90 disabled:pointer-events-none disabled:bg-line disabled:text-muted"
        >
          <Send size={15} aria-hidden="true" />
        </button>
      </form>
    </div>
  );
};
