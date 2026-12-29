import { create } from 'zustand';
import {
  liveApi,
  setCsrfToken,
  type BulkReviewResult,
  type InstallerInfo,
  type LiveAdminUser,
  type LiveComputer,
  type LiveEnrollmentBatch,
  type LiveEnrollmentCode,
  type LiveEnrollmentRequest,
  type LiveHistoryLog,
  type LiveOverview,
  type LiveProvisioningJob,
  type LiveStudent,
  type PermissionDefinition,
  type ServerHealth,
} from '@/lib/liveApi';

export type AppMode = 'demo' | 'live';

const MODE_STORAGE_KEY = 'smbm_app_mode';

function readStoredMode(): AppMode {
  try {
    const val = window.localStorage.getItem(MODE_STORAGE_KEY);
    return val === 'demo' ? 'demo' : 'live';
  } catch {
    return 'live';
  }
}

interface LiveState {
  appMode: AppMode;
  serverStatus: 'checking' | 'connected' | 'offline';
  serverError: string | null;
  health: ServerHealth | null;
  installer: InstallerInfo;

  adminUser: LiveAdminUser | null;
  authChecked: boolean;
  migrationRequired: boolean;
  pendingRecoveryCodes: string[] | null;
  permissionCatalog: PermissionDefinition[];

  overview: LiveOverview | null;
  computers: LiveComputer[];
  students: LiveStudent[];
  preservedProfilesCount: number;
  provisioningJobs: LiveProvisioningJob[];
  codes: LiveEnrollmentCode[];
  batches: LiveEnrollmentBatch[];
  setupExeAvailable: boolean;
  requests: LiveEnrollmentRequest[];
  history: LiveHistoryLog[];
  lastRefreshedIso: string | null;
  studentsApiAvailable: boolean;

  hasPermission: (key: string) => boolean;
  clearPendingRecoveryCodes: () => void;
  setAppMode: (mode: AppMode) => void;
  checkServerHealth: () => Promise<void>;
  refreshLiveData: () => Promise<void>;
  setupAdmin: (payload: {
    username: string;
    fullName: string;
    email?: string;
    password: string;
    confirmPassword: string;
  }) => Promise<string[]>;
  loginAdmin: (payload: { username: string; password: string; totpCode?: string }) => Promise<void>;
  migrateSuperAdmin: (payload: {
    currentPassword: string;
    ownerToken: string;
    fullName: string;
    username: string;
    email?: string;
    newPassword: string;
    confirmPassword: string;
  }) => Promise<string[]>;
  logoutAdmin: () => Promise<void>;

  registerManualComputer: (payload: { hostname: string; ipAddress: string; groupId: string }) => Promise<LiveComputer>;
  revokeComputer: (id: string) => Promise<void>;
  deleteComputer: (
    id: string,
    unassignStudents?: boolean,
  ) => Promise<{ ok: boolean; hostname: string; unassignedStudentsCount: number }>;
  createEnrollmentCode: (payload: { label: string; ttlMinutes: number }) => Promise<{
    code: LiveEnrollmentCode;
    oneTimeCode: string;
  }>;
  revokeEnrollmentCode: (id: string) => Promise<void>;
  createEnrollmentBatch: (payload: { label: string; maxComputers: number; ttlMinutes: number }) => Promise<LiveEnrollmentBatch>;
  cancelEnrollmentBatch: (id: string) => Promise<void>;
  downloadBatchPackage: (id: string) => Promise<void>;
  approveRequest: (id: string, groupId?: string) => Promise<void>;
  rejectRequest: (id: string, notes?: string) => Promise<void>;
  bulkApproveRequests: (requestIds: string[], confirmReviewed: boolean, groupId?: string) => Promise<BulkReviewResult>;
  bulkRejectRequests: (requestIds: string[], confirmReviewed: boolean, notes?: string) => Promise<BulkReviewResult>;
  createLiveStudent: (payload: {
    admissionNumber: string;
    studentName: string;
    className: string;
    section: string;
    username: string;
    temporaryPassword: string;
    confirmPassword: string;
    assignedComputerId: string;
    mustChangePassword?: boolean;
  }) => Promise<LiveStudent>;
  provisionLiveStudentNow: (
    studentId: string,
    payload: {
      temporaryPassword: string;
      confirmPassword: string;
      confirmLiveProvision: boolean;
      mustChangePassword?: boolean;
    },
  ) => Promise<LiveProvisioningJob>;
  resetLiveStudentPassword: (
    studentId: string,
    payload: { temporaryPassword: string; confirmPassword: string; mustChangePassword?: boolean },
  ) => Promise<LiveProvisioningJob>;
  setLiveStudentStatus: (studentId: string, accountStatus: 'active' | 'disabled') => Promise<LiveProvisioningJob>;
  reassignLiveStudent: (
    studentId: string,
    payload: {
      targetComputerId: string;
      confirmPreserveOldProfile: boolean;
      disableOldAccount: boolean;
      temporaryPassword: string;
      confirmPassword: string;
      reason?: string;
    },
  ) => Promise<LiveProvisioningJob>;
  deleteLiveStudent: (
    studentId: string,
    payload: {
      confirmDelete: true;
      deleteCompletedJobs: boolean;
      reauthPassword?: string;
      reauthTotpCode?: string;
    },
  ) => Promise<{
    ok: boolean;
    studentId: string;
    admissionNumber: string;
    studentName: string;
    username: string;
    assignedHostname: string;
    deletedCompletedJobsCount: number;
    keptActiveJobsCount: number;
  }>;
  deleteProvisioningJob: (
    jobId: string,
    payload: { confirmDelete: true; reauthPassword?: string; reauthTotpCode?: string },
  ) => Promise<{ ok: boolean; jobId: string }>;
  bulkDeleteProvisioningJobs: (payload: {
    jobIds: string[];
    confirmDelete: true;
    reauthPassword?: string;
    reauthTotpCode?: string;
  }) => Promise<{ ok: boolean; deletedCount: number; skippedActiveCount: number; notFoundCount: number }>;
  clearCompletedProvisioningJobs: (payload: {
    confirmDelete: true;
    reauthPassword?: string;
    reauthTotpCode?: string;
  }) => Promise<{ ok: boolean; deletedCount: number; keptActiveCount: number }>;
  updateLiveSettings: (payload: {
    heartbeatIntervalSeconds?: number;
    heartbeatTimeoutSeconds?: number;
    enrollmentCodeTtlMinutes?: number;
    adminSessionTtlMinutes?: number;
    adminIdleTimeoutMinutes?: number;
    reauthPassword?: string;
  }) => Promise<void>;
}

const EMPTY_INSTALLER: InstallerInfo = {
  available: false,
  fileName: 'SMBM-Lab-Client.exe',
  sizeBytes: 0,
  sha256: null,
  updatedAtIso: null,
};

/**
 * Isolated Live Mode store using HttpOnly session cookies + CSRF header.
 * Zero raw session tokens stored in localStorage or sessionStorage!
 */
export const useLiveStore = create<LiveState>((set, get) => ({
  appMode: readStoredMode(),
  serverStatus: 'checking',
  serverError: null,
  health: null,
  installer: EMPTY_INSTALLER,

  adminUser: null,
  authChecked: false,
  migrationRequired: false,
  pendingRecoveryCodes: null,
  permissionCatalog: [],

  overview: null,
  computers: [],
  students: [],
  preservedProfilesCount: 0,
  provisioningJobs: [],
  codes: [],
  batches: [],
  setupExeAvailable: false,
  requests: [],
  history: [],
  lastRefreshedIso: null,
  studentsApiAvailable: true,

  hasPermission: (key) => {
    const user = get().adminUser;
    if (!user) return false;
    if (user.role === 'SUPER_ADMIN') return true;
    return Array.isArray(user.permissions) && user.permissions.includes(key);
  },

  clearPendingRecoveryCodes: () => set({ pendingRecoveryCodes: null }),

  setAppMode: (mode) => {
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
    set({ appMode: mode });
    if (mode === 'live') {
      void get().checkServerHealth();
      void get().refreshLiveData();
    }
  },

  checkServerHealth: async () => {
    try {
      const health = await liveApi.health();
      set({
        serverStatus: 'connected',
        serverError: null,
        health,
        migrationRequired: Boolean(health.migrationRequired),
        installer: health.clientInstaller ?? EMPTY_INSTALLER,
      });

      try {
        const me = await liveApi.me();
        if (me.csrfToken) setCsrfToken(me.csrfToken);
        set({
          adminUser: me.user,
          migrationRequired: Boolean(me.migrationRequired ?? health.migrationRequired),
          authChecked: true,
        });
      } catch {
        setCsrfToken(null);
        set({ adminUser: null, authChecked: true });
      }
    } catch (err) {
      set({
        serverStatus: 'offline',
        serverError: err instanceof Error ? err.message : 'Unable to connect to SMBM Lab Server.',
        health: null,
        installer: EMPTY_INSTALLER,
        authChecked: true,
      });
    }
  },

  refreshLiveData: async () => {
    const user = get().adminUser;
    if (!user) return;
    try {
      const safe = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
        try {
          return await fn();
        } catch (err) {
          const st = (err as Error & { status?: number }).status;
          if (st === 401) throw err;
          return fallback;
        }
      };

      const isSuper = user.role === 'SUPER_ADMIN';
      const [overview, compRes, codeRes, reqRes, histRes, catalogRes, meRes] = await Promise.all([
        safe(() => liveApi.overview(), get().overview),
        safe(() => liveApi.computers(), { computers: [] }),
        isSuper || user.permissions.includes('computers.add')
          ? safe(() => liveApi.codes(), { codes: [] })
          : Promise.resolve({ codes: [] }),
        isSuper || user.permissions.includes('computers.add') || user.permissions.includes('computers.bulk_enroll')
          ? safe(() => liveApi.requests(), { requests: [] })
          : Promise.resolve({ requests: [] }),
        isSuper
          ? safe(() => liveApi.history(), { logs: [] })
          : Promise.resolve({ logs: [] }),
        isSuper
          ? safe(() => liveApi.rbacCatalog(), { permissions: get().permissionCatalog, roles: [], myPermissions: user.permissions })
          : Promise.resolve({ permissions: [], roles: [], myPermissions: user.permissions }),
        isSuper
          ? Promise.resolve(null)
          : safe(() => liveApi.me(), null),
      ]);

      let students: LiveStudent[] = [];
      let preservedProfilesCount = 0;
      let provisioningJobs: LiveProvisioningJob[] = [];
      let batches: LiveEnrollmentBatch[] = [];
      let setupExeAvailable = false;
      let studentsApiAvailable = true;

      try {
        const [stuRes, jobRes] = await Promise.all([liveApi.students(), liveApi.provisioningJobs()]);
        students = stuRes.students;
        preservedProfilesCount = stuRes.preservedProfilesCount;
        provisioningJobs = jobRes.jobs;
      } catch (stuErr) {
        const st = (stuErr as Error & { status?: number }).status;
        if (st === 404) studentsApiAvailable = false;
        if (st === 401) throw stuErr;
      }

      try {
        const batchRes = await liveApi.batches();
        batches = batchRes.batches;
        setupExeAvailable = batchRes.setupExeAvailable;
      } catch (bErr) {
        const st = (bErr as Error & { status?: number }).status;
        if (st === 401) throw bErr;
      }

      set({
        serverStatus: 'connected',
        serverError: null,
        overview,
        installer: overview?.clientInstaller ?? get().installer,
        computers: compRes.computers,
        students,
        preservedProfilesCount,
        provisioningJobs,
        studentsApiAvailable,
        codes: codeRes.codes,
        batches,
        setupExeAvailable,
        requests: reqRes.requests,
        history: histRes.logs,
        permissionCatalog: isSuper ? catalogRes.permissions : [],
        adminUser: isSuper
          ? { ...user, permissions: catalogRes.myPermissions ?? user.permissions }
          : (meRes?.user ?? user),
        lastRefreshedIso: new Date().toISOString(),
      });
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 401) {
        setCsrfToken(null);
        set({
          adminUser: null,
          overview: null,
          computers: [],
          codes: [],
          batches: [],
          requests: [],
          history: [],
        });
      } else {
        set({
          serverStatus: 'offline',
          serverError: err instanceof Error ? err.message : 'Lost connection to server.',
        });
      }
    }
  },

  setupAdmin: async (payload) => {
    const res = await liveApi.setupAdmin(payload);
    if (res.csrfToken) setCsrfToken(res.csrfToken);
    set({
      adminUser: res.user,
      authChecked: true,
      migrationRequired: false,
      pendingRecoveryCodes: res.recoveryCodes ?? [],
    });
    await get().checkServerHealth();
    await get().refreshLiveData();
    return res.recoveryCodes ?? [];
  },

  loginAdmin: async (payload) => {
    const res = await liveApi.login(payload);
    if (res.csrfToken) setCsrfToken(res.csrfToken);
    set({
      appMode: 'live',
      adminUser: res.user,
      authChecked: true,
      migrationRequired: Boolean(res.migrationRequired),
    });
    await get().checkServerHealth();
    if (!res.migrationRequired) {
      await get().refreshLiveData();
    }
  },

  migrateSuperAdmin: async (payload) => {
    const res = await liveApi.migrateSuperAdmin(payload);
    if (res.csrfToken) setCsrfToken(res.csrfToken);
    set({
      adminUser: res.user,
      migrationRequired: false,
      pendingRecoveryCodes: res.recoveryCodes ?? [],
    });
    await get().checkServerHealth();
    await get().refreshLiveData();
    return res.recoveryCodes ?? [];
  },

  logoutAdmin: async () => {
    try {
      await liveApi.logout();
    } catch {
      // ignore network errors during logout
    }
    setCsrfToken(null);
    set({
      adminUser: null,
      pendingRecoveryCodes: null,
      overview: null,
      computers: [],
      students: [],
      codes: [],
      batches: [],
      requests: [],
      history: [],
    });
  },

  registerManualComputer: async (payload) => {
    const res = await liveApi.registerManualComputer(null, payload);
    await get().refreshLiveData();
    return res.computer;
  },

  revokeComputer: async (id) => {
    await liveApi.revokeComputer(null, id);
    await get().refreshLiveData();
  },

  deleteComputer: async (id, unassignStudents = false) => {
    const res = await liveApi.deleteComputer(null, id, unassignStudents);
    await get().refreshLiveData();
    return res;
  },

  createEnrollmentCode: async (payload) => {
    const res = await liveApi.createCode(null, payload);
    await get().refreshLiveData();
    return res;
  },

  revokeEnrollmentCode: async (id) => {
    await liveApi.revokeCode(null, id);
    await get().refreshLiveData();
  },

  createEnrollmentBatch: async (payload) => {
    const res = await liveApi.createBatch(null, payload);
    await get().refreshLiveData();
    return res.batch;
  },

  cancelEnrollmentBatch: async (id) => {
    await liveApi.cancelBatch(null, id);
    await get().refreshLiveData();
  },

  downloadBatchPackage: async (id) => {
    await liveApi.downloadBatchPackage(null, id);
  },

  approveRequest: async (id, groupId) => {
    await liveApi.approveRequest(null, id, groupId);
    await get().refreshLiveData();
  },

  rejectRequest: async (id, notes) => {
    await liveApi.rejectRequest(null, id, notes);
    await get().refreshLiveData();
  },

  bulkApproveRequests: async (requestIds, confirmReviewed, groupId) => {
    const res = await liveApi.bulkApproveRequests(null, { requestIds, confirmReviewed, groupId });
    await get().refreshLiveData();
    return res;
  },

  bulkRejectRequests: async (requestIds, confirmReviewed, notes) => {
    const res = await liveApi.bulkRejectRequests(null, { requestIds, confirmReviewed, notes });
    await get().refreshLiveData();
    return res;
  },

  createLiveStudent: async (payload) => {
    const res = await liveApi.createStudent(null, payload);
    await get().refreshLiveData();
    return res.student;
  },

  provisionLiveStudentNow: async (studentId, payload) => {
    const res = await liveApi.provisionNow(null, studentId, payload);
    await get().refreshLiveData();
    return res.job;
  },

  resetLiveStudentPassword: async (studentId, payload) => {
    const res = await liveApi.resetStudentPassword(null, studentId, payload);
    await get().refreshLiveData();
    return res.job;
  },

  setLiveStudentStatus: async (studentId, accountStatus) => {
    const res = await liveApi.setStudentStatus(null, studentId, accountStatus);
    await get().refreshLiveData();
    return res.job;
  },

  reassignLiveStudent: async (studentId, payload) => {
    const res = await liveApi.reassignStudent(null, studentId, payload);
    await get().refreshLiveData();
    return res.job;
  },

  deleteLiveStudent: async (studentId, payload) => {
    const res = await liveApi.deleteStudent(studentId, payload);
    await get().refreshLiveData();
    return res;
  },

  deleteProvisioningJob: async (jobId, payload) => {
    const res = await liveApi.deleteProvisioningJob(jobId, payload);
    await get().refreshLiveData();
    return res;
  },

  bulkDeleteProvisioningJobs: async (payload) => {
    const res = await liveApi.bulkDeleteProvisioningJobs(payload);
    await get().refreshLiveData();
    return res;
  },

  clearCompletedProvisioningJobs: async (payload) => {
    const res = await liveApi.clearCompletedProvisioningJobs(payload);
    await get().refreshLiveData();
    return res;
  },

  updateLiveSettings: async (payload) => {
    await liveApi.updateSettings(null, payload);
    await get().checkServerHealth();
    await get().refreshLiveData();
  },
}));
