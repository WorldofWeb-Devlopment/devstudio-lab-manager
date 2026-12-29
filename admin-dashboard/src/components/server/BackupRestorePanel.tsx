import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Clock,
  Download,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  liveApi,
  type ApiError,
  type BackupRecord,
  type BackupScheduleSettings,
  type BackupValidationResult,
} from '@/lib/liveApi';
import { FormErrorBanner } from '@/components/ui/FormFeedback';
import { ReauthModal } from '@/components/ui/ReauthModal';
import { Badge, Button, Card, Input, Select, Toggle } from '@/components/ui/primitives';

function fmtBytes(b: number | null | undefined) {
  if (!b) return '0 KB';
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / 1024).toFixed(1)} KB`;
}

export function BackupRestorePanel({
  totpEnabled,
  onNotify,
}: {
  totpEnabled: boolean;
  onNotify: (msg: string) => void;
}) {
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [settings, setSettings] = useState<BackupScheduleSettings | null>(null);
  const [freeDisk, setFreeDisk] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [pendingReauth, setPendingReauth] = useState<(() => Promise<void>) | null>(null);

  // Create backup form
  const [backupType, setBackupType] = useState<'database_only' | 'full_dr'>('database_only');
  const [passphrase, setPassphrase] = useState('');
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);

  // Restore preview / dry run
  const [fileText, setFileText] = useState('');
  const [fileName, setFileName] = useState('');
  const [restorePass, setRestorePass] = useState('');
  const [validation, setValidation] = useState<BackupValidationResult | null>(null);
  const [confirmStage, setConfirmStage] = useState(false);
  const [stagedInfo, setStagedInfo] = useState<string[] | null>(null);

  const loadBackups = useCallback(async () => {
    setError('');
    try {
      const res = await liveApi.backupsList();
      setBackups(res.backups);
      setSettings(res.settings);
      setFreeDisk(res.freeDiskBytes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load backup records.');
    }
  }, []);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  const runWithReauth = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'REAUTH_REQUIRED' || apiErr.code === 'REAUTH_FAILED') {
        setPendingReauth(() => fn);
        return;
      }
      setError(apiErr.message || 'Backup operation failed.');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (passphrase.length < 12) {
      setError('Backup passphrase must be at least 12 characters.');
      return;
    }
    setCreating(true);
    try {
      await runWithReauth(async () => {
        const res = await liveApi.createBackup({ backupType, passphrase, notes });
        setPassphrase('');
        setNotes('');
        onNotify(`Created encrypted backup: ${res.backup.fileName}`);
        await loadBackups();
      });
    } finally {
      setCreating(false);
    }
  };

  const handleSaveSchedule = async () => {
    if (!settings) return;
    await runWithReauth(async () => {
      await liveApi.updateBackupSettings({
        enabled: settings.enabled,
        frequency: settings.frequency,
        time: settings.time,
        dayOfWeek: settings.dayOfWeek,
        dayOfMonth: settings.dayOfMonth,
        customIntervalHours: settings.customIntervalHours,
        retentionCount: settings.retentionCount,
        destinationDir: settings.destinationDir,
        includePrivateKeys: settings.includePrivateKeys,
      });
      onNotify('Saved automatic backup settings.');
      await loadBackups();
    });
  };

  return (
    <div className="space-y-5">
      <FormErrorBanner message={error} />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Create Backup */}
        <Card className="p-5 space-y-4 rounded-[18px]">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Archive className="h-4 w-4 text-[#007AFF]" /> Create Encrypted Backup
            </h3>
            {freeDisk !== null && <Badge tone="neutral">{fmtBytes(freeDisk)} free</Badge>}
          </div>
          <form onSubmit={handleCreate} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setBackupType('database_only')}
                className={`rounded-[12px] border p-3 text-left transition-all cursor-pointer ${
                  backupType === 'database_only' ? 'border-[#007AFF] bg-[#007AFF]/10' : 'border-[var(--border)] bg-[var(--bg)]'
                }`}
              >
                <div className="font-semibold">Database-Only</div>
                <div className="text-[10.5px] text-[var(--text-muted)] mt-0.5">Computers, students, accounts, logs &amp; settings</div>
              </button>
              <button
                type="button"
                onClick={() => setBackupType('full_dr')}
                className={`rounded-[12px] border p-3 text-left transition-all cursor-pointer ${
                  backupType === 'full_dr' ? 'border-[#007AFF] bg-[#007AFF]/10' : 'border-[var(--border)] bg-[var(--bg)]'
                }`}
              >
                <div className="font-semibold">Complete Disaster Recovery</div>
                <div className="text-[10.5px] text-[var(--text-muted)] mt-0.5">Includes TLS key &amp; 2FA master key</div>
              </button>
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Encryption Passphrase (min 12 chars) *</label>
              <Input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="Stored nowhere — keep safe offline" required />
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Notes (Optional)</label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g., Before semester update" />
            </div>
            <Button type="submit" variant="primary" disabled={creating || passphrase.length < 12}>
              <Download className="h-3.5 w-3.5" /> {creating ? 'Encrypting Backup…' : 'Create Backup (.smbmbak)'}
            </Button>
          </form>
        </Card>

        {/* Restore Backup (Dry Run + Stage) */}
        <Card className="p-5 space-y-4 rounded-[18px]">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Upload className="h-4 w-4 text-[#007AFF]" /> Restore Backup (Preview &amp; Dry Run)
          </h3>
          <div className="space-y-3 text-xs">
            <input
              type="file"
              accept=".smbmbak,.json"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setFileName(f.name);
                setFileText(await f.text());
                setValidation(null);
                setStagedInfo(null);
              }}
              className="block w-full text-xs text-[var(--text-secondary)] file:mr-3 file:rounded-[8px] file:border file:border-[var(--border)] file:bg-[var(--bg)] file:px-3 file:py-1.5 file:text-xs file:font-medium cursor-pointer"
            />
            {fileName && <div className="text-[10.5px] text-[var(--text-muted)]">Selected: {fileName}</div>}
            <Input type="password" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} placeholder="Backup passphrase" />
            <Button
              size="sm"
              variant="secondary"
              disabled={!fileText || !restorePass}
              onClick={() =>
                void runWithReauth(async () => {
                  const res = await liveApi.validateBackup({ backupEnvelope: fileText, passphrase: restorePass });
                  setValidation(res);
                  onNotify('Dry-run validation succeeded (live database untouched).');
                })
              }
            >
              <ShieldCheck className="h-3.5 w-3.5" /> Dry-Run Validate
            </Button>
            {validation && (
              <div className="rounded-[12px] border border-[#34C759]/35 bg-[#34C759]/10 p-3 space-y-2">
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-[#16a34a]" /> Valid Backup · {validation.counts.computers} PCs, {validation.counts.students} Students
                </div>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input type="checkbox" checked={confirmStage} onChange={(e) => setConfirmStage(e.target.checked)} className="mt-0.5 accent-[#007AFF]" />
                  <span className="text-[11px]">Stage safely to <code>.restore-staged</code> without overwriting the live DB.</span>
                </label>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={!confirmStage}
                  onClick={() =>
                    void runWithReauth(async () => {
                      const res = await liveApi.stageBackupRestore({
                        backupEnvelope: fileText,
                        passphrase: restorePass,
                        confirmRestore: true,
                        allowStageWhileActive: true,
                      });
                      setStagedInfo(res.instructions);
                      onNotify(`Staged restore file: ${res.stagedFile}`);
                    })
                  }
                >
                  Stage Restore Backup
                </Button>
              </div>
            )}
            {stagedInfo && (
              <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 space-y-1 text-[11px]">
                {stagedInfo.map((line) => <div key={line}>{line}</div>)}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Automatic Backup Settings */}
      {settings && (
        <Card className="p-5 space-y-4 rounded-[18px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <Clock className="h-4 w-4 text-[#007AFF]" /> Automatic Backup Settings
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                Configure schedule, external backup destination, and retention policy.
              </p>
            </div>
            <Toggle checked={settings.enabled} onChange={(v) => setSettings({ ...settings, enabled: v })} label="Enable automatic backups" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block mb-1 text-[var(--text-secondary)]">Frequency</label>
              <Select
                className="w-full"
                value={settings.frequency}
                onChange={(e) => setSettings({ ...settings, frequency: e.target.value as BackupScheduleSettings['frequency'] })}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="custom">Custom Schedule</option>
              </Select>
            </div>
            {settings.frequency === 'custom' ? (
              <div>
                <label className="block mb-1 text-[var(--text-secondary)]">Every (Hours)</label>
                <Input type="number" min={1} max={720} value={settings.customIntervalHours} onChange={(e) => setSettings({ ...settings, customIntervalHours: Number(e.target.value) })} />
              </div>
            ) : (
              <div>
                <label className="block mb-1 text-[var(--text-secondary)]">Run Time</label>
                <Input type="time" value={settings.time} onChange={(e) => setSettings({ ...settings, time: e.target.value })} />
              </div>
            )}
            <div>
              <label className="block mb-1 text-[var(--text-secondary)]">Keep Last N Backups</label>
              <Input type="number" min={1} max={365} value={settings.retentionCount} onChange={(e) => setSettings({ ...settings, retentionCount: Number(e.target.value) })} />
            </div>
            <div>
              <label className="block mb-1 text-[var(--text-secondary)]">External Folder (Optional)</label>
              <Input
                value={settings.destinationDir}
                onChange={(e) => setSettings({ ...settings, destinationDir: e.target.value })}
                placeholder="e.g., D:\SMBM-Backups"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
            <span className="text-[var(--text-muted)]">Active folder: <code className="font-mono">{settings.effectiveDestinationDir}</code></span>
            <Button size="sm" variant="primary" onClick={() => void handleSaveSchedule()}>Save Schedule Settings</Button>
          </div>
        </Card>
      )}

      {/* Backup History */}
      <Card className="p-0 overflow-hidden rounded-[18px]">
        <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
          <h3 className="text-sm font-semibold">Backup History ({backups.length})</h3>
          <Button size="sm" variant="ghost" onClick={() => void loadBackups()}><RefreshCw className="h-3.5 w-3.5" /></Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">File</th>
                <th className="px-4 py-2.5 font-medium">Type</th>
                <th className="px-4 py-2.5 font-medium">Size</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Date</th>
                <th className="px-4 py-2.5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {backups.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-[var(--text-muted)]">
                    No backups created yet. Use Create Backup above to save your first encrypted snapshot.
                  </td>
                </tr>
              ) : (
                backups.map((b) => (
                  <tr key={b.id} className="hover:bg-[var(--card-elevated)]/40">
                    <td className="px-4 py-2.5">
                      <div className="font-mono text-[11px] font-medium">{b.fileName}</div>
                      {b.notes && <div className="text-[10px] text-[var(--text-muted)]">{b.notes}</div>}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge tone={b.backupType === 'full_dr' ? 'accent' : 'neutral'}>
                        {b.backupType === 'full_dr' ? 'Full DR' : 'DB Only'}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 tabular-nums">{fmtBytes(b.sizeBytes)}</td>
                    <td className="px-4 py-2.5">
                      <Badge tone={b.verified ? 'online' : 'warning'}>{b.verified ? 'Verified' : b.status}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-[var(--text-muted)] tabular-nums">{new Date(b.createdAtIso).toLocaleString()}</td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => void liveApi.downloadBackupFile(b.id, b.fileName)} title="Download">
                          <Download className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            try {
                              const r = await liveApi.verifyBackupFile(b.id);
                              onNotify(r.valid ? `Backup "${b.fileName}" envelope verified.` : 'Verification failed.');
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Verification failed.');
                            }
                          }}
                          title="Verify Integrity"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-[#FF3B30]"
                          onClick={() => {
                            if (!window.confirm(`Delete backup "${b.fileName}"?`)) return;
                            void runWithReauth(async () => {
                              await liveApi.deleteBackupFile(b.id);
                              onNotify(`Deleted ${b.fileName}.`);
                              await loadBackups();
                            });
                          }}
                          title="Delete"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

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
