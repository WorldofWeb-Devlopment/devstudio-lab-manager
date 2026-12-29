import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  FlaskConical,
  KeyRound,
  Lock,
  LogOut,
  RotateCcw,
  Save,
  Server,
  Shield,
  ShieldCheck,
  Smartphone,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { ROLE_DEFINITIONS, type RoleKey } from '@shared/index';
import { apiUrl, liveApi, type ApiError } from '@/lib/liveApi';
import { useLabStore } from '@/store/useLabStore';
import { useLiveStore } from '@/store/useLiveStore';
import { downloadTextFile } from '@/lib/utils';
import { ReauthModal } from '@/components/ui/ReauthModal';
import { Badge, Button, Card, ConfirmDialog, Input, Modal, PageHeader, Toggle } from '@/components/ui/primitives';

function LiveSettingsView() {
  const {
    serverStatus,
    health,
    adminUser,
    overview,
    installer,
    updateLiveSettings,
    logoutAdmin,
    checkServerHealth,
  } = useLiveStore();
  const { theme, toggleTheme } = useLabStore();
  const isSuper = adminUser?.role === 'SUPER_ADMIN';

  const [intervalSec, setIntervalSec] = useState(health?.heartbeatIntervalSeconds ?? 10);
  const [timeoutSec, setTimeoutSec] = useState(health?.heartbeatTimeoutSeconds ?? 30);
  const [codeTtlMin, setCodeTtlMin] = useState(health?.enrollmentCodeTtlMinutes ?? 60);
  const [sessionTtlMin, setSessionTtlMin] = useState(health?.adminSessionTtlMinutes ?? 720);
  const [idleTimeoutMin, setIdleTimeoutMin] = useState(health?.adminIdleTimeoutMinutes ?? 60);
  const [saved, setSaved] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [pendingReauth, setPendingReauth] = useState<(() => Promise<void>) | null>(null);

  // Own password change
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confPw, setConfPw] = useState('');

  // Offline 2FA setup
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');

  // Recovery codes
  const [rcRemaining, setRcRemaining] = useState<number | null>(null);
  const [shownCodes, setShownCodes] = useState<string[] | null>(null);

  useEffect(() => {
    if (health) {
      setIntervalSec(health.heartbeatIntervalSeconds);
      setTimeoutSec(health.heartbeatTimeoutSeconds);
      setCodeTtlMin(health.enrollmentCodeTtlMinutes);
      if (health.adminSessionTtlMinutes) setSessionTtlMin(health.adminSessionTtlMinutes);
      if (health.adminIdleTimeoutMinutes) setIdleTimeoutMin(health.adminIdleTimeoutMinutes);
    }
  }, [health]);

  useEffect(() => {
    if (!adminUser) return;
    liveApi
      .recoveryCodesStatus()
      .then((res) => setRcRemaining(res.remaining))
      .catch(() => {});
  }, [adminUser]);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast((c) => (c?.text === text ? null : c)), 4500);
  };

  const runWithReauth = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'REAUTH_REQUIRED' || apiErr.code === 'REAUTH_FAILED') {
        setPendingReauth(() => fn);
        return;
      }
      showToast('err', apiErr.message || 'Operation failed.');
    }
  };

  const serverUrl = overview?.server?.serverUrl ?? health?.serverUrl ?? '';
  const certPin = overview?.server?.certFingerprintSha256 ?? health?.certFingerprintSha256 ?? '';

  const copyText = (val: string, key: string) => {
    if (!val) return;
    navigator.clipboard?.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 2000);
  };

  const handleSave = async () => {
    await runWithReauth(async () => {
      await updateLiveSettings({
        heartbeatIntervalSeconds: intervalSec,
        heartbeatTimeoutSeconds: timeoutSec,
        enrollmentCodeTtlMinutes: codeTtlMin,
        adminSessionTtlMinutes: sessionTtlMin,
        adminIdleTimeoutMinutes: idleTimeoutMin,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      showToast('ok', 'Server and session timeout settings saved.');
    });
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPw !== confPw) {
      showToast('err', 'New passwords do not match.');
      return;
    }
    try {
      const res = await liveApi.changeOwnPassword({ currentPassword: curPw, newPassword: newPw, confirmPassword: confPw });
      setCurPw('');
      setNewPw('');
      setConfPw('');
      showToast('ok', res.message);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Unable to update password.');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Settings"
        description="Live Mode · LAN server address, TLS certificate fingerprint, session timeouts, 2FA, recovery codes, and password."
        actions={
          <>
            {saved && <Badge tone="online"><CheckCircle2 className="h-3 w-3" /> Saved</Badge>}
            {isSuper && (
              <Button variant="primary" size="sm" onClick={() => void handleSave()}>
                <Save className="h-3.5 w-3.5" /> Save Settings
              </Button>
            )}
          </>
        }
      />

      {toast && (
        <div
          className={`rounded-[12px] border px-4 py-2.5 text-xs ${
            toast.kind === 'ok'
              ? 'border-[#16a34a]/30 bg-[#16a34a]/10 text-[#15803d] dark:text-[#30d158]'
              : 'border-[#ef4444]/30 bg-[#ef4444]/10 text-[#dc2626] dark:text-[#ff453a]'
          }`}
        >
          {toast.text}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <Card className="xl:col-span-6 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Server className="h-4 w-4 text-[var(--accent)]" /> Admin LAN Server
            </h2>
            <Badge tone={serverStatus === 'connected' ? 'online' : 'danger'}>
              {serverStatus === 'connected' ? <><Wifi className="h-3 w-3" /> Connected</> : <><WifiOff className="h-3 w-3" /> Offline</>}
            </Badge>
          </div>
          <div className="space-y-3 text-xs">
            <div>
              <label className="block mb-1 text-[var(--text-secondary)]">Actual LAN Server Address</label>
              <div className="flex gap-2">
                <Input readOnly value={serverUrl} className="font-mono text-[11px]" />
                <Button size="sm" variant="secondary" onClick={() => copyText(serverUrl, 'url')}>
                  {copiedKey === 'url' ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                  Copy
                </Button>
              </div>
            </div>
            {certPin && (
              <div>
                <label className="block mb-1 text-[var(--text-secondary)]">TLS Certificate SHA-256 Pin</label>
                <div className="flex gap-2">
                  <Input readOnly value={certPin} className="font-mono text-[10px]" />
                  <Button size="sm" variant="secondary" onClick={() => copyText(certPin, 'pin')}>
                    {copiedKey === 'pin' ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy
                  </Button>
                </div>
              </div>
            )}
            <div className="grid grid-cols-3 gap-3 pt-1">
              <div>
                <label className="block mb-1 text-[var(--text-secondary)]">Heartbeat (s)</label>
                <Input type="number" min={5} max={120} disabled={!isSuper} value={intervalSec} onChange={(e) => setIntervalSec(Number(e.target.value))} />
              </div>
              <div>
                <label className="block mb-1 text-[var(--text-secondary)]">Offline Timeout (s)</label>
                <Input type="number" min={15} max={300} disabled={!isSuper} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} />
              </div>
              <div>
                <label className="block mb-1 text-[var(--text-secondary)]">Code TTL (min)</label>
                <Input type="number" min={5} max={1440} disabled={!isSuper} value={codeTtlMin} onChange={(e) => setCodeTtlMin(Number(e.target.value))} />
              </div>
            </div>
            {isSuper && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block mb-1 text-[var(--text-secondary)]">Session Timeout (min)</label>
                  <Input type="number" min={5} max={10080} value={sessionTtlMin} onChange={(e) => setSessionTtlMin(Number(e.target.value))} />
                </div>
                <div>
                  <label className="block mb-1 text-[var(--text-secondary)]">Idle Timeout (min)</label>
                  <Input type="number" min={5} max={1440} value={idleTimeoutMin} onChange={(e) => setIdleTimeoutMin(Number(e.target.value))} />
                </div>
              </div>
            )}
            <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]">
              <div>
                <div className="font-medium">Dark Appearance</div>
                <div className="text-[11px] text-[var(--text-muted)]">Apple-inspired light and dark themes</div>
              </div>
              <Toggle checked={theme === 'dark'} onChange={toggleTheme} label="Dark appearance" />
            </div>
          </div>
        </Card>

        <Card className="xl:col-span-6 p-5 space-y-4">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Lock className="h-4 w-4 text-[#16a34a]" /> Client Installer &amp; Security Status
          </h2>
          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
              <div>
                <div className="font-medium">SMBM-Lab-Client.exe</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {installer.available
                    ? `${(installer.sizeBytes / 1024).toFixed(1)} KB · SHA-256 ${installer.sha256?.slice(0, 16)}…`
                    : 'Not built yet — run windows-client/build-client.ps1'}
                </div>
              </div>
              {installer.available ? (
                <a
                  href={apiUrl('/api/client-installer/download')}
                  download="SMBM-Lab-Client.exe"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[10px] bg-[var(--accent)] px-3 text-xs font-medium text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Download
                </a>
              ) : (
                <Button size="sm" variant="secondary" disabled>Unavailable</Button>
              )}
            </div>
            <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
              <div>
                <div className="font-medium">Password Hashing</div>
                <div className="text-[11px] text-[var(--text-muted)]">Native Node.js Argon2id (64 MiB, t=3) + HttpOnly CSRF cookies</div>
              </div>
              <Badge tone="online">Argon2id</Badge>
            </div>
            <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
              <div>
                <div className="font-medium">Public TLS Certificate</div>
                <div className="text-[11px] text-[var(--text-muted)]">Optional download for pilot inspection</div>
              </div>
              {health?.tlsEnabled ? (
                <a
                  href={apiUrl('/api/server/cert')}
                  download="smbm-lab-server-cert.pem"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-medium"
                >
                  <Download className="h-3.5 w-3.5" /> Cert
                </a>
              ) : (
                <Badge tone="warning">HTTP Dev</Badge>
              )}
            </div>
            <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
              <div>
                <div className="font-medium">About &amp; Installed Versions</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Admin Server <span className="font-mono font-medium text-[var(--text-primary)]">v{health?.version ?? '1.4.0'}</span> · Student Client <span className="font-mono font-medium text-[var(--text-primary)]">v{health?.clientVersion ?? '1.1.0'}</span>
                </div>
              </div>
              <Badge tone="accent">v{health?.version ?? '1.4.0'}</Badge>
            </div>
            <div className="pt-2 border-t border-[var(--border)] flex items-center justify-between">
              <span className="text-[11px] text-[var(--text-secondary)]">
                Signed in as <strong>{adminUser?.fullName}</strong> ({adminUser?.role === 'SUPER_ADMIN' ? 'Super Admin' : 'Lab Admin'})
              </span>
              <Button size="sm" variant="danger" onClick={() => void logoutAdmin()}>
                <LogOut className="h-3.5 w-3.5" /> Sign Out
              </Button>
            </div>
          </div>
        </Card>
      </div>

      {/* Account Security: Password, Offline 2FA, Recovery Codes */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <Card className="p-5 space-y-3">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" /> Change Your Password
          </h2>
          <form onSubmit={handleChangePassword} className="space-y-2.5 text-xs">
            <Input type="password" placeholder="Current password" value={curPw} onChange={(e) => setCurPw(e.target.value)} required />
            <div className="grid grid-cols-2 gap-2.5">
              <Input type="password" placeholder="New password (min 10)" value={newPw} onChange={(e) => setNewPw(e.target.value)} required />
              <Input type="password" placeholder="Confirm new password" value={confPw} onChange={(e) => setConfPw(e.target.value)} required />
            </div>
            <Button type="submit" size="sm" variant="secondary">Update Password</Button>
          </form>
        </Card>

        <Card className="p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-[var(--accent)]" /> Offline Authenticator 2FA &amp; Recovery Codes
            </h2>
            <Badge tone={adminUser?.totpEnabled ? 'online' : 'neutral'}>
              {adminUser?.totpEnabled ? '2FA Enabled' : '2FA Optional'}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
            <div>
              <div className="font-medium">Two-Factor Authentication (TOTP)</div>
              <div className="text-[11px] text-[var(--text-muted)]">Works completely offline (RFC 6238, SHA-1, 6 digits).</div>
            </div>
            {adminUser?.totpEnabled ? (
              <Button
                size="sm"
                variant="danger"
                onClick={() =>
                  void runWithReauth(async () => {
                    await liveApi.totpDisable();
                    setTotpSecret(null);
                    setTotpUri(null);
                    await checkServerHealth();
                    showToast('ok', 'Two-factor authentication disabled.');
                  })
                }
              >
                Disable 2FA
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  void runWithReauth(async () => {
                    const res = await liveApi.totpSetup();
                    setTotpSecret(res.secretBase32);
                    setTotpUri(res.otpauthUri);
                    setTotpVerifyCode('');
                  })
                }
              >
                Set Up 2FA
              </Button>
            )}
          </div>

          {totpSecret && (
            <div className="rounded-[12px] border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-3 space-y-2">
              <div className="font-medium">Add this secret key manually in your authenticator app:</div>
              <code className="block font-mono text-[11px] bg-[var(--card)] border border-[var(--border)] rounded-[8px] px-2.5 py-1.5 select-all break-all">
                {totpSecret}
              </code>
              {totpUri && <div className="text-[10px] font-mono text-[var(--text-muted)] break-all">{totpUri}</div>}
              <div className="flex gap-2">
                <Input
                  placeholder="Enter 6-digit code"
                  value={totpVerifyCode}
                  onChange={(e) => setTotpVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="font-mono max-w-[180px]"
                />
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    try {
                      await liveApi.totpEnable(totpVerifyCode);
                      setTotpSecret(null);
                      setTotpUri(null);
                      setTotpVerifyCode('');
                      await checkServerHealth();
                      showToast('ok', 'Offline authenticator 2FA enabled.');
                    } catch (err) {
                      showToast('err', err instanceof Error ? err.message : 'Invalid code.');
                    }
                  }}
                >
                  Enable 2FA
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
            <div>
              <div className="font-medium">Single-Use Recovery Codes</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {rcRemaining !== null ? `${rcRemaining} unused code(s) remaining.` : 'Stored strictly as salted SHA-256 hashes.'}
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void runWithReauth(async () => {
                  const res = await liveApi.regenerateRecoveryCodes();
                  setShownCodes(res.recoveryCodes);
                  setRcRemaining(res.recoveryCodes.length);
                })
              }
            >
              Regenerate Codes
            </Button>
          </div>
        </Card>
      </div>

      <Modal
        open={Boolean(shownCodes)}
        onClose={() => setShownCodes(null)}
        title="New Single-Use Recovery Codes"
        description="Save these offline now. Previous recovery codes have been invalidated."
        maxWidth="max-w-md"
      >
        {shownCodes && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
              {shownCodes.map((c) => (
                <div key={c} className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-center select-all">
                  {c}
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" className="flex-1" onClick={() => navigator.clipboard?.writeText(shownCodes.join('\n'))}>
                <Copy className="h-3.5 w-3.5" /> Copy
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                onClick={() => downloadTextFile('smbm-recovery-codes.txt', shownCodes.join('\r\n'), 'text/plain;charset=utf-8')}
              >
                <Download className="h-3.5 w-3.5" /> Download .txt
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <ReauthModal
        open={Boolean(pendingReauth)}
        totpEnabled={Boolean(adminUser?.totpEnabled)}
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

function DemoSettingsView() {
  const { settings, updateSettings, resetDemoData, theme, toggleTheme } = useLabStore();
  const [serverAddress, setServerAddress] = useState(settings.serverAddress);
  const [capacity, setCapacity] = useState(settings.targetStudentCapacity);
  const [timeoutMin, setTimeoutMin] = useState(settings.sessionTimeoutMinutes);
  const [tokenTtl, setTokenTtl] = useState(settings.enrollmentTokenTtlHours);
  const [savedNotice, setSavedNotice] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);

  const handleSave = () => {
    updateSettings({
      serverAddress: serverAddress.trim(),
      targetStudentCapacity: capacity,
      sessionTimeoutMinutes: timeoutMin,
      enrollmentTokenTtlHours: tokenTtl,
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2500);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Settings"
        description="Demo Mode · Simulated Fixed Computer Assignment settings (isolated from Live Mode)."
        actions={
          <>
            {savedNotice && <Badge tone="online"><CheckCircle2 className="h-3 w-3" /> Saved</Badge>}
            <Button variant="primary" size="sm" onClick={handleSave}>
              <Save className="h-3.5 w-3.5" /> Save Settings
            </Button>
          </>
        }
      />

      <div className="flex items-start gap-2.5 rounded-[14px] border border-[#f59e0b]/35 bg-[#f59e0b]/10 p-4 text-xs">
        <FlaskConical className="h-4.5 w-4.5 text-[#d97706] dark:text-[#ffd60a] shrink-0 mt-0.5" />
        <div>
          <div className="font-semibold text-[var(--text-primary)]">Demo Mode Active (Simulated Only)</div>
          <div className="text-[var(--text-secondary)] mt-0.5">
            Switch to <strong>Live Mode</strong> in the topbar to manage the actual LAN server and real enrolled computers.
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <Card className="xl:col-span-6 p-5 space-y-4">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Server className="h-4 w-4 text-[var(--accent)]" /> Simulated Configuration
          </h2>
          <div className="space-y-3 text-xs">
            <Input value={settings.institutionName} disabled />
            <Input value={serverAddress} onChange={(e) => setServerAddress(e.target.value)} />
            <div className="grid grid-cols-3 gap-3">
              <Input type="number" min={1} max={100} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} />
              <Input type="number" min={1} max={168} value={tokenTtl} onChange={(e) => setTokenTtl(Number(e.target.value))} />
              <Input type="number" min={5} max={120} value={timeoutMin} onChange={(e) => setTimeoutMin(Number(e.target.value))} />
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]">
              <span className="font-medium">Dark Appearance</span>
              <Toggle checked={theme === 'dark'} onChange={toggleTheme} label="Dark appearance" />
            </div>
          </div>
        </Card>

        <Card className="xl:col-span-6 p-5 space-y-4">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Lock className="h-4 w-4 text-[#16a34a]" /> Security Policies
          </h2>
          <div className="space-y-2.5 text-xs">
            {[
              { title: 'Account Model', detail: 'Fixed Computer Assignment (1 student → 1 PC)', badge: 'Enforced' },
              { title: 'Active Directory / Windows Server', detail: 'Not used', badge: 'Disabled' },
              { title: 'Windows Password Storage', detail: 'Never stored in database or logs', badge: 'Blocked' },
              { title: 'Old Profile Preservation', detail: 'Never auto-deleted on reassignment', badge: 'Protected' },
            ].map((item) => (
              <div key={item.title} className="flex items-center justify-between gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
                <div>
                  <div className="font-medium">{item.title}</div>
                  <div className="text-[11px] text-[var(--text-muted)]">{item.detail}</div>
                </div>
                <Badge tone="online"><ShieldCheck className="h-3 w-3" /> {item.badge}</Badge>
              </div>
            ))}
            <div className="pt-2 flex justify-end">
              <Button size="sm" variant="danger" onClick={() => setResetOpen(true)}>
                <RotateCcw className="h-3.5 w-3.5" /> Reset Demo Data
              </Button>
            </div>
          </div>
        </Card>
      </div>

      <Card className="p-5 space-y-4">
        <h2 className="text-sm font-semibold flex items-center gap-2">
          <Shield className="h-4 w-4 text-[var(--accent)]" /> Role-Based Access Control (RBAC)
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {(Object.keys(ROLE_DEFINITIONS) as RoleKey[]).map((key) => {
            const role = ROLE_DEFINITIONS[key];
            return (
              <div key={key} className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{role.label}</span>
                  <Badge tone="accent">{role.badge}</Badge>
                </div>
                <p className="text-[11px] text-[var(--text-secondary)]">{role.description}</p>
              </div>
            );
          })}
        </div>
      </Card>

      <ConfirmDialog
        open={resetOpen}
        title="Reset Demo Mode Data?"
        description="Restores the simulated PC-01..PC-31 dataset."
        confirmLabel="Reset Data"
        onConfirm={resetDemoData}
        onCancel={() => setResetOpen(false)}
      />
    </div>
  );
}

export function SettingsPage() {
  const appMode = useLiveStore((s) => s.appMode);
  return appMode === 'live' ? <LiveSettingsView /> : <DemoSettingsView />;
}
