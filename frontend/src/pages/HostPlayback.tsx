import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, Loader2, Play } from 'lucide-react';
import {
  BACKEND_STREAM_VIA_ORDER,
  isBackendDeviceRejection,
  isBackendStreamBusy,
  nextPlaybackRung,
  playbackRungBusy,
  recommendedPlaybackRung,
  type BackendClient,
  type BackendPlaybackPlan,
  type BackendStreamVia
} from '../platform/backend.ts';
import type { DuplicateAsset, DuplicateProgress } from '../platform/duplicate.ts';
import {
  enqueueProgressWrite,
  flushWriteQueue,
  writeQueueStore,
  type WriteQueueStore
} from '../platform/writeQueue.ts';
import { errorMessage } from '../platform/adapterShared.ts';
import { useLanguage } from '../hooks/useLanguage.ts';
import { Alert, Badge, Button, cn } from '../components/ui/index.tsx';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';

export interface HostPlaybackProps {
  client: BackendClient;
  asset: DuplicateAsset;
  /** La marca de la copia para este activo: de aquí sale el punto de
   * reanudación que se ofrece al abrir el stream. */
  progress: DuplicateProgress | null;
  /** La cola de escrituras donde esperan las marcas que no llegaron
   * (stories/tests); `undefined` usa la cola por defecto. */
  writeQueueStore?: WriteQueueStore;
}

type PlanState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; plan: BackendPlaybackPlan }
  | { kind: 'error'; text: string };

/** Cada cuánto se refresca la marca de consumo mientras se reproduce. */
const PROGRESS_REPORT_INTERVAL_MS = 15_000;

/** Margen al final del fichero por debajo del cual «reanudar» ya no
 * significa nada: la marca es el final, no un punto de continuación. */
const RESUME_END_MARGIN_SECONDS = 5;

/** «Ver en el anfitrión» (V5b): la escalera de emisión de V5a traída
 * al hojeo de la copia. La acción pide el plan y lo PRESENTA antes de
 * reproducir — peldaño recomendado, peldaños disponibles y ocupación
 * del anfitrión, con el «lleno» explicado antes de intentar —; al
 * reproducir acuña el vale del peldaño elegido (un `<video>` no puede
 * mandar el Bearer) y abre el reproductor. Si el peldaño no se
 * reproduce en este dispositivo, se ofrece subir un peldaño con un
 * toque en vez de morir en silencio. El vale vive solo en el estado
 * de este componente: caduca en minutos y nunca se persiste.
 *
 * El progreso se reporta al endpoint existente del backend a mejor
 * esfuerzo (pausa, intervalo, fin y cierre): es telemetría de
 * consumo del anfitrión. Desde V6b el fallo ya no se descarta: la
 * marca entra en la cola de escrituras con la hora de este
 * dispositivo y se fusiona cuando el enlace vuelva (la cola es de
 * `platform/writeQueue.ts`; al cerrar el reproductor se intenta
 * además un vaciado, el disparador «tras cada reproducción»). */
export const HostPlayback: React.FC<HostPlaybackProps> = ({
  client,
  asset,
  progress,
  writeQueueStore: queueStore = writeQueueStore
}) => {
  const { t } = useLanguage();
  const [planState, setPlanState] = useState<PlanState>({ kind: 'idle' });
  const [selectedVia, setSelectedVia] = useState<BackendStreamVia | null>(null);
  const [minting, setMinting] = useState(false);
  const [mintError, setMintError] = useState<unknown>(null);
  const [ticket, setTicket] = useState<{ url: string; via: BackendStreamVia } | null>(null);
  const [mediaFailed, setMediaFailed] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  const rungLabel = (via: BackendStreamVia): string =>
    via === 'serve'
      ? t('backendPlayback.rungServe')
      : via === 'remux'
        ? t('backendPlayback.rungRemux')
        : t('backendPlayback.rungTranscode');

  const loadPlan = async (): Promise<void> => {
    setPlanState({ kind: 'loading' });
    setMintError(null);
    try {
      const plan = await client.getPlaybackPlan(asset.id);
      setPlanState({ kind: 'ready', plan });
      setSelectedVia(recommendedPlaybackRung(plan)?.via ?? null);
    } catch (err) {
      setPlanState({
        kind: 'error',
        text: isBackendDeviceRejection(err)
          ? t('backendImport.deviceRejected')
          : t('backendPlayback.planFailed', { error: errorMessage(err, t('settings.errUnknown')) })
      });
    }
  };

  /** Acuña el vale de un peldaño y abre (o re-apunta) el reproductor.
   * Devuelve si el vale llegó; el error queda en `mintError` y lo
   * traduce quien lo pinta (el panel o el propio reproductor). */
  const play = async (via: BackendStreamVia): Promise<void> => {
    setMinting(true);
    setMintError(null);
    try {
      const minted = await client.createPlaybackTicket(asset.id, via);
      setMediaFailed(false);
      setTicket({ url: minted.url, via });
    } catch (err) {
      setMintError(err);
    } finally {
      setMinting(false);
    }
  };

  const mintErrorText =
    mintError === null
      ? null
      : isBackendStreamBusy(mintError)
        ? t('backendPlayback.busy')
        : isBackendDeviceRejection(mintError)
          ? t('backendImport.deviceRejected')
          : t('backendPlayback.ticketFailed', { error: errorMessage(mintError, t('settings.errUnknown')) });

  // La marca de consumo, a mejor esfuerzo: se lee del elemento en el
  // momento de reportar. Si el POST directo no llega por un fallo
  // transitorio (red, 5xx), la marca no se pierde: entra en la cola
  // de escrituras con la hora de este dispositivo (la fusión del
  // anfitrión compara marcas, V6a) y el fallo de encolar también se
  // traga — ningún llamador presenta un error por telemetría. La
  // excepción es el rechazo de dispositivo (el 401 del guard, V3b):
  // no es transitorio, ningún vaciado podrá entregar la marca hasta
  // re-autorizar y ese estado ya tiene su superficie nombrada, así
  // que no se encola (crítica fresca de V6b, LOW-1).
  const reportProgress = useCallback(() => {
    const mediaEl = mediaRef.current;
    if (!mediaEl || !Number.isFinite(mediaEl.duration) || mediaEl.duration <= 0) return;
    const position = mediaEl.currentTime;
    const duration = mediaEl.duration;
    void client.reportMediaProgress(asset.id, position, duration).catch((err: unknown) => {
      if (isBackendDeviceRejection(err)) return;
      void enqueueProgressWrite(queueStore, {
        kind: 'progress',
        mediaAssetId: asset.id,
        position,
        duration,
        updatedAt: new Date().toISOString(),
        deviceName: null
      }).catch(() => undefined);
    });
  }, [client, asset.id, queueStore]);

  // Mientras el reproductor está abierto, la marca se refresca en
  // intervalo (la de la pausa y la del fin llegan por sus eventos, y
  // la del cierre la deja `closePlayer` antes de desmontar).
  useEffect(() => {
    if (!ticket) return;
    const id = window.setInterval(reportProgress, PROGRESS_REPORT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [ticket, reportProgress]);

  const resumeSeconds = progress && !progress.isWatched && progress.lastPosition > 0 ? progress.lastPosition : 0;

  const handleLoadedMetadata = (): void => {
    const mediaEl = mediaRef.current;
    if (!mediaEl || resumeSeconds <= 0) return;
    if (!Number.isFinite(mediaEl.duration) || mediaEl.duration <= 0) return;
    if (resumeSeconds >= mediaEl.duration - RESUME_END_MARGIN_SECONDS) return;
    try {
      mediaEl.currentTime = resumeSeconds;
    } catch {
      // Un tubo en directo puede no admitir el salto inicial: se
      // empieza de cero, sin fingir la reanudación.
    }
  };

  const closePlayer = (): void => {
    reportProgress();
    // Tras cada reproducción, un intento de vaciado: si el anfitrión
    // volvió durante la sesión, lo que esperaba en la cola se
    // fusiona ahora. A mejor esfuerzo, como todo lo de esta pieza.
    void flushWriteQueue(client, queueStore).catch(() => undefined);
    setTicket(null);
    setMediaFailed(false);
    setMintError(null);
  };

  const plan = planState.kind === 'ready' ? planState.plan : null;
  const orderedRungs = plan
    ? BACKEND_STREAM_VIA_ORDER.map((via) => plan.rungs.find((rung) => rung.via === via)).filter(
        (rung): rung is NonNullable<typeof rung> => rung !== undefined
      )
    : [];
  const selectedRung = plan && selectedVia ? (plan.rungs.find((rung) => rung.via === selectedVia) ?? null) : null;
  const selectedBusy = plan && selectedVia ? playbackRungBusy(plan, selectedVia) : false;
  const nextRung = plan && ticket ? nextPlaybackRung(plan, ticket.via) : null;

  return (
    <div className="ml-2 space-y-3">
      {planState.kind === 'idle' && (
        <Button variant="outline" size="sm" onClick={() => void loadPlan()} className="min-h-[36px]">
          <Play size={14} aria-hidden="true" />
          {t('backendPlayback.watch')}
        </Button>
      )}

      {planState.kind === 'loading' && (
        <p className="flex items-center gap-2 text-meta text-muted">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          {t('backendPlayback.loadingPlan')}
        </p>
      )}

      {planState.kind === 'error' && (
        <Alert tone="error">
          <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
          <span>{planState.text}</span>
        </Alert>
      )}

      {plan && (
        <div className="space-y-2">
          {plan.probe === null && <p className="text-meta text-muted">{t('backendPlayback.probeUnavailable')}</p>}
          <p className="text-meta text-muted">
            {t('backendPlayback.occupancy', {
              piped: plan.activeStreams.piped,
              transcodes: plan.activeStreams.transcodes
            })}
          </p>
          <ul className="space-y-1.5">
            {orderedRungs.map((rung) => {
              const busy = playbackRungBusy(plan, rung.via);
              const selected = selectedVia === rung.via;
              return (
                <li key={rung.via}>
                  <button
                    type="button"
                    disabled={!rung.available}
                    onClick={() => setSelectedVia(rung.via)}
                    aria-pressed={selected}
                    className={cn(
                      'flex w-full flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-left text-body transition-colors',
                      selected ? 'border-accent bg-accent-soft/40 text-ink' : 'border-line text-ink hover:bg-accent/5',
                      !rung.available && 'cursor-not-allowed opacity-60'
                    )}
                  >
                    <span className="min-w-0 flex-1">{rungLabel(rung.via)}</span>
                    {rung.recommended && <Badge tone="accent">{t('backendPlayback.recommended')}</Badge>}
                    {!rung.available && <Badge tone="neutral">{t('backendPlayback.unavailable')}</Badge>}
                    {rung.available && busy && <Badge tone="warning">{t('backendPlayback.busyRung')}</Badge>}
                  </button>
                </li>
              );
            })}
          </ul>
          {selectedBusy && (
            <Alert tone="warning">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('backendPlayback.busy')}</span>
            </Alert>
          )}
          <Button
            variant="solid"
            size="sm"
            disabled={!selectedRung || !selectedRung.available || selectedBusy || minting}
            onClick={() => selectedVia && void play(selectedVia)}
            className="min-h-[36px]"
          >
            {minting ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <Play size={14} aria-hidden="true" />
            )}
            {t('backendPlayback.play')}
          </Button>
          {mintErrorText && ticket === null && (
            <Alert tone="error">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{mintErrorText}</span>
            </Alert>
          )}
        </div>
      )}

      <Dialog
        open={ticket !== null}
        onOpenChange={(open) => {
          if (!open) closePlayer();
        }}
      >
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{asset.fileName}</DialogTitle>
            {ticket && (
              <DialogDescription>{t('backendPlayback.playingVia', { rung: rungLabel(ticket.via) })}</DialogDescription>
            )}
          </DialogHeader>
          {ticket &&
            (asset.mediaType === 'audio' ? (
              <audio
                key={ticket.url}
                ref={(mediaEl) => {
                  mediaRef.current = mediaEl;
                }}
                src={ticket.url}
                controls
                autoPlay
                onLoadedMetadata={handleLoadedMetadata}
                onPause={reportProgress}
                onEnded={reportProgress}
                onError={() => setMediaFailed(true)}
                className="w-full"
              />
            ) : (
              <video
                key={ticket.url}
                ref={(mediaEl) => {
                  mediaRef.current = mediaEl;
                }}
                src={ticket.url}
                controls
                autoPlay
                onLoadedMetadata={handleLoadedMetadata}
                onPause={reportProgress}
                onEnded={reportProgress}
                onError={() => setMediaFailed(true)}
                className="max-h-[65vh] w-full rounded-lg bg-black"
              />
            ))}
          {ticket && mediaFailed && (
            <div className="space-y-2">
              <Alert tone="error">
                <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                <span>{t('backendPlayback.rungFailed')}</span>
              </Alert>
              {nextRung ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={minting}
                  onClick={() => void play(nextRung.via)}
                  className="min-h-[36px]"
                >
                  {minting ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <ArrowUp size={14} aria-hidden="true" />
                  )}
                  {t('backendPlayback.tryNextRung', { rung: rungLabel(nextRung.via) })}
                </Button>
              ) : (
                <p className="text-meta text-muted">{t('backendPlayback.noMoreRungs')}</p>
              )}
            </div>
          )}
          {ticket && mintErrorText && (
            <Alert tone="error">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{mintErrorText}</span>
            </Alert>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};
