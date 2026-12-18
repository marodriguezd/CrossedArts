import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Info, Wifi, WifiOff } from 'lucide-react';
import type { PlatformAdapter } from '../../platform/platformAdapter.ts';
import { platformAdapter } from '../../platform/index.ts';
import { CapacitorAdapter, capacitorAdapter } from '../../platform/capacitorAdapter.ts';
import { capacitorPlugins, type CapacitorPlugins } from '../../platform/capacitorPlugins.ts';
import { pairHub } from '../../platform/hubAdapter.ts';
import type { HubPairingPayload } from '../../platform/hubQr.ts';
import type { QrScannerBridge } from '../../platform/qrScanner.ts';
import { QrScanner } from '../hub/QrScanner.tsx';
import {
  fetchHubStatus,
  normalizeHubUrl,
  readHubToken,
  saveHubUrl,
  type HubStatusProbe
} from '../../platform/hubConfig.ts';
import { Button, InlineStatus, SectionHeading, cn } from '../ui/index.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

/* The old INPUT_CLS metrics restored over the shadcn Input (same pattern
   as CourseDetail and GoalsView in passes 2–3). */
const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

export interface MobileHubSectionProps {
  /** The SELECTED adapter (the section's gate); injectable in tests. */
  adapter?: PlatformAdapter;
  mobileAdapter?: CapacitorAdapter;
  plugins?: CapacitorPlugins;
  scanner?: QrScannerBridge;
  onReload?: () => void;
}

type ConnectionStatus =
  { kind: 'checking' } | { kind: 'online' } | { kind: 'unpaired' } | { kind: 'offline' } | { kind: 'no-network' };

/** Mobile-only hub section (Capacitor shell); renders nothing outside it (gate: adapter kind).
 * Local mode pairs FIRST (pairHub() against the typed address: a wrong code or unreachable
 * hub saves nothing), then persists the URL and reloads into hub mode. Hub mode shows an
 * unreachable hub as exactly that, never as a silent local fallback. */
export const MobileHubSection: React.FC<MobileHubSectionProps> = ({
  adapter = platformAdapter,
  mobileAdapter = capacitorAdapter,
  plugins = capacitorPlugins,
  scanner,
  onReload
}) => {
  const { t } = useLanguage();
  const [urlInput, setUrlInput] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>({ kind: 'checking' });

  const mode = mobileAdapter.getMode();
  const hubUrl = mobileAdapter.getHubUrl();

  useEffect(() => {
    if (adapter.kind !== 'capacitor' || mode !== 'hub' || !hubUrl) return;
    let cancelled = false;
    void (async () => {
      const connected = await plugins.networkConnected().catch(() => true);
      if (cancelled) return;
      if (!connected) {
        setStatus({ kind: 'no-network' });
        return;
      }
      const probe: HubStatusProbe = await fetchHubStatus(hubUrl, readHubToken());
      if (cancelled) return;
      if (!probe.reachable) setStatus({ kind: 'offline' });
      else if (probe.paired) setStatus({ kind: 'online' });
      else setStatus({ kind: 'unpaired' });
    })();
    return () => {
      cancelled = true;
    };
  }, [adapter, mode, hubUrl, plugins]);

  if (adapter.kind !== 'capacitor') return null;

  const reload = (): void => {
    if (onReload) {
      onReload();
      return;
    }
    if (typeof window !== 'undefined') window.location.reload();
  };

  const connect = async (urlValue: string, codeValue: string): Promise<void> => {
    if (busy) return;
    const baseUrl = normalizeHubUrl(urlValue);
    if (!baseUrl) {
      setFeedback({ type: 'error', text: t('hub.mobile.invalidUrl') });
      return;
    }
    const trimmedCode = codeValue.trim();
    if (!/^\d{6}$/.test(trimmedCode)) {
      setFeedback({ type: 'error', text: t('hub.pairing.invalidCode') });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const token = await pairHub(trimmedCode, { baseUrl });
      if (!token) {
        setFeedback({ type: 'error', text: t('hub.pairing.wrongCode') });
        return;
      }
      await saveHubUrl(plugins, baseUrl);
      reload();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: t('hub.mobile.connectError', {
          error: err instanceof Error ? err.message : t('settings.errUnknown')
        })
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async (): Promise<void> => {
    await connect(urlInput, code);
  };

  // QR escaneado: rellena el formulario (visible, por si falla) y conecta en el
  // mismo gesto; un código rechazado o un hub inalcanzable no guardan nada, igual
  // que la vía tecleada.
  const handleScanned = (payload: HubPairingPayload): void => {
    setUrlInput(payload.hubUrl);
    setCode(payload.code);
    void connect(payload.hubUrl, payload.code);
  };

  const handleDisconnect = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await mobileAdapter.disconnectHub();
      reload();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: t('hub.mobile.connectError', {
          error: err instanceof Error ? err.message : t('settings.errUnknown')
        })
      });
      setBusy(false);
    }
  };

  const statusView = (
    value: ConnectionStatus
  ): { tone: 'success' | 'error' | 'info' | 'warning'; icon: React.ReactNode; text: string } => {
    switch (value.kind) {
      case 'online':
        return {
          tone: 'success',
          icon: <Wifi size={14} className="shrink-0" aria-hidden="true" />,
          text: t('hub.mobile.statusOnline')
        };
      case 'unpaired':
        return {
          tone: 'warning',
          icon: <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />,
          text: t('hub.mobile.statusUnpaired')
        };
      case 'no-network':
        return {
          tone: 'error',
          icon: <WifiOff size={14} className="shrink-0" aria-hidden="true" />,
          text: t('hub.mobile.statusNoNetwork')
        };
      case 'offline':
        return {
          tone: 'error',
          icon: <WifiOff size={14} className="shrink-0" aria-hidden="true" />,
          text: t('hub.mobile.statusOffline')
        };
      default:
        return {
          tone: 'info',
          icon: <Info size={14} className="shrink-0" aria-hidden="true" />,
          text: t('hub.mobile.statusChecking')
        };
    }
  };

  const current = statusView(status);

  return (
    <section aria-labelledby="settings-mobile-hub" className="space-y-4">
      <SectionHeading id="settings-mobile-hub" title={t('hub.mobile.title')} description={t('hub.mobile.desc')} />

      {mode === 'hub' && hubUrl ? (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
          <p className="text-body text-ink">{t('hub.mobile.connectedTo', { url: hubUrl })}</p>
          <InlineStatus tone={current.tone}>
            {current.icon}
            <span>{current.text}</span>
          </InlineStatus>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => void handleDisconnect()} disabled={busy} className="min-h-[44px]">
              {t('hub.mobile.disconnectButton')}
            </Button>
            <span className="text-meta text-muted">{t('hub.mobile.reloadNote')}</span>
          </div>
          {feedback && (
            <InlineStatus tone={feedback.type}>
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{feedback.text}</span>
            </InlineStatus>
          )}
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
          <div className="flex items-start gap-2 text-meta text-muted">
            <Info size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            <p>{t('hub.mobile.localMode')}</p>
          </div>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void handleConnect();
            }}
          >
            <Label htmlFor="hub-url" className="block">
              <span className="type-micro">{t('hub.mobile.urlLabel')}</span>
              <Input
                id="hub-url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                inputMode="url"
                autoComplete="off"
                placeholder={t('hub.mobile.urlPlaceholder')}
                aria-label={t('hub.mobile.urlLabel')}
                className={cn(FIELD_CLS, 'mt-1')}
              />
            </Label>
            <Label htmlFor="hub-code" className="block">
              <span className="type-micro">{t('hub.pairing.codeLabel')}</span>
              <Input
                id="hub-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder={t('hub.pairing.codePlaceholder')}
                aria-label={t('hub.pairing.codeLabel')}
                className={cn(FIELD_CLS, 'mt-1 font-mono text-item tracking-[0.3em]')}
              />
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="solid" type="submit" disabled={busy} className="min-h-[44px]">
                {busy ? t('hub.mobile.connecting') : t('hub.mobile.connectButton')}
              </Button>
              <span className="text-meta text-muted">{t('hub.mobile.reloadNote')}</span>
            </div>
          </form>
          <QrScanner onPayload={handleScanned} scanner={scanner} disabled={busy} />
          {feedback && (
            <InlineStatus tone={feedback.type}>
              {feedback.type === 'success' ? (
                <Check size={14} className="shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              )}
              <span>{feedback.text}</span>
            </InlineStatus>
          )}
        </div>
      )}
    </section>
  );
};
