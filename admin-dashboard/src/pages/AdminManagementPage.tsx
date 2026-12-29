import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  MonitorSmartphone,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  ShieldBan,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
} from 'lucide-react';
import {
  liveApi,
  type ActiveSessionInfo,
  type AdminWorkstationOption,
  type ApiError,
  type AuthAttemptInfo,
  type LiveAdminUser,
  type PermissionDefinition,
} from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { formatRelativeTime } from '@/lib/utils';
import { ReauthModal } from '@/components/ui/ReauthModal';
import {
  FieldError,
  FormErrorBanner,
  LivePasswordFields,
  invalidFieldClass,
  validateAdminPasswordClient,
} from '@/components/ui/FormFeedback';
import { Badge, Button, Card, Input, Modal, PageHeader, Select, Toggle } from '@/components/ui/primitives';

const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,62}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

export function AdminManagementPage() {
  const navigate = useNavigate();
  const { adminUser, permissionCatalog } = useLiveStore();

  const [tab, setTab] = useState<'admins' | 'sessions'>('admins');
  const [users, setUsers] = useState<LiveAdminUser[]>([]);
  const [workstations, setWorkstations] = useState<AdminWorkstationOption[]>([]);
  const [sessions, setSessions] = useState<ActiveSessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<LiveAdminUser | null>(null);
  const [assignTarget, setAssignTarget] = useState<LiveAdminUser | null>(null);
  const [resetTarget, setResetTarget] = useState<LiveAdminUser | null>(null);
  const [historyTarget, setHistoryTarget] = useState<LiveAdminUser | null>(null);
  const [loginAttempts, setLoginAttempts] = useState<AuthAttemptInfo[]>([]);
  const [pendingReauthAction, setPendingReauthAction] = useState<(() => Promise<void>) | null>(null);

  // Create form state + inside-modal errors
  const [cFullName, setCFullName] = useState('');
  const [cUsername, setCUsername] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cPassword, setCPassword] = useState('');
  const [cConfirm, setCConfirm] = useState('');
  const [cPerms, setCPerms] = useState<string[]>([]);
  const [cWorkstationId, setCWorkstationId] = useState('');
  const [cComputerName, setCComputerName] = useState('');
  const [cIpAddress, setCIpAddress] = useState('');
  const [cRestrict, setCRestrict] = useState(false);
  const [cBusy, setCBusy] = useState(false);
  const [cError, setCError] = useState('');
  const [cFieldErrors, setCFieldErrors] = useState<Record<string, string>>({});

  // Edit form state + inside-modal errors
  const [eFullName, setEFullName] = useState('');
  const [eEmail, setEEmail] = useState('');
  const [eWorkstationId, setEWorkstationId] = useState('');
  const [eComputerName, setEComputerName] = useState('');
  const [eIpAddress, setEIpAddress] = useState('');
  const [eRestrict, setERestrict] = useState(false);
  const [eReauthPassword, setEReauthPassword] = useState('');
  const [eReauthTotp, setEReauthTotp] = useState('');
  const [eBusy, setEBusy] = useState(false);
  const [eError, setEError] = useState('');
  const [eFieldErrors, setEFieldErrors] = useState<Record<string, string>>({});

  // Change Assigned Computer / IP modal state
  const [aWorkstationId, setAWorkstationId] = useState('');
  const [aComputerName, setAComputerName] = useState('');
  const [aIpAddress, setAIpAddress] = useState('');
  const [aRestrict, setARestrict] = useState(true);
  const [aReauthPassword, setAReauthPassword] = useState('');
  const [aReauthTotp, setAReauthTotp] = useState('');
  const [aBusy, setABusy] = useState(false);
  const [aError, setAError] = useState('');
  const [aFieldErrors, setAFieldErrors] = useState<Record<string, string>>({});

  // Reset form state + inside-modal errors
  const [rPassword, setRPassword] = useState('');
  const [rConfirm, setRConfirm] = useState('');
  const [rBusy, setRBusy] = useState(false);
  const [rError, setRError] = useState('');
  const [rFieldErrors, setRFieldErrors] = useState<Record<string, string>>({});

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), 4500);
  };

  const loadData = useCallback(async () => {
    if (adminUser?.role !== 'SUPER_ADMIN') return;
    setError('');
    try {
      const [uRes, sRes, wRes] = await Promise.all([
        liveApi.adminUsers(),
        liveApi.activeSessions(),
        liveApi.adminWorkstations(),
      ]);
      setUsers(uRes.users);
      setSessions(sRes.sessions);
      setWorkstations(wRes.workstations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load admin records.');
    } finally {
      setLoading(false);
    }
  }, [adminUser?.role]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (adminUser?.role !== 'SUPER_ADMIN') {
    return (
      <div className="space-y-5">
        <PageHeader title="Admin Management" description="Super Admin exclusive module." />
        <Card className="p-10 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] bg-[#ef4444]/12 text-[#ef4444]">
            <ShieldBan className="h-6 w-6" />
          </div>
          <h2 className="text-base font-semibold">Super Admin Access Required</h2>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            Lab Admins cannot view, modify, or grant privileges to administrator accounts.
          </p>
        </Card>
      </div>
    );
  }

  const runWithReauth = async (
    fn: () => Promise<void>,
    onModalError?: (msg: string) => void,
  ) => {
    try {
      await fn();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'REAUTH_REQUIRED' || apiErr.code === 'REAUTH_FAILED') {
        setPendingReauthAction(() => fn);
        return;
      }
      if (onModalError) onModalError(apiErr.message || 'Operation failed.');
      else showToast('err', apiErr.message || 'Operation failed.');
    }
  };

  const assignablePerms: PermissionDefinition[] = permissionCatalog.filter(
    (p) => p.implemented && !p.superAdminExclusive,
  );

  const openCreateModal = () => {
    setCFullName('');
    setCUsername('');
    setCEmail('');
    setCPassword('');
    setCConfirm('');
    setCPerms(assignablePerms.filter((p) => p.defaultLabAdmin).map((p) => p.key));
    setCWorkstationId('');
    setCComputerName('');
    setCIpAddress('');
    setCRestrict(false);
    setCError('');
    setCFieldErrors({});
    setCreateOpen(true);
  };

  const openAssignModal = (u: LiveAdminUser) => {
    setAssignTarget(u);
    setAWorkstationId(u.assignedComputerId ?? '');
    setAComputerName(u.assignedComputerName ?? '');
    setAIpAddress(u.assignedIpAddress ?? '');
    setARestrict(u.restrictToAssignedComputer ?? true);
    setAReauthPassword('');
    setAReauthTotp('');
    setAError('');
    setAFieldErrors({});
  };

  const openEditModal = (u: LiveAdminUser) => {
    setEditTarget(u);
    setEFullName(u.fullName);
    setEEmail(u.email || '');
    setEWorkstationId(u.assignedComputerId ?? '');
    setEComputerName(u.assignedComputerName ?? '');
    setEIpAddress(u.assignedIpAddress ?? '');
    setERestrict(Boolean(u.restrictToAssignedComputer));
    setEReauthPassword('');
    setEReauthTotp('');
    setEError('');
    setEFieldErrors({});
  };

  const isEditWorkstationChanged = (u: LiveAdminUser | null): boolean => {
    if (!u || u.role === 'SUPER_ADMIN') return false;
    return (
      (eWorkstationId || null) !== (u.assignedComputerId ?? null) ||
      (eComputerName.trim() || null) !== (u.assignedComputerName ?? null) ||
      (eIpAddress.trim() || null) !== (u.assignedIpAddress ?? null) ||
      eRestrict !== Boolean(u.restrictToAssignedComputer)
    );
  };

  const validateWorkstationFields = (
    computerName: string,
    ipAddress: string,
    restrict: boolean,
  ): Record<string, string> => {
    const errs: Record<string, string> = {};
    const cleanName = computerName.trim();
    const cleanIp = ipAddress.trim();
    if (cleanIp && !IPV4_RE.test(cleanIp)) {
      errs.assignedIpAddress = 'Enter a valid IPv4 address (e.g., 192.168.0.210).';
    }
    if (restrict && !cleanName) {
      errs.assignedComputerName = 'Assigned computer name is required when login restriction is enabled.';
    }
    if (restrict && !cleanIp) {
      errs.assignedIpAddress = 'Assigned IP address is required when login restriction is enabled.';
    }
    return errs;
  };

  const submitCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setCError('');
    const errs: Record<string, string> = {};
    if (!cFullName.trim()) errs.fullName = 'Full name is required.';
    if (!cUsername.trim()) errs.username = 'Username is required.';
    else if (!USERNAME_RE.test(cUsername.trim())) {
      errs.username = 'Use 3–63 characters (letters, numbers, ., _, -).';
    }
    if (cEmail.trim() && !EMAIL_RE.test(cEmail.trim())) {
      errs.email = 'Enter a valid email address or leave blank.';
    }
    const pwErr = validateAdminPasswordClient(cPassword, cUsername);
    if (pwErr) errs.password = pwErr;
    if (!cConfirm) errs.confirmPassword = 'Confirm password is required.';
    else if (cPassword !== cConfirm) errs.confirmPassword = 'Passwords do not match.';

    Object.assign(errs, validateWorkstationFields(cComputerName, cIpAddress, cRestrict));

    if (Object.keys(errs).length > 0) {
      setCFieldErrors(errs);
      setCError('Please correct the highlighted fields above before creating the Lab Admin.');
      return;
    }

    setCFieldErrors({});
    setCBusy(true);
    try {
      await runWithReauth(
        async () => {
          await liveApi.createLabAdmin({
            fullName: cFullName.trim(),
            username: cUsername.trim(),
            email: cEmail.trim() || undefined,
            password: cPassword,
            confirmPassword: cConfirm,
            permissions: cPerms,
            assignedComputerId: cWorkstationId || null,
            assignedComputerName: cComputerName.trim() || null,
            assignedIpAddress: cIpAddress.trim() || null,
            restrictToAssignedComputer: cRestrict,
          });
          setCreateOpen(false);
          setCPassword('');
          setCConfirm('');
          showToast('ok', `Created Lab Admin "${cUsername.trim()}".`);
          await loadData();
        },
        (msg) => {
          setCError(msg);
          const f: Record<string, string> = {};
          if (/username|already exists/i.test(msg)) f.username = msg;
          else if (/email/i.test(msg)) f.email = msg;
          else if (/full name/i.test(msg)) f.fullName = msg;
          else if (/ip|ipv4/i.test(msg)) f.assignedIpAddress = msg;
          else if (/computer name|workstation/i.test(msg)) f.assignedComputerName = msg;
          else if (/match/i.test(msg)) f.confirmPassword = msg;
          else if (/password/i.test(msg)) f.password = msg;
          if (Object.keys(f).length > 0) setCFieldErrors(f);
        },
      );
    } finally {
      setCBusy(false);
    }
  };

  const submitEdit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!editTarget) return;
    setEError('');
    const errs: Record<string, string> = {};
    if (!eFullName.trim()) errs.fullName = 'Full name cannot be empty.';
    if (eEmail.trim() && !EMAIL_RE.test(eEmail.trim())) {
      errs.email = 'Enter a valid email address or leave blank.';
    }
    const wsChanged = isEditWorkstationChanged(editTarget);
    if (editTarget.role !== 'SUPER_ADMIN') {
      Object.assign(errs, validateWorkstationFields(eComputerName, eIpAddress, eRestrict));
    }
    if (wsChanged && !eReauthPassword) {
      errs.reauthPassword = 'Enter your Super Admin password to confirm workstation/IP changes.';
    }
    if (wsChanged && adminUser?.totpEnabled && !eReauthTotp.trim()) {
      errs.reauthTotp = 'Enter your 6-digit authenticator code.';
    }
    if (Object.keys(errs).length > 0) {
      setEFieldErrors(errs);
      setEError('Please fix the highlighted fields above.');
      return;
    }

    setEFieldErrors({});
    setEBusy(true);
    try {
      await runWithReauth(
        async () => {
          const res = await liveApi.updateAdminUser(editTarget.id, {
            fullName: eFullName.trim(),
            email: eEmail.trim(),
            ...(editTarget.role !== 'SUPER_ADMIN'
              ? {
                  assignedComputerId: eWorkstationId || null,
                  assignedComputerName: eComputerName.trim() || null,
                  assignedIpAddress: eIpAddress.trim() || null,
                  restrictToAssignedComputer: eRestrict,
                }
              : {}),
            ...(wsChanged ? { reauthPassword: eReauthPassword, reauthTotpCode: eReauthTotp.trim() || undefined } : {}),
          });
          setEditTarget(null);
          setEReauthPassword('');
          setEReauthTotp('');
          showToast(
            'ok',
            res.sessionsInvalidated
              ? `Updated "${editTarget.username}" and invalidated previous Lab Admin sessions.`
              : `Updated "${editTarget.username}".`,
          );
          await loadData();
        },
        (msg) => {
          setEError(msg);
          if (/email/i.test(msg)) setEFieldErrors({ email: msg });
          else if (/name/i.test(msg) && !/computer/i.test(msg)) setEFieldErrors({ fullName: msg });
          else if (/ip|ipv4/i.test(msg)) setEFieldErrors({ assignedIpAddress: msg });
          else if (/computer|workstation/i.test(msg)) setEFieldErrors({ assignedComputerName: msg });
          else if (/reauth|password|incorrect/i.test(msg)) setEFieldErrors({ reauthPassword: msg });
          else if (/authenticator|totp/i.test(msg)) setEFieldErrors({ reauthTotp: msg });
        },
      );
    } finally {
      setEBusy(false);
    }
  };

  const submitAssignWorkstation = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!assignTarget) return;
    setAError('');
    const errs = validateWorkstationFields(aComputerName, aIpAddress, aRestrict);
    if (!aReauthPassword) {
      errs.reauthPassword = 'Super Admin password is required to change the assigned computer.';
    }
    if (adminUser?.totpEnabled && !aReauthTotp.trim()) {
      errs.reauthTotp = '6-digit authenticator code is required.';
    }
    if (Object.keys(errs).length > 0) {
      setAFieldErrors(errs);
      setAError('Please complete the highlighted fields before applying the reassignment.');
      return;
    }

    setAFieldErrors({});
    setABusy(true);
    try {
      const res = await liveApi.assignAdminWorkstation(assignTarget.id, {
        assignedComputerId: aWorkstationId || null,
        assignedComputerName: aComputerName.trim() || null,
        assignedIpAddress: aIpAddress.trim() || null,
        restrictToAssignedComputer: aRestrict,
        reauthPassword: aReauthPassword,
        reauthTotpCode: aReauthTotp.trim() || undefined,
      });
      setAssignTarget(null);
      setAReauthPassword('');
      setAReauthTotp('');
      showToast(
        'ok',
        `Assigned "${assignTarget.username}" to ${res.user.assignedComputerName || 'unrestricted'} (${res.user.assignedIpAddress || '—'}). Invalidated ${res.revokedSessionsCount} session(s).`,
      );
      await loadData();
    } catch (err) {
      const apiErr = err as ApiError;
      const msg = apiErr.message || 'Unable to change assigned computer.';
      setAError(msg);
      if (/ip|ipv4/i.test(msg)) setAFieldErrors({ assignedIpAddress: msg });
      else if (/workstation|computer/i.test(msg)) setAFieldErrors({ assignedComputerName: msg });
      else if (/authenticator|totp/i.test(msg)) setAFieldErrors({ reauthTotp: msg });
      else if (/password|reauth|incorrect/i.test(msg)) setAFieldErrors({ reauthPassword: msg });
    } finally {
      setABusy(false);
    }
  };

  const submitResetPassword = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!resetTarget) return;
    setRError('');
    const errs: Record<string, string> = {};
    const pwErr = validateAdminPasswordClient(rPassword, resetTarget.username);
    if (pwErr) errs.password = pwErr;
    if (!rConfirm) errs.confirmPassword = 'Confirm password is required.';
    else if (rPassword !== rConfirm) errs.confirmPassword = 'Passwords do not match.';

    if (Object.keys(errs).length > 0) {
      setRFieldErrors(errs);
      setRError('Please meet all password requirements before resetting.');
      return;
    }

    setRFieldErrors({});
    setRBusy(true);
    try {
      await runWithReauth(
        async () => {
          await liveApi.resetAdminPassword(resetTarget.id, {
            newPassword: rPassword,
            confirmPassword: rConfirm,
          });
          setResetTarget(null);
          setRPassword('');
          setRConfirm('');
          showToast('ok', `Password reset for "${resetTarget.username}" and active sessions revoked.`);
          await loadData();
        },
        (msg) => {
          setRError(msg);
          if (/match/i.test(msg)) setRFieldErrors({ confirmPassword: msg });
          else if (/password/i.test(msg)) setRFieldErrors({ password: msg });
        },
      );
    } finally {
      setRBusy(false);
    }
  };

  const openLoginHistory = async (u: LiveAdminUser) => {
    setHistoryTarget(u);
    setLoginAttempts([]);
    try {
      const res = await liveApi.adminLoginHistory(u.id);
      setLoginAttempts(res.attempts);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Unable to load login history.');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Admin Management"
        description="Super Admin exclusive · Manage Lab Admin accounts, credentials, custom permissions, and active sessions."
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => void loadData()}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
            <Button size="sm" variant="primary" onClick={openCreateModal}>
              <Plus className="h-3.5 w-3.5" /> Create Lab Admin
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

      {/* Segmented Tabs */}
      <div className="inline-flex items-center rounded-[12px] border border-[var(--border)] bg-[var(--card)] p-1">
        <button
          type="button"
          onClick={() => setTab('admins')}
          className={`rounded-[9px] px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
            tab === 'admins' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'
          }`}
        >
          Administrators ({users.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('sessions')}
          className={`rounded-[9px] px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
            tab === 'sessions' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'
          }`}
        >
          Active Sessions ({sessions.length})
        </button>
      </div>

      {tab === 'admins' ? (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Admin Name</th>
                  <th className="px-4 py-3 font-medium">Username</th>
                  <th className="px-4 py-3 font-medium">Current Assigned IP</th>
                  <th className="px-4 py-3 font-medium">Computer Name</th>
                  <th className="px-4 py-3 font-medium">Last Login IP</th>
                  <th className="px-4 py-3 font-medium">Role & Status</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-[var(--text-muted)]">
                      Loading administrator accounts…
                    </td>
                  </tr>
                ) : (
                  users.map((u) => {
                    const isSuper = u.role === 'SUPER_ADMIN';
                    return (
                      <tr key={u.id} className="hover:bg-[var(--card-elevated)]/50">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[var(--text-primary)]">{u.fullName}</div>
                          {u.email && <div className="text-[11px] text-[var(--text-muted)]">{u.email}</div>}
                          {!isSuper && (
                            <button
                              type="button"
                              onClick={() => navigate(`/permissions?admin=${encodeURIComponent(u.id)}`)}
                              className="mt-0.5 text-[10px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              {u.permissions.length} permission(s) · Configure
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-primary)]">
                          @{u.username}
                        </td>
                        <td className="px-4 py-3">
                          {isSuper ? (
                            <span className="text-[11px] text-[var(--text-muted)]">Any LAN PC</span>
                          ) : u.assignedIpAddress ? (
                            <div className="space-y-0.5">
                              <div className="font-mono text-[11px] text-[var(--text-primary)]">{u.assignedIpAddress}</div>
                              <Badge tone={u.restrictToAssignedComputer ? 'online' : 'neutral'} className="text-[9px] px-1.5 py-0">
                                {u.restrictToAssignedComputer ? (
                                  <>
                                    <Lock className="h-2.5 w-2.5" /> Restricted
                                  </>
                                ) : (
                                  'Advisory'
                                )}
                              </Badge>
                            </div>
                          ) : (
                            <span className="text-[11px] text-[var(--text-muted)]">Not assigned</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {isSuper ? (
                            <span className="text-[11px] text-[var(--text-muted)]">—</span>
                          ) : u.assignedComputerName ? (
                            <div className="space-y-0.5">
                              <div className="font-medium text-[var(--text-primary)]">{u.assignedComputerName}</div>
                              {u.assignedDeviceUuid && (
                                <div className="text-[10px] text-[#15803d] dark:text-[#30d158] flex items-center gap-1">
                                  <ShieldCheck className="h-3 w-3" /> Verified Identity
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-[var(--text-muted)]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[var(--text-secondary)]">
                          {u.lastLoginIp ? (
                            <div>
                              <div className="font-mono text-[11px] text-[var(--text-primary)]">{u.lastLoginIp}</div>
                              {u.lastLoginAtIso && (
                                <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                                  {formatRelativeTime(u.lastLoginAtIso)}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[var(--text-muted)]">Never</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={isSuper ? 'accent' : 'neutral'}>
                              {isSuper ? <ShieldCheck className="h-3 w-3" /> : <Shield className="h-3 w-3" />}
                              {isSuper ? (u.isPrimarySuperAdmin ? 'Primary Super Admin' : 'Super Admin') : 'Lab Admin'}
                            </Badge>
                            <Badge tone={u.isActive ? 'online' : 'danger'}>
                              {u.isActive ? 'Active' : 'Disabled'}
                            </Badge>
                          </div>
                          <div className="mt-1 text-[10px] text-[var(--text-muted)] tabular-nums">
                            {u.activeSessionCount ?? 0} active session(s)
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            {!isSuper && (
                              <Button
                                size="sm"
                                variant="secondary"
                                className="h-7 px-2 text-[11px]"
                                title="Change Assigned IP / Workstation"
                                onClick={() => openAssignModal(u)}
                              >
                                <Network className="h-3 w-3" /> Change Assigned IP
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2"
                              title="Login History"
                              onClick={() => void openLoginHistory(u)}
                            >
                              <Clock className="h-3.5 w-3.5" />
                            </Button>
                            {(!isSuper || u.id === adminUser.id) && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2"
                                title="Edit Details"
                                onClick={() => openEditModal(u)}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {!isSuper && (
                              <>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2"
                                  title="Reset Password"
                                  onClick={() => {
                                    setResetTarget(u);
                                    setRPassword('');
                                    setRConfirm('');
                                    setRError('');
                                    setRFieldErrors({});
                                  }}
                                >
                                  <KeyRound className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2"
                                  title="Revoke All Sessions"
                                  onClick={() =>
                                    void runWithReauth(async () => {
                                      const res = await liveApi.revokeAllSessions({ userId: u.id });
                                      showToast('ok', `Revoked ${res.revokedCount} session(s) for "${u.username}".`);
                                      await loadData();
                                    })
                                  }
                                >
                                  <LogOut className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2"
                                  title={u.isActive ? 'Disable Admin' : 'Enable Admin'}
                                  onClick={() =>
                                    void runWithReauth(async () => {
                                      await liveApi.setAdminUserStatus(u.id, !u.isActive);
                                      showToast('ok', `${u.isActive ? 'Disabled' : 'Enabled'} "${u.username}".`);
                                      await loadData();
                                    })
                                  }
                                >
                                  {u.isActive ? <UserX className="h-3.5 w-3.5 text-[#d97706]" /> : <UserCheck className="h-3.5 w-3.5 text-[#16a34a]" />}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-[#ef4444]"
                                  title="Delete Lab Admin"
                                  onClick={() => {
                                    if (!window.confirm(`Permanently delete Lab Admin "${u.username}"?`)) return;
                                    void runWithReauth(async () => {
                                      await liveApi.deleteAdminUser(u.id);
                                      showToast('ok', `Deleted Lab Admin "${u.username}".`);
                                      await loadData();
                                    });
                                  }}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <Card className="p-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <MonitorSmartphone className="h-4 w-4 text-[var(--accent)]" /> Active Administrator Sessions
              </h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                Force-logout individual sessions or revoke all other active sessions immediately.
              </p>
            </div>
            <Button
              size="sm"
              variant="danger"
              disabled={sessions.filter((s) => !s.isCurrent).length === 0}
              onClick={() => {
                if (!window.confirm('Revoke ALL other active administrator sessions immediately?')) return;
                void runWithReauth(async () => {
                  const res = await liveApi.revokeAllSessions({ includeCurrent: false });
                  showToast('ok', `Revoked ${res.revokedCount} other session(s).`);
                  await loadData();
                });
              }}
            >
              <LogOut className="h-3.5 w-3.5" /> Revoke All Sessions
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Administrator</th>
                  <th className="px-4 py-3 font-medium">Device / Browser</th>
                  <th className="px-4 py-3 font-medium">IP Address</th>
                  <th className="px-4 py-3 font-medium">Login Time</th>
                  <th className="px-4 py-3 font-medium">Last Activity</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-[var(--card-elevated)]/50">
                    <td className="px-4 py-2.5">
                      <div className="font-medium flex items-center gap-1.5">
                        {s.fullName}
                        {s.isCurrent && <Badge tone="online">This Session</Badge>}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)] font-mono">@{s.username} · {s.role}</div>
                    </td>
                    <td className="px-4 py-2.5 max-w-xs truncate text-[var(--text-secondary)]" title={s.deviceInfo}>
                      {s.deviceInfo}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">{s.ipAddress}</td>
                    <td className="px-4 py-2.5 tabular-nums text-[var(--text-secondary)]">{formatRelativeTime(s.loginTimeIso)}</td>
                    <td className="px-4 py-2.5 tabular-nums text-[var(--text-secondary)]">{formatRelativeTime(s.lastActivityIso)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <Button
                        size="sm"
                        variant={s.isCurrent ? 'secondary' : 'danger'}
                        onClick={async () => {
                          if (!window.confirm(`Force logout session for "@${s.username}"?`)) return;
                          await liveApi.revokeSession(s.id);
                          showToast('ok', `Forced logout for "@${s.username}".`);
                          await loadData();
                        }}
                      >
                        Force Logout
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Create Lab Admin Modal — Sticky Error Banner above Cancel / Create buttons */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Lab Admin Account"
        description="Assign delegated permissions. System Management and Delete History remain exclusive to Super Admin."
        maxWidth="max-w-xl"
        errorBanner={<FormErrorBanner message={cError} />}
        footer={
          <>
            <Button type="button" variant="secondary" disabled={cBusy} onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" disabled={cBusy} onClick={() => void submitCreate()}>
              <UserPlus className="h-3.5 w-3.5" /> {cBusy ? 'Creating…' : 'Create Lab Admin'}
            </Button>
          </>
        }
      >
        <form onSubmit={submitCreate} className="space-y-3 text-xs" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Full Name *</label>
              <Input
                value={cFullName}
                onChange={(e) => {
                  setCFullName(e.target.value);
                  if (cFieldErrors.fullName) setCFieldErrors((f) => ({ ...f, fullName: '' }));
                }}
                placeholder="e.g., Priya Nair"
                aria-invalid={Boolean(cFieldErrors.fullName)}
                className={invalidFieldClass(Boolean(cFieldErrors.fullName))}
              />
              <FieldError message={cFieldErrors.fullName} />
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Username *</label>
              <Input
                value={cUsername}
                onChange={(e) => {
                  setCUsername(e.target.value);
                  if (cFieldErrors.username) setCFieldErrors((f) => ({ ...f, username: '' }));
                }}
                placeholder="e.g., labadmin1"
                aria-invalid={Boolean(cFieldErrors.username)}
                className={invalidFieldClass(Boolean(cFieldErrors.username))}
              />
              <FieldError message={cFieldErrors.username} />
            </div>
          </div>

          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Email (Optional)</label>
            <Input
              type="email"
              value={cEmail}
              onChange={(e) => {
                setCEmail(e.target.value);
                if (cFieldErrors.email) setCFieldErrors((f) => ({ ...f, email: '' }));
              }}
              placeholder="lab@smbm.edu.in"
              aria-invalid={Boolean(cFieldErrors.email)}
              className={invalidFieldClass(Boolean(cFieldErrors.email))}
            />
            <FieldError message={cFieldErrors.email} />
          </div>

          <LivePasswordFields
            mode="admin"
            username={cUsername}
            password={cPassword}
            confirmPassword={cConfirm}
            onPasswordChange={(val) => {
              setCPassword(val);
              if (cFieldErrors.password) setCFieldErrors((f) => ({ ...f, password: '' }));
            }}
            onConfirmPasswordChange={(val) => {
              setCConfirm(val);
              if (cFieldErrors.confirmPassword) setCFieldErrors((f) => ({ ...f, confirmPassword: '' }));
            }}
            passwordError={cFieldErrors.password}
            confirmError={cFieldErrors.confirmPassword}
          />

          {/* Assigned Admin Workstation */}
          <div className="pt-2 border-t border-[var(--border)] space-y-2.5">
            <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
              <Laptop className="h-3.5 w-3.5 text-[var(--accent)]" /> Assigned Admin Workstation
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Select Registered Admin Workstation</label>
              <Select
                className="w-full"
                value={cWorkstationId}
                onChange={(e) => {
                  const id = e.target.value;
                  setCWorkstationId(id);
                  const ws = workstations.find((w) => w.id === id);
                  if (ws) {
                    setCComputerName(ws.hostname);
                    setCIpAddress(ws.ipAddress);
                    setCFieldErrors((f) => ({ ...f, assignedComputerName: '', assignedIpAddress: '' }));
                  }
                }}
              >
                <option value="">— Select registered workstation or enter manually —</option>
                {workstations.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.hostname} · {w.ipAddress} ({w.enrollmentStatus === 'enrolled' ? 'Verified' : 'Manual'})
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Assigned Computer Name</label>
                <Input
                  value={cComputerName}
                  onChange={(e) => {
                    setCComputerName(e.target.value);
                    if (cFieldErrors.assignedComputerName) setCFieldErrors((f) => ({ ...f, assignedComputerName: '' }));
                  }}
                  placeholder="e.g., LAB-ADMIN-PC-01"
                  aria-invalid={Boolean(cFieldErrors.assignedComputerName)}
                  className={invalidFieldClass(Boolean(cFieldErrors.assignedComputerName))}
                />
                <FieldError message={cFieldErrors.assignedComputerName} />
              </div>
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Assigned IP Address</label>
                <Input
                  value={cIpAddress}
                  onChange={(e) => {
                    setCIpAddress(e.target.value);
                    if (cFieldErrors.assignedIpAddress) setCFieldErrors((f) => ({ ...f, assignedIpAddress: '' }));
                  }}
                  placeholder="e.g., 192.168.0.210"
                  aria-invalid={Boolean(cFieldErrors.assignedIpAddress)}
                  className={invalidFieldClass(Boolean(cFieldErrors.assignedIpAddress))}
                />
                <FieldError message={cFieldErrors.assignedIpAddress} />
              </div>
            </div>
            <div className="flex items-center justify-between rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
              <div>
                <div className="font-medium text-[var(--text-primary)]">Restrict Login to Assigned Computer</div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  Uses server-observed IP address and enrolled workstation identity (never browser-supplied IP).
                </div>
              </div>
              <Toggle
                checked={cRestrict}
                onChange={setCRestrict}
                label="Restrict Login to Assigned Computer"
              />
            </div>
          </div>

          <div className="pt-2 border-t border-[var(--border)] space-y-2">
            <div className="font-semibold text-[var(--text-primary)]">Initial Permissions ({cPerms.length})</div>
            <div className="space-y-1.5 pr-1">
              {assignablePerms.map((p) => {
                const checked = cPerms.includes(p.key);
                return (
                  <div key={p.key} className="flex items-center justify-between rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2">
                    <div>
                      <div className="font-medium">{p.label}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">{p.category}</div>
                    </div>
                    <Toggle
                      checked={checked}
                      onChange={(next) =>
                        setCPerms((prev) => (next ? [...prev, p.key] : prev.filter((k) => k !== p.key)))
                      }
                      label={p.label}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </form>
      </Modal>

      {/* Edit Admin Modal — Sticky Error Banner above Cancel / Save */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit ${editTarget?.username ?? ''}`}
        maxWidth="max-w-lg"
        errorBanner={<FormErrorBanner message={eError} />}
        footer={
          <>
            <Button type="button" variant="secondary" disabled={eBusy} onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" disabled={eBusy} onClick={() => void submitEdit()}>
              <CheckCircle2 className="h-3.5 w-3.5" /> {eBusy ? 'Saving…' : 'Save Changes'}
            </Button>
          </>
        }
      >
        <form onSubmit={submitEdit} className="space-y-3 text-xs" noValidate>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Full Name *</label>
              <Input
                value={eFullName}
                onChange={(e) => {
                  setEFullName(e.target.value);
                  if (eFieldErrors.fullName) setEFieldErrors((f) => ({ ...f, fullName: '' }));
                }}
                aria-invalid={Boolean(eFieldErrors.fullName)}
                className={invalidFieldClass(Boolean(eFieldErrors.fullName))}
              />
              <FieldError message={eFieldErrors.fullName} />
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Email (Optional)</label>
              <Input
                type="email"
                value={eEmail}
                onChange={(e) => {
                  setEEmail(e.target.value);
                  if (eFieldErrors.email) setEFieldErrors((f) => ({ ...f, email: '' }));
                }}
                aria-invalid={Boolean(eFieldErrors.email)}
                className={invalidFieldClass(Boolean(eFieldErrors.email))}
              />
              <FieldError message={eFieldErrors.email} />
            </div>
          </div>

          {editTarget && editTarget.role !== 'SUPER_ADMIN' && (
            <div className="pt-3 border-t border-[var(--border)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <Laptop className="h-3.5 w-3.5 text-[var(--accent)]" /> Assigned Admin Workstation
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-7 px-2.5 text-[11px]"
                  onClick={() => {
                    const target = editTarget;
                    setEditTarget(null);
                    openAssignModal(target);
                  }}
                >
                  <Network className="h-3 w-3" /> Change Assigned Computer
                </Button>
              </div>

              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Select Registered Admin Workstation</label>
                <Select
                  className="w-full"
                  value={eWorkstationId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setEWorkstationId(id);
                    const ws = workstations.find((w) => w.id === id);
                    if (ws) {
                      setEComputerName(ws.hostname);
                      setEIpAddress(ws.ipAddress);
                      setEFieldErrors((f) => ({ ...f, assignedComputerName: '', assignedIpAddress: '' }));
                    }
                  }}
                >
                  <option value="">— Select registered workstation or enter manually —</option>
                  {workstations.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.hostname} · {w.ipAddress} ({w.enrollmentStatus === 'enrolled' ? 'Verified' : 'Manual'})
                    </option>
                  ))}
                </Select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 font-medium text-[var(--text-secondary)]">Assigned Computer Name</label>
                  <Input
                    value={eComputerName}
                    onChange={(e) => {
                      setEComputerName(e.target.value);
                      if (eFieldErrors.assignedComputerName) setEFieldErrors((f) => ({ ...f, assignedComputerName: '' }));
                    }}
                    placeholder="e.g., LAB-ADMIN-PC-01"
                    aria-invalid={Boolean(eFieldErrors.assignedComputerName)}
                    className={invalidFieldClass(Boolean(eFieldErrors.assignedComputerName))}
                  />
                  <FieldError message={eFieldErrors.assignedComputerName} />
                </div>
                <div>
                  <label className="block mb-1 font-medium text-[var(--text-secondary)]">Assigned IP Address</label>
                  <Input
                    value={eIpAddress}
                    onChange={(e) => {
                      setEIpAddress(e.target.value);
                      if (eFieldErrors.assignedIpAddress) setEFieldErrors((f) => ({ ...f, assignedIpAddress: '' }));
                    }}
                    placeholder="e.g., 192.168.0.210"
                    aria-invalid={Boolean(eFieldErrors.assignedIpAddress)}
                    className={invalidFieldClass(Boolean(eFieldErrors.assignedIpAddress))}
                  />
                  <FieldError message={eFieldErrors.assignedIpAddress} />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">Restrict Login to Assigned Computer</div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Rejects logins from unauthorized workstation IP addresses.
                  </div>
                </div>
                <Toggle
                  checked={eRestrict}
                  onChange={setERestrict}
                  label="Restrict Login to Assigned Computer"
                />
              </div>

              {isEditWorkstationChanged(editTarget) && (
                <div className="rounded-[12px] border border-[#f59e0b]/35 bg-[#f59e0b]/10 p-3 space-y-2.5">
                  <div className="text-[11px] text-[#b45309] dark:text-[#fbbf24]">
                    Changing the assigned workstation or IP immediately invalidates all active sessions for @{editTarget.username} and records a security audit entry. Confirm with your Super Admin password:
                  </div>
                  <div>
                    <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
                    <Input
                      type="password"
                      value={eReauthPassword}
                      onChange={(e) => {
                        setEReauthPassword(e.target.value);
                        if (eFieldErrors.reauthPassword) setEFieldErrors((f) => ({ ...f, reauthPassword: '' }));
                      }}
                      placeholder="Confirm your password"
                      aria-invalid={Boolean(eFieldErrors.reauthPassword)}
                      className={invalidFieldClass(Boolean(eFieldErrors.reauthPassword))}
                    />
                    <FieldError message={eFieldErrors.reauthPassword} />
                  </div>
                  {adminUser?.totpEnabled && (
                    <div>
                      <label className="block mb-1 font-medium text-[var(--text-secondary)]">6-Digit Authenticator Code *</label>
                      <Input
                        value={eReauthTotp}
                        onChange={(e) => {
                          setEReauthTotp(e.target.value);
                          if (eFieldErrors.reauthTotp) setEFieldErrors((f) => ({ ...f, reauthTotp: '' }));
                        }}
                        placeholder="000000"
                        maxLength={6}
                        aria-invalid={Boolean(eFieldErrors.reauthTotp)}
                        className={invalidFieldClass(Boolean(eFieldErrors.reauthTotp))}
                      />
                      <FieldError message={eFieldErrors.reauthTotp} />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </form>
      </Modal>

      {/* Change Assigned Computer / IP Modal (Super Admin Confirmation Required) */}
      <Modal
        open={Boolean(assignTarget)}
        onClose={() => setAssignTarget(null)}
        title={`Change Assigned IP · @${assignTarget?.username ?? ''}`}
        description="Assign or change this Lab Admin's workstation. Username and permissions are preserved; previous sessions are immediately invalidated."
        maxWidth="max-w-lg"
        errorBanner={<FormErrorBanner message={aError} />}
        footer={
          <>
            <Button type="button" variant="secondary" disabled={aBusy} onClick={() => setAssignTarget(null)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" disabled={aBusy} onClick={() => void submitAssignWorkstation()}>
              <Network className="h-3.5 w-3.5" /> {aBusy ? 'Updating…' : 'Confirm Reassignment'}
            </Button>
          </>
        }
      >
        <form onSubmit={submitAssignWorkstation} className="space-y-3 text-xs" noValidate>
          <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Current Assignment</div>
              <div className="font-semibold text-[var(--text-primary)]">
                {assignTarget?.assignedComputerName || 'Unassigned'} ·{' '}
                <span className="font-mono">{assignTarget?.assignedIpAddress || '—'}</span>
              </div>
            </div>
            <Badge tone={assignTarget?.restrictToAssignedComputer ? 'online' : 'neutral'}>
              {assignTarget?.restrictToAssignedComputer ? 'Restricted' : 'Unrestricted'}
            </Badge>
          </div>

          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Select Registered Admin Workstation</label>
            <Select
              className="w-full"
              value={aWorkstationId}
              onChange={(e) => {
                const id = e.target.value;
                setAWorkstationId(id);
                const ws = workstations.find((w) => w.id === id);
                if (ws) {
                  setAComputerName(ws.hostname);
                  setAIpAddress(ws.ipAddress);
                  setAFieldErrors((f) => ({ ...f, assignedComputerName: '', assignedIpAddress: '' }));
                }
              }}
            >
              <option value="">— Select registered workstation or enter manually —</option>
              {workstations.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.hostname} · {w.ipAddress} ({w.enrollmentStatus === 'enrolled' ? 'Verified Identity' : 'Manual'})
                </option>
              ))}
            </Select>
            {aWorkstationId && (() => {
              const selected = workstations.find((w) => w.id === aWorkstationId);
              if (!selected) return null;
              return (
                <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#15803d] dark:text-[#30d158]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>
                    {selected.enrollmentStatus === 'enrolled'
                      ? `Enrolled workstation identity verified (${selected.onlineStatus})`
                      : `Registered manual workstation (${selected.ipAddress})`}
                  </span>
                </div>
              );
            })()}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Assigned Computer Name</label>
              <Input
                value={aComputerName}
                onChange={(e) => {
                  setAComputerName(e.target.value);
                  if (aFieldErrors.assignedComputerName) setAFieldErrors((f) => ({ ...f, assignedComputerName: '' }));
                }}
                placeholder="e.g., LAB-ADMIN-PC-02"
                aria-invalid={Boolean(aFieldErrors.assignedComputerName)}
                className={invalidFieldClass(Boolean(aFieldErrors.assignedComputerName))}
              />
              <FieldError message={aFieldErrors.assignedComputerName} />
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Assigned IP Address</label>
              <Input
                value={aIpAddress}
                onChange={(e) => {
                  setAIpAddress(e.target.value);
                  if (aFieldErrors.assignedIpAddress) setAFieldErrors((f) => ({ ...f, assignedIpAddress: '' }));
                }}
                placeholder="e.g., 192.168.0.215"
                aria-invalid={Boolean(aFieldErrors.assignedIpAddress)}
                className={invalidFieldClass(Boolean(aFieldErrors.assignedIpAddress))}
              />
              <FieldError message={aFieldErrors.assignedIpAddress} />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
            <div>
              <div className="font-medium text-[var(--text-primary)]">Restrict Login to Assigned Computer</div>
              <div className="text-[10px] text-[var(--text-muted)]">
                Blocks login from any other workstation using server-observed IP verification.
              </div>
            </div>
            <Toggle
              checked={aRestrict}
              onChange={setARestrict}
              label="Restrict Login to Assigned Computer"
            />
          </div>

          <div className="rounded-[12px] border border-[#f59e0b]/35 bg-[#f59e0b]/10 p-3 space-y-2.5">
            <div className="text-[11px] text-[#b45309] dark:text-[#fbbf24]">
              All existing active sessions for @{assignTarget?.username} will be revoked immediately. Existing username and permissions will be preserved.
            </div>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
              <Input
                type="password"
                value={aReauthPassword}
                onChange={(e) => {
                  setAReauthPassword(e.target.value);
                  if (aFieldErrors.reauthPassword) setAFieldErrors((f) => ({ ...f, reauthPassword: '' }));
                }}
                placeholder="Confirm your Super Admin password"
                aria-invalid={Boolean(aFieldErrors.reauthPassword)}
                className={invalidFieldClass(Boolean(aFieldErrors.reauthPassword))}
              />
              <FieldError message={aFieldErrors.reauthPassword} />
            </div>
            {adminUser?.totpEnabled && (
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">6-Digit Authenticator Code *</label>
                <Input
                  value={aReauthTotp}
                  onChange={(e) => {
                    setAReauthTotp(e.target.value);
                    if (aFieldErrors.reauthTotp) setAFieldErrors((f) => ({ ...f, reauthTotp: '' }));
                  }}
                  placeholder="000000"
                  maxLength={6}
                  aria-invalid={Boolean(aFieldErrors.reauthTotp)}
                  className={invalidFieldClass(Boolean(aFieldErrors.reauthTotp))}
                />
                <FieldError message={aFieldErrors.reauthTotp} />
              </div>
            )}
          </div>
        </form>
      </Modal>

      {/* Reset Password Modal — Sticky Error Banner above Cancel / Reset */}
      <Modal
        open={Boolean(resetTarget)}
        onClose={() => setResetTarget(null)}
        title={`Reset Password · @${resetTarget?.username ?? ''}`}
        description="Resetting immediately invalidates all active sessions for this Lab Admin."
        maxWidth="max-w-lg"
        errorBanner={<FormErrorBanner message={rError} />}
        footer={
          <>
            <Button type="button" variant="secondary" disabled={rBusy} onClick={() => setResetTarget(null)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" disabled={rBusy} onClick={() => void submitResetPassword()}>
              <KeyRound className="h-3.5 w-3.5" /> {rBusy ? 'Resetting…' : 'Reset & Revoke Sessions'}
            </Button>
          </>
        }
      >
        <form onSubmit={submitResetPassword} className="space-y-3 text-xs" noValidate>
          <LivePasswordFields
            mode="admin"
            username={resetTarget?.username ?? ''}
            passwordLabel="New Password *"
            confirmLabel="Confirm Password *"
            password={rPassword}
            confirmPassword={rConfirm}
            onPasswordChange={(val) => {
              setRPassword(val);
              if (rFieldErrors.password) setRFieldErrors((f) => ({ ...f, password: '' }));
            }}
            onConfirmPasswordChange={(val) => {
              setRConfirm(val);
              if (rFieldErrors.confirmPassword) setRFieldErrors((f) => ({ ...f, confirmPassword: '' }));
            }}
            passwordError={rFieldErrors.password}
            confirmError={rFieldErrors.confirmPassword}
          />
        </form>
      </Modal>

      {/* Login History Modal */}
      <Modal
        open={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        title={`Login History · @${historyTarget?.username ?? ''}`}
        maxWidth="max-w-2xl"
        footer={
          <Button variant="primary" onClick={() => setHistoryTarget(null)}>
            Close
          </Button>
        }
      >
        <div className="max-h-80 overflow-y-auto rounded-[10px] border border-[var(--border)]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-3 py-2 font-medium">Result</th>
                <th className="px-3 py-2 font-medium">IP</th>
                <th className="px-3 py-2 font-medium">Detail</th>
                <th className="px-3 py-2 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {loginAttempts.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center text-[var(--text-muted)]">No login attempts recorded yet.</td>
                </tr>
              ) : (
                loginAttempts.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2">
                      <Badge tone={a.success ? 'online' : 'danger'}>{a.success ? 'Success' : 'Failed'}</Badge>
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px]">{a.ipAddress}</td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{a.reason ?? 'Authenticated'}</td>
                    <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">{new Date(a.timestampIso).toLocaleString()}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Modal>

      <ReauthModal
        open={Boolean(pendingReauthAction)}
        totpEnabled={Boolean(adminUser?.totpEnabled)}
        onCancel={() => setPendingReauthAction(null)}
        onConfirm={async ({ password, totpCode }) => {
          await liveApi.reauth({ password, totpCode });
          const act = pendingReauthAction;
          setPendingReauthAction(null);
          if (act) await act();
        }}
      />
    </div>
  );
}
