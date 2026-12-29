import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FolderArchive,
  Grid3x3,
  KeyRound,
  List,
  Lock,
  Monitor,
  Plus,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { formatClassSection, type Computer, type StudentAccount } from '@shared/index';
import { apiUrl, type LiveComputer } from '@/lib/liveApi';
import { useLabStore } from '@/store/useLabStore';
import { useLiveStore } from '@/store/useLiveStore';
import { downloadTextFile, formatRelativeTime, toCsv } from '@/lib/utils';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Modal,
  PageHeader,
  PolicyStatusBadge,
  Select,
  StatusDot,
} from '@/components/ui/primitives';
import { AddComputerModal } from '@/components/computers/AddComputerModal';
import { LiveAuthGate } from '@/components/computers/LiveAuthGate';
import {
  AddStudentModal,
  ReassignComputerModal,
  ResetPasswordModal,
} from '@/components/students/StudentModals';

function LiveComputersView() {
  const {
    serverStatus,
    health,
    adminUser,
    overview,
    installer,
    computers,
    students: liveStudents,
    requests,
    approveRequest,
    rejectRequest,
    bulkApproveRequests,
    bulkRejectRequests,
    revokeComputer,
    deleteComputer,
    hasPermission,
  } = useLiveStore();

  const isSuper = adminUser?.role === 'SUPER_ADMIN';
  const canView = isSuper || hasPermission('computers.view');
  const canAdd = isSuper || hasPermission('computers.add');
  const canBulk = isSuper || hasPermission('computers.bulk_enroll');
  const canRevoke = isSuper || hasPermission('computers.revoke');
  const canRemove = isSuper || hasPermission('computers.remove');
  const canExport = isSuper || hasPermission('reports.export');
  const canApproveQueue = canAdd || canBulk;

  const [addOpen, setAddOpen] = useState(false);
  const [addTab, setAddTab] = useState<'manual' | 'enroll' | 'bulk'>('manual');
  const [selectedReqIds, setSelectedReqIds] = useState<string[]>([]);
  const [bulkReviewAction, setBulkReviewAction] = useState<'approve' | 'reject' | null>(null);
  const [bulkReviewConfirmed, setBulkReviewConfirmed] = useState(false);
  const [bulkReviewBusy, setBulkReviewBusy] = useState(false);
  const [bulkReviewError, setBulkReviewError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [revokeTarget, setRevokeTarget] = useState<LiveComputer | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LiveComputer | null>(null);
  const [deleteUnassignChecked, setDeleteUnassignChecked] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const showToast = (msg: string, kind: 'success' | 'error' = 'success') => {
    setToast({ kind, text: msg });
    setTimeout(() => setToast(null), 4500);
  };

  const copyText = (value: string, key: string) => {
    if (!value) return;
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return computers.filter((c) => {
      const mQ =
        !q ||
        c.hostname.toLowerCase().includes(q) ||
        c.ipAddress.toLowerCase().includes(q) ||
        (c.windowsVersion?.toLowerCase().includes(q) ?? false) ||
        c.groupId.toLowerCase().includes(q);
      const mS =
        statusFilter === 'all' ||
        c.onlineStatus === statusFilter ||
        c.enrollmentStatus === statusFilter;
      return mQ && mS;
    });
  }, [computers, search, statusFilter]);

  if (serverStatus === 'offline' || !adminUser) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="Computers"
          description="Live Mode shows only real manually registered or enrolled Windows computers."
        />
        <LiveAuthGate />
      </div>
    );
  }

  if (!canView && !canAdd && !canBulk) {
    return (
      <div className="space-y-5">
        <PageHeader title="Computers" description="Access restricted by your assigned permissions." />
        <Card className="p-10 text-center space-y-2">
          <Lock className="h-8 w-8 mx-auto text-[var(--text-muted)]" />
          <h2 className="text-base font-semibold">Computers Access Restricted</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Contact your Super Admin to enable computer permissions for your account.
          </p>
        </Card>
      </div>
    );
  }

  const serverUrl = overview?.server?.serverUrl ?? health?.serverUrl ?? '';
  const certPin = overview?.server?.certFingerprintSha256 ?? health?.certFingerprintSha256 ?? '';
  const tlsEnabled = overview?.server?.tlsEnabled ?? health?.tlsEnabled ?? false;
  const counts = overview?.counts ?? {
    totalComputers: computers.length,
    onlineComputers: 0,
    offlineComputers: 0,
    enrolledClients: 0,
    manualComputers: 0,
    pendingRequests: 0,
    activeCodes: 0,
  };
  const pendingRequests = requests.filter((r) => r.status === 'pending');

  const exportCsv = () => {
    const csv = toCsv(
      ['Computer Name', 'IP Address', 'Group', 'Source', 'Enrollment Status', 'Windows Version', 'Online Status', 'Last Connected'],
      filtered.map((c) => [
        c.hostname,
        c.ipAddress,
        c.groupId,
        c.source,
        c.enrollmentStatus,
        c.windowsVersion ?? '',
        c.onlineStatus,
        c.lastConnectedAtIso ?? '',
      ]),
    );
    downloadTextFile('smbm-live-computers.csv', csv, 'text/csv;charset=utf-8');
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Computers"
        description={
          isSuper
            ? 'Live Mode · Authenticated LAN enrollment and real-time online/offline tracking (0 fake devices).'
            : 'View lab computers and manage assigned computer actions.'
        }
        actions={
          <>
            {canExport && (
              <Button variant="secondary" size="sm" onClick={exportCsv} disabled={filtered.length === 0}>
                <Download className="h-3.5 w-3.5" /> Export CSV
              </Button>
            )}
            {(canAdd || canBulk) && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setAddTab(canAdd ? 'manual' : 'bulk');
                  setAddOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" /> Add Computer
                {canApproveQueue && pendingRequests.length > 0 && (
                  <span className="ml-1 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-white/20 px-1.5 text-[10px] font-semibold">
                    {pendingRequests.length}
                  </span>
                )}
              </Button>
            )}
          </>
        }
      />

      {toast && (
        <div
          className={
            toast.kind === 'error'
              ? 'rounded-[12px] border border-[#ef4444]/35 bg-[#ef4444]/10 px-4 py-2.5 text-xs font-medium text-[#dc2626] dark:text-[#ff453a] flex items-center gap-2'
              : 'rounded-[12px] border border-[#16a34a]/30 bg-[#16a34a]/10 px-4 py-2.5 text-xs font-medium text-[#15803d] dark:text-[#30d158] flex items-center gap-2'
          }
        >
          {toast.kind === 'error' ? <XCircle className="h-4 w-4 shrink-0" /> : <CheckCircle2 className="h-4 w-4 shrink-0" />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Actual Admin Server LAN Address Card (Super Admin only — hidden from Lab Admin) */}
      {isSuper && (
        <Card className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Server className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">Admin Server Address (LAN)</span>
                <Badge tone={serverStatus === 'connected' ? 'online' : 'danger'}>
                  {serverStatus === 'connected' ? (
                    <><Wifi className="h-3 w-3" /> Connected {tlsEnabled ? '· HTTPS' : '· HTTP'}</>
                  ) : (
                    <><WifiOff className="h-3 w-3" /> Offline</>
                  )}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <code className="font-mono font-medium text-[var(--text-primary)] bg-[var(--bg)] px-2.5 py-1 rounded-[8px] border border-[var(--border)]">
                  {serverUrl || 'Not available'}
                </code>
                <Button size="sm" variant="secondary" disabled={!serverUrl} onClick={() => copyText(serverUrl, 'url')}>
                  {copiedKey === 'url' ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedKey === 'url' ? 'Copied' : 'Copy URL'}
                </Button>
                {certPin && (
                  <Button size="sm" variant="ghost" onClick={() => copyText(certPin, 'pin')}>
                    {copiedKey === 'pin' ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedKey === 'pin' ? 'Pin Copied' : 'Copy Cert SHA-256'}
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {installer.available ? (
              <a
                href={apiUrl('/api/client-installer/download')}
                download="SMBM-Lab-Client.exe"
                className="inline-flex h-9 items-center gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--card-elevated)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                title={`SHA-256: ${installer.sha256 ?? ''}`}
              >
                <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                SMBM-Lab-Client.exe ({(installer.sizeBytes / 1024).toFixed(0)} KB)
              </a>
            ) : (
              <Button size="sm" variant="secondary" disabled title="Build windows-client/build-client.ps1 first">
                <Download className="h-3.5 w-3.5" /> Client .exe Not Built
              </Button>
            )}
          </div>
        </Card>
      )}

      {/* KPI Counts */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Total Computers</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{counts.totalComputers}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
            {counts.enrolledClients} enrolled · {counts.manualComputers} manual
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Online Now</div>
          <div className="text-2xl font-semibold tabular-nums mt-1 text-[#16a34a] dark:text-[#30d158]">
            {counts.onlineComputers}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{isSuper ? 'Active heartbeat' : 'Currently active'}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Offline</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{counts.offlineComputers}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">Disconnected</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Pending Enrollment</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{canApproveQueue ? counts.pendingRequests : 0}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
            {isSuper ? `${counts.activeCodes} active single-use code(s)` : 'Awaiting approval'}
          </div>
        </Card>
      </div>

      {/* Bulk Approval Dashboard (only shown to authorized roles) */}
      {canApproveQueue && pendingRequests.length > 0 && (() => {
        const pendingIds = pendingRequests.map((r) => r.id);
        const selectedPending = pendingRequests.filter((r) => selectedReqIds.includes(r.id));
        const allSelected = pendingIds.length > 0 && selectedPending.length === pendingIds.length;
        return (
          <Card className="p-0 overflow-hidden border-[var(--accent)]/35">
            <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-sm font-semibold">Incoming Enrollment Requests ({pendingRequests.length})</h2>
                <Badge tone="warning">Approval Required</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setSelectedReqIds(allSelected ? [] : pendingIds)}
                >
                  {allSelected ? 'Clear Selection' : 'Select All'}
                </Button>
                {canBulk && (
                  <>
                    <Button
                      size="sm"
                      variant="success"
                      disabled={selectedPending.length === 0}
                      onClick={() => {
                        setBulkReviewConfirmed(false);
                        setBulkReviewError('');
                        setBulkReviewAction('approve');
                      }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approve Selected ({selectedPending.length})
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={selectedPending.length === 0}
                      onClick={() => {
                        setBulkReviewConfirmed(false);
                        setBulkReviewError('');
                        setBulkReviewAction('reject');
                      }}
                    >
                      <XCircle className="h-3.5 w-3.5" /> Reject Selected ({selectedPending.length})
                    </Button>
                  </>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 w-10">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={() => setSelectedReqIds(allSelected ? [] : pendingIds)}
                        aria-label="Select all pending enrollment requests"
                        className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                      />
                    </th>
                    <th className="px-3 py-2.5 font-medium">Computer Name</th>
                    <th className="px-3 py-2.5 font-medium">IP Address</th>
                    <th className="px-3 py-2.5 font-medium">Windows Version</th>
                    <th className="px-3 py-2.5 font-medium">Device Identity</th>
                    <th className="px-3 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {pendingRequests.map((req) => {
                    const checked = selectedReqIds.includes(req.id);
                    return (
                      <tr key={req.id} className={checked ? 'bg-[var(--accent-soft)]/50' : 'hover:bg-[var(--card-elevated)]/55'}>
                        <td className="px-4 py-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedReqIds((prev) =>
                                prev.includes(req.id) ? prev.filter((id) => id !== req.id) : [...prev, req.id],
                              )
                            }
                            aria-label={`Select ${req.hostname}`}
                            className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold">{req.hostname}</div>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {req.enrollmentBatchId ? 'Bulk Batch' : 'Single Code'} · {formatRelativeTime(req.requestedAtIso)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono">{req.ipAddress}</td>
                        <td className="px-3 py-2.5 text-[var(--text-secondary)]">{req.windowsVersion}</td>
                        <td className="px-3 py-2.5 font-mono text-[10px]">
                          <div>{req.deviceUuid}</div>
                          {req.publicKeyFingerprint && (
                            <div className="text-[var(--text-muted)]">{req.publicKeyFingerprint}</div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge tone="warning">Pending</Badge>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex gap-1.5">
                            <Button
                              size="sm"
                              variant="success"
                              onClick={() =>
                                void approveRequest(req.id)
                                  .then(() => {
                                    setSelectedReqIds((prev) => prev.filter((id) => id !== req.id));
                                    showToast(`Approved ${req.hostname}.`);
                                  })
                                  .catch((err) => showToast(err instanceof Error ? err.message : 'Approve failed.', 'error'))
                              }
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() =>
                                void rejectRequest(req.id)
                                  .then(() => {
                                    setSelectedReqIds((prev) => prev.filter((id) => id !== req.id));
                                    showToast(`Rejected ${req.hostname}.`);
                                  })
                                  .catch((err) => showToast(err instanceof Error ? err.message : 'Reject failed.', 'error'))
                              }
                            >
                              <XCircle className="h-3.5 w-3.5" /> Reject
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })()}

      {/* Search & Filter */}
      {computers.length > 0 && (
        <Card className="p-3.5 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search computer name, IP, Windows version..."
              className="pl-8"
            />
          </div>
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All Status</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="enrolled">Enrolled</option>
            <option value="revoked">Revoked</option>
          </Select>
        </Card>
      )}

      {/* Real Computers Table or Clean 0-Device Empty State */}
      {computers.length === 0 ? (
        <Card className="p-12 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-soft)] text-[var(--accent)]">
            <Monitor className="h-6 w-6" />
          </div>
          <h2 className="text-base font-semibold">No Computers Enrolled Yet</h2>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            {canAdd || canBulk
              ? 'No computers have been added yet. Use the authorized actions below to register or enroll workstations.'
              : 'No computers are currently available. Contact your Super Admin for updates.'}
          </p>
          {(canAdd || canBulk) && (
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              {canAdd && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setAddTab('manual');
                      setAddOpen(true);
                    }}
                  >
                    Manual Registration
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setAddTab('enroll');
                      setAddOpen(true);
                    }}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" /> Single Client
                  </Button>
                </>
              )}
              {canBulk && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setAddTab('bulk');
                    setAddOpen(true);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" /> Bulk Enrollment
                </Button>
              )}
            </div>
          )}
        </Card>
      ) : (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Computer Name</th>
                  <th className="px-4 py-3 font-medium">IP Address</th>
                  <th className="px-4 py-3 font-medium">Windows Version</th>
                  <th className="px-4 py-3 font-medium">Group</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Authorization</th>
                  <th className="px-4 py-3 font-medium">Last Connected</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-[var(--card-elevated)]/55">
                    <td className="px-4 py-3 font-semibold tabular-nums">{c.hostname}</td>
                    <td className="px-4 py-3 font-mono">{c.ipAddress}</td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">
                      {c.windowsVersion ?? '— (Manual Entry)'}
                    </td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">{c.groupId}</td>
                    <td className="px-4 py-3">
                      <Badge tone={c.onlineStatus === 'online' ? 'online' : 'offline'}>
                        {c.onlineStatus === 'online' ? 'Online' : 'Offline'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={
                          c.enrollmentStatus === 'enrolled'
                            ? 'online'
                            : c.enrollmentStatus === 'revoked'
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        {c.enrollmentStatus === 'manual' ? 'Manual' : c.enrollmentStatus}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-[var(--text-muted)] tabular-nums">
                      {c.lastConnectedAtIso ? formatRelativeTime(c.lastConnectedAtIso) : 'Never'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {canRevoke && c.enrollmentStatus === 'enrolled' && (
                          <Button size="sm" variant="danger" onClick={() => setRevokeTarget(c)}>
                            <ShieldAlert className="h-3.5 w-3.5" /> Revoke
                          </Button>
                        )}
                        {canRemove && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setDeleteUnassignChecked(false);
                              setDeleteError('');
                              setDeleteTarget(c);
                            }}
                            title="Remove computer record"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {!canRevoke && !canRemove && (
                          <span className="text-[11px] text-[var(--text-muted)]">View only</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <AddComputerModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        initialTab={addTab}
        onNotify={showToast}
      />

      {/* Bulk Review Confirmation Modal */}
      {(() => {
        const selectedPending = pendingRequests.filter((r) => selectedReqIds.includes(r.id));
        const isApprove = bulkReviewAction === 'approve';
        return (
          <Modal
            open={!!bulkReviewAction}
            onClose={() => {
              if (!bulkReviewBusy) setBulkReviewAction(null);
            }}
            title={
              isApprove
                ? `Review & Approve ${selectedPending.length} Computer(s)`
                : `Review & Reject ${selectedPending.length} Computer(s)`
            }
            description="Verify every computer name and unique device identity before confirming."
            maxWidth="max-w-2xl"
            footer={
              <>
                <Button variant="secondary" disabled={bulkReviewBusy} onClick={() => setBulkReviewAction(null)}>
                  Cancel
                </Button>
                <Button
                  variant={isApprove ? 'success' : 'danger'}
                  disabled={bulkReviewBusy || !bulkReviewConfirmed || selectedPending.length === 0}
                  onClick={() => {
                    const ids = selectedPending.map((r) => r.id);
                    setBulkReviewBusy(true);
                    setBulkReviewError('');
                    const actionPromise = isApprove
                      ? bulkApproveRequests(ids, true)
                      : bulkRejectRequests(ids, true);
                    void actionPromise
                      .then((res) => {
                        setSelectedReqIds([]);
                        setBulkReviewAction(null);
                        setBulkReviewConfirmed(false);
                        showToast(
                          isApprove
                            ? `Approved ${res.approvedCount ?? 0}/${res.total} computer(s).`
                            : `Rejected ${res.rejectedCount ?? 0}/${res.total} computer(s).`,
                          'success',
                        );
                      })
                      .catch((err) => {
                        setBulkReviewError(err instanceof Error ? err.message : 'Bulk action failed.');
                      })
                      .finally(() => setBulkReviewBusy(false));
                  }}
                >
                  {bulkReviewBusy
                    ? 'Processing...'
                    : isApprove
                      ? `Confirm Approve (${selectedPending.length})`
                      : `Confirm Reject (${selectedPending.length})`}
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <div className="max-h-60 overflow-y-auto rounded-[12px] border border-[var(--border)] divide-y divide-[var(--border)]">
                {selectedPending.map((req) => (
                  <div key={req.id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold">{req.hostname} <span className="font-mono font-normal text-[var(--text-muted)]">· {req.ipAddress}</span></div>
                      <div className="text-[10px] text-[var(--text-muted)]">{req.windowsVersion}</div>
                    </div>
                    <div className="text-right font-mono text-[10px] text-[var(--text-secondary)]">
                      <div>{req.deviceUuid}</div>
                      {req.publicKeyFingerprint && <div className="text-[var(--text-muted)]">{req.publicKeyFingerprint}</div>}
                    </div>
                  </div>
                ))}
              </div>
              {bulkReviewError && (
                <div className="rounded-[10px] border border-[#ef4444]/35 bg-[#ef4444]/10 px-3 py-2 text-[#dc2626] dark:text-[#ff453a]">
                  {bulkReviewError}
                </div>
              )}
              <label className="flex items-start gap-2.5 rounded-[12px] border border-[var(--border-strong)] bg-[var(--card-elevated)]/60 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkReviewConfirmed}
                  onChange={(e) => setBulkReviewConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer"
                />
                <span className="text-[11px] font-medium">
                  I have reviewed the selected device identities above and confirm {isApprove ? 'approving' : 'rejecting'} these {selectedPending.length} computer(s).
                </span>
              </label>
            </div>
          </Modal>
        );
      })()}

      <ConfirmDialog
        open={!!revokeTarget}
        title={`Revoke ${revokeTarget?.hostname}?`}
        description="Immediately invalidates this client's device token and blocks future heartbeats. The device will need a new single-use enrollment code to reconnect."
        confirmLabel="Revoke Device"
        onConfirm={() => {
          if (!revokeTarget) return;
          void revokeComputer(revokeTarget.id)
            .then(() => showToast(`Revoked ${revokeTarget.hostname}.`))
            .catch((err) => showToast(err instanceof Error ? err.message : 'Failed to revoke device.', 'error'));
        }}
        onCancel={() => setRevokeTarget(null)}
      />

      {(() => {
        const assignedToDelete = deleteTarget
          ? liveStudents.filter((s) => s.assignedComputerId === deleteTarget.id)
          : [];
        const assignedCount = Math.max(assignedToDelete.length, deleteTarget?.assignedStudentCount ?? 0);
        const needsUnassign = assignedCount > 0;
        return (
          <Modal
            open={!!deleteTarget}
            onClose={() => {
              if (!deleteBusy) {
                setDeleteError('');
                setDeleteTarget(null);
              }
            }}
            title={deleteTarget ? `Remove ${deleteTarget.hostname}?` : ''}
            description="Removes this computer record from the Live Mode dashboard. Physical Windows accounts and files are never deleted."
            maxWidth="max-w-lg"
            footer={
              <>
                <Button variant="secondary" disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={deleteBusy || (needsUnassign && !deleteUnassignChecked)}
                  onClick={() => {
                    if (!deleteTarget) return;
                    setDeleteBusy(true);
                    setDeleteError('');
                    void deleteComputer(deleteTarget.id, needsUnassign && deleteUnassignChecked)
                      .then((res) => {
                        const msg =
                          res.unassignedStudentsCount > 0
                            ? `Removed ${res.hostname}. Unassigned and preserved ${res.unassignedStudentsCount} student record(s) and history.`
                            : `Removed ${res.hostname} from Live Mode dashboard.`;
                        setDeleteTarget(null);
                        setDeleteUnassignChecked(false);
                        showToast(msg, 'success');
                      })
                      .catch((err) => {
                        const msg = err instanceof Error ? err.message : 'Failed to remove computer record.';
                        setDeleteError(msg);
                        showToast(msg, 'error');
                      })
                      .finally(() => setDeleteBusy(false));
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deleteBusy ? 'Removing...' : needsUnassign ? 'Unassign & Remove' : 'Remove Record'}
                </Button>
              </>
            }
          >
            {deleteTarget && (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3">
                  <div><div className="text-[10px] text-[var(--text-muted)]">Computer</div><div className="font-semibold mt-0.5">{deleteTarget.hostname}</div></div>
                  <div><div className="text-[10px] text-[var(--text-muted)]">IP Address</div><div className="font-mono mt-0.5">{deleteTarget.ipAddress}</div></div>
                  <div><div className="text-[10px] text-[var(--text-muted)]">Status</div><div className="capitalize mt-0.5">{deleteTarget.enrollmentStatus}</div></div>
                </div>

                {needsUnassign && (
                  <div className="rounded-[12px] border border-[#f59e0b]/40 bg-[#f59e0b]/10 p-3 space-y-2">
                    <div className="flex items-start gap-2 text-[11px]">
                      <AlertTriangle className="h-4 w-4 text-[#d97706] shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-[var(--text-primary)]">
                          {assignedCount} student record(s) are currently assigned to {deleteTarget.hostname}
                        </div>
                        <div className="text-[var(--text-secondary)] mt-0.5">
                          Removing this computer will preserve all student records, profile history, and activity logs. Existing physical Windows accounts and files are never deleted.
                        </div>
                      </div>
                    </div>
                    {assignedToDelete.length > 0 && (
                      <div className="rounded-[8px] border border-[#f59e0b]/25 bg-[var(--card)]/70 divide-y divide-[var(--border)] max-h-28 overflow-y-auto">
                        {assignedToDelete.map((s) => (
                          <div key={s.id} className="px-2.5 py-1.5 flex items-center justify-between text-[11px]">
                            <span className="font-medium">{formatClassSection(s.className, s.section)} · {s.studentName}</span>
                            <span className="font-mono text-[var(--text-muted)]">{s.username}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    <label className="flex items-start gap-2 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={deleteUnassignChecked}
                        onChange={(e) => setDeleteUnassignChecked(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer"
                      />
                      <span className="text-[11px] font-medium text-[var(--text-primary)]">
                        Unassign these {assignedCount} student record(s) from {deleteTarget.hostname} and preserve all records &amp; history.
                      </span>
                    </label>
                  </div>
                )}

                {deleteError && (
                  <div className="rounded-[10px] border border-[#ef4444]/35 bg-[#ef4444]/10 px-3 py-2 text-[#dc2626] dark:text-[#ff453a] flex items-center gap-2">
                    <XCircle className="h-4 w-4 shrink-0" />
                    <span>{deleteError}</span>
                  </div>
                )}
              </div>
            )}
          </Modal>
        );
      })()}
    </div>
  );
}

function DemoComputersView() {
  const {
    computers,
    groups,
    students,
    preservedProfiles,
    enrollmentRequests,
    enrollmentTokens,
    settings,
    setStudentAccountStatus,
    createEnrollmentToken,
    simulateIncomingEnrollment,
    approveEnrollmentRequest,
    rejectEnrollmentRequest,
    revokeDeviceEnrollment,
  } = useLabStore();

  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedPcId, setSelectedPcId] = useState<string | null>(null);
  const [enrollmentOpen, setEnrollmentOpen] = useState(false);

  const [addStudentForPc, setAddStudentForPc] = useState<string | undefined>(undefined);
  const [addStudentOpen, setAddStudentOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<StudentAccount | null>(null);
  const [moveTarget, setMoveTarget] = useState<StudentAccount | null>(null);
  const [toggleTarget, setToggleTarget] = useState<StudentAccount | null>(null);
  const [revokePc, setRevokePc] = useState<Computer | null>(null);

  const [newTokenLabel, setNewTokenLabel] = useState('Demo Enrollment Batch');
  const [oneTimeToken, setOneTimeToken] = useState('');
  const [simHost, setSimHost] = useState('PC-33');
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3200);
  };

  const studentsByPc = useMemo(() => {
    const map = new Map<string, StudentAccount[]>();
    for (const s of students) {
      const list = map.get(s.assignedComputerId) ?? [];
      list.push(s);
      map.set(s.assignedComputerId, list);
    }
    return map;
  }, [students]);

  const preservedByPc = useMemo(() => {
    const map = new Map<string, typeof preservedProfiles>();
    for (const p of preservedProfiles) {
      const list = map.get(p.computerId) ?? [];
      list.push(p);
      map.set(p.computerId, list);
    }
    return map;
  }, [preservedProfiles]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return computers.filter((c) => {
      const assigned = studentsByPc.get(c.id) ?? [];
      const matchesQ =
        !q ||
        c.hostname.toLowerCase().includes(q) ||
        c.ipAddress.includes(q) ||
        assigned.some((s) => s.studentName.toLowerCase().includes(q) || s.username.toLowerCase().includes(q));
      const matchesG = groupFilter === 'all' || c.groupId === groupFilter;
      const matchesS = statusFilter === 'all' || c.status === statusFilter || c.enrollmentStatus === statusFilter;
      return matchesQ && matchesG && matchesS;
    });
  }, [computers, search, groupFilter, statusFilter, studentsByPc]);

  const selectedPc = computers.find((c) => c.id === selectedPcId) ?? null;
  const selectedPcStudents = selectedPc ? studentsByPc.get(selectedPc.id) ?? [] : [];
  const selectedPcPreserved = selectedPc ? preservedByPc.get(selectedPc.id) ?? [] : [];

  const pendingRequests = enrollmentRequests.filter((r) => r.status === 'pending');
  const onlineCount = computers.filter((c) => c.status !== 'offline').length;
  const enrolledCount = computers.filter((c) => c.enrollmentStatus === 'enrolled').length;
  const sharedPcCount = Array.from(studentsByPc.values()).filter((list) => list.length > 1).length;

  const exportInventory = () => {
    const csv = toCsv(
      ['Hostname', 'Enrollment', 'Status', 'Assigned Students', 'Preserved Profiles', 'OS', 'Client Version', 'Policy State'],
      filtered.map((c) => [
        c.hostname,
        c.enrollmentStatus,
        c.status,
        (studentsByPc.get(c.id) ?? []).map((s) => `${formatClassSection(s.className, s.section)} ${s.studentName} (${s.username})`).join('; '),
        (preservedByPc.get(c.id) ?? []).length,
        `${c.osEdition} ${c.osVersion}`,
        c.clientVersion,
        c.policyStatus,
      ]),
    );
    downloadTextFile('smbm-demo-computers.csv', csv, 'text/csv;charset=utf-8');
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Computers"
        description={`Demo Mode (Simulated) · ${enrolledCount} simulated devices · ${sharedPcCount} sharing profiles across classes.`}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={exportInventory}>
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
            <Button variant="primary" size="sm" onClick={() => setEnrollmentOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> Add Computer
              {pendingRequests.length > 0 && (
                <span className="ml-1 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-white/20 px-1.5 text-[10px] font-semibold">
                  {pendingRequests.length}
                </span>
              )}
            </Button>
          </>
        }
      />

      {toast && (
        <div className="rounded-[12px] border border-[#16a34a]/30 bg-[#16a34a]/10 px-4 py-2.5 text-xs font-medium text-[#15803d] dark:text-[#30d158] flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4" /> {toast}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Simulated Computers</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{enrolledCount}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{onlineCount} online · {computers.length - onlineCount} offline</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Assigned Local Accounts</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{students.length}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">Standard local Windows users</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Shared Multi-Class PCs</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{sharedPcCount}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">Separate Windows user profiles</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Pending (Demo)</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{pendingRequests.length}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">Simulated queue</div>
        </Card>
      </div>

      <Card className="p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search PC, IP, student name, or username..."
              className="pl-8"
            />
          </div>
          <Select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
            <option value="all">All Rows</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </Select>
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All Status</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="warning">Warning</option>
            <option value="revoked">Revoked Auth</option>
          </Select>
        </div>
        <div className="flex items-center rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={`inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${viewMode === 'grid' ? 'bg-[var(--card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-muted)]'}`}
          >
            <Grid3x3 className="h-3.5 w-3.5" /> Cards
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            className={`inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${viewMode === 'table' ? 'bg-[var(--card)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-muted)]'}`}
          >
            <List className="h-3.5 w-3.5" /> Table
          </button>
        </div>
      </Card>

      {viewMode === 'grid' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filtered.map((pc) => {
            const assigned = studentsByPc.get(pc.id) ?? [];
            const preserved = preservedByPc.get(pc.id) ?? [];
            return (
              <div
                key={pc.id}
                onClick={() => setSelectedPcId(pc.id)}
                className="lab-card-interactive p-4 cursor-pointer flex flex-col gap-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Monitor className="h-4.5 w-4.5" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold tabular-nums flex items-center gap-1.5">
                        {pc.hostname}
                        <StatusDot status={pc.status} />
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] capitalize">
                        {pc.status} · {pc.osEdition}
                      </div>
                    </div>
                  </div>
                  <Badge tone={pc.enrollmentStatus === 'enrolled' ? 'warning' : 'danger'}>
                    {pc.enrollmentStatus === 'enrolled' ? 'Demo' : 'Revoked'}
                  </Badge>
                </div>

                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-2.5 space-y-1.5 min-h-[76px]">
                  <div className="flex items-center justify-between text-[10px] font-medium text-[var(--text-muted)] uppercase tracking-wider">
                    <span className="flex items-center gap-1"><Users className="h-3 w-3" /> Assigned Students</span>
                    <span className="tabular-nums text-[var(--text-primary)]">{assigned.length}</span>
                  </div>
                  {assigned.length === 0 ? (
                    <div className="text-[11px] text-[var(--text-muted)] py-1">No students assigned yet</div>
                  ) : (
                    <div className="space-y-1">
                      {assigned.slice(0, 3).map((s) => (
                        <div key={s.id} className="flex items-center justify-between text-[11px]">
                          <span className="truncate font-medium">
                            {formatClassSection(s.className, s.section)} · {s.studentName}
                          </span>
                          <span className={`text-[10px] font-mono ${s.accountStatus === 'disabled' ? 'text-[#ef4444]' : 'text-[var(--text-muted)]'}`}>
                            {s.accountStatus === 'disabled' ? 'disabled' : s.username}
                          </span>
                        </div>
                      ))}
                      {assigned.length > 3 && (
                        <div className="text-[10px] text-[var(--accent)] font-medium">
                          +{assigned.length - 3} more assigned
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] pt-1 border-t border-[var(--border)]">
                  <span>
                    {preserved.length > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[#d97706] dark:text-[#ffd60a]">
                        <FolderArchive className="h-3 w-3" /> {preserved.length} preserved
                      </span>
                    ) : (
                      `v${pc.clientVersion} · ${pc.ipAddress}`
                    )}
                  </span>
                  <span className="font-medium text-[var(--accent)]">View Students →</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Computer</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Assigned Students</th>
                  <th className="px-4 py-3 font-medium">Preserved</th>
                  <th className="px-4 py-3 font-medium">Client</th>
                  <th className="px-4 py-3 font-medium">Policy State</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {filtered.map((pc) => {
                  const assigned = studentsByPc.get(pc.id) ?? [];
                  const preserved = preservedByPc.get(pc.id) ?? [];
                  return (
                    <tr key={pc.id} className="hover:bg-[var(--card-elevated)]/60">
                      <td className="px-4 py-2.5 font-semibold tabular-nums">{pc.hostname}</td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex items-center gap-1.5 capitalize">
                          <StatusDot status={pc.status} /> {pc.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        {assigned.length === 0 ? (
                          <span className="text-[var(--text-muted)]">None</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {assigned.map((s) => (
                              <Badge key={s.id} tone={s.accountStatus === 'disabled' ? 'offline' : 'accent'}>
                                {formatClassSection(s.className, s.section)} · {s.studentName}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums">{preserved.length}</td>
                      <td className="px-4 py-2.5 tabular-nums">
                        <Badge tone={pc.clientVersion !== settings.clientLatestVersion ? 'warning' : 'neutral'}>
                          v{pc.clientVersion}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5"><PolicyStatusBadge status={pc.policyStatus} /></td>
                      <td className="px-4 py-2.5 text-right">
                        <Button size="sm" variant="ghost" onClick={() => setSelectedPcId(pc.id)}>
                          View Students
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Detail Modal */}
      <Modal
        open={!!selectedPc}
        onClose={() => setSelectedPcId(null)}
        title={selectedPc ? `${selectedPc.hostname} · Assigned Students (Demo)` : ''}
        description={selectedPc ? `${selectedPc.osEdition} ${selectedPc.osVersion} · Simulated profile view` : undefined}
        maxWidth="max-w-2xl"
        footer={
          selectedPc && (
            <div className="flex w-full items-center justify-between">
              {selectedPc.enrollmentStatus === 'enrolled' ? (
                <Button size="sm" variant="danger" onClick={() => setRevokePc(selectedPc)}>
                  <ShieldAlert className="h-3.5 w-3.5" /> Revoke Auth
                </Button>
              ) : (
                <span className="text-xs text-[#ef4444]">Authorization revoked</span>
              )}
              <div className="flex gap-2">
                {selectedPc.enrollmentStatus === 'enrolled' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setAddStudentForPc(selectedPc.id);
                      setAddStudentOpen(true);
                    }}
                  >
                    <UserPlus className="h-3.5 w-3.5" /> Assign Student to {selectedPc.hostname}
                  </Button>
                )}
                <Button size="sm" variant="primary" onClick={() => setSelectedPcId(null)}>Done</Button>
              </div>
            </div>
          )
        }
      >
        {selectedPc && (
          <div className="space-y-4 text-xs">
            <div className="rounded-[12px] border border-[var(--border)] divide-y divide-[var(--border)]">
              {selectedPcStudents.length === 0 ? (
                <div className="p-4 text-center text-[var(--text-muted)]">No students assigned.</div>
              ) : (
                selectedPcStudents.map((s) => (
                  <div key={s.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold flex items-center gap-2">
                        <span>{formatClassSection(s.className, s.section)} — {s.studentName}</span>
                        <Badge tone={s.accountStatus === 'active' ? 'online' : 'offline'}>{s.accountStatus}</Badge>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5 font-mono">
                        {s.admissionNumber} · {s.username} · {s.profilePath}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => setResetTarget(s)}>
                        <KeyRound className="h-3.5 w-3.5" /> Reset
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setToggleTarget(s)}>
                        {s.accountStatus === 'active' ? 'Disable' : 'Enable'}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setMoveTarget(s)}>Move PC</Button>
                    </div>
                  </div>
                ))
              )}
            </div>
            {selectedPcPreserved.length > 0 && (
              <div className="rounded-[12px] border border-[#f59e0b]/30 bg-[#f59e0b]/8 p-3 space-y-1">
                {selectedPcPreserved.map((p) => (
                  <div key={p.id} className="flex items-center justify-between text-[11px]">
                    <span className="font-mono">{p.profilePath} → {p.movedToHostname}</span>
                    <Badge tone="warning">Preserved</Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Demo Enrollment Modal */}
      <Modal
        open={enrollmentOpen}
        onClose={() => {
          setOneTimeToken('');
          setEnrollmentOpen(false);
        }}
        title="+ Add Computer (Demo Simulation)"
        description="Switch to Live Mode in the topbar for real LAN Windows client enrollment."
        maxWidth="max-w-xl"
        footer={<Button variant="primary" onClick={() => setEnrollmentOpen(false)}>Done</Button>}
      >
        <div className="space-y-4 text-xs">
          <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-4 space-y-3">
            <div className="font-semibold flex items-center gap-1.5">
              <Lock className="h-4 w-4 text-[var(--accent)]" /> Simulated Enrollment Token
            </div>
            <div className="flex gap-2">
              <Input value={newTokenLabel} onChange={(e) => setNewTokenLabel(e.target.value)} className="flex-1" />
              <Button size="sm" variant="primary" onClick={() => setOneTimeToken(createEnrollmentToken(newTokenLabel, 5).oneTimeRawToken)}>
                <Plus className="h-3.5 w-3.5" /> Issue
              </Button>
            </div>
            {oneTimeToken && <div className="font-mono font-semibold text-[#16a34a]">{oneTimeToken}</div>}
            <div className="space-y-1">
              {enrollmentTokens.map((t) => (
                <div key={t.id} className="flex justify-between text-[11px] text-[var(--text-muted)]">
                  <span>{t.label} ({t.tokenPreview})</span>
                  <span>{t.usedCount}/{t.maxUses}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex gap-2">
            <Input value={simHost} onChange={(e) => setSimHost(e.target.value)} placeholder="PC-33" className="max-w-[160px]" />
            <Button size="sm" variant="secondary" onClick={() => showToast(simulateIncomingEnrollment(simHost).message)}>
              Simulate Request
            </Button>
          </div>

          {pendingRequests.map((req) => (
            <div key={req.id} className="rounded-[12px] border border-[var(--border)] p-3 flex items-center justify-between">
              <span className="font-semibold">{req.hostname}</span>
              <div className="flex gap-1.5">
                <Button size="sm" variant="success" onClick={() => showToast(approveEnrollmentRequest(req.id).message)}>Approve</Button>
                <Button size="sm" variant="danger" onClick={() => showToast(rejectEnrollmentRequest(req.id).message)}>Reject</Button>
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <AddStudentModal open={addStudentOpen} onClose={() => setAddStudentOpen(false)} preselectedComputerId={addStudentForPc} onCreated={showToast} />
      <ResetPasswordModal student={resetTarget} onClose={() => setResetTarget(null)} onDone={showToast} />
      <ReassignComputerModal student={moveTarget} onClose={() => setMoveTarget(null)} onDone={showToast} />
      <ConfirmDialog
        open={!!toggleTarget}
        title={toggleTarget?.accountStatus === 'active' ? `Disable ${toggleTarget.username}?` : `Enable ${toggleTarget?.username}?`}
        description="Student files remain preserved."
        confirmLabel={toggleTarget?.accountStatus === 'active' ? 'Disable Account' : 'Enable Account'}
        danger={toggleTarget?.accountStatus === 'active'}
        onConfirm={() => {
          if (!toggleTarget) return;
          showToast(setStudentAccountStatus(toggleTarget.id, toggleTarget.accountStatus === 'active' ? 'disabled' : 'active').message);
        }}
        onCancel={() => setToggleTarget(null)}
      />
      <ConfirmDialog
        open={!!revokePc}
        title={`Revoke ${revokePc?.hostname}?`}
        description="Simulated revocation only."
        confirmLabel="Revoke"
        onConfirm={() => {
          if (revokePc) showToast(revokeDeviceEnrollment(revokePc.id).message);
        }}
        onCancel={() => setRevokePc(null)}
      />
    </div>
  );
}

export function ComputersPage() {
  const appMode = useLiveStore((s) => s.appMode);
  return appMode === 'live' ? <LiveComputersView /> : <DemoComputersView />;
}
