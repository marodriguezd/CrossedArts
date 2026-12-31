import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, KeyRound, Loader2, ShieldAlert } from 'lucide-react';
import {
  isBackendDeviceManagementLocalOnly,
  type BackendClient,
  type BackendDevice,
  type BackendDeviceCreated
} from '../../platform/backend.ts';
import { errorMessage } from '../../platform/adapterShared.ts';
import { formatLocalClockTime } from '../../services/localDate.ts';
import { Button, Alert, Badge, SectionHeading, cn } from '../ui/index.tsx';
import { Input } from '../ui/input.tsx';
import { Label } from '../ui/label.tsx';
import { ConfirmDialog } from '../common/ConfirmDialog.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

/* The old INPUT_CLS metrics restored over the shadcn Input (same pattern
   as BackendSection). */
const FIELD_CLS =
  'h-auto rounded-lg border-line bg-canvas px-3 py-2 text-body shadow-none placeholder:text-faint focus-visible:border-accent/50 focus-visible:ring-0 md:text-body dark:bg-canvas';

export interface BackendDevicesSectionProps {
  /** The linked backend client (management calls ride on it). */
  client: BackendClient;
  /** A just-issued token to present in the once-only panel. Production
   * never passes it (issuing fills it from the POST answer); it exists
   * so the catalog can render that state without a live backend. */
  initialIssued?: BackendDeviceCreated | null;
}

type LoadPhase = 'loading' | 'ready' | 'local-only' | 'failed';

/** Settings block for named devices (V3b, host side). Lists the
 * devices the host backend has issued tokens for, issues new ones and
 * revokes. The backend only accepts management from loopback: when it
 * answers 403 DEVICE_MANAGEMENT_LOCAL_ONLY this block says exactly
 * that and offers no controls, because this screen is not on the host.
 * A freshly issued token is shown ONCE, in this panel; leaving the
 * panel drops the plain token from component state for good. */
export const BackendDevicesSection: React.FC<BackendDevicesSectionProps> = ({ client, initialIssued = null }) => {
  const { t, effective } = useLanguage();
  const [phase, setPhase] = useState<LoadPhase>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [devices, setDevices] = useState<BackendDevice[]>([]);

  const [nameInput, setNameInput] = useState('');
  const [issuing, setIssuing] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [issued, setIssued] = useState<BackendDeviceCreated | null>(initialIssued);
  const [copied, setCopied] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState<BackendDevice | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setPhase('loading');
    setLoadError(null);
    try {
      const list = await client.listDevices();
      setDevices(list);
      setPhase('ready');
    } catch (err) {
      if (isBackendDeviceManagementLocalOnly(err)) {
        setPhase('local-only');
      } else {
        setLoadError(errorMessage(err, t('settings.errUnknown')));
        setPhase('failed');
      }
    }
  }, [client, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleIssue = async (): Promise<void> => {
    const name = nameInput.trim();
    if (!name || issuing) return;
    setIssuing(true);
    setIssueError(null);
    setActionError(null);
    try {
      const created = await client.createDevice(name);
      setIssued(created);
      setCopied(false);
      setNameInput('');
      const list = await client.listDevices();
      setDevices(list);
    } catch (err) {
      if (isBackendDeviceManagementLocalOnly(err)) {
        setPhase('local-only');
      } else {
        setIssueError(errorMessage(err, t('settings.errUnknown')));
      }
    } finally {
      setIssuing(false);
    }
  };

  const handleCopyToken = async (): Promise<void> => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.token);
      setCopied(true);
    } catch {
      // Clipboard unavailable (insecure context, denied): the token is
      // on screen to copy by hand; the panel says it shows only once.
    }
  };

  const handleRevoke = async (): Promise<void> => {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    setActionError(null);
    try {
      await client.revokeDevice(revokeTarget.id);
      setRevokeTarget(null);
      const list = await client.listDevices();
      setDevices(list);
    } catch (err) {
      setRevokeTarget(null);
      if (isBackendDeviceManagementLocalOnly(err)) {
        setPhase('local-only');
      } else {
        setActionError(errorMessage(err, t('settings.errUnknown')));
      }
    } finally {
      setRevoking(false);
    }
  };

  const formatInstant = (iso: string): string => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const day = new Intl.DateTimeFormat(effective, { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
    return `${day} · ${formatLocalClockTime(iso)}`;
  };

  return (
    <section aria-labelledby="settings-backend-devices" className="space-y-4">
      <SectionHeading
        id="settings-backend-devices"
        title={t('backendDevices.title')}
        description={t('backendDevices.desc')}
      />

      <div className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
        {phase === 'local-only' ? (
          <Alert tone="warning">
            <ShieldAlert size={14} className="shrink-0" aria-hidden="true" />
            <span>{t('backendDevices.localOnly')}</span>
          </Alert>
        ) : (
          <>
            {phase === 'loading' && (
              <p className="flex items-center gap-2 text-meta text-muted">
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                {t('backendDevices.loading')}
              </p>
            )}

            {phase === 'failed' && loadError && (
              <div className="space-y-3">
                <Alert tone="error">
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                  <span>{t('backendDevices.loadError', { error: loadError })}</span>
                </Alert>
                <Button variant="outline" onClick={() => void load()} className="min-h-[44px]">
                  {t('backendDevices.retry')}
                </Button>
              </div>
            )}

            {phase === 'ready' && (
              <>
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleIssue();
                  }}
                >
                  <Label htmlFor="backend-device-name" className="block">
                    <span className="type-micro">{t('backendDevices.nameLabel')}</span>
                    <Input
                      id="backend-device-name"
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      autoComplete="off"
                      placeholder={t('backendDevices.namePlaceholder')}
                      aria-label={t('backendDevices.nameLabel')}
                      className={cn(FIELD_CLS, 'mt-1')}
                    />
                  </Label>
                  <Button
                    variant="solid"
                    type="submit"
                    disabled={issuing || !nameInput.trim()}
                    className="min-h-[44px]"
                  >
                    {issuing ? (
                      <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <KeyRound size={14} aria-hidden="true" />
                    )}
                    {issuing ? t('backendDevices.issuing') : t('backendDevices.issueButton')}
                  </Button>
                </form>

                {issueError && (
                  <Alert tone="error">
                    <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                    <span>{t('backendDevices.issueError', { error: issueError })}</span>
                  </Alert>
                )}

                {issued && (
                  <div className="space-y-3 rounded-xl border border-accent/30 bg-accent-soft/40 p-4">
                    <p className="flex items-center gap-2 text-body font-medium text-ink">
                      <KeyRound size={15} aria-hidden="true" />
                      {t('backendDevices.issuedTitle', { name: issued.name })}
                    </p>
                    <p className="text-meta text-muted">{t('backendDevices.issuedWarning')}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-meta break-all text-ink">
                        {issued.token}
                      </code>
                      <Button variant="outline" onClick={() => void handleCopyToken()} className="min-h-[44px]">
                        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                        {copied ? t('backendDevices.copied') : t('backendDevices.copyToken')}
                      </Button>
                    </div>
                    <Button
                      variant="outline"
                      onClick={() => {
                        setIssued(null);
                        setCopied(false);
                      }}
                      className="min-h-[44px]"
                    >
                      {t('backendDevices.issuedDone')}
                    </Button>
                  </div>
                )}

                {actionError && (
                  <Alert tone="error">
                    <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                    <span>{t('backendDevices.actionError', { error: actionError })}</span>
                  </Alert>
                )}

                {devices.length === 0 ? (
                  <p className="text-body text-muted">{t('backendDevices.empty')}</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {devices.map((device) => (
                      <li key={device.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                        <div className="min-w-0 space-y-1">
                          <p className="flex flex-wrap items-center gap-2">
                            <span className="text-body font-medium break-all text-ink">{device.name}</span>
                            <Badge tone={device.revokedAt ? 'neutral' : 'success'}>
                              {device.revokedAt ? t('backendDevices.revoked') : t('backendDevices.active')}
                            </Badge>
                          </p>
                          <p className="text-meta text-muted">
                            {t('backendDevices.createdLabel')}: {formatInstant(device.createdAt)}
                          </p>
                          <p className="text-meta text-muted">
                            {t('backendDevices.lastUsedLabel')}:{' '}
                            {device.lastUsedAt ? formatInstant(device.lastUsedAt) : t('backendDevices.neverUsed')}
                          </p>
                          {device.revokedAt && (
                            <p className="text-meta text-muted">
                              {t('backendDevices.revokedLabel')}: {formatInstant(device.revokedAt)}
                            </p>
                          )}
                        </div>
                        {!device.revokedAt && (
                          <Button variant="outline" onClick={() => setRevokeTarget(device)} className="min-h-[44px]">
                            {t('backendDevices.revokeButton')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>

      <ConfirmDialog
        isOpen={revokeTarget !== null}
        title={t('backendDevices.revokeTitle')}
        consequence={t('backendDevices.revokeConsequence', { name: revokeTarget?.name ?? '' })}
        confirmLabel={t('backendDevices.revokeButton')}
        cancelLabel={t('backendDevices.cancel')}
        tone="danger"
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => void handleRevoke()}
      />
    </section>
  );
};
