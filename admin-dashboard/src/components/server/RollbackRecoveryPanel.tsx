import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Database,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { liveApi, type ApiError, type RecoveryOverview } from '@/lib/liveApi';
import { FormErrorBanner } from '@/components/ui/FormFeedback';
import { ReauthModal } from '@/components/ui/ReauthModal';
import { Badge, Button, Card, Input, Select } from '@/components/ui/primitives';

export function RollbackRecoveryPanel({
  totpEnabled,
  onNotify,
}: {
  totpEnabled: boolean;
  onNotify: (msg: string) => void;
}) {
  const [data, setData] = useState<RecoveryOverview | null>(null);
  const [error, setError] = useState('');
  const [selectedBackupId, setSelectedBackupId] = useState('');
  const [restorePass, setRestorePass] = useState('');
  const [confirmOffline, setConfirmOffline] = useState(false);
  const [confirmDbRestore, setConfirmDbRestore] = useState(false);
  const [pendingReauth, setPendingReauth] = useState<(() => Promise<void>) | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await liveApi.recoveryOverview();
      setData(res);
      if (!selectedBackupId && res.backups.length > 0) {
        setSelectedBackupId(res.backups[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load recovery options.');
    }
  }, [selectedBackupId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runWithReauth = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'REAUTH_REQUIRED' || apiErr.code === 'REAUTH_FAILED') {
        setPendingReauth(() => fn);
        return;
      }
      setError(apiErr.message || 'Recovery action failed.');
    }
  };

  const pendingMig = data?.migrations.find((m) => ['paired', 'backup_ready', 'transferring'].includes(m.status));
  const failedMig = data?.migrations.find((m) => m.status === 'failed' || m.status === 'completed');

  return (
    <div className="space-y-5">
      <FormErrorBanner message={error} />

      {/* Conflict Prevention Check */}
      <Card className="p-5 rounded-[18px] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[#FF9500]" /> Server Status &amp; Conflict Prevention
            </h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              Never run two active SMBM Admin Servers simultaneously.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={data?.currentStatus === 'active' ? 'online' : 'warning'}>
              {data?.currentStatus === 'active' ? 'Active Primary' : 'Standby'}
            </Badge>
            <Button size="sm" variant="ghost" onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5" /></Button>
          </div>
        </div>
        <label className="flex items-start gap-2.5 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 text-xs cursor-pointer">
          <input type="checkbox" checked={confirmOffline} onChange={(e) => setConfirmOffline(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#007AFF]" />
          <span>I confirm the other Admin PC is powered off, disconnected, or switched to Standby Mode.</span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={!confirmOffline || data?.currentStatus === 'active'}
            onClick={() =>
              void runWithReauth(async () => {
                await liveApi.reactivateServer(true);
                onNotify('Previous server reactivated as Active Primary.');
                await load();
              })
            }
          >
            <Power className="h-3.5 w-3.5" /> Reactivate Previous Server
          </Button>
          {pendingMig && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void runWithReauth(async () => {
                  await liveApi.cancelMigration(pendingMig.id);
                  onNotify(`Cancelled pending migration (${pendingMig.id}).`);
                  await load();
                })
              }
            >
              <XCircle className="h-3.5 w-3.5" /> Cancel Pending Migration
            </Button>
          )}
          {failedMig && (
            <Button
              size="sm"
              variant="danger"
              disabled={!confirmOffline}
              onClick={() =>
                void runWithReauth(async () => {
                  await liveApi.rollbackMigration({ sessionId: failedMig.id, confirmOtherServerOffline: true });
                  onNotify(`Rolled back migration ${failedMig.id} and reactivated this server.`);
                  await load();
                })
              }
            >
              <RotateCcw className="h-3.5 w-3.5" /> Recover / Rollback Migration
            </Button>
          )}
        </div>
      </Card>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Restore Previous Server Configuration */}
        <Card className="p-5 rounded-[18px] space-y-3 text-xs">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-[#007AFF]" /> Restore Previous Server Configuration
          </h3>
          {!data || data.configHistory.length === 0 ? (
            <p className="text-[var(--text-muted)]">No previous IP/port changes recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {data.configHistory.slice(0, 5).map((cfg) => (
                <div key={cfg.id} className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div>
                    <div className="font-mono text-[11px]">{cfg.previousUrl} → {cfg.newUrl}</div>
                    <div className="text-[10px] text-[var(--text-muted)]">{new Date(cfg.createdAtIso).toLocaleString()}</div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={cfg.status === 'rolled_back'}
                    onClick={() =>
                      void runWithReauth(async () => {
                        const res = await liveApi.restoreServerConfig(cfg.id);
                        onNotify(`Restored ${res.restoredUrl}. Restart backend to apply.`);
                        await load();
                      })
                    }
                  >
                    {cfg.status === 'rolled_back' ? 'Restored' : 'Restore'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Restore Previous Database */}
        <Card className="p-5 rounded-[18px] space-y-3 text-xs">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Database className="h-4 w-4 text-[#007AFF]" /> Restore Previous Database
          </h3>
          {!data || data.backups.length === 0 ? (
            <p className="text-[var(--text-muted)]">Create an encrypted backup first to enable database recovery.</p>
          ) : (
            <div className="space-y-3">
              <Select className="w-full" value={selectedBackupId} onChange={(e) => setSelectedBackupId(e.target.value)}>
                {data.backups.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.fileName} ({new Date(b.createdAtIso).toLocaleDateString()})
                  </option>
                ))}
              </Select>
              <Input type="password" placeholder="Backup passphrase" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} />
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" checked={confirmDbRestore} onChange={(e) => setConfirmDbRestore(e.target.checked)} className="mt-0.5 accent-[#007AFF]" />
                <span className="text-[11px]">Stage recovery copy safely (current database is automatically copied first).</span>
              </label>
              <Button
                size="sm"
                variant="danger"
                disabled={!selectedBackupId || !restorePass || !confirmDbRestore}
                onClick={() =>
                  void runWithReauth(async () => {
                    const res = await liveApi.restoreRecoveryDatabase({
                      backupId: selectedBackupId,
                      passphrase: restorePass,
                      confirmRestore: true,
                    });
                    setRestorePass('');
                    onNotify(res.message);
                  })
                }
              >
                Stage Database Recovery
              </Button>
            </div>
          )}
        </Card>
      </div>

      {/* Recovery Guide */}
      {data && (
        <Card className="p-5 rounded-[18px] space-y-2 text-xs">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-[#FF9500]" /> Disaster Recovery Instructions
          </h3>
          <ul className="list-disc pl-5 space-y-1.5 text-[var(--text-secondary)]">
            {data.disasterRecoveryGuide.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </Card>
      )}

      <ReauthModal
        open={Boolean(pendingReauth)}
        totpEnabled={totpEnabled}
        onCancel={() => setPendingReauth(null)}
        onConfirm={async ({ password, totpCode }) => {
          await liveApi.reauth({ password, totpCode });
          const act = pendingReauth;
          setPendingReauth(null);
          if (act) await act();
        }}
      />
    </div>
  );
}
