import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Lock,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  liveApi,
  type BackupRecord,
  type DestinationVerification,
  type MigrationSessionRecord,
  type MigrationStepItem,
  type MigrationSummaryData,
  type ServerMgmtOverview,
  type TransferCategory,
} from '@/lib/liveApi';
import { downloadTextFile } from '@/lib/utils';
import { FieldError, FormErrorBanner, invalidFieldClass } from '@/components/ui/FormFeedback';
import { Badge, Button, Input, Modal, Toggle } from '@/components/ui/primitives';

const STEP_LABELS = [
  'Current Server',
  'New Admin PC',
  'Transfer Data',
  'Backup & Verify',
  'Confirm',
  'Progress',
  'Summary',
];

function fmtBytes(b: number | null | undefined) {
  if (!b) return '0 KB';
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / 1024).toFixed(1)} KB`;
}

export function TransferAdminPcWizard({
  open,
  onClose,
  overview,
  totpEnabled,
  onFinished,
}: {
  open: boolean;
  onClose: () => void;
  overview: ServerMgmtOverview;
  totpEnabled: boolean;
  onFinished: (msg: string) => void;
}) {
  const [step, setStep] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Step 2: New Admin PC
  const [targetIp, setTargetIp] = useState('');
  const [targetPort, setTargetPort] = useState(8443);
  const [pairingCode, setPairingCode] = useState('');
  const [expectedCertPin, setExpectedCertPin] = useState('');
  const [session, setSession] = useState<MigrationSessionRecord | null>(null);
  const [verification, setVerification] = useState<DestinationVerification | null>(null);

  // Step 3: Categories
  const [categories, setCategories] = useState<TransferCategory[]>([]);
  const [selectedCats, setSelectedCats] = useState<string[]>([]);

  // Step 4: Backup & Verification
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [preparedBackup, setPreparedBackup] = useState<BackupRecord | null>(null);
  const [offlineCount, setOfflineCount] = useState(overview.server.offlineComputers);

  // Step 5: Confirm
  const [adminPassword, setAdminPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(false);

  // Step 6 & 7: Real progress & summary
  const [liveSteps, setLiveSteps] = useState<MigrationStepItem[]>([]);
  const [summary, setSummary] = useState<MigrationSummaryData | null>(null);
  const [failedMsg, setFailedMsg] = useState('');

  useEffect(() => {
    if (open) {
      setStep(1);
      setError('');
      setBusy(false);
      setTargetIp('');
      setTargetPort(8443);
      setPairingCode('');
      setExpectedCertPin('');
      setSession(null);
      setVerification(null);
      setBackupPassphrase('');
      setPreparedBackup(null);
      setAdminPassword('');
      setTotpCode('');
      setConfirmChecked(false);
      setLiveSteps([]);
      setSummary(null);
      setFailedMsg('');
      liveApi
        .migrationSessions()
        .then((res) => {
          setCategories(res.categories);
          setSelectedCats(res.categories.map((c) => c.key));
        })
        .catch(() => {});
    }
  }, [open]);

  const handleVerifyDestination = async () => {
    setError('');
    if (!targetIp.trim() || !pairingCode.trim()) {
      setError('Enter the New Admin PC IP address and one-time pairing code.');
      return;
    }
    setBusy(true);
    try {
      const res = await liveApi.verifyMigrationDestination({
        targetIp: targetIp.trim(),
        targetPort: Number(targetPort),
        pairingCode: pairingCode.trim().toUpperCase(),
        expectedCertFingerprint: expectedCertPin.trim() || undefined,
      });
      setSession(res.session);
      setVerification(res.verification);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify destination server.');
    } finally {
      setBusy(false);
    }
  };

  const handlePrepareBackup = async () => {
    setError('');
    if (!session) {
      setError('Verify the destination server first.');
      return;
    }
    if (backupPassphrase.length < 12) {
      setError('Enter a backup encryption passphrase of at least 12 characters.');
      return;
    }
    setBusy(true);
    try {
      const res = await liveApi.prepareMigrationBackup({
        sessionId: session.id,
        selectedCategories: selectedCats,
        passphrase: backupPassphrase,
      });
      setPreparedBackup(res.backup);
      setOfflineCount(res.offlineComputersCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create encrypted backup.');
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteMigration = async () => {
    setError('');
    if (!session || !preparedBackup) return;
    if (!adminPassword) {
      setError('Enter your Super Admin password to authorize the server transfer.');
      return;
    }
    if (totpEnabled && totpCode.trim().length !== 6) {
      setError('Enter your 6-digit authenticator code.');
      return;
    }
    if (!confirmChecked) {
      setError('Check the confirmation box before starting the transfer.');
      return;
    }

    setStep(6);
    setBusy(true);
    setFailedMsg('');
    setLiveSteps([
      { key: 'start', label: 'Running encrypted server transfer…', status: 'pending' },
    ]);
    try {
      const res = await liveApi.executeMigration({
        sessionId: session.id,
        passphrase: backupPassphrase,
        confirmTransfer: true,
        destinationApproved: Boolean(verification?.destinationApproved),
        reauthPassword: adminPassword,
        ...(totpEnabled ? { reauthTotpCode: totpCode.trim() } : {}),
      });
      setLiveSteps(res.steps);
      setSummary(res.summary);
      setBackupPassphrase('');
      setAdminPassword('');
      setTotpCode('');
      setStep(7);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Migration failed.';
      setFailedMsg(msg);
      setError(msg);
      setLiveSteps((prev) => [
        ...prev.filter((s) => s.key !== 'start'),
        { key: 'failed', label: 'Transfer failed', status: 'failed', detail: msg },
      ]);
      setStep(7);
    } finally {
      setBusy(false);
    }
  };

  const downloadReport = () => {
    const lines = [
      'SMBM LAB MANAGER — Admin PC Transfer Report',
      `Generated: ${new Date().toISOString()}`,
      `Result   : ${summary ? 'SUCCESSFUL' : 'FAILED'}`,
      `Old URL  : ${overview.server.serverUrl}`,
      `New URL  : ${summary?.newServerUrl ?? verification?.destinationUrl ?? '—'}`,
      `Duration : ${summary ? `${(summary.durationMs / 1000).toFixed(2)}s` : '—'}`,
      `Reconnected: ${summary?.reconnectedComputers ?? 0}`,
      `Offline    : ${summary?.offlineComputers ?? offlineCount}`,
      `Client Notice: ${summary?.clientUpdateNotice ?? overview.clientCompatibility.honestNotice}`,
      '',
      'Steps:',
      ...liveSteps.map((s) => `- [${s.status.toUpperCase()}] ${s.label}${s.detail ? ` — ${s.detail}` : ''}`),
      ...(failedMsg ? ['', `Error: ${failedMsg}`] : []),
    ];
    downloadTextFile('smbm-migration-report.txt', lines.join('\r\n'), 'text/plain;charset=utf-8');
  };

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title="Transfer Admin PC"
      description="Guided 7-step transfer to move SMBM LAB MANAGER to a replacement Windows 11 Pro computer."
      maxWidth="max-w-3xl"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        step < 6 ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
            {step > 1 && (
              <Button variant="secondary" disabled={busy} onClick={() => { setError(''); setStep((s) => s - 1); }}>
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </Button>
            )}
            {step < 5 && (
              <Button
                variant="primary"
                disabled={
                  busy ||
                  (step === 2 && !verification) ||
                  (step === 4 && !preparedBackup)
                }
                onClick={() => { setError(''); setStep((s) => s + 1); }}
              >
                Next <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            )}
            {step === 5 && (
              <Button variant="danger" disabled={busy || !confirmChecked} onClick={() => void handleExecuteMigration()}>
                Confirm Server Transfer
              </Button>
            )}
          </>
        ) : step === 7 ? (
          <>
            <Button variant="secondary" onClick={downloadReport}>
              <Download className="h-3.5 w-3.5" /> Download Migration Report
            </Button>
            {summary?.newServerUrl && (
              <a
                href={summary.newServerUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--card-elevated)] px-3.5 text-sm font-medium"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Open New Dashboard
              </a>
            )}
            {!summary && session && (
              <Button
                variant="danger"
                onClick={async () => {
                  try {
                    await liveApi.rollbackMigration({ sessionId: session.id, confirmOtherServerOffline: true });
                    onFinished('Rolled back migration and kept current server active.');
                    onClose();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Rollback failed.');
                  }
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Rollback
              </Button>
            )}
            <Button variant="primary" onClick={() => { onFinished(summary ? 'Server transfer completed.' : 'Migration wizard closed.'); onClose(); }}>
              Finish
            </Button>
          </>
        ) : (
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" /> Transfer in progress — do not close this window…
          </div>
        )
      }
    >
      <div className="space-y-5 text-xs">
        {/* Horizontal 7-Step Progress Stepper */}
        <div className="grid grid-cols-7 gap-1.5">
          {STEP_LABELS.map((label, idx) => {
            const num = idx + 1;
            const active = num === step;
            const done = num < step;
            return (
              <div key={label} className="flex flex-col items-center text-center gap-1">
                <div
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold transition-colors ${
                    done
                      ? 'bg-[#34C759] text-white'
                      : active
                        ? 'bg-[#007AFF] text-white shadow-sm'
                        : 'bg-[var(--bg)] border border-[var(--border)] text-[var(--text-muted)]'
                  }`}
                >
                  {done ? <CheckCircle2 className="h-4 w-4" /> : num}
                </div>
                <span className={`text-[9.5px] leading-tight ${active ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}`}>
                  {label}
                </span>
              </div>
            );
          })}
        </div>

        {/* STEP 1 — Current Server */}
        {step === 1 && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {[
                { label: 'Computer Name', value: overview.server.computerName },
                { label: 'Current Server IP', value: overview.server.currentIp },
                { label: 'Server Health', value: overview.server.serverStatus === 'active' ? 'Healthy · Active' : 'Standby' },
                { label: 'Connected Computers', value: String(overview.server.connectedComputers) },
                { label: 'Registered Computers', value: String(overview.server.registeredComputers) },
                { label: 'Student Records', value: String(overview.server.totalStudents) },
                { label: 'Database Size', value: fmtBytes(overview.server.dbSizeBytes) },
              ].map((item) => (
                <div key={item.label} className="rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="text-[10.5px] text-[var(--text-muted)]">{item.label}</div>
                  <div className="text-sm font-semibold mt-0.5 tabular-nums">{item.value}</div>
                </div>
              ))}
            </div>
            {overview.clientCompatibility.updateRequiredCount > 0 && (
              <div className="flex gap-2.5 rounded-[12px] border border-[#FF9500]/40 bg-[#FF9500]/10 p-3 text-[11px]">
                <AlertTriangle className="h-4 w-4 text-[#FF9500] shrink-0 mt-0.5" />
                <span>{overview.clientCompatibility.honestNotice}</span>
              </div>
            )}
          </div>
        )}

        {/* STEP 2 — New Admin PC */}
        {step === 2 && (
          <div className="space-y-3">
            <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[11px] text-[var(--text-secondary)]">
              On the <strong>New Admin PC</strong>, open <strong>Server Management → Enable Receive Mode</strong> to generate a one-time pairing code (valid 15 min).
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">New Admin PC IP Address *</label>
                <Input
                  value={targetIp}
                  onChange={(e) => setTargetIp(e.target.value)}
                  placeholder="e.g., 192.168.0.230"
                  className="font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Server Port *</label>
                <Input type="number" min={1024} max={65535} value={targetPort} onChange={(e) => setTargetPort(Number(e.target.value))} className="font-mono" />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">One-Time Migration Pairing Code *</label>
                <Input
                  value={pairingCode}
                  onChange={(e) => setPairingCode(e.target.value.toUpperCase())}
                  placeholder="MIG-XXXX-XXXX"
                  className="font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Destination Cert SHA-256 Pin (Recommended)</label>
                <Input
                  value={expectedCertPin}
                  onChange={(e) => setExpectedCertPin(e.target.value)}
                  placeholder="AA:BB:CC:..."
                  className="font-mono text-[10.5px]"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleVerifyDestination()}>
                <ShieldCheck className="h-3.5 w-3.5" /> {busy ? 'Verifying…' : 'Verify New Server'}
              </Button>
            </div>
            {verification && (
              <div className="rounded-[12px] border border-[#34C759]/35 bg-[#34C759]/10 p-3.5 space-y-1.5">
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-[#16a34a]" /> Destination Verified: {verification.destinationHostname} ({verification.destinationUrl})
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px] text-[var(--text-secondary)]">
                  <div>Version compatible: <strong>{verification.versionCompatible ? 'Yes' : 'No'}</strong> ({verification.destinationVersion})</div>
                  <div>Database compatible: <strong>{verification.databaseCompatible ? 'Yes' : 'No'}</strong></div>
                  <div>Storage ready: <strong>{verification.storageOk ? 'Yes' : 'Low'}</strong> ({fmtBytes(verification.freeStorageBytes)} free)</div>
                  <div>Approved by: <strong>{verification.approvedBy || 'Destination Admin'}</strong></div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 3 — Select Transfer Data */}
        {step === 3 && (
          <div className="space-y-2.5">
            <p className="text-[11px] text-[var(--text-secondary)]">
              Required integrity categories stay locked on. Plaintext passwords are never transferred. Old browser sessions are invalidated after transfer completes.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {categories.map((cat) => {
                const checked = cat.required || selectedCats.includes(cat.key);
                return (
                  <div key={cat.key} className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
                    <div>
                      <div className="font-medium flex items-center gap-1.5">
                        {cat.required && <Lock className="h-3 w-3 text-[#007AFF]" />}
                        {cat.label}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">{cat.required ? 'Required' : 'Optional'}</div>
                    </div>
                    <Toggle
                      checked={checked}
                      disabled={cat.required}
                      label={cat.label}
                      onChange={(next) =>
                        setSelectedCats((prev) =>
                          next ? [...new Set([...prev, cat.key])] : prev.filter((k) => k !== cat.key),
                        )
                      }
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* STEP 4 — Backup and Verification */}
        {step === 4 && (
          <div className="space-y-3">
            <p className="text-[11px] text-[var(--text-secondary)]">
              Before any data is transferred, an encrypted backup (<code>.smbmbak</code>) is created and verified so neither server can lose data.
            </p>
            <div className="flex flex-wrap gap-2 items-end">
              <div className="flex-1 min-w-[220px]">
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Encryption Passphrase (min 12 chars) *</label>
                <Input
                  type="password"
                  value={backupPassphrase}
                  onChange={(e) => setBackupPassphrase(e.target.value)}
                  placeholder="Keep this passphrase safe for recovery"
                  className={invalidFieldClass(Boolean(error && backupPassphrase.length < 12))}
                />
                <FieldError message={backupPassphrase && backupPassphrase.length < 12 ? 'At least 12 characters required.' : null} />
              </div>
              <Button variant="primary" size="sm" disabled={busy || backupPassphrase.length < 12} onClick={() => void handlePrepareBackup()}>
                {busy ? 'Creating Backup…' : 'Create & Verify Backup'}
              </Button>
            </div>
            {preparedBackup && (
              <div className="rounded-[12px] border border-[#34C759]/35 bg-[#34C759]/10 p-3.5 space-y-1.5">
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-[#16a34a]" /> Backup Ready &amp; Verified
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px]">
                  <div>File: <strong className="font-mono">{preparedBackup.fileName}</strong></div>
                  <div>Size: <strong>{fmtBytes(preparedBackup.sizeBytes)}</strong></div>
                  <div>Integrity: <strong>Verified</strong></div>
                  <div>Offline student PCs: <strong>{offlineCount}</strong></div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 5 — Confirm Migration */}
        {step === 5 && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Current Server (Will switch to Standby)</div>
                <div className="font-semibold mt-1">{overview.server.computerName}</div>
                <div className="font-mono text-[11px]">{overview.server.serverUrl}</div>
              </div>
              <div className="rounded-[12px] border border-[#007AFF]/35 bg-[#007AFF]/8 p-3">
                <div className="text-[10px] uppercase tracking-wider text-[#007AFF]">New Admin PC (Will become Active)</div>
                <div className="font-semibold mt-1">{verification?.destinationHostname}</div>
                <div className="font-mono text-[11px]">{verification?.destinationUrl}</div>
              </div>
            </div>

            <div className="flex gap-2.5 rounded-[12px] border border-[#FF9500]/40 bg-[#FF9500]/12 p-3 font-medium text-[#92400e] dark:text-[#ffd60a]">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>Administrative services may be temporarily unavailable during this transfer.</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
                <Input type="password" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} autoComplete="current-password" />
              </div>
              {totpEnabled && (
                <div>
                  <label className="block mb-1 font-medium text-[var(--text-secondary)]">6-Digit Authenticator Code *</label>
                  <Input value={totpCode} onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="000000" className="font-mono" />
                </div>
              )}
            </div>

            <label className="flex items-start gap-2.5 rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg)] p-3 cursor-pointer">
              <input type="checkbox" checked={confirmChecked} onChange={(e) => setConfirmChecked(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#007AFF]" />
              <span className="text-[11px]">
                I confirm destination approval has been verified and authorize transferring SMBM LAB MANAGER to <strong>{verification?.destinationUrl}</strong>.
              </span>
            </label>
          </div>
        )}

        {/* STEP 6 — Real Progress */}
        {step === 6 && (
          <div className="space-y-2 py-2">
            {liveSteps.map((s) => (
              <div key={s.key} className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
                <div className="flex items-center gap-2 font-medium">
                  {s.status === 'completed' && <CheckCircle2 className="h-4 w-4 text-[#34C759]" />}
                  {s.status === 'partial' && <AlertTriangle className="h-4 w-4 text-[#FF9500]" />}
                  {s.status === 'failed' && <XCircle className="h-4 w-4 text-[#FF3B30]" />}
                  {s.status === 'pending' && <Loader2 className="h-4 w-4 animate-spin text-[#007AFF]" />}
                  {s.label}
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">{s.detail}</span>
              </div>
            ))}
          </div>
        )}

        {/* STEP 7 — Summary */}
        {step === 7 && (
          <div className="space-y-4">
            <div className={`rounded-[14px] border p-4 flex items-center gap-3 ${summary ? 'border-[#34C759]/40 bg-[#34C759]/10' : 'border-[#FF3B30]/40 bg-[#FF3B30]/10'}`}>
              {summary ? <CheckCircle2 className="h-7 w-7 text-[#34C759]" /> : <XCircle className="h-7 w-7 text-[#FF3B30]" />}
              <div>
                <div className="text-sm font-semibold">{summary ? 'Migration Successful' : 'Migration Failed'}</div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {summary ? `New Admin Server: ${summary.newServerUrl} · Duration ${(summary.durationMs / 1000).toFixed(2)}s` : failedMsg}
                </div>
              </div>
            </div>

            {summary && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="text-[10px] text-[var(--text-muted)]">Transferred PCs</div>
                  <div className="text-lg font-semibold tabular-nums">{summary.transferredCounts?.computers ?? 0}</div>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="text-[10px] text-[var(--text-muted)]">Students</div>
                  <div className="text-lg font-semibold tabular-nums">{summary.transferredCounts?.students ?? 0}</div>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="text-[10px] text-[var(--text-muted)]">Online / Reconnected</div>
                  <div className="text-lg font-semibold tabular-nums text-[#34C759]">{summary.reconnectedComputers}</div>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div className="text-[10px] text-[var(--text-muted)]">Offline Awaiting</div>
                  <div className="text-lg font-semibold tabular-nums text-[#FF9500]">{summary.offlineComputers}</div>
                </div>
              </div>
            )}

            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {liveSteps.map((s) => (
                <div key={s.key} className="flex items-center justify-between text-[11px] px-2 py-1 border-b border-[var(--border)]">
                  <span className="font-medium">{s.label}</span>
                  <Badge tone={s.status === 'completed' ? 'online' : s.status === 'partial' ? 'warning' : 'danger'}>
                    {s.status}
                  </Badge>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
