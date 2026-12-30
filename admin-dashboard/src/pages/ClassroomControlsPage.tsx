import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Sliders,
  Lock,
  Unlock,
  Power,
  RotateCcw,
  Globe,
  Usb,
  AppWindow,
  ShieldAlert,
  RefreshCw,
  CheckCircle2,
  X,
  Plus,
  Trash2,
} from 'lucide-react';
import { liveApi, type ClassroomComputerRow, type ClassroomOverviewResponse } from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';
import { FormErrorBanner } from '@/components/ui/FormFeedback';

const APP_PRESETS = ['robloxplayerbeta.exe', 'discord.exe', 'telegram.exe', 'minecraft.exe', 'steam.exe', 'valorant.exe'];
const WEBSITE_PRESETS = ['youtube.com', 'instagram.com', 'facebook.com', 'tiktok.com', 'snapchat.com', 'x.com', 'reddit.com', 'whatsapp.com', 'telegram.org', 'pinterest.com'];

export function ClassroomControlsPage() {
  const { adminUser } = useLiveStore();
  const isSuper = adminUser?.role === 'SUPER_ADMIN';
  const perms = new Set(adminUser?.permissions ?? []);

  const canLock = isSuper || perms.has('classroom.screen_lock');
  const canPower = isSuper || perms.has('classroom.power_control');
  const canInternet = isSuper || perms.has('classroom.internet_restrict');
  const canUsb = isSuper || perms.has('classroom.usb_restrict');
  const canApps = isSuper || perms.has('classroom.app_restrict');
  const canWebsites = isSuper || perms.has('classroom.website_restrict');
  const canAny = canLock || canPower || canInternet || canUsb || canApps || canWebsites;

  const [data, setData] = useState<ClassroomOverviewResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Modals
  const [lockModalOpen, setLockModalOpen] = useState(false);
  const [lockMsg, setLockMsg] = useState('Please pay attention to your teacher.');
  const [powerModal, setPowerModal] = useState<'restart' | 'shutdown' | null>(null);
  const [powerReason, setPowerReason] = useState('End of computer lab session.');
  const [powerError, setPowerError] = useState<string | null>(null);

  const [appsModalTargets, setAppsModalTargets] = useState<string[] | null>(null);
  const [appsList, setAppsList] = useState<string[]>([]);
  const [newApp, setNewApp] = useState('');
  const [appsError, setAppsError] = useState<string | null>(null);

  const [sitesModalTargets, setSitesModalTargets] = useState<string[] | null>(null);
  const [sitesList, setSitesList] = useState<string[]>([]);
  const [newSite, setNewSite] = useState('');
  const [sitesError, setSitesError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await liveApi.classroomOverview();
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load classroom controls.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canAny) return;
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [canAny, load]);

  if (!canAny) {
    return (
      <div className="max-w-xl mx-auto mt-16">
        <Card className="p-8 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2f2] text-[#dc2626]">
            <Lock className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-semibold">Classroom Controls Restricted</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Ask a Super Admin to enable one or more Classroom Management permissions for your account.
          </p>
        </Card>
      </div>
    );
  }

  const computers = data?.computers ?? [];
  const allSelected = computers.length > 0 && selectedIds.length === computers.length;
  const targetLabel = selectedIds.length > 0 ? `${selectedIds.length} selected PC(s)` : `All ${computers.length} PC(s)`;
  const getTargetIds = () => (selectedIds.length > 0 ? selectedIds : undefined);

  async function runAction(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    try {
      const msg = await fn();
      setToast(msg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  }

  function openAppsModal(pc?: ClassroomComputerRow) {
    setAppsError(null);
    setNewApp('');
    if (pc) {
      setAppsModalTargets([pc.id]);
      setAppsList([...pc.blockedApps]);
    } else {
      setAppsModalTargets(selectedIds);
      setAppsList([]);
    }
  }

  function openSitesModal(pc?: ClassroomComputerRow) {
    setSitesError(null);
    setNewSite('');
    if (pc) {
      setSitesModalTargets([pc.id]);
      setSitesList([...pc.blockedWebsites]);
    } else {
      setSitesModalTargets(selectedIds);
      setSitesList([]);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight flex items-center gap-2.5">
            <Sliders className="h-6 w-6 text-[var(--accent)]" />
            Classroom Controls
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Lock screens, manage power, restrict internet, USB drives, apps & websites safely on Windows 10 / 11 lab PCs.
          </p>
        </div>

        <Button variant="secondary" size="sm" onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
          Refresh
        </Button>
      </div>

      {/* Action Toolbar */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="text-xs font-semibold text-[var(--text-secondary)]">
            Target: <span className="text-[var(--text-primary)]">{targetLabel}</span>
          </div>
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-xs text-[var(--accent)] hover:underline cursor-pointer"
            >
              Clear selection
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {canLock && (
            <>
              <Button size="sm" variant="primary" disabled={busy || computers.length === 0} onClick={() => setLockModalOpen(true)}>
                <Lock className="h-3.5 w-3.5" /> Lock Screen
              </Button>
              <Button
                size="sm"
                variant="success"
                disabled={busy || computers.length === 0}
                onClick={() =>
                  void runAction(async () => {
                    const r = await liveApi.setClassroomLock({ computerIds: getTargetIds(), locked: false });
                    return `Unlocked screen on ${r.count} computer(s).`;
                  })
                }
              >
                <Unlock className="h-3.5 w-3.5" /> Unlock
              </Button>
            </>
          )}

          {canInternet && (
            <>
              <Button
                size="sm"
                variant="warning"
                disabled={busy || computers.length === 0}
                onClick={() =>
                  void runAction(async () => {
                    const r = await liveApi.setClassroomInternet({ computerIds: getTargetIds(), blocked: true });
                    return `Blocked external internet (school LAN preserved) on ${r.count} computer(s).`;
                  })
                }
              >
                <Globe className="h-3.5 w-3.5" /> Block Internet
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || computers.length === 0}
                onClick={() =>
                  void runAction(async () => {
                    const r = await liveApi.setClassroomInternet({ computerIds: getTargetIds(), blocked: false });
                    return `Restored internet access on ${r.count} computer(s).`;
                  })
                }
              >
                <Globe className="h-3.5 w-3.5" /> Allow Internet
              </Button>
            </>
          )}

          {canUsb && (
            <>
              <Button
                size="sm"
                variant="warning"
                disabled={busy || computers.length === 0}
                onClick={() =>
                  void runAction(async () => {
                    const r = await liveApi.setClassroomUsb({ computerIds: getTargetIds(), blocked: true });
                    return `Blocked removable USB storage on ${r.count} computer(s).`;
                  })
                }
              >
                <Usb className="h-3.5 w-3.5" /> Block USB
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || computers.length === 0}
                onClick={() =>
                  void runAction(async () => {
                    const r = await liveApi.setClassroomUsb({ computerIds: getTargetIds(), blocked: false });
                    return `Enabled removable USB storage on ${r.count} computer(s).`;
                  })
                }
              >
                <Usb className="h-3.5 w-3.5" /> Allow USB
              </Button>
            </>
          )}

          {canApps && (
            <Button size="sm" variant="secondary" disabled={busy || computers.length === 0} onClick={() => openAppsModal()}>
              <AppWindow className="h-3.5 w-3.5" /> Block Apps
            </Button>
          )}

          {canWebsites && (() => {
            const targetRows = selectedIds.length > 0
              ? computers.filter((c) => selectedIds.includes(c.id))
              : computers;
            const filterOn = targetRows.length > 0 && targetRows.every((c) => c.safeFilterEnabled);
            const wpLocked = targetRows.length > 0 && targetRows.every((c) => c.wallpaperLocked);
            return (
              <>
                <Button size="sm" variant="secondary" disabled={busy || computers.length === 0} onClick={() => openSitesModal()}>
                  <ShieldAlert className="h-3.5 w-3.5" /> Block Websites
                </Button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={filterOn}
                  disabled={busy || computers.length === 0}
                  onClick={() =>
                    void runAction(async () => {
                      const next = !filterOn;
                      const r = await liveApi.setClassroomSafeFilter({ computerIds: getTargetIds(), enabled: next });
                      return next
                        ? `Safe Web Filter enabled on ${r.count} computer(s).`
                        : `Safe Web Filter turned off on ${r.count} computer(s).`;
                    })
                  }
                  className="inline-flex items-center gap-2.5 h-8 px-3 rounded-[10px] border border-[var(--border)] bg-[var(--card-elevated)] hover:border-[var(--border-strong)] transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none select-none"
                  title="Automatically filters unsafe/adult websites and enforces SafeSearch"
                >
                  <ShieldAlert className={`h-3.5 w-3.5 ${filterOn ? 'text-[#16a34a]' : 'text-[var(--text-muted)]'}`} />
                  <span className="text-xs font-medium text-[var(--text-primary)]">Safe Web Filter</span>
                  <span
                    className={`relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors ${
                      filterOn ? 'bg-[#16a34a]' : 'bg-[#cbd5e1] dark:bg-[#475569]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        filterOn ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={wpLocked}
                  disabled={busy || computers.length === 0}
                  onClick={() =>
                    void runAction(async () => {
                      const next = !wpLocked;
                      const r = await liveApi.setClassroomWallpaperLock({ computerIds: getTargetIds(), locked: next });
                      return next
                        ? `School wallpaper locked on ${r.count} computer(s).`
                        : `Wallpaper unlocked on ${r.count} computer(s).`;
                    })
                  }
                  className="inline-flex items-center gap-2 h-8 px-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--card-elevated)] hover:border-[var(--border-strong)] transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none select-none"
                  title="Sets the official school building photo as desktop wallpaper and prevents students from changing it"
                >
                  <img
                    src="/school-wallpaper.jpg"
                    alt="School wallpaper"
                    className="h-4.5 w-7 rounded-[4px] object-cover border border-[var(--border)]"
                  />
                  <span className="text-xs font-medium text-[var(--text-primary)]">Lock Wallpaper</span>
                  <span
                    className={`relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors ${
                      wpLocked ? 'bg-[#16a34a]' : 'bg-[#cbd5e1] dark:bg-[#475569]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        wpLocked ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </>
            );
          })()}

          {canPower && (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || computers.length === 0}
                onClick={() => {
                  setPowerError(null);
                  setPowerModal('restart');
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Restart
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={busy || computers.length === 0}
                onClick={() => {
                  setPowerError(null);
                  setPowerModal('shutdown');
                }}
              >
                <Power className="h-3.5 w-3.5" /> Shutdown
              </Button>
            </>
          )}
        </div>
      </Card>

      {toast && (
        <Card className="p-3.5 border-[#bbf7d0] bg-[#f0fdf4] text-[#166534] text-xs font-medium flex items-center justify-between">
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4" />{toast}</span>
          <button onClick={() => setToast(null)}><X className="h-3.5 w-3.5" /></button>
        </Card>
      )}
      {error && <FormErrorBanner message={error} />}

      {/* Computers Control Table */}
      <Card className="overflow-hidden">
        {loading && computers.length === 0 ? (
          <div className="p-10 text-center text-sm text-[var(--text-muted)]">Loading enrolled lab computers...</div>
        ) : computers.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Sliders className="h-8 w-8 mx-auto text-[var(--text-muted)]" />
            <div className="text-sm font-medium">No enrolled student computers yet</div>
            <p className="text-xs text-[var(--text-muted)]">
              Enrolled Windows 10 / 11 computers running SMBM Lab Client v1.4.1 appear here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[var(--card-elevated)] text-[var(--text-muted)] text-[11px] uppercase border-b border-[var(--border)]">
                <tr>
                  <th className="px-3 py-2.5 text-left w-10">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={(e) => setSelectedIds(e.target.checked ? computers.map((c) => c.id) : [])}
                      className="accent-[var(--accent)]"
                    />
                  </th>
                  <th className="px-3 py-2.5 text-left">Computer</th>
                  <th className="px-3 py-2.5 text-left">Status</th>
                  <th className="px-3 py-2.5 text-left">Screen</th>
                  <th className="px-3 py-2.5 text-left">Internet</th>
                  <th className="px-3 py-2.5 text-left">USB Drives</th>
                  <th className="px-3 py-2.5 text-left">Blocked Apps</th>
                  <th className="px-3 py-2.5 text-left">Blocked Sites</th>
                  <th className="px-3 py-2.5 text-left">Safe Web</th>
                  <th className="px-3 py-2.5 text-left">Sync</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {computers.map((pc) => {
                  const checked = selectedIds.includes(pc.id);
                  return (
                    <tr key={pc.id} className="hover:bg-[var(--card-elevated)]/60">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedIds((p) => [...p, pc.id]);
                            else setSelectedIds((p) => p.filter((id) => id !== pc.id));
                          }}
                          className="accent-[var(--accent)]"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{pc.hostname}</div>
                        <div className="text-[11px] text-[var(--text-muted)] tabular-nums">{pc.ipAddress} · v{pc.clientVersion}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={pc.onlineStatus === 'online' ? 'online' : 'offline'}>{pc.onlineStatus}</Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={pc.screenLocked ? 'danger' : 'neutral'}>{pc.screenLocked ? 'Locked' : 'Unlocked'}</Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={pc.internetBlocked ? 'warning' : 'online'}>{pc.internetBlocked ? 'Blocked' : 'Allowed'}</Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={pc.usbBlocked ? 'warning' : 'online'}>{pc.usbBlocked ? 'Blocked' : 'Allowed'}</Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        {canApps ? (
                          <button type="button" onClick={() => openAppsModal(pc)} className="text-[var(--accent)] hover:underline cursor-pointer font-medium">
                            {pc.blockedApps.length} blocked
                          </button>
                        ) : (
                          <span>{pc.blockedApps.length}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {canWebsites ? (
                          <button type="button" onClick={() => openSitesModal(pc)} className="text-[var(--accent)] hover:underline cursor-pointer font-medium">
                            {pc.blockedWebsites.length} blocked
                          </button>
                        ) : (
                          <span>{pc.blockedWebsites.length}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={pc.safeFilterEnabled ? 'online' : 'neutral'}>{pc.safeFilterEnabled ? 'ON' : 'OFF'}</Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        {pc.lastError ? (
                          <Badge tone="danger">Error</Badge>
                        ) : pc.synced ? (
                          <Badge tone="online">Synced</Badge>
                        ) : (
                          <Badge tone="warning">Pending</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Recent Power Commands */}
      {canPower && data && data.recentCommands.length > 0 && (
        <Card className="p-4 space-y-2.5">
          <h2 className="text-sm font-semibold">Recent Restart & Shutdown Commands</h2>
          <div className="overflow-x-auto border border-[var(--border)] rounded-[12px]">
            <table className="w-full text-xs">
              <thead className="bg-[var(--card-elevated)] text-[var(--text-muted)] text-[11px] uppercase">
                <tr>
                  <th className="px-3 py-2 text-left">Computer</th>
                  <th className="px-3 py-2 text-left">Action</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-left">By</th>
                  <th className="px-3 py-2 text-left">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.recentCommands.slice(0, 10).map((cmd) => (
                  <tr key={cmd.id}>
                    <td className="px-3 py-2 font-medium">{cmd.hostname}</td>
                    <td className="px-3 py-2 capitalize">{cmd.action}</td>
                    <td className="px-3 py-2">
                      <Badge tone={cmd.status === 'executed' ? 'online' : cmd.status === 'failed' ? 'danger' : 'warning'}>
                        {cmd.status}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">{cmd.requestedBy}</td>
                    <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">{new Date(cmd.createdAtIso).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Screen Lock Modal */}
      <AnimatePresence>
        {lockModalOpen && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div initial={{ scale: 0.96 }} animate={{ scale: 1 }} exit={{ scale: 0.96 }} className="w-full max-w-md rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold">Lock Student Screen(s)</h2>
                <button onClick={() => setLockModalOpen(false)}><X className="h-4 w-4" /></button>
              </div>
              <div className="p-5 space-y-3 text-xs">
                <p className="text-[var(--text-secondary)]">Display a full-screen attention overlay on <strong>{targetLabel}</strong>.</p>
                <div className="space-y-1">
                  <label className="font-medium">Message shown to students</label>
                  <Input value={lockMsg} onChange={(e) => setLockMsg(e.target.value)} placeholder="Please pay attention to your teacher." />
                </div>
              </div>
              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setLockModalOpen(false)}>Cancel</Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setLockModalOpen(false);
                    void runAction(async () => {
                      const r = await liveApi.setClassroomLock({ computerIds: getTargetIds(), locked: true, message: lockMsg });
                      return `Locked screen on ${r.count} computer(s).`;
                    });
                  }}
                >
                  Lock Now
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Power Confirmation Modal */}
      <AnimatePresence>
        {powerModal && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div initial={{ scale: 0.96 }} animate={{ scale: 1 }} exit={{ scale: 0.96 }} className="w-full max-w-md rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold capitalize">{powerModal} {targetLabel}?</h2>
                <button onClick={() => setPowerModal(null)}><X className="h-4 w-4" /></button>
              </div>
              <div className="p-5 space-y-3 text-xs">
                <p className="text-[var(--text-secondary)]">
                  Students receive a <strong>30-second Windows warning</strong> to save their work before {powerModal}.
                  Commands automatically expire after 5 minutes if a PC is offline.
                </p>
                <div className="space-y-1">
                  <label className="font-medium">Reason</label>
                  <Input value={powerReason} onChange={(e) => setPowerReason(e.target.value)} />
                </div>
                <FormErrorBanner message={powerError} />
              </div>
              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setPowerModal(null)}>Cancel</Button>
                <Button
                  variant={powerModal === 'shutdown' ? 'danger' : 'warning'}
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    try {
                      const r = await liveApi.sendClassroomPower({
                        computerIds: getTargetIds(),
                        action: powerModal,
                        reason: powerReason,
                        confirmAction: true,
                      });
                      setPowerModal(null);
                      setToast(`Scheduled ${r.action} on ${r.count} computer(s) (30s student warning).`);
                      await load();
                    } catch (err) {
                      setPowerError(err instanceof Error ? err.message : 'Failed to send power command.');
                    }
                  }}
                >
                  Confirm {powerModal === 'shutdown' ? 'Shutdown' : 'Restart'}
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Blocked Apps Modal */}
      <AnimatePresence>
        {appsModalTargets !== null && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div initial={{ scale: 0.96 }} animate={{ scale: 1 }} exit={{ scale: 0.96 }} className="w-full max-w-lg rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold">Application Restrictions</h2>
                <button onClick={() => setAppsModalTargets(null)}><X className="h-4 w-4" /></button>
              </div>
              <div className="p-5 space-y-3 text-xs">
                <div className="flex gap-2">
                  <Input
                    value={newApp}
                    onChange={(e) => setNewApp(e.target.value)}
                    placeholder="e.g., robloxplayerbeta.exe"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newApp.trim()) {
                        e.preventDefault();
                        const val = newApp.trim().toLowerCase();
                        const norm = val.endsWith('.exe') ? val : `${val}.exe`;
                        if (!appsList.includes(norm)) setAppsList([...appsList, norm]);
                        setNewApp('');
                      }
                    }}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const val = newApp.trim().toLowerCase();
                      if (!val) return;
                      const norm = val.endsWith('.exe') ? val : `${val}.exe`;
                      if (!appsList.includes(norm)) setAppsList([...appsList, norm]);
                      setNewApp('');
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {APP_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => { if (!appsList.includes(p)) setAppsList([...appsList, p]); }}
                      className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      + {p}
                    </button>
                  ))}
                </div>

                <div className="border border-[var(--border)] rounded-[12px] p-2.5 min-h-[72px] flex flex-wrap gap-1.5 content-start">
                  {appsList.length === 0 ? (
                    <span className="text-[var(--text-muted)]">No blocked apps (saving will clear restrictions).</span>
                  ) : (
                    appsList.map((a) => (
                      <span key={a} className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-1 font-medium">
                        {a}
                        <button onClick={() => setAppsList(appsList.filter((x) => x !== a))}><Trash2 className="h-3 w-3" /></button>
                      </span>
                    ))
                  )}
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">System executables (explorer.exe, taskmgr.exe, smbm-lab-*.exe) are always protected.</p>
                <FormErrorBanner message={appsError} />
              </div>
              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setAppsModalTargets(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    try {
                      const r = await liveApi.setClassroomApps({
                        computerIds: appsModalTargets.length > 0 ? appsModalTargets : undefined,
                        blockedApps: appsList,
                      });
                      setAppsModalTargets(null);
                      setToast(`Saved ${r.blockedApps.length} blocked app(s) for ${r.count} computer(s).`);
                      await load();
                    } catch (err) {
                      setAppsError(err instanceof Error ? err.message : 'Failed to save app restrictions.');
                    }
                  }}
                >
                  Apply Policy
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Blocked Websites Modal */}
      <AnimatePresence>
        {sitesModalTargets !== null && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div initial={{ scale: 0.96 }} animate={{ scale: 1 }} exit={{ scale: 0.96 }} className="w-full max-w-lg rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold">Website Restrictions</h2>
                <button onClick={() => setSitesModalTargets(null)}><X className="h-4 w-4" /></button>
              </div>
              <div className="p-5 space-y-3 text-xs">
                <div className="flex gap-2">
                  <Input
                    value={newSite}
                    onChange={(e) => setNewSite(e.target.value)}
                    placeholder="e.g., youtube.com"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newSite.trim()) {
                        e.preventDefault();
                        const d = newSite.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
                        if (d && !sitesList.includes(d)) setSitesList([...sitesList, d]);
                        setNewSite('');
                      }
                    }}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const d = newSite.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
                      if (!d) return;
                      if (!sitesList.includes(d)) setSitesList([...sitesList, d]);
                      setNewSite('');
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSitesList(Array.from(new Set([...sitesList, ...WEBSITE_PRESETS])))}
                    className="rounded-full bg-[#ef4444]/12 border border-[#ef4444]/30 text-[#dc2626] px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                  >
                    + Block All Social Media (YT, Insta, FB, Snap, X…)
                  </button>
                  {WEBSITE_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => { if (!sitesList.includes(p)) setSitesList([...sitesList, p]); }}
                      className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      + {p}
                    </button>
                  ))}
                </div>

                <div className="border border-[var(--border)] rounded-[12px] p-2.5 min-h-[72px] flex flex-wrap gap-1.5 content-start">
                  {sitesList.length === 0 ? (
                    <span className="text-[var(--text-muted)]">No blocked websites (saving will restore access).</span>
                  ) : (
                    sitesList.map((s) => (
                      <span key={s} className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-1 font-medium">
                        {s}
                        <button onClick={() => setSitesList(sitesList.filter((x) => x !== s))}><Trash2 className="h-3 w-3" /></button>
                      </span>
                    ))
                  )}
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">Blocks IPv4 + IPv6 + mobile/CDN domains (e.g., m.youtube.com, youtu.be, googlevideo.com) and disables Chrome/Edge Secure DNS bypass cleanly.</p>
                <FormErrorBanner message={sitesError} />
              </div>
              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setSitesModalTargets(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    try {
                      const r = await liveApi.setClassroomWebsites({
                        computerIds: sitesModalTargets.length > 0 ? sitesModalTargets : undefined,
                        blockedWebsites: sitesList,
                      });
                      setSitesModalTargets(null);
                      setToast(`Saved ${r.blockedWebsites.length} blocked website(s) for ${r.count} computer(s).`);
                      await load();
                    } catch (err) {
                      setSitesError(err instanceof Error ? err.message : 'Failed to save website restrictions.');
                    }
                  }}
                >
                  Apply Policy
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
