import React, { useState } from 'react';
import { AlertTriangle, ArrowDownToLine, Check, RefreshCw, RotateCcw } from 'lucide-react';
import { getSharedAppUpdater, useAppUpdate } from '../../hooks/useAppUpdate.ts';
import type { AppUpdater } from '../../services/appUpdate.ts';
import { Button, InlineStatus, ProgressBar } from '../ui/index.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { ConfirmDialog } from '../common/ConfirmDialog.tsx';

export interface UpdatePanelProps {
  /** Update state machine. Defaults to the shared one; injectable in tests. */
  updater?: AppUpdater;
}

/** Desktop update card (Settings → Hub, under HubPanel): manual check with its
 * full state cycle, fed by the SAME machine as the App startup banner, so both
 * surfaces always agree. Renders nothing when the machine is `unsupported`
 * (no desktop bridge): HubSection only mounts it on Tauri, this is a second
 * lock, not platform detection — the bridge's absence is the signal. Install
 * and restart are explicit gestures; the restart asks first (ConfirmDialog). */
export const UpdatePanel: React.FC<UpdatePanelProps> = ({ updater }) => {
  const { t } = useLanguage();
  const machine = updater ?? getSharedAppUpdater();
  const { state, checkNow, install, restart } = useAppUpdate(machine);
  const [confirmingRestart, setConfirmingRestart] = useState(false);

  if (state.status === 'unsupported') return null;

  const percent =
    state.progress && state.progress.total !== null && state.progress.total > 0
      ? Math.floor((state.progress.downloaded / state.progress.total) * 100)
      : null;

  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-item text-ink">
          <ArrowDownToLine size={17} className="text-accent" aria-hidden="true" />
          {t('update.title')}
        </span>
      </div>

      <p className="text-meta text-muted">{t('update.desc')}</p>

      {state.status === 'idle' && (
        <p className="text-meta text-muted" role="status" aria-live="polite">
          {t('update.idle')}
        </p>
      )}

      {state.status === 'checking' && (
        <p className="text-meta text-muted" role="status" aria-live="polite">
          {t('update.checking')}
        </p>
      )}

      {state.status === 'up-to-date' && (
        <InlineStatus tone="success">
          <Check size={14} className="shrink-0" aria-hidden="true" />
          <span>{t('update.upToDate')}</span>
        </InlineStatus>
      )}

      {state.status === 'available' && (
        <InlineStatus tone="info">
          <ArrowDownToLine size={14} className="shrink-0" aria-hidden="true" />
          <span>
            {t('update.available', {
              version: state.availableVersion ?? '',
              current: state.currentVersion ?? ''
            })}
          </span>
        </InlineStatus>
      )}

      {state.status === 'installing' && (
        <div className="space-y-2" role="status" aria-live="polite">
          <p className="text-meta text-muted">
            {t('update.installing')}
            {percent !== null ? ` ${t('update.progress', { percent })}` : ''}
          </p>
          {state.progress && state.progress.total !== null && (
            <ProgressBar
              value={state.progress.downloaded}
              max={state.progress.total}
              label={t('update.installing')}
            />
          )}
        </div>
      )}

      {state.status === 'installed' && (
        <>
          <InlineStatus tone="success">
            <Check size={14} className="shrink-0" aria-hidden="true" />
            <span>{t('update.installed')}</span>
          </InlineStatus>
          {state.error && (
            <InlineStatus tone="error">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('update.error', { error: state.error })}</span>
            </InlineStatus>
          )}
        </>
      )}

      {state.status === 'error' && (
        <InlineStatus tone="error">
          <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
          <span>{t('update.error', { error: state.error ?? '' })}</span>
        </InlineStatus>
      )}

      <div className="flex flex-wrap gap-2">
        {(state.status === 'idle' ||
          state.status === 'up-to-date' ||
          state.status === 'available') && (
          <Button
            variant="outline"
            onClick={checkNow}
            className="min-h-[44px]"
          >
            <RefreshCw size={15} aria-hidden="true" /> {t('update.checkButton')}
          </Button>
        )}

        {state.status === 'checking' && (
          <Button variant="outline" disabled className="min-h-[44px]">
            <RefreshCw size={15} aria-hidden="true" /> {t('update.checking')}
          </Button>
        )}

        {state.status === 'error' && (
          <>
            {state.availableVersion ? (
              <Button variant="solid" onClick={install} className="min-h-[44px]">
                <ArrowDownToLine size={15} aria-hidden="true" /> {t('update.installButton')}
              </Button>
            ) : null}
            <Button variant="outline" onClick={checkNow} className="min-h-[44px]">
              <RefreshCw size={15} aria-hidden="true" /> {t('update.retryButton')}
            </Button>
          </>
        )}

        {state.status === 'available' && (
          <Button variant="solid" onClick={install} className="min-h-[44px]">
            <ArrowDownToLine size={15} aria-hidden="true" /> {t('update.installButton')}
          </Button>
        )}

        {state.status === 'installing' && (
          <Button variant="solid" disabled className="min-h-[44px]">
            <ArrowDownToLine size={15} aria-hidden="true" /> {t('update.installing')}
          </Button>
        )}

        {state.status === 'installed' && (
          <Button
            variant="solid"
            onClick={() => setConfirmingRestart(true)}
            className="min-h-[44px]"
          >
            <RotateCcw size={15} aria-hidden="true" /> {t('update.restartButton')}
          </Button>
        )}
      </div>

      <ConfirmDialog
        isOpen={confirmingRestart}
        title={t('update.restartConfirmTitle')}
        consequence={t('update.restartConfirmBody')}
        confirmLabel={t('update.restartButton')}
        tone="default"
        onConfirm={() => {
          setConfirmingRestart(false);
          restart();
        }}
        onCancel={() => setConfirmingRestart(false)}
      />
    </div>
  );
};
