export type RoleKey = 'SUPER_ADMIN' | 'TEACHER' | 'LAB_ASSISTANT' | 'STUDENT';

export type ComputerStatus = 'online' | 'offline' | 'locked' | 'warning' | 'maintenance';

export type PermissionKey =
  | 'internet'
  | 'websites'
  | 'applications'
  | 'usb_storage'
  | 'software_install'
  | 'file_downloads'
  | 'printing'
  | 'bluetooth'
  | 'windows_settings'
  | 'shared_folders';

export type PermissionState =
  | 'allowed'
  | 'restricted'
  | 'blocked'
  | 'temporary'
  | 'scheduled'
  | 'inherited';

export type PolicyEnforcementStatus =
  | 'requested'
  | 'pending'
  | 'applied'
  | 'failed'
  | 'unsupported'
  | 'expired';

export type ClassroomModeId =
  | 'ai-lab'
  | 'coding'
  | 'exam'
  | 'design'
  | 'teaching'
  | 'maintenance'
  | string;

export type AccountStatus = 'active' | 'disabled';

export type ProvisioningStatus = 'provisioned' | 'pending' | 'offline_queued' | 'failed';

export interface PreservedProfileRecord {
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
  preserved: true; // Always true: old Windows profiles are never automatically deleted
  accountDisabledOnOldPc: boolean;
  movedToComputerId?: string;
  movedToHostname?: string;
  movedAtIso: string;
  reason?: string;
}

/**
 * Student local account record stored in state / database.
 * SECURITY INVARIANT: Windows passwords are NEVER stored here or in logs.
 */
export interface StudentAccount {
  id: string;
  admissionNumber: string;
  studentName: string;
  className: string; // e.g., "6", "7", "8", "11", "12"
  section: string; // e.g., "A", "B", "C"
  username: string; // Windows local account username (unique per assigned PC)
  assignedComputerId: string; // Exactly one enrolled computer ID (never 'all')
  accountType: 'standard_local';
  windowsNativeLogin: true;
  accountStatus: AccountStatus;
  provisioningStatus: ProvisioningStatus;
  profilePath: string; // Separate Windows user profile e.g. C:\Users\arun6a
  mustChangePasswordAtNextLogon: boolean;
  passwordNeverStored: true;
  lastPasswordResetAtIso?: string;
  lastProvisioningMessage?: string;
  previousAssignments: PreservedProfileRecord[];
  createdAtIso: string;
  updatedAtIso: string;
}

/**
 * Transient input payload used ONLY inside forms and one-shot provisioning dispatch.
 * Password fields MUST be zeroed/cleared immediately after dispatch and NEVER logged.
 */
export interface TransientCreateStudentInput {
  admissionNumber: string;
  studentName: string;
  className: string;
  section: string;
  username: string;
  password: string;
  confirmPassword: string;
  assignedComputerId: string;
  mustChangePasswordAtNextLogon?: boolean;
}

export interface TransientResetPasswordInput {
  studentId: string;
  newPassword: string;
  confirmPassword: string;
  mustChangePasswordAtNextLogon?: boolean;
}

export interface TransientReassignComputerInput {
  studentId: string;
  targetComputerId: string;
  confirmPreserveOldProfile: boolean;
  disableOldAccount: boolean;
  newPassword: string;
  confirmPassword: string;
  reason?: string;
}

export interface EnrollmentToken {
  id: string;
  label: string;
  tokenPreview: string; // Masked preview only; raw enrollment token is shown once at creation
  maxUses: number;
  usedCount: number;
  expiresAtIso: string;
  status: 'active' | 'expired' | 'revoked';
  createdAtIso: string;
}

export interface EnrollmentRequest {
  id: string;
  hostname: string;
  deviceUuid: string;
  osEdition: string;
  osVersion: string;
  clientVersion: string;
  ipAddress: string;
  macAddress: string;
  publicKeyFingerprint: string;
  enrollmentTokenId: string;
  status: 'pending' | 'approved' | 'rejected' | 'revoked';
  requestedAtIso: string;
  reviewedAtIso?: string;
  reviewedBy?: string;
  notes?: string;
}

export type ProvisioningCommandType =
  | 'create_local_standard_user'
  | 'reset_local_user_password'
  | 'enable_local_user'
  | 'disable_local_user'
  | 'mark_profile_preserved';

export interface Computer {
  id: string;
  hostname: string; // e.g., PC-01 .. PC-31
  status: ComputerStatus;
  groupId: string;
  seatingPosition: { row: number; col: number };
  studentName?: string;
  studentCode?: string;
  classSection?: string;
  ipAddress: string;
  macAddress: string;
  osEdition: string;
  osVersion: string;
  cpuModel: string;
  ramTotalGb: number;
  diskTotalGb: number;
  diskFreeGb: number;
  clientVersion: string;
  cpuPercent: number;
  ramPercent: number;
  uptimeHours: number;
  activeModeId: ClassroomModeId;
  internetStatus: PermissionState;
  usbStatus: PermissionState;
  isLocked: boolean;
  isMonitored: boolean;
  isBroadcasting: boolean;
  policyStatus: PolicyEnforcementStatus;
  lastHeartbeatIso: string;
  activeSessionMinutes?: number;
  enrollmentStatus: 'enrolled' | 'pending' | 'revoked';
  deviceUuid: string;
  publicKeyFingerprint: string;
  authVerified: boolean;
  enrolledAtIso: string;
  isSimulated: boolean;
}

export interface ComputerGroup {
  id: string;
  name: string;
  description: string;
  color: string;
}

export interface PermissionMeta {
  key: PermissionKey;
  label: string;
  description: string;
  mechanism: string;
  skuRequirement: string;
}

export interface PolicyRecord {
  id: string;
  scope: 'classroom' | 'group' | 'computer';
  targetId: string; // 'all' | groupId | computerId (POLICIES only; NEVER for student accounts)
  targetLabel: string;
  permissionKey: PermissionKey;
  requestedState: PermissionState;
  appliedStatus: PolicyEnforcementStatus;
  previousState?: PermissionState;
  note?: string;
  expiresAtIso?: string;
  scheduleLabel?: string;
  updatedAtIso: string;
}

export interface ClassroomMode {
  id: ClassroomModeId;
  name: string;
  description: string;
  accentColor: string;
  isBuiltIn: boolean;
  permissions: Record<PermissionKey, PermissionState>;
  allowedApps: string[];
  restrictedApps: string[];
  allowedSites: string[];
  blockedSites: string[];
  requiresPreflight: boolean;
  recoveryNote?: string;
  scheduleLabel?: string;
}

export type AccessRequestType = 'website' | 'application' | 'usb' | 'session_time' | 'assistance';

export interface AccessRequest {
  id: string;
  computerId: string;
  computerName: string;
  studentCode: string;
  type: AccessRequestType;
  resource: string;
  reason: string;
  requestedDurationMinutes: number;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  approvedDurationMinutes?: number;
  createdAtIso: string;
  reviewedAtIso?: string;
  expiresAtIso?: string;
  reviewNote?: string;
}

export interface ApplicationEntry {
  id: string;
  name: string;
  publisher: string;
  executable: string;
  version: string;
  category: 'ai_ml' | 'development' | 'design' | 'browser' | 'utility' | 'system' | 'game' | 'social';
  status: 'approved' | 'restricted' | 'blocked' | 'protected_system';
  auditOnly: boolean;
  installedCount: number;
  isEssentialSystem: boolean;
}

export interface WebsiteRule {
  id: string;
  domain: string;
  category: string;
  action: 'allow' | 'block' | 'temporary_allow';
  isEducational: boolean;
  schedule?: string;
  expiresAtIso?: string;
  notes?: string;
}

export interface FileTransferItem {
  id: string;
  direction: 'distribute' | 'collect';
  fileName: string;
  fileType: string;
  sizeKb: number;
  sha256: string;
  targetLabel: string;
  targetCount: number;
  completedCount: number;
  failedCount: number;
  status: 'queued' | 'transferring' | 'verified' | 'partial' | 'failed';
  createdAtIso: string;
  failedHosts?: string[];
}

export interface AnnouncementItem {
  id: string;
  title: string;
  message: string;
  priority: 'info' | 'warning' | 'urgent';
  targetLabel: string;
  targetCount: number;
  acknowledgedCount: number;
  createdAtIso: string;
}

export interface StudentSession {
  id: string;
  computerId: string;
  computerName: string;
  studentCode: string;
  studentName: string;
  classSection: string;
  modeId: ClassroomModeId;
  startedAtIso: string;
  endedAtIso?: string;
  durationMinutes: number;
  status: 'active' | 'ended';
}

export type ActivityCategory =
  | 'student_account'
  | 'password_reset'
  | 'account_status'
  | 'computer_reassign'
  | 'bulk_import'
  | 'enrollment'
  | 'policy'
  | 'mode'
  | 'power'
  | 'access_request'
  | 'auth'
  | 'file'
  | 'system'
  | 'broadcast';

export interface ActivityLog {
  id: string;
  actorName: string;
  actorRole: RoleKey;
  action: string;
  category: ActivityCategory;
  summary: string;
  outcome: 'success' | 'partial' | 'failed';
  timestampIso: string;
  targetCount?: number;
  targetComputer?: string;
  targetUsername?: string;
  admissionNumber?: string;
  metadata?: Record<string, string | number | boolean>; // Strictly sanitized — NO passwords
}

export interface NotificationItem {
  id: string;
  severity: 'info' | 'warning' | 'danger' | 'success';
  title: string;
  message: string;
  computerName?: string;
  read: boolean;
  timestampIso: string;
}

export interface BulkActionResult {
  actionTitle: string;
  timestampIso: string;
  isSimulated: boolean;
  results: Array<{
    computerId: string;
    hostname: string;
    status: 'success' | 'failed' | 'skipped';
    message: string;
  }>;
}

export interface LabSettings {
  institutionName: string;
  projectName: string;
  department: string;
  serverAddress: string; // Configurable — no hardcoded real IPs
  tlsEnabled: boolean;
  simulationMode: true; // Always true during development; prevents live PC changes
  accountModel: 'fixed_local_accounts';
  activeDirectoryEnabled: false; // Explicitly no AD or Windows Server
  requireEnrollmentApproval: boolean;
  enrollmentTokenTtlHours: number;
  preserveOldProfilesOnMove: true; // Always true: never auto-delete student files
  neverStorePasswords: true; // Always true
  standardUsersOnly: true; // Always true
  targetStudentCapacity: number; // 31 default, expandable to 35+
  clientLatestVersion: string;
  sessionTimeoutMinutes: number;
  retentionDays: {
    metrics: number;
    logs: number;
    sessions: number;
    transfers: number;
  };
  alertThresholds: {
    cpuPercent: number;
    ramPercent: number;
    diskFreeGb: number;
    offlineMinutes: number;
  };
  veyon: {
    enabled: boolean;
    authMethod: 'keyfile' | 'logon';
    portLabel: string;
    showVisibleBanner: boolean;
  };
}
