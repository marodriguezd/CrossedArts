import React from 'react';
import { AlertTriangle, Check, Database, Download, Info, RotateCcw, Upload, Sparkles } from 'lucide-react';
import type { StorageReport } from '../../platform/platformAdapter.ts';
import { Badge, Button, Alert, SectionHeading } from '../ui/index.tsx';
import { Label } from '../ui/label.tsx';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group.tsx';
import { Switch } from '../ui/switch.tsx';
import { ConfirmDialog } from '../common/ConfirmDialog.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';
import type { MergeImportMode, MergePreview } from '../../services/mergeImport.ts';

/** Informe de almacenamiento y persistencia (tarjeta superior de la sección). */
export interface DatabaseStorageProps {
  storageReport: StorageReport;
  lastPersistedFormatted: string;
  storageEstimate: { usage?: number; quota?: number } | null;
  persistRequesting: boolean;
  onRequestPersistence: () => Promise<void>;
  persistFeedback: { type: 'success' | 'error'; text: string } | null;
}

/** Exportar e importar respaldos, paquetes de curso y sus avisos. */
export interface DatabaseBackupProps {
  onExportSqlite: () => void;
  onExportJson: () => Promise<void>;
  onImportBackup: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onImportPackage: (e: React.ChangeEvent<HTMLInputElement>) => void;
  packageFeedback: { type: 'success' | 'error'; text: string } | null;
  lastExported: string | null;
  dbFeedback: { type: 'success' | 'error' | 'warning'; text: string } | null;
  pendingImport: File | null;
  onClosePendingImport: () => void;
  onExecuteImport: () => Promise<void>;
}

/** Vista previa de fusión de un respaldo JSON y sus opciones. */
export interface DatabaseMergeProps {
  includeEmbeddings: boolean;
  onIncludeEmbeddingsChange: (value: boolean) => void;
  mergePreview: MergePreview | null;
  onMergeModeChange: (mode: MergeImportMode) => void;
  onMergeCopyConflictsChange: (value: boolean) => void;
  onCloseMergePreview: () => void;
  onExecuteMerge: () => void;
}

/** Fila de demo y reinicio limpio, con su diálogo de confirmación. */
export interface DatabaseResetProps {
  onOpenResetConfirm: () => void;
  /** false en un cliente hub emparejado: vaciar la base es solo del anfitrión. */
  canResetDatabase?: boolean;
  isResetConfirmOpen: boolean;
  onCloseResetConfirm: () => void;
  onExecuteResetClean: () => Promise<void>;
  onOpenDemoSelector?: () => void;
}

/** Las props llegan agrupadas por dominio (decisión D6 de la escoba): SettingsView
 * construye cada grupo una vez y la sección los abre a los nombres de siempre. */
export interface DatabaseSectionProps {
  storage: DatabaseStorageProps;
  backup: DatabaseBackupProps;
  merge: DatabaseMergeProps;
  reset: DatabaseResetProps;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const DatabaseSection: React.FC<DatabaseSectionProps> = ({ storage, backup, merge, reset }) => {
  const {
    storageReport,
    lastPersistedFormatted,
    storageEstimate,
    persistRequesting,
    onRequestPersistence,
    persistFeedback
  } = storage;
  const {
    onExportSqlite,
    onExportJson,
    onImportBackup,
    onImportPackage,
    packageFeedback,
    lastExported,
    dbFeedback,
    pendingImport,
    onClosePendingImport,
    onExecuteImport
  } = backup;
  const {
    includeEmbeddings,
    onIncludeEmbeddingsChange,
    mergePreview,
    onMergeModeChange,
    onMergeCopyConflictsChange,
    onCloseMergePreview,
    onExecuteMerge
  } = merge;
  const {
    onOpenResetConfirm,
    canResetDatabase = true,
    isResetConfirmOpen,
    onCloseResetConfirm,
    onExecuteResetClean,
    onOpenDemoSelector
  } = reset;
  const { t } = useLanguage();

  return (
    <>
      <section aria-labelledby="settings-storage" className="space-y-4">
        <SectionHeading id="settings-storage" title={t('settings.db.title')} description={t('settings.db.desc')} />

        <div className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-item text-ink">
              <Database size={17} className="text-accent" aria-hidden="true" />
              {t('settings.db.localDb')}
            </span>
            <Badge
              tone={
                storageReport.state === 'ready' || storageReport.state === 'persisted'
                  ? 'success'
                  : storageReport.state === 'persisting'
                    ? 'info'
                    : 'error'
              }
            >
              {t('settings.db.state.label', {
                state: t(`settings.db.state.${storageReport.state}`)
              })}
            </Badge>
          </div>

          {/* Real storage metrics */}
          <dl className="grid grid-cols-1 gap-3 rounded-lg border border-line bg-canvas p-3 text-meta sm:grid-cols-3">
            <div>
              <dt className="text-faint">{t('settings.db.dbSize')}</dt>
              <dd className="font-mono text-ink">
                {storageReport.databaseSizeBytes
                  ? `${(storageReport.databaseSizeBytes / 1024).toFixed(1)} KB`
                  : t('settings.db.unknown')}
              </dd>
            </div>
            <div>
              <dt className="text-faint">IndexedDB</dt>
              <dd className="font-mono text-ink">
                {storageReport.hasIndexedDB ? t('settings.db.available') : t('settings.db.notSupported')}
              </dd>
            </div>
            <div>
              <dt className="text-faint">{t('settings.db.lastPersisted')}</dt>
              <dd className="font-mono text-ink">{lastPersistedFormatted}</dd>
            </div>
          </dl>

          {/* Protección del almacenamiento */}
          <div className="space-y-2 rounded-lg border border-line bg-canvas p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="type-micro">{t('settings.storageTitle')}</span>
              <Badge tone={storageReport.isPersistentGranted ? 'success' : 'warning'}>
                {storageReport.isPersistentGranted ? t('settings.storageProtected') : t('settings.storageNotProtected')}
              </Badge>
            </div>
            <p className="text-meta text-muted">{t('settings.storageBody')}</p>
            <p className="text-meta font-mono text-ink">
              {storageEstimate && (storageEstimate.quota ?? 0) > 0
                ? t('settings.storageUsage', {
                    used: formatBytes(storageEstimate.usage ?? 0),
                    quota: formatBytes(storageEstimate.quota)
                  })
                : t('settings.storageUsageUnknown')}
            </p>
            {!storageReport.isPersistentGranted && (
              <Button
                variant="outline"
                onClick={() => void onRequestPersistence()}
                disabled={persistRequesting}
                className="min-h-[44px]"
              >
                <Database size={15} aria-hidden="true" />
                {persistRequesting ? t('settings.storageRequesting') : t('settings.storageProtect')}
              </Button>
            )}
            {persistFeedback && (
              <Alert tone={persistFeedback.type === 'success' ? 'success' : 'error'}>
                {persistFeedback.type === 'success' ? (
                  <Check size={14} className="shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span>{persistFeedback.text}</span>
              </Alert>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Button variant="outline" onClick={onExportSqlite} className="min-h-[44px]">
              <Download size={15} aria-hidden="true" /> {t('settings.db.exportSqlite')}
            </Button>
            <Button variant="outline" onClick={() => void onExportJson()} className="min-h-[44px]">
              <Download size={15} aria-hidden="true" /> {t('settings.db.exportJson')}
            </Button>
            <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-secondary font-medium text-ink transition-colors hover:bg-accent-soft/60">
              <Upload size={15} aria-hidden="true" /> {t('settings.db.importBackup')}
              <input type="file" accept=".sqlite,.db,.json" onChange={onImportBackup} className="hidden" />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <Switch
              id="merge-include-embeddings"
              checked={includeEmbeddings}
              onCheckedChange={onIncludeEmbeddingsChange}
            />
            <Label
              htmlFor="merge-include-embeddings"
              className="cursor-pointer text-meta font-normal leading-normal text-muted"
            >
              {t('merge.includeEmbeddings')}
            </Label>
          </div>

          {mergePreview && (
            <div className="space-y-3 rounded-lg border border-line bg-canvas p-3">
              <p className="type-micro">{t('merge.previewTitle')}</p>
              <p className="font-mono text-meta text-ink">{mergePreview.fileName}</p>
              <p className="text-meta text-muted">
                {t('merge.summary', {
                  created: mergePreview.totalNew,
                  skipped: mergePreview.totalIdentical,
                  conflicts: mergePreview.totalConflicts
                })}
              </p>
              <ul className="space-y-1 text-meta text-muted">
                {mergePreview.tables.map((row) => (
                  <li key={row.table} className="flex flex-wrap gap-x-3">
                    <span className="font-mono text-ink">{row.table}</span>
                    <span>{t('merge.newItems', { n: row.toCreate })}</span>
                    <span>{t('merge.identicalItems', { n: row.identical })}</span>
                    {row.conflicts > 0 && <span>{t('merge.conflictItems', { n: row.conflicts })}</span>}
                    {row.orphans > 0 && <span>{t('merge.orphanItems', { n: row.orphans })}</span>}
                    {row.updated > 0 && <span>{t('merge.updatedItems', { n: row.updated })}</span>}
                    {row.copies > 0 && <span>{t('merge.copyItems', { n: row.copies })}</span>}
                  </li>
                ))}
              </ul>
              {mergePreview.totalConflicts > 0 && <p className="text-meta text-muted">{t('merge.conflictNote')}</p>}
              {mergePreview.mode === 'replace' && mergePreview.replaceClearsTables.length > 0 && (
                <p className="text-meta text-muted" role="alert">
                  {t('merge.replaceClearsTables', { tables: mergePreview.replaceClearsTables.join(', ') })}
                </p>
              )}
              <p className="text-meta text-muted">{t('merge.autoBackupNote')}</p>
              <div className="space-y-2">
                <p className="type-micro" id="merge-mode-label">
                  {t('merge.modeLabel')}
                </p>
                <RadioGroup
                  value={mergePreview.mode}
                  onValueChange={(value) => onMergeModeChange(value as MergeImportMode)}
                  aria-labelledby="merge-mode-label"
                  className="gap-2"
                >
                  {(
                    [
                      { mode: 'add-only', label: t('merge.modeAddOnly'), desc: t('merge.modeAddOnlyDesc') },
                      { mode: 'merge', label: t('merge.modeMerge'), desc: t('merge.modeMergeDesc') },
                      { mode: 'replace', label: t('merge.modeReplace'), desc: t('merge.modeReplaceDesc') }
                    ] as const
                  ).map((option) => (
                    <div key={option.mode} className="flex items-start gap-2">
                      <RadioGroupItem id={`merge-mode-${option.mode}`} value={option.mode} className="mt-0.5" />
                      <Label
                        htmlFor={`merge-mode-${option.mode}`}
                        className="block cursor-pointer text-meta font-normal leading-normal text-muted"
                      >
                        <span className="block font-medium text-ink">{option.label}</span>
                        <span className="block">{option.desc}</span>
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="merge-copy-conflicts"
                  checked={mergePreview.copyConflicts}
                  disabled={mergePreview.mode !== 'merge'}
                  onCheckedChange={onMergeCopyConflictsChange}
                />
                <Label
                  htmlFor="merge-copy-conflicts"
                  className="cursor-pointer text-meta font-normal leading-normal text-muted"
                >
                  {t('merge.copyConflicts')}
                </Label>
              </div>
              {mergePreview.totalNew === 0 && mergePreview.totalUpdated === 0 && mergePreview.totalCopies === 0 && (
                <p className="text-meta text-muted">{t('merge.empty')}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="solid"
                  onClick={onExecuteMerge}
                  className="min-h-[44px]"
                  disabled={
                    mergePreview.totalNew === 0 &&
                    mergePreview.totalUpdated === 0 &&
                    mergePreview.totalCopies === 0 &&
                    mergePreview.mode !== 'replace'
                  }
                >
                  {mergePreview.mode === 'replace' ? t('merge.modeReplace') : t('merge.confirm')}
                </Button>
                <Button variant="outline" onClick={onCloseMergePreview} className="min-h-[44px]">
                  {t('merge.cancel')}
                </Button>
              </div>
            </div>
          )}

          {/* Course packages */}
          <div className="rounded-lg border border-line bg-canvas p-3">
            <p className="type-micro mb-2">{t('settings.db.packageTitle')}</p>
            <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-secondary font-medium text-ink transition-colors hover:bg-accent-soft/60">
              <Upload size={15} aria-hidden="true" /> {t('settings.db.importPackage')}
              <input type="file" accept=".json" onChange={onImportPackage} className="hidden" />
            </label>
            <p className="type-meta mt-2 text-muted">{t('settings.db.packageBody')}</p>
            {packageFeedback && (
              <Alert tone={packageFeedback.type === 'success' ? 'success' : 'error'}>
                {packageFeedback.type === 'success' ? (
                  <Check size={14} className="shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span>{packageFeedback.text}</span>
              </Alert>
            )}
          </div>

          {lastExported && (
            <p className="flex items-center gap-1 text-meta text-success">
              <Check size={13} aria-hidden="true" /> {t('settings.db.lastExported')}{' '}
              <span className="font-mono text-muted">{lastExported}</span>
            </p>
          )}

          {dbFeedback && (
            <Alert tone={dbFeedback.type}>
              {dbFeedback.type === 'success' ? (
                <Check size={14} className="shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              )}
              <span>{dbFeedback.text}</span>
            </Alert>
          )}

          {/* Informational note */}
          <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas p-3 text-meta text-muted">
            <Info size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            <span>
              <strong className="text-ink">{t('settings.backupLimitsTitle')}</strong> {t('settings.backupLimitsBody')}
            </span>
          </div>

          {(onOpenDemoSelector || canResetDatabase) && (
            <div className="border-t border-line pt-3 flex flex-wrap items-center justify-between gap-3">
              {onOpenDemoSelector && (
                <button
                  type="button"
                  onClick={onOpenDemoSelector}
                  className="flex min-h-[44px] items-center gap-2 px-1 text-meta font-medium text-accent hover:opacity-80 transition-opacity"
                >
                  <Sparkles size={14} aria-hidden="true" /> {t('settings.demoSelectorButton')}
                </button>
              )}
              {canResetDatabase && (
                <button
                  type="button"
                  onClick={onOpenResetConfirm}
                  className="flex min-h-[44px] items-center gap-2 px-1 text-meta font-medium text-error hover:opacity-80 transition-opacity"
                >
                  <RotateCcw size={13} aria-hidden="true" /> {t('settings.cleanDatabaseButton')}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Confirmation dialogs */}
      <ConfirmDialog
        isOpen={!!pendingImport}
        title={t('settings.db.restoreTitle')}
        consequence={t('settings.db.restoreConsequence', { file: pendingImport?.name || '' })}
        confirmLabel={t('settings.db.restoreConfirm')}
        onCancel={onClosePendingImport}
        onConfirm={onExecuteImport}
      />

      <ConfirmDialog
        isOpen={isResetConfirmOpen}
        title={t('presets.cleanConfirmTitle')}
        consequence={t('presets.cleanConfirmConsequence')}
        confirmLabel={t('presets.cleanAction')}
        onCancel={onCloseResetConfirm}
        onConfirm={onExecuteResetClean}
      />
    </>
  );
};
