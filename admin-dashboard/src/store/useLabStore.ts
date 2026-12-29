import { create } from 'zustand';
import {
  buildWindowsProfilePath,
  formatClassSection,
  isUsernameTakenOnComputer,
  normalizeClassLabel,
  validateSingleComputerAssignment,
  validateWindowsPassword,
  validateWindowsUsername,
  type AccessRequest,
  type ActivityLog,
  type BulkActionResult,
  type ClassroomMode,
  type ClassroomModeId,
  type Computer,
  type ComputerGroup,
  type EnrollmentRequest,
  type EnrollmentToken,
  type LabSettings,
  type NotificationItem,
  type PermissionKey,
  type PermissionState,
  type PolicyRecord,
  type PreservedProfileRecord,
  type RoleKey,
  type StudentAccount,
  type TransientCreateStudentInput,
  type TransientReassignComputerInput,
  type TransientResetPasswordInput,
  type WebsiteRule,
} from '@shared/index';
import {
  INITIAL_ACCESS_REQUESTS,
  INITIAL_ENROLLMENT_REQUESTS,
  INITIAL_ENROLLMENT_TOKENS,
  INITIAL_GROUPS,
  INITIAL_LOGS,
  INITIAL_MODES,
  INITIAL_NOTIFICATIONS,
  INITIAL_POLICIES,
  INITIAL_SETTINGS,
  INITIAL_WEBSITES,
  createInitialComputers,
  createInitialPreservedProfiles,
  createInitialStudents,
} from '@/data/mockData';

export type ThemeMode = 'dark' | 'light';

export interface ActionResult {
  ok: boolean;
  message: string;
  studentId?: string;
}

interface LabState {
  // Shell / UI
  theme: ThemeMode;
  sidebarCollapsed: boolean;
  currentRole: RoleKey;
  adminName: string;
  isSimulationMode: true;
  lastBulkResult: BulkActionResult | null;

  // Domain State (Simulated — never stores Windows passwords)
  settings: LabSettings;
  groups: ComputerGroup[];
  computers: Computer[];
  students: StudentAccount[];
  preservedProfiles: PreservedProfileRecord[];
  enrollmentTokens: EnrollmentToken[];
  enrollmentRequests: EnrollmentRequest[];
  modes: ClassroomMode[];
  activeModeId: ClassroomModeId;
  previousModeId: ClassroomModeId | null;
  policies: PolicyRecord[];
  accessRequests: AccessRequest[];
  websites: WebsiteRule[];
  logs: ActivityLog[];
  notifications: NotificationItem[];

  // UI Actions
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setCurrentRole: (role: RoleKey) => void;
  clearBulkResult: () => void;

  // Fixed Computer Assignment — Student Local Accounts (ZERO passwords persisted or logged!)
  createStudentAccount: (input: TransientCreateStudentInput) => ActionResult;
  bulkImportStudents: (inputs: TransientCreateStudentInput[], sourceFileName: string) => {
    imported: number;
    failed: number;
    summary: string;
  };
  resetStudentPassword: (input: TransientResetPasswordInput) => ActionResult;
  setStudentAccountStatus: (studentId: string, nextStatus: 'active' | 'disabled') => ActionResult;
  reassignStudentComputer: (input: TransientReassignComputerInput) => ActionResult;

  // Authenticated, Authorized Windows Client Enrollment (Simulated)
  createEnrollmentToken: (label: string, maxUses: number, ttlHours?: number) => {
    token: EnrollmentToken;
    oneTimeRawToken: string;
  };
  revokeEnrollmentToken: (tokenId: string) => void;
  simulateIncomingEnrollment: (hostname: string, osEdition?: string) => ActionResult;
  approveEnrollmentRequest: (requestId: string) => ActionResult;
  rejectEnrollmentRequest: (requestId: string, reason?: string) => ActionResult;
  revokeDeviceEnrollment: (computerId: string) => ActionResult;

  // Fleet controls
  lockComputers: (ids: string[], lock: boolean) => void;
  powerAction: (ids: string[], action: 'restart' | 'shutdown') => void;

  // Permissions & Classroom Modes
  activateMode: (modeId: ClassroomModeId) => void;
  rollbackMode: () => void;
  updatePolicy: (payload: {
    scope: 'classroom' | 'group' | 'computer';
    targetId: string;
    targetLabel: string;
    permissionKey: PermissionKey;
    requestedState: PermissionState;
    scheduleLabel?: string;
    durationMinutes?: number;
  }) => void;
  reviewAccessRequest: (
    requestId: string,
    decision: 'approved' | 'rejected',
    durationMinutes?: number,
    note?: string,
  ) => void;

  // Website Rules, Settings & Demo Helpers
  addWebsiteRule: (rule: Omit<WebsiteRule, 'id'>) => void;
  updateWebsiteAction: (id: string, action: WebsiteRule['action']) => void;
  deleteWebsiteRule: (id: string) => void;
  markAllNotificationsRead: () => void;
  updateSettings: (patch: Partial<Pick<LabSettings, 'serverAddress' | 'tlsEnabled' | 'requireEnrollmentApproval' | 'enrollmentTokenTtlHours' | 'targetStudentCapacity' | 'sessionTimeoutMinutes' | 'veyon'>>) => void;
  tickTelemetry: () => void;
  resetDemoData: () => void;
}

const uid = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;

function fakeFingerprint(): string {
  const seg = () => Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0').toUpperCase();
  return `${seg()}:${seg()}:${seg()}:${seg()}`;
}

const initialComputers = createInitialComputers();
const initialStudents = createInitialStudents();
const initialPreserved = createInitialPreservedProfiles();

export const useLabStore = create<LabState>((set, get) => ({
  theme: 'light',
  sidebarCollapsed: false,
  currentRole: 'SUPER_ADMIN',
  adminName: 'Ramesh Kumar',
  isSimulationMode: true,
  lastBulkResult: null,

  settings: INITIAL_SETTINGS,
  groups: INITIAL_GROUPS,
  computers: initialComputers,
  students: initialStudents,
  preservedProfiles: initialPreserved,
  enrollmentTokens: INITIAL_ENROLLMENT_TOKENS,
  enrollmentRequests: INITIAL_ENROLLMENT_REQUESTS,
  modes: INITIAL_MODES,
  activeModeId: 'ai-lab',
  previousModeId: null,
  policies: INITIAL_POLICIES,
  accessRequests: INITIAL_ACCESS_REQUESTS,
  websites: INITIAL_WEBSITES,
  logs: INITIAL_LOGS,
  notifications: INITIAL_NOTIFICATIONS,

  setTheme: (theme) => set({ theme }),
  toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
  setCurrentRole: (role) => set({ currentRole: role }),
  clearBulkResult: () => set({ lastBulkResult: null }),

  createStudentAccount: (input) => {
    const state = get();
    const adm = input.admissionNumber.trim();
    const name = input.studentName.trim();
    const cls = normalizeClassLabel(input.className);
    const sec = input.section.trim().toUpperCase();
    const username = input.username.trim();

    // 1. Validate required fields
    if (!adm) return { ok: false, message: 'Admission Number is required.' };
    if (!name) return { ok: false, message: 'Student Name is required.' };
    if (!cls) return { ok: false, message: 'Class is required.' };
    if (!sec) return { ok: false, message: 'Section is required.' };

    // 2. Enforce unique admission number
    if (state.students.some((s) => s.admissionNumber.toLowerCase() === adm.toLowerCase())) {
      return { ok: false, message: `Admission Number "${adm}" is already registered.` };
    }

    // 3. Enforce Fixed Computer Assignment (strictly ONE enrolled computer; rejects "All Computers")
    const pcCheck = validateSingleComputerAssignment(input.assignedComputerId, state.computers);
    if (!pcCheck.valid || !pcCheck.computer) {
      return { ok: false, message: pcCheck.error ?? 'Select a single enrolled computer.' };
    }
    const targetPc = state.computers.find((c) => c.id === pcCheck.computer!.id)!;

    // 4. Validate Windows local username + uniqueness on target computer
    const userCheck = validateWindowsUsername(username);
    if (!userCheck.valid) return { ok: false, message: userCheck.error ?? 'Invalid username.' };
    if (isUsernameTakenOnComputer(username, targetPc.id, state.students)) {
      return { ok: false, message: `Username "${username}" already exists on ${targetPc.hostname}.` };
    }

    // 5. Validate transient password (NEVER saved or logged!)
    const passCheck = validateWindowsPassword(input.password, username);
    if (!passCheck.valid) return { ok: false, message: passCheck.error ?? 'Invalid password.' };
    if (input.password !== input.confirmPassword) {
      return { ok: false, message: 'Password and Confirm Password do not match.' };
    }

    // Simulated dispatch to authenticated Windows Client agent
    const isOffline = targetPc.status === 'offline';
    const provisioningStatus: StudentAccount['provisioningStatus'] = isOffline ? 'offline_queued' : 'provisioned';
    const lastProvisioningMessage = isOffline
      ? `Queued for ${targetPc.hostname} (offline). Will provision standard local user on reconnect.`
      : `Simulated standard local user created on ${targetPc.hostname} (Windows native login ready).`;

    // Construct stored record WITHOUT any password field
    const nowIso = new Date().toISOString();
    const newStudent: StudentAccount = {
      id: uid('stu'),
      admissionNumber: adm,
      studentName: name,
      className: cls,
      section: sec,
      username,
      assignedComputerId: targetPc.id,
      accountType: 'standard_local',
      windowsNativeLogin: true,
      accountStatus: 'active',
      provisioningStatus,
      profilePath: buildWindowsProfilePath(username),
      mustChangePasswordAtNextLogon: Boolean(input.mustChangePasswordAtNextLogon),
      passwordNeverStored: true,
      lastProvisioningMessage,
      previousAssignments: [],
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const classLabel = formatClassSection(cls, sec);
    set((s) => ({
      students: [newStudent, ...s.students],
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'STUDENT_ACCOUNT_CREATED',
          category: 'student_account',
          summary: `Created standard local account "${username}" (${classLabel} · ${name}) on ${targetPc.hostname} (simulated; password never stored)`,
          outcome: isOffline ? 'partial' : 'success',
          timestampIso: nowIso,
          targetComputer: targetPc.hostname,
          targetUsername: username,
          admissionNumber: adm,
          metadata: {
            accountType: 'standard_local',
            windowsNativeLogin: true,
            passwordStored: false,
            credentialsRedacted: true,
            profilePath: newStudent.profilePath,
            provisioningStatus,
          },
        },
        ...s.logs,
      ],
    }));

    return { ok: true, message: lastProvisioningMessage, studentId: newStudent.id };
  },

  bulkImportStudents: (inputs, sourceFileName) => {
    const results: BulkActionResult['results'] = [];
    let imported = 0;
    let failed = 0;

    for (const input of inputs) {
      const res = get().createStudentAccount(input);
      if (res.ok) {
        imported += 1;
        results.push({
          computerId: input.assignedComputerId,
          hostname:
            get().computers.find((c) => c.id === input.assignedComputerId)?.hostname ?? input.assignedComputerId,
          status: 'success',
          message: `${input.admissionNumber} · ${input.studentName} (${input.username}) — password scrubbed`,
        });
      } else {
        failed += 1;
        results.push({
          computerId: input.assignedComputerId || uid('err'),
          hostname: input.assignedComputerId || 'Rejected',
          status: 'failed',
          message: `${input.admissionNumber || 'Row'}: ${res.message}`,
        });
      }
    }

    const summary = `Excel import "${sourceFileName}": ${imported} imported, ${failed} failed (passwords never stored).`;
    set((s) => ({
      lastBulkResult: {
        actionTitle: `Bulk Excel Student Import (${imported}/${inputs.length})`,
        timestampIso: new Date().toISOString(),
        isSimulated: true,
        results,
      },
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'BULK_STUDENT_IMPORT',
          category: 'bulk_import',
          summary,
          outcome: failed === 0 ? 'success' : imported > 0 ? 'partial' : 'failed',
          timestampIso: new Date().toISOString(),
          targetCount: imported,
          metadata: { sourceFileName, imported, failed, passwordsStored: false },
        },
        ...s.logs,
      ],
    }));

    return { imported, failed, summary };
  },

  resetStudentPassword: (input) => {
    const state = get();
    const student = state.students.find((s) => s.id === input.studentId);
    if (!student) return { ok: false, message: 'Student account not found.' };

    const passCheck = validateWindowsPassword(input.newPassword, student.username);
    if (!passCheck.valid) return { ok: false, message: passCheck.error ?? 'Invalid password.' };
    if (input.newPassword !== input.confirmPassword) {
      return { ok: false, message: 'New password and confirmation do not match.' };
    }

    const pc = state.computers.find((c) => c.id === student.assignedComputerId);
    if (!pc || pc.enrollmentStatus !== 'enrolled') {
      return { ok: false, message: 'Assigned computer is not currently enrolled/authorized.' };
    }

    const nowIso = new Date().toISOString();
    const isOffline = pc.status === 'offline';
    const msg = isOffline
      ? `Password reset queued for ${pc.hostname} (offline). Password not stored.`
      : `Simulated password reset completed on ${pc.hostname} (password never stored).`;

    set((s) => ({
      students: s.students.map((st) =>
        st.id === student.id
          ? {
              ...st,
              mustChangePasswordAtNextLogon: Boolean(input.mustChangePasswordAtNextLogon),
              lastPasswordResetAtIso: nowIso,
              provisioningStatus: isOffline ? 'offline_queued' : 'provisioned',
              lastProvisioningMessage: msg,
              updatedAtIso: nowIso,
            }
          : st,
      ),
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'PASSWORD_RESET',
          category: 'password_reset',
          summary: `Password reset dispatched for "${student.username}" (${student.studentName}) on ${pc.hostname} (simulated; password never stored)`,
          outcome: isOffline ? 'partial' : 'success',
          timestampIso: nowIso,
          targetComputer: pc.hostname,
          targetUsername: student.username,
          admissionNumber: student.admissionNumber,
          metadata: {
            passwordStored: false,
            credentialsRedacted: true,
            mustChangeAtNextLogon: Boolean(input.mustChangePasswordAtNextLogon),
          },
        },
        ...s.logs,
      ],
    }));

    return { ok: true, message: msg };
  },

  setStudentAccountStatus: (studentId, nextStatus) => {
    const state = get();
    const student = state.students.find((s) => s.id === studentId);
    if (!student) return { ok: false, message: 'Student account not found.' };
    const pc = state.computers.find((c) => c.id === student.assignedComputerId);
    const nowIso = new Date().toISOString();
    const host = pc?.hostname ?? student.assignedComputerId;
    const isOffline = pc?.status === 'offline';
    const verb = nextStatus === 'active' ? 'enabled' : 'disabled';

    set((s) => ({
      students: s.students.map((st) =>
        st.id === studentId
          ? {
              ...st,
              accountStatus: nextStatus,
              provisioningStatus: isOffline ? 'offline_queued' : 'provisioned',
              lastProvisioningMessage: isOffline
                ? `Account ${verb} queued for ${host} (offline). Student files preserved.`
                : `Local account ${verb} on ${host} (simulated). Student files preserved.`,
              updatedAtIso: nowIso,
            }
          : st,
      ),
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: nextStatus === 'active' ? 'ACCOUNT_ENABLED' : 'ACCOUNT_DISABLED',
          category: 'account_status',
          summary: `${nextStatus === 'active' ? 'Enabled' : 'Disabled'} local account "${student.username}" (${student.studentName}) on ${host} — files preserved`,
          outcome: isOffline ? 'partial' : 'success',
          timestampIso: nowIso,
          targetComputer: host,
          targetUsername: student.username,
          admissionNumber: student.admissionNumber,
          metadata: { newStatus: nextStatus, filesPreserved: true },
        },
        ...s.logs,
      ],
    }));

    return { ok: true, message: `Account ${verb} on ${host}. Student files remain intact.` };
  },

  reassignStudentComputer: (input) => {
    const state = get();
    const student = state.students.find((s) => s.id === input.studentId);
    if (!student) return { ok: false, message: 'Student account not found.' };

    if (!input.confirmPreserveOldProfile) {
      return {
        ok: false,
        message: 'Confirmation required: acknowledge that existing student files and old profile will be preserved.',
      };
    }

    const pcCheck = validateSingleComputerAssignment(input.targetComputerId, state.computers);
    if (!pcCheck.valid || !pcCheck.computer) {
      return { ok: false, message: pcCheck.error ?? 'Select a valid single target computer.' };
    }

    if (pcCheck.computer.id === student.assignedComputerId) {
      return { ok: false, message: 'Student is already assigned to this computer.' };
    }

    if (isUsernameTakenOnComputer(student.username, pcCheck.computer.id, state.students, student.id)) {
      return {
        ok: false,
        message: `Username "${student.username}" already exists on ${pcCheck.computer.hostname}.`,
      };
    }

    const passCheck = validateWindowsPassword(input.newPassword, student.username);
    if (!passCheck.valid) return { ok: false, message: passCheck.error ?? 'Valid transient password required for target PC.' };
    if (input.newPassword !== input.confirmPassword) {
      return { ok: false, message: 'Password and Confirm Password do not match.' };
    }

    const oldPc = state.computers.find((c) => c.id === student.assignedComputerId);
    const newPc = state.computers.find((c) => c.id === pcCheck.computer!.id)!;
    const nowIso = new Date().toISOString();

    // ALWAYS preserve the old Windows profile record — NEVER automatically delete!
    const preservedRecord: PreservedProfileRecord = {
      id: uid('pres'),
      studentId: student.id,
      admissionNumber: student.admissionNumber,
      studentName: student.studentName,
      className: student.className,
      section: student.section,
      username: student.username,
      computerId: student.assignedComputerId,
      hostname: oldPc?.hostname ?? student.assignedComputerId,
      profilePath: student.profilePath,
      preserved: true,
      accountDisabledOnOldPc: input.disableOldAccount,
      movedToComputerId: newPc.id,
      movedToHostname: newPc.hostname,
      movedAtIso: nowIso,
      reason: input.reason?.trim() || 'Administrative reassignment',
    };

    const isTargetOffline = newPc.status === 'offline';
    const msg = isTargetOffline
      ? `Reassigned to ${newPc.hostname} (offline queued). Old profile ${student.profilePath} preserved on ${preservedRecord.hostname}.`
      : `Reassigned to ${newPc.hostname}. Old profile ${student.profilePath} preserved on ${preservedRecord.hostname}.`;

    set((s) => ({
      preservedProfiles: [preservedRecord, ...s.preservedProfiles],
      students: s.students.map((st) =>
        st.id === student.id
          ? {
              ...st,
              assignedComputerId: newPc.id,
              accountStatus: 'active',
              provisioningStatus: isTargetOffline ? 'offline_queued' : 'provisioned',
              lastProvisioningMessage: msg,
              previousAssignments: [preservedRecord, ...st.previousAssignments],
              updatedAtIso: nowIso,
            }
          : st,
      ),
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'COMPUTER_REASSIGNED',
          category: 'computer_reassign',
          summary: `Reassigned ${student.studentName} (${student.admissionNumber}) from ${preservedRecord.hostname} to ${newPc.hostname}. Old profile preserved (not deleted); password never stored.`,
          outcome: isTargetOffline ? 'partial' : 'success',
          timestampIso: nowIso,
          targetComputer: newPc.hostname,
          targetUsername: student.username,
          admissionNumber: student.admissionNumber,
          metadata: {
            fromComputer: preservedRecord.hostname,
            toComputer: newPc.hostname,
            oldProfilePreserved: true,
            oldAccountDisabled: input.disableOldAccount,
            passwordStored: false,
            credentialsRedacted: true,
          },
        },
        ...s.logs,
      ],
    }));

    return { ok: true, message: msg };
  },

  createEnrollmentToken: (label, maxUses, ttlHours) => {
    const raw = `SMBM-ENR-${Math.random().toString(36).slice(2, 6).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const preview = `SMBM-ENR-••••-${raw.slice(-4)}`;
    const hours = ttlHours ?? get().settings.enrollmentTokenTtlHours;
    const token: EnrollmentToken = {
      id: uid('tok'),
      label: label.trim() || 'Client Enrollment Token',
      tokenPreview: preview,
      maxUses: Math.max(1, maxUses),
      usedCount: 0,
      expiresAtIso: new Date(Date.now() + hours * 3600_000).toISOString(),
      status: 'active',
      createdAtIso: new Date().toISOString(),
    };
    set((s) => ({
      enrollmentTokens: [token, ...s.enrollmentTokens],
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'ENROLLMENT_TOKEN_CREATED',
          category: 'enrollment',
          summary: `Issued one-time enrollment token "${token.label}" (${token.tokenPreview}, max ${token.maxUses} use(s))`,
          outcome: 'success',
          timestampIso: new Date().toISOString(),
          metadata: { tokenPreview: token.tokenPreview, rawTokenStored: false, maxUses: token.maxUses },
        },
        ...s.logs,
      ],
    }));
    return { token, oneTimeRawToken: raw };
  },

  revokeEnrollmentToken: (tokenId) =>
    set((s) => ({
      enrollmentTokens: s.enrollmentTokens.map((t) =>
        t.id === tokenId ? { ...t, status: 'revoked' as const } : t,
      ),
    })),

  simulateIncomingEnrollment: (hostname, osEdition = 'Windows 11 Pro') => {
    const state = get();
    const cleanHost = hostname.trim().toUpperCase();
    if (!cleanHost) return { ok: false, message: 'Hostname is required.' };
    if (
      state.computers.some((c) => c.hostname.toUpperCase() === cleanHost) ||
      state.enrollmentRequests.some((r) => r.hostname.toUpperCase() === cleanHost && r.status === 'pending')
    ) {
      return { ok: false, message: `Computer "${cleanHost}" already exists or is pending approval.` };
    }
    const activeToken = state.enrollmentTokens.find((t) => t.status === 'active' && t.usedCount < t.maxUses);
    if (!activeToken) {
      return { ok: false, message: 'No active enrollment token available. Generate one first.' };
    }
    const req: EnrollmentRequest = {
      id: uid('enr'),
      hostname: cleanHost,
      deviceUuid: `sim-dev-${Math.random().toString(36).slice(2, 10)}`,
      osEdition,
      osVersion: '24H2 (Build 26100)',
      clientVersion: state.settings.clientLatestVersion,
      ipAddress: `192.0.2.${130 + state.enrollmentRequests.length + 1}`,
      macAddress: `02:00:5E:10:00:${(32 + state.enrollmentRequests.length).toString(16).padStart(2, '0').toUpperCase()}`,
      publicKeyFingerprint: fakeFingerprint(),
      enrollmentTokenId: activeToken.id,
      status: 'pending',
      requestedAtIso: new Date().toISOString(),
      notes: 'Simulated authenticated client handshake awaiting admin authorization.',
    };
    set((s) => ({
      enrollmentRequests: [req, ...s.enrollmentRequests],
      enrollmentTokens: s.enrollmentTokens.map((t) =>
        t.id === activeToken.id ? { ...t, usedCount: t.usedCount + 1 } : t,
      ),
      logs: [
        {
          id: uid('log'),
          actorName: 'Enrollment Gateway',
          actorRole: 'LAB_ASSISTANT',
          action: 'ENROLLMENT_REQUESTED',
          category: 'enrollment',
          summary: `Authenticated enrollment request from ${cleanHost} (pending approval)`,
          outcome: 'partial',
          timestampIso: new Date().toISOString(),
          targetComputer: cleanHost,
          metadata: { fingerprint: req.publicKeyFingerprint, tokenId: activeToken.id },
        },
        ...s.logs,
      ],
    }));
    return { ok: true, message: `${cleanHost} submitted for admin approval.` };
  },

  approveEnrollmentRequest: (requestId) => {
    const state = get();
    const req = state.enrollmentRequests.find((r) => r.id === requestId);
    if (!req || req.status !== 'pending') return { ok: false, message: 'Enrollment request not pending.' };
    const idx = state.computers.length;
    const newPc: Computer = {
      id: req.hostname.toLowerCase().replace(/[^a-z0-9-]/g, ''),
      hostname: req.hostname,
      status: 'online',
      groupId: 'grp-row-d',
      seatingPosition: { row: Math.floor(idx / 8), col: idx % 8 },
      ipAddress: req.ipAddress,
      macAddress: req.macAddress,
      osEdition: req.osEdition,
      osVersion: req.osVersion,
      cpuModel: 'Intel Core i5-13500 (14C)',
      ramTotalGb: 16,
      diskTotalGb: 512,
      diskFreeGb: 240,
      clientVersion: req.clientVersion,
      cpuPercent: 18,
      ramPercent: 31,
      uptimeHours: 1,
      activeModeId: state.activeModeId,
      internetStatus: 'restricted',
      usbStatus: 'blocked',
      isLocked: false,
      isMonitored: false,
      isBroadcasting: false,
      policyStatus: 'applied',
      lastHeartbeatIso: new Date().toISOString(),
      enrollmentStatus: 'enrolled',
      deviceUuid: req.deviceUuid,
      publicKeyFingerprint: req.publicKeyFingerprint,
      authVerified: true,
      enrolledAtIso: new Date().toISOString(),
      isSimulated: true,
    };
    const nowIso = new Date().toISOString();
    set((s) => ({
      computers: [...s.computers, newPc],
      enrollmentRequests: s.enrollmentRequests.map((r) =>
        r.id === requestId ? { ...r, status: 'approved', reviewedAtIso: nowIso, reviewedBy: s.adminName } : r,
      ),
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'ENROLLMENT_APPROVED',
          category: 'enrollment',
          summary: `Authorized and enrolled ${newPc.hostname} (${req.publicKeyFingerprint})`,
          outcome: 'success',
          timestampIso: nowIso,
          targetComputer: newPc.hostname,
          metadata: { deviceUuid: req.deviceUuid, fingerprint: req.publicKeyFingerprint },
        },
        ...s.logs,
      ],
    }));
    return { ok: true, message: `${newPc.hostname} is now authenticated and enrolled.` };
  },

  rejectEnrollmentRequest: (requestId, reason) => {
    const state = get();
    const req = state.enrollmentRequests.find((r) => r.id === requestId);
    if (!req) return { ok: false, message: 'Request not found.' };
    const nowIso = new Date().toISOString();
    set((s) => ({
      enrollmentRequests: s.enrollmentRequests.map((r) =>
        r.id === requestId
          ? { ...r, status: 'rejected', reviewedAtIso: nowIso, reviewedBy: s.adminName, notes: reason || r.notes }
          : r,
      ),
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'ENROLLMENT_REJECTED',
          category: 'enrollment',
          summary: `Rejected enrollment request from ${req.hostname}`,
          outcome: 'success',
          timestampIso: nowIso,
          targetComputer: req.hostname,
        },
        ...s.logs,
      ],
    }));
    return { ok: true, message: `Enrollment request for ${req.hostname} rejected.` };
  },

  revokeDeviceEnrollment: (computerId) => {
    const state = get();
    const pc = state.computers.find((c) => c.id === computerId);
    if (!pc) return { ok: false, message: 'Computer not found.' };
    const nowIso = new Date().toISOString();
    set((s) => ({
      computers: s.computers.map((c) =>
        c.id === computerId ? { ...c, enrollmentStatus: 'revoked', authVerified: false } : c,
      ),
      logs: [
        {
          id: uid('log'),
          actorName: s.adminName,
          actorRole: s.currentRole,
          action: 'ENROLLMENT_REVOKED',
          category: 'enrollment',
          summary: `Revoked client authorization for ${pc.hostname} (existing local files preserved)`,
          outcome: 'success',
          timestampIso: nowIso,
          targetComputer: pc.hostname,
        },
        ...s.logs,
      ],
    }));
    return { ok: true, message: `Client authorization revoked for ${pc.hostname}.` };
  },

  lockComputers: (ids, lock) => {
    const state = get();
    const targetIds = ids.length ? ids : state.computers.map((c) => c.id);
    const results: BulkActionResult['results'] = [];

    const nextComputers = state.computers.map((c) => {
      if (!targetIds.includes(c.id)) return c;
      if (c.status === 'offline') {
        results.push({ computerId: c.id, hostname: c.hostname, status: 'failed', message: 'Offline (not queued)' });
        return c;
      }
      if (c.status === 'maintenance') {
        results.push({ computerId: c.id, hostname: c.hostname, status: 'skipped', message: 'Skipped — Maintenance' });
        return c;
      }
      results.push({
        computerId: c.id,
        hostname: c.hostname,
        status: 'success',
        message: lock ? 'Simulated lock confirmed' : 'Simulated unlock confirmed',
      });
      return {
        ...c,
        isLocked: lock,
        status: lock ? ('locked' as const) : c.cpuPercent > 85 ? ('warning' as const) : ('online' as const),
      };
    });

    set({
      computers: nextComputers,
      lastBulkResult: {
        actionTitle: lock ? 'Lock Screens (Simulated)' : 'Unlock Screens (Simulated)',
        timestampIso: new Date().toISOString(),
        isSimulated: true,
        results,
      },
      logs: [
        {
          id: uid('log'),
          actorName: state.adminName,
          actorRole: state.currentRole,
          action: lock ? 'LOCK_SCREENS' : 'UNLOCK_SCREENS',
          category: 'power',
          summary: `${lock ? 'Locked' : 'Unlocked'} ${results.filter((r) => r.status === 'success').length}/${targetIds.length} computers (simulated)`,
          outcome: 'success',
          timestampIso: new Date().toISOString(),
          targetCount: targetIds.length,
        },
        ...state.logs,
      ],
    });
  },

  powerAction: (ids, action) => {
    const state = get();
    const results: BulkActionResult['results'] = [];
    const verb = action === 'restart' ? 'Restart' : 'Shutdown';
    const nextComputers = state.computers.map((c) => {
      if (!ids.includes(c.id)) return c;
      if (c.status === 'offline') {
        results.push({ computerId: c.id, hostname: c.hostname, status: 'failed', message: 'Offline — unreachable' });
        return c;
      }
      results.push({ computerId: c.id, hostname: c.hostname, status: 'success', message: `${verb} simulated` });
      return action === 'shutdown'
        ? { ...c, status: 'offline' as const, cpuPercent: 0, ramPercent: 0, isLocked: false }
        : { ...c, isLocked: false, cpuPercent: 16, uptimeHours: 0, lastHeartbeatIso: new Date().toISOString() };
    });

    set({
      computers: nextComputers,
      lastBulkResult: {
        actionTitle: `${verb} Selected (Simulated)`,
        timestampIso: new Date().toISOString(),
        isSimulated: true,
        results,
      },
      logs: [
        {
          id: uid('log'),
          actorName: state.adminName,
          actorRole: state.currentRole,
          action: action === 'restart' ? 'POWER_RESTART' : 'POWER_SHUTDOWN',
          category: 'power',
          summary: `${verb} dispatched to ${ids.length} computer(s) (simulated)`,
          outcome: 'success',
          timestampIso: new Date().toISOString(),
          targetCount: ids.length,
        },
        ...state.logs,
      ],
    });
  },

  activateMode: (modeId) => {
    const state = get();
    const mode = state.modes.find((m) => m.id === modeId);
    if (!mode) return;
    const nextComputers = state.computers.map((c) => {
      if (c.status === 'offline') return c;
      const nextPolicyStatus: Computer['policyStatus'] =
        c.policyStatus === 'unsupported'
          ? 'unsupported'
          : c.clientVersion !== state.settings.clientLatestVersion
            ? 'failed'
            : 'applied';
      return {
        ...c,
        activeModeId: modeId,
        internetStatus: mode.permissions.internet,
        usbStatus: mode.permissions.usb_storage,
        policyStatus: nextPolicyStatus,
      };
    });
    set({
      previousModeId: state.activeModeId,
      activeModeId: modeId,
      computers: nextComputers,
      logs: [
        {
          id: uid('log'),
          actorName: state.adminName,
          actorRole: state.currentRole,
          action: 'MODE_ACTIVATED',
          category: 'mode',
          summary: `Activated "${mode.name}" across online enrolled computers (simulated)`,
          outcome: 'success',
          timestampIso: new Date().toISOString(),
          targetCount: state.computers.length,
        },
        ...state.logs,
      ],
    });
  },

  rollbackMode: () => {
    const prev = get().previousModeId;
    if (prev) get().activateMode(prev);
  },

  updatePolicy: (payload) =>
    set((s) => {
      const appliedStatus: PolicyRecord['appliedStatus'] =
        payload.permissionKey === 'applications'
          ? 'unsupported'
          : payload.scope === 'computer' &&
              s.computers.find((c) => c.id === payload.targetId)?.status === 'offline'
            ? 'pending'
            : payload.scope === 'computer' &&
                s.computers.find((c) => c.id === payload.targetId)?.clientVersion !== s.settings.clientLatestVersion
              ? 'failed'
              : 'requested';

      const newPolicy: PolicyRecord = {
        id: uid('pol'),
        scope: payload.scope,
        targetId: payload.targetId,
        targetLabel: payload.targetLabel,
        permissionKey: payload.permissionKey,
        requestedState: payload.requestedState,
        appliedStatus,
        scheduleLabel: payload.scheduleLabel,
        expiresAtIso: payload.durationMinutes
          ? new Date(Date.now() + payload.durationMinutes * 60_000).toISOString()
          : undefined,
        note:
          appliedStatus === 'unsupported'
            ? 'Full AppLocker GPO requires Windows 11 Education/Enterprise SKU (audit mode only).'
            : appliedStatus === 'pending'
              ? 'Target device offline; policy marked Pending.'
              : appliedStatus === 'failed'
                ? 'Target client version is outdated.'
                : 'Staged in Simulation Mode awaiting device ACK.',
        updatedAtIso: new Date().toISOString(),
      };

      const nextComputers = s.computers.map((c) => {
        const match =
          payload.scope === 'classroom' ||
          (payload.scope === 'group' && c.groupId === payload.targetId) ||
          (payload.scope === 'computer' && c.id === payload.targetId);
        if (!match) return c;
        if (payload.permissionKey === 'internet') return { ...c, internetStatus: payload.requestedState };
        if (payload.permissionKey === 'usb_storage') return { ...c, usbStatus: payload.requestedState };
        return c;
      });

      return {
        policies: [newPolicy, ...s.policies],
        computers: nextComputers,
        logs: [
          {
            id: uid('log'),
            actorName: s.adminName,
            actorRole: s.currentRole,
            action: 'POLICY_REQUESTED',
            category: 'policy',
            summary: `Requested ${payload.permissionKey}=${payload.requestedState} on ${payload.targetLabel} (${appliedStatus})`,
            outcome: appliedStatus === 'failed' ? 'failed' : appliedStatus === 'unsupported' ? 'partial' : 'success',
            timestampIso: new Date().toISOString(),
          },
          ...s.logs,
        ],
      };
    }),

  reviewAccessRequest: (requestId, decision, durationMinutes, note) =>
    set((s) => {
      const req = s.accessRequests.find((r) => r.id === requestId);
      if (!req) return {};
      const dur = decision === 'approved' ? durationMinutes ?? req.requestedDurationMinutes : undefined;
      return {
        accessRequests: s.accessRequests.map((r) =>
          r.id === requestId
            ? {
                ...r,
                status: decision,
                approvedDurationMinutes: dur,
                reviewedAtIso: new Date().toISOString(),
                expiresAtIso: dur ? new Date(Date.now() + dur * 60_000).toISOString() : undefined,
                reviewNote: note,
              }
            : r,
        ),
        logs: [
          {
            id: uid('log'),
            actorName: s.adminName,
            actorRole: s.currentRole,
            action: decision === 'approved' ? 'ACCESS_APPROVED' : 'ACCESS_REJECTED',
            category: 'access_request',
            summary: `${decision === 'approved' ? 'Approved' : 'Rejected'} ${req.resource} for ${req.computerName}`,
            outcome: 'success',
            timestampIso: new Date().toISOString(),
            targetComputer: req.computerName,
          },
          ...s.logs,
        ],
      };
    }),

  addWebsiteRule: (rule) => set((s) => ({ websites: [{ ...rule, id: uid('web') }, ...s.websites] })),
  updateWebsiteAction: (id, action) =>
    set((s) => ({ websites: s.websites.map((w) => (w.id === id ? { ...w, action } : w)) })),
  deleteWebsiteRule: (id) => set((s) => ({ websites: s.websites.filter((w) => w.id !== id) })),
  markAllNotificationsRead: () =>
    set((s) => ({ notifications: s.notifications.map((n) => ({ ...n, read: true })) })),
  updateSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),

  tickTelemetry: () =>
    set((s) => ({
      computers: s.computers.map((c) => {
        if (c.status === 'offline') return c;
        const deltaCpu = (Math.random() - 0.5) * 4;
        const deltaRam = (Math.random() - 0.5) * 2;
        return {
          ...c,
          cpuPercent:
            c.hostname === 'PC-11'
              ? Math.max(82, Math.min(96, Math.round(c.cpuPercent + deltaCpu)))
              : Math.max(6, Math.min(78, Math.round(c.cpuPercent + deltaCpu))),
          ramPercent: Math.max(18, Math.min(94, Math.round(c.ramPercent + deltaRam))),
          lastHeartbeatIso: new Date().toISOString(),
        };
      }),
    })),

  resetDemoData: () =>
    set({
      settings: INITIAL_SETTINGS,
      computers: createInitialComputers(),
      students: createInitialStudents(),
      preservedProfiles: createInitialPreservedProfiles(),
      enrollmentTokens: INITIAL_ENROLLMENT_TOKENS,
      enrollmentRequests: INITIAL_ENROLLMENT_REQUESTS,
      modes: INITIAL_MODES,
      activeModeId: 'ai-lab',
      previousModeId: null,
      policies: INITIAL_POLICIES,
      accessRequests: INITIAL_ACCESS_REQUESTS,
      websites: INITIAL_WEBSITES,
      logs: INITIAL_LOGS,
      notifications: INITIAL_NOTIFICATIONS,
      lastBulkResult: null,
    }),
}));
