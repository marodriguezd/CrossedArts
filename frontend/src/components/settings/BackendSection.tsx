import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Info, Wifi, WifiOff } from 'lucide-react';
import {
  clearBackendUrl,
  createBackendClient,
  normalizeBackendUrl,
  readBackendUrl,
  saveBackendUrl,
  type BackendClient,
  type BackendLibraryStatus
} from '../../platform/backend.ts';
import { errorMessage } from '../../platform/adapterShared.ts';
import { Button, Alert, SectionHeading, cn } from '../ui/index.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

/* The old INPUT_CLS metrics restored over the shadcn Input (same pattern
   as MobileHubSection). */
const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

export interface BackendSectionProps {
  /** Client factory, injectable in tests; defaults to the real one. */
  createClient?: (baseUrl: string) => BackendClient;
  /** Opens the host import section (Library's sibling view). */
  onOpenImport?: () => void;
}

type LinkStatus =
  | { kind: 'unconfigured' }
  | { kind: 'checking' }
  | { kind: 'connected'; status: BackendLibraryStatus }
  | { kind: 'unreachable'; error: string };

/** Settings block for the host-backend link (V2b). The URL lives in
 * localStorage (`crossedarts-backend-url`) and its presence alone is
 * the switch: unconfigured means no call is ever attempted and the app
 * works whole without the backend. Saving probes `/library/status`
 * before declaring the link good, so a typo reads as unreachable here,
 * not as a broken import section later. */
export const BackendSection: React.FC<BackendSectionProps> = ({ createClient = createBackendClient, onOpenImport }) => {
  const { t } = useLanguage();
  const [urlInput, setUrlInput] = useState(() => readBackendUrl() ?? '');
  const [savedUrl, setSavedUrl] = useState<string | null>(() => readBackendUrl());
  const [status, setStatus] = useState<LinkStatus>({ kind: 'unconfigured' });
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const probe = useCallback(
    async (baseUrl: string): Promise<void> => {
      setStatus({ kind: 'checking' });
      try {
        const probed = await createClient(baseUrl).getStatus();
        setStatus({ kind: 'connected', status: probed });
      } catch (err) {
        setStatus({ kind: 'unreachable', error: errorMessage(err, t('settings.errUnknown')) });
      }
    },
    [createClient, t]
  );

  useEffect(() => {
    if (savedUrl) void probe(savedUrl);
    else setStatus({ kind: 'unconfigured' });
  }, [savedUrl, probe]);

  const handleSave = async (): Promise<void> => {
    const normalized = normalizeBackendUrl(urlInput);
    if (!normalized) {
      setFeedback({ type: 'error', text: t('backend.invalidUrl') });
      return;
    }
    setFeedback(null);
    saveBackendUrl(normalized);
    setUrlInput(normalized);
    setSavedUrl(normalized);
  };

  const handleClear = (): void => {
    clearBackendUrl();
    setUrlInput('');
    setSavedUrl(null);
    setFeedback(null);
  };

  const statusView = (
    value: LinkStatus
  ): { tone: 'success' | 'error' | 'info' | 'warning'; icon: React.ReactNode; text: string } => {
    switch (value.kind) {
      case 'connected':
        return {
          tone: 'success',
          icon: <Wifi size={14} className="shrink-0" aria-hidden="true" />,
          text: value.status.watching ? t('backend.statusConnectedWatching') : t('backend.statusConnectedIdle')
        };
      case 'unreachable':
        return {
          tone: 'error',
          icon: <WifiOff size={14} className="shrink-0" aria-hidden="true" />,
          text: t('backend.statusUnreachable', { error: value.error })
        };
      case 'checking':
        return {
          tone: 'info',
          icon: <Info size={14} className="shrink-0" aria-hidden="true" />,
          text: t('backend.statusChecking')
        };
      default:
        return {
          tone: 'info',
          icon: <Info size={14} className="shrink-0" aria-hidden="true" />,
          text: t('backend.statusUnconfigured')
        };
    }
  };

  const current = statusView(status);

  return (
    <section aria-labelledby="settings-backend" className="space-y-4">
      <SectionHeading id="settings-backend" title={t('backend.title')} description={t('backend.desc')} />

      <div className="space-y-3 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
        >
          <Label htmlFor="backend-url" className="block">
            <span className="type-micro">{t('backend.urlLabel')}</span>
            <Input
              id="backend-url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              inputMode="url"
              autoComplete="off"
              placeholder="http://127.0.0.1:8000"
              aria-label={t('backend.urlLabel')}
              className={cn(FIELD_CLS, 'mt-1')}
            />
          </Label>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="solid" type="submit" className="min-h-[44px]">
              {t('backend.saveButton')}
            </Button>
            {savedUrl && (
              <Button variant="outline" onClick={handleClear} className="min-h-[44px]">
                {t('backend.clearButton')}
              </Button>
            )}
            {savedUrl && onOpenImport && (
              <Button variant="outline" onClick={onOpenImport} className="min-h-[44px]">
                {t('backend.openImport')}
              </Button>
            )}
          </div>
        </form>

        <Alert tone={current.tone}>
          {current.icon}
          <span>{current.text}</span>
        </Alert>

        {status.kind === 'connected' && status.status.libraryRoot && (
          <p className="text-meta text-muted">
            {t('backend.rootLabel')}: <span className="font-mono break-all text-ink">{status.status.libraryRoot}</span>
          </p>
        )}

        {feedback && (
          <Alert tone={feedback.type}>
            {feedback.type === 'success' ? (
              <Check size={14} className="shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </Alert>
        )}
      </div>
    </section>
  );
};
