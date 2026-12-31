import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Download, Eye, Loader2, Trash2 } from 'lucide-react';
import { getConfiguredBackendClient, isBackendDeviceRejection, type BackendClient } from '../platform/backend.ts';
import {
  deleteDuplicateCopy,
  DuplicatePackageError,
  loadDuplicateCopy,
  refreshDuplicateCopy,
  type DuplicateCopy,
  type DuplicateStore
} from '../platform/duplicate.ts';
import { errorMessage } from '../platform/adapterShared.ts';
import { formatLocalDateTime } from '../services/localDate.ts';
import { formatBytes } from '../services/storageGuards.ts';
import { useLanguage } from '../hooks/useLanguage.ts';
import { Alert, Button, Card, CardContent, CardHeader, CardTitle } from '../components/ui/index.tsx';
import { ConfirmDialog } from '../components/common/ConfirmDialog.tsx';

export interface DuplicateSectionProps {
  /** The linked backend client; `undefined` resolves the configured
   * one, `null` means unlinked: downloads are off, but a copy already
   * on this device stays browsable (that is what it is for). */
  client?: BackendClient | null;
  /** Opens the read-only browse view of the copy. */
  onBrowse?: () => void;
  /** Injectable copy store (stories/tests); undefined = default. */
  store?: DuplicateStore;
}

/** The manifest counts of the copy, one labelled stat each — the same
 * shape as the scan counts above: what the copy holds, at a glance. */
const CopyCounts: React.FC<{ copy: DuplicateCopy }> = ({ copy }) => {
  const { t } = useLanguage();
  const counts = copy.manifest.counts;
  const stats: { label: string; value: number }[] = [
    { label: t('backendDuplicate.countResources'), value: counts.resources },
    { label: t('backendDuplicate.countAssets'), value: counts.assets },
    { label: t('backendDuplicate.countCovers'), value: counts.covers },
    { label: t('backendDuplicate.countSubtitles'), value: counts.subtitles },
    { label: t('backendDuplicate.countProgress'), value: counts.progress }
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

/** «Copia ligera» (V4b): the light duplicate's home inside the import
 * section — download/update from the host, the saved copy's state,
 * delete, and the door to the read-only browse view. A failed
 * download never touches the copy already saved: the module parses
 * the whole package before anything is stored, and this block says
 * so when it happens. */
export const DuplicateSection: React.FC<DuplicateSectionProps> = ({ client: clientProp, onBrowse, store }) => {
  const { t } = useLanguage();
  const [client] = useState<BackendClient | null>(() =>
    clientProp !== undefined ? clientProp : getConfiguredBackendClient()
  );
  const [copy, setCopy] = useState<DuplicateCopy | null>(null);
  const [storedError, setStoredError] = useState<DuplicatePackageError | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { copy: loaded, error } = await loadDuplicateCopy(store);
      setCopy(loaded);
      setStoredError(error);
    } finally {
      setLoading(false);
    }
  }, [store]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDownload = async (): Promise<void> => {
    if (!client || downloading) return;
    setDownloading(true);
    setFeedback(null);
    try {
      const fresh = await refreshDuplicateCopy(client, store);
      setCopy(fresh);
      setStoredError(null);
      setFeedback({ type: 'success', text: t('backendDuplicate.downloadDone') });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof DuplicatePackageError
            ? err.unsupportedVersion !== null
              ? t('backendDuplicate.errorUnsupported', { version: err.unsupportedVersion })
              : t('backendDuplicate.errorInvalid')
            : isBackendDeviceRejection(err)
              ? t('backendImport.deviceRejected')
              : t('backendDuplicate.errorDownload', { error: errorMessage(err, t('settings.errUnknown')) })
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    setConfirmDelete(false);
    await deleteDuplicateCopy(store);
    setCopy(null);
    setStoredError(null);
    setFeedback(null);
  };

  // Nothing to offer: no link to download from and no copy to browse.
  // (The unconfigured card of the import view already explains the link.)
  if (!loading && client === null && !copy && !storedError) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('backendDuplicate.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-body text-muted">{t('backendDuplicate.desc')}</p>

        {loading ? (
          <p className="flex items-center gap-2 text-meta text-muted">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            {t('backendDuplicate.loading')}
          </p>
        ) : storedError ? (
          <Alert tone="error">
            <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
            <span>{t('backendDuplicate.errorStored')}</span>
          </Alert>
        ) : copy ? (
          <div className="space-y-2">
            <p className="text-meta text-muted">
              {t('backendDuplicate.metaLine', {
                date: formatLocalDateTime(copy.savedAt),
                size: formatBytes(copy.byteSize)
              })}
            </p>
            <p className="text-meta text-muted">
              {t('backendDuplicate.generatedLine', { date: formatLocalDateTime(copy.manifest.generatedAt) })}
            </p>
            <CopyCounts copy={copy} />
            {!copy.persistent && <p className="text-meta text-muted">{t('backendDuplicate.notPersistent')}</p>}
          </div>
        ) : (
          <p className="text-body text-muted">{t('backendDuplicate.noCopy')}</p>
        )}

        {client === null && copy && <p className="text-meta text-muted">{t('backendDuplicate.needLink')}</p>}

        <div className="flex flex-wrap items-center gap-2">
          {client !== null && (
            <Button
              variant="solid"
              onClick={() => void handleDownload()}
              disabled={downloading || loading}
              className="min-h-[44px]"
            >
              {downloading ? (
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              ) : (
                <Download size={15} aria-hidden="true" />
              )}
              {downloading
                ? t('backendDuplicate.downloading')
                : copy
                  ? t('backendDuplicate.update')
                  : t('backendDuplicate.download')}
            </Button>
          )}
          {copy && onBrowse && (
            <Button variant="outline" onClick={onBrowse} className="min-h-[44px]">
              <Eye size={15} aria-hidden="true" />
              {t('backendDuplicate.browse')}
            </Button>
          )}
          {(copy || storedError) && (
            <Button
              variant="quiet"
              onClick={() => setConfirmDelete(true)}
              disabled={downloading}
              className="min-h-[44px]"
            >
              <Trash2 size={15} aria-hidden="true" />
              {t('backendDuplicate.delete')}
            </Button>
          )}
        </div>

        {feedback && (
          <Alert tone={feedback.type}>
            {feedback.type === 'success' ? (
              <Check size={14} className="shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </Alert>
        )}
      </CardContent>

      <ConfirmDialog
        isOpen={confirmDelete}
        title={t('backendDuplicate.deleteTitle')}
        consequence={t('backendDuplicate.deleteConsequence')}
        confirmLabel={t('backendDuplicate.delete')}
        cancelLabel={t('backendDuplicate.cancel')}
        tone="danger"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void handleDelete()}
      />
    </Card>
  );
};
