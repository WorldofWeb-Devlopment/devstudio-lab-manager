import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  PackagePlus,
  Rocket,
  Trash2,
  RefreshCw,
  CheckCircle2,
  Clock,
  AlertTriangle,
  WifiOff,
  Lock,
  FileArchive,
  X,
  ShieldCheck,
} from 'lucide-react';
import {
  liveApi,
  type DeployedSoftwarePackage,
  type DeploymentsOverview,
} from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { Badge, Button, Card, Input, Select } from '@/components/ui/primitives';
import { FormErrorBanner } from '@/components/ui/FormFeedback';

const SILENT_PRESETS: Array<{ label: string; value: string }> = [
  { label: 'MSI Standard (/qn /norestart)', value: '/qn /norestart' },
  { label: 'NSIS / Scratch / VLC (/S)', value: '/S' },
  { label: 'Inno Setup (/VERYSILENT /NORESTART)', value: '/VERYSILENT /NORESTART' },
  { label: 'Python Installer (/quiet InstallAllUsers=1 PrependPath=1)', value: '/quiet InstallAllUsers=1 PrependPath=1' },
  { label: 'Custom Arguments', value: '' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('Failed to read selected installer file.'));
    reader.readAsDataURL(file);
  });
}

function statusBadgeTone(status: string): 'online' | 'warning' | 'danger' | 'neutral' {
  if (status === 'installed') return 'online';
  if (status === 'failed') return 'danger';
  if (status === 'downloading' || status === 'installing' || status === 'pending') return 'warning';
  return 'neutral';
}

export function SoftwareDeploymentPage() {
  const { adminUser } = useLiveStore();
  const isSuper = adminUser?.role === 'SUPER_ADMIN';

  const [overview, setOverview] = useState<DeploymentsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Upload modal
  const [showUpload, setShowUpload] = useState(false);
  const [pkgName, setPkgName] = useState('');
  const [pkgVersion, setPkgVersion] = useState('1.0');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [silentArgs, setSilentArgs] = useState('/qn /norestart');
  const [requiresReboot, setRequiresReboot] = useState(false);
  const [notes, setNotes] = useState('');
  const [uploadPassword, setUploadPassword] = useState('');
  const [uploadTotp, setUploadTotp] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // Deploy modal
  const [deployTarget, setDeployTarget] = useState<DeployedSoftwarePackage | null>(null);
  const [deployScope, setDeployScope] = useState<'all' | 'selected'>('all');
  const [selectedPcIds, setSelectedPcIds] = useState<string[]>([]);
  const [deployPassword, setDeployPassword] = useState('');
  const [deployTotp, setDeployTotp] = useState('');
  const [deployError, setDeployError] = useState<string | null>(null);
  const [deploying, setDeploying] = useState(false);

  // Delete modal
  const [deleteTarget, setDeleteTarget] = useState<DeployedSoftwarePackage | null>(null);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await liveApi.deploymentsOverview();
      setOverview(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load software deployments.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isSuper) return;
    void load();
    const t = setInterval(() => void load(), 6000);
    return () => clearInterval(t);
  }, [isSuper, load]);

  if (!isSuper) {
    return (
      <div className="max-w-xl mx-auto mt-16">
        <Card className="p-8 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2f2] text-[#dc2626]">
            <Lock className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-semibold">Super Admin Exclusive</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            3rd-Party Software Deployment can only be managed by a Super Administrator.
          </p>
        </Card>
      </div>
    );
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    setUploadError(null);
    if (!pkgName.trim()) return setUploadError('Enter a software name (e.g., Scratch 3 or Python 3.12).');
    if (!selectedFile) return setUploadError('Select an approved .exe or .msi installer file.');
    if (!/\.(exe|msi)$/i.test(selectedFile.name)) return setUploadError('Only .exe and .msi installers are allowed.');
    if (!uploadPassword) return setUploadError('Enter your Super Admin password to authorize this upload.');

    setUploading(true);
    try {
      const b64 = await readFileAsBase64(selectedFile);
      await liveApi.uploadDeploymentPackage({
        name: pkgName.trim(),
        version: pkgVersion.trim() || '1.0',
        fileName: selectedFile.name,
        silentArgs: silentArgs.trim(),
        requiresReboot,
        notes: notes.trim(),
        packageBase64: b64,
        reauthPassword: uploadPassword,
        reauthTotpCode: uploadTotp.trim() || undefined,
      });
      setShowUpload(false);
      setPkgName('');
      setPkgVersion('1.0');
      setSelectedFile(null);
      setNotes('');
      setUploadPassword('');
      setUploadTotp('');
      setToast('Approved installer uploaded and SHA-256 verified.');
      await load();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleDeploy(e: React.FormEvent) {
    e.preventDefault();
    if (!deployTarget) return;
    setDeployError(null);
    if (deployScope === 'selected' && selectedPcIds.length === 0) {
      return setDeployError('Select at least one enrolled student computer.');
    }
    if (!deployPassword) return setDeployError('Enter your Super Admin password to queue deployment.');

    setDeploying(true);
    try {
      const res = await liveApi.deploySoftwarePackage(deployTarget.id, {
        computerIds: deployScope === 'selected' ? selectedPcIds : undefined,
        reauthPassword: deployPassword,
        reauthTotpCode: deployTotp.trim() || undefined,
      });
      setDeployTarget(null);
      setDeployPassword('');
      setDeployTotp('');
      setSelectedPcIds([]);
      setToast(`Queued "${deployTarget.name}" for ${res.queuedCount} computer(s) (${res.offlineWaitingCount} offline/waiting).`);
      await load();
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : 'Deployment failed.');
    } finally {
      setDeploying(false);
    }
  }

  async function handleDelete(e: React.FormEvent) {
    e.preventDefault();
    if (!deleteTarget) return;
    setDeleteError(null);
    if (!deletePassword) return setDeleteError('Enter your Super Admin password to delete this package.');

    setDeleting(true);
    try {
      await liveApi.deleteDeploymentPackage(deleteTarget.id, { reauthPassword: deletePassword });
      setDeleteTarget(null);
      setDeletePassword('');
      setToast(`Removed "${deleteTarget.name}" from offline LAN repository.`);
      await load();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setDeleting(false);
    }
  }

  const packages = overview?.packages ?? [];
  const computers = overview?.computers ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight flex items-center gap-2.5">
            <FileArchive className="h-6 w-6 text-[var(--accent)]" />
            Software Deployment
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Upload approved .msi / .exe apps once and install silently across all enrolled student PCs over offline school LAN HTTPS.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setUploadError(null);
              setShowUpload(true);
            }}
          >
            <PackagePlus className="h-4 w-4 mr-1.5" />
            Upload Approved App
          </Button>
        </div>
      </div>

      <Card className="p-3.5 flex items-center gap-2.5 bg-[#eff6ff]/70 dark:bg-[#0071e3]/10 border-[#bfdbfe] dark:border-[#0071e3]/30 text-xs text-[#1e3a8a] dark:text-[#93c5fd]">
        <ShieldCheck className="h-4 w-4 shrink-0 text-[#0071e3]" />
        <span>
          Super Admin exclusive · Student clients verify exact <strong>SHA-256</strong> over pinned TLS 1.2+ before silent installation. Offline PCs receive queued apps automatically when they come online.
        </span>
      </Card>

      {toast && (
        <Card className="p-3.5 border-[#bbf7d0] bg-[#f0fdf4] text-[#166534] text-xs font-medium flex items-center justify-between">
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4" />{toast}</span>
          <button onClick={() => setToast(null)} className="opacity-70 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
        </Card>
      )}
      {error && <FormErrorBanner message={error} />}

      {loading && packages.length === 0 ? (
        <Card className="p-10 text-center text-sm text-[var(--text-muted)]">Loading offline software repository...</Card>
      ) : packages.length === 0 ? (
        <Card className="p-12 text-center space-y-3">
          <PackagePlus className="h-9 w-9 mx-auto text-[var(--text-muted)]" />
          <div className="text-sm font-semibold">No approved apps uploaded yet</div>
          <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
            Upload an approved installer (e.g., Scratch 3, Python 3.12, LibreOffice, VLC, Chrome MSI) to deploy it silently to all 36 student computers.
          </p>
          <Button variant="primary" size="sm" onClick={() => setShowUpload(true)}>
            <PackagePlus className="h-4 w-4 mr-1.5" />
            Upload First Installer
          </Button>
        </Card>
      ) : (
        <div className="space-y-4">
          {packages.map((pkg) => (
            <Card key={pkg.id} className="p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold">{pkg.name}</h2>
                    <Badge tone="neutral">v{pkg.version}</Badge>
                    <Badge tone="accent">{pkg.installerType.toUpperCase()}</Badge>
                    {!pkg.fileExists && <Badge tone="danger">File Missing</Badge>}
                  </div>
                  <div className="text-xs text-[var(--text-muted)] break-all">
                    {pkg.fileName} · {formatBytes(pkg.sizeBytes)} · Args: <code className="px-1 py-0.5 rounded bg-[var(--card-elevated)]">{pkg.silentArgs}</code>
                  </div>
                  <div className="text-[11px] font-mono text-[var(--text-muted)]">
                    SHA-256: {pkg.sha256.slice(0, 24)}…{pkg.sha256.slice(-8)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setDeployError(null);
                      setDeployScope('all');
                      setSelectedPcIds([]);
                      setDeployPassword('');
                      setDeployTotp('');
                      setDeployTarget(pkg);
                    }}
                  >
                    <Rocket className="h-3.5 w-3.5 mr-1.5" />
                    Deploy to PCs
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-[#dc2626] hover:bg-[#fef2f2]"
                    title="Delete package"
                    onClick={() => {
                      setDeleteError(null);
                      setDeletePassword('');
                      setDeleteTarget(pkg);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* Counts */}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="flex items-center gap-1 text-[#16a34a] font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5" /> {pkg.counts.installed} Installed
                </span>
                <span className="flex items-center gap-1 text-[#d97706] font-medium">
                  <Clock className="h-3.5 w-3.5" /> {pkg.counts.pending} Pending / Installing
                </span>
                <span className="flex items-center gap-1 text-[var(--text-muted)] font-medium">
                  <WifiOff className="h-3.5 w-3.5" /> {pkg.counts.offlineWaiting} Offline / Waiting
                </span>
                <span className="flex items-center gap-1 text-[#dc2626] font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" /> {pkg.counts.failed} Failed
                </span>
              </div>

              {/* Per-computer deployment status */}
              {pkg.targets && pkg.targets.length > 0 && (
                <div className="border border-[var(--border)] rounded-[12px] overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-[var(--card-elevated)] text-[var(--text-muted)] text-[11px] uppercase">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Computer</th>
                        <th className="text-left px-3 py-2 font-medium">IP</th>
                        <th className="text-left px-3 py-2 font-medium">Status</th>
                        <th className="text-left px-3 py-2 font-medium">Exit Code</th>
                        <th className="text-left px-3 py-2 font-medium">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {pkg.targets.map((t) => (
                        <tr key={t.computerId}>
                          <td className="px-3 py-2 font-medium">{t.hostname}</td>
                          <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">{t.ipAddress}</td>
                          <td className="px-3 py-2">
                            <Badge tone={statusBadgeTone(t.status)}>
                              {t.status.replace('_', ' ')}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 tabular-nums">{t.exitCode ?? '—'}</td>
                          <td className="px-3 py-2 text-[var(--text-secondary)]">{t.message || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Upload Approved App Modal */}
      <AnimatePresence>
        {showUpload && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          >
            <motion.form
              onSubmit={handleUpload}
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold">Upload Approved App (.msi / .exe)</h2>
                <button type="button" onClick={() => setShowUpload(false)} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X className="h-4 w-4" /></button>
              </div>

              <div className="p-5 overflow-y-auto space-y-3.5 text-xs">
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2 space-y-1">
                    <label className="font-medium">Software Name *</label>
                    <Input value={pkgName} onChange={(e) => setPkgName(e.target.value)} placeholder="e.g. Scratch 3 Desktop" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-medium">Version</label>
                    <Input value={pkgVersion} onChange={(e) => setPkgVersion(e.target.value)} placeholder="3.29.1" />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="font-medium">Installer File (.exe or .msi) *</label>
                  <input
                    type="file"
                    accept=".exe,.msi"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setSelectedFile(f);
                      if (f && f.name.toLowerCase().endsWith('.msi')) setSilentArgs('/qn /norestart');
                      else if (f && f.name.toLowerCase().endsWith('.exe')) setSilentArgs('/S');
                    }}
                    className="w-full text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-[var(--accent-soft)] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-[var(--accent)]"
                  />
                  {selectedFile && (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Selected: {selectedFile.name} ({formatBytes(selectedFile.size)})
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="font-medium">Silent Install Preset</label>
                  <Select
                    value={SILENT_PRESETS.some((p) => p.value === silentArgs) ? silentArgs : ''}
                    onChange={(e) => {
                      if (e.target.value) setSilentArgs(e.target.value);
                    }}
                  >
                    {SILENT_PRESETS.map((p) => (
                      <option key={p.label} value={p.value}>{p.label}</option>
                    ))}
                  </Select>
                </div>

                <div className="space-y-1">
                  <label className="font-medium">Silent Arguments</label>
                  <Input value={silentArgs} onChange={(e) => setSilentArgs(e.target.value)} placeholder="/qn /norestart or /S" />
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requiresReboot}
                    onChange={(e) => setRequiresReboot(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>Installer may recommend a restart (exit code 3010)</span>
                </label>

                <div className="space-y-1">
                  <label className="font-medium">Notes (optional)</label>
                  <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Approved for Computer Lab Class 6-10" />
                </div>

                <div className="pt-2 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-medium">Super Admin Password *</label>
                    <Input type="password" value={uploadPassword} onChange={(e) => setUploadPassword(e.target.value)} placeholder="Confirm password" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-medium">2FA Code (if enabled)</label>
                    <Input value={uploadTotp} onChange={(e) => setUploadTotp(e.target.value)} placeholder="6-digit code" />
                  </div>
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] space-y-2.5">
                <FormErrorBanner message={uploadError} />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={() => setShowUpload(false)}>Cancel</Button>
                  <Button type="submit" variant="primary" size="sm" disabled={uploading}>
                    {uploading ? 'Uploading & Hashing…' : 'Upload & Verify'}
                  </Button>
                </div>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Deploy to PCs Modal */}
      <AnimatePresence>
        {deployTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          >
            <motion.form
              onSubmit={handleDeploy}
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold">Deploy "{deployTarget.name}"</h2>
                <button type="button" onClick={() => setDeployTarget(null)} className="text-[var(--text-muted)]"><X className="h-4 w-4" /></button>
              </div>

              <div className="p-5 overflow-y-auto space-y-3.5 text-xs">
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={deployScope === 'all' ? 'primary' : 'secondary'}
                    onClick={() => setDeployScope('all')}
                  >
                    All Enrolled PCs ({computers.length})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={deployScope === 'selected' ? 'primary' : 'secondary'}
                    onClick={() => setDeployScope('selected')}
                  >
                    Select Specific PCs
                  </Button>
                </div>

                {deployScope === 'selected' && (
                  <div className="max-h-48 overflow-y-auto border border-[var(--border)] rounded-[12px] divide-y divide-[var(--border)]">
                    {computers.map((c) => {
                      const checked = selectedPcIds.includes(c.id);
                      return (
                        <label key={c.id} className="flex items-center justify-between px-3 py-2 cursor-pointer hover:bg-[var(--card-elevated)]">
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) setSelectedPcIds((prev) => [...prev, c.id]);
                                else setSelectedPcIds((prev) => prev.filter((id) => id !== c.id));
                              }}
                              className="accent-[var(--accent)]"
                            />
                            <span className="font-medium">{c.hostname}</span>
                            <span className="text-[var(--text-muted)]">{c.ipAddress}</span>
                          </span>
                          <Badge tone={c.onlineStatus === 'online' ? 'online' : 'offline'}>
                            {c.onlineStatus}
                          </Badge>
                        </label>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border)]">
                  <div className="space-y-1">
                    <label className="font-medium">Super Admin Password *</label>
                    <Input type="password" value={deployPassword} onChange={(e) => setDeployPassword(e.target.value)} placeholder="Confirm password" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-medium">2FA Code (if enabled)</label>
                    <Input value={deployTotp} onChange={(e) => setDeployTotp(e.target.value)} placeholder="6-digit code" />
                  </div>
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] space-y-2.5">
                <FormErrorBanner message={deployError} />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={() => setDeployTarget(null)}>Cancel</Button>
                  <Button type="submit" variant="primary" size="sm" disabled={deploying}>
                    {deploying ? 'Queueing…' : 'Queue Deployment'}
                  </Button>
                </div>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Package Modal */}
      <AnimatePresence>
        {deleteTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          >
            <motion.form
              onSubmit={handleDelete}
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              className="w-full max-w-md rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold text-[#dc2626]">Delete Software Package</h2>
                <button type="button" onClick={() => setDeleteTarget(null)}><X className="h-4 w-4" /></button>
              </div>
              <div className="p-5 space-y-3 text-xs">
                <p>
                  Remove <strong>{deleteTarget.name}</strong> v{deleteTarget.version} from the offline LAN repository?
                  This will not uninstall it from student PCs that already installed it.
                </p>
                <div className="space-y-1">
                  <label className="font-medium">Super Admin Password *</label>
                  <Input type="password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} placeholder="Confirm password" />
                </div>
              </div>
              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] space-y-2.5">
                <FormErrorBanner message={deleteError} />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>Cancel</Button>
                  <Button type="submit" variant="danger" size="sm" disabled={deleting}>
                    {deleting ? 'Deleting…' : 'Delete Package'}
                  </Button>
                </div>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
