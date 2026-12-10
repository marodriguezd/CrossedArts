import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Info, RefreshCw, Wifi } from 'lucide-react';
import type { PlatformAdapter } from '../../platform/platformAdapter.ts';
import { platformAdapter } from '../../platform/index.ts';
import { buildHubPairingUrl } from '../../platform/hubQr.ts';
import { invokeTauri } from '../../platform/tauriInvoke.ts';
import { Button, InlineStatus } from '../ui/index.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

export interface HubPanelProps {
  adapter?: PlatformAdapter;
}

type HubStatus = 'loading' | 'ready' | 'error';

/** Desktop hub card (LAN address + pairing code), rendered only when adapter.kind === 'tauri'.
 * It never probes the platform itself (no window.__TAURI_INTERNALS__, nothing from src-tauri).
 * Regenerate goes through the invokeTauri wrapper (contract §7): the interface has no
 * regenerate method on purpose. The QR encodes the pairing URL (hubQr.ts): scanning it
 * with a phone camera opens the hub-served app already carrying the code, and scanning
 * it from inside the app pairs through the same payload. */
export const HubPanel: React.FC<HubPanelProps> = ({ adapter = platformAdapter }) => {
  const { t } = useLanguage();
  const [status, setStatus] = useState<HubStatus>('loading');
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState<'url' | 'code' | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateFeedback, setRegenerateFeedback] = useState<
    { type: 'success' | 'error'; text: string } | null
  >(null);

  useEffect(() => {
    if (adapter.kind !== 'tauri') return;
    let cancelled = false;
    void adapter
      .getHubLanUrl()
      .then((info) => {
        if (cancelled) return;
        if (!info) {
          setStatus('error');
          return;
        }
        setUrl(info.url);
        setCode(info.pairingCode);
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  // El QR se regenera con la pareja (url, código): un código nuevo invalida el QR
  // anterior en el mismo gesto que invalida el código tecleado. Si la generación
  // falla, la dirección y el código siguen visibles: el QR es un atajo, no la vía.
  useEffect(() => {
    if (status !== 'ready' || !url || !code) return;
    const payload = buildHubPairingUrl(url, code);
    if (!payload) return;
    let cancelled = false;
    void import('qrcode')
      .then((mod) => mod.toDataURL(payload, { margin: 1, width: 240 }))
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [status, url, code]);

  if (adapter.kind !== 'tauri') return null;

  const copyText = async (text: string, which: 'url' | 'code'): Promise<void> => {
    setCopyFailed(false);
    setCopied(null);
    let done = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        done = true;
      }
    } catch {
      // Fall through to the legacy path below.
    }
    if (!done) {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        done = document.execCommand('copy');
        document.body.removeChild(area);
      } catch {
        done = false;
      }
    }
    if (done) setCopied(which);
    else setCopyFailed(true);
  };

  const handleRegenerate = async (): Promise<void> => {
    setRegenerating(true);
    setRegenerateFeedback(null);
    try {
      const result = (await invokeTauri('hub_regenerate_code')) as {
        pairing_code?: unknown;
      };
      const next = typeof result?.pairing_code === 'string' ? result.pairing_code : '';
      if (!next) throw new Error('empty pairing code');
      setCode(next);
      setRegenerateFeedback({ type: 'success', text: t('hub.regenerated') });
    } catch {
      setRegenerateFeedback({ type: 'error', text: t('hub.regenerateFailed') });
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-item text-ink">
          <Wifi size={17} className="text-accent" aria-hidden="true" />
          {t('hub.title')}
        </span>
      </div>

      {status === 'loading' && (
        <p className="text-meta text-muted" role="status" aria-live="polite">
          {t('hub.loading')}
        </p>
      )}

      {status === 'error' && (
        <InlineStatus tone="error">
          <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
          <span>{t('hub.unavailable')}</span>
        </InlineStatus>
      )}

      {status === 'ready' && (
        <>
          <dl className="grid grid-cols-1 gap-3 rounded-lg border border-line bg-canvas p-3 text-meta">
            <div>
              <dt className="text-faint">{t('hub.urlLabel')}</dt>
              <dd className="break-all font-mono text-ink">{url}</dd>
              <dd className="mt-2">
                <Button
                  variant="outline"
                  onClick={() => void copyText(url, 'url')}
                  className="min-h-[44px]"
                >
                  <Copy size={15} aria-hidden="true" /> {t('hub.copyUrl')}
                </Button>
              </dd>
            </div>
            <div>
              <dt className="text-faint">{t('hub.codeLabel')}</dt>
              <dd className="font-mono text-item tracking-[0.3em] text-ink">{code}</dd>
              <dd className="mt-2 flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => void copyText(code, 'code')}
                  className="min-h-[44px]"
                >
                  <Copy size={15} aria-hidden="true" /> {t('hub.copyCode')}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void handleRegenerate()}
                  disabled={regenerating}
                  className="min-h-[44px]"
                >
                  <RefreshCw size={15} aria-hidden="true" />{' '}
                  {regenerating ? t('hub.regenerating') : t('hub.regenerate')}
                </Button>
              </dd>
            </div>
          </dl>

          {copied && (
            <InlineStatus tone="success">
              <Check size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('hub.copied')}</span>
            </InlineStatus>
          )}
          {copyFailed && (
            <InlineStatus tone="error">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('hub.copyFailed')}</span>
            </InlineStatus>
          )}
          {regenerateFeedback && (
            <InlineStatus tone={regenerateFeedback.type}>
              {regenerateFeedback.type === 'success' ? (
                <Check size={14} className="shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              )}
              <span>{regenerateFeedback.text}</span>
            </InlineStatus>
          )}

          {qrDataUrl && (
            <div className="flex flex-col items-center gap-2">
              <img
                src={qrDataUrl}
                alt={t('hub.qrAlt')}
                width={240}
                height={240}
                className="rounded-lg border border-line bg-canvas p-2"
              />
            </div>
          )}

          <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas p-3 text-meta text-muted">
            <Info size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            <span>{t('hub.qrHint')}</span>
          </div>
        </>
      )}
    </div>
  );
};
