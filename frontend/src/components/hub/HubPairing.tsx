import React, { useState } from 'react';
import { AlertTriangle, Check, Smartphone } from 'lucide-react';
import { Button, InlineStatus } from '../ui/index.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

export interface HubPairingProps {
  /** Called after a successful pairing so the caller retries the init. */
  onPaired: () => void;
  /**
   * Optional pairing implementation (a test double, or the hub adapter
   * once it exposes pairing). Defaults to the contract flow: `POST
   * /api/pair` on this same origin — the hub client is served by the hub
   * itself — and the returned token is kept in `localStorage`.
   */
  onPair?: (code: string) => Promise<void>;
}

/** Where the hub token lives (contract §5). The adapter reads it back. */
export const HUB_TOKEN_KEY = 'crossedarts_hub_token';

type PairOutcome = { ok: true } | { ok: false; reason: 'wrong-code' | 'error'; detail?: string };

/**
 * Pairs this device with the hub: `POST /api/pair { code }` answers
 * `{ token }` (or 401 when the code is wrong). The token is stored under
 * `HUB_TOKEN_KEY`; the `HubAdapter` reads it on `openDatabase()`.
 */
async function pairWithHub(code: string): Promise<PairOutcome> {
  let response: Response;
  try {
    response = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  } catch (err) {
    return { ok: false, reason: 'error', detail: err instanceof Error ? err.message : undefined };
  }
  if (response.status === 401) return { ok: false, reason: 'wrong-code' };
  if (!response.ok) return { ok: false, reason: 'error', detail: String(response.status) };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: 'error' };
  }
  const token = (payload as { token?: unknown } | null)?.token;
  if (typeof token !== 'string' || token.length === 0) return { ok: false, reason: 'error' };
  try {
    window.localStorage.setItem(HUB_TOKEN_KEY, token);
  } catch {
    // Storage unavailable: the session still continues, but the token
    // will not survive a reload and pairing will be asked again.
  }
  return { ok: true };
}

/**
 * Pairing screen for a hub client without a token yet.
 *
 * Shown by `App` when `openDatabase()` rejects with code `hub-pairing`
 * (contract §5): the `HubAdapter` reports it when this device has no
 * token yet, and the pairing screen replaces the generic failure card.
 */
export const HubPairing: React.FC<HubPairingProps> = ({ onPaired, onPair }) => {
  const { t } = useLanguage();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const valid = /^\d{6}$/.test(code.trim());

  const handlePair = async (): Promise<void> => {
    if (!valid || busy) {
      setFeedback({ type: 'error', text: t('hub.pairing.invalidCode') });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const outcome = onPair
        ? await onPair(code.trim())
            .then((): PairOutcome => ({ ok: true }))
            .catch((err: unknown): PairOutcome => ({
              ok: false,
              reason: 'error',
              detail: err instanceof Error ? err.message : undefined,
            }))
        : await pairWithHub(code.trim());
      if (!outcome.ok) {
        setFeedback({
          type: 'error',
          text:
            outcome.reason === 'wrong-code'
              ? t('hub.pairing.wrongCode')
              : t('hub.pairing.error', { error: outcome.detail ?? '' }),
        });
        return;
      }
      onPaired();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="alert"
      className="w-full max-w-lg space-y-4 rounded-xl border border-line bg-surface p-6 text-center shadow-card"
    >
      <Smartphone size={30} className="mx-auto text-accent" aria-hidden="true" />
      <div className="space-y-2">
        <h1 className="type-display text-ink">{t('hub.pairing.title')}</h1>
        <p className="text-body leading-relaxed text-muted">{t('hub.pairing.body')}</p>
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void handlePair();
        }}
      >
        <label className="block text-left">
          <span className="type-micro">{t('hub.pairing.codeLabel')}</span>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder={t('hub.pairing.codePlaceholder')}
            aria-label={t('hub.pairing.codeLabel')}
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-center font-mono text-item tracking-[0.3em] text-ink placeholder:text-faint focus:border-accent/50 focus:outline-none"
          />
        </label>
        <Button
          variant="solid"
          type="submit"
          disabled={busy || !valid}
          className="min-h-[44px] w-full"
        >
          {busy ? t('hub.pairing.pairing') : t('hub.pairing.pairButton')}
        </Button>
      </form>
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
  );
};
