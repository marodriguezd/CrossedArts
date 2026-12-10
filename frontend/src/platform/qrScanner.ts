// Puente de escaneo QR: mismo patrón inyectable que capacitorPlugins.ts /
// tauriInvoke.ts. Los componentes reciben un QrScannerBridge (por defecto, este)
// y los tests pueden inyectar un fake; aquí no hay política, solo cámara + jsQR.
// Sin plugins nativos nuevos: getUserMedia sirve igual en el WebView de Capacitor
// y en el navegador (Pages), que es lo que hace el mecanismo interoperable.
export interface QrScannerBridge {
  /** true si este entorno puede siquiera intentar abrir la cámara. */
  isSupported(): boolean;
  /** Abre la cámara sobre el <video> dado y decodifica en bucle; al primer QR
   * válido para jsQR se detiene solo y llama a onDecode con el texto crudo.
   * Resuelve con la función de parada (idempotente). Rechaza si la cámara no
   * arranca (permiso denegado, sin dispositivo): la UI lo traduce a un aviso. */
  start(video: HTMLVideoElement, onDecode: (text: string) => void): Promise<() => void>;
}

type JsQrDecode = (
  data: Uint8ClampedArray,
  width: number,
  height: number
) => { data: string } | null;

let decodePromise: Promise<JsQrDecode> | null = null;

function loadDecoder(): Promise<JsQrDecode> {
  if (!decodePromise) {
    decodePromise = import('jsqr').then((mod) => mod.default as JsQrDecode);
  }
  return decodePromise;
}

export const qrScanner: QrScannerBridge = {
  isSupported(): boolean {
    return (
      typeof document !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    );
  },

  async start(video, onDecode) {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false
    });
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    try {
      await video.play();
    } catch {
      // Algunos WebView resuelven play() tarde; el bucle espera a readyState igualmente.
    }
    const decode = await loadDecoder();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    let stopped = false;
    let frame = 0;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(frame);
      for (const track of stream.getTracks()) track.stop();
      video.srcObject = null;
    };
    const tick = (): void => {
      if (stopped) return;
      if (context && video.readyState >= 2 && video.videoWidth > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const result = decode(image.data, image.width, image.height);
        if (result && result.data) {
          const text = result.data;
          stop();
          onDecode(text);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return stop;
  }
};
