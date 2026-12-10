import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ScanLine, X } from 'lucide-react';
import { parseHubPairingPayload, type HubPairingPayload } from '../../platform/hubQr.ts';
import { qrScanner, type QrScannerBridge } from '../../platform/qrScanner.ts';
import { Button, InlineStatus } from '../ui/index.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

export interface QrScannerProps {
  /** Called with the validated payload once a hub QR is decoded. */
  onPayload: (payload: HubPairingPayload) => void;
  /** Injectable camera bridge (tests); defaults to the getUserMedia + jsQR one. */
  scanner?: QrScannerBridge;
  disabled?: boolean;
}

type ScanState = 'idle' | 'scanning' | 'unsupported' | 'camera-error' | 'invalid-qr';

/** «Escanear QR» compartido por la pantalla de emparejamiento y por Ajustes en el
 * móvil: la misma app web corre en todas las superficies, así que el escaneo es
 * getUserMedia + jsQR sin plugins nativos. Sin cámara o sin permiso, el aviso lo
 * dice y la vía manual (dirección + código) sigue disponible justo al lado. */
export const QrScanner: React.FC<QrScannerProps> = ({
  onPayload,
  scanner = qrScanner,
  disabled = false,
}) => {
  const { t } = useLanguage();
  const [state, setState] = useState<ScanState>('idle');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const stopScanning = (): void => {
    stopRef.current?.();
    stopRef.current = null;
  };

  useEffect(() => {
    if (state !== 'scanning') return;
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    void scanner
      .start(video, (text) => {
        const payload = parseHubPairingPayload(text);
        if (!payload) {
          setState('invalid-qr');
          return;
        }
        setState('idle');
        onPayload(payload);
      })
      .then((stop) => {
        if (cancelled) {
          stop();
          return;
        }
        stopRef.current = stop;
      })
      .catch(() => {
        if (!cancelled) setState('camera-error');
      });
    return () => {
      cancelled = true;
      stopScanning();
    };
  }, [state, scanner, onPayload]);

  const handleOpen = (): void => {
    if (!scanner.isSupported()) {
      setState('unsupported');
      return;
    }
    setState('scanning');
  };

  const errorText =
    state === 'unsupported'
      ? t('hub.qr.unsupported')
      : state === 'camera-error'
        ? t('hub.qr.cameraError')
        : state === 'invalid-qr'
          ? t('hub.qr.invalid')
          : null;

  return (
    <div className="space-y-3">
      {state !== 'scanning' && (
        <Button
          variant="outline"
          type="button"
          onClick={handleOpen}
          disabled={disabled}
          className="min-h-[44px] w-full"
        >
          <ScanLine size={15} aria-hidden="true" /> {t('hub.qr.scanButton')}
        </Button>
      )}
      {state === 'scanning' && (
        <div className="space-y-2">
          <video
            ref={videoRef}
            muted
            playsInline
            aria-label={t('hub.qr.scanningHint')}
            className="aspect-square w-full rounded-lg border border-line bg-canvas object-cover"
          />
          <p className="text-meta text-muted" role="status" aria-live="polite">
            {t('hub.qr.scanningHint')}
          </p>
          <Button
            variant="outline"
            type="button"
            onClick={() => {
              stopScanning();
              setState('idle');
            }}
            className="min-h-[44px] w-full"
          >
            <X size={15} aria-hidden="true" /> {t('hub.qr.cancel')}
          </Button>
        </div>
      )}
      {errorText && (
        <InlineStatus tone="error">
          <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
          <span>{errorText}</span>
        </InlineStatus>
      )}
    </div>
  );
};
