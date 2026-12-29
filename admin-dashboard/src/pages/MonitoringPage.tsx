import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Eye,
  Monitor,
  Wifi,
  WifiOff,
  Maximize2,
  X,
  RefreshCw,
  ShieldCheck,
  Search,
  Lock,
} from 'lucide-react';
import { liveApi, type MonitoringComputerRow } from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

export function MonitoringPage() {
  const { adminUser } = useLiveStore();
  const isSuper = adminUser?.role === 'SUPER_ADMIN';
  const canMonitor = isSuper || Boolean(adminUser?.permissions?.includes('classroom.screen_monitoring'));

  const [computers, setComputers] = useState<MonitoringComputerRow[]>([]);
  const [frameTick, setFrameTick] = useState(() => Date.now());
  const [zoomTick, setZoomTick] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [onlyOnline, setOnlyOnline] = useState(false);
  const [selectedPc, setSelectedPc] = useState<MonitoringComputerRow | null>(null);
  const [paused, setPaused] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const res = await liveApi.monitoringComputers();
      setComputers(res.computers);
      setFrameTick(Date.now());
      setError(null);
      setSelectedPc((prev) => (prev ? res.computers.find((c) => c.id === prev.id) ?? prev : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load monitoring feed.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canMonitor || paused) return;
    void loadList();
    const timer = setInterval(() => {
      void loadList();
    }, 2500);
    return () => clearInterval(timer);
  }, [canMonitor, paused, loadList]);

  useEffect(() => {
    if (!selectedPc || paused) return;
    const zTimer = setInterval(() => setZoomTick(Date.now()), 500);
    return () => clearInterval(zTimer);
  }, [selectedPc, paused]);

  if (!canMonitor) {
    return (
      <div className="max-w-xl mx-auto mt-16">
        <Card className="p-8 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2f2] text-[#dc2626] dark:bg-[#ff453a]/15 dark:text-[#ff6961]">
            <Lock className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-semibold">Screen Monitoring Restricted</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Ask a Super Admin to enable the <strong>Screen Monitoring</strong> permission for your account.
          </p>
        </Card>
      </div>
    );
  }

  const filtered = computers.filter((pc) => {
    if (onlyOnline && pc.onlineStatus !== 'online') return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      pc.hostname.toLowerCase().includes(q) ||
      pc.ipAddress.toLowerCase().includes(q) ||
      (pc.windowTitle || '').toLowerCase().includes(q) ||
      (pc.groupId || '').toLowerCase().includes(q)
    );
  });

  const onlineCount = computers.filter((c) => c.onlineStatus === 'online').length;
  const activeFramesCount = computers.filter((c) => c.isFresh).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight flex items-center gap-2.5">
            <Eye className="h-6 w-6 text-[var(--accent)]" />
            Classroom Screen Monitoring
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Encrypted school LAN view · Thumbnails update every 2.5s · Click any computer for HD view.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={paused ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? 'Resume Feed' : 'Pause Feed'}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void loadList()}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Transparent policy notice + KPI bar */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Enrolled PCs</div>
            <div className="text-2xl font-semibold tabular-nums mt-0.5">{computers.length}</div>
          </div>
          <Monitor className="h-5 w-5 text-[var(--accent)]" />
        </Card>
        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Online Now</div>
            <div className="text-2xl font-semibold text-[#16a34a] tabular-nums mt-0.5">{onlineCount}</div>
          </div>
          <Wifi className="h-5 w-5 text-[#16a34a]" />
        </Card>
        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Live Feeds</div>
            <div className="text-2xl font-semibold text-[#0071e3] tabular-nums mt-0.5">{activeFramesCount}</div>
          </div>
          <Eye className="h-5 w-5 text-[#0071e3]" />
        </Card>
        <Card className="p-4 flex items-center gap-2.5 bg-[#f0fdf4]/70 dark:bg-[#16a34a]/10 border-[#bbf7d0] dark:border-[#16a34a]/30">
          <ShieldCheck className="h-5 w-5 shrink-0 text-[#16a34a]" />
          <div className="text-[11px] leading-snug text-[#166534] dark:text-[#86efac]">
            <strong>Transparent & Audited:</strong> Visible tray notice on student PCs. RAM-only frames, zero recording, LAN HTTPS only.
          </div>
        </Card>
      </div>

      {/* Filters */}
      <Card className="p-3 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search computer name, IP address, or active window..."
            className="pl-9"
          />
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] cursor-pointer select-none px-2">
          <input
            type="checkbox"
            checked={onlyOnline}
            onChange={(e) => setOnlyOnline(e.target.checked)}
            className="rounded border-[var(--border)] accent-[var(--accent)]"
          />
          Online only
        </label>
      </Card>

      {error && (
        <Card className="p-4 border-[#fca5a5] bg-[#fef2f2] text-[#991b1b] text-xs font-medium">
          {error}
        </Card>
      )}

      {/* 36-PC Grid */}
      {loading && computers.length === 0 ? (
        <Card className="p-10 text-center text-sm text-[var(--text-muted)]">Loading enrolled student computers...</Card>
      ) : filtered.length === 0 ? (
        <Card className="p-12 text-center space-y-2">
          <Monitor className="h-8 w-8 mx-auto text-[var(--text-muted)]" />
          <div className="text-sm font-medium">No student computers match your filter</div>
          <p className="text-xs text-[var(--text-muted)]">
            Enrolled Windows 10 / 11 computers running SMBM Lab Client v1.3.0 will appear here automatically.
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6 gap-3.5">
          {filtered.map((pc) => {
            const isOnline = pc.onlineStatus === 'online';
            return (
              <div
                key={pc.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedPc(pc)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedPc(pc);
                  }
                }}
                className="outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-[18px]"
              >
                <Card className="overflow-hidden cursor-pointer group hover:border-[var(--accent)] transition-all flex flex-col h-full">
                <div className="relative aspect-video bg-[#111827] flex items-center justify-center overflow-hidden">
                  {isOnline && pc.hasFrame ? (
                    <img
                      src={liveApi.monitoringFrameUrl(pc.id, false, frameTick)}
                      alt={pc.hostname}
                      className="h-full w-full object-cover"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1.5 text-slate-400">
                      {isOnline ? <Monitor className="h-6 w-6 opacity-60" /> : <WifiOff className="h-6 w-6 opacity-50" />}
                      <span className="text-[10px]">
                        {isOnline ? 'Waiting for tray frame…' : 'Offline'}
                      </span>
                    </div>
                  )}

                  <div className="absolute top-2 left-2">
                    <Badge tone={isOnline ? (pc.isFresh ? 'online' : 'warning') : 'offline'}>
                      {isOnline ? (pc.isFresh ? 'LIVE' : 'IDLE') : 'OFFLINE'}
                    </Badge>
                  </div>

                  <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity rounded-lg bg-black/65 p-1 text-white">
                    <Maximize2 className="h-3.5 w-3.5" />
                  </div>
                </div>

                <div className="p-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold truncate">{pc.hostname}</span>
                    <span className="text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">{pc.ipAddress}</span>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] truncate" title={pc.windowTitle || 'No active window reported'}>
                    {pc.windowTitle || (isOnline ? 'Desktop / Standby' : 'Disconnected')}
                  </div>
                </div>
                </Card>
              </div>
            );
          })}
        </div>
      )}

      {/* Click-to-Zoom HD Modal */}
      <AnimatePresence>
        {selectedPc && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
            onClick={() => setSelectedPc(null)}
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-5xl rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden flex flex-col"
            >
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--border)]">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold truncate">{selectedPc.hostname}</h2>
                    <Badge tone={selectedPc.onlineStatus === 'online' ? 'online' : 'offline'}>
                      {selectedPc.onlineStatus === 'online' ? 'HD Live View (~2 FPS)' : 'Offline'}
                    </Badge>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] truncate mt-0.5">
                    {selectedPc.ipAddress} · {selectedPc.windowsVersion} · Window: {selectedPc.windowTitle || '—'}
                  </p>
                </div>
                <Button variant="ghost" size="icon" onClick={() => setSelectedPc(null)} aria-label="Close HD view">
                  <X className="h-4 w-4" />
                </Button>
              </div>

              <div className="relative bg-[#0b1020] aspect-video flex items-center justify-center">
                {selectedPc.onlineStatus === 'online' && selectedPc.hasFrame ? (
                  <img
                    src={liveApi.monitoringFrameUrl(selectedPc.id, true, zoomTick)}
                    alt={`${selectedPc.hostname} HD live view`}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="text-center text-slate-300 space-y-2 p-6">
                    <Monitor className="h-10 w-10 mx-auto opacity-60" />
                    <div className="text-sm font-medium">
                      {selectedPc.onlineStatus === 'online'
                        ? 'Requesting HD screen frame from SMBM Lab Tray...'
                        : 'This computer is currently offline.'}
                    </div>
                  </div>
                )}
              </div>

              <div className="px-5 py-2.5 bg-[var(--card-elevated)] border-t border-[var(--border)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>View-only · No remote control · Zoom viewing is recorded in Security Audit Logs.</span>
                <span className="tabular-nums">
                  {selectedPc.lastFrameAtIso ? `Last frame: ${new Date(selectedPc.lastFrameAtIso).toLocaleTimeString()}` : 'No frame yet'}
                </span>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
