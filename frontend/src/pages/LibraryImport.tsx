import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  FileUp,
  FolderDown,
  Loader2,
  RefreshCw,
  ScanSearch
} from 'lucide-react';
import {
  getConfiguredBackendClient,
  isBackendDeviceRejection,
  type BackendClient,
  type BackendImportResult,
  type BackendLibraryStatus,
  type BackendScanPass,
  type BackendScanSummary
} from '../platform/backend.ts';
import { errorMessage } from '../platform/adapterShared.ts';
import type { DuplicateStore } from '../platform/duplicate.ts';
import type { WriteQueueStore } from '../platform/writeQueue.ts';
import { DuplicateSection } from './DuplicateSection.tsx';
import { InboxSection } from './InboxSection.tsx';
import { formatLocalClockTime } from '../services/localDate.ts';
import { useLanguage } from '../hooks/useLanguage.ts';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, cn } from '../components/ui/index.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';

const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

export interface LibraryImportProps {
  onBack: () => void;
  onOpenSettings: () => void;
  /** Opens the light duplicate's browse view (V4b). */
  onOpenDuplicate?: () => void;
  /** The linked backend client. `undefined` resolves the configured
   * one from storage; `null` forces the unconfigured state (stories). */
  client?: BackendClient | null;
  /** The duplicate copy store, forwarded to the copy block
   * (stories/tests); `undefined` uses the default store. */
  duplicateStore?: DuplicateStore;
  /** The write-queue store, forwarded to the inbox block (V6b,
   * stories/tests); `undefined` uses the default queue. */
  writeQueueStore?: WriteQueueStore;
}

/** The four counts of a pass, one labelled stat each: the duplicate
 * signal of the watched-folder gate is «already known», never hidden. */
const ScanCounts: React.FC<{ summary: BackendScanSummary }> = ({ summary }) => {
  const { t } = useLanguage();
  const stats: { label: string; value: number }[] = [
    { label: t('backendImport.colDiscovered'), value: summary.discovered },
    { label: t('backendImport.colCreated'), value: summary.created },
    { label: t('backendImport.colUpdated'), value: summary.updated },
    { label: t('backendImport.colKnown'), value: summary.alreadyKnown }
  ];
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1">
      {stats.map((stat) => (
        <div key={stat.label} className="flex items-baseline gap-1.5">
          <dt className="text-meta text-muted">{stat.label}</dt>
          <dd className="text-body font-semibold text-ink">{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
};

const PassMessages: React.FC<{ label: string; messages: string[] }> = ({ label, messages }) => {
  if (messages.length === 0) return null;
  return (
    <details className="mt-2">
      <summary className="flex cursor-pointer items-center gap-1 text-meta font-medium text-muted hover:text-ink">
        <ChevronRight size={13} aria-hidden="true" />
        {label}
      </summary>
      <ul className="mt-1 space-y-0.5 pl-4">
        {messages.map((message, index) => (
          <li key={index} className="font-mono text-meta break-all text-muted">
            {message}
          </li>
        ))}
      </ul>
    </details>
  );
};

/** «Ver la magia» (V2b): the frontend's first window onto the host
 * backend. Shows the link state, the recent passes over the library
 * root with their origin and errors, a manual scan, and the loose-file
 * door (files land under `<root>/<folder>/` and the triggered pass
 * catalogues them). With no backend linked the view explains itself
 * and points at Settings — the backend is optional by design. */
export const LibraryImport: React.FC<LibraryImportProps> = ({
  onBack,
  onOpenSettings,
  onOpenDuplicate,
  client: clientProp,
  duplicateStore,
  writeQueueStore
}) => {
  const { t } = useLanguage();
  const [client] = useState<BackendClient | null>(() =>
    clientProp !== undefined ? clientProp : getConfiguredBackendClient()
  );

  const [status, setStatus] = useState<BackendLibraryStatus | null>(null);
  const [scans, setScans] = useState<BackendScanPass[]>([]);
  const [loading, setLoading] = useState(client !== null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<
    { type: 'success'; summary: BackendScanSummary } | { type: 'error'; text: string } | null
  >(null);

  const [files, setFiles] = useState<File[]>([]);
  const [folder, setFolder] = useState('');
  const [folderEdited, setFolderEdited] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<BackendImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /** A 401 naming this device's token is not a generic failure: the
   * host answered and rejected THIS device (V3). The copy says so and
   * points at the renewal path; nothing retries on its own. */
  const describeError = useCallback(
    (err: unknown): string =>
      isBackendDeviceRejection(err) ? t('backendImport.deviceRejected') : errorMessage(err, t('settings.errUnknown')),
    [t]
  );

  const reload = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [nextStatus, nextScans] = await Promise.all([client.getStatus(), client.getScans()]);
      setStatus(nextStatus);
      setScans(nextScans);
    } catch (err) {
      setLoadError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [client, describeError]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const suggestFolder = useCallback(
    (picked: File[]): string => {
      const word = t('backendImport.looseWord');
      const first = picked[0]?.name ?? '';
      const stem = first.replace(/\.[^.]+$/, '').trim();
      return stem ? `${word} · ${stem}` : word;
    },
    [t]
  );

  const pickFiles = useCallback(
    (picked: File[]) => {
      setFiles(picked);
      setImportResult(null);
      setImportError(null);
      if (!folderEdited) setFolder(suggestFolder(picked));
    },
    [folderEdited, suggestFolder]
  );

  const handleScanNow = async (): Promise<void> => {
    if (!client || scanning) return;
    setScanning(true);
    setScanFeedback(null);
    try {
      const summary = await client.scanNow();
      setScanFeedback({ type: 'success', summary });
      await reload();
    } catch (err) {
      setScanFeedback({
        type: 'error',
        text: isBackendDeviceRejection(err)
          ? t('backendImport.deviceRejected')
          : t('backendImport.scanFailed', { error: errorMessage(err, t('settings.errUnknown')) })
      });
    } finally {
      setScanning(false);
    }
  };

  const handleImport = async (): Promise<void> => {
    if (!client || importing || files.length === 0 || !folder.trim()) return;
    setImporting(true);
    setImportResult(null);
    setImportError(null);
    try {
      const result = await client.importFiles(files, folder.trim());
      setImportResult(result);
      setFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await reload();
    } catch (err) {
      setImportError(describeError(err));
    } finally {
      setImporting(false);
    }
  };

  const originLabel = (origin: BackendScanPass['origin']): string =>
    origin === 'manual'
      ? t('backendImport.originManual')
      : origin === 'import'
        ? t('backendImport.originImport')
        : origin === 'watcher'
          ? t('backendImport.originWatcher')
          : t('backendImport.originUnknown');

  return (
    <div className="mx-auto max-w-4xl animate-fade-in space-y-6">
      <header className="space-y-3 border-b border-line pb-5">
        <Button variant="quiet" size="sm" onClick={onBack} className="min-h-[36px] -ml-2">
          <ArrowLeft size={15} aria-hidden="true" />
          {t('backendImport.back')}
        </Button>
        <div>
          <h1 className="type-display text-ink">{t('backendImport.title')}</h1>
          <p className="type-secondary mt-1">{t('backendImport.subtitle')}</p>
        </div>
      </header>

      {client === null ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>{t('backendImport.unconfiguredTitle')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-body text-muted">{t('backendImport.unconfiguredBody')}</p>
              <Button variant="solid" onClick={onOpenSettings} className="min-h-[44px]">
                {t('backendImport.openSettings')}
              </Button>
            </CardContent>
          </Card>
          {/* Unlinked means no downloads, but a copy already living
              on this device stays browsable: that is what it is for. */}
          <DuplicateSection client={null} onBrowse={onOpenDuplicate} store={duplicateStore} />
        </>
      ) : (
        <>
          {loadError && (
            <Alert tone="error">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('backendImport.loadError', { error: loadError })}</span>
            </Alert>
          )}

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <CardTitle>{t('backendImport.statusTitle')}</CardTitle>
              <div className="flex items-center gap-2">
                {status && (
                  <Badge tone={status.watching ? 'success' : 'neutral'}>
                    {status.watching ? t('backendImport.watching') : t('backendImport.notWatching')}
                  </Badge>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void reload()}
                  disabled={loading}
                  className="min-h-[36px]"
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  {t('backendImport.refresh')}
                </Button>
                <Button
                  variant="solid"
                  size="sm"
                  onClick={() => void handleScanNow()}
                  disabled={scanning || loading}
                  className="min-h-[36px]"
                >
                  {scanning ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <ScanSearch size={14} aria-hidden="true" />
                  )}
                  {scanning ? t('backendImport.scanning') : t('backendImport.scanNow')}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {loading && !status ? (
                <p className="flex items-center gap-2 text-meta text-muted">
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  {t('backend.statusChecking')}
                </p>
              ) : status ? (
                <>
                  <p className="text-meta text-muted">
                    {t('backend.rootLabel')}: <span className="font-mono break-all text-ink">{status.libraryRoot}</span>
                  </p>
                  {status.lastScanAt && (
                    <p className="text-meta text-muted">
                      {t('backendImport.lastScanAt', { time: formatLocalClockTime(status.lastScanAt) })}
                    </p>
                  )}
                  {status.lastError && (
                    <Alert tone="error">
                      <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                      <span className="font-mono break-all">{status.lastError}</span>
                    </Alert>
                  )}
                </>
              ) : null}
              {scanFeedback && (
                <div className="space-y-2">
                  <Alert tone={scanFeedback.type}>
                    {scanFeedback.type === 'success' ? (
                      <Check size={14} className="shrink-0" aria-hidden="true" />
                    ) : (
                      <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                    )}
                    <span>{scanFeedback.type === 'success' ? t('backendImport.scanDone') : scanFeedback.text}</span>
                  </Alert>
                  {scanFeedback.type === 'success' && <ScanCounts summary={scanFeedback.summary} />}
                </div>
              )}
            </CardContent>
          </Card>

          <DuplicateSection client={client} onBrowse={onOpenDuplicate} store={duplicateStore} />

          <InboxSection client={client} writeQueueStore={writeQueueStore} />

          <Card>
            <CardHeader>
              <CardTitle>{t('backendImport.looseTitle')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-body text-muted">{t('backendImport.looseDesc')}</p>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  pickFiles(Array.from(e.dataTransfer.files));
                }}
                className={cn(
                  'rounded-xl border border-dashed px-4 py-6 text-center transition-colors',
                  dragActive ? 'border-accent bg-accent/5' : 'border-line-strong bg-canvas'
                )}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    pickFiles(Array.from(e.target.files ?? []));
                  }}
                />
                <Button variant="outline" onClick={() => fileInputRef.current?.click()} className="min-h-[44px]">
                  <FileUp size={15} aria-hidden="true" />
                  {t('backendImport.chooseFiles')}
                </Button>
                <p className="mt-2 text-meta text-muted">{t('backendImport.dropHint')}</p>
                {files.length > 0 && (
                  <p className="mt-3 text-body text-ink">{t('backendImport.selectedCount', { count: files.length })}</p>
                )}
              </div>

              <Label htmlFor="backend-import-folder" className="block">
                <span className="type-micro">{t('backendImport.folderLabel')}</span>
                <Input
                  id="backend-import-folder"
                  value={folder}
                  onChange={(e) => {
                    setFolder(e.target.value);
                    setFolderEdited(true);
                  }}
                  autoComplete="off"
                  aria-label={t('backendImport.folderLabel')}
                  className={cn(FIELD_CLS, 'mt-1')}
                />
              </Label>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="solid"
                  onClick={() => void handleImport()}
                  disabled={importing || files.length === 0 || !folder.trim()}
                  className="min-h-[44px]"
                >
                  {importing ? (
                    <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <FolderDown size={15} aria-hidden="true" />
                  )}
                  {importing ? t('backendImport.importing') : t('backendImport.importButton')}
                </Button>
              </div>

              {importResult && (
                <div className="space-y-2">
                  <Alert tone="success">
                    <Check size={14} className="shrink-0" aria-hidden="true" />
                    <span>
                      {t('backendImport.importDone', {
                        folder: importResult.folder,
                        names: importResult.landed.join(', ')
                      })}
                    </span>
                  </Alert>
                  {importResult.scan && <ScanCounts summary={importResult.scan} />}
                  {importResult.scanError && (
                    <Alert tone="warning">
                      <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                      <span>{t('backendImport.importScanError', { error: importResult.scanError })}</span>
                    </Alert>
                  )}
                </div>
              )}
              {importError && (
                <Alert tone="error">
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                  <span>{t('backendImport.importError', { error: importError })}</span>
                </Alert>
              )}
            </CardContent>
          </Card>

          <section aria-labelledby="backend-import-history" className="space-y-4">
            <h2 id="backend-import-history" className="type-section text-ink">
              {t('backendImport.historyTitle')}
            </h2>
            {!loading && scans.length === 0 && !loadError && (
              <p className="text-body text-muted">{t('backendImport.noScansYet')}</p>
            )}
            <ul className="space-y-3">
              {scans.map((pass, index) => (
                <li key={`${pass.scannedAt}-${index}`}>
                  <Card>
                    <CardContent className="space-y-2 pt-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="accent">{originLabel(pass.origin)}</Badge>
                        <span className="text-meta text-muted">{formatLocalClockTime(pass.scannedAt)}</span>
                        {pass.error && <Badge tone="error">{t('backendImport.passFailed')}</Badge>}
                      </div>
                      {pass.scan ? (
                        <>
                          <ScanCounts summary={pass.scan} />
                          <PassMessages
                            label={t('backendImport.errorsLabel', { count: pass.scan.errors.length })}
                            messages={pass.scan.errors}
                          />
                          <PassMessages
                            label={t('backendImport.warningsLabel', { count: pass.scan.warnings.length })}
                            messages={pass.scan.warnings}
                          />
                        </>
                      ) : pass.error ? (
                        <p className="font-mono text-meta break-all text-error">{pass.error}</p>
                      ) : null}
                    </CardContent>
                  </Card>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
};
