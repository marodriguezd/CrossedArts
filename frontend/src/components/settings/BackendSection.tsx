import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Info, ShieldAlert, Wifi, WifiOff } from 'lucide-react';
import {
  clearBackendToken,
  clearBackendUrl,
  createBackendClient,
  isBackendDeviceRejection,
  normalizeBackendUrl,
  readBackendToken,
  readBackendUrl,
  saveBackendToken,
  saveBackendUrl,
  type BackendClient,
  type BackendLibraryStatus
} from '../../platform/backend.ts';
import { errorMessage } from '../../platform/adapterShared.ts';
import { defaultHubFetch } from '../../platform/hubAdapter.ts';
import { flushWriteQueue } from '../../platform/writeQueue.ts';
import { Button, Alert, SectionHeading, cn } from '../ui/index.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { BackendDevicesSection } from './BackendDevicesSection.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

/* The old INPUT_CLS metrics restored over the shadcn Input (same pattern
   as MobileHubSection). */
const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

/* The default client factory lives at module level on purpose: the
   component's probe callback and the devices client memo depend on
   its identity, so an inline arrow (a new object on every render)
   would re-fire the status probe — and, by propagation, the devices
   load — after every render, an unbounded poll against the host
   backend. A module constant keeps the reference stable, as in V2b. */
const defaultCreateClient = (baseUrl: string, deviceToken?: string | null): BackendClient =>
  createBackendClient(baseUrl, defaultHubFetch, deviceToken ?? null);

export interface BackendSectionProps {
  /** Client factory, injectable in tests; defaults to the real one. */
  createClient?: (baseUrl: string, deviceToken?: string | null) => BackendClient;
  /** Opens the host import section (Library's sibling view). */
  onOpenImport?: () => void;
}

type LinkStatus =
  | { kind: 'unconfigured' }
  | { kind: 'checking' }
  | { kind: 'connected'; status: BackendLibraryStatus }
  | { kind: 'unreachable'; error: string }
  | { kind: 'rejected' };

/** Settings block for the host-backend link (V2b; device token in
 * V3b). The URL lives in localStorage (`crossedarts-backend-url`) and
 * its presence alone is the switch: unconfigured means no call is
 * ever attempted and the app works whole without the backend. Saving
 * probes `/library/status` before declaring the link good, so a typo
 * reads as unreachable here, not as a broken import section later.
 * The optional device token (issued on the host, V3) rides along as
 * Bearer; a 401 naming it reads as «the host rejects this device»,
 * not as unreachable. While a link is saved, the named-devices
 * management block (BackendDevicesSection) renders right below. */
export const BackendSection: React.FC<BackendSectionProps> = ({ createClient = defaultCreateClient, onOpenImport }) => {
  const { t } = useLanguage();
  const [urlInput, setUrlInput] = useState(() => readBackendUrl() ?? '');
  const [savedUrl, setSavedUrl] = useState<string | null>(() => readBackendUrl());
  const [tokenInput, setTokenInput] = useState(() => readBackendToken() ?? '');
  const [savedToken, setSavedToken] = useState<string | null>(() => readBackendToken());
  const [status, setStatus] = useState<LinkStatus>({ kind: 'unconfigured' });
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const probe = useCallback(
    async (baseUrl: string, deviceToken: string | null): Promise<void> => {
      setStatus({ kind: 'checking' });
      try {
        const client = createClient(baseUrl, deviceToken);
        const probed = await client.getStatus();
        setStatus({ kind: 'connected', status: probed });
        // El sondeo vuelve a «conectado»: lo que la cola de
        // escrituras guardó mientras el anfitrión no respondía se
        // fusiona ahora (V6b), a mejor esfuerzo y sin bloquear el
        // estado del enlace si el vaciado falla.
        void flushWriteQueue(client).catch(() => undefined);
      } catch (err) {
        // A 401 naming this device's token is not «unreachable»: the
        // host answered and rejected THIS device. Say so, with the way
        // to renew the token; never retry in a loop.
        if (isBackendDeviceRejection(err)) {
          setStatus({ kind: 'rejected' });
        } else {
          setStatus({ kind: 'unreachable', error: errorMessage(err, t('settings.errUnknown')) });
        }
      }
    },
    [createClient, t]
  );

  useEffect(() => {
    if (savedUrl) void probe(savedUrl, savedToken);
    else setStatus({ kind: 'unconfigured' });
  }, [savedUrl, savedToken, probe]);

  const handleSave = async (): Promise<void> => {
    const normalized = normalizeBackendUrl(urlInput);
    if (!normalized) {
      setFeedback({ type: 'error', text: t('backend.invalidUrl') });
      return;
    }
    setFeedback(null);
    saveBackendUrl(normalized);
    const token = tokenInput.trim();
    if (token) saveBackendToken(token);
    else clearBackendToken();
    setUrlInput(normalized);
    setSavedUrl(normalized);
    setTokenInput(token);
    setSavedToken(token ? token : null);
  };

  const handleClear = (): void => {
    clearBackendUrl();
    clearBackendToken();
    setUrlInput('');
    setSavedUrl(null);
    setTokenInput('');
    setSavedToken(null);
    setFeedback(null);
  };

  const devicesClient = useMemo(
    () => (savedUrl ? createClient(savedUrl, savedToken) : null),
    [createClient, savedUrl, savedToken]
  );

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
      case 'rejected':
        return {
          tone: 'error',
          icon: <ShieldAlert size={14} className="shrink-0" aria-hidden="true" />,
          text: t('backend.statusRejected')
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
    <>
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
            <Label htmlFor="backend-device-token" className="block">
              <span className="type-micro">{t('backend.tokenLabel')}</span>
              <Input
                id="backend-device-token"
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                autoComplete="off"
                placeholder={t('backend.tokenPlaceholder')}
                aria-label={t('backend.tokenLabel')}
                className={cn(FIELD_CLS, 'mt-1')}
              />
              <span className="mt-1 block text-meta font-normal text-muted">{t('backend.tokenHint')}</span>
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
              {t('backend.rootLabel')}:{' '}
              <span className="font-mono break-all text-ink">{status.status.libraryRoot}</span>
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

      {devicesClient && <BackendDevicesSection client={devicesClient} />}
    </>
  );
};
