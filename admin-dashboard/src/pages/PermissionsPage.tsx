import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, Info, Layers, Lock, Save, ShieldCheck, XCircle } from 'lucide-react';
import { PERMISSION_CATALOG, type PermissionKey, type PermissionState } from '@shared/index';
import { liveApi, type ApiError, type LiveAdminUser, type PermissionDefinition } from '@/lib/liveApi';
import { useLabStore } from '@/store/useLabStore';
import { formatRelativeTime } from '@/lib/utils';
import { useLiveStore } from '@/store/useLiveStore';
import { ReauthModal } from '@/components/ui/ReauthModal';
import {
  Badge,
  Button,
  Card,
  Input,
  PageHeader,
  PolicyStatusBadge,
  Select,
  Toggle,
} from '@/components/ui/primitives';

const CATEGORY_ORDER = [
  'COMPUTER MANAGEMENT',
  'STUDENT MANAGEMENT',
  'CLASSROOM MANAGEMENT',
  'REPORTS',
  'SYSTEM MANAGEMENT',
];

function LivePermissionsView() {
  const [searchParams] = useSearchParams();
  const { adminUser, permissionCatalog, refreshLiveData } = useLiveStore();
  const isSuper = adminUser?.role === 'SUPER_ADMIN';

  const [labAdmins, setLabAdmins] = useState<LiveAdminUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>('self');
  const [draftPerms, setDraftPerms] = useState<string[]>([]);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingReauth, setPendingReauth] = useState<(() => Promise<void>) | null>(null);

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast((c) => (c?.text === text ? null : c)), 4000);
  };

  useEffect(() => {
    if (!isSuper) return;
    liveApi
      .adminUsers()
      .then((res) => {
        const labs = res.users.filter((u) => u.role !== 'SUPER_ADMIN');
        setLabAdmins(labs);
        const qp = searchParams.get('admin');
        if (qp && labs.some((u) => u.id === qp)) {
          setSelectedUserId(qp);
        } else if (labs.length > 0 && selectedUserId === 'self') {
          setSelectedUserId(labs[0].id);
        }
      })
      .catch(() => {
        // ignore
      });
  }, [isSuper, searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedAdmin = useMemo(() => {
    if (!isSuper || selectedUserId === 'self') return adminUser;
    return labAdmins.find((u) => u.id === selectedUserId) ?? adminUser;
  }, [isSuper, selectedUserId, labAdmins, adminUser]);

  const isEditingLabAdmin = Boolean(isSuper && selectedAdmin && selectedAdmin.role !== 'SUPER_ADMIN');

  useEffect(() => {
    if (selectedAdmin) {
      setDraftPerms(selectedAdmin.permissions ?? []);
    }
  }, [selectedAdmin?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const grouped = useMemo(() => {
    const map = new Map<string, PermissionDefinition[]>();
    for (const cat of CATEGORY_ORDER) map.set(cat, []);
    for (const p of permissionCatalog) {
      const list = map.get(p.category) ?? [];
      list.push(p);
      map.set(p.category, list);
    }
    return CATEGORY_ORDER.map((cat) => ({ category: cat, items: map.get(cat) ?? [] })).filter(
      (g) => g.items.length > 0,
    );
  }, [permissionCatalog]);

  const handleSave = async () => {
    if (!isEditingLabAdmin || !selectedAdmin) return;
    const execute = async () => {
      setSaving(true);
      try {
        const res = await liveApi.updateAdminPermissions(selectedAdmin.id, draftPerms);
        setLabAdmins((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
        showToast('ok', `Saved ${res.user.permissions.length} permission(s) for @${res.user.username}.`);
        await refreshLiveData();
      } catch (err) {
        const apiErr = err as ApiError;
        if (apiErr.code === 'REAUTH_REQUIRED' || apiErr.code === 'REAUTH_FAILED') {
          setPendingReauth(() => execute);
          return;
        }
        showToast('err', apiErr.message || 'Failed to save permissions.');
      } finally {
        setSaving(false);
      }
    };
    await execute();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Permissions"
        description={
          isSuper
            ? 'Configure granular role-based access control switches for Lab Admins. Sensitive System Management permissions remain locked to Super Admin.'
            : 'Read-only view of your effective Lab Admin permissions enforced by the backend.'
        }
        actions={
          isEditingLabAdmin && (
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void handleSave()}>
              <Save className="h-3.5 w-3.5" /> {saving ? 'Saving…' : 'Save Permissions'}
            </Button>
          )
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

      {/* Target Account Picker (Super Admin) */}
      {isSuper && (
        <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs space-y-0.5">
            <div className="font-semibold text-[var(--text-primary)]">Editing Permission Profile</div>
            <div className="text-[var(--text-secondary)]">
              {labAdmins.length === 0
                ? 'No Lab Admin accounts created yet. Create one in Admin Management to customize delegated permissions.'
                : 'Select a Lab Admin account to toggle permissions, or view the locked Super Admin matrix.'}
            </div>
          </div>
          <Select
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            className="min-w-[240px] text-xs"
          >
            {labAdmins.map((u) => (
              <option key={u.id} value={u.id}>
                Lab Admin: {u.fullName} (@{u.username})
              </option>
            ))}
            <option value="self">Super Admin: {adminUser?.fullName} (Locked Matrix)</option>
          </Select>
        </Card>
      )}

      {/* Permission Category Cards */}
      <div className="space-y-4">
        {grouped.map(({ category, items }) => (
          <Card key={category} className="p-0 overflow-hidden">
            <div className="px-5 py-3 border-b border-[var(--border)] bg-[var(--bg)]/60 flex items-center justify-between">
              <h2 className="text-[11px] font-semibold tracking-[0.08em] text-[var(--text-secondary)] uppercase flex items-center gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                {category}
              </h2>
              {category === 'CLASSROOM MANAGEMENT' && (
                <Badge tone="warning">Unavailable in Current Build</Badge>
              )}
              {category === 'SYSTEM MANAGEMENT' && (
                <Badge tone="accent"><Lock className="h-3 w-3" /> Super Admin Exclusive</Badge>
              )}
            </div>
            <div className="divide-y divide-[var(--border)]">
              {items.map((perm) => {
                const isTargetSuper = selectedAdmin?.role === 'SUPER_ADMIN';
                const checked = !perm.implemented
                  ? false
                  : isTargetSuper
                    ? true
                    : draftPerms.includes(perm.key);
                const disabled = !isEditingLabAdmin || !perm.implemented || perm.superAdminExclusive;

                return (
                  <div
                    key={perm.key}
                    className={`flex items-center justify-between gap-4 px-5 py-3.5 ${
                      !perm.implemented ? 'opacity-65' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-medium text-[var(--text-primary)]">{perm.label}</span>
                        {!perm.implemented && <Badge tone="neutral">Not Implemented</Badge>}
                        {perm.superAdminExclusive && <Badge tone="accent">Super Admin Only</Badge>}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5">{perm.description}</p>
                    </div>
                    <Toggle
                      checked={checked}
                      disabled={disabled}
                      label={perm.label}
                      onChange={(next) => {
                        if (disabled) return;
                        setDraftPerms((prev) =>
                          next ? [...new Set([...prev, perm.key])] : prev.filter((k) => k !== perm.key),
                        );
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </Card>
        ))}
      </div>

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

export function PermissionsPage() {
  const appMode = useLiveStore((s) => s.appMode);
  if (appMode === 'live') {
    return <LivePermissionsView />;
  }
  return <DemoPermissionsView />;
}

function DemoPermissionsView() {
  const {
    computers,
    groups,
    modes,
    activeModeId,
    policies,
    accessRequests,
    activateMode,
    updatePolicy,
    reviewAccessRequest,
  } = useLabStore();

  const [scope, setScope] = useState<'classroom' | 'group' | 'computer'>('computer');
  const [targetId, setTargetId] = useState(computers[0]?.id ?? 'pc-01');
  const [durationMin, setDurationMin] = useState(15);
  const [scheduleLabel, setScheduleLabel] = useState('Mon–Fri · 09:00 – 12:00');
  const [selectedStates, setSelectedStates] = useState<Record<PermissionKey, PermissionState>>(
    () =>
      Object.fromEntries(PERMISSION_CATALOG.map((p) => [p.key, 'restricted'])) as Record<
        PermissionKey,
        PermissionState
      >,
  );

  const resolvedTargetLabel =
    scope === 'classroom'
      ? `All Enrolled Computers (${computers.length})`
      : scope === 'group'
        ? groups.find((g) => g.id === targetId)?.name ?? targetId
        : computers.find((c) => c.id === targetId)?.hostname ?? targetId;

  const pendingRequests = accessRequests.filter((r) => r.status === 'pending');

  return (
    <div className="space-y-5">
      <PageHeader
        title="Permissions"
        description="Configure classroom modes and local Windows policies without Active Directory or Windows Server."
      />

      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--accent)]" /> Classroom Mode Presets
          </h2>
          <Badge tone="accent">
            Active: {modes.find((m) => m.id === activeModeId)?.name ?? activeModeId}
          </Badge>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {modes.map((mode) => {
            const isActive = mode.id === activeModeId;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => activateMode(mode.id)}
                className={`rounded-[12px] border p-3 text-left transition-all cursor-pointer ${
                  isActive
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: mode.accentColor }} />
                  {isActive && <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent)]" />}
                </div>
                <div className="text-xs font-semibold mt-2">{mode.name}</div>
                <div className="text-[10px] text-[var(--text-muted)] line-clamp-2 mt-0.5">{mode.description}</div>
              </button>
            );
          })}
        </div>
      </Card>

      {pendingRequests.length > 0 && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Pending Student Access Requests</h2>
            <Badge tone="warning">{pendingRequests.length} Pending</Badge>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {pendingRequests.map((req) => (
              <div key={req.id} className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{req.computerName}</span>
                  <span className="text-[10px] text-[var(--text-muted)]">{req.requestedDurationMinutes}m</span>
                </div>
                <div>
                  <div className="font-medium">{req.resource}</div>
                  <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">{req.reason}</div>
                </div>
                <div className="flex gap-2 pt-1">
                  <Button size="sm" variant="success" className="flex-1" onClick={() => reviewAccessRequest(req.id, 'approved', req.requestedDurationMinutes)}>
                    <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                  </Button>
                  <Button size="sm" variant="danger" className="flex-1" onClick={() => reviewAccessRequest(req.id, 'rejected')}>
                    <XCircle className="h-3.5 w-3.5" /> Reject
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="flex items-start gap-2.5 rounded-[12px] border border-[var(--accent)]/25 bg-[var(--accent-soft)] p-3.5 text-xs">
        <Info className="h-4 w-4 text-[var(--accent)] shrink-0 mt-0.5" />
        <div>
          <strong>Honest Enforcement Tracking:</strong> Policies apply to lab hardware/sessions in Demo Mode.
        </div>
      </div>

      <Card className="p-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="text-[11px] font-medium text-[var(--text-secondary)] block mb-1">Policy Scope</label>
          <Select
            value={scope}
            onChange={(e) => {
              const s = e.target.value as 'classroom' | 'group' | 'computer';
              setScope(s);
              if (s === 'classroom') setTargetId('all');
              if (s === 'group') setTargetId(groups[0]?.id ?? '');
              if (s === 'computer') setTargetId(computers[0]?.id ?? '');
            }}
          >
            <option value="computer">Single Computer</option>
            <option value="group">Row / Group</option>
            <option value="classroom">All Enrolled Computers (Policy Only)</option>
          </Select>
        </div>

        {scope === 'group' && (
          <div>
            <label className="text-[11px] font-medium text-[var(--text-secondary)] block mb-1">Group</label>
            <Select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </Select>
          </div>
        )}

        {scope === 'computer' && (
          <div>
            <label className="text-[11px] font-medium text-[var(--text-secondary)] block mb-1">Computer</label>
            <Select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              {computers.map((c) => (
                <option key={c.id} value={c.id}>{c.hostname} ({c.status})</option>
              ))}
            </Select>
          </div>
        )}

        <div>
          <label className="text-[11px] font-medium text-[var(--text-secondary)] block mb-1">Temp Duration (min)</label>
          <Input type="number" min={1} max={180} value={durationMin} onChange={(e) => setDurationMin(Number(e.target.value))} className="w-28" />
        </div>

        <div className="flex-1 min-w-[200px]">
          <label className="text-[11px] font-medium text-[var(--text-secondary)] block mb-1">Schedule Window</label>
          <Input value={scheduleLabel} onChange={(e) => setScheduleLabel(e.target.value)} />
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {PERMISSION_CATALOG.map((p) => (
          <Card key={p.key} className="p-4 flex flex-col gap-2.5">
            <div>
              <h3 className="text-sm font-semibold flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-[var(--accent)]" /> {p.label}
              </h3>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">{p.description}</p>
            </div>
            <div className="text-[11px] text-[var(--text-muted)] space-y-0.5">
              <div>Mechanism: <span className="text-[var(--text-secondary)]">{p.mechanism}</span></div>
              <div>SKU Note: <span className="text-[var(--text-secondary)]">{p.skuRequirement}</span></div>
            </div>
            <div className="flex items-center gap-2 pt-2 border-t border-[var(--border)]">
              <Select
                className="flex-1 text-xs h-8"
                value={selectedStates[p.key]}
                onChange={(e) => setSelectedStates({ ...selectedStates, [p.key]: e.target.value as PermissionState })}
              >
                <option value="allowed">Allowed</option>
                <option value="restricted">Restricted</option>
                <option value="blocked">Blocked</option>
                <option value="temporary">Temporary ({durationMin}m)</option>
                <option value="scheduled">Scheduled</option>
              </Select>
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  updatePolicy({
                    scope,
                    targetId: scope === 'classroom' ? 'all' : targetId,
                    targetLabel: resolvedTargetLabel,
                    permissionKey: p.key,
                    requestedState: selectedStates[p.key],
                    durationMinutes: selectedStates[p.key] === 'temporary' ? durationMin : undefined,
                    scheduleLabel: selectedStates[p.key] === 'scheduled' ? scheduleLabel : undefined,
                  })
                }
              >
                Apply Policy
              </Button>
            </div>
          </Card>
        ))}
      </div>

      <Card className="p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-sm font-semibold">Policy Enforcement Ledger</h2>
          <span className="text-xs text-[var(--text-muted)]">{policies.length} records</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--bg)] border-b border-[var(--border)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Target</th>
                <th className="px-4 py-2.5 font-medium">Permission</th>
                <th className="px-4 py-2.5 font-medium">Requested</th>
                <th className="px-4 py-2.5 font-medium">Confirmed Status</th>
                <th className="px-4 py-2.5 font-medium">Note</th>
                <th className="px-4 py-2.5 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {policies.map((pol) => (
                <tr key={pol.id} className="hover:bg-[var(--card-elevated)]/60">
                  <td className="px-4 py-2.5 font-medium">{pol.targetLabel}</td>
                  <td className="px-4 py-2.5 capitalize">{pol.permissionKey.replace('_', ' ')}</td>
                  <td className="px-4 py-2.5 capitalize">{pol.requestedState}</td>
                  <td className="px-4 py-2.5"><PolicyStatusBadge status={pol.appliedStatus} /></td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-md">{pol.note ?? pol.scheduleLabel ?? '—'}</td>
                  <td className="px-4 py-2.5 text-[var(--text-muted)] tabular-nums">{formatRelativeTime(pol.updatedAtIso)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
