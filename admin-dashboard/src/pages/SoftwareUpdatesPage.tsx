import React, { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Download,
  History,
  KeyRound,
  Monitor,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldBan,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  liveApi,
  type SoftwareUpdatePackage,
  type SoftwareUpdatesOverview,
} from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { formatRelativeTime } from '@/lib/utils';
import { FieldError, FormErrorBanner, invalidFieldClass } from '@/components/ui/FormFeedback';
import { Badge, Button, Card, Input, Modal, PageHeader, Textarea } from '@/components/ui/primitives';

function statusTone(status: string): 'online' | 'accent' | 'warning' | 'danger' | 'neutral' {
  if (status === 'up_to_date' || status === 'updated' || status === 'applied') return 'online';
  if (status === 'available' || status === 'update_available' || status === 'staged') return 'accent';
  if (status === 'scheduled' || status === 'updating') return 'warning';
  if (status === 'failed' || status === 'rejected' || status === 'rolled_back') return 'danger';
  return 'neutral';
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SoftwareUpdatesPage() {
  const { adminUser } = useLiveStore();
  const [data, setData] = useState<SoftwareUpdatesOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Modals
  const [pubOpen, setPubOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [scheduleTarget, setScheduleTarget] = useState<SoftwareUpdatePackage | null>(null);
  const [stageTarget, setStageTarget] = useState<SoftwareUpdatePackage | null>(null);
  const [installTarget, setInstallTarget] = useState<SoftwareUpdatePackage | null>(null);
  const [installConfirm, setInstallConfirm] = useState(false);
  const [installTotp, setInstallTotp] = useState('');
  const [serverProgress, setServerProgress] = useState<{
    active: boolean;
    state: string;
    percent: number;
    message: string;
    backupId?: string;
    targetVersion?: string;
    reconnecting?: boolean;
  } | null>(null);
  const [distributeTarget, setDistributeTarget] = useState<SoftwareUpdatePackage | null>(null);
  const [distributeScope, setDistributeScope] = useState<'all' | 'selected'>('all');
  const [selectedComputerIds, setSelectedComputerIds] = useState<string[]>([]);
  const [retryTarget, setRetryTarget] = useState<SoftwareUpdatePackage | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<SoftwareUpdatePackage | null>(null);
  const [upgradeResult, setUpgradeResult] = useState<{ command: string; preservedNotice: string; backupId: string } | null>(null);

  // Add Publisher state
  const [pId, setPId] = useState('');
  const [pName, setPName] = useState('');
  const [pKey, setPKey] = useState('');
  const [pReauth, setPReauth] = useState('');
  const [pErr, setPErr] = useState('');
  const [pBusy, setPBusy] = useState(false);

  // Import Signed Package state
  const [manifestFile, setManifestFile] = useState<File | null>(null);
  const [installerFile, setInstallerFile] = useState<File | null>(null);
  const [iReauth, setIReauth] = useState('');
  const [iErr, setIErr] = useState('');
  const [iBusy, setIBusy] = useState(false);

  // Schedule / Stage / Distribute / Rollback state
  const [schedAt, setSchedAt] = useState('');
  const [backupPass, setBackupPass] = useState('');
  const [rbReason, setRbReason] = useState('');
  const [actReauth, setActReauth] = useState('');
  const [actErr, setActErr] = useState('');
  const [actBusy, setActBusy] = useState(false);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), 5000);
  };

  const loadData = useCallback(async () => {
    if (adminUser?.role !== 'SUPER_ADMIN') return;
    setError('');
    try {
      const [res, prog] = await Promise.all([
        liveApi.updatesOverview(),
        liveApi.serverUpdateProgress().catch(() => null),
      ]);
      setData(res);
      if (prog && prog.state !== 'idle') {
        setServerProgress({ ...prog, reconnecting: false });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load software updates.');
    } finally {
      setLoading(false);
    }
  }, [adminUser?.role]);

  // Live polling & automatic dashboard reconnection while an Admin Server update is active
  useEffect(() => {
    if (!serverProgress?.active && !serverProgress?.reconnecting) return;
    const timer = setInterval(async () => {
      try {
        const prog = await liveApi.serverUpdateProgress();
        setServerProgress({ ...prog, reconnecting: false });
        if (prog.state === 'completed' || prog.state === 'rolled_back' || prog.state === 'failed') {
          showToast(
            prog.state === 'completed' ? 'ok' : 'err',
            prog.message || `Server update finished (${prog.state}).`,
          );
          await loadData();
        }
      } catch {
        // Service is restarting — show reconnecting status until /api/health returns 200
        setServerProgress((cur) =>
          cur ? { ...cur, reconnecting: true, message: 'Admin Server is restarting — reconnecting automatically...' } : null,
        );
        try {
          await liveApi.health();
          setServerProgress((cur) => (cur ? { ...cur, reconnecting: false } : null));
          await loadData();
        } catch {
          // Still restarting
        }
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [serverProgress?.active, serverProgress?.reconnecting, loadData]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (adminUser?.role !== 'SUPER_ADMIN') {
    return (
      <div className="space-y-5">
        <PageHeader title="Software Updates" description="Super Admin exclusive module." />
        <Card className="p-10 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] bg-[#ef4444]/12 text-[#ef4444]">
            <ShieldBan className="h-6 w-6" />
          </div>
          <h2 className="text-base font-semibold">Super Admin Access Required</h2>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            Only Super Administrators can import signed update packages, schedule maintenance windows, or roll back updates.
          </p>
        </Card>
      </div>
    );
  }

  const handleAddPublisher = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setPErr('');
    if (!pId.trim() || !pName.trim() || !pKey.trim() || !pReauth) {
      setPErr('All fields including Super Admin password are required.');
      return;
    }
    setPBusy(true);
    try {
      await liveApi.addUpdatePublisher({
        publisherId: pId.trim(),
        displayName: pName.trim(),
        publicKeyPem: pKey.trim(),
        reauthPassword: pReauth,
      });
      setPubOpen(false);
      setPId('');
      setPName('');
      setPKey('');
      setPReauth('');
      showToast('ok', 'Added trusted Ed25519 publisher public key.');
      await loadData();
    } catch (err) {
      setPErr(err instanceof Error ? err.message : 'Failed to add publisher.');
    } finally {
      setPBusy(false);
    }
  };

  const handleImportPackage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setIErr('');
    if (!manifestFile) {
      setIErr('Select a signed manifest file (.smbmupd.json). Unsigned/arbitrary executables are rejected.');
      return;
    }
    if (!installerFile) {
      setIErr('Select the corresponding Inno Setup installer (.exe).');
      return;
    }
    if (!iReauth) {
      setIErr('Enter your Super Admin password to verify and import this signed package.');
      return;
    }
    setIBusy(true);
    try {
      const manifestText = await manifestFile.text();
      const parsed = JSON.parse(manifestText) as { manifest?: Record<string, unknown>; signatureBase64?: string };
      if (!parsed.manifest || !parsed.signatureBase64) {
        throw new Error('Invalid manifest file: expected { manifest, signatureBase64 } JSON.');
      }
      const packageBase64 = await fileToBase64(installerFile);
      const res = await liveApi.importSignedUpdate({
        manifest: parsed.manifest,
        signatureBase64: parsed.signatureBase64,
        packageBase64,
        reauthPassword: iReauth,
      });
      setImportOpen(false);
      setManifestFile(null);
      setInstallerFile(null);
      setIReauth('');
      showToast('ok', `Verified & imported ${res.package.component} v${res.package.version}.`);
      await loadData();
    } catch (err) {
      setIErr(err instanceof Error ? err.message : 'Package verification failed.');
    } finally {
      setIBusy(false);
    }
  };

  const handleSchedule = async () => {
    if (!scheduleTarget) return;
    setActErr('');
    if (!schedAt || !actReauth) {
      setActErr('Choose a date/time and enter your Super Admin password.');
      return;
    }
    setActBusy(true);
    try {
      const iso = new Date(schedAt).toISOString();
      const res = await liveApi.scheduleUpdate(scheduleTarget.id, {
        scheduledForIso: iso,
        reauthPassword: actReauth,
      });
      setScheduleTarget(null);
      setActReauth('');
      showToast('ok', `Scheduled v${scheduleTarget.version} (${res.targetedCount} client PC(s) targeted).`);
      await loadData();
    } catch (err) {
      setActErr(err instanceof Error ? err.message : 'Unable to schedule update.');
    } finally {
      setActBusy(false);
    }
  };

  const handleStageServer = async () => {
    if (!stageTarget) return;
    setActErr('');
    if (!actReauth) {
      setActErr('Enter your Super Admin password to create the pre-upgrade backup and stage this update.');
      return;
    }
    setActBusy(true);
    try {
      const res = await liveApi.stageServerUpgrade(stageTarget.id, {
        backupPassphrase: backupPass.trim() || undefined,
        reauthPassword: actReauth,
      });
      setUpgradeResult({
        command: res.upgradeCommand,
        preservedNotice: res.preservedNotice,
        backupId: res.backup.id,
      });
      setStageTarget(null);
      setBackupPass('');
      setActReauth('');
      showToast('ok', `Automatic backup created (${res.backup.id}) and Admin Server v${stageTarget.version} staged.`);
      await loadData();
    } catch (err) {
      setActErr(err instanceof Error ? err.message : 'Unable to stage server upgrade.');
    } finally {
      setActBusy(false);
    }
  };

  const handleInstallServerUpdate = async () => {
    if (!installTarget) return;
    setActErr('');
    if (!installConfirm) {
      setActErr('Confirm that you understand the server will back up, restart, and auto-roll back on failure.');
      return;
    }
    if (!actReauth) {
      setActErr('Enter your Super Admin password to authorize this server upgrade.');
      return;
    }
    if (adminUser?.totpEnabled && !installTotp.trim()) {
      setActErr('Enter your 6-digit authenticator (2FA) code.');
      return;
    }
    setActBusy(true);
    try {
      const res = await liveApi.installServerUpdate(installTarget.id, {
        confirmInstall: true,
        executeNow: true,
        backupPassphrase: backupPass.trim() || undefined,
        reauthPassword: actReauth,
        reauthTotpCode: installTotp.trim() || undefined,
      });
      setServerProgress({
        active: res.launched,
        state: res.progress.state,
        percent: res.progress.percent,
        message: res.progress.message,
        backupId: res.backup.id,
        targetVersion: installTarget.version,
      });
      setUpgradeResult({
        command: res.command,
        preservedNotice:
          'All accounts, student records, enrollment, certificates, permissions, IP address, and configuration are preserved.',
        backupId: res.backup.id,
      });
      setInstallTarget(null);
      setBackupPass('');
      setActReauth('');
      setInstallTotp('');
      setInstallConfirm(false);
      showToast(
        'ok',
        res.launched
          ? `Backup ${res.backup.id} verified. Admin Server v${installTarget.version} auto-update started!`
          : `Backup ${res.backup.id} verified & upgrade plan prepared (safe mode).`,
      );
      await loadData();
    } catch (err) {
      setActErr(err instanceof Error ? err.message : 'Unable to start Admin Server update.');
    } finally {
      setActBusy(false);
    }
  };

  const handleDistribute = async () => {
    if (!distributeTarget) return;
    setActErr('');
    if (!actReauth) {
      setActErr('Enter your Super Admin password to stage offline LAN distribution.');
      return;
    }
    const targetIds = distributeScope === 'selected' ? selectedComputerIds : undefined;
    if (distributeScope === 'selected' && (!targetIds || targetIds.length === 0)) {
      setActErr('Select at least one computer first.');
      return;
    }
    setActBusy(true);
    try {
      const res = await liveApi.distributeClientUpdate(distributeTarget.id, {
        computerIds: targetIds,
        reauthPassword: actReauth,
      });
      setDistributeTarget(null);
      setActReauth('');
      showToast(
        'ok',
        `Staged Student Client v${distributeTarget.version} for ${res.stagedCount} PC(s)` +
          (res.offlineWaitingCount ? ` (${res.offlineWaitingCount} offline/waiting).` : '.'),
      );
      await loadData();
    } catch (err) {
      setActErr(err instanceof Error ? err.message : 'Unable to stage client distribution.');
    } finally {
      setActBusy(false);
    }
  };

  const handleRetryFailed = async () => {
    if (!retryTarget) return;
    setActErr('');
    if (!actReauth) {
      setActErr('Enter your Super Admin password to retry failed updates.');
      return;
    }
    setActBusy(true);
    try {
      const res = await liveApi.retryFailedUpdates(retryTarget.id, { reauthPassword: actReauth });
      setRetryTarget(null);
      setActReauth('');
      showToast('ok', `Queued retry for ${res.retriedCount} failed/rolled-back computer(s).`);
      await loadData();
    } catch (err) {
      setActErr(err instanceof Error ? err.message : 'Unable to retry failed updates.');
    } finally {
      setActBusy(false);
    }
  };

  const handleRollback = async () => {
    if (!rollbackTarget) return;
    setActErr('');
    if (!actReauth) {
      setActErr('Enter your Super Admin password to confirm rollback.');
      return;
    }
    setActBusy(true);
    try {
      await liveApi.rollbackUpdate(rollbackTarget.id, {
        reason: rbReason.trim() || 'Super Admin rollback',
        reauthPassword: actReauth,
      });
      setRollbackTarget(null);
      setRbReason('');
      setActReauth('');
      showToast('ok', `Rolled back ${rollbackTarget.component} v${rollbackTarget.version}.`);
      await loadData();
    } catch (err) {
      setActErr(err instanceof Error ? err.message : 'Unable to roll back update.');
    } finally {
      setActBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Software Updates"
        description="Super Admin exclusive · Manage digitally signed (Ed25519) offline LAN updates for Admin Server and Student Clients."
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => void loadData()}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
            <Button size="sm" variant="secondary" onClick={() => { setPErr(''); setPubOpen(true); }}>
              <KeyRound className="h-3.5 w-3.5" /> Trusted Publishers
            </Button>
            <Button size="sm" variant="primary" onClick={() => { setIErr(''); setImportOpen(true); }}>
              <Upload className="h-3.5 w-3.5" /> Import Signed Package
            </Button>
          </>
        }
      />

      {toast && (
        <div
          className={`rounded-[12px] border px-4 py-2.5 text-xs flex items-center justify-between ${
            toast.kind === 'ok'
              ? 'border-[#16a34a]/30 bg-[#16a34a]/10 text-[#15803d] dark:text-[#30d158]'
              : 'border-[#fca5a5] bg-[#fef2f2] text-[#991b1b] dark:border-[#ff453a]/40 dark:bg-[#ff453a]/14 dark:text-[#ff6961]'
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="underline ml-3 cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {error && <FormErrorBanner message={error} />}

      {serverProgress && (
        <Card className="p-4 space-y-2 border border-[var(--accent)]/35 bg-[var(--accent-soft)]/25 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="font-semibold flex items-center gap-2">
              <Server className="h-4 w-4 text-[var(--accent)]" />
              Admin Server Update {serverProgress.targetVersion ? `v${serverProgress.targetVersion}` : ''} ·{' '}
              <span className="capitalize">{serverProgress.state.replace(/_/g, ' ')}</span>
            </div>
            <span className="tabular-nums font-mono">{serverProgress.percent}%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-[var(--border)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                serverProgress.state === 'failed' || serverProgress.state === 'rolled_back'
                  ? 'bg-[#FF3B30]'
                  : serverProgress.state === 'completed'
                    ? 'bg-[#34C759]'
                    : 'bg-[#007AFF]'
              }`}
              style={{ width: `${serverProgress.percent}%` }}
            />
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            {serverProgress.message}
            {serverProgress.backupId ? ` · Backup: ${serverProgress.backupId}` : ''}
          </div>
        </Card>
      )}

      {upgradeResult && (
        <Card className="p-4 border border-[var(--accent)]/35 bg-[var(--accent-soft)]/30 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <div className="font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 text-[#16a34a]" /> Server Upgrade Staged (Backup {upgradeResult.backupId} Created)
            </div>
            <button type="button" onClick={() => setUpgradeResult(null)} className="underline cursor-pointer">Dismiss</button>
          </div>
          <p className="text-[var(--text-secondary)]">{upgradeResult.preservedNotice}</p>
          <code className="block rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono text-[11px] break-all">
            {upgradeResult.command}
          </code>
        </Card>
      )}

      {/* Version Overview Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card className="p-5 flex items-start justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
              <Server className="h-4 w-4 text-[var(--accent)]" /> Admin Server Version
            </div>
            <div className="text-2xl font-semibold tabular-nums">
              v{data?.installed.adminServerVersion ?? '1.4.0'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {data?.available.adminServer
                ? `Update available: v${data.available.adminServer.version}`
                : 'Up to date · Offline LAN Repository'}
            </div>
          </div>
          <Badge tone={data?.available.adminServer ? 'accent' : 'online'}>
            {data?.available.adminServer ? 'Update Available' : 'Current'}
          </Badge>
        </Card>

        <Card className="p-5 flex items-start justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
              <Monitor className="h-4 w-4 text-[var(--accent)]" /> Student Client Version (Bundled)
            </div>
            <div className="text-2xl font-semibold tabular-nums">
              v{data?.installed.studentClientBundledVersion ?? '1.4.0'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {data?.available.studentClient
                ? `Update available: v${data.available.studentClient.version} · ${data.computers.length} enrolled PC(s)`
                : `Up to date · ${data?.computers.length ?? 0} enrolled PC(s)`}
            </div>
          </div>
          <Badge tone={data?.available.studentClient ? 'accent' : 'online'}>
            {data?.available.studentClient ? 'Update Available' : 'Current'}
          </Badge>
        </Card>
      </div>

      {/* Rollout Summary KPI Cards */}
      {data?.summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Card className="p-3.5">
            <div className="text-[11px] text-[var(--text-secondary)]">Updated Successfully</div>
            <div className="text-xl font-semibold tabular-nums text-[#16a34a] dark:text-[#30d158] mt-0.5">
              {data.summary.updatedSuccessfully}
            </div>
          </Card>
          <Card className="p-3.5">
            <div className="text-[11px] text-[var(--text-secondary)]">Failed</div>
            <div className="text-xl font-semibold tabular-nums text-[#ef4444] mt-0.5">
              {data.summary.failed}
            </div>
          </Card>
          <Card className="p-3.5">
            <div className="text-[11px] text-[var(--text-secondary)]">Offline / Waiting</div>
            <div className="text-xl font-semibold tabular-nums text-[#d97706] mt-0.5">
              {data.summary.offlineWaiting}
            </div>
          </Card>
          <Card className="p-3.5">
            <div className="text-[11px] text-[var(--text-secondary)]">Rolled Back</div>
            <div className="text-xl font-semibold tabular-nums text-[var(--text-primary)] mt-0.5">
              {data.summary.rolledBack}
            </div>
          </Card>
        </div>
      )}

      {/* Verified Signed Packages */}
      <Card className="p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#16a34a]" /> Verified Update Packages ({data?.packages.length ?? 0})
          </h2>
          <Badge tone="neutral">Ed25519 Signed · SHA-256 Verified</Badge>
        </div>
        <div className="divide-y divide-[var(--border)]">
          {loading ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">Loading update repository…</div>
          ) : !data || data.packages.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">
              No signed update packages imported yet. Add a trusted Ed25519 publisher key, then import a signed manifest + installer.
            </div>
          ) : (
            data.packages.map((pkg) => (
              <div key={pkg.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-sm">
                      {pkg.component === 'admin_server' ? 'Admin Server' : 'Student Client'} v{pkg.version}
                    </span>
                    <Badge tone={statusTone(pkg.status)}>{pkg.status.replace('_', ' ')}</Badge>
                    <Badge tone="online"><ShieldCheck className="h-3 w-3" /> Verified</Badge>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] font-mono">
                    {pkg.fileName} · {formatBytes(pkg.sizeBytes)} · Publisher: {pkg.publisherId} · SHA-256: {pkg.sha256.slice(0, 16)}…
                  </div>
                  {pkg.releaseNotes && (
                    <p className="text-[var(--text-secondary)] pt-1">{pkg.releaseNotes}</p>
                  )}
                  {pkg.scheduledForIso && (
                    <div className="text-[11px] text-[#d97706]">Scheduled for: {new Date(pkg.scheduledForIso).toLocaleString()}</div>
                  )}
                  {pkg.backupId && (
                    <div className="text-[11px] text-[var(--text-muted)]">Pre-upgrade Backup ID: <span className="font-mono">{pkg.backupId}</span></div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void liveApi.downloadUpdatePackage(pkg.id, pkg.fileName).catch((e) => showToast('err', e.message))}
                  >
                    <Download className="h-3.5 w-3.5" /> Download
                  </Button>
                  {pkg.status !== 'rolled_back' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setActErr('');
                        setActReauth('');
                        setSchedAt(new Date(Date.now() + 3600_000).toISOString().slice(0, 16));
                        setScheduleTarget(pkg);
                      }}
                    >
                      <CalendarClock className="h-3.5 w-3.5" /> Schedule
                    </Button>
                  )}
                  {pkg.component === 'admin_server' && pkg.status !== 'rolled_back' && (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          setActErr('');
                          setActReauth('');
                          setInstallTotp('');
                          setBackupPass('');
                          setInstallConfirm(false);
                          setInstallTarget(pkg);
                        }}
                      >
                        <Server className="h-3.5 w-3.5" /> Install Update
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setActErr('');
                          setActReauth('');
                          setBackupPass('');
                          setStageTarget(pkg);
                        }}
                      >
                        Backup &amp; Stage
                      </Button>
                    </>
                  )}
                  {pkg.component === 'student_client' && pkg.status !== 'rolled_back' && (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          setActErr('');
                          setActReauth('');
                          setDistributeScope('all');
                          setDistributeTarget(pkg);
                        }}
                      >
                        <Monitor className="h-3.5 w-3.5" /> Update All PCs
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={selectedComputerIds.length === 0}
                        onClick={() => {
                          setActErr('');
                          setActReauth('');
                          setDistributeScope('selected');
                          setDistributeTarget(pkg);
                        }}
                      >
                        Update Selected ({selectedComputerIds.length})
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!data?.summary || (data.summary.failed === 0 && data.summary.rolledBack === 0)}
                        onClick={() => {
                          setActErr('');
                          setActReauth('');
                          setRetryTarget(pkg);
                        }}
                      >
                        <RefreshCw className="h-3.5 w-3.5" /> Retry Failed
                      </Button>
                    </>
                  )}
                  {pkg.status !== 'rolled_back' && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setActErr('');
                        setActReauth('');
                        setRbReason('');
                        setRollbackTarget(pkg);
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Rollback
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </Card>

      {/* Per-Computer Update Status */}
      <Card className="p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-sm font-semibold">Per-Computer Update Status</h2>
          <Badge tone="neutral">{data?.computers.length ?? 0} Enrolled PC(s)</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="w-9 px-4 py-2.5">
                  <input
                    type="checkbox"
                    aria-label="Select all enrolled computers"
                    checked={Boolean(data && data.computers.length > 0 && selectedComputerIds.length === data.computers.length)}
                    onChange={(e) => {
                      if (e.target.checked && data) {
                        setSelectedComputerIds(data.computers.map((c) => c.computerId));
                      } else {
                        setSelectedComputerIds([]);
                      }
                    }}
                    className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                  />
                </th>
                <th className="px-4 py-2.5 font-medium">Computer</th>
                <th className="px-4 py-2.5 font-medium">Current / Target</th>
                <th className="px-4 py-2.5 font-medium">Download</th>
                <th className="px-4 py-2.5 font-medium">Install</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Rollback</th>
                <th className="px-4 py-2.5 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {!data || data.computers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-6 text-center text-[var(--text-muted)]">
                    No enrolled Windows client computers yet.
                  </td>
                </tr>
              ) : (
                data.computers.map((c) => {
                  const isChecked = selectedComputerIds.includes(c.computerId);
                  return (
                    <tr key={c.computerId} className={isChecked ? 'bg-[var(--accent-soft)]/30' : undefined}>
                      <td className="px-4 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Select ${c.hostname}`}
                          checked={isChecked}
                          onChange={(e) =>
                            setSelectedComputerIds((prev) =>
                              e.target.checked ? [...prev, c.computerId] : prev.filter((id) => id !== c.computerId),
                            )
                          }
                          className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                        />
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold">{c.hostname}</div>
                        <div className="text-[10px] font-mono text-[var(--text-muted)]">{c.ipAddress}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">
                        v{c.installedVersion} → v{c.targetVersion || c.availableVersion}
                      </td>
                      <td className="px-4 py-2.5 w-28">
                        <div className="h-1.5 w-full rounded-full bg-[var(--border)] overflow-hidden">
                          <div className="h-full bg-[var(--accent)]" style={{ width: `${c.downloadProgress}%` }} />
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] tabular-nums mt-0.5">{c.downloadProgress}%</div>
                      </td>
                      <td className="px-4 py-2.5 w-28">
                        <div className="h-1.5 w-full rounded-full bg-[var(--border)] overflow-hidden">
                          <div className="h-full bg-[#34C759]" style={{ width: `${c.installProgress}%` }} />
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] tabular-nums mt-0.5">{c.installProgress}%</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone={statusTone(c.status)}>{c.status.replace(/_/g, ' ')}</Badge>
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-[var(--text-secondary)]">
                        {c.rollbackStatus ? (
                          <Badge tone={c.rollbackStatus === 'restored' ? 'warning' : c.rollbackStatus === 'failed' ? 'danger' : 'neutral'}>
                            {c.rollbackStatus.replace(/_/g, ' ')}
                          </Badge>
                        ) : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-muted)] max-w-xs truncate" title={c.lastError || ''}>
                        {c.lastError || (c.scheduledForIso ? `Scheduled ${new Date(c.scheduledForIso).toLocaleString()}` : c.onlineStatus)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Update History */}
      <Card className="p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <History className="h-4 w-4 text-[var(--accent)]" /> Update History
          </h2>
          <Badge tone="neutral">{data?.history.length ?? 0} Event(s)</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Action</th>
                <th className="px-4 py-2.5 font-medium">Component</th>
                <th className="px-4 py-2.5 font-medium">Summary</th>
                <th className="px-4 py-2.5 font-medium">By</th>
                <th className="px-4 py-2.5 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {!data || data.history.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-[var(--text-muted)]">
                    No update events recorded yet.
                  </td>
                </tr>
              ) : (
                data.history.map((h) => (
                  <tr key={h.id}>
                    <td className="px-4 py-2.5">
                      <Badge tone={h.outcome === 'success' ? 'online' : 'danger'}>{h.action}</Badge>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">{h.component}</td>
                    <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-md">{h.summary}</td>
                    <td className="px-4 py-2.5">{h.performedBy}</td>
                    <td className="px-4 py-2.5 text-[var(--text-muted)] tabular-nums">{formatRelativeTime(h.timestampIso)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Trusted Publishers Modal */}
      <Modal
        open={pubOpen}
        onClose={() => setPubOpen(false)}
        title="Trusted Update Publishers (Ed25519)"
        description="Only packages signed by an active trusted Ed25519 public key are accepted."
        maxWidth="max-w-lg"
        errorBanner={<FormErrorBanner message={pErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={pBusy} onClick={() => setPubOpen(false)}>Close</Button>
            <Button variant="primary" disabled={pBusy} onClick={() => void handleAddPublisher()}>
              <KeyRound className="h-3.5 w-3.5" /> {pBusy ? 'Saving…' : 'Add Publisher Key'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {data && data.publishers.length > 0 && (
            <div className="space-y-1.5">
              {data.publishers.map((p) => (
                <div key={p.id} className="flex items-center justify-between rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2">
                  <div>
                    <div className="font-semibold">{p.displayName} <span className="font-mono text-[10px] text-[var(--text-muted)]">({p.publisherId})</span></div>
                    <div className="text-[10px] font-mono text-[var(--text-muted)]">FP: {p.publicKeyFingerprint}…</div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-[#ef4444]"
                    onClick={() => {
                      if (!pReauth) {
                        setPErr('Enter your Super Admin password below to remove a publisher key.');
                        return;
                      }
                      void liveApi.removeUpdatePublisher(p.id, pReauth).then(() => loadData()).catch((err) => setPErr(err.message));
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
          <form onSubmit={handleAddPublisher} className="space-y-2.5 pt-2 border-t border-[var(--border)]">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Publisher ID *</label>
                <Input value={pId} onChange={(e) => setPId(e.target.value)} placeholder="smbm-official" />
              </div>
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Display Name *</label>
                <Input value={pName} onChange={(e) => setPName(e.target.value)} placeholder="SMBM Release Engineering" />
              </div>
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Ed25519 Public Key (PEM) *</label>
              <Textarea rows={4} value={pKey} onChange={(e) => setPKey(e.target.value)} placeholder="-----BEGIN PUBLIC KEY-----&#10;...&#10;-----END PUBLIC KEY-----" />
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
              <Input type="password" value={pReauth} onChange={(e) => setPReauth(e.target.value)} placeholder="Confirm your password" />
            </div>
          </form>
        </div>
      </Modal>

      {/* Import Signed Package Modal */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import Digitally Signed Update Package"
        description="Unsigned, modified, or arbitrary executable uploads are automatically rejected."
        maxWidth="max-w-lg"
        errorBanner={<FormErrorBanner message={iErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={iBusy} onClick={() => setImportOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={iBusy} onClick={() => void handleImportPackage()}>
              <ShieldCheck className="h-3.5 w-3.5" /> {iBusy ? 'Verifying…' : 'Verify & Import'}
            </Button>
          </>
        }
      >
        <form onSubmit={handleImportPackage} className="space-y-3 text-xs">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Signed Manifest (.smbmupd.json) *</label>
            <Input type="file" accept=".json" onChange={(e) => setManifestFile(e.target.files?.[0] ?? null)} />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Installer Package (.exe) *</label>
            <Input type="file" accept=".exe" onChange={(e) => setInstallerFile(e.target.files?.[0] ?? null)} />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input
              type="password"
              value={iReauth}
              onChange={(e) => setIReauth(e.target.value)}
              placeholder="Confirm your password"
              className={invalidFieldClass(Boolean(iErr && !iReauth))}
            />
            {iErr && !iReauth && <FieldError message="Super Admin password is required." />}
          </div>
        </form>
      </Modal>

      {/* Schedule Modal */}
      <Modal
        open={Boolean(scheduleTarget)}
        onClose={() => setScheduleTarget(null)}
        title={`Schedule Update · v${scheduleTarget?.version ?? ''}`}
        maxWidth="max-w-md"
        errorBanner={<FormErrorBanner message={actErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setScheduleTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={actBusy} onClick={() => void handleSchedule()}>Save Schedule</Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Maintenance Date &amp; Time *</label>
            <Input type="datetime-local" value={schedAt} onChange={(e) => setSchedAt(e.target.value)} />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input type="password" value={actReauth} onChange={(e) => setActReauth(e.target.value)} placeholder="Confirm your password" />
          </div>
        </div>
      </Modal>

      {/* Backup & Stage Server Upgrade Modal */}
      <Modal
        open={Boolean(stageTarget)}
        onClose={() => setStageTarget(null)}
        title={`Backup & Stage Admin Server v${stageTarget?.version ?? ''}`}
        description="Automatically creates a full encrypted DR backup before staging. Live server is NOT overwritten automatically."
        maxWidth="max-w-md"
        errorBanner={<FormErrorBanner message={actErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setStageTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={actBusy} onClick={() => void handleStageServer()}>
              {actBusy ? 'Backing up…' : 'Backup & Stage'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Backup Passphrase (Optional, 12+ chars)</label>
            <Input type="password" value={backupPass} onChange={(e) => setBackupPass(e.target.value)} placeholder="Leave blank to use local certs/.backup-key" />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input type="password" value={actReauth} onChange={(e) => setActReauth(e.target.value)} placeholder="Confirm your password" />
          </div>
        </div>
      </Modal>

      {/* Install Admin Server Update Modal (Password + 2FA + Automatic Backup + Auto-Rollback) */}
      <Modal
        open={Boolean(installTarget)}
        onClose={() => setInstallTarget(null)}
        title={`Install Admin Server Update · v${installTarget?.version ?? ''}`}
        description="Creates & verifies an encrypted full DR backup, stops the service safely, installs the signed update, verifies HTTPS/DB health, and auto-rolls back on any failure."
        maxWidth="max-w-lg"
        errorBanner={<FormErrorBanner message={actErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setInstallTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={actBusy} onClick={() => void handleInstallServerUpdate()}>
              <Server className="h-3.5 w-3.5" /> {actBusy ? 'Preparing…' : 'Install Update'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[11px] text-[var(--text-secondary)]">
            Preserves all administrator accounts, student records, computer enrollments, TLS certificates, permissions, LAN IP address, and configuration. The dashboard reconnects automatically after restart.
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Backup Passphrase (Optional, 12+ chars)</label>
            <Input type="password" value={backupPass} onChange={(e) => setBackupPass(e.target.value)} placeholder="Leave blank to use local certs/.backup-key" />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input type="password" value={actReauth} onChange={(e) => setActReauth(e.target.value)} placeholder="Confirm your password" />
          </div>
          {adminUser?.totpEnabled && (
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">6-Digit Authenticator Code (2FA) *</label>
              <Input value={installTotp} onChange={(e) => setInstallTotp(e.target.value)} placeholder="000000" maxLength={6} />
            </div>
          )}
          <label className="flex items-start gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-2.5 cursor-pointer">
            <input type="checkbox" checked={installConfirm} onChange={(e) => setInstallConfirm(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
            <span className="text-[11px]">
              I authorize automatic backup, temporary service restart, update installation, and automatic rollback if health checks fail.
            </span>
          </label>
        </div>
      </Modal>

      {/* Distribute Student Client Update Modal */}
      <Modal
        open={Boolean(distributeTarget)}
        onClose={() => setDistributeTarget(null)}
        title={
          distributeScope === 'selected'
            ? `Update ${selectedComputerIds.length} Selected PC(s) · v${distributeTarget?.version ?? ''}`
            : `Update All Computers · v${distributeTarget?.version ?? ''}`
        }
        description="Stages the verified package for offline LAN HTTPS download. Offline computers automatically receive it when back online."
        maxWidth="max-w-md"
        errorBanner={<FormErrorBanner message={actErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setDistributeTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={actBusy} onClick={() => void handleDistribute()}>Stage for LAN</Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[11px] text-[var(--text-secondary)]">
            {distributeScope === 'selected'
              ? `Targets ${selectedComputerIds.length} selected enrolled computer(s).`
              : `Targets all ${data?.computers.length ?? 0} non-revoked enrolled Windows client computer(s).`}{' '}
            Active student sessions are not interrupted; existing enrollment, accounts, and files are preserved.
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input type="password" value={actReauth} onChange={(e) => setActReauth(e.target.value)} placeholder="Confirm your password" />
          </div>
        </div>
      </Modal>

      {/* Retry Failed Updates Modal */}
      <Modal
        open={Boolean(retryTarget)}
        onClose={() => setRetryTarget(null)}
        title={`Retry Failed Updates · v${retryTarget?.version ?? ''}`}
        description="Re-queues all failed or rolled-back computers for offline LAN download."
        maxWidth="max-w-md"
        errorBanner={<FormErrorBanner message={actErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setRetryTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={actBusy} onClick={() => void handleRetryFailed()}>Retry Failed</Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input type="password" value={actReauth} onChange={(e) => setActReauth(e.target.value)} placeholder="Confirm your password" />
          </div>
        </div>
      </Modal>

      {/* Rollback Modal */}
      <Modal
        open={Boolean(rollbackTarget)}
        onClose={() => setRollbackTarget(null)}
        title={`Rollback ${rollbackTarget?.component === 'admin_server' ? 'Admin Server' : 'Student Client'} v${rollbackTarget?.version ?? ''}`}
        maxWidth="max-w-md"
        errorBanner={<FormErrorBanner message={actErr} />}
        footer={
          <>
            <Button variant="secondary" disabled={actBusy} onClick={() => setRollbackTarget(null)}>Cancel</Button>
            <Button variant="danger" disabled={actBusy} onClick={() => void handleRollback()}>Confirm Rollback</Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Reason (Optional)</label>
            <Input value={rbReason} onChange={(e) => setRbReason(e.target.value)} placeholder="e.g., Regression found during pilot" />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input type="password" value={actReauth} onChange={(e) => setActReauth(e.target.value)} placeholder="Confirm your password" />
          </div>
        </div>
      </Modal>
    </div>
  );
}
