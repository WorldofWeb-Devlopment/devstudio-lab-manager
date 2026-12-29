import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FolderArchive, Lock, Printer, Search, ShieldCheck, Trash2 } from 'lucide-react';
import type { ActivityCategory } from '@shared/index';
import { liveApi, type ApiError, type SecurityAuditLog } from '@/lib/liveApi';
import { useLabStore } from '@/store/useLabStore';
import { useLiveStore } from '@/store/useLiveStore';
import { downloadTextFile, formatRelativeTime, toCsv } from '@/lib/utils';
import { ReauthModal } from '@/components/ui/ReauthModal';
import { Badge, Button, Card, Input, PageHeader, Select } from '@/components/ui/primitives';

const CATEGORY_LABELS: Record<string, string> = {
  all: 'All Categories',
  enrollment: 'Client Enrollment',
  heartbeat: 'Heartbeat / Connection',
  computer: 'Manual Registration',
  auth: 'Admin Auth',
  settings: 'Settings',
  student_account: 'Account Created',
  password_reset: 'Password Reset',
  account_status: 'Enable / Disable',
  computer_reassign: 'Computer Reassigned',
  bulk_import: 'Excel Import',
  policy: 'Permissions & Policy',
  mode: 'Classroom Mode',
};

function LiveHistoryView() {
  const { adminUser, history, hasPermission, refreshLiveData } = useLiveStore();
  const isSuper = adminUser?.role === 'SUPER_ADMIN';
  const canExport = hasPermission('reports.export');
  const canViewHistory = hasPermission('reports.view_history');

  const [tab, setTab] = useState<'usage' | 'audit'>('usage');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [auditLogs, setAuditLogs] = useState<SecurityAuditLog[]>([]);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [pendingReauth, setPendingReauth] = useState<(() => Promise<void>) | null>(null);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast((c) => (c?.text === text ? null : c)), 4000);
  };

  const loadAudits = useCallback(async () => {
    if (!isSuper) return;
    try {
      const res = await liveApi.auditLogs();
      setAuditLogs(res.logs);
    } catch {
      // ignore
    }
  }, [isSuper]);

  useEffect(() => {
    if (tab === 'audit' && isSuper) {
      void loadAudits();
    }
  }, [tab, isSuper, loadAudits]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return history.filter((l) => {
      const mQ =
        !q ||
        l.summary.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        l.actorName.toLowerCase().includes(q) ||
        (l.targetComputer?.toLowerCase().includes(q) ?? false);
      const mC = category === 'all' || l.category === category;
      return mQ && mC;
    });
  }, [history, search, category]);

  const filteredAudits = useMemo(() => {
    const q = search.trim().toLowerCase();
    return auditLogs.filter(
      (a) =>
        !q ||
        a.summary.toLowerCase().includes(q) ||
        a.action.toLowerCase().includes(q) ||
        a.actorName.toLowerCase().includes(q) ||
        (a.targetComputer?.toLowerCase().includes(q) ?? false) ||
        (a.ipAddress?.toLowerCase().includes(q) ?? false),
    );
  }, [auditLogs, search]);

  if (!canViewHistory && !isSuper) {
    return (
      <div className="space-y-5">
        <PageHeader title="History" description="Access restricted by role permissions." />
        <Card className="p-10 text-center space-y-2">
          <Lock className="h-8 w-8 mx-auto text-[var(--text-muted)]" />
          <div className="text-sm font-semibold">View History Permission Required</div>
          <p className="text-xs text-[var(--text-secondary)]">Contact the Super Admin to enable history access.</p>
        </Card>
      </div>
    );
  }

  const exportUsageCsv = () => {
    const csv = toCsv(
      ['Timestamp', 'Actor', 'Role', 'Category', 'Action', 'Computer', 'Outcome', 'Summary'],
      filtered.map((l) => [
        l.timestampIso,
        l.actorName,
        l.actorRole,
        l.category,
        l.action,
        l.targetComputer ?? '',
        l.outcome,
        l.summary,
      ]),
    );
    downloadTextFile('smbm-live-history.csv', csv, 'text/csv;charset=utf-8');
  };

  const exportAuditCsv = () => {
    const csv = toCsv(
      ['Date', 'Administrator', 'Role', 'Action', 'Target Computer', 'IP Address', 'Result', 'Summary'],
      filteredAudits.map((a) => [
        a.timestampIso,
        a.actorName,
        a.actorRole,
        a.action,
        a.targetComputer ?? '',
        a.ipAddress ?? '',
        a.outcome,
        a.summary,
      ]),
    );
    downloadTextFile('smbm-security-audit-logs.csv', csv, 'text/csv;charset=utf-8');
  };

  const handleDeleteUsageHistory = async () => {
    if (
      !window.confirm(
        `Delete all ${history.length} ordinary usage history entry(ies)?\n\nProtected Security Audit Logs will NEVER be deleted, and this deletion event will be permanently recorded.`,
      )
    ) {
      return;
    }
    const execute = async () => {
      try {
        const res = await liveApi.deleteUsageHistory();
        showToast('ok', `Deleted ${res.deletedCount} ordinary usage history entry(ies). Security audit logs remain intact.`);
        await refreshLiveData();
        if (isSuper) await loadAudits();
      } catch (err) {
        const apiErr = err as ApiError;
        if (apiErr.code === 'REAUTH_REQUIRED' || apiErr.code === 'REAUTH_FAILED') {
          setPendingReauth(() => execute);
          return;
        }
        showToast('err', apiErr.message || 'Unable to delete usage history.');
      }
    };
    await execute();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="History"
        description="Live Mode · Ordinary usage history and protected, append-only security audit logs."
        actions={
          <>
            {tab === 'usage' && isSuper && (
              <Button size="sm" variant="danger" onClick={() => void handleDeleteUsageHistory()} disabled={history.length === 0}>
                <Trash2 className="h-3.5 w-3.5" /> Delete Usage History
              </Button>
            )}
            {canExport && (
              <Button
                size="sm"
                variant="secondary"
                onClick={tab === 'audit' ? exportAuditCsv : exportUsageCsv}
                disabled={tab === 'audit' ? filteredAudits.length === 0 : filtered.length === 0}
              >
                <Download className="h-3.5 w-3.5" /> Export CSV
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

      {isSuper && (
        <div className="inline-flex items-center rounded-[12px] border border-[var(--border)] bg-[var(--card)] p-1">
          <button
            type="button"
            onClick={() => setTab('usage')}
            className={`rounded-[9px] px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
              tab === 'usage' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'
            }`}
          >
            Usage History ({history.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`rounded-[9px] px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
              tab === 'audit' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" /> Security Audit Logs (Protected)
          </button>
        </div>
      )}

      <Card className="p-3.5 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search events, computers, IP, or actors..." className="pl-8" />
        </div>
        {tab === 'usage' && (
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="all">All Categories</option>
            <option value="enrollment">Client Enrollment</option>
            <option value="heartbeat">Heartbeat / Connection</option>
            <option value="student_account">Student Account</option>
            <option value="password_reset">Password Reset</option>
            <option value="account_status">Enable / Disable</option>
            <option value="computer_reassign">Computer Reassigned</option>
            <option value="provisioning">Provisioning Result</option>
            <option value="computer">Manual Registration</option>
            <option value="auth">Admin Auth</option>
            <option value="settings">Settings</option>
          </Select>
        )}
      </Card>

      {tab === 'audit' && isSuper ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 rounded-[12px] border border-[#16a34a]/25 bg-[#16a34a]/8 px-4 py-2.5 text-xs">
            <Lock className="h-4 w-4 text-[#16a34a] shrink-0" />
            <span>
              <strong>Immutable Security Audit Log:</strong> Passwords, enrollment codes, and recovery codes are never recorded. These records cannot be deleted through the API or dashboard.
            </span>
          </div>
          <Card className="p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Date &amp; Time</th>
                    <th className="px-4 py-3 font-medium">Administrator</th>
                    <th className="px-4 py-3 font-medium">Action</th>
                    <th className="px-4 py-3 font-medium">Target</th>
                    <th className="px-4 py-3 font-medium">Summary</th>
                    <th className="px-4 py-3 font-medium">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredAudits.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[var(--text-muted)]">
                        No security audit entries found.
                      </td>
                    </tr>
                  ) : (
                    filteredAudits.map((a) => (
                      <tr key={a.id} className="hover:bg-[var(--card-elevated)]/55">
                        <td className="px-4 py-2.5 tabular-nums whitespace-nowrap text-[var(--text-secondary)]">
                          {new Date(a.timestampIso).toLocaleString()}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium">{a.actorName}</div>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {a.actorRole} {a.ipAddress ? `· ${a.ipAddress}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">{a.action}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">{a.targetComputer ?? '—'}</td>
                        <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-lg">
                          <div>{a.summary}</div>
                          {a.action === 'PERMISSIONS_UPDATED' && a.metadata && (() => {
                            const beforeList = Array.isArray(a.metadata.before) ? a.metadata.before.map(String) : [];
                            const afterList = Array.isArray(a.metadata.after) ? a.metadata.after.map(String) : [];
                            const beforeSet = new Set(beforeList);
                            const afterSet = new Set(afterList);
                            const added = afterList.filter((k) => !beforeSet.has(k));
                            const removed = beforeList.filter((k) => !afterSet.has(k));
                            const fmt = (k: string) => k.split('.')[1]?.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || k;
                            if (added.length === 0 && removed.length === 0 && afterList.length === 0) return null;
                            return (
                              <div className="mt-1.5 space-y-1.5">
                                {added.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {added.map((k) => (
                                      <span key={`add-${k}`} className="inline-flex rounded-full bg-[#16a34a]/12 text-[#15803d] dark:text-[#4ade80] border border-[#16a34a]/25 px-2 py-0.5 text-[10px] font-medium">
                                        + {fmt(k)}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {removed.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {removed.map((k) => (
                                      <span key={`rem-${k}`} className="inline-flex rounded-full bg-[#ef4444]/12 text-[#dc2626] dark:text-[#ff6961] border border-[#ef4444]/25 px-2 py-0.5 text-[10px] font-medium">
                                        − {fmt(k)}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {afterList.length > 0 && (
                                  <details className="text-[10px] text-[var(--text-muted)]">
                                    <summary className="cursor-pointer hover:text-[var(--accent)] font-medium">
                                      View all {afterList.length} enabled permissions
                                    </summary>
                                    <div className="mt-1 flex flex-wrap gap-1">
                                      {afterList.map((k) => (
                                        <span key={`en-${k}`} className="inline-flex rounded-full bg-[var(--card-elevated)] border border-[var(--border)] px-2 py-0.5 text-[10px]">
                                          {fmt(k)}
                                        </span>
                                      ))}
                                    </div>
                                  </details>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge tone={a.outcome === 'success' ? 'online' : a.outcome === 'partial' ? 'warning' : 'danger'}>
                            {a.outcome}
                          </Badge>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      ) : (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Actor</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Computer</th>
                  <th className="px-4 py-3 font-medium">Summary</th>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                  <th className="px-4 py-3 font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[var(--text-muted)]">
                      No live events recorded yet.
                    </td>
                  </tr>
                ) : (
                  filtered.map((l) => (
                    <tr key={l.id} className="hover:bg-[var(--card-elevated)]/55">
                      <td className="px-4 py-2.5">
                        <div className="font-medium">{l.actorName}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">{l.actorRole}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">{l.action}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">{l.targetComputer ?? '—'}</td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-lg">{l.summary}</td>
                      <td className="px-4 py-2.5">
                        <Badge tone={l.outcome === 'success' ? 'online' : l.outcome === 'partial' ? 'warning' : 'danger'}>
                          {l.outcome}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-muted)] tabular-nums">{formatRelativeTime(l.timestampIso)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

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

function DemoHistoryView() {
  const { logs, preservedProfiles, settings } = useLabStore();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'all' | ActivityCategory>('all');
  const [outcome, setOutcome] = useState('all');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((l) => {
      const mQ =
        !q ||
        l.summary.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        l.actorName.toLowerCase().includes(q) ||
        (l.targetComputer?.toLowerCase().includes(q) ?? false) ||
        (l.targetUsername?.toLowerCase().includes(q) ?? false) ||
        (l.admissionNumber?.toLowerCase().includes(q) ?? false);
      const mC = category === 'all' || l.category === category;
      const mO = outcome === 'all' || l.outcome === outcome;
      return mQ && mC && mO;
    });
  }, [logs, search, category, outcome]);

  const exportCsv = () => {
    const csv = toCsv(
      ['Timestamp', 'Actor', 'Role', 'Category', 'Action', 'Computer', 'Username', 'Admission No.', 'Outcome', 'Summary'],
      filtered.map((l) => [
        l.timestampIso,
        l.actorName,
        l.actorRole,
        l.category,
        l.action,
        l.targetComputer ?? '',
        l.targetUsername ?? '',
        l.admissionNumber ?? '',
        l.outcome,
        l.summary,
      ]),
    );
    downloadTextFile('smbm-demo-audit-history.csv', csv, 'text/csv;charset=utf-8');
  };

  const exportPrintable = () => {
    const html = `<!doctype html><html><head><title>SMBM Lab History Report</title><style>body{font-family:-apple-system,Arial,sans-serif;padding:24px;color:#1d1d1f}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #d2d2d7;padding:8px;font-size:11px;text-align:left}</style></head><body><h1>SMBM LAB MANAGER — Demo Audit History</h1><p>${settings.institutionName}</p><table><thead><tr><th>Actor</th><th>Action</th><th>Computer</th><th>Summary</th><th>Outcome</th></tr></thead><tbody>${filtered.map((l) => `<tr><td>${l.actorName}</td><td>${l.action}</td><td>${l.targetComputer ?? ''}</td><td>${l.summary}</td><td>${l.outcome}</td></tr>`).join('')}</tbody></table></body></html>`;
    downloadTextFile('smbm-demo-history-report.html', html, 'text/html;charset=utf-8');
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="History"
        description="Demo Mode · Simulated audit log and preserved profiles ledger."
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={exportCsv}>
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
            <Button size="sm" variant="primary" onClick={exportPrintable}>
              <Printer className="h-3.5 w-3.5" /> Printable Report
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[#16a34a]/25 bg-[#16a34a]/8 px-4 py-3 text-xs">
        <span className="flex items-center gap-2 text-[var(--text-primary)]">
          <Lock className="h-4 w-4 text-[#16a34a] shrink-0" />
          <strong>Zero Password Logging Guarantee:</strong> All Windows password inputs are redacted before audit logging.
        </span>
        <Badge tone="online">Retention: {settings.retentionDays.logs}d</Badge>
      </div>

      <Card className="p-3.5 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search actor, PC, username..." className="pl-8" />
        </div>
        <Select value={category} onChange={(e) => setCategory(e.target.value as 'all' | ActivityCategory)}>
          {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
            <option key={k} value={k}>{label}</option>
          ))}
        </Select>
        <Select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="all">All Outcomes</option>
          <option value="success">Success</option>
          <option value="partial">Partial / Pending</option>
          <option value="failed">Failed</option>
        </Select>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Actor</th>
                <th className="px-4 py-3 font-medium">Action</th>
                <th className="px-4 py-3 font-medium">Target</th>
                <th className="px-4 py-3 font-medium">Summary</th>
                <th className="px-4 py-3 font-medium">Outcome</th>
                <th className="px-4 py-3 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filtered.map((l) => (
                <tr key={l.id} className="hover:bg-[var(--card-elevated)]/55">
                  <td className="px-4 py-2.5"><div className="font-medium">{l.actorName}</div><div className="text-[10px] text-[var(--text-muted)]">{l.actorRole}</div></td>
                  <td className="px-4 py-2.5 font-mono text-[11px]">{l.action}</td>
                  <td className="px-4 py-2.5 font-mono text-[11px]">{l.targetComputer ?? '—'}</td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-lg">{l.summary}</td>
                  <td className="px-4 py-2.5"><Badge tone={l.outcome === 'success' ? 'online' : l.outcome === 'partial' ? 'warning' : 'danger'}>{l.outcome}</Badge></td>
                  <td className="px-4 py-2.5 text-[var(--text-muted)] tabular-nums">{formatRelativeTime(l.timestampIso)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <FolderArchive className="h-4 w-4 text-[#d97706]" />
            Preserved Student Profiles (Demo)
          </h2>
          <Badge tone="warning">{preservedProfiles.length} Retained</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Student</th>
                <th className="px-4 py-2.5 font-medium">Old PC</th>
                <th className="px-4 py-2.5 font-medium">Profile Path</th>
                <th className="px-4 py-2.5 font-medium">Moved To</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {preservedProfiles.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-2.5 font-medium">{p.studentName}</td>
                  <td className="px-4 py-2.5 font-semibold">{p.hostname}</td>
                  <td className="px-4 py-2.5 font-mono text-[11px]">{p.profilePath}</td>
                  <td className="px-4 py-2.5 font-semibold text-[var(--accent)]">{p.movedToHostname ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

export function HistoryPage() {
  const appMode = useLiveStore((s) => s.appMode);
  return appMode === 'live' ? <LiveHistoryView /> : <DemoHistoryView />;
}
