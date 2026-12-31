import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, FileUp, Inbox, ListChecks, Loader2, Send, Trash2 } from 'lucide-react';
import {
  isBackendDeviceManagementLocalOnly,
  isBackendDeviceRejection,
  type BackendClient,
  type BackendInboxAcceptResult,
  type BackendInboxItem,
  type BackendScanSummary
} from '../platform/backend.ts';
import {
  flushWriteQueue,
  lastWriteFlush,
  loadWriteQueueStatus,
  writeQueueStore,
  type WriteFlushResult,
  type WriteQueueStatus,
  type WriteQueueStore
} from '../platform/writeQueue.ts';
import { errorMessage } from '../platform/adapterShared.ts';
import { formatLocalDateTime } from '../services/localDate.ts';
import { formatBytes } from '../services/storageGuards.ts';
import { useLanguage } from '../hooks/useLanguage.ts';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, cn } from '../components/ui/index.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';
import { ConfirmDialog } from '../components/common/ConfirmDialog.tsx';

const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

export interface InboxSectionProps {
  /** The linked backend client (the section only renders while a
   * backend is linked: sending, reviewing and the queue all speak to
   * the host). */
  client: BackendClient;
  /** The write-queue store (stories/tests); `undefined` uses the
   * default queue. */
  writeQueueStore?: WriteQueueStore;
}

/** The four counts of the accepting pass, with the same labels as
 * the import history: an accepted upload IS an import. */
const AcceptCounts: React.FC<{ summary: BackendScanSummary }> = ({ summary }) => {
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

const itemKey = (item: BackendInboxItem): string => `${item.device}/${item.file}`;

const fileStem = (name: string): string => name.replace(/\.[^.]+$/, '').trim() || name;

/** «Bandeja de entrada» (V6b): the three faces of the host inbox in
 * the import section. Sending puts files in the host's tray with
 * this device's token (they wait for review; uploads are NOT
 * queued — the verdict is now or an honest error). The write queue
 * shows the progress marks that could not reach the host and merges
 * them when the link is back. Reviewing is the host's own work: the
 * backend only answers it on loopback, and a 403 here says exactly
 * that instead of offering controls that would fail. */
export const InboxSection: React.FC<InboxSectionProps> = ({ client, writeQueueStore: queueStoreProp }) => {
  const { t } = useLanguage();
  const queueStore = queueStoreProp ?? writeQueueStore;

  const describeError = useCallback(
    (err: unknown): string =>
      isBackendDeviceRejection(err) ? t('backendImport.deviceRejected') : errorMessage(err, t('settings.errUnknown')),
    [t]
  );

  // -- Sending -------------------------------------------------------------
  const [sendFiles, setSendFiles] = useState<File[]>([]);
  const [sendDragActive, setSendDragActive] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const sendInputRef = useRef<HTMLInputElement>(null);

  // -- The write queue -------------------------------------------------------
  const [queueStatus, setQueueStatus] = useState<WriteQueueStatus | null>(null);
  const [flushResult, setFlushResult] = useState<WriteFlushResult | null>(() => lastWriteFlush());

  const refreshQueue = useCallback(async () => {
    setQueueStatus(await loadWriteQueueStatus(queueStore));
    setFlushResult(lastWriteFlush());
  }, [queueStore]);

  useEffect(() => {
    // Opening the section with a live link is a flush trigger: what
    // waited merges now, then the state below tells the truth.
    let cancelled = false;
    void (async () => {
      try {
        await flushWriteQueue(client, queueStore);
      } catch {
        // Still unreachable: the queue keeps waiting, the count says so.
      }
      if (!cancelled) await refreshQueue();
    })();
    return () => {
      cancelled = true;
    };
  }, [client, queueStore, refreshQueue]);

  // -- Reviewing -------------------------------------------------------------
  const [items, setItems] = useState<BackendInboxItem[]>([]);
  const [inboxLoading, setInboxLoading] = useState(true);
  const [inboxLocalOnly, setInboxLocalOnly] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [folders, setFolders] = useState<Record<string, string>>({});
  const [acceptingKey, setAcceptingKey] = useState<string | null>(null);
  const [acceptFeedback, setAcceptFeedback] = useState<
    { type: 'success'; text: string; result: BackendInboxAcceptResult } | { type: 'error'; text: string } | null
  >(null);
  const [discardTarget, setDiscardTarget] = useState<BackendInboxItem | null>(null);
  const [discardError, setDiscardError] = useState<string | null>(null);

  const loadInbox = useCallback(async () => {
    setInboxLoading(true);
    setInboxError(null);
    try {
      const pending = await client.listInbox();
      setItems(pending);
      setInboxLocalOnly(false);
      setFolders((current) => {
        const next = { ...current };
        for (const item of pending) {
          if (next[itemKey(item)] === undefined) next[itemKey(item)] = fileStem(item.file);
        }
        return next;
      });
    } catch (err) {
      if (isBackendDeviceManagementLocalOnly(err)) {
        setInboxLocalOnly(true);
        setItems([]);
      } else {
        setInboxError(describeError(err));
      }
    } finally {
      setInboxLoading(false);
    }
  }, [client, describeError]);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const handleSend = async (): Promise<void> => {
    if (sending || sendFiles.length === 0) return;
    setSending(true);
    setSendFeedback(null);
    try {
      const result = await client.uploadToInbox(sendFiles);
      setSendFeedback({
        type: 'success',
        text: t('backendInbox.sendDone', { device: result.device, names: result.landed.join(', ') })
      });
      setSendFiles([]);
      if (sendInputRef.current) sendInputRef.current.value = '';
      void loadInbox();
    } catch (err) {
      setSendFeedback({
        type: 'error',
        text: t('backendInbox.sendError', { error: describeError(err) })
      });
    } finally {
      setSending(false);
    }
  };

  const handleAccept = async (item: BackendInboxItem): Promise<void> => {
    const key = itemKey(item);
    const folder = (folders[key] ?? '').trim();
    if (acceptingKey || !folder) return;
    setAcceptingKey(key);
    setAcceptFeedback(null);
    try {
      const result = await client.acceptInboxItem(item.device, item.file, folder);
      setAcceptFeedback({
        type: 'success',
        text: t('backendInbox.acceptDone', { folder: result.folder, name: result.landedAs }),
        result
      });
      await loadInbox();
    } catch (err) {
      setAcceptFeedback({
        type: 'error',
        text: t('backendInbox.acceptError', { error: describeError(err) })
      });
    } finally {
      setAcceptingKey(null);
    }
  };

  const handleDiscard = async (): Promise<void> => {
    if (!discardTarget) return;
    const target = discardTarget;
    setDiscardTarget(null);
    setDiscardError(null);
    try {
      await client.discardInboxItem(target.device, target.file);
      await loadInbox();
    } catch (err) {
      setDiscardError(t('backendInbox.discardError', { error: describeError(err) }));
    }
  };

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t('backendInbox.sendTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-body text-muted">{t('backendInbox.sendDesc')}</p>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setSendDragActive(true);
            }}
            onDragLeave={() => setSendDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setSendDragActive(false);
              setSendFiles(Array.from(e.dataTransfer.files));
              setSendFeedback(null);
            }}
            className={cn(
              'rounded-xl border border-dashed px-4 py-6 text-center transition-colors',
              sendDragActive ? 'border-accent bg-accent/5' : 'border-line-strong bg-canvas'
            )}
          >
            <input
              ref={sendInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                setSendFiles(Array.from(e.target.files ?? []));
                setSendFeedback(null);
              }}
            />
            <Button variant="outline" onClick={() => sendInputRef.current?.click()} className="min-h-[44px]">
              <FileUp size={15} aria-hidden="true" />
              {t('backendImport.chooseFiles')}
            </Button>
            <p className="mt-2 text-meta text-muted">{t('backendImport.dropHint')}</p>
            {sendFiles.length > 0 && (
              <p className="mt-3 text-body text-ink">{t('backendImport.selectedCount', { count: sendFiles.length })}</p>
            )}
          </div>
          <Button
            variant="solid"
            onClick={() => void handleSend()}
            disabled={sending || sendFiles.length === 0}
            className="min-h-[44px]"
          >
            {sending ? (
              <Loader2 size={15} className="animate-spin" aria-hidden="true" />
            ) : (
              <Send size={15} aria-hidden="true" />
            )}
            {sending ? t('backendInbox.sending') : t('backendInbox.sendButton')}
          </Button>
          {sendFeedback && (
            <Alert tone={sendFeedback.type}>
              {sendFeedback.type === 'success' ? (
                <Check size={14} className="shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              )}
              <span>{sendFeedback.text}</span>
            </Alert>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ListChecks size={16} aria-hidden="true" />
            {t('backendInbox.queueTitle')}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-body text-muted">{t('backendInbox.queueDesc')}</p>
          {queueStatus === null ? (
            <p className="flex items-center gap-2 text-meta text-muted">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              {t('backendDuplicate.loading')}
            </p>
          ) : queueStatus.pending > 0 ? (
            <p className="text-body text-ink">{t('backendInbox.queuePending', { count: queueStatus.pending })}</p>
          ) : (
            <p className="text-body text-muted">{t('backendInbox.queueEmpty')}</p>
          )}
          {flushResult && flushResult.sent > 0 && (
            <p className="text-meta text-muted">
              {t('backendInbox.queueLastFlush', {
                applied: flushResult.applied,
                superseded: flushResult.superseded,
                unknown: flushResult.unknownAsset,
                rejected: flushResult.rejected
              })}
            </p>
          )}
          {queueStatus && queueStatus.dropped > 0 && (
            <p className="text-meta text-muted">{t('backendInbox.queueDropped', { count: queueStatus.dropped })}</p>
          )}
          {queueStatus && !queueStatus.persistent && (
            <p className="text-meta text-muted">{t('backendInbox.queueNotPersistent')}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Inbox size={16} aria-hidden="true" />
            {t('backendInbox.reviewTitle')}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-body text-muted">{t('backendInbox.reviewDesc')}</p>

          {inboxLoading ? (
            <p className="flex items-center gap-2 text-meta text-muted">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              {t('backendDuplicate.loading')}
            </p>
          ) : inboxLocalOnly ? (
            <Alert tone="info">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('backendInbox.reviewLocalOnly')}</span>
            </Alert>
          ) : inboxError ? (
            <Alert tone="error">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('backendInbox.reviewLoadError', { error: inboxError })}</span>
            </Alert>
          ) : items.length === 0 ? (
            <p className="text-body text-muted">{t('backendInbox.reviewEmpty')}</p>
          ) : (
            <ul className="space-y-3">
              {items.map((item) => {
                const key = itemKey(item);
                const folder = folders[key] ?? '';
                return (
                  <li key={key} className="space-y-2 rounded-xl border border-line bg-canvas px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="accent">{item.device}</Badge>
                      <span className="min-w-0 flex-1 font-mono text-body break-all text-ink">{item.file}</span>
                    </div>
                    <p className="text-meta text-muted">
                      {formatBytes(item.size)} · {formatLocalDateTime(item.uploadedAt)}
                    </p>
                    <div className="flex flex-wrap items-end gap-2">
                      <Label htmlFor={`inbox-folder-${key}`} className="min-w-48 flex-1">
                        <span className="type-micro">{t('backendImport.folderLabel')}</span>
                        <Input
                          id={`inbox-folder-${key}`}
                          value={folder}
                          onChange={(e) => setFolders((current) => ({ ...current, [key]: e.target.value }))}
                          autoComplete="off"
                          aria-label={t('backendImport.folderLabel')}
                          className={cn(FIELD_CLS, 'mt-1')}
                        />
                      </Label>
                      <Button
                        variant="solid"
                        size="sm"
                        onClick={() => void handleAccept(item)}
                        disabled={acceptingKey !== null || !folder.trim()}
                        className="min-h-[36px]"
                      >
                        {acceptingKey === key ? (
                          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Check size={14} aria-hidden="true" />
                        )}
                        {acceptingKey === key ? t('backendInbox.accepting') : t('backendInbox.acceptButton')}
                      </Button>
                      <Button
                        variant="quiet"
                        size="sm"
                        onClick={() => setDiscardTarget(item)}
                        disabled={acceptingKey !== null}
                        className="min-h-[36px]"
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        {t('backendInbox.discardButton')}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {acceptFeedback && (
            <div className="space-y-2">
              <Alert tone={acceptFeedback.type}>
                {acceptFeedback.type === 'success' ? (
                  <Check size={14} className="shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span>{acceptFeedback.text}</span>
              </Alert>
              {acceptFeedback.type === 'success' && acceptFeedback.result.scan && (
                <AcceptCounts summary={acceptFeedback.result.scan} />
              )}
              {acceptFeedback.type === 'success' && acceptFeedback.result.scanError && (
                <Alert tone="warning">
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                  <span>{t('backendImport.importScanError', { error: acceptFeedback.result.scanError })}</span>
                </Alert>
              )}
            </div>
          )}
          {discardError && (
            <Alert tone="error">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{discardError}</span>
            </Alert>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        isOpen={discardTarget !== null}
        title={t('backendInbox.discardTitle')}
        consequence={
          discardTarget
            ? t('backendInbox.discardConsequence', { file: discardTarget.file, device: discardTarget.device })
            : ''
        }
        confirmLabel={t('backendInbox.discardButton')}
        cancelLabel={t('backendDuplicate.cancel')}
        tone="danger"
        onCancel={() => setDiscardTarget(null)}
        onConfirm={() => void handleDiscard()}
      />
    </>
  );
};
