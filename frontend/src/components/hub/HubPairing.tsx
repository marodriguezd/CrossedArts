import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Smartphone } from 'lucide-react';
import { Button, InlineStatus } from '../ui/index.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { QrScanner } from './QrScanner.tsx';
import { buildHubPairingUrl, readHubPairingParams, type HubPairingPayload } from '../../platform/hubQr.ts';
import type { QrScannerBridge } from '../../platform/qrScanner.ts';
import { useLanguage } from '../../hooks/useLanguage.ts';

export interface HubPairingProps {
  /** Called after a successful pairing so the caller retries the init. */
  onPaired: () => void;
  /** Pairing implementation; defaults to POST /api/pair, same origin (the hub
   * serves its own client) and keeps the returned token in localStorage. */
  onPair?: (code: string) => Promise<void>;
  /** Injectable QR camera bridge (tests); defaults to the shared one. */
  scanner?: QrScannerBridge;
}

/** Where the hub token lives (contract §5). The adapter reads it back. */
export const HUB_TOKEN_KEY = 'crossedarts_hub_token';

type PairOutcome = { ok: true } | { ok: false; reason: 'wrong-code' | 'error'; detail?: string };

/** Pairs this device: POST /api/pair { code } -> { token } (401 on a wrong code). */
async function pairWithHub(code: string): Promise<PairOutcome> {
  let response: Response;
  try {
    response = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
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
    // Storage unavailable: the session continues, but the token will not survive a reload.
  }
  return { ok: true };
}

/** Pairing screen shown when openDatabase() rejects with code 'hub-pairing' (contract §5):
 * this device has no token yet; it replaces the generic failure card. Three entry
 * points, one flow (runPair): the typed code, the QR scanned in-app, and the QR
 * opened with the system camera, which lands here carrying ?hub=&code= and pairs
 * on its own. */
export const HubPairing: React.FC<HubPairingProps> = ({ onPaired, onPair, scanner }) => {
  const { t } = useLanguage();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const valid = /^\d{6}$/.test(code.trim());

  const runPair = async (codeValue: string): Promise<void> => {
    if (!/^\d{6}$/.test(codeValue) || busy) {
      setFeedback({ type: 'error', text: t('hub.pairing.invalidCode') });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const outcome = onPair
        ? await onPair(codeValue)
            .then((): PairOutcome => ({ ok: true }))
            .catch((err: unknown): PairOutcome => ({
              ok: false,
              reason: 'error',
              detail: err instanceof Error ? err.message : undefined
            }))
        : await pairWithHub(codeValue);
      if (!outcome.ok) {
        setFeedback({
          type: 'error',
          text:
            outcome.reason === 'wrong-code'
              ? t('hub.pairing.wrongCode')
              : t('hub.pairing.error', { error: outcome.detail ?? '' })
        });
        return;
      }
      onPaired();
    } finally {
      setBusy(false);
    }
  };

  // QR abierto con la cámara del sistema: la URL trae ?hub=&code= y este dispositivo
  // aún no tiene token, así que la pantalla intenta emparejar sola una vez. Los
  // parámetros se retiran de la barra de direcciones en el mismo gesto (el código
  // no debe quedar en el historial). Un QR de OTRO hub no empareja aquí: su app
  // servida es la que debe abrirse, y llegar hasta esta pantalla ya implica que el
  // navegador está en el origen de este hub.
  const autoPairTried = useRef(false);
  useEffect(() => {
    if (autoPairTried.current) return;
    autoPairTried.current = true;
    if (typeof window === 'undefined') return;
    const params = readHubPairingParams(window.location.search);
    if (!params) return;
    try {
      const clean = new URL(window.location.href);
      clean.searchParams.delete('hub');
      clean.searchParams.delete('code');
      window.history.replaceState(null, '', clean.toString());
    } catch {
      // Cosmetic cleanup only; pairing continues regardless.
    }
    if (params.hubUrl && params.hubUrl !== window.location.origin) return;
    setCode(params.code);
    void runPair(params.code);
  }, []);

  // QR escaneado desde dentro de la app: si es de este mismo hub, empareja aquí;
  // si es de otro PC, se navega a la app que ese hub sirve (que emparejará sola
  // al arrancar con los mismos parámetros). En el shell Capacitor (onPair) no se
  // navega nunca: el código va al hub ya configurado en el dispositivo.
  const handleScanned = (payload: HubPairingPayload): void => {
    if (!onPair && typeof window !== 'undefined' && payload.hubUrl !== window.location.origin) {
      const target = buildHubPairingUrl(payload.hubUrl, payload.code);
      if (target) {
        window.location.assign(target);
        return;
      }
    }
    setCode(payload.code);
    void runPair(payload.code);
  };

  const handlePair = async (): Promise<void> => {
    await runPair(code.trim());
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
        <div className="text-left">
          <Label htmlFor="hub-pairing-code" className="type-micro">
            {t('hub.pairing.codeLabel')}
          </Label>
          <Input
            id="hub-pairing-code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder={t('hub.pairing.codePlaceholder')}
            aria-label={t('hub.pairing.codeLabel')}
            className="mt-1 h-auto rounded-lg border-line bg-canvas px-3 py-2 text-center font-mono text-item tracking-[0.3em] text-ink shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-item dark:bg-canvas"
          />
        </div>
        <Button variant="solid" type="submit" disabled={busy || !valid} className="min-h-[44px] w-full">
          {busy ? t('hub.pairing.pairing') : t('hub.pairing.pairButton')}
        </Button>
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
  );
};
