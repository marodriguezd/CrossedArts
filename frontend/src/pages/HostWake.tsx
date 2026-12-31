import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Loader2, Moon, ShieldAlert } from 'lucide-react';
import { readBackendWakeMac, type BackendClient } from '../platform/backend.ts';
import {
  attemptHostWake,
  classifyProbeError,
  pollUntilHostAwake,
  shouldOfferWake,
  type HostWakeBridge
} from '../platform/hostWake.ts';
import { platformHostWake } from '../platform/index.ts';
import { useLanguage } from '../hooks/useLanguage.ts';
import { Alert, Button } from '../components/ui/index.tsx';

export interface HostWakeProps {
  client: BackendClient;
  /** El puente de despertar, inyectable (stories/tests): `undefined`
   * usa el de la plataforma (Tauri envía; el resto, ninguno) y
   * `null` fuerza «esta carcasa no puede», el estado de las carcasas
   * web/PWA/Capacitor. */
  wakeBridge?: HostWakeBridge | null;
  /** De dónde sale la MAC aprendida, inyectable (stories/tests);
   * por defecto, la guardada junto al enlace. */
  readWakeMac?: () => string | null;
  /** El ritmo de la espera tras el intento (defectos de
   * `pollUntilHostAwake`: 3 s / 60 s), inyectable para stories. */
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  /** El anfitrión despertó: el hojeo refresca lo que necesite (el
   * reproductor vuelve a su estado inicial y pide un plan nuevo). */
  onAwake?: () => void;
}

type WakePhase =
  | { kind: 'checking' }
  | { kind: 'hidden' }
  | { kind: 'asleep' }
  | { kind: 'waiting'; unsupported: boolean }
  | { kind: 'awake' }
  | { kind: 'still-asleep' }
  | { kind: 'rejected' };

/** «El anfitrión parece dormido» (V7b): la oferta de despertar del
 * hojeo de la copia. El componente sondea el estado al montar y SOLO
 * aparece en el estado exacto de la decisión de la visión — enlace
 * configurado (sin cliente ni se monta), sondeo «no alcanzable» y
 * MAC aprendida —: si el anfitrión responde, no hay nada que
 * ofrecer; si responde rechazando a este dispositivo, un 401 no es
 * sueño y tampoco se ofrece. Al despertar, la carcasa de escritorio
 * emite el paquete mágico por el comando Rust y las demás lo dicen
 * con honestidad; en ambos casos la espera sondea el estado hasta
 * que el anfitrión responde o se agota el plazo, sin sondeos
 * eternos: todo temporizador muere con el desmontaje. */
export const HostWake: React.FC<HostWakeProps> = ({
  client,
  wakeBridge,
  readWakeMac,
  pollIntervalMs,
  pollTimeoutMs,
  onAwake
}) => {
  const { t } = useLanguage();
  const [phase, setPhase] = useState<WakePhase>({ kind: 'checking' });
  const [sending, setSending] = useState(false);
  const bridge = wakeBridge === undefined ? platformHostWake : (wakeBridge ?? undefined);
  // La MAC aprendida y el aviso de despertar se leen por referencia:
  // son funciones que el llamador puede recrear en cada render, y
  // meterlas en las dependencias de los efectos re-dispararía el
  // sondeo tras cada pintado (la lección de V3b).
  const readMacRef = useRef(readWakeMac);
  readMacRef.current = readWakeMac;
  const onAwakeRef = useRef(onAwake);
  onAwakeRef.current = onAwake;

  const readMac = (): string | null => (readMacRef.current ?? readBackendWakeMac)();

  // El sondeo de llegada: decide si hay oferta que hacer. Un solo
  // intento, sin reintentos: si el anfitrión está despierto, este
  // componente no pinta nada en toda la visita.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await client.getStatus();
        if (!cancelled) setPhase({ kind: 'hidden' });
      } catch (err) {
        if (cancelled) return;
        const outcome = classifyProbeError(err);
        setPhase(shouldOfferWake(outcome, readMac()) ? { kind: 'asleep' } : { kind: 'hidden' });
      }
    })();
    return () => {
      cancelled = true;
    };
    // El lector de la MAC va por referencia a propósito (ver arriba).
  }, [client]);

  // La espera tras el intento: sondea hasta el veredicto y se
  // cancela con el desmontaje o con el cambio de fase.
  useEffect(() => {
    if (phase.kind !== 'waiting') return;
    let cancelled = false;
    void (async () => {
      const result = await pollUntilHostAwake(() => client.getStatus(), {
        intervalMs: pollIntervalMs,
        timeoutMs: pollTimeoutMs,
        isCancelled: () => cancelled
      });
      if (cancelled) return;
      if (result === 'awake') {
        setPhase({ kind: 'awake' });
        onAwakeRef.current?.();
      } else if (result === 'rejected') {
        setPhase({ kind: 'rejected' });
      } else if (result === 'timeout') {
        setPhase({ kind: 'still-asleep' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, client, pollIntervalMs, pollTimeoutMs]);

  const handleWake = async (): Promise<void> => {
    const mac = readMac();
    if (!mac) {
      // La MAC aprendida desapareció (el enlace cambió): ya no hay
      // oferta honesta que hacer.
      setPhase({ kind: 'hidden' });
      return;
    }
    setSending(true);
    let unsupported = false;
    try {
      unsupported = (await attemptHostWake(bridge, mac)) === 'unsupported';
    } catch {
      // El envío falló dentro de la carcasa (el socket, la MAC que
      // el Rust rechaza): no es «sin soporte», y el veredicto lo da
      // igualmente el sondeo de espera — si alguien lo despierta a
      // mano entretanto, aparecerá.
    } finally {
      setSending(false);
    }
    setPhase({ kind: 'waiting', unsupported });
  };

  if (phase.kind === 'checking' || phase.kind === 'hidden') return null;

  if (phase.kind === 'asleep' || phase.kind === 'still-asleep') {
    return (
      <div className="space-y-2">
        <Alert tone="warning">
          <Moon size={14} className="shrink-0" aria-hidden="true" />
          <span>
            <strong className="font-semibold">{t('backendWake.asleepTitle')}</strong>{' '}
            {phase.kind === 'asleep' ? t('backendWake.asleepBody') : t('backendWake.stillAsleep')}
          </span>
        </Alert>
        <Button
          variant="outline"
          size="sm"
          disabled={sending}
          onClick={() => void handleWake()}
          className="min-h-[36px]"
        >
          {sending ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <Moon size={14} aria-hidden="true" />
          )}
          {phase.kind === 'asleep' ? t('backendWake.wakeButton') : t('backendWake.retryButton')}
        </Button>
      </div>
    );
  }

  if (phase.kind === 'waiting') {
    return (
      <Alert tone="info">
        <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden="true" />
        <span>
          {phase.unsupported && <>{t('backendWake.unsupported')} </>}
          {t('backendWake.waiting')}
        </span>
      </Alert>
    );
  }

  if (phase.kind === 'awake') {
    return (
      <Alert tone="success">
        <Check size={14} className="shrink-0" aria-hidden="true" />
        <span>{t('backendWake.awake')}</span>
      </Alert>
    );
  }

  return (
    <Alert tone="error">
      <ShieldAlert size={14} className="shrink-0" aria-hidden="true" />
      <span>{t('backendImport.deviceRejected')}</span>
    </Alert>
  );
};
