import { useCallback, useEffect, useRef, useState } from 'react';
import { platformUpdater } from '../platform/index.ts';
import {
  createAppUpdater,
  type AppUpdateState,
  type AppUpdater
} from '../services/appUpdate.ts';

let sharedUpdater: AppUpdater | null = null;
let autoCheckStarted = false;

/**
 * La máquina de actualizaciones compartida por el banner de App y la sección de
 * Ajustes: un solo chequeo y un solo estado para toda la ventana. Sin puente de
 * escritorio (web/Capacitor) la máquina nace en `unsupported` y todo es no-op.
 */
export function getSharedAppUpdater(): AppUpdater {
  if (!sharedUpdater) {
    sharedUpdater = createAppUpdater(platformUpdater);
  }
  return sharedUpdater;
}

export function useAppUpdate(updater: AppUpdater = getSharedAppUpdater()): {
  state: AppUpdateState;
  checkNow: () => void;
  install: () => void;
  restart: () => void;
} {
  const [state, setState] = useState<AppUpdateState>(() => updater.getState());
  const updaterRef = useRef(updater);
  updaterRef.current = updater;

  useEffect(() => updater.subscribe(setState), [updater]);

  // Chequeo silencioso al arrancar: una vez por proceso, lo dispare el primer
  // consumidor que monte (App). Si hay actualización, el estado la ofrece; si
  // no hay — o si falla — no se muestra nada.
  useEffect(() => {
    if (autoCheckStarted) return;
    autoCheckStarted = true;
    void updater.check({ silent: true });
  }, [updater]);

  const checkNow = useCallback(() => {
    void updaterRef.current.check();
  }, []);

  const install = useCallback(() => {
    void updaterRef.current.install();
  }, []);

  const restart = useCallback(() => {
    void updaterRef.current.restart();
  }, []);

  return { state, checkNow, install, restart };
}
