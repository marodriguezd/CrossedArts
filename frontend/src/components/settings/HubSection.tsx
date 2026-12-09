import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Info, Upload } from 'lucide-react';
import type { PlatformAdapter } from '../../platform/platformAdapter.ts';
import { platformAdapter } from '../../platform/index.ts';
import {
  importJsonBackup,
  importSqliteFile,
  parseJsonBackupText,
  validateJsonBackup,
} from '../../db/exportImport.ts';
import { Button, InlineStatus, SectionHeading } from '../ui/index.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { HubPanel } from '../hub/HubPanel.tsx';

export interface HubSectionProps {
  /** Adapter to ask. Defaults to the app singleton; injectable in tests. */
  adapter?: PlatformAdapter;
  /** Refreshes the app data after a successful migration import. */
  onDataReset: () => void;
}

/** Once set, the first-run migration notice is never shown again. */
const MIGRATED_KEY = 'crossedarts_tauri_migrated';

type MigrationState = 'checking' | 'show' | 'done';

/**
 * Desktop-only Settings section: the hub panel plus the first-run
 * migration notice (contract §7).
 *
 * The section renders nothing on web: the hub and the migration only
 * exist when `adapter.kind === 'tauri'`. The migration notice appears
 * when the native database is freshly created and empty — decided with
 * a lesson count of 0 after `openDatabase()` plus the `localStorage`
 * flag above (the `db_init.fresh` value never reaches TS, so the count
 * is the observable side of it). Any of the three actions marks the
 * migration done, so the notice is asked exactly once.
 *
 * Imports reuse the existing paths, no logic is rewritten here:
 * `.sqlite` goes through `importSqliteFile` (validation + adapter
 * `importDatabase`), JSON through `parseJsonBackupText` /
 * `validateJsonBackup` / `importJsonBackup`. "Start fresh" only
 * dismisses the notice; demo data still comes from the demo selector
 * in the database section.
 */
export const HubSection: React.FC<HubSectionProps> = ({
  adapter = platformAdapter,
  onDataReset,
}) => {
  const { t, effective } = useLanguage();
  const [migration, setMigration] = useState<MigrationState>('checking');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<
    { type: 'success' | 'error'; text: string } | null
  >(null);
  const sqliteInputRef = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adapter.kind !== 'tauri') {
      setMigration('done');
      return;
    }
    try {
      if (window.localStorage.getItem(MIGRATED_KEY) === '1') {
        setMigration('done');
        return;
      }
    } catch {
      // Storage unavailable: fall through and ask this once per session.
    }
    let cancelled = false;
    void (async () => {
      try {
        const db = await adapter.ensureInitialized();
        const rows = db.exec('SELECT COUNT(*) AS n FROM lesson');
        const count = rows[0]?.values[0]?.[0];
        if (cancelled) return;
        setMigration(typeof count === 'number' && count === 0 ? 'show' : 'done');
      } catch {
        // The count is best-effort: never block Settings on it.
        if (!cancelled) setMigration('done');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  // Not the desktop app: no hub section at all.
  if (adapter.kind !== 'tauri') return null;

  const markMigrated = (): void => {
    try {
      window.localStorage.setItem(MIGRATED_KEY, '1');
    } catch {
      // Storage unavailable: the notice may show again next launch.
    }
    setMigration('done');
  };

  const handleSqliteFile = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await importSqliteFile(file, effective);
      markMigrated();
      setFeedback({ type: 'success', text: t('hub.migration.imported') });
      onDataReset();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: t('hub.migration.error', {
          error: err instanceof Error ? err.message : t('settings.errUnknown'),
        }),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleJsonFile = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const text = await file.text();
      const parsed = parseJsonBackupText(text, effective);
      const validation = validateJsonBackup(parsed, effective);
      if (!validation.valid) {
        throw new Error(validation.error || t('backup.err.invalidFile'));
      }
      await importJsonBackup(parsed as Record<string, any[]>, effective);
      markMigrated();
      setFeedback({ type: 'success', text: t('hub.migration.imported') });
      onDataReset();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: t('hub.migration.error', {
          error: err instanceof Error ? err.message : t('settings.errUnknown'),
        }),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="settings-hub" className="space-y-4">
      <SectionHeading id="settings-hub" title={t('hub.title')} description={t('hub.desc')} />

      {migration === 'show' && (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
          <div className="flex items-start gap-2 text-meta text-muted">
            <Info size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            <div className="space-y-1">
              <p className="type-micro">{t('hub.migration.title')}</p>
              <p>{t('hub.migration.body')}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => sqliteInputRef.current?.click()}
              disabled={busy}
              className="min-h-[44px]"
            >
              <Upload size={15} aria-hidden="true" />{' '}
              {busy ? t('hub.migration.importing') : t('hub.migration.importSqlite')}
            </Button>
            <Button
              variant="outline"
              onClick={() => jsonInputRef.current?.click()}
              disabled={busy}
              className="min-h-[44px]"
            >
              <Upload size={15} aria-hidden="true" />{' '}
              {busy ? t('hub.migration.importing') : t('hub.migration.importJson')}
            </Button>
            <Button variant="outline" onClick={markMigrated} disabled={busy} className="min-h-[44px]">
              {t('hub.migration.startFresh')}
            </Button>
          </div>
          <input
            ref={sqliteInputRef}
            type="file"
            accept=".sqlite,.db"
            onChange={(e) => void handleSqliteFile(e)}
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
          />
          <input
            ref={jsonInputRef}
            type="file"
            accept=".json"
            onChange={(e) => void handleJsonFile(e)}
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
          />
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
      )}

      <HubPanel adapter={adapter} />
    </section>
  );
};
