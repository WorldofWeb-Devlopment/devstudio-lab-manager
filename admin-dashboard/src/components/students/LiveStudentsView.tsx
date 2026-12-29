import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  FolderArchive,
  KeyRound,
  Lock,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  XCircle,
} from 'lucide-react';
import {
  CLASS_OPTIONS,
  SECTION_OPTIONS,
  buildWindowsProfilePath,
  formatClassSection,
  getPasswordStrength,
  suggestWindowsUsername,
} from '@shared/index';
import type { LiveProvisioningJob, LiveStudent } from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { LiveAuthGate } from '@/components/computers/LiveAuthGate';
import { formatRelativeTime } from '@/lib/utils';
import {
  FieldError,
  FormErrorBanner,
  LivePasswordFields,
  invalidFieldClass,
  validateStudentPasswordClient,
} from '@/components/ui/FormFeedback';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Modal,
  PageHeader,
  Select,
  Toggle,
} from '@/components/ui/primitives';

function provTone(status: string): 'online' | 'warning' | 'danger' | 'accent' | 'neutral' {
  if (status === 'provisioned' || status === 'succeeded') return 'online';
  if (status === 'dry_run_verified' || status === 'dry_run_succeeded') return 'accent';
  if (status === 'failed' || status === 'expired' || status === 'cancelled') return 'danger';
  if (status === 'queued' || status === 'offline_queued' || status === 'pending' || status === 'claimed') return 'warning';
  return 'neutral';
}

function provLabel(status: string): string {
  const map: Record<string, string> = {
    provisioned: 'Provisioned',
    succeeded: 'Provisioned',
    dry_run_verified: 'Dry-Run OK',
    dry_run_succeeded: 'Dry-Run OK',
    queued: 'Pending',
    offline_queued: 'Pending',
    pending: 'Pending',
    claimed: 'Pending',
    failed: 'Failed',
    expired: 'Failed',
    cancelled: 'Failed',
    unassigned: 'Unassigned',
  };
  return map[status] ?? status;
}

export function LiveStudentsView() {
  const {
    serverStatus,
    adminUser,
    computers,
    students,
    preservedProfilesCount,
    provisioningJobs,
    studentsApiAvailable,
    createLiveStudent,
    provisionLiveStudentNow,
    resetLiveStudentPassword,
    setLiveStudentStatus,
    reassignLiveStudent,
    deleteLiveStudent,
    deleteProvisioningJob,
    bulkDeleteProvisioningJobs,
    clearCompletedProvisioningJobs,
    refreshLiveData,
    hasPermission,
  } = useLiveStore();

  const isSuper = adminUser?.role === 'SUPER_ADMIN';
  const canCreate = isSuper || hasPermission('students.create');
  const canEdit = isSuper || hasPermission('students.edit');
  const canDisable = isSuper || hasPermission('students.disable');
  const canReset = isSuper || hasPermission('students.reset_password');
  const canAssign = isSuper || hasPermission('students.assign_computer');
  const canAccessStudents = canCreate || canEdit || canDisable || canReset || canAssign;

  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('all');
  const [sectionFilter, setSectionFilter] = useState('all');
  const [computerFilter, setComputerFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [addOpen, setAddOpen] = useState(false);
  const [provisionTarget, setProvisionTarget] = useState<LiveStudent | null>(null);
  const [resetTarget, setResetTarget] = useState<LiveStudent | null>(null);
  const [moveTarget, setMoveTarget] = useState<LiveStudent | null>(null);
  const [toggleTarget, setToggleTarget] = useState<LiveStudent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LiveStudent | null>(null);
  const [detailTarget, setDetailTarget] = useState<LiveStudent | null>(null);
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [jobDeleteAction, setJobDeleteAction] = useState<
    | { kind: 'single'; job: LiveProvisioningJob }
    | { kind: 'bulk'; jobIds: string[] }
    | { kind: 'clear' }
    | null
  >(null);
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  };

  const isJobActive = (status: string) => status === 'pending' || status === 'claimed';
  const deletableJobs = useMemo(
    () => provisioningJobs.filter((j) => !isJobActive(j.status)),
    [provisioningJobs],
  );
  const deletableJobIds = useMemo(() => new Set(deletableJobs.map((j) => j.id)), [deletableJobs]);

  useEffect(() => {
    setSelectedJobIds((prev) => prev.filter((id) => deletableJobIds.has(id)));
  }, [deletableJobIds]);

  const allDeletableSelected =
    deletableJobs.length > 0 && deletableJobs.every((j) => selectedJobIds.includes(j.id));

  const enrolledComputers = useMemo(
    () => computers.filter((c) => c.enrollmentStatus === 'enrolled'),
    [computers],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      const mQ =
        !q ||
        s.admissionNumber.toLowerCase().includes(q) ||
        s.studentName.toLowerCase().includes(q) ||
        s.username.toLowerCase().includes(q) ||
        s.assignedHostname.toLowerCase().includes(q);
      const mC = classFilter === 'all' || s.className === classFilter;
      const mS = sectionFilter === 'all' || s.section === sectionFilter;
      const mPc = computerFilter === 'all' || s.assignedComputerId === computerFilter;
      const mSt = statusFilter === 'all' || s.accountStatus === statusFilter;
      return mQ && mC && mS && mPc && mSt;
    });
  }, [students, search, classFilter, sectionFilter, computerFilter, statusFilter]);

  if (serverStatus === 'offline' || !adminUser) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="Students"
          description="Live Mode · Fixed computer assignment using standard Windows local accounts."
        />
        <LiveAuthGate />
      </div>
    );
  }

  if (!studentsApiAvailable) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="Students"
          description="Live Mode · Restart the backend server to activate the new Phase 2 student management endpoints."
        />
        <Card className="p-8 space-y-3 max-w-2xl">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <RefreshCw className="h-4 w-4 text-[var(--accent)]" /> Backend Restart Required (Zero Data Loss)
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            The currently running server instance is serving the earlier Phase 1 enrollment build so your enrolled computer stays online without interruption. When you are ready to activate Live Mode Student Management, restart the backend — your SQLite database and enrolled devices (e.g., <span className="font-mono">VIVEK-PC</span>) are preserved automatically.
          </p>
          <code className="block rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[11px] font-mono text-[var(--accent)]">
            cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend"; npm start
          </code>
        </Card>
      </div>
    );
  }

  if (!canAccessStudents) {
    return (
      <div className="space-y-5">
        <PageHeader title="Students" description="Access restricted by your assigned permissions." />
        <Card className="p-10 text-center space-y-2">
          <Lock className="h-8 w-8 mx-auto text-[var(--text-muted)]" />
          <h2 className="text-base font-semibold">Students Access Restricted</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Contact your Super Admin to enable student permissions for your account.
          </p>
        </Card>
      </div>
    );
  }

  const activeCount = students.filter((s) => s.accountStatus === 'active').length;
  const queuedJobs = provisioningJobs.filter((j) => j.status === 'pending' || j.status === 'claimed').length;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Students"
        description={
          isSuper
            ? 'Live Mode · Fixed computer assignment using standard local Windows accounts. Passwords are never stored in SQLite or logs.'
            : 'Manage student computer accounts using your assigned permissions.'
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void refreshLiveData()}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
            {canCreate && (
              <Button
                variant="primary"
                size="sm"
                disabled={enrolledComputers.length === 0}
                onClick={() => setAddOpen(true)}
                title={enrolledComputers.length === 0 ? 'Enroll an authorized Windows computer first' : undefined}
              >
                <UserPlus className="h-3.5 w-3.5" /> Add Student
              </Button>
            )}
          </>
        }
      />

      {toast && (
        <div className="rounded-[12px] border border-[#16a34a]/30 bg-[#16a34a]/10 px-4 py-2.5 text-xs font-medium text-[#15803d] dark:text-[#30d158] flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4" /> {toast}
        </div>
      )}

      {/* Safety Invariant Callout (Super Admin only — hides technical details from Lab Admin) */}
      {isSuper && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--border)] bg-[var(--card)] px-4 py-3 text-xs shadow-sm">
          <span className="flex items-center gap-2 text-[var(--text-secondary)]">
            <Lock className="h-4 w-4 text-[#16a34a] shrink-0" />
            <span>
              <strong className="text-[var(--text-primary)]">Zero Password Storage · Standard Users Only:</strong>{' '}
              Temporary passwords stay in server RAM strictly until claimed over TLS by the target PC&apos;s Windows Service, then scrubbed immediately.
            </span>
          </span>
          <Badge tone="online">Windows Native Login</Badge>
        </div>
      )}

      {/* Real KPI Counts */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Total Students</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{students.length}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{enrolledComputers.length} authorized PC(s) available</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Active Accounts</div>
          <div className="text-2xl font-semibold tabular-nums mt-1 text-[#16a34a] dark:text-[#30d158]">{activeCount}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{students.length - activeCount} disabled</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Pending Service Jobs</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{queuedJobs}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{provisioningJobs.length} total job(s)</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Preserved Old Profiles</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{preservedProfilesCount}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">Never auto-deleted</div>
        </Card>
      </div>

      {/* Filters */}
      <Card className="p-3.5 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search admission no., name, username, or PC..."
            className="pl-8"
          />
        </div>
        <Select value={classFilter} onChange={(e) => setClassFilter(e.target.value)}>
          <option value="all">All Classes</option>
          {CLASS_OPTIONS.map((c) => <option key={c} value={c}>Class {c}</option>)}
        </Select>
        <Select value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)}>
          <option value="all">All Sections</option>
          {SECTION_OPTIONS.map((s) => <option key={s} value={s}>Section {s}</option>)}
        </Select>
        <Select value={computerFilter} onChange={(e) => setComputerFilter(e.target.value)}>
          <option value="all">Filter: Any PC</option>
          {enrolledComputers.map((pc) => <option key={pc.id} value={pc.id}>{pc.hostname}</option>)}
        </Select>
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="disabled">Disabled</option>
        </Select>
      </Card>

      {/* Students Table */}
      <Card className="p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Admission No.</th>
                <th className="px-4 py-3 font-medium">Student</th>
                <th className="px-4 py-3 font-medium">Class</th>
                <th className="px-4 py-3 font-medium">Username</th>
                <th className="px-4 py-3 font-medium">Assigned PC</th>
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">Provisioning Result</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    {students.length === 0
                      ? 'No live student accounts created yet. Click "Add Student" to queue a standard local account for an enrolled Windows computer.'
                      : 'No student accounts match the current filters.'}
                  </td>
                </tr>
              ) : (
                filtered.map((s) => (
                  <tr key={s.id} className="hover:bg-[var(--card-elevated)]/55">
                    <td className="px-4 py-3 font-mono text-[11px]">{s.admissionNumber}</td>
                    <td className="px-4 py-3">
                      <div className="font-semibold">{s.studentName}</div>
                      <div className="text-[10px] font-mono text-[var(--text-muted)]">{s.profilePath}</div>
                    </td>
                    <td className="px-4 py-3">{formatClassSection(s.className, s.section)}</td>
                    <td className="px-4 py-3 font-mono">{s.username}</td>
                    <td className="px-4 py-3">
                      <Badge tone="accent">{s.assignedHostname}</Badge>
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={s.accountStatus === 'active' ? 'online' : 'offline'}>{s.accountStatus}</Badge>
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      <Badge tone={provTone(s.provisioningStatus)}>{provLabel(s.provisioningStatus)}</Badge>
                      {s.lastResultMessage && (
                        <div className="text-[10px] text-[var(--text-muted)] mt-1 truncate" title={s.lastResultMessage}>
                          {s.lastResultMessage}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {canCreate && s.provisioningStatus !== 'provisioned' && s.assignedComputerId && (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => setProvisionTarget(s)}
                            title="Queue real standard local account provisioning with a fresh temporary password"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" /> Provision Now
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setDetailTarget(s)} title="View details">
                          <FolderArchive className="h-3.5 w-3.5" />
                        </Button>
                        {canReset && (
                          <Button size="sm" variant="ghost" onClick={() => setResetTarget(s)}>
                            <KeyRound className="h-3.5 w-3.5" /> Reset
                          </Button>
                        )}
                        {canDisable && (
                          <Button size="sm" variant="ghost" onClick={() => setToggleTarget(s)}>
                            <Power className="h-3.5 w-3.5" /> {s.accountStatus === 'active' ? 'Disable' : 'Enable'}
                          </Button>
                        )}
                        {canAssign && (
                          <Button size="sm" variant="secondary" onClick={() => setMoveTarget(s)} disabled={enrolledComputers.length < (s.assignedComputerId ? 2 : 1)}>
                            <ArrowRightLeft className="h-3.5 w-3.5" /> Move
                          </Button>
                        )}
                        {isSuper && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-[#ef4444] hover:bg-[#ef4444]/12 hover:text-[#dc2626]"
                            onClick={() => setDeleteTarget(s)}
                            title="Delete student database record (Super Admin only)"
                            aria-label={`Delete ${s.studentName}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Provisioning Jobs Ledger (Super Admin only — technical service ledger hidden from Lab Admin) */}
      {isSuper && (
        <Card className="p-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold">Actual Account Provisioning Results (Windows Service)</h2>
              <Badge tone="neutral">{provisioningJobs.length} Job(s)</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedJobIds.length > 0 && (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => setJobDeleteAction({ kind: 'bulk', jobIds: [...selectedJobIds] })}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete Selected ({selectedJobIds.length})
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={deletableJobs.length === 0}
                onClick={() => setJobDeleteAction({ kind: 'clear' })}
                title={
                  deletableJobs.length === 0
                    ? 'No completed, failed, expired, or Dry-Run results to clear'
                    : 'Remove all completed, failed, expired, and Dry-Run results (keeps pending/processing jobs)'
                }
              >
                <Trash2 className="h-3.5 w-3.5 text-[#ef4444]" /> Clear All Completed Results
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                <tr>
                  <th className="w-10 px-4 py-2.5">
                    <input
                      type="checkbox"
                      aria-label="Select all completed provisioning results"
                      checked={allDeletableSelected}
                      disabled={deletableJobs.length === 0}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedJobIds(deletableJobs.map((j) => j.id));
                        } else {
                          setSelectedJobIds([]);
                        }
                      }}
                      className="h-3.5 w-3.5 rounded accent-[var(--accent)] cursor-pointer disabled:cursor-not-allowed"
                    />
                  </th>
                  <th className="px-4 py-2.5 font-medium">Computer</th>
                  <th className="px-4 py-2.5 font-medium">Action</th>
                  <th className="px-4 py-2.5 font-medium">Username</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Result Message</th>
                  <th className="px-4 py-2.5 font-medium">Updated</th>
                  <th className="px-4 py-2.5 font-medium text-right">Delete</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {provisioningJobs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-[var(--text-muted)]">
                      No provisioning jobs queued yet.
                    </td>
                  </tr>
                ) : (
                  provisioningJobs.map((j) => {
                    const active = isJobActive(j.status);
                    const checked = selectedJobIds.includes(j.id);
                    return (
                      <tr key={j.id} className={checked ? 'bg-[var(--accent-soft)]/35' : undefined}>
                        <td className="px-4 py-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Select result for ${j.username} on ${j.hostname}`}
                            checked={checked}
                            disabled={active}
                            title={active ? 'Pending or processing jobs cannot be deleted' : 'Select completed result'}
                            onChange={(e) => {
                              setSelectedJobIds((prev) =>
                                e.target.checked ? [...prev, j.id] : prev.filter((id) => id !== j.id),
                              );
                            }}
                            className="h-3.5 w-3.5 rounded accent-[var(--accent)] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="px-4 py-2.5 font-semibold">{j.hostname}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">{j.action}</td>
                        <td className="px-4 py-2.5 font-mono">{j.username}</td>
                        <td className="px-4 py-2.5">
                          <Badge tone={provTone(j.status)}>{provLabel(j.status)}</Badge>
                        </td>
                        <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-md">
                          {j.resultMessage ?? 'Waiting for Windows Service claim...'}
                        </td>
                        <td className="px-4 py-2.5 text-[var(--text-muted)] tabular-nums">
                          {formatRelativeTime(j.completedAtIso ?? j.claimedAtIso ?? j.createdAtIso)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={active}
                            className="h-7 px-2 text-[#ef4444] hover:bg-[#ef4444]/12 hover:text-[#dc2626] disabled:text-[var(--text-muted)]"
                            title={active ? 'Pending or processing jobs cannot be deleted' : 'Delete this result'}
                            aria-label={`Delete provisioning result ${j.id}`}
                            onClick={() => setJobDeleteAction({ kind: 'single', job: j })}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <LiveAddStudentModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        enrolledComputers={enrolledComputers}
        onSubmit={createLiveStudent}
        onSuccess={(s) => showToast(`Queued standard local account "${s.username}" on ${s.assignedHostname}.`)}
      />

      <LiveProvisionNowModal
        student={provisionTarget}
        onClose={() => setProvisionTarget(null)}
        onSubmit={provisionLiveStudentNow}
        onSuccess={(msg) => showToast(msg)}
      />

      <LiveResetPasswordModal
        student={resetTarget}
        onClose={() => setResetTarget(null)}
        onSubmit={resetLiveStudentPassword}
        onSuccess={(msg) => showToast(msg)}
      />

      <LiveReassignModal
        student={moveTarget}
        enrolledComputers={enrolledComputers}
        onClose={() => setMoveTarget(null)}
        onSubmit={reassignLiveStudent}
        onSuccess={(msg) => showToast(msg)}
      />

      <Modal
        open={!!detailTarget}
        onClose={() => setDetailTarget(null)}
        title={detailTarget ? `${detailTarget.studentName} · Profile & History` : ''}
        description="Separate local Windows user profile and preserved historical assignments."
        footer={<Button variant="primary" onClick={() => setDetailTarget(null)}>Close</Button>}
      >
        {detailTarget && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
              <div><div className="text-[var(--text-muted)]">Admission No.</div><div className="font-mono mt-0.5">{detailTarget.admissionNumber}</div></div>
              <div><div className="text-[var(--text-muted)]">Class</div><div className="mt-0.5">{formatClassSection(detailTarget.className, detailTarget.section)}</div></div>
              <div><div className="text-[var(--text-muted)]">Assigned PC</div><div className="font-semibold mt-0.5">{detailTarget.assignedHostname}</div></div>
              <div><div className="text-[var(--text-muted)]">Profile Path</div><div className="font-mono mt-0.5">{detailTarget.profilePath}</div></div>
              <div><div className="text-[var(--text-muted)]">Account Type</div><div className="mt-0.5">Standard Local User</div></div>
              <div><div className="text-[var(--text-muted)]">Password Stored</div><div className="font-medium text-[#16a34a] mt-0.5">Never Stored</div></div>
            </div>
            <div className="text-[11px] font-semibold">Preserved Old Profiles ({detailTarget.previousAssignments.length})</div>
            {detailTarget.previousAssignments.length === 0 ? (
              <div className="text-[var(--text-muted)] text-[11px]">No prior computer assignments.</div>
            ) : (
              detailTarget.previousAssignments.map((p) => (
                <div key={p.id} className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-2.5 flex justify-between">
                  <span className="font-mono text-[11px]">{p.hostname} ({p.profilePath}) → {p.movedToHostname}</span>
                  <Badge tone="warning">Preserved</Badge>
                </div>
              ))
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={!!toggleTarget}
        title={toggleTarget?.accountStatus === 'active' ? `Disable ${toggleTarget.username}?` : `Enable ${toggleTarget?.username}?`}
        description="Queues an enable/disable job for the target Windows Service. Student files and profile remain preserved."
        confirmLabel={toggleTarget?.accountStatus === 'active' ? 'Disable Account' : 'Enable Account'}
        danger={toggleTarget?.accountStatus === 'active'}
        onConfirm={() => {
          if (!toggleTarget) return;
          const next = toggleTarget.accountStatus === 'active' ? 'disabled' : 'active';
          void setLiveStudentStatus(toggleTarget.id, next).then(() =>
            showToast(`Queued ${next === 'active' ? 'enable' : 'disable'} for "${toggleTarget.username}".`),
          );
        }}
        onCancel={() => setToggleTarget(null)}
      />

      <LiveDeleteStudentModal
        student={deleteTarget}
        totpEnabled={Boolean(adminUser?.totpEnabled)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async ({ deleteCompletedJobs, reauthPassword, reauthTotpCode }) => {
          if (!deleteTarget) return;
          const res = await deleteLiveStudent(deleteTarget.id, {
            confirmDelete: true,
            deleteCompletedJobs,
            reauthPassword,
            reauthTotpCode,
          });
          showToast(
            `Deleted "${res.studentName}" (${res.admissionNumber}) from database.` +
              (res.deletedCompletedJobsCount > 0 ? ` Removed ${res.deletedCompletedJobsCount} completed result(s).` : '') +
              (res.keptActiveJobsCount > 0 ? ` Preserved ${res.keptActiveJobsCount} active job(s).` : ''),
          );
          setDeleteTarget(null);
        }}
      />

      <LiveDeleteJobsModal
        action={jobDeleteAction}
        deletableCount={deletableJobs.length}
        totpEnabled={Boolean(adminUser?.totpEnabled)}
        onClose={() => setJobDeleteAction(null)}
        onConfirm={async ({ reauthPassword, reauthTotpCode }) => {
          if (!jobDeleteAction) return;
          if (jobDeleteAction.kind === 'single') {
            await deleteProvisioningJob(jobDeleteAction.job.id, {
              confirmDelete: true,
              reauthPassword,
              reauthTotpCode,
            });
            setSelectedJobIds((prev) => prev.filter((id) => id !== jobDeleteAction.job.id));
            showToast(`Deleted provisioning result for "${jobDeleteAction.job.username}".`);
          } else if (jobDeleteAction.kind === 'bulk') {
            const res = await bulkDeleteProvisioningJobs({
              jobIds: jobDeleteAction.jobIds,
              confirmDelete: true,
              reauthPassword,
              reauthTotpCode,
            });
            setSelectedJobIds([]);
            showToast(
              `Deleted ${res.deletedCount} selected provisioning result(s).` +
                (res.skippedActiveCount > 0 ? ` Skipped ${res.skippedActiveCount} active job(s).` : ''),
            );
          } else {
            const res = await clearCompletedProvisioningJobs({
              confirmDelete: true,
              reauthPassword,
              reauthTotpCode,
            });
            setSelectedJobIds([]);
            showToast(
              `Cleared ${res.deletedCount} completed result(s).` +
                (res.keptActiveCount > 0 ? ` Preserved ${res.keptActiveCount} pending/processing job(s).` : ''),
            );
          }
          setJobDeleteAction(null);
        }}
      />
    </div>
  );
}

function LiveAddStudentModal({
  open,
  onClose,
  enrolledComputers,
  onSubmit,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  enrolledComputers: Array<{ id: string; hostname: string; onlineStatus: string }>;
  onSubmit: (payload: {
    admissionNumber: string;
    studentName: string;
    className: string;
    section: string;
    username: string;
    temporaryPassword: string;
    confirmPassword: string;
    assignedComputerId: string;
    mustChangePassword: boolean;
  }) => Promise<LiveStudent>;
  onSuccess: (s: LiveStudent) => void;
}) {
  const [admissionNumber, setAdmissionNumber] = useState('');
  const [studentName, setStudentName] = useState('');
  const [className, setClassName] = useState('6');
  const [section, setSection] = useState('A');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [assignedComputerId, setAssignedComputerId] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const prevOpenRef = useRef(false);

  // Initialize form values ONLY when modal transitions from closed -> open.
  // Independent from 5000ms polling updates to enrolledComputers.
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      setAdmissionNumber('');
      setStudentName('');
      setClassName('6');
      setSection('A');
      setUsername('');
      setUsernameTouched(false);
      setTemporaryPassword('');
      setConfirmPassword('');
      setAssignedComputerId(enrolledComputers[0]?.id ?? '');
      setMustChange(true);
      setShowPw(false);
      setError('');
      setFieldErrors({});
    } else if (!open && wasOpen) {
      setTemporaryPassword('');
      setConfirmPassword('');
    }
  }, [open]);

  // If the modal opened before computers loaded, populate the default dropdown once without overwriting user selections.
  useEffect(() => {
    if (open && !assignedComputerId && enrolledComputers.length > 0) {
      setAssignedComputerId(enrolledComputers[0].id);
    }
  }, [open, assignedComputerId, enrolledComputers]);

  useEffect(() => {
    if (!usernameTouched && studentName.trim()) {
      setUsername(suggestWindowsUsername(studentName, className, section));
    }
  }, [studentName, className, section, usernameTouched]);

  void showPasswordUnused();
  function showPasswordUnused() {
    void showPw;
    void getPasswordStrength;
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError('');
    const errs: Record<string, string> = {};
    if (!admissionNumber.trim()) errs.admissionNumber = 'Admission Number is required.';
    if (!studentName.trim()) errs.studentName = 'Student Name is required.';
    if (!username.trim()) errs.username = 'Username is required.';
    const pwErr = validateStudentPasswordClient(temporaryPassword, username);
    if (pwErr) errs.password = pwErr;
    if (!confirmPassword) errs.confirmPassword = 'Confirm password is required.';
    else if (temporaryPassword !== confirmPassword) errs.confirmPassword = 'Passwords do not match.';
    if (!assignedComputerId) errs.assignedComputerId = 'Select an enrolled computer.';

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above before adding the student.');
      return;
    }

    setFieldErrors({});
    setBusy(true);
    try {
      const created = await onSubmit({
        admissionNumber: admissionNumber.trim(),
        studentName: studentName.trim(),
        className,
        section,
        username: username.trim(),
        temporaryPassword,
        confirmPassword,
        assignedComputerId,
        mustChangePassword: mustChange,
      });
      setTemporaryPassword('');
      setConfirmPassword('');
      onSuccess(created);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to add student.';
      setError(msg);
      if (/admission/i.test(msg)) setFieldErrors({ admissionNumber: msg });
      else if (/username/i.test(msg)) setFieldErrors({ username: msg });
      else if (/computer/i.test(msg)) setFieldErrors({ assignedComputerId: msg });
      else if (/match/i.test(msg)) setFieldErrors({ confirmPassword: msg });
      else if (/password/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Student (Live Mode)"
      description="Queues a standard local Windows account on exactly one enrolled computer. Passwords are never saved to SQLite or logs."
      maxWidth="max-w-xl"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="button" variant="primary" disabled={busy} onClick={() => void handleSubmit()}>
            <ShieldCheck className="h-4 w-4" /> {busy ? 'Queuing...' : 'Add Student'}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs" noValidate>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Admission Number *</label>
            <Input
              value={admissionNumber}
              onChange={(e) => {
                setAdmissionNumber(e.target.value);
                if (fieldErrors.admissionNumber) setFieldErrors((f) => ({ ...f, admissionNumber: '' }));
              }}
              placeholder="ADM-2026-001"
              aria-invalid={Boolean(fieldErrors.admissionNumber)}
              className={invalidFieldClass(Boolean(fieldErrors.admissionNumber))}
            />
            <FieldError message={fieldErrors.admissionNumber} />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Student Name *</label>
            <Input
              value={studentName}
              onChange={(e) => {
                setStudentName(e.target.value);
                if (fieldErrors.studentName) setFieldErrors((f) => ({ ...f, studentName: '' }));
              }}
              placeholder="Arun"
              aria-invalid={Boolean(fieldErrors.studentName)}
              className={invalidFieldClass(Boolean(fieldErrors.studentName))}
            />
            <FieldError message={fieldErrors.studentName} />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Class *</label>
            <Select className="w-full" value={className} onChange={(e) => setClassName(e.target.value)}>
              {CLASS_OPTIONS.map((c) => <option key={c} value={c}>Class {c}</option>)}
            </Select>
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Section *</label>
            <Select className="w-full" value={section} onChange={(e) => setSection(e.target.value)}>
              {SECTION_OPTIONS.map((s) => <option key={s} value={s}>Section {s}</option>)}
            </Select>
          </div>
          <div className="col-span-2">
            <label className="block mb-1 font-medium text-[var(--text-secondary)] flex justify-between">
              <span>Username *</span>
              <button
                type="button"
                onClick={() => {
                  setUsernameTouched(false);
                  setUsername(suggestWindowsUsername(studentName, className, section));
                }}
                className="text-[10px] text-[var(--accent)] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Sparkles className="h-2.5 w-2.5" /> Auto
              </button>
            </label>
            <Input
              value={username}
              onChange={(e) => {
                setUsernameTouched(true);
                setUsername(e.target.value);
                if (fieldErrors.username) setFieldErrors((f) => ({ ...f, username: '' }));
              }}
              placeholder="arun6a"
              maxLength={20}
              aria-invalid={Boolean(fieldErrors.username)}
              className={invalidFieldClass(Boolean(fieldErrors.username))}
            />
            <FieldError message={fieldErrors.username} />
            {username.trim() && (
              <div className="text-[10px] font-mono text-[var(--text-muted)] mt-1">{buildWindowsProfilePath(username)}</div>
            )}
          </div>
        </div>

        <LivePasswordFields
          mode="student"
          username={username}
          passwordLabel="Temporary Password *"
          confirmLabel="Confirm Password *"
          password={temporaryPassword}
          confirmPassword={confirmPassword}
          onPasswordChange={(val) => {
            setTemporaryPassword(val);
            if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
          }}
          onConfirmPasswordChange={(val) => {
            setConfirmPassword(val);
            if (fieldErrors.confirmPassword) setFieldErrors((f) => ({ ...f, confirmPassword: '' }));
          }}
          passwordError={fieldErrors.password}
          confirmError={fieldErrors.confirmPassword}
        />

        {/* Strictly individual enrolled computers (NO All Computers option!) */}
        <div>
          <label className="block mb-1 font-medium text-[var(--text-secondary)]">
            Assigned Computer * <span className="font-normal text-[var(--text-muted)]">(Fixed — one enrolled computer)</span>
          </label>
          <Select
            className={`w-full ${invalidFieldClass(Boolean(fieldErrors.assignedComputerId))}`}
            value={assignedComputerId}
            onChange={(e) => {
              setAssignedComputerId(e.target.value);
              if (fieldErrors.assignedComputerId) setFieldErrors((f) => ({ ...f, assignedComputerId: '' }));
            }}
          >
            <option value="" disabled>Select an enrolled computer...</option>
            {enrolledComputers.map((pc) => (
              <option key={pc.id} value={pc.id}>
                {pc.hostname} · {pc.onlineStatus === 'online' ? 'Online' : 'Offline'}
              </option>
            ))}
          </Select>
          <FieldError message={fieldErrors.assignedComputerId} />
        </div>

        <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
          <span className="font-medium">Require password change at next Windows login</span>
          <Toggle checked={mustChange} onChange={setMustChange} label="Require password change" />
        </div>
      </form>
    </Modal>
  );
}

function LiveProvisionNowModal({
  student,
  onClose,
  onSubmit,
  onSuccess,
}: {
  student: LiveStudent | null;
  onClose: () => void;
  onSubmit: (
    id: string,
    body: {
      temporaryPassword: string;
      confirmPassword: string;
      confirmLiveProvision: boolean;
      mustChangePassword: boolean;
    },
  ) => Promise<unknown>;
  onSuccess: (msg: string) => void;
}) {
  const [pw, setPw] = useState('');
  const [cpw, setCpw] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [mustChange, setMustChange] = useState(true);
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const studentId = student?.id ?? null;
  useEffect(() => {
    setPw('');
    setCpw('');
    setConfirm(false);
    setMustChange(true);
    setShowPw(false);
    setError('');
    setFieldErrors({});
  }, [studentId]);

  void showPw;

  const handleProvision = async () => {
    if (!student) return;
    setError('');
    const errs: Record<string, string> = {};
    const pwErr = validateStudentPasswordClient(pw, student.username);
    if (pwErr) errs.password = pwErr;
    if (!cpw) errs.confirmPassword = 'Confirm password is required.';
    else if (pw !== cpw) errs.confirmPassword = 'Passwords do not match.';
    if (!confirm) errs.confirm = 'Confirm provisioning before proceeding.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above.');
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      await onSubmit(student.id, {
        temporaryPassword: pw,
        confirmPassword: cpw,
        confirmLiveProvision: confirm,
        mustChangePassword: mustChange,
      });
      setPw('');
      setCpw('');
      onSuccess(`Provision Now queued for "${student.username}" on ${student.assignedHostname}.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to queue Provision Now.';
      setError(msg);
      if (/match/i.test(msg)) setFieldErrors({ confirmPassword: msg });
      else if (/password/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!student}
      onClose={() => {
        setPw('');
        setCpw('');
        onClose();
      }}
      title={student ? `Provision Now · ${student.studentName}` : ''}
      description="Queues standard local Windows user creation using a fresh temporary password (never stored)."
      maxWidth="max-w-lg"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !confirm} onClick={() => void handleProvision()}>
            <ShieldCheck className="h-4 w-4" /> {busy ? 'Queuing...' : 'Provision Now'}
          </Button>
        </>
      }
    >
      {student && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
            <div><div className="text-[var(--text-muted)] text-[10px]">Admission No.</div><div className="font-mono mt-0.5">{student.admissionNumber}</div></div>
            <div><div className="text-[var(--text-muted)] text-[10px]">Class &amp; Section</div><div className="mt-0.5">{formatClassSection(student.className, student.section)}</div></div>
            <div><div className="text-[var(--text-muted)] text-[10px]">Assigned Computer</div><div className="font-semibold mt-0.5">{student.assignedHostname} ({student.assignedOnlineStatus})</div></div>
            <div><div className="text-[var(--text-muted)] text-[10px]">Local Username</div><div className="font-mono mt-0.5">{student.username} · {student.profilePath}</div></div>
          </div>

          <div className="flex gap-2.5 rounded-[12px] border border-[#f59e0b]/35 bg-[#f59e0b]/10 p-3 text-[11px]">
            <AlertTriangle className="h-4 w-4 text-[#d97706] shrink-0 mt-0.5" />
            <span className="text-[var(--text-secondary)]">
              Creates a <strong>Standard Local User</strong> (Users group only, zero admin privileges) if local live provisioning is enabled on <strong>{student.assignedHostname}</strong>. Otherwise runs safely in Dry-Run mode. Existing unmanaged accounts and files are never modified.
            </span>
          </div>

          <LivePasswordFields
            mode="student"
            username={student.username}
            passwordLabel="Fresh Temporary Password *"
            confirmLabel="Confirm Password *"
            password={pw}
            confirmPassword={cpw}
            onPasswordChange={(val) => {
              setPw(val);
              if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
            }}
            onConfirmPasswordChange={(val) => {
              setCpw(val);
              if (fieldErrors.confirmPassword) setFieldErrors((f) => ({ ...f, confirmPassword: '' }));
            }}
            passwordError={fieldErrors.password}
            confirmError={fieldErrors.confirmPassword}
          />

          <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
            <span className="font-medium">Require password change at next Windows login</span>
            <Toggle checked={mustChange} onChange={setMustChange} label="Require password change" />
          </div>

          <label className="flex items-start gap-2.5 rounded-[12px] border border-[var(--border-strong)] bg-[var(--card-elevated)]/60 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={confirm}
              onChange={(e) => {
                setConfirm(e.target.checked);
                if (fieldErrors.confirm) setFieldErrors((f) => ({ ...f, confirm: '' }));
              }}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer"
            />
            <span className="text-[11px] leading-relaxed">
              I confirm creating standard local account <strong className="font-mono">{student.username}</strong> on <strong>{student.assignedHostname}</strong> using this transient temporary password (never stored in SQLite or logs).
            </span>
          </label>
          <FieldError message={fieldErrors.confirm} />
        </div>
      )}
    </Modal>
  );
}

function LiveResetPasswordModal({
  student,
  onClose,
  onSubmit,
  onSuccess,
}: {
  student: LiveStudent | null;
  onClose: () => void;
  onSubmit: (id: string, body: { temporaryPassword: string; confirmPassword: string; mustChangePassword: boolean }) => Promise<unknown>;
  onSuccess: (msg: string) => void;
}) {
  const [pw, setPw] = useState('');
  const [cpw, setCpw] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const resetStudentId = student?.id ?? null;
  useEffect(() => {
    setPw('');
    setCpw('');
    setMustChange(true);
    setError('');
    setFieldErrors({});
  }, [resetStudentId]);

  const handleSave = async () => {
    if (!student) return;
    setError('');
    const errs: Record<string, string> = {};
    const pwErr = validateStudentPasswordClient(pw, student.username);
    if (pwErr) errs.password = pwErr;
    if (!cpw) errs.confirmPassword = 'Confirm password is required.';
    else if (pw !== cpw) errs.confirmPassword = 'Passwords do not match.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please meet the password requirements before resetting.');
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      await onSubmit(student.id, { temporaryPassword: pw, confirmPassword: cpw, mustChangePassword: mustChange });
      setPw('');
      setCpw('');
      onSuccess(`Queued password reset for "${student.username}" on ${student.assignedHostname}.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to queue reset.';
      setError(msg);
      if (/match/i.test(msg)) setFieldErrors({ confirmPassword: msg });
      else if (/password/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!student}
      onClose={onClose}
      title={student ? `Reset Password · ${student.username}` : ''}
      description="Delivered transiently over TLS to the assigned PC's Windows Service. Never stored."
      maxWidth="max-w-lg"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void handleSave()}>
            <KeyRound className="h-4 w-4" /> {busy ? 'Queuing…' : 'Queue Reset'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <LivePasswordFields
          mode="student"
          username={student?.username ?? ''}
          passwordLabel="Temporary Password *"
          confirmLabel="Confirm Password *"
          password={pw}
          confirmPassword={cpw}
          onPasswordChange={(val) => {
            setPw(val);
            if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
          }}
          onConfirmPasswordChange={(val) => {
            setCpw(val);
            if (fieldErrors.confirmPassword) setFieldErrors((f) => ({ ...f, confirmPassword: '' }));
          }}
          passwordError={fieldErrors.password}
          confirmError={fieldErrors.confirmPassword}
        />
        <div className="flex items-center justify-between pt-1">
          <span>Require change at next Windows login</span>
          <Toggle checked={mustChange} onChange={setMustChange} label="Require change at next login" />
        </div>
      </div>
    </Modal>
  );
}

function LiveReassignModal({
  student,
  enrolledComputers,
  onClose,
  onSubmit,
  onSuccess,
}: {
  student: LiveStudent | null;
  enrolledComputers: Array<{ id: string; hostname: string; onlineStatus: string }>;
  onClose: () => void;
  onSubmit: (
    id: string,
    body: {
      targetComputerId: string;
      confirmPreserveOldProfile: boolean;
      disableOldAccount: boolean;
      temporaryPassword: string;
      confirmPassword: string;
      reason?: string;
    },
  ) => Promise<unknown>;
  onSuccess: (msg: string) => void;
}) {
  const targets = enrolledComputers.filter((c) => c.id !== student?.assignedComputerId);
  const [targetId, setTargetId] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [disableOld, setDisableOld] = useState(true);
  const [pw, setPw] = useState('');
  const [cpw, setCpw] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const moveStudentId = student?.id ?? null;
  useEffect(() => {
    setTargetId(targets[0]?.id ?? '');
    setConfirm(false);
    setDisableOld(true);
    setPw('');
    setCpw('');
    setReason('');
    setError('');
    setFieldErrors({});
  }, [moveStudentId]);

  const handleMove = async () => {
    if (!student) return;
    setError('');
    const errs: Record<string, string> = {};
    if (!targetId) errs.targetId = 'Select a target computer.';
    const pwErr = validateStudentPasswordClient(pw, student.username);
    if (pwErr) errs.password = pwErr;
    if (!cpw) errs.confirmPassword = 'Confirm password is required.';
    else if (pw !== cpw) errs.confirmPassword = 'Passwords do not match.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above before moving.');
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      await onSubmit(student.id, {
        targetComputerId: targetId,
        confirmPreserveOldProfile: confirm,
        disableOldAccount: disableOld,
        temporaryPassword: pw,
        confirmPassword: cpw,
        reason,
      });
      setPw('');
      setCpw('');
      onSuccess(`Reassigned ${student.studentName}; old profile preserved on ${student.assignedHostname}.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reassign.';
      setError(msg);
      if (/match/i.test(msg)) setFieldErrors({ confirmPassword: msg });
      else if (/password/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!student}
      onClose={onClose}
      title={student ? `Change Assigned Computer · ${student.studentName}` : ''}
      description="Preserves existing student files on the old computer. Never auto-deletes profiles."
      maxWidth="max-w-lg"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !confirm || !targetId} onClick={() => void handleMove()}>
            Confirm &amp; Move
          </Button>
        </>
      }
    >
      {student && (
        <div className="space-y-3 text-xs">
          <div className="flex gap-2 rounded-[10px] border border-[#f59e0b]/35 bg-[#f59e0b]/10 p-3 text-[11px]">
            <AlertTriangle className="h-4 w-4 text-[#d97706] shrink-0" />
            <span>Old profile <span className="font-mono">{student.profilePath}</span> on <strong>{student.assignedHostname}</strong> will be preserved.</span>
          </div>
          <div>
            <Select
              className={`w-full ${invalidFieldClass(Boolean(fieldErrors.targetId))}`}
              value={targetId}
              onChange={(e) => {
                setTargetId(e.target.value);
                if (fieldErrors.targetId) setFieldErrors((f) => ({ ...f, targetId: '' }));
              }}
            >
              {targets.map((pc) => <option key={pc.id} value={pc.id}>{pc.hostname} ({pc.onlineStatus})</option>)}
            </Select>
            <FieldError message={fieldErrors.targetId} />
          </div>
          <LivePasswordFields
            mode="student"
            username={student.username}
            passwordLabel="Temp Password for New PC *"
            confirmLabel="Confirm Password *"
            password={pw}
            confirmPassword={cpw}
            onPasswordChange={(val) => {
              setPw(val);
              if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
            }}
            onConfirmPasswordChange={(val) => {
              setCpw(val);
              if (fieldErrors.confirmPassword) setFieldErrors((f) => ({ ...f, confirmPassword: '' }));
            }}
            passwordError={fieldErrors.password}
            confirmError={fieldErrors.confirmPassword}
          />
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" />
          <label className="flex items-start gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-2.5 cursor-pointer">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
            <span className="text-[11px]">I confirm existing student files on {student.assignedHostname} will be preserved and NOT deleted.</span>
          </label>
        </div>
      )}
    </Modal>
  );
}

function LiveDeleteStudentModal({
  student,
  totpEnabled,
  onClose,
  onConfirm,
}: {
  student: LiveStudent | null;
  totpEnabled: boolean;
  onClose: () => void;
  onConfirm: (payload: {
    deleteCompletedJobs: boolean;
    reauthPassword: string;
    reauthTotpCode?: string;
  }) => Promise<void>;
}) {
  const [deleteCompletedJobs, setDeleteCompletedJobs] = useState(false);
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const studentId = student?.id ?? null;
  useEffect(() => {
    setDeleteCompletedJobs(false);
    setPassword('');
    setTotpCode('');
    setError('');
    setFieldErrors({});
  }, [studentId]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!student) return;
    setError('');
    const errs: Record<string, string> = {};
    if (!password) errs.password = 'Enter your Super Admin password to confirm permanent deletion.';
    if (totpEnabled && !totpCode.trim()) errs.totpCode = 'Enter your 6-digit authenticator code.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Super Admin authentication is required to delete this student record.');
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      await onConfirm({
        deleteCompletedJobs,
        reauthPassword: password,
        reauthTotpCode: totpCode.trim() || undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete student record.';
      setError(msg);
      if (/authenticator|totp/i.test(msg)) setFieldErrors({ totpCode: msg });
      else if (/password|reauth|incorrect/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(student)}
      onClose={onClose}
      title="Delete Student Record"
      description="Permanently removes this student record from the database. Protected security audit logs are preserved."
      maxWidth="max-w-lg"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="danger" disabled={busy} onClick={() => void handleSubmit()}>
            <Trash2 className="h-3.5 w-3.5" /> {busy ? 'Deleting…' : 'Delete Student'}
          </Button>
        </>
      }
    >
      {student && (
        <form onSubmit={handleSubmit} className="space-y-3 text-xs" noValidate>
          <div className="grid grid-cols-2 gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Student Name</div>
              <div className="font-semibold text-[var(--text-primary)] mt-0.5">{student.studentName}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Admission Number</div>
              <div className="font-mono text-[var(--text-primary)] mt-0.5">{student.admissionNumber}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Username</div>
              <div className="font-mono text-[var(--text-primary)] mt-0.5">{student.username}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Assigned Computer</div>
              <div className="font-semibold text-[var(--text-primary)] mt-0.5">{student.assignedHostname}</div>
            </div>
          </div>

          <div className="flex gap-2 rounded-[10px] border border-[#f59e0b]/35 bg-[#f59e0b]/10 p-3 text-[11px] text-[#92400e] dark:text-[#fbbf24]">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              This action <strong>does NOT delete</strong> the actual Windows local account, Windows user profile, or student files on any computer.
              Admission number <span className="font-mono">{student.admissionNumber}</span> can be reused after deletion.
            </span>
          </div>

          <label className="flex items-start gap-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={deleteCompletedJobs}
              onChange={(e) => setDeleteCompletedJobs(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span className="text-[11px] text-[var(--text-primary)]">
              Also delete associated completed provisioning results
              <span className="block text-[10px] text-[var(--text-muted)] mt-0.5">
                Removes completed, failed, expired, and Dry-Run results for this student. Pending or processing jobs are always preserved.
              </span>
            </span>
          </label>

          <div className="space-y-2.5 pt-1">
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
              <Input
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
                }}
                placeholder="Confirm your password"
                aria-invalid={Boolean(fieldErrors.password)}
                className={invalidFieldClass(Boolean(fieldErrors.password))}
              />
              <FieldError message={fieldErrors.password} />
            </div>
            {totpEnabled && (
              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">6-Digit Authenticator Code *</label>
                <Input
                  value={totpCode}
                  onChange={(e) => {
                    setTotpCode(e.target.value);
                    if (fieldErrors.totpCode) setFieldErrors((f) => ({ ...f, totpCode: '' }));
                  }}
                  placeholder="000000"
                  maxLength={6}
                  aria-invalid={Boolean(fieldErrors.totpCode)}
                  className={invalidFieldClass(Boolean(fieldErrors.totpCode))}
                />
                <FieldError message={fieldErrors.totpCode} />
              </div>
            )}
          </div>
        </form>
      )}
    </Modal>
  );
}

function LiveDeleteJobsModal({
  action,
  deletableCount,
  totpEnabled,
  onClose,
  onConfirm,
}: {
  action:
    | { kind: 'single'; job: LiveProvisioningJob }
    | { kind: 'bulk'; jobIds: string[] }
    | { kind: 'clear' }
    | null;
  deletableCount: number;
  totpEnabled: boolean;
  onClose: () => void;
  onConfirm: (payload: { reauthPassword: string; reauthTotpCode?: string }) => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const actionKey = action
    ? action.kind === 'single'
      ? `s-${action.job.id}`
      : action.kind === 'bulk'
        ? `b-${action.jobIds.length}`
        : 'clear'
    : null;

  useEffect(() => {
    setPassword('');
    setTotpCode('');
    setError('');
    setFieldErrors({});
  }, [actionKey]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!action) return;
    setError('');
    const errs: Record<string, string> = {};
    if (!password) errs.password = 'Enter your Super Admin password to confirm.';
    if (totpEnabled && !totpCode.trim()) errs.totpCode = 'Enter your 6-digit authenticator code.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Super Admin authentication is required to remove provisioning results.');
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      await onConfirm({
        reauthPassword: password,
        reauthTotpCode: totpCode.trim() || undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete provisioning result(s).';
      setError(msg);
      if (/authenticator|totp/i.test(msg)) setFieldErrors({ totpCode: msg });
      else if (/password|reauth|incorrect/i.test(msg)) setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  const title = !action
    ? ''
    : action.kind === 'single'
      ? 'Delete Provisioning Result'
      : action.kind === 'bulk'
        ? `Delete ${action.jobIds.length} Selected Result(s)`
        : 'Clear All Completed Results';

  return (
    <Modal
      open={Boolean(action)}
      onClose={onClose}
      title={title}
      description="Only completed, failed, expired, cancelled, and Dry-Run results are removed. Pending and processing jobs are never deleted."
      maxWidth="max-w-md"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="danger" disabled={busy} onClick={() => void handleSubmit()}>
            <Trash2 className="h-3.5 w-3.5" /> {busy ? 'Deleting…' : 'Confirm Delete'}
          </Button>
        </>
      }
    >
      {action && (
        <form onSubmit={handleSubmit} className="space-y-3 text-xs" noValidate>
          <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[11px] text-[var(--text-secondary)]">
            {action.kind === 'single' && (
              <>
                Remove result for <strong className="text-[var(--text-primary)] font-mono">{action.job.username}</strong> on{' '}
                <strong className="text-[var(--text-primary)]">{action.job.hostname}</strong> ({provLabel(action.job.status)}).
              </>
            )}
            {action.kind === 'bulk' && (
              <>
                Remove <strong className="text-[var(--text-primary)]">{action.jobIds.length}</strong> selected completed provisioning result(s).
              </>
            )}
            {action.kind === 'clear' && (
              <>
                Remove all <strong className="text-[var(--text-primary)]">{deletableCount}</strong> completed, failed, expired, cancelled, and Dry-Run result(s).
                Pending and currently processing jobs will stay untouched.
              </>
            )}
          </div>

          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Super Admin Password *</label>
            <Input
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
              }}
              placeholder="Confirm your password"
              aria-invalid={Boolean(fieldErrors.password)}
              className={invalidFieldClass(Boolean(fieldErrors.password))}
            />
            <FieldError message={fieldErrors.password} />
          </div>
          {totpEnabled && (
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">6-Digit Authenticator Code *</label>
              <Input
                value={totpCode}
                onChange={(e) => {
                  setTotpCode(e.target.value);
                  if (fieldErrors.totpCode) setFieldErrors((f) => ({ ...f, totpCode: '' }));
                }}
                placeholder="000000"
                maxLength={6}
                aria-invalid={Boolean(fieldErrors.totpCode)}
                className={invalidFieldClass(Boolean(fieldErrors.totpCode))}
              />
              <FieldError message={fieldErrors.totpCode} />
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}
