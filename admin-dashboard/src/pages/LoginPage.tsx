import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { liveApi, type ApiError } from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { downloadTextFile } from '@/lib/utils';
import { SchoolLogo } from '@/components/ui/SchoolLogo';
import {
  FieldError,
  FormErrorBanner,
  LivePasswordFields,
  invalidFieldClass,
  validateAdminPasswordClient,
} from '@/components/ui/FormFeedback';
import { Badge, Button, Input } from '@/components/ui/primitives';

type AuthView = 'login' | 'recover';
const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,62}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginPage() {
  const {
    serverStatus,
    serverError,
    health,
    adminUser,
    migrationRequired,
    pendingRecoveryCodes,
    clearPendingRecoveryCodes,
    checkServerHealth,
    setupAdmin,
    loginAdmin,
    migrateSuperAdmin,
    logoutAdmin,
    setAppMode,
  } = useLiveStore();

  const [view, setView] = useState<AuthView>('login');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [ownerToken, setOwnerToken] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpStep, setTotpStep] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');

  const [showLoginPw, setShowLoginPw] = useState(false);
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [ackCodesSaved, setAckCodesSaved] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');

  const isSetup = Boolean(health?.setupRequired);
  const isMigrate = Boolean(adminUser && migrationRequired);
  const showingRecoveryCodes = Boolean(pendingRecoveryCodes && pendingRecoveryCodes.length > 0);

  const resetFeedback = () => {
    setError('');
    setFieldErrors({});
    setNotice('');
  };

  const clearFieldErr = (key: string) => {
    if (fieldErrors[key]) setFieldErrors((prev) => ({ ...prev, [key]: '' }));
  };

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    resetFeedback();
    const errs: Record<string, string> = {};
    if (!fullName.trim()) errs.fullName = 'Full name is required.';
    if (!username.trim()) errs.username = 'Username is required.';
    else if (!USERNAME_RE.test(username.trim())) errs.username = 'Use 3–63 chars (letters, numbers, ., _, -).';
    if (email.trim() && !EMAIL_RE.test(email.trim())) errs.email = 'Enter a valid email address or leave blank.';
    const pwErr = validateAdminPasswordClient(password, username);
    if (pwErr) errs.password = pwErr;
    if (!confirmPassword) errs.confirmPassword = 'Confirm password is required.';
    else if (password !== confirmPassword) errs.confirmPassword = 'Passwords do not match.';

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above before creating the Super Admin account.');
      return;
    }

    setBusy(true);
    try {
      await setupAdmin({
        username: username.trim(),
        fullName: fullName.trim(),
        email: email.trim() || undefined,
        password,
        confirmPassword,
      });
      setPassword('');
      setConfirmPassword('');
      setAckCodesSaved(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to initialize Super Admin.';
      setError(msg);
      if (/username/i.test(msg)) setFieldErrors({ username: msg });
      else if (/email/i.test(msg)) setFieldErrors({ email: msg });
      else if (/password/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    resetFeedback();
    const errs: Record<string, string> = {};
    if (!username.trim()) errs.username = 'Username is required.';
    if (!password) errs.password = 'Password is required.';
    if (totpStep && totpCode.trim().length !== 6) errs.totpCode = 'Enter the 6-digit authenticator code.';

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fill in the required sign-in fields above.');
      return;
    }

    setBusy(true);
    try {
      await loginAdmin({
        username: username.trim(),
        password,
        ...(totpStep ? { totpCode: totpCode.trim() } : {}),
      });
      setPassword('');
      setTotpCode('');
      setTotpStep(false);
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.totpRequired) {
        setTotpStep(true);
        setNotice('Two-factor authentication is enabled on this account. Enter your 6-digit authenticator code.');
        setFieldErrors({ totpCode: apiErr.message });
      } else {
        setFieldErrors({ password: 'Check your username and password.' });
      }
      setError(apiErr.message || 'Sign in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    resetFeedback();
    const errs: Record<string, string> = {};
    if (!username.trim()) errs.username = 'Username is required.';
    if (!recoveryCode.trim()) errs.recoveryCode = 'Single-use recovery code is required.';
    const pwErr = validateAdminPasswordClient(password, username);
    if (pwErr) errs.password = pwErr;
    if (!confirmPassword) errs.confirmPassword = 'Confirm password is required.';
    else if (password !== confirmPassword) errs.confirmPassword = 'Passwords do not match.';

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above to recover your account.');
      return;
    }

    setBusy(true);
    try {
      const res = await liveApi.recoverAccount({
        username: username.trim(),
        recoveryCode: recoveryCode.trim(),
        newPassword: password,
        confirmPassword,
      });
      setRecoveryCode('');
      setPassword('');
      setConfirmPassword('');
      setView('login');
      setTotpStep(false);
      setNotice(res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Account recovery failed.';
      setError(msg);
      if (/recovery code/i.test(msg)) setFieldErrors({ recoveryCode: msg });
      else if (/password/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleMigrate = async (e: React.FormEvent) => {
    e.preventDefault();
    resetFeedback();
    const effectiveFullName = fullName.trim() || adminUser?.fullName || 'Super Admin';
    const effectiveUsername = username.trim() || adminUser?.username || 'admin';
    const errs: Record<string, string> = {};
    if (!ownerToken.trim()) errs.ownerToken = 'Local server-owner confirmation token is required.';
    if (!currentPassword) errs.currentPassword = 'Current administrator password is required.';
    if (!USERNAME_RE.test(effectiveUsername)) errs.username = 'Use 3–63 chars (letters, numbers, ., _, -).';
    if (email.trim() && !EMAIL_RE.test(email.trim())) errs.email = 'Enter a valid email address or leave blank.';
    const pwErr = validateAdminPasswordClient(password, effectiveUsername);
    if (pwErr) errs.password = pwErr;
    if (!confirmPassword) errs.confirmPassword = 'Confirm password is required.';
    else if (password !== confirmPassword) errs.confirmPassword = 'Passwords do not match.';

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please correct the highlighted fields above to complete the upgrade.');
      return;
    }

    setBusy(true);
    try {
      await migrateSuperAdmin({
        currentPassword,
        ownerToken: ownerToken.trim(),
        fullName: effectiveFullName,
        username: effectiveUsername,
        email: email.trim() || undefined,
        newPassword: password,
        confirmPassword,
      });
      setCurrentPassword('');
      setOwnerToken('');
      setPassword('');
      setConfirmPassword('');
      setAckCodesSaved(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Migration failed.';
      setError(msg);
      if (/owner/i.test(msg)) setFieldErrors({ ownerToken: msg });
      else if (/current/i.test(msg)) setFieldErrors({ currentPassword: msg });
      else if (/password/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  const downloadRecoveryTxt = (codes: string[]) => {
    const content = [
      'SMBM LAB MANAGER — Super Admin Single-Use Recovery Codes',
      'DNU SMBM NATIONAL PUBLIC SCHOOL',
      `Generated: ${new Date().toISOString()}`,
      '',
      'Store these offline in a locked safe. Each code can be used ONCE.',
      '',
      ...codes.map((c, idx) => `${String(idx + 1).padStart(2, '0')}. ${c}`),
      '',
    ].join('\r\n');
    downloadTextFile('smbm-super-admin-recovery-codes.txt', content, 'text/plain;charset=utf-8');
  };

  return (
    <div className="relative min-h-screen w-full overflow-y-auto bg-[var(--bg)] flex flex-col items-center justify-center px-4 py-10">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 h-[480px] w-[760px] -translate-x-1/2 rounded-full bg-gradient-to-br from-[#0071e3]/12 via-[#5e5ce6]/10 to-transparent blur-3xl" />
        <div className="absolute -bottom-32 right-0 h-[360px] w-[500px] rounded-full bg-[#30d158]/6 blur-3xl" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 14, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-[480px]"
      >
        <div className="flex flex-col items-center text-center mb-7">
          <SchoolLogo size={60} className="mb-4" />
          <h1 className="font-display text-[22px] font-bold tracking-[-0.025em] text-[var(--text-primary)]">
            SMBM LAB MANAGER
          </h1>
          <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            DNU SMBM National Public School
          </p>
        </div>

        <div className="rounded-[24px] border border-[var(--border-strong)] bg-[var(--card)]/92 backdrop-blur-2xl shadow-[0_20px_60px_rgba(0,0,0,0.08)] dark:shadow-[0_20px_60px_rgba(0,0,0,0.45)] p-7">
          <AnimatePresence mode="wait">
            {serverStatus === 'offline' ? (
              <motion.div
                key="offline"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="space-y-4 text-center"
              >
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] bg-[#ef4444]/12 text-[#ef4444]">
                  <WifiOff className="h-6 w-6" />
                </div>
                <div>
                  <h2 className="text-base font-semibold">Enrollment Server Offline</h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    Start the local HTTPS backend on the Admin PC to authenticate.
                  </p>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 text-left text-xs space-y-1">
                  <div className="font-medium text-[var(--text-secondary)]">PowerShell Startup Command</div>
                  <code className="block font-mono text-[11px] text-[var(--accent)]">
                    cd backend; npm start
                  </code>
                  {serverError && <div className="text-[11px] text-[var(--text-muted)] pt-1">{serverError}</div>}
                </div>
                <Button variant="primary" className="w-full" onClick={() => void checkServerHealth()}>
                  <RefreshCw className="h-3.5 w-3.5" /> Retry Connection
                </Button>
              </motion.div>
            ) : showingRecoveryCodes && pendingRecoveryCodes ? (
              <motion.div
                key="recovery-codes"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="space-y-4"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[#16a34a]/12 text-[#16a34a]">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold">Save Your Recovery Codes</h2>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      Each code works <strong>once</strong> to reset your Super Admin password. Only hashes are stored in SQLite — these will not be shown again.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px]">
                  {pendingRecoveryCodes.map((code) => (
                    <div key={code} className="rounded-[8px] bg-[var(--card)] border border-[var(--border)] px-2.5 py-1.5 text-center select-all">
                      {code}
                    </div>
                  ))}
                </div>

                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="flex-1"
                    onClick={() => {
                      navigator.clipboard?.writeText(pendingRecoveryCodes.join('\n'));
                      setCopiedCodes(true);
                      setTimeout(() => setCopiedCodes(false), 2000);
                    }}
                  >
                    {copiedCodes ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedCodes ? 'Copied' : 'Copy All'}
                  </Button>
                  <Button variant="secondary" size="sm" className="flex-1" onClick={() => downloadRecoveryTxt(pendingRecoveryCodes)}>
                    <Download className="h-3.5 w-3.5" /> Download .txt
                  </Button>
                </div>

                <label className="flex items-start gap-2.5 text-xs text-[var(--text-secondary)] cursor-pointer select-none pt-1">
                  <input
                    type="checkbox"
                    checked={ackCodesSaved}
                    onChange={(e) => setAckCodesSaved(e.target.checked)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span>I have securely stored these 10 single-use recovery codes offline.</span>
                </label>

                <Button variant="primary" className="w-full" disabled={!ackCodesSaved} onClick={clearPendingRecoveryCodes}>
                  Enter SMBM LAB MANAGER
                </Button>
              </motion.div>
            ) : isMigrate ? (
              <motion.div
                key="migrate"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="space-y-4"
              >
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[#f59e0b]/15 text-[#d97706]">
                    <ShieldAlert className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold">Upgrade to Primary Super Admin</h2>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      Local server-owner confirmation is required to migrate your existing administrator account to Argon2id + RBAC.
                    </p>
                  </div>
                </div>

                <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                  Read the one-time owner token on the Admin PC from:{' '}
                  <code className="font-mono text-[var(--accent)]">backend/certs/.owner-migration-token</code>
                </div>

                <form onSubmit={handleMigrate} className="space-y-3 text-xs" noValidate>
                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Local Server-Owner Token *</label>
                    <Input
                      value={ownerToken}
                      onChange={(e) => {
                        setOwnerToken(e.target.value);
                        clearFieldErr('ownerToken');
                      }}
                      placeholder="OWNER-..."
                      aria-invalid={Boolean(fieldErrors.ownerToken)}
                      className={`font-mono text-[11px] ${invalidFieldClass(Boolean(fieldErrors.ownerToken))}`}
                    />
                    <FieldError message={fieldErrors.ownerToken} />
                  </div>

                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Current Admin Password *</label>
                    <div className="relative">
                      <Input
                        type={showCurrentPw ? 'text' : 'password'}
                        value={currentPassword}
                        onChange={(e) => {
                          setCurrentPassword(e.target.value);
                          clearFieldErr('currentPassword');
                        }}
                        autoComplete="current-password"
                        aria-invalid={Boolean(fieldErrors.currentPassword)}
                        className={`pr-9 ${invalidFieldClass(Boolean(fieldErrors.currentPassword))}`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowCurrentPw((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] cursor-pointer"
                        aria-label={showCurrentPw ? 'Hide current password' : 'Show current password'}
                      >
                        {showCurrentPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <FieldError message={fieldErrors.currentPassword} />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block mb-1 font-medium text-[var(--text-secondary)]">Full Name</label>
                      <Input
                        value={fullName || adminUser?.fullName || ''}
                        onChange={(e) => setFullName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="block mb-1 font-medium text-[var(--text-secondary)]">Username *</label>
                      <Input
                        value={username || adminUser?.username || ''}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          clearFieldErr('username');
                        }}
                        aria-invalid={Boolean(fieldErrors.username)}
                        className={invalidFieldClass(Boolean(fieldErrors.username))}
                      />
                      <FieldError message={fieldErrors.username} />
                    </div>
                  </div>

                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Email (Optional)</label>
                    <Input
                      type="email"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        clearFieldErr('email');
                      }}
                      placeholder="admin@school.edu"
                      aria-invalid={Boolean(fieldErrors.email)}
                      className={invalidFieldClass(Boolean(fieldErrors.email))}
                    />
                    <FieldError message={fieldErrors.email} />
                  </div>

                  <LivePasswordFields
                    mode="admin"
                    username={username || adminUser?.username || ''}
                    passwordLabel="New Password *"
                    confirmLabel="Confirm Password *"
                    password={password}
                    confirmPassword={confirmPassword}
                    onPasswordChange={(val) => {
                      setPassword(val);
                      clearFieldErr('password');
                    }}
                    onConfirmPasswordChange={(val) => {
                      setConfirmPassword(val);
                      clearFieldErr('confirmPassword');
                    }}
                    passwordError={fieldErrors.password}
                    confirmError={fieldErrors.confirmPassword}
                  />

                  <FormErrorBanner message={error} />

                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => void logoutAdmin()}
                      className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      Sign out
                    </button>
                  </div>
                  <Button type="submit" variant="primary" className="w-full" disabled={busy}>
                    {busy ? 'Upgrading Account…' : 'Confirm & Migrate to Super Admin'}
                  </Button>
                </form>
              </motion.div>
            ) : isSetup ? (
              <motion.div
                key="setup"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="space-y-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[17px] font-semibold tracking-tight">Set Up Primary Super Admin</h2>
                    <Badge tone="accent">One-Time Setup</Badge>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Create the single primary Super Admin account. Secured with Argon2id hashing and single-use recovery codes.
                  </p>
                </div>

                <form onSubmit={handleSetup} className="space-y-3 text-xs" noValidate>
                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Full Name *</label>
                    <Input
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        clearFieldErr('fullName');
                      }}
                      placeholder="Principal / Lab Director"
                      aria-invalid={Boolean(fieldErrors.fullName)}
                      className={invalidFieldClass(Boolean(fieldErrors.fullName))}
                    />
                    <FieldError message={fieldErrors.fullName} />
                  </div>
                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Username *</label>
                    <Input
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        clearFieldErr('username');
                      }}
                      placeholder="superadmin"
                      autoComplete="username"
                      aria-invalid={Boolean(fieldErrors.username)}
                      className={invalidFieldClass(Boolean(fieldErrors.username))}
                    />
                    <FieldError message={fieldErrors.username} />
                  </div>
                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Email (Optional)</label>
                    <Input
                      type="email"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        clearFieldErr('email');
                      }}
                      placeholder="it@smbm.edu.in"
                      aria-invalid={Boolean(fieldErrors.email)}
                      className={invalidFieldClass(Boolean(fieldErrors.email))}
                    />
                    <FieldError message={fieldErrors.email} />
                  </div>

                  <LivePasswordFields
                    mode="admin"
                    username={username}
                    password={password}
                    confirmPassword={confirmPassword}
                    onPasswordChange={(val) => {
                      setPassword(val);
                      clearFieldErr('password');
                    }}
                    onConfirmPasswordChange={(val) => {
                      setConfirmPassword(val);
                      clearFieldErr('confirmPassword');
                    }}
                    passwordError={fieldErrors.password}
                    confirmError={fieldErrors.confirmPassword}
                  />

                  <FormErrorBanner message={error} />

                  <Button type="submit" variant="primary" size="lg" className="w-full mt-1" disabled={busy}>
                    {busy ? 'Creating Primary Account…' : 'Create Super Admin & Generate Recovery Codes'}
                  </Button>
                </form>
              </motion.div>
            ) : view === 'recover' ? (
              <motion.div
                key="recover"
                initial={{ opacity: 0, x: 8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.18 }}
                className="space-y-4"
              >
                <div className="flex items-start gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[var(--accent-soft)] text-[var(--accent)]">
                    <KeyRound className="h-4.5 w-4.5" />
                  </div>
                  <div>
                    <h2 className="text-[16px] font-semibold">Account Recovery</h2>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Reset your password with a single-use recovery code. All active sessions will be invalidated.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleRecover} className="space-y-3 text-xs" noValidate>
                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Username *</label>
                    <Input
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        clearFieldErr('username');
                      }}
                      autoComplete="username"
                      aria-invalid={Boolean(fieldErrors.username)}
                      className={invalidFieldClass(Boolean(fieldErrors.username))}
                    />
                    <FieldError message={fieldErrors.username} />
                  </div>
                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Single-Use Recovery Code *</label>
                    <Input
                      value={recoveryCode}
                      onChange={(e) => {
                        setRecoveryCode(e.target.value.toUpperCase());
                        clearFieldErr('recoveryCode');
                      }}
                      placeholder="SMBM-RC-XXXX-XXXX"
                      aria-invalid={Boolean(fieldErrors.recoveryCode)}
                      className={`font-mono text-[11px] ${invalidFieldClass(Boolean(fieldErrors.recoveryCode))}`}
                    />
                    <FieldError message={fieldErrors.recoveryCode} />
                  </div>

                  <LivePasswordFields
                    mode="admin"
                    username={username}
                    passwordLabel="New Password *"
                    confirmLabel="Confirm Password *"
                    password={password}
                    confirmPassword={confirmPassword}
                    onPasswordChange={(val) => {
                      setPassword(val);
                      clearFieldErr('password');
                    }}
                    onConfirmPasswordChange={(val) => {
                      setConfirmPassword(val);
                      clearFieldErr('confirmPassword');
                    }}
                    passwordError={fieldErrors.password}
                    confirmError={fieldErrors.confirmPassword}
                  />

                  <FormErrorBanner message={error} />

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        resetFeedback();
                        setView('login');
                      }}
                    >
                      Back to Sign In
                    </Button>
                    <Button type="submit" variant="primary" disabled={busy}>
                      {busy ? 'Recovering…' : 'Reset Password'}
                    </Button>
                  </div>
                </form>
              </motion.div>
            ) : (
              <motion.div
                key="login"
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 8 }}
                transition={{ duration: 0.18 }}
                className="space-y-4"
              >
                <div className="space-y-1 text-center">
                  <h2 className="text-[17px] font-semibold tracking-tight">Administrator Sign In</h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Your role and permissions are verified automatically upon sign-in.
                  </p>
                </div>

                {notice && !error && (
                  <div className="rounded-[12px] border border-[#16a34a]/30 bg-[#16a34a]/10 px-3.5 py-2.5 text-xs text-[#15803d] dark:text-[#30d158]">
                    {notice}
                  </div>
                )}

                <form onSubmit={handleLogin} className="space-y-3.5 text-xs" noValidate>
                  <div>
                    <label className="block mb-1.5 font-medium text-[var(--text-secondary)]">Username *</label>
                    <Input
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        clearFieldErr('username');
                      }}
                      placeholder="Enter your username"
                      autoComplete="username"
                      aria-invalid={Boolean(fieldErrors.username)}
                      className={`h-10 rounded-[12px] ${invalidFieldClass(Boolean(fieldErrors.username))}`}
                    />
                    <FieldError message={fieldErrors.username} />
                  </div>

                  <div>
                    <label className="block mb-1.5 font-medium text-[var(--text-secondary)]">Password *</label>
                    <div className="relative">
                      <Input
                        type={showLoginPw ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          clearFieldErr('password');
                        }}
                        placeholder="Enter your password"
                        autoComplete="current-password"
                        aria-invalid={Boolean(fieldErrors.password)}
                        className={`h-10 rounded-[12px] pr-10 ${invalidFieldClass(Boolean(fieldErrors.password))}`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowLoginPw((v) => !v)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        aria-label={showLoginPw ? 'Hide password' : 'Show password'}
                      >
                        {showLoginPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <FieldError message={fieldErrors.password} />
                  </div>

                  {totpStep && (
                    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}>
                      <label className="block mb-1.5 font-medium text-[var(--text-secondary)]">
                        6-Digit Authenticator Code *
                      </label>
                      <Input
                        value={totpCode}
                        onChange={(e) => {
                          setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                          clearFieldErr('totpCode');
                        }}
                        placeholder="000000"
                        inputMode="numeric"
                        aria-invalid={Boolean(fieldErrors.totpCode)}
                        className={`h-10 rounded-[12px] font-mono text-center tracking-[0.35em] ${invalidFieldClass(Boolean(fieldErrors.totpCode))}`}
                        autoFocus
                      />
                      <FieldError message={fieldErrors.totpCode} />
                    </motion.div>
                  )}

                  <FormErrorBanner message={error} />

                  <Button type="submit" variant="primary" size="lg" className="w-full h-10 rounded-[12px]" disabled={busy}>
                    <Lock className="h-3.5 w-3.5" />
                    {busy ? 'Signing In…' : totpStep ? 'Verify & Sign In' : 'Sign In'}
                  </Button>

                  <div className="flex items-center justify-center pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        resetFeedback();
                        setView('recover');
                      }}
                      className="text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      Account Recovery
                    </button>
                  </div>
                </form>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 px-2 text-[11px] text-[var(--text-muted)]">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[#16a34a]" />
            Argon2id · HttpOnly · CSRF · {health?.tlsEnabled ? 'HTTPS' : 'Local'}
          </span>
          <button
            type="button"
            onClick={() => setAppMode('demo')}
            className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <FlaskConical className="h-3 w-3" /> Preview Demo Mode
          </button>
        </div>
      </motion.div>
    </div>
  );
}
