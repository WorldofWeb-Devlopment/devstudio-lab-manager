import React, { useEffect, useState } from 'react';
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Monitor,
  Users,
  ShieldCheck,
  History,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Moon,
  FlaskConical,
  Lock,
  Radio,
  WifiOff,
  LogOut,
  UserCog,
  ArrowLeftRight,
  DownloadCloud,
  Eye,
  PackagePlus,
  Sliders,
  FolderUp,
} from 'lucide-react';
import { APP_VERSION, ROLE_DEFINITIONS, type RoleKey } from '@shared/index';
import { useLabStore } from '@/store/useLabStore';
import { useLiveStore } from '@/store/useLiveStore';
import { cn } from '@/lib/utils';
import { LoginPage } from '@/pages/LoginPage';
import { Badge, BulkResultModal, Button, Select } from '@/components/ui/primitives';
import { SchoolLogo } from '@/components/ui/SchoolLogo';

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeKey?: 'enrollment' | 'requests';
}

const SUPER_ONLY_CORE_NAV_ITEMS: NavItem[] = [
  { to: '/permissions', label: 'Permissions', icon: ShieldCheck, badgeKey: 'requests' },
  { to: '/history', label: 'History', icon: History },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const LAB_ADMIN_NAV_ITEMS: NavItem[] = [
  { to: '/computers', label: 'Computers', icon: Monitor, badgeKey: 'enrollment' },
  { to: '/students', label: 'Students', icon: Users },
];

const SUPER_ADMIN_NAV_ITEMS: NavItem[] = [
  { to: '/deployments', label: 'Software Deployment', icon: PackagePlus },
  { to: '/admin-management', label: 'Admin Management', icon: UserCog },
  { to: '/server-migration', label: 'Server Management', icon: ArrowLeftRight },
  { to: '/updates', label: 'Software Updates', icon: DownloadCloud },
];

export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    theme,
    toggleTheme,
    sidebarCollapsed,
    setSidebarCollapsed,
    adminName,
    currentRole,
    setCurrentRole,
    enrollmentRequests: demoEnrollRequests,
    accessRequests: demoAccessRequests,
    settings,
    lastBulkResult,
    clearBulkResult,
    tickTelemetry,
  } = useLabStore();

  const {
    appMode,
    setAppMode,
    serverStatus,
    health,
    adminUser,
    authChecked,
    migrationRequired,
    pendingRecoveryCodes,
    requests: liveRequests,
    checkServerHealth,
    refreshLiveData,
    logoutAdmin,
  } = useLiveStore();

  const [clock, setClock] = useState(() => new Date());

  const isLive = appMode === 'live';
  const isSuper = isLive && adminUser?.role === 'SUPER_ADMIN';
  const isLabAdmin = isLive && Boolean(adminUser) && adminUser?.role !== 'SUPER_ADMIN';
  const labCanMonitor = isLabAdmin && Boolean(adminUser?.permissions?.includes('classroom.screen_monitoring'));
  const labCanControl = isLabAdmin && [
    'classroom.screen_lock',
    'classroom.power_control',
    'classroom.internet_restrict',
    'classroom.usb_restrict',
    'classroom.app_restrict',
    'classroom.website_restrict',
  ].some((p) => adminUser?.permissions?.includes(p));
  const labCanFiles = isLabAdmin && [
    'classroom.file_share',
    'classroom.collect_work',
  ].some((p) => adminUser?.permissions?.includes(p));
  const monitoringNavItem: NavItem = { to: '/monitoring', label: 'Screen Monitoring', icon: Eye };
  const controlsNavItem: NavItem = { to: '/controls', label: 'Classroom Controls', icon: Sliders };
  const filesNavItem: NavItem = { to: '/files', label: 'File Share', icon: FolderUp };
  const visibleCoreNav = isLabAdmin
    ? [
        ...LAB_ADMIN_NAV_ITEMS,
        ...(labCanMonitor ? [monitoringNavItem] : []),
        ...(labCanControl ? [controlsNavItem] : []),
        ...(labCanFiles ? [filesNavItem] : []),
      ]
    : [...LAB_ADMIN_NAV_ITEMS, monitoringNavItem, controlsNavItem, filesNavItem, ...SUPER_ONLY_CORE_NAV_ITEMS];
  const pendingEnrollCount = isLive
    ? liveRequests.filter((r) => r.status === 'pending').length
    : demoEnrollRequests.filter((r) => r.status === 'pending').length;
  const pendingReqCount = isLive ? 0 : demoAccessRequests.filter((r) => r.status === 'pending').length;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    const tClock = setInterval(() => setClock(new Date()), 1000);
    const tDemo = setInterval(() => {
      if (useLiveStore.getState().appMode === 'demo') tickTelemetry();
    }, 6000);
    return () => {
      clearInterval(tClock);
      clearInterval(tDemo);
    };
  }, [tickTelemetry]);

  // Real backend polling in Live Mode
  useEffect(() => {
    if (!isLive) return;
    void checkServerHealth();
    const tLive = setInterval(() => {
      void checkServerHealth();
      if (useLiveStore.getState().adminUser && !useLiveStore.getState().migrationRequired) {
        void refreshLiveData();
      }
    }, 5000);
    return () => clearInterval(tLive);
  }, [isLive, checkServerHealth, refreshLiveData]);

  // Show full-screen Apple-inspired Login Page in Live Mode when unauthenticated, migrating, or viewing one-time recovery codes
  const showLoginGate =
    isLive &&
    authChecked &&
    (!adminUser ||
      migrationRequired ||
      Boolean(pendingRecoveryCodes && pendingRecoveryCodes.length > 0) ||
      serverStatus === 'offline');

  // Keep the browser address bar clean: show /login when logged out, redirect away once authenticated
  useEffect(() => {
    if (showLoginGate && location.pathname !== '/login') {
      navigate('/login', { replace: true });
    } else if (!showLoginGate && location.pathname === '/login') {
      navigate('/computers', { replace: true });
    }
  }, [showLoginGate, location.pathname, navigate]);

  if (showLoginGate) {
    return <LoginPage />;
  }

  // Enforce direct URL restrictions for Lab Admin (only /computers and /students permitted, plus /monitoring or /controls if granted)
  const labAllowedPaths = ['/computers', '/students'];
  const effectiveLabAllowedPaths = [
    ...labAllowedPaths,
    ...(labCanMonitor ? ['/monitoring'] : []),
    ...(labCanControl ? ['/controls'] : []),
    ...(labCanFiles ? ['/files'] : []),
  ];
  if (isLabAdmin && !effectiveLabAllowedPaths.includes(location.pathname)) {
    return <Navigate to="/computers" replace />;
  }

  const roleMeta = ROLE_DEFINITIONS[currentRole];
  const displayName = isLive ? adminUser?.fullName ?? 'Not Signed In' : adminName;
  const displayRole = isLive
    ? adminUser?.role === 'SUPER_ADMIN'
      ? 'Super Admin'
      : 'Lab Admin'
    : roleMeta.label;

  const renderNavLink = (item: NavItem) => {
    const Icon = item.icon;
    let badgeCount = 0;
    if (item.badgeKey === 'enrollment') badgeCount = pendingEnrollCount;
    if (item.badgeKey === 'requests') badgeCount = pendingReqCount;

    return (
      <NavLink
        key={item.to}
        to={item.to}
        title={sidebarCollapsed ? item.label : undefined}
        className={({ isActive }) =>
          cn(
            'flex items-center gap-3 rounded-[12px] px-3 py-2.5 text-[13.5px] font-medium transition-all relative',
            sidebarCollapsed && 'justify-center px-0',
            isActive
              ? 'bg-[var(--accent-soft)] text-[var(--accent)] shadow-[inset_0_0_0_1px_rgba(0,113,227,0.16)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--card-elevated)] hover:text-[var(--text-primary)]',
          )
        }
      >
        <Icon className="h-[18px] w-[18px] shrink-0" />
        {!sidebarCollapsed && <span className="truncate flex-1">{item.label}</span>}
        {!sidebarCollapsed && badgeCount > 0 && (
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-semibold text-white tabular-nums">
            {badgeCount}
          </span>
        )}
        {sidebarCollapsed && badgeCount > 0 && (
          <span className="absolute top-2 right-2.5 h-2 w-2 rounded-full bg-[var(--accent)]" />
        )}
      </NavLink>
    );
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[var(--bg)] text-[var(--text-primary)]">
      {/* Apple-inspired frosted sidebar */}
      <aside
        className={cn(
          'flex flex-col shrink-0 border-r border-[var(--border)] bg-[var(--sidebar)] backdrop-blur-xl transition-[width] duration-200 ease-out h-full',
          sidebarCollapsed ? 'w-[72px]' : 'w-[244px]',
        )}
        aria-label="Primary Navigation"
      >
        <div className="flex h-16 items-center justify-between px-4 border-b border-[var(--border)] shrink-0">
          {!sidebarCollapsed && (
            <div className="flex items-center gap-2.5 min-w-0">
              <SchoolLogo size={34} />
              <div className="min-w-0 leading-tight">
                <div className="text-[13px] font-semibold tracking-tight truncate">{settings.projectName}</div>
                <div className="text-[10px] text-[var(--text-muted)] truncate">
                  {isLive ? displayRole : 'Demo Simulation'}
                </div>
              </div>
            </div>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="h-8 w-8 shrink-0 mx-auto"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </Button>
        </div>

        {/* Navigation Links — Lab Admin sees ONLY Computers & Students */}
        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {visibleCoreNav.map(renderNavLink)}

          {isSuper && (
            <div className="pt-4 mt-3 border-t border-[var(--border)] space-y-1">
              {!sidebarCollapsed && (
                <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  Super Admin
                </div>
              )}
              {SUPER_ADMIN_NAV_ITEMS.map(renderNavLink)}
            </div>
          )}
        </nav>

        {/* Bottom Sidebar Footer (keeps Profile & Logout for Lab Admin; hides technical info) */}
        <div className="border-t border-[var(--border)] p-3 space-y-2.5 shrink-0">
          {!sidebarCollapsed && !isLabAdmin && (
            <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[11px] space-y-1">
              <div className="flex items-center justify-between font-medium text-[var(--text-primary)]">
                <span className="flex items-center gap-1.5">
                  <Lock className="h-3 w-3 text-[#16a34a]" />
                  No AD / Win Server
                </span>
                <span className="text-[var(--text-muted)] tabular-nums">v{isLive && health?.version ? health.version : APP_VERSION}</span>
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">
                Argon2id · Passwords never stored.
              </div>
            </div>
          )}

          <div className={cn('flex items-center gap-2.5 px-1', sidebarCollapsed && 'justify-center')}>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#5e5ce6] to-[#0071e3] text-white text-xs font-semibold">
              {displayName
                .split(' ')
                .map((p) => p[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0 flex-1 leading-tight">
                <div className="truncate text-xs font-medium text-[var(--text-primary)]">{displayName}</div>
                <div className="truncate text-[10px] text-[var(--text-secondary)]">{displayRole}</div>
              </div>
            )}
            {!sidebarCollapsed && isLive && adminUser && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0"
                onClick={() => void logoutAdmin()}
                title="Sign out of Live Mode"
                aria-label="Sign out of Live Mode"
              >
                <LogOut className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col min-w-0 h-full overflow-hidden">
        <header className="flex h-16 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--sidebar)] backdrop-blur-xl px-6 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {!isLabAdmin && (
              <div className="inline-flex items-center rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setAppMode('live')}
                  className={cn(
                    'rounded-[8px] px-2.5 py-1 text-[11px] font-semibold transition-all cursor-pointer',
                    isLive
                      ? 'bg-[var(--card)] text-[var(--accent)] shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  Live Mode
                </button>
                <button
                  type="button"
                  onClick={() => setAppMode('demo')}
                  className={cn(
                    'rounded-[8px] px-2.5 py-1 text-[11px] font-semibold transition-all cursor-pointer',
                    !isLive
                      ? 'bg-[var(--card)] text-[#d97706] shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  Demo Mode
                </button>
              </div>
            )}

            {isLive ? (
              serverStatus === 'connected' ? (
                <Badge tone="online" className="font-medium">
                  <Radio className="h-3 w-3" />
                  {isLabAdmin ? 'Connected' : `Server Connected ${health?.tlsEnabled ? '· HTTPS' : '· HTTP'}`}
                </Badge>
              ) : serverStatus === 'checking' ? (
                <Badge tone="neutral">Checking…</Badge>
              ) : (
                <Badge tone="danger" className="font-medium">
                  <WifiOff className="h-3 w-3" />
                  {isLabAdmin ? 'Offline' : 'Server Offline'}
                </Badge>
              )
            ) : (
              <Badge tone="warning" className="font-medium">
                <FlaskConical className="h-3 w-3" />
                Simulated Data · Isolated from Live Mode
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden md:flex items-center gap-1.5 text-xs text-[var(--text-secondary)] tabular-nums">
              <span>{clock.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
              <span className="text-[var(--text-muted)]">·</span>
              <span className="text-[var(--text-primary)] font-medium">
                {clock.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>

            {!isLive && (
              <Select
                aria-label="Preview role"
                value={currentRole}
                onChange={(e) => setCurrentRole(e.target.value as RoleKey)}
                className="h-8 text-xs px-2.5 hidden sm:block"
              >
                <option value="SUPER_ADMIN">Super Admin</option>
                <option value="TEACHER">Teacher</option>
                <option value="LAB_ASSISTANT">Lab Assistant</option>
              </Select>
            )}

            <Button
              variant="secondary"
              size="icon"
              className="h-8 w-8 rounded-full"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-[1480px]">
            <AnimatePresence mode="wait">
              <motion.div
                key={`${appMode}-${location.pathname}`}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
              >
                <Outlet />
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>

      {!isLive && <BulkResultModal result={lastBulkResult} onClose={clearBulkResult} />}
    </div>
  );
}
