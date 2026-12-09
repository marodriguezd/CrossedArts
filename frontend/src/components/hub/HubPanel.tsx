import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Info, RefreshCw, Wifi } from 'lucide-react';
import type { PlatformAdapter } from '../../platform/platformAdapter.ts';
import { platformAdapter } from '../../platform/index.ts';
import { invokeTauri } from '../../platform/tauriInvoke.ts';
import { Button, InlineStatus } from '../ui/index.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

export interface HubPanelProps {
  /** Adapter to ask. Defaults to the app singleton; injectable in tests. */
  adapter?: PlatformAdapter;
}

type HubStatus = 'loading' | 'ready' | 'error';

/**
 * Desktop hub card: LAN address + pairing code for phones/tablets.
 *
 * Rendered only when the adapter says this is the desktop app
 * (`adapter.kind === 'tauri'`). The component never probes the platform
 * itself: no `window.__TAURI_INTERNALS__` check here, and nothing is
 * imported from `src-tauri`.
 *
 * Regenerate calls the `hub_regenerate_code` Rust command through the
 * `invokeTauri` export of `platform/tauriInvoke.ts` (contract §7): the
 * interface has no regenerate method on purpose, so the panel goes
 * through the same thin invoke wrapper the adapters use. No QR yet:
 * that stays a documented pending item (see `docs/tauri-hub.md`).
 */
export const HubPanel: React.FC<HubPanelProps> = ({ adapter = platformAdapter }) => {
  const { t } = useLanguage();
  const [status, setStatus] = useState<HubStatus>('loading');
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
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

  // Not the desktop app: the hub does not exist here, so render nothing.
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

          <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas p-3 text-meta text-muted">
            <Info size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            <span>{t('hub.qrPending')}</span>
          </div>
        </>
      )}
    </div>
  );
};
