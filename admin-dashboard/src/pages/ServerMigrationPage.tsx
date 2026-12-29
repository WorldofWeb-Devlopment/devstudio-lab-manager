import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Network,
  Radio,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldBan,
  ShieldCheck,
} from 'lucide-react';
import { liveApi, type ApiError, type ServerMgmtOverview } from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { FormErrorBanner } from '@/components/ui/FormFeedback';
import { ReauthModal } from '@/components/ui/ReauthModal';
import { ChangeServerIpModal } from '@/components/server/ChangeServerIpModal';
import { TransferAdminPcWizard } from '@/components/server/TransferAdminPcWizard';
import { BackupRestorePanel } from '@/components/server/BackupRestorePanel';
import { RollbackRecoveryPanel } from '@/components/server/RollbackRecoveryPanel';
import { Badge, Button, Card, PageHeader } from '@/components/ui/primitives';

type MgmtView = 'hub' | 'backups' | 'recovery';

function fmtBytes(b: number | null | undefined) {
  if (!b) return '0 KB';
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / 1024).toFixed(1)} KB`;
}

export function ServerMigrationPage() {
  const { adminUser } = useLiveStore();
  const [view, setView] = useState<MgmtView>('hub');
  const [overview, setOverview] = useState<ServerMgmtOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [ipModalOpen, setIpModalOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [pairingCodeShown, setPairingCodeShown] = useState<{ code: string; expiresAtIso: string } | null>(null);
  const [copiedPin, setCopiedPin] = useState(false);
  const [pendingReauth, setPendingReauth] = useState<(() => Promise<void>) | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((c) => (c === msg ? '' : c)), 5000);
  };

  const loadOverview = useCallback(async () => {
    if (adminUser?.role !== 'SUPER_ADMIN') return;
    setError('');
    try {
      const res = await liveApi.serverMgmtOverview();
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Server Management status.');
    } finally {
      setLoading(false);
    }
  }, [adminUser?.role]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  if (adminUser?.role !== 'SUPER_ADMIN') {
    return (
      <div className="space-y-5">
        <PageHeader title="Server Management" description="Super Admin exclusive module." />
        <Card className="p-10 text-center space-y-3 rounded-[18px]">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] bg-[#FF3B30]/12 text-[#FF3B30]">
            <ShieldBan className="h-6 w-6" />
          </div>
          <h2 className="text-base font-semibold">Super Admin Access Required</h2>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            Server IP changes, transfers, backups, and recovery are exclusive to the Super Admin.
          </p>
        </Card>
      </div>
    );
  }

  const runWithReauth = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'REAUTH_REQUIRED' || apiErr.code === 'REAUTH_FAILED') {
        setPendingReauth(() => fn);
        return;
      }
      setError(apiErr.message || 'Operation failed.');
    }
  };

  const toggleReceiveMode = async (enable: boolean) => {
    await runWithReauth(async () => {
      const res = await liveApi.setReceiveMode({ enable, ttlMinutes: 15 });
      if (res.enabled && res.pairingCode && res.expiresAtIso) {
        setPairingCodeShown({ code: res.pairingCode, expiresAtIso: res.expiresAtIso });
        showToast('Receive Mode enabled on this PC for 15 minutes.');
      } else {
        setPairingCodeShown(null);
        showToast('Receive Mode disabled.');
      }
      await loadOverview();
    });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={
          view === 'backups'
            ? 'Backup & Restore'
            : view === 'recovery'
              ? 'Rollback & Recovery'
              : 'Server Management'
        }
        description={
          view === 'backups'
            ? 'Create encrypted backups, configure automatic schedules, and safely preview restores.'
            : view === 'recovery'
              ? 'Safely restore previous settings, recover from backups, or reactivate your original Admin PC.'
              : 'Manage your school lab server IP, Admin PC transfers, backups, and recovery in plain language.'
        }
        actions={
          <>
            {view !== 'hub' && (
              <Button size="sm" variant="secondary" onClick={() => setView('hub')}>
                <ArrowLeft className="h-3.5 w-3.5" /> Back to Server Management
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => void loadOverview()}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
          </>
        }
      />

      {toast && (
        <div className="rounded-[12px] border border-[#34C759]/35 bg-[#34C759]/10 px-4 py-2.5 text-xs font-medium text-[#15803d] dark:text-[#30d158] flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" /> {toast}
        </div>
      )}
      <FormErrorBanner message={error} />

      {view === 'backups' && (
        <BackupRestorePanel
          totpEnabled={Boolean(adminUser.totpEnabled)}
          onNotify={(msg) => {
            showToast(msg);
            void loadOverview();
          }}
        />
      )}

      {view === 'recovery' && (
        <RollbackRecoveryPanel
          totpEnabled={Boolean(adminUser.totpEnabled)}
          onNotify={(msg) => {
            showToast(msg);
            void loadOverview();
          }}
        />
      )}

      {view === 'hub' && (
        <>
          {/* Simple Current Server Information Card */}
          <Card className="p-6 rounded-[18px] space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-[14px] bg-[#007AFF]/12 text-[#007AFF]">
                  <Server className="h-5.5 w-5.5" />
                </div>
                <div>
                  <h2 className="text-[15px] font-semibold">Current Server Information</h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    {overview ? `${overview.server.computerName} · ${overview.server.serverUrl}` : 'Loading server details…'}
                  </p>
                </div>
              </div>
              {overview && (
                <Badge tone={overview.server.serverStatus === 'active' ? 'online' : 'warning'}>
                  <Radio className="h-3 w-3" />
                  {overview.server.serverStatus === 'active' ? 'Online · Active Server' : 'Standby Mode'}
                </Badge>
              )}
            </div>

            {loading || !overview ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">Loading current server overview…</div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
                {[
                  { label: 'Computer Name', value: overview.server.computerName },
                  { label: 'Current IP Address', value: overview.server.currentIp, mono: true },
                  { label: 'Server Port', value: String(overview.server.serverPort), mono: true },
                  { label: 'Connected Computers', value: String(overview.server.connectedComputers), tone: 'text-[#34C759]' },
                  { label: 'Registered Computers', value: String(overview.server.registeredComputers) },
                  { label: 'Total Students', value: String(overview.server.totalStudents) },
                  {
                    label: 'Last Successful Backup',
                    value: overview.server.lastSuccessfulBackup
                      ? new Date(overview.server.lastSuccessfulBackup).toLocaleDateString()
                      : 'Not yet backed up',
                  },
                  { label: 'Database Size', value: fmtBytes(overview.server.dbSizeBytes) },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
                    <div className="text-[10.5px] text-[var(--text-muted)]">{stat.label}</div>
                    <div className={`text-[15px] font-semibold mt-1 tabular-nums truncate ${stat.mono ? 'font-mono text-[13px]' : ''} ${stat.tone ?? ''}`}>
                      {stat.value}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Four Large Apple-Inspired Action Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => setIpModalOpen(true)}
              disabled={!overview}
              className="group text-left rounded-[18px] border border-[var(--border)] bg-[var(--card)] p-6 shadow-sm transition-all hover:border-[#007AFF]/50 hover:shadow-md cursor-pointer disabled:opacity-50"
            >
              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-[#007AFF]/12 text-[#007AFF] group-hover:scale-105 transition-transform">
                  <Network className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">Change Server IP</h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Validate a new LAN IPv4 address, verify compatibility, create a safety backup, and prepare updated settings.
                  </p>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setTransferOpen(true)}
              disabled={!overview}
              className="group text-left rounded-[18px] border border-[var(--border)] bg-[var(--card)] p-6 shadow-sm transition-all hover:border-[#34C759]/50 hover:shadow-md cursor-pointer disabled:opacity-50"
            >
              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-[#34C759]/12 text-[#34C759] group-hover:scale-105 transition-transform">
                  <ArrowLeftRight className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">Transfer Admin PC</h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Move SMBM LAB MANAGER to a replacement Windows 11 Pro computer using our guided 7-step wizard.
                  </p>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setView('backups')}
              className="group text-left rounded-[18px] border border-[var(--border)] bg-[var(--card)] p-6 shadow-sm transition-all hover:border-[#FF9500]/50 hover:shadow-md cursor-pointer"
            >
              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-[#FF9500]/12 text-[#FF9500] group-hover:scale-105 transition-transform">
                  <Archive className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">Backup &amp; Restore</h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Create encrypted snapshots, manage Daily/Weekly/Monthly schedules, and preview restores safely.
                  </p>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setView('recovery')}
              className="group text-left rounded-[18px] border border-[var(--border)] bg-[var(--card)] p-6 shadow-sm transition-all hover:border-[#FF3B30]/50 hover:shadow-md cursor-pointer"
            >
              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-[#FF3B30]/12 text-[#FF3B30] group-hover:scale-105 transition-transform">
                  <RotateCcw className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">Rollback &amp; Recovery</h3>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Restore previous settings or database backups, cancel pending transfers, or reactivate your original server.
                  </p>
                </div>
              </div>
            </button>
          </div>

          {/* Receive Mode Pairing Card (for Replacement Admin PC) */}
          <Card className="p-5 rounded-[18px] space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">Using this PC as the New Replacement Admin PC?</h3>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Turn on Receive Mode to generate a one-time pairing code so your old Admin Server can transfer data securely.
                </p>
              </div>
              {overview?.receiveMode.enabled ? (
                <Button size="sm" variant="danger" onClick={() => void toggleReceiveMode(false)}>
                  Disable Receive Mode
                </Button>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => void toggleReceiveMode(true)}>
                  Enable Receive Mode
                </Button>
              )}
            </div>
            {pairingCodeShown && (
              <div className="rounded-[12px] border border-[#34C759]/35 bg-[#34C759]/10 p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[10.5px] font-medium text-[#15803d] dark:text-[#30d158]">One-Time Pairing Code (shown once)</div>
                  <div className="font-mono text-base font-bold tracking-wider">{pairingCodeShown.code}</div>
                  <div className="text-[10px] text-[var(--text-muted)]">Expires {new Date(pairingCodeShown.expiresAtIso).toLocaleTimeString()}</div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    navigator.clipboard?.writeText(pairingCodeShown.code);
                    showToast('Pairing code copied.');
                  }}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy Code
                </Button>
              </div>
            )}
          </Card>

          {/* Collapsible Advanced Details */}
          {overview && (
            <Card className="p-0 overflow-hidden rounded-[18px]">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="w-full px-5 py-3.5 flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg)]/60 cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#007AFF]" /> Advanced Details (Technical)
                </span>
                {advancedOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
              {advancedOpen && (
                <div className="border-t border-[var(--border)] p-5 space-y-4 text-xs">
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                      <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Server UUID</div>
                      <div className="font-mono text-[11px] mt-0.5 break-all">{overview.advanced.serverUuid}</div>
                    </div>
                    <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                      <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Encryption / Storage</div>
                      <div className="font-medium mt-0.5">{overview.advanced.encryptionAlgorithm}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">{overview.advanced.dbEngine} · {overview.advanced.dbFileName}</div>
                    </div>
                    <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                      <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">TLS Status</div>
                      <div className="font-medium mt-0.5">
                        {overview.advanced.tlsEnabled ? `Valid (${overview.advanced.certDaysRemaining}d remaining)` : 'Disabled'}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">Epoch #{overview.advanced.activeEpoch} · Covers IP: {overview.advanced.certCoversCurrentIp ? 'Yes' : 'No'}</div>
                    </div>
                  </div>
                  {overview.advanced.certFingerprintSha256 && (
                    <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">TLS Certificate SHA-256 Fingerprint</div>
                        <div className="font-mono text-[10.5px] break-all mt-0.5">{overview.advanced.certFingerprintSha256}</div>
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          navigator.clipboard?.writeText(overview.advanced.certFingerprintSha256 || '');
                          setCopiedPin(true);
                          setTimeout(() => setCopiedPin(false), 2000);
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" /> {copiedPin ? 'Copied' : 'Copy'}
                      </Button>
                    </div>
                  )}

                  {/* Honest Client Migration Compatibility Notice */}
                  <div className="rounded-[12px] border border-[#FF9500]/35 bg-[#FF9500]/10 p-3.5 flex gap-2.5 text-[11px]">
                    <AlertTriangle className="h-4 w-4 text-[#FF9500] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="font-semibold">Student Client Migration Compatibility</div>
                      <p className="text-[var(--text-secondary)]">{overview.clientCompatibility.honestNotice}</p>
                      <div className="text-[10.5px] text-[var(--text-muted)]">
                        Enrolled: {overview.clientCompatibility.totalEnrolled} · Update required: {overview.clientCompatibility.updateRequiredCount} · Offline: {overview.clientCompatibility.offlineCount} · Automatic migration requires client v{overview.clientCompatibility.minimumAutoMigrationVersion}+
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </Card>
          )}
        </>
      )}

      {overview && (
        <>
          <ChangeServerIpModal
            open={ipModalOpen}
            onClose={() => setIpModalOpen(false)}
            currentIp={overview.server.currentIp}
            currentPort={overview.server.serverPort}
            detectedLocalIps={overview.server.detectedLocalIps}
            totpEnabled={Boolean(adminUser.totpEnabled)}
            onApplied={(msg) => {
              showToast(msg);
              void loadOverview();
            }}
          />
          <TransferAdminPcWizard
            open={transferOpen}
            onClose={() => setTransferOpen(false)}
            overview={overview}
            totpEnabled={Boolean(adminUser.totpEnabled)}
            onFinished={(msg) => {
              showToast(msg);
              void loadOverview();
            }}
          />
        </>
      )}

      <ReauthModal
        open={Boolean(pendingReauth)}
        totpEnabled={Boolean(adminUser.totpEnabled)}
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
