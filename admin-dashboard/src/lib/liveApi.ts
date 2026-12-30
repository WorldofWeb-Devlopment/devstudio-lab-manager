export interface InstallerInfo {
  available: boolean;
  fileName: string;
  sizeBytes: number;
  sha256: string | null;
  updatedAtIso: string | null;
}

export interface LanAddressInfo {
  interfaceName: string;
  ip: string;
  netmask: string;
}

export interface ServerHealth {
  status: string;
  service: string;
  version?: string;
  clientVersion?: string;
  protocol: string;
  tlsEnabled: boolean;
  certFingerprintSha256: string | null;
  serverUrl: string;
  lanIp: string;
  lanAddresses: LanAddressInfo[];
  port: number;
  databaseEngine: string;
  setupRequired: boolean;
  migrationRequired?: boolean;
  heartbeatIntervalSeconds: number;
  heartbeatTimeoutSeconds: number;
  enrollmentCodeTtlMinutes: number;
  adminSessionTtlMinutes?: number;
  adminIdleTimeoutMinutes?: number;
  clientInstaller: InstallerInfo;
  timestampIso: string;
}

export interface LiveAdminUser {
  id: string;
  username: string;
  fullName: string;
  email?: string | null;
  role: 'SUPER_ADMIN' | 'LAB_ADMIN' | string;
  isActive?: boolean;
  isPrimarySuperAdmin?: boolean;
  totpEnabled?: boolean;
  lastLoginAtIso?: string | null;
  lastLoginIp?: string | null;
  passwordChangedAtIso?: string | null;
  assignedComputerId?: string | null;
  assignedComputerName?: string | null;
  assignedIpAddress?: string | null;
  assignedDeviceUuid?: string | null;
  restrictToAssignedComputer?: boolean;
  activeSessionCount?: number;
  permissions: string[];
  createdAtIso?: string;
  updatedAtIso?: string;
}

export interface AdminWorkstationOption {
  id: string;
  hostname: string;
  ipAddress: string;
  groupId: string;
  source: 'manual' | 'windows_client' | string;
  enrollmentStatus: 'manual' | 'enrolled' | 'revoked' | string;
  onlineStatus: 'online' | 'offline' | string;
  deviceUuid: string | null;
}

export interface PermissionDefinition {
  key: string;
  category: string;
  label: string;
  description: string;
  implemented: boolean;
  superAdminExclusive: boolean;
  defaultLabAdmin: boolean;
}

export interface ActiveSessionInfo {
  id: string;
  userId: string;
  username: string;
  fullName: string;
  role: string;
  deviceInfo: string;
  ipAddress: string;
  loginTimeIso: string;
  lastActivityIso: string;
  expiresAtIso: string;
  isCurrent: boolean;
}

export interface AuthAttemptInfo {
  id: string;
  username: string;
  ipAddress: string;
  success: boolean;
  reason: string | null;
  userAgent: string | null;
  timestampIso: string;
}

export interface SecurityAuditLog {
  id: string;
  actorUserId: string | null;
  actorName: string;
  actorRole: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  targetComputer: string | null;
  ipAddress: string | null;
  outcome: 'success' | 'partial' | 'failed';
  summary: string;
  metadata?: Record<string, unknown>;
  timestampIso: string;
}

export interface MigrationStatus {
  identity: {
    serverUuid: string;
    serverName: string;
    activeEpoch: number;
    migrationStatus: 'active' | 'standby' | string;
    lastBackupAtIso: string | null;
    createdAtIso: string;
    updatedAtIso: string;
  };
  server: {
    hostname: string;
    serverUrl: string;
    lanIp: string;
    port: number;
    tlsEnabled: boolean;
    certFingerprintSha256: string | null;
    dbPath: string;
  };
  counts: {
    admins: number;
    computers: number;
    enrolledClients: number;
    students: number;
    preservedProfiles: number;
    securityAuditLogs: number;
  };
  tlsPlan: string[];
  enrollmentPreservationPlan: string[];
  rollbackPlan: string[];
}

export interface BackupValidationResult {
  valid: boolean;
  integrityOk: boolean;
  tableCount: number;
  sqliteSha256: string;
  exportedAtIso: string;
  exportedBy: string;
  serverIdentity: { serverUuid: string; serverName: string; activeEpoch: number; nextEpoch: number };
  serverMetadata: { publicServerUrl: string; primaryLanIp: string; port: number; certFingerprintSha256: string | null };
  counts: { admins: number; computers: number; students: number; securityAuditLogs: number };
  includesPrivateKeys: boolean;
  warnings: string[];
}

export interface ClientCompatibilityReport {
  minimumAutoMigrationVersion: string;
  currentBundledClientVersion: string;
  automaticMigrationImplemented: boolean;
  totalEnrolled: number;
  compatibleCount: number;
  updateRequiredCount: number;
  offlineCount: number;
  honestNotice: string;
  devices: Array<{
    id: string;
    hostname: string;
    ipAddress: string;
    clientVersion: string;
    onlineStatus: string;
    lastConnectedAtIso: string | null;
    supportsAutomaticMigration: boolean;
    requirement: string;
  }>;
}

export interface ServerMgmtOverview {
  server: {
    computerName: string;
    currentIp: string;
    serverPort: number;
    serverUrl: string;
    serverStatus: 'active' | 'standby' | string;
    connectedComputers: number;
    registeredComputers: number;
    offlineComputers: number;
    totalStudents: number;
    lastSuccessfulBackup: string | null;
    lastBackupSizeBytes: number;
    dbSizeBytes: number;
    detectedLocalIps: Array<{ ip: string; interfaceName: string }>;
  };
  receiveMode: {
    enabled: boolean;
    codePreview: string | null;
    expiresAtIso: string | null;
  };
  clientCompatibility: ClientCompatibilityReport;
  advanced: {
    serverUuid: string;
    activeEpoch: number;
    certFingerprintSha256: string | null;
    certValidToIso: string | null;
    certDaysRemaining: number;
    certCoversCurrentIp: boolean;
    tlsEnabled: boolean;
    encryptionAlgorithm: string;
    dbEngine: string;
    dbFileName: string;
    softwareVersion: string;
    freeDiskBytes: number | null;
  };
}

export interface BackupRecord {
  id: string;
  fileName: string;
  backupType: 'database_only' | 'full_dr';
  sizeBytes: number;
  sqliteSha256: string;
  includesPrivateKeys: boolean;
  verified: boolean;
  fileExists: boolean;
  status: string;
  notes: string | null;
  createdBy: string;
  createdAtIso: string;
}

export interface BackupScheduleSettings {
  enabled: boolean;
  frequency: 'daily' | 'weekly' | 'monthly' | 'custom';
  time: string;
  dayOfWeek: number;
  dayOfMonth: number;
  customIntervalHours: number;
  retentionCount: number;
  destinationDir: string;
  effectiveDestinationDir: string;
  includePrivateKeys: boolean;
}

export interface TransferCategory {
  key: string;
  label: string;
  required: boolean;
}

export interface MigrationStepItem {
  key: string;
  label: string;
  status: 'completed' | 'partial' | 'failed' | 'pending';
  detail?: string;
  timestampIso?: string;
}

export interface MigrationSummaryData {
  result: 'successful' | 'failed';
  newServerUrl: string;
  previousServerUrl: string;
  transferredCounts: Record<string, number>;
  reconnectedComputers: number;
  offlineComputers: number;
  failedDevices: number;
  durationMs: number;
  clientUpdateNotice?: string;
}

export interface MigrationSessionRecord {
  id: string;
  direction: 'source' | 'destination';
  sourceServerUuid: string;
  sourceUrl: string;
  targetIp: string | null;
  targetPort: number | null;
  targetUrl: string | null;
  targetServerUuid: string | null;
  targetCertFingerprint: string | null;
  status: string;
  selectedCategories: string[];
  backupId: string | null;
  steps: MigrationStepItem[];
  summary: MigrationSummaryData | null;
  errorMessage: string | null;
  startedAtIso: string | null;
  completedAtIso: string | null;
  durationMs: number | null;
  createdBy: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface DestinationVerification {
  destinationHostname: string;
  destinationUrl: string;
  destinationVersion: string;
  versionCompatible: boolean;
  databaseCompatible: boolean;
  storageOk: boolean;
  freeStorageBytes: number | null;
  destinationApproved: boolean;
  approvedBy: string | null;
  certFingerprintSha256: string | null;
  existingCounts: Record<string, number>;
}

export interface RecoveryOverview {
  currentStatus: string;
  currentUrl: string;
  configHistory: Array<{
    id: string;
    previousIp: string;
    previousPort: number;
    previousUrl: string;
    newIp: string;
    newPort: number;
    newUrl: string;
    status: string;
    backupId: string | null;
    appliedBy: string;
    createdAtIso: string;
  }>;
  backups: BackupRecord[];
  migrations: MigrationSessionRecord[];
  disasterRecoveryGuide: string[];
}

export interface LiveComputer {
  id: string;
  hostname: string;
  ipAddress: string;
  groupId: string;
  source: 'manual' | 'windows_client';
  enrollmentStatus: 'manual' | 'enrolled' | 'revoked';
  deviceUuid: string | null;
  publicKeyFingerprint: string | null;
  windowsVersion: string | null;
  clientVersion: string | null;
  onlineStatus: 'online' | 'offline';
  lastConnectedAtIso: string | null;
  lastHeartbeatAtIso: string | null;
  enrolledAtIso: string | null;
  assignedStudentCount?: number;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface LiveEnrollmentCode {
  id: string;
  label: string;
  codePreview: string;
  expiresAtIso: string;
  usedAtIso: string | null;
  usedByRequestId: string | null;
  status: 'active' | 'used' | 'expired' | 'revoked';
  createdBy: string;
  createdAtIso: string;
}

export interface LiveEnrollmentRequest {
  id: string;
  hostname: string;
  ipAddress: string;
  windowsVersion: string;
  clientVersion: string;
  deviceUuid: string;
  publicKeyFingerprint: string | null;
  enrollmentCodeId: string | null;
  enrollmentBatchId?: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'revoked';
  requestedAtIso: string;
  reviewedAtIso: string | null;
  reviewedBy: string | null;
  notes: string | null;
}

export interface LiveEnrollmentBatch {
  id: string;
  label: string;
  tokenPreview: string;
  maxComputers: number;
  usedCount: number;
  expiresAtIso: string;
  status: 'active' | 'exhausted' | 'expired' | 'cancelled';
  packageAvailable: boolean;
  createdBy: string;
  createdAtIso: string;
  cancelledAtIso: string | null;
}

export interface BulkReviewResult {
  ok: boolean;
  approvedCount?: number;
  rejectedCount?: number;
  total: number;
  results: Array<{
    requestId: string;
    hostname?: string;
    computerId?: string;
    status: string;
    message: string;
  }>;
}

export interface LiveHistoryLog {
  id: string;
  actorName: string;
  actorRole: string;
  category: string;
  action: string;
  targetComputer: string | null;
  outcome: 'success' | 'partial' | 'failed';
  summary: string;
  metadata?: Record<string, unknown>;
  timestampIso: string;
}

export interface LivePreservedProfile {
  id: string;
  studentId: string;
  admissionNumber: string;
  studentName: string;
  className: string;
  section: string;
  username: string;
  computerId: string;
  hostname: string;
  profilePath: string;
  preserved: true;
  accountDisabledOnOldPc: boolean;
  movedToComputerId: string | null;
  movedToHostname: string | null;
  reason: string | null;
  movedAtIso: string;
}

export interface LiveProvisioningJob {
  id: string;
  studentId: string | null;
  computerId: string | null;
  hostname: string;
  action: 'create_standard_local_user' | 'reset_password' | 'enable_account' | 'disable_account';
  admissionNumber: string;
  studentName: string;
  username: string;
  mustChangePasswordAtNextLogon: boolean;
  status: 'pending' | 'claimed' | 'succeeded' | 'dry_run_succeeded' | 'failed' | 'expired' | 'cancelled';
  executionMode: 'dry_run' | 'live' | null;
  resultMessage: string | null;
  errorCode: string | null;
  passwordStored: false;
  expiresAtIso: string;
  createdBy: string;
  createdAtIso: string;
  claimedAtIso: string | null;
  completedAtIso: string | null;
}

export interface LiveStudent {
  id: string;
  admissionNumber: string;
  studentName: string;
  className: string;
  section: string;
  username: string;
  assignedComputerId: string | null;
  assignedHostname: string;
  lastAssignedHostname?: string | null;
  assignedOnlineStatus: 'online' | 'offline';
  accountType: 'standard_local';
  windowsNativeLogin: true;
  accountStatus: 'active' | 'disabled';
  provisioningStatus: 'pending' | 'queued' | 'offline_queued' | 'provisioned' | 'dry_run_verified' | 'failed' | 'unassigned';
  profilePath: string;
  mustChangePasswordAtNextLogon: boolean;
  passwordNeverStored: true;
  lastPasswordResetAtIso: string | null;
  lastResultMessage: string | null;
  lastResultAtIso: string | null;
  previousAssignments: LivePreservedProfile[];
  latestJob: LiveProvisioningJob | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface BundleBinaryInfo {
  available: boolean;
  fileName: string;
  description: string;
  sizeBytes: number;
  sha256: string | null;
  updatedAtIso: string | null;
}

export interface LiveOverview {
  counts: {
    totalComputers: number;
    onlineComputers: number;
    offlineComputers: number;
    enrolledClients: number;
    manualComputers: number;
    pendingRequests: number;
    activeCodes: number;
  };
  server: {
    serverUrl: string;
    lanIp: string;
    lanAddresses: LanAddressInfo[];
    port: number;
    tlsEnabled: boolean;
    certFingerprintSha256: string | null;
    databaseEngine: string;
    heartbeatIntervalSeconds: number;
    heartbeatTimeoutSeconds: number;
  } | null;
  clientInstaller: InstallerInfo | null;
}

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

let inMemoryCsrfToken: string | null = null;

export function setCsrfToken(token: string | null) {
  inMemoryCsrfToken = token;
}

function readCsrfCookie(): string | null {
  try {
    const match = document.cookie.match(/(?:^|;\s*)smbm_csrf=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

export type ApiError = Error & { status?: number; code?: string; totpRequired?: boolean };

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string | null } = {},
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  // Use HttpOnly session cookie + double-submit X-CSRF-Token header for browser auth
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = readCsrfCookie() || inMemoryCsrfToken;
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  const resp = await fetch(apiUrl(path), {
    method,
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await resp.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }
  if (!resp.ok) {
    const errMsg = typeof json.error === 'string' ? json.error : `HTTP ${resp.status}`;
    const err = new Error(errMsg) as ApiError;
    err.status = resp.status;
    if (typeof json.code === 'string') err.code = json.code;
    if (json.totpRequired === true) err.totpRequired = true;
    throw err;
  }
  return json as T;
}

export const liveApi = {
  health: () => request<ServerHealth>('/api/health'),
  installerStatus: () => request<InstallerInfo>('/api/client-installer/status'),
  setupAdmin: (body: { username: string; fullName: string; email?: string; password: string; confirmPassword: string }) =>
    request<{ csrfToken?: string; expiresAtIso: string; user: LiveAdminUser; recoveryCodes: string[] }>('/api/auth/setup', {
      method: 'POST',
      body,
    }),
  login: (body: { username: string; password: string; totpCode?: string }) =>
    request<{ csrfToken?: string; expiresAtIso: string; migrationRequired?: boolean; user: LiveAdminUser }>('/api/auth/login', {
      method: 'POST',
      body,
    }),
  migrateSuperAdmin: (body: {
    currentPassword: string;
    ownerToken: string;
    fullName: string;
    username: string;
    email?: string;
    newPassword: string;
    confirmPassword: string;
  }) =>
    request<{ csrfToken?: string; user: LiveAdminUser; recoveryCodes: string[] }>('/api/auth/migrate-super-admin', {
      method: 'POST',
      body,
    }),
  recoverAccount: (body: { username: string; recoveryCode: string; newPassword: string; confirmPassword: string }) =>
    request<{ ok: boolean; remainingRecoveryCodes: number; message: string }>('/api/auth/recover', {
      method: 'POST',
      body,
    }),
  reauth: (body: { password: string; totpCode?: string }) =>
    request<{ ok: boolean; reauthUntilIso: string }>('/api/auth/reauth', { method: 'POST', body }),
  changeOwnPassword: (body: { currentPassword: string; newPassword: string; confirmPassword: string }) =>
    request<{ ok: boolean; message: string }>('/api/auth/change-password', { method: 'POST', body }),
  recoveryCodesStatus: () =>
    request<{ total: number; remaining: number; codes: Array<{ preview: string; usedAtIso: string | null; createdAtIso: string }> }>(
      '/api/auth/recovery-codes/status',
    ),
  regenerateRecoveryCodes: (reauthPassword?: string, reauthTotpCode?: string) =>
    request<{ recoveryCodes: string[] }>('/api/auth/recovery-codes/regenerate', {
      method: 'POST',
      body: { reauthPassword, reauthTotpCode },
    }),
  totpSetup: (reauthPassword?: string, reauthTotpCode?: string) =>
    request<{ secretBase32: string; otpauthUri: string }>('/api/auth/totp/setup', {
      method: 'POST',
      body: { reauthPassword, reauthTotpCode },
    }),
  totpEnable: (totpCode: string) =>
    request<{ ok: boolean; totpEnabled: boolean }>('/api/auth/totp/enable', {
      method: 'POST',
      body: { totpCode },
    }),
  totpDisable: (reauthPassword?: string, reauthTotpCode?: string) =>
    request<{ ok: boolean; totpEnabled: boolean }>('/api/auth/totp/disable', {
      method: 'POST',
      body: { reauthPassword, reauthTotpCode },
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => request<{ user: LiveAdminUser; csrfToken?: string | null; migrationRequired?: boolean }>('/api/auth/me'),

  // RBAC & Admin Management
  rbacCatalog: () =>
    request<{ permissions: PermissionDefinition[]; roles: Array<{ id: string; name: string; label: string; description: string }>; myPermissions: string[] }>(
      '/api/rbac/catalog',
    ),
  adminUsers: () => request<{ users: LiveAdminUser[] }>('/api/admin/users'),
  adminWorkstations: () => request<{ workstations: AdminWorkstationOption[] }>('/api/admin/workstations'),
  createLabAdmin: (body: {
    username: string;
    fullName: string;
    email?: string;
    password: string;
    confirmPassword: string;
    permissions?: string[];
    assignedComputerId?: string | null;
    assignedComputerName?: string | null;
    assignedIpAddress?: string | null;
    restrictToAssignedComputer?: boolean;
    reauthPassword?: string;
  }) => request<{ user: LiveAdminUser }>('/api/admin/users', { method: 'POST', body }),
  updateAdminUser: (
    id: string,
    body: {
      fullName?: string;
      email?: string;
      assignedComputerId?: string | null;
      assignedComputerName?: string | null;
      assignedIpAddress?: string | null;
      restrictToAssignedComputer?: boolean;
      reauthPassword?: string;
      reauthTotpCode?: string;
    },
  ) =>
    request<{ user: LiveAdminUser; sessionsInvalidated?: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
    }),
  assignAdminWorkstation: (
    id: string,
    body: {
      assignedComputerId?: string | null;
      assignedComputerName?: string | null;
      assignedIpAddress?: string | null;
      restrictToAssignedComputer: boolean;
      reauthPassword?: string;
      reauthTotpCode?: string;
    },
  ) =>
    request<{ ok: boolean; user: LiveAdminUser; revokedSessionsCount: number }>(
      `/api/admin/users/${encodeURIComponent(id)}/assign-workstation`,
      { method: 'POST', body },
    ),
  deleteAdminUser: (id: string, reauthPassword?: string) =>
    request<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: { reauthPassword },
    }),
  setAdminUserStatus: (id: string, isActive: boolean, reauthPassword?: string) =>
    request<{ user: LiveAdminUser }>(`/api/admin/users/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: { isActive, reauthPassword },
    }),
  resetAdminPassword: (id: string, body: { newPassword: string; confirmPassword: string; reauthPassword?: string }) =>
    request<{ ok: boolean; message: string }>(`/api/admin/users/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
      body,
    }),
  updateAdminPermissions: (id: string, permissions: string[], reauthPassword?: string) =>
    request<{ user: LiveAdminUser }>(`/api/admin/users/${encodeURIComponent(id)}/permissions`, {
      method: 'PUT',
      body: { permissions, reauthPassword },
    }),
  adminLoginHistory: (id: string) =>
    request<{ attempts: AuthAttemptInfo[] }>(`/api/admin/users/${encodeURIComponent(id)}/login-history`),
  activeSessions: () => request<{ sessions: ActiveSessionInfo[] }>('/api/admin/sessions'),
  revokeSession: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/sessions/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  revokeAllSessions: (body: { includeCurrent?: boolean; userId?: string; reauthPassword?: string }) =>
    request<{ ok: boolean; revokedCount: number }>('/api/admin/sessions/revoke-all', { method: 'POST', body }),
  auditLogs: () => request<{ logs: SecurityAuditLog[] }>('/api/admin/audit-logs'),
  deleteUsageHistory: (reauthPassword?: string) =>
    request<{ ok: boolean; deletedCount: number }>('/api/history/usage', {
      method: 'DELETE',
      body: { confirmDelete: true, reauthPassword },
    }),

  // Server Migration & Encrypted Backups
  migrationStatus: () => request<MigrationStatus>('/api/migration/status'),
  setMaintenanceMode: (status: 'active' | 'standby', reauthPassword?: string) =>
    request<{ ok: boolean; migrationStatus: string }>('/api/migration/maintenance-mode', {
      method: 'POST',
      body: { status, reauthPassword },
    }),
  exportEncryptedBackup: async (body: { passphrase: string; includePrivateKeys: boolean; reauthPassword?: string }): Promise<string> => {
    const csrf = readCsrfCookie() || inMemoryCsrfToken;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (csrf) headers['X-CSRF-Token'] = csrf;
    const resp = await fetch(apiUrl('/api/migration/backup/export'), {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      let errMsg = `HTTP ${resp.status}`;
      try {
        const j = (await resp.json()) as { error?: string };
        if (j.error) errMsg = j.error;
      } catch {
        // ignore
      }
      throw new Error(errMsg);
    }
    const disp = resp.headers.get('Content-Disposition') || '';
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : `smbm-lab-backup.smbmbak`;
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return filename;
  },
  validateBackup: (body: { backupEnvelope: string; passphrase: string; reauthPassword?: string }) =>
    request<BackupValidationResult>('/api/migration/backup/validate', { method: 'POST', body }),
  stageBackupRestore: (body: { backupEnvelope: string; passphrase: string; confirmRestore: boolean; allowStageWhileActive?: boolean; reauthPassword?: string }) =>
    request<{ ok: boolean; stagedFile: string; sqliteSha256: string; instructions: string[] }>('/api/migration/backup/restore', {
      method: 'POST',
      body,
    }),

  // Simplified Server Management (Super Admin exclusive)
  serverMgmtOverview: () => request<ServerMgmtOverview>('/api/server-management/overview'),
  validateServerIp: (body: { newIp: string; port: number }) =>
    request<{ valid: boolean; belongsToPc: boolean; certCoversNewIp: boolean; detectedLocalIps: string[]; errors: string[]; warnings: string[] }>(
      '/api/server-management/ip/validate',
      { method: 'POST', body },
    ),
  testServerIp: (body: { newIp: string; port: number }) =>
    request<{ reachable: boolean; statusCode?: number; certCompatible: boolean; message: string }>(
      '/api/server-management/ip/test',
      { method: 'POST', body },
    ),
  applyServerIp: (body: { newIp: string; port: number; reauthPassword?: string; reauthTotpCode?: string; backupPassphrase?: string }) =>
    request<{ ok: boolean; previousUrl: string; newUrl: string; backupId: string | null; restartRequired: boolean; message: string }>(
      '/api/server-management/ip/apply',
      { method: 'POST', body },
    ),
  backupsList: () =>
    request<{ backups: BackupRecord[]; settings: BackupScheduleSettings; freeDiskBytes: number | null }>('/api/server-management/backups'),
  updateBackupSettings: (body: Partial<BackupScheduleSettings> & { reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean }>('/api/server-management/backups/settings', { method: 'PATCH', body }),
  createBackup: (body: { backupType: 'database_only' | 'full_dr'; passphrase: string; notes?: string; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ backup: BackupRecord }>('/api/server-management/backups/create', { method: 'POST', body }),
  downloadBackupFile: async (id: string, fileName: string): Promise<void> => {
    const resp = await fetch(apiUrl(`/api/server-management/backups/${encodeURIComponent(id)}/download`), {
      method: 'GET',
      credentials: 'include',
    });
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const j = (await resp.json()) as { error?: string };
        if (j.error) msg = j.error;
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },
  verifyBackupFile: (id: string, passphrase?: string) =>
    request<{ valid: boolean; decrypted: boolean; sqliteSha256?: string; counts?: Record<string, number>; message?: string }>(
      `/api/server-management/backups/${encodeURIComponent(id)}/verify`,
      { method: 'POST', body: { passphrase } },
    ),
  deleteBackupFile: (id: string, reauthPassword?: string) =>
    request<{ ok: boolean }>(`/api/server-management/backups/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: { reauthPassword },
    }),
  setReceiveMode: (body: { enable: boolean; ttlMinutes?: number; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ enabled: boolean; pairingCode?: string; expiresAtIso?: string }>(
      '/api/server-management/migration/receive-mode',
      { method: 'POST', body },
    ),
  migrationSessions: () =>
    request<{ sessions: MigrationSessionRecord[]; categories: TransferCategory[] }>('/api/server-management/migration/sessions'),
  verifyMigrationDestination: (body: { targetIp: string; targetPort: number; pairingCode: string; expectedCertFingerprint?: string; protocol?: 'https' | 'http' }) =>
    request<{ session: MigrationSessionRecord; verification: DestinationVerification }>(
      '/api/server-management/migration/verify-destination',
      { method: 'POST', body },
    ),
  prepareMigrationBackup: (body: { sessionId: string; selectedCategories: string[]; passphrase: string }) =>
    request<{ backup: BackupRecord; offlineComputersCount: number; readiness: { backupCreated: boolean; integrityVerified: boolean; destinationCompatible: boolean; offlineStudentComputers: number } }>(
      '/api/server-management/migration/prepare-backup',
      { method: 'POST', body },
    ),
  executeMigration: (body: { sessionId: string; passphrase: string; confirmTransfer: boolean; destinationApproved: boolean; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean; sessionId: string; steps: MigrationStepItem[]; summary: MigrationSummaryData; sessionsInvalidated: boolean }>(
      '/api/server-management/migration/execute',
      { method: 'POST', body },
    ),
  cancelMigration: (sessionId: string) =>
    request<{ ok: boolean }>('/api/server-management/migration/cancel', { method: 'POST', body: { sessionId } }),
  recoveryOverview: () =>
    request<RecoveryOverview>('/api/server-management/recovery'),
  restoreServerConfig: (configHistoryId?: string, reauthPassword?: string) =>
    request<{ ok: boolean; restoredUrl: string; restartRequired: boolean }>(
      '/api/server-management/recovery/restore-config',
      { method: 'POST', body: { configHistoryId, reauthPassword } },
    ),
  restoreRecoveryDatabase: (body: { backupId: string; passphrase: string; confirmRestore: boolean; reauthPassword?: string }) =>
    request<{ ok: boolean; stagedFile: string; rollbackFile: string; message: string }>(
      '/api/server-management/recovery/restore-database',
      { method: 'POST', body },
    ),
  reactivateServer: (confirmOtherServerOffline: boolean, reauthPassword?: string) =>
    request<{ ok: boolean; migrationStatus: string }>(
      '/api/server-management/recovery/reactivate',
      { method: 'POST', body: { confirmOtherServerOffline, reauthPassword } },
    ),
  rollbackMigration: (body: { sessionId?: string; confirmOtherServerOffline: boolean; reauthPassword?: string }) =>
    request<{ ok: boolean; sessionId: string; migrationStatus: string }>(
      '/api/server-management/recovery/rollback-migration',
      { method: 'POST', body },
    ),

  // Existing Computers, Enrollment, Bulk, Students, History, Settings
  overview: (_token?: string | null) => request<LiveOverview>('/api/live/overview'),
  computers: (_token?: string | null) => request<{ computers: LiveComputer[] }>('/api/computers'),
  registerManualComputer: (_token: string | null, body: { hostname: string; ipAddress: string; groupId: string }) =>
    request<{ computer: LiveComputer }>('/api/computers/manual', { method: 'POST', body }),
  revokeComputer: (_token: string | null, id: string) =>
    request<{ computer: LiveComputer }>(`/api/computers/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  deleteComputer: (_token: string | null, id: string, unassignStudents = false) =>
    request<{ ok: boolean; hostname: string; unassignedStudentsCount: number }>(
      `/api/computers/${encodeURIComponent(id)}${unassignStudents ? '?unassignStudents=true' : ''}`,
      { method: 'DELETE', body: { unassignStudents } },
    ),
  codes: (_token?: string | null) => request<{ codes: LiveEnrollmentCode[] }>('/api/enrollment/codes'),
  createCode: (_token: string | null, body: { label: string; ttlMinutes: number }) =>
    request<{ code: LiveEnrollmentCode; oneTimeCode: string }>('/api/enrollment/codes', { method: 'POST', body }),
  revokeCode: (_token: string | null, id: string) =>
    request<{ code: LiveEnrollmentCode }>(`/api/enrollment/codes/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  requests: (_token?: string | null) => request<{ requests: LiveEnrollmentRequest[] }>('/api/enrollment/requests'),
  approveRequest: (_token: string | null, id: string, groupId = 'Enrolled Lab') =>
    request<{ computer: LiveComputer }>(`/api/enrollment/requests/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: { groupId },
    }),
  rejectRequest: (_token: string | null, id: string, notes?: string) =>
    request<{ request: LiveEnrollmentRequest }>(`/api/enrollment/requests/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: { notes },
    }),
  batches: (_token?: string | null) =>
    request<{ batches: LiveEnrollmentBatch[]; setupExeAvailable: boolean }>('/api/enrollment/batches'),
  createBatch: (_token: string | null, body: { label: string; maxComputers: number; ttlMinutes: number }) =>
    request<{ batch: LiveEnrollmentBatch; packageUrl: string }>('/api/enrollment/batches', { method: 'POST', body }),
  cancelBatch: (_token: string | null, id: string) =>
    request<{ batch: LiveEnrollmentBatch }>(`/api/enrollment/batches/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  downloadBatchPackage: async (_token: string | null, id: string): Promise<void> => {
    const resp = await fetch(apiUrl(`/api/enrollment/batches/${encodeURIComponent(id)}/package`), {
      method: 'GET',
      credentials: 'include',
    });
    if (!resp.ok) {
      let errMsg = `HTTP ${resp.status}`;
      try {
        const j = (await resp.json()) as { error?: string };
        if (j.error) errMsg = j.error;
      } catch {
        // ignore
      }
      throw new Error(errMsg);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SMBM-Lab-Bulk-${id}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },
  bulkApproveRequests: (_token: string | null, body: { requestIds: string[]; confirmReviewed: boolean; groupId?: string }) =>
    request<BulkReviewResult>('/api/enrollment/requests/bulk-approve', { method: 'POST', body }),
  bulkRejectRequests: (_token: string | null, body: { requestIds: string[]; confirmReviewed: boolean; notes?: string }) =>
    request<BulkReviewResult>('/api/enrollment/requests/bulk-reject', { method: 'POST', body }),
  history: (_token?: string | null) => request<{ logs: LiveHistoryLog[] }>('/api/history'),
  bundle: () => request<{ binaries: BundleBinaryInfo[] }>('/api/client-installer/bundle'),
  students: (_token?: string | null) =>
    request<{ students: LiveStudent[]; preservedProfilesCount: number }>('/api/students'),
  createStudent: (
    _token: string | null,
    body: {
      admissionNumber: string;
      studentName: string;
      className: string;
      section: string;
      username: string;
      temporaryPassword: string;
      confirmPassword: string;
      assignedComputerId: string;
      mustChangePassword?: boolean;
    },
  ) => request<{ student: LiveStudent; job: LiveProvisioningJob }>('/api/students', { method: 'POST', body }),
  editStudent: (id: string, body: { admissionNumber?: string; studentName?: string; className?: string; section?: string }) =>
    request<{ student: LiveStudent }>(`/api/students/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  provisionNow: (
    _token: string | null,
    studentId: string,
    body: {
      temporaryPassword: string;
      confirmPassword: string;
      confirmLiveProvision: boolean;
      mustChangePassword?: boolean;
    },
  ) =>
    request<{ job: LiveProvisioningJob }>(`/api/students/${encodeURIComponent(studentId)}/provision-now`, {
      method: 'POST',
      body,
    }),
  resetStudentPassword: (
    _token: string | null,
    studentId: string,
    body: { temporaryPassword: string; confirmPassword: string; mustChangePassword?: boolean },
  ) =>
    request<{ job: LiveProvisioningJob }>(`/api/students/${encodeURIComponent(studentId)}/reset-password`, {
      method: 'POST',
      body,
    }),
  setStudentStatus: (_token: string | null, studentId: string, accountStatus: 'active' | 'disabled') =>
    request<{ job: LiveProvisioningJob }>(`/api/students/${encodeURIComponent(studentId)}/status`, {
      method: 'POST',
      body: { accountStatus },
    }),
  reassignStudent: (
    _token: string | null,
    studentId: string,
    body: {
      targetComputerId: string;
      confirmPreserveOldProfile: boolean;
      disableOldAccount: boolean;
      temporaryPassword: string;
      confirmPassword: string;
      reason?: string;
    },
  ) =>
    request<{ job: LiveProvisioningJob }>(`/api/students/${encodeURIComponent(studentId)}/reassign`, {
      method: 'POST',
      body,
    }),
  provisioningJobs: (_token?: string | null) =>
    request<{ jobs: LiveProvisioningJob[]; activeTransientSecretsCount: number }>('/api/provisioning/jobs'),
  deleteStudent: (
    studentId: string,
    body: {
      confirmDelete: true;
      deleteCompletedJobs: boolean;
      reauthPassword?: string;
      reauthTotpCode?: string;
    },
  ) =>
    request<{
      ok: boolean;
      studentId: string;
      admissionNumber: string;
      studentName: string;
      username: string;
      assignedHostname: string;
      deletedCompletedJobsCount: number;
      keptActiveJobsCount: number;
    }>(`/api/students/${encodeURIComponent(studentId)}`, { method: 'DELETE', body }),
  deleteProvisioningJob: (
    jobId: string,
    body: { confirmDelete: true; reauthPassword?: string; reauthTotpCode?: string },
  ) =>
    request<{ ok: boolean; jobId: string }>(
      `/api/provisioning/jobs/${encodeURIComponent(jobId)}`,
      { method: 'DELETE', body },
    ),
  bulkDeleteProvisioningJobs: (body: {
    jobIds: string[];
    confirmDelete: true;
    reauthPassword?: string;
    reauthTotpCode?: string;
  }) =>
    request<{ ok: boolean; deletedCount: number; skippedActiveCount: number; notFoundCount: number }>(
      '/api/provisioning/jobs/bulk-delete',
      { method: 'POST', body },
    ),
  clearCompletedProvisioningJobs: (body: {
    confirmDelete: true;
    reauthPassword?: string;
    reauthTotpCode?: string;
  }) =>
    request<{ ok: boolean; deletedCount: number; keptActiveCount: number }>(
      '/api/provisioning/jobs/clear-completed',
      { method: 'POST', body },
    ),
  updateSettings: (
    _token: string | null,
    body: {
      heartbeatIntervalSeconds?: number;
      heartbeatTimeoutSeconds?: number;
      enrollmentCodeTtlMinutes?: number;
      adminSessionTtlMinutes?: number;
      adminIdleTimeoutMinutes?: number;
      reauthPassword?: string;
    },
  ) => request<{ settings: Record<string, unknown> }>('/api/settings', { method: 'PATCH', body }),

  // Software Updates (Super Admin exclusive)
  updatesOverview: () => request<SoftwareUpdatesOverview>('/api/updates/overview'),
  addUpdatePublisher: (body: {
    publisherId: string;
    displayName: string;
    publicKeyPem: string;
    reauthPassword?: string;
    reauthTotpCode?: string;
  }) => request<{ ok: boolean; id: string; publisherId: string; displayName: string }>('/api/updates/publishers', { method: 'POST', body }),
  removeUpdatePublisher: (id: string, reauthPassword?: string, reauthTotpCode?: string) =>
    request<{ ok: boolean }>(`/api/updates/publishers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: { reauthPassword, reauthTotpCode },
    }),
  importSignedUpdate: (body: {
    manifest: Record<string, unknown>;
    signatureBase64: string;
    packageBase64: string;
    reauthPassword?: string;
    reauthTotpCode?: string;
  }) => request<{ ok: boolean; package: SoftwareUpdatePackage }>('/api/updates/packages/import', { method: 'POST', body }),
  scheduleUpdate: (id: string, body: { scheduledForIso: string; computerIds?: string[]; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean; scheduledForIso: string; targetedCount: number }>(`/api/updates/packages/${encodeURIComponent(id)}/schedule`, {
      method: 'POST',
      body,
    }),
  stageServerUpgrade: (id: string, body: { backupPassphrase?: string; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean; packageId: string; backup: BackupRecord; upgradeCommand: string; preservedNotice: string }>(
      `/api/updates/packages/${encodeURIComponent(id)}/stage-server-upgrade`,
      { method: 'POST', body },
    ),
  serverUpdateProgress: () =>
    request<{
      active: boolean;
      state: string;
      percent: number;
      message: string;
      targetVersion?: string;
      previousVersion?: string;
      backupId?: string;
      updatedAtIso?: string;
    }>('/api/updates/server-progress'),
  installServerUpdate: (
    id: string,
    body: {
      confirmInstall: true;
      executeNow: boolean;
      backupPassphrase?: string;
      reauthPassword?: string;
      reauthTotpCode?: string;
    },
  ) =>
    request<{
      ok: boolean;
      launched: boolean;
      updaterAvailable: boolean;
      planPath: string;
      backup: BackupRecord;
      progress: { state: string; percent: number; message: string };
      command: string;
    }>(`/api/updates/packages/${encodeURIComponent(id)}/install-server-update`, { method: 'POST', body }),
  distributeClientUpdate: (id: string, body: { computerIds?: string[]; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean; stagedCount: number; offlineWaitingCount?: number; offlineDownloadPath: string }>(
      `/api/updates/packages/${encodeURIComponent(id)}/distribute-clients`,
      { method: 'POST', body },
    ),
  retryFailedUpdates: (id: string, body: { computerIds?: string[]; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean; retriedCount: number }>(
      `/api/updates/packages/${encodeURIComponent(id)}/retry-failed`,
      { method: 'POST', body },
    ),
  rollbackUpdate: (id: string, body: { reason?: string; reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean; packageId: string; backupId: string | null; instructions: string[] }>(
      `/api/updates/packages/${encodeURIComponent(id)}/rollback`,
      { method: 'POST', body },
    ),
  downloadUpdatePackage: async (id: string, fileName: string): Promise<void> => {
    const resp = await fetch(apiUrl(`/api/updates/packages/${encodeURIComponent(id)}/download`), {
      method: 'GET',
      credentials: 'include',
    });
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const j = (await resp.json()) as { error?: string };
        if (j.error) msg = j.error;
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  // Classroom Screen Monitoring (Super Admin or Lab Admin with classroom.screen_monitoring)
  monitoringComputers: () => request<MonitoringComputersResponse>('/api/monitoring/computers'),
  monitoringFrameUrl: (computerId: string, zoom = false, ts = Date.now()) =>
    apiUrl(`/api/monitoring/computers/${encodeURIComponent(computerId)}/frame?${zoom ? 'zoom=1&' : ''}t=${ts}`),

  // 3rd-Party Software Deployment (Super Admin exclusive)
  deploymentsOverview: () => request<DeploymentsOverview>('/api/deployments/overview'),
  uploadDeploymentPackage: (body: {
    name: string;
    version: string;
    fileName: string;
    silentArgs: string;
    requiresReboot: boolean;
    notes?: string;
    packageBase64: string;
    reauthPassword?: string;
    reauthTotpCode?: string;
  }) => request<{ ok: boolean; package: DeployedSoftwarePackage }>('/api/deployments/packages', { method: 'POST', body }),
  deploySoftwarePackage: (
    id: string,
    body: { computerIds?: string[]; reauthPassword?: string; reauthTotpCode?: string },
  ) =>
    request<{ ok: boolean; queuedCount: number; offlineWaitingCount: number }>(
      `/api/deployments/packages/${encodeURIComponent(id)}/deploy`,
      { method: 'POST', body },
    ),
  deleteDeploymentPackage: (id: string, body: { reauthPassword?: string; reauthTotpCode?: string }) =>
    request<{ ok: boolean }>(`/api/deployments/packages/${encodeURIComponent(id)}`, { method: 'DELETE', body }),

  // Classroom Controls v1.3.0 (Lock, Power, Internet, USB, Apps, Websites)
  classroomOverview: () => request<ClassroomOverviewResponse>('/api/classroom/overview'),
  setClassroomLock: (body: { computerIds?: string[]; locked: boolean; message?: string }) =>
    request<{ ok: boolean; count: number; locked: boolean }>('/api/classroom/lock', { method: 'POST', body }),
  sendClassroomPower: (body: { computerIds?: string[]; action: 'restart' | 'shutdown'; reason?: string; confirmAction: boolean }) =>
    request<{ ok: boolean; count: number; action: string; expiresAtIso: string }>('/api/classroom/power', { method: 'POST', body }),
  setClassroomInternet: (body: { computerIds?: string[]; blocked: boolean }) =>
    request<{ ok: boolean; count: number; blocked: boolean }>('/api/classroom/internet', { method: 'POST', body }),
  setClassroomUsb: (body: { computerIds?: string[]; blocked: boolean }) =>
    request<{ ok: boolean; count: number; blocked: boolean }>('/api/classroom/usb', { method: 'POST', body }),
  setClassroomApps: (body: { computerIds?: string[]; blockedApps: string[] }) =>
    request<{ ok: boolean; count: number; blockedApps: string[] }>('/api/classroom/apps', { method: 'POST', body }),
  setClassroomWebsites: (body: { computerIds?: string[]; blockedWebsites: string[] }) =>
    request<{ ok: boolean; count: number; blockedWebsites: string[] }>('/api/classroom/websites', { method: 'POST', body }),
  setClassroomSafeFilter: (body: { computerIds?: string[]; enabled: boolean }) =>
    request<{ ok: boolean; count: number; enabled: boolean }>('/api/classroom/safe-filter', { method: 'POST', body }),
  setClassroomWallpaperLock: (body: { computerIds?: string[]; locked: boolean }) =>
    request<{ ok: boolean; count: number; locked: boolean }>('/api/classroom/wallpaper-lock', { method: 'POST', body }),

  // File & Folder Share + Student Work Collection v1.4.0
  filesOverview: (params?: { date?: string; classSection?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.date) qs.set('date', params.date);
    if (params?.classSection) qs.set('classSection', params.classSection);
    if (params?.q) qs.set('q', params.q);
    const tail = qs.toString() ? `?${qs.toString()}` : '';
    return request<FilesOverviewResponse>(`/api/files/overview${tail}`);
  },
  shareFileStream: (
    file: File,
    opts: {
      title: string;
      notes?: string;
      extractZip: boolean;
      autoOpen: boolean;
      targetFolder: 'desktop' | 'documents';
      computerIds?: string[];
      onProgress?: (percent: number) => void;
    },
  ) =>
    new Promise<{ ok: boolean; id: string; queuedCount: number; offlineWaitingCount: number }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiUrl('/api/files/share'));
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      xhr.setRequestHeader('X-Title', encodeURIComponent(opts.title || file.name));
      if (opts.notes) xhr.setRequestHeader('X-Notes', encodeURIComponent(opts.notes));
      xhr.setRequestHeader('X-Extract-Zip', opts.extractZip ? 'true' : 'false');
      xhr.setRequestHeader('X-Auto-Open', opts.autoOpen ? 'true' : 'false');
      xhr.setRequestHeader('X-Target-Folder', opts.targetFolder);
      if (opts.computerIds && opts.computerIds.length > 0) {
        xhr.setRequestHeader('X-Computer-Ids', encodeURIComponent(opts.computerIds.join(',')));
      }
      const csrf = readCsrfCookie() || inMemoryCsrfToken;
      if (csrf) xhr.setRequestHeader('X-CSRF-Token', csrf);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && opts.onProgress) {
          opts.onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onload = () => {
        try {
          const j = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) resolve(j);
          else reject(new Error(j.error || `Upload failed (HTTP ${xhr.status}).`));
        } catch {
          reject(new Error(`Upload failed (HTTP ${xhr.status}).`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during file upload.'));
      xhr.send(file);
    }),
  deleteSharedFile: (id: string) =>
    request<{ ok: boolean }>(`/api/files/share/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  requestStudentWork: (body: { classSection: string; periodLabel?: string; instructions?: string; computerIds?: string[] }) =>
    request<{ ok: boolean; count: number; classSection: string }>('/api/files/collect/request', { method: 'POST', body }),
  downloadSubmissionUrl: (id: string) => apiUrl(`/api/files/submissions/${encodeURIComponent(id)}/download`),
  downloadSubmissionsZipUrl: (params?: { date?: string; classSection?: string }) => {
    const qs = new URLSearchParams();
    if (params?.date) qs.set('date', params.date);
    if (params?.classSection) qs.set('classSection', params.classSection);
    const tail = qs.toString() ? `?${qs.toString()}` : '';
    return apiUrl(`/api/files/submissions/download-zip${tail}`);
  },
  deleteSubmission: (id: string) =>
    request<{ ok: boolean }>(`/api/files/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearSubmissions: (body: { date?: string; olderThanDays?: number }) =>
    request<{ ok: boolean; deletedCount: number }>('/api/files/submissions/clear', { method: 'POST', body }),
};

export interface TrustedUpdatePublisher {
  id: string;
  publisherId: string;
  displayName: string;
  publicKeyFingerprint: string;
  isActive: boolean;
  addedBy: string;
  createdAtIso: string;
}

export interface SoftwareUpdatePackage {
  id: string;
  component: 'admin_server' | 'student_client';
  version: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  minRequiredVersion: string;
  publisherId: string;
  releaseNotes: string;
  publishedAtIso: string;
  verified: boolean;
  status: string;
  scheduledForIso: string | null;
  backupId: string | null;
  uploadedBy: string;
  createdAtIso: string;
  updatedAtIso: string;
  fileExists: boolean;
}

export interface ComputerUpdateStatusRow {
  computerId: string;
  hostname: string;
  ipAddress: string;
  onlineStatus: string;
  installedVersion: string;
  availableVersion: string;
  targetVersion: string | null;
  packageId: string | null;
  status: string;
  downloadProgress: number;
  installProgress: number;
  rollbackStatus: string | null;
  retryCount: number;
  lastError: string | null;
  scheduledForIso: string | null;
  updatedAtIso: string | null;
}

export interface SoftwareUpdatesSummary {
  totalEnrolled: number;
  upToDate: number;
  updatedSuccessfully: number;
  updateAvailable: number;
  downloading: number;
  installing: number;
  failed: number;
  offlineWaiting: number;
  rolledBack: number;
}

export interface SoftwareUpdateHistoryRow {
  id: string;
  packageId: string | null;
  component: 'admin_server' | 'student_client';
  fromVersion: string | null;
  toVersion: string | null;
  targetComputerId: string | null;
  targetHostname: string | null;
  action: string;
  outcome: 'success' | 'failed';
  summary: string;
  backupId: string | null;
  performedBy: string;
  timestampIso: string;
}

export interface SoftwareUpdatesOverview {
  installed: {
    adminServerVersion: string;
    studentClientBundledVersion: string;
  };
  available: {
    adminServer: SoftwareUpdatePackage | null;
    studentClient: SoftwareUpdatePackage | null;
  };
  summary?: SoftwareUpdatesSummary;
  publishers: TrustedUpdatePublisher[];
  packages: SoftwareUpdatePackage[];
  computers: ComputerUpdateStatusRow[];
  history: SoftwareUpdateHistoryRow[];
  updatesDir: string;
  offlineMode: boolean;
}

export interface MonitoringComputerRow {
  id: string;
  hostname: string;
  ipAddress: string;
  groupId: string;
  onlineStatus: string;
  windowsVersion: string;
  lastHeartbeatAtIso: string | null;
  hasFrame: boolean;
  isFresh: boolean;
  windowTitle: string;
  width: number;
  height: number;
  mode: 'idle' | 'grid' | 'zoom';
  lastFrameAtIso: string | null;
}

export interface MonitoringComputersResponse {
  computers: MonitoringComputerRow[];
  gridActive: boolean;
  timestampIso: string;
}

export interface DeployedSoftwareTarget {
  computerId: string;
  hostname: string;
  ipAddress: string;
  onlineStatus: string;
  status: string;
  progressPercent: number;
  exitCode: number | null;
  message: string | null;
  updatedAtIso: string;
}

export interface DeployedSoftwarePackage {
  id: string;
  name: string;
  version: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  installerType: 'exe' | 'msi';
  silentArgs: string;
  requiresReboot: boolean;
  notes: string;
  uploadedBy: string;
  fileExists: boolean;
  counts: {
    total: number;
    installed: number;
    pending: number;
    failed: number;
    offlineWaiting: number;
  };
  targets?: DeployedSoftwareTarget[];
  createdAtIso: string;
}

export interface DeploymentsOverview {
  packages: DeployedSoftwarePackage[];
  computers: Array<{
    id: string;
    hostname: string;
    ipAddress: string;
    groupId: string;
    onlineStatus: string;
  }>;
  repoDir: string;
}

export interface ClassroomComputerRow {
  id: string;
  hostname: string;
  ipAddress: string;
  groupId: string;
  onlineStatus: string;
  clientVersion: string;
  screenLocked: boolean;
  lockMessage: string;
  internetBlocked: boolean;
  usbBlocked: boolean;
  safeFilterEnabled: boolean;
  wallpaperLocked: boolean;
  blockedApps: string[];
  blockedWebsites: string[];
  policyVersion: number;
  appliedVersion: number;
  synced: boolean;
  lastError: string | null;
  lastSyncedAtIso: string | null;
  updatedBy: string | null;
  updatedAtIso: string | null;
}

export interface ClassroomCommandRow {
  id: string;
  computerId: string;
  hostname: string;
  action: 'restart' | 'shutdown';
  reason: string;
  status: string;
  resultMessage: string;
  requestedBy: string;
  createdAtIso: string;
}

export interface ClassroomOverviewResponse {
  computers: ClassroomComputerRow[];
  recentCommands: ClassroomCommandRow[];
  protectedApps: string[];
}

export interface SharedFileDeliveryRow {
  computerId: string;
  hostname: string;
  ipAddress: string;
  onlineStatus: string;
  status: string;
  message: string;
  updatedAtIso: string;
}

export interface SharedFilePackageRow {
  id: string;
  title: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  extractZip: boolean;
  autoOpen: boolean;
  targetFolder: 'desktop' | 'documents';
  notes: string;
  uploadedBy: string;
  createdAtIso: string;
  fileExists: boolean;
  counts: {
    total: number;
    delivered: number;
    pending: number;
    offlineWaiting: number;
    failed: number;
  };
  deliveries: SharedFileDeliveryRow[];
}

export interface StudentSubmissionRow {
  id: string;
  computerId: string | null;
  hostname: string;
  studentName: string;
  classSection: string;
  periodLabel: string;
  fileName: string;
  sizeBytes: number;
  submissionDate: string;
  submittedAtIso: string;
  fileExists: boolean;
}

export interface FilesOverviewResponse {
  sharedFiles: SharedFilePackageRow[];
  submissions: StudentSubmissionRow[];
  filters: { classes: string[]; dates: string[] };
  computers: Array<{
    id: string;
    hostname: string;
    ipAddress: string;
    groupId: string;
    onlineStatus: string;
  }>;
  storage: {
    sharedBytes: number;
    collectedBytes: number;
    totalBytes: number;
    maxFileSizeMb: number;
  };
}
