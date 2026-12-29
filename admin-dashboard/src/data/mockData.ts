import type {
  AccessRequest,
  ActivityLog,
  ClassroomMode,
  Computer,
  ComputerGroup,
  EnrollmentRequest,
  EnrollmentToken,
  LabSettings,
  NotificationItem,
  PermissionKey,
  PolicyRecord,
  PreservedProfileRecord,
  StudentAccount,
  WebsiteRule,
} from '@shared/index';
import { buildWindowsProfilePath } from '@shared/index';

const NOW = Date.now();
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const daysAgo = (d: number) => new Date(NOW - d * 86400_000).toISOString();
const secsAgo = (s: number) => new Date(NOW - s * 1000).toISOString();

export const INITIAL_SETTINGS: LabSettings = {
  institutionName: 'DNU SMBM National Public School',
  projectName: 'SMBM LAB MANAGER',
  department: 'AI & Computer Science Laboratory',
  serverAddress: 'https://lab-manager.local:8443',
  tlsEnabled: true,
  simulationMode: true,
  accountModel: 'fixed_local_accounts',
  activeDirectoryEnabled: false,
  requireEnrollmentApproval: true,
  enrollmentTokenTtlHours: 24,
  preserveOldProfilesOnMove: true,
  neverStorePasswords: true,
  standardUsersOnly: true,
  targetStudentCapacity: 31,
  clientLatestVersion: '1.0.0',
  sessionTimeoutMinutes: 30,
  retentionDays: {
    metrics: 30,
    logs: 365,
    sessions: 180,
    transfers: 60,
  },
  alertThresholds: {
    cpuPercent: 85,
    ramPercent: 88,
    diskFreeGb: 25,
    offlineMinutes: 3,
  },
  veyon: {
    enabled: false,
    authMethod: 'keyfile',
    portLabel: '11100 (Default Veyon Port)',
    showVisibleBanner: true,
  },
};

export const INITIAL_GROUPS: ComputerGroup[] = [
  { id: 'grp-row-a', name: 'Row A · Front', description: 'PC-01 to PC-08', color: '#6366f1' },
  { id: 'grp-row-b', name: 'Row B · Center', description: 'PC-09 to PC-16', color: '#8b5cf6' },
  { id: 'grp-row-c', name: 'Row C · Rear', description: 'PC-17 to PC-24', color: '#0ea5e9' },
  { id: 'grp-row-d', name: 'Row D · Pod', description: 'PC-25 to PC-31', color: '#10b981' },
];

function groupForSeat(num: number): string {
  if (num <= 8) return 'grp-row-a';
  if (num <= 16) return 'grp-row-b';
  if (num <= 24) return 'grp-row-c';
  return 'grp-row-d';
}

function deterministic(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

function fakeFingerprint(num: number): string {
  const hex = (n: number) => ((n * 2654435761) >>> 0).toString(16).padStart(8, '0').toUpperCase();
  return `${hex(num + 11).slice(0, 4)}:${hex(num + 23).slice(0, 4)}:${hex(num + 37).slice(0, 4)}:${hex(num + 53).slice(0, 4)}`;
}

export function createInitialComputers(): Computer[] {
  const list: Computer[] = [];
  for (let i = 1; i <= 31; i++) {
    const padded = String(i).padStart(2, '0');
    const hostname = `PC-${padded}`;
    const r = deterministic(i * 17);
    const r2 = deterministic(i * 31 + 7);
    const r3 = deterministic(i * 53 + 11);

    let status: Computer['status'] = 'online';
    let isLocked = false;
    let policyStatus: Computer['policyStatus'] = 'applied';
    let clientVersion = '1.0.0';
    let cpuPercent = Math.round(14 + r * 42);
    let ramPercent = Math.round(30 + r2 * 38);
    let diskFreeGb = Math.round(115 + r3 * 190);
    let lastHeartbeatIso = secsAgo(4 + Math.round(r * 18));

    if (i === 7 || i === 19 || i === 29) {
      status = 'offline';
      cpuPercent = 0;
      ramPercent = 0;
      lastHeartbeatIso = minsAgo(14 + i);
      policyStatus = 'pending';
    } else if (i === 4 || i === 15) {
      status = 'locked';
      isLocked = true;
      cpuPercent = Math.round(8 + r * 12);
    } else if (i === 11) {
      status = 'warning';
      cpuPercent = 91;
      ramPercent = 89;
      diskFreeGb = 21;
      policyStatus = 'applied';
    } else if (i === 23) {
      status = 'warning';
      clientVersion = '0.9.4';
      policyStatus = 'failed';
      cpuPercent = 41;
      ramPercent = 58;
    } else if (i === 27) {
      status = 'warning';
      policyStatus = 'unsupported';
      diskFreeGb = 23;
    } else if (i === 31) {
      status = 'maintenance';
    }

    const row = Math.floor((i - 1) / 8);
    const col = (i - 1) % 8;

    list.push({
      id: `pc-${padded}`,
      hostname,
      status,
      groupId: groupForSeat(i),
      seatingPosition: { row, col },
      // Non-routable RFC 5737 documentation placeholders (no hardcoded real school IPs)
      ipAddress: `192.0.2.${100 + i}`,
      macAddress: `02:00:5E:10:00:${i.toString(16).padStart(2, '0').toUpperCase()}`,
      osEdition: 'Windows 11 Pro',
      osVersion: i % 5 === 0 ? '23H2 (Build 22631)' : '24H2 (Build 26100)',
      cpuModel: i <= 16 ? 'Intel Core i7-13700 (16C)' : 'Intel Core i5-13500 (14C)',
      ramTotalGb: i <= 16 ? 32 : 16,
      diskTotalGb: 512,
      diskFreeGb,
      clientVersion,
      cpuPercent,
      ramPercent,
      uptimeHours: status === 'offline' ? 0 : Math.round(2 + r * 28),
      activeModeId: status === 'maintenance' ? 'maintenance' : 'ai-lab',
      internetStatus: i === 12 ? 'temporary' : i === 4 || i === 15 ? 'blocked' : 'restricted',
      usbStatus: i === 22 ? 'temporary' : 'blocked',
      isLocked,
      isMonitored: false,
      isBroadcasting: false,
      policyStatus,
      lastHeartbeatIso,
      enrollmentStatus: 'enrolled',
      deviceUuid: `sim-dev-${padded}-${(i * 9173).toString(16).padStart(4, '0')}`,
      publicKeyFingerprint: fakeFingerprint(i),
      authVerified: true,
      enrolledAtIso: daysAgo(12 - (i % 6)),
      isSimulated: true,
    });
  }
  return list;
}

export function createInitialPreservedProfiles(): PreservedProfileRecord[] {
  return [
    {
      id: 'pres-01',
      studentId: 'stu-009',
      admissionNumber: 'ADM-2026-009',
      studentName: 'Kavya',
      className: '8',
      section: 'B',
      username: 'kavya8b',
      computerId: 'pc-03',
      hostname: 'PC-03',
      profilePath: 'C:\\Users\\kavya8b',
      preserved: true,
      accountDisabledOnOldPc: true,
      movedToComputerId: 'pc-04',
      movedToHostname: 'PC-04',
      movedAtIso: daysAgo(2),
      reason: 'Seat reassignment after hardware monitor upgrade',
    },
  ];
}

export function createInitialStudents(): StudentAccount[] {
  const preserved = createInitialPreservedProfiles();

  const seedRows: Array<{
    id: string;
    adm: string;
    name: string;
    cls: string;
    sec: string;
    username: string;
    pc: string;
    status?: 'active' | 'disabled';
    prov?: StudentAccount['provisioningStatus'];
    msg?: string;
    prev?: PreservedProfileRecord[];
    resetDaysAgo?: number;
  }> = [
    // Exact example from requirements: multiple students from different classes sharing PC-01
    { id: 'stu-001', adm: 'ADM-2026-001', name: 'Arun', cls: '6', sec: 'A', username: 'arun6a', pc: 'pc-01', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-002', adm: 'ADM-2026-002', name: 'Ravi', cls: '7', sec: 'A', username: 'ravi7a', pc: 'pc-01', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-003', adm: 'ADM-2026-003', name: 'Priya', cls: '8', sec: 'A', username: 'priya8a', pc: 'pc-01', msg: 'Standard local profile verified (simulated)', resetDaysAgo: 3 },

    // Additional shared PCs across classes
    { id: 'stu-004', adm: 'ADM-2026-004', name: 'Aarav', cls: '6', sec: 'A', username: 'aarav6a', pc: 'pc-02', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-005', adm: 'ADM-2026-005', name: 'Diya', cls: '7', sec: 'A', username: 'diya7a', pc: 'pc-02', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-006', adm: 'ADM-2026-006', name: 'Karthik', cls: '8', sec: 'A', username: 'karthik8a', pc: 'pc-02', msg: 'Standard local profile verified (simulated)' },

    { id: 'stu-007', adm: 'ADM-2026-007', name: 'Meera', cls: '6', sec: 'B', username: 'meera6b', pc: 'pc-03', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-008', adm: 'ADM-2026-008', name: 'Rohan', cls: '7', sec: 'B', username: 'rohan7b', pc: 'pc-03', msg: 'Standard local profile verified (simulated)' },
    {
      id: 'stu-009',
      adm: 'ADM-2026-009',
      name: 'Kavya',
      cls: '8',
      sec: 'B',
      username: 'kavya8b',
      pc: 'pc-04',
      msg: 'Re-provisioned on PC-04; old profile preserved on PC-03',
      prev: [preserved[0]],
    },

    { id: 'stu-010', adm: 'ADM-2026-010', name: 'Sneha', cls: '9', sec: 'A', username: 'sneha9a', pc: 'pc-04', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-011', adm: 'ADM-2026-011', name: 'Vikram', cls: '9', sec: 'B', username: 'vikram9b', pc: 'pc-05', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-012', adm: 'ADM-2026-012', name: 'Ishita', cls: '10', sec: 'A', username: 'ishita10a', pc: 'pc-05', msg: 'Standard local profile verified (simulated)' },

    { id: 'stu-013', adm: 'ADM-2026-013', name: 'Aditya', cls: '10', sec: 'A', username: 'aditya10a', pc: 'pc-06', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-014', adm: 'ADM-2026-014', name: 'Nisha', cls: '11', sec: 'A', username: 'nisha11a', pc: 'pc-06', msg: 'Standard local profile verified (simulated)' },

    { id: 'stu-015', adm: 'ADM-2026-015', name: 'Harsh', cls: '11', sec: 'A', username: 'harsh11a', pc: 'pc-07', prov: 'offline_queued', msg: 'PC-07 offline — queued until device reconnects' },
    { id: 'stu-016', adm: 'ADM-2026-016', name: 'Tanvi', cls: '12', sec: 'A', username: 'tanvi12a', pc: 'pc-08', msg: 'Standard local profile verified (simulated)' },
    { id: 'stu-017', adm: 'ADM-2026-017', name: 'Dev', cls: '6', sec: 'B', username: 'dev6b', pc: 'pc-09', status: 'disabled', msg: 'Account temporarily disabled; files preserved' },
    { id: 'stu-018', adm: 'ADM-2026-018', name: 'Shruti', cls: '12', sec: 'B', username: 'shruti12b', pc: 'pc-10', msg: 'Standard local profile verified (simulated)' },
  ];

  return seedRows.map((row, idx) => ({
    id: row.id,
    admissionNumber: row.adm,
    studentName: row.name,
    className: row.cls,
    section: row.sec,
    username: row.username,
    assignedComputerId: row.pc,
    accountType: 'standard_local',
    windowsNativeLogin: true,
    accountStatus: row.status ?? 'active',
    provisioningStatus: row.prov ?? 'provisioned',
    profilePath: buildWindowsProfilePath(row.username),
    mustChangePasswordAtNextLogon: false,
    passwordNeverStored: true,
    lastPasswordResetAtIso: row.resetDaysAgo ? daysAgo(row.resetDaysAgo) : undefined,
    lastProvisioningMessage: row.msg,
    previousAssignments: row.prev ?? [],
    createdAtIso: daysAgo(10 - (idx % 5)),
    updatedAtIso: hoursAgo(idx + 1),
  }));
}

export const INITIAL_ENROLLMENT_TOKENS: EnrollmentToken[] = [
  {
    id: 'tok-01',
    label: 'Lab Onboarding Batch Q4 (Simulated)',
    tokenPreview: 'SMBM-ENR-••••-8F4A',
    maxUses: 10,
    usedCount: 2,
    expiresAtIso: new Date(NOW + 18 * 3600_000).toISOString(),
    status: 'active',
    createdAtIso: hoursAgo(6),
  },
];

export const INITIAL_ENROLLMENT_REQUESTS: EnrollmentRequest[] = [
  {
    id: 'enr-01',
    hostname: 'PC-32',
    deviceUuid: 'sim-dev-32-9a1c',
    osEdition: 'Windows 11 Pro',
    osVersion: '24H2 (Build 26100)',
    clientVersion: '1.0.0',
    ipAddress: '192.0.2.132',
    macAddress: '02:00:5E:10:00:20',
    publicKeyFingerprint: 'A4F9:12C0:77E1:9B3D',
    enrollmentTokenId: 'tok-01',
    status: 'pending',
    requestedAtIso: minsAgo(16),
    notes: 'Spare workstation awaiting admin verification before allowing account provisioning.',
  },
];

export const INITIAL_MODES: ClassroomMode[] = [
  {
    id: 'ai-lab',
    name: 'AI Lab Mode',
    description: 'Python, VS Code, Jupyter Notebook, Google Colab, and school-approved AI learning portals.',
    accentColor: '#6366f1',
    isBuiltIn: true,
    permissions: {
      internet: 'restricted',
      websites: 'restricted',
      applications: 'restricted',
      usb_storage: 'blocked',
      software_install: 'blocked',
      file_downloads: 'restricted',
      printing: 'allowed',
      bluetooth: 'blocked',
      windows_settings: 'restricted',
      shared_folders: 'restricted',
    },
    allowedApps: ['Python 3.12', 'Visual Studio Code', 'Jupyter Notebook', 'Microsoft Edge', 'Google Chrome', 'Git'],
    restrictedApps: ['Games', 'Unauthorized Installers', 'Unapproved Social Apps'],
    allowedSites: ['colab.research.google.com', 'docs.python.org', 'scikit-learn.org', 'pytorch.org', 'kaggle.com'],
    blockedSites: ['instagram.com', 'tiktok.com', 'twitch.tv', 'reddit.com'],
    requiresPreflight: false,
    scheduleLabel: 'Mon–Fri · 09:00 – 12:30',
  },
  {
    id: 'coding',
    name: 'Coding Mode',
    description: 'Focused software engineering environment with VS Code, Python, Node.js, Git, and documentation.',
    accentColor: '#8b5cf6',
    isBuiltIn: true,
    permissions: {
      internet: 'restricted',
      websites: 'restricted',
      applications: 'restricted',
      usb_storage: 'blocked',
      software_install: 'blocked',
      file_downloads: 'restricted',
      printing: 'allowed',
      bluetooth: 'blocked',
      windows_settings: 'restricted',
      shared_folders: 'restricted',
    },
    allowedApps: ['Visual Studio Code', 'Python 3.12', 'Node.js LTS', 'Git', 'Windows Terminal', 'Microsoft Edge'],
    restrictedApps: ['Games', 'Social Media Apps', 'Screen Recorders'],
    allowedSites: ['developer.mozilla.org', 'docs.python.org', 'nodejs.org', 'github.com', 'stackoverflow.com'],
    blockedSites: ['youtube.com', 'instagram.com', 'discord.com', 'twitch.tv'],
    requiresPreflight: false,
    scheduleLabel: 'Mon–Fri · 13:15 – 15:00',
  },
  {
    id: 'exam',
    name: 'Exam Mode',
    description: 'Locked-down assessment profile allowing only the approved examination application and portal.',
    accentColor: '#ef4444',
    isBuiltIn: true,
    permissions: {
      internet: 'restricted',
      websites: 'blocked',
      applications: 'blocked',
      usb_storage: 'blocked',
      software_install: 'blocked',
      file_downloads: 'blocked',
      printing: 'blocked',
      bluetooth: 'blocked',
      windows_settings: 'blocked',
      shared_folders: 'blocked',
    },
    allowedApps: ['Approved Exam Browser', 'Required Windows Services', 'Accessibility Tools'],
    restrictedApps: ['VS Code', 'Browsers (General)', 'Messaging Apps', 'File Sharing Tools'],
    allowedSites: ['exam.school.local'],
    blockedSites: ['* (All non-approved external domains)'],
    requiresPreflight: true,
    recoveryNote:
      'Emergency Recovery: Sign in with the local IT Administrator account and restore baseline policy if LAN disconnects during Exam Mode.',
  },
  {
    id: 'design',
    name: 'Design Mode',
    description: 'Creative workflow supporting Photoshop, Illustrator, Canva, Figma, and approved asset libraries.',
    accentColor: '#ec4899',
    isBuiltIn: true,
    permissions: {
      internet: 'restricted',
      websites: 'restricted',
      applications: 'restricted',
      usb_storage: 'restricted',
      software_install: 'blocked',
      file_downloads: 'allowed',
      printing: 'allowed',
      bluetooth: 'blocked',
      windows_settings: 'restricted',
      shared_folders: 'allowed',
    },
    allowedApps: ['Adobe Photoshop', 'Adobe Illustrator', 'Figma', 'Microsoft Edge', 'Google Chrome'],
    restrictedApps: ['Games', 'Unauthorized Installers'],
    allowedSites: ['canva.com', 'figma.com', 'fonts.google.com', 'unsplash.com'],
    blockedSites: ['tiktok.com', 'twitch.tv'],
    requiresPreflight: false,
  },
  {
    id: 'teaching',
    name: 'Teaching Mode',
    description: 'Guided lesson mode with restricted browsing, blocked USB storage, and shared folder read access.',
    accentColor: '#0ea5e9',
    isBuiltIn: true,
    permissions: {
      internet: 'blocked',
      websites: 'blocked',
      applications: 'restricted',
      usb_storage: 'blocked',
      software_install: 'blocked',
      file_downloads: 'blocked',
      printing: 'blocked',
      bluetooth: 'blocked',
      windows_settings: 'blocked',
      shared_folders: 'restricted',
    },
    allowedApps: ['Veyon Demo Client', 'Teacher Broadcast Window'],
    restrictedApps: ['Foreground distractions during lesson'],
    allowedSites: ['(Paused during teacher demonstration)'],
    blockedSites: ['All general websites during demo'],
    requiresPreflight: false,
  },
  {
    id: 'maintenance',
    name: 'Maintenance Mode',
    description: 'Authorized administrator and lab assistant diagnostics, updates, and hardware checks only.',
    accentColor: '#f59e0b',
    isBuiltIn: true,
    permissions: {
      internet: 'allowed',
      websites: 'allowed',
      applications: 'allowed',
      usb_storage: 'allowed',
      software_install: 'restricted',
      file_downloads: 'allowed',
      printing: 'allowed',
      bluetooth: 'restricted',
      windows_settings: 'allowed',
      shared_folders: 'allowed',
    },
    allowedApps: ['Windows Update', 'Task Manager', 'Diagnostics Agent', 'PowerShell (Admin Only)'],
    restrictedApps: ['Student standard sessions'],
    allowedSites: ['windowsupdate.microsoft.com', 'dotnet.microsoft.com'],
    blockedSites: ['Unapproved social media & gaming'],
    requiresPreflight: false,
  },
];

export const INITIAL_ACCESS_REQUESTS: AccessRequest[] = [
  {
    id: 'req-101',
    computerId: 'pc-12',
    computerName: 'PC-12',
    studentCode: 'ADM-2026-012',
    type: 'website',
    resource: 'YouTube (youtube.com)',
    reason: 'Python programming tutorial — NumPy arrays walkthrough',
    requestedDurationMinutes: 15,
    status: 'pending',
    createdAtIso: minsAgo(2),
  },
  {
    id: 'req-102',
    computerId: 'pc-05',
    computerName: 'PC-05',
    studentCode: 'ADM-2026-011',
    type: 'usb',
    resource: 'USB Flash Drive (Read-Only)',
    reason: 'Importing robotics dataset collected for Science Fair project',
    requestedDurationMinutes: 10,
    status: 'pending',
    createdAtIso: minsAgo(5),
  },
  {
    id: 'req-103',
    computerId: 'pc-21',
    computerName: 'PC-21',
    studentCode: 'ADM-2026-016',
    type: 'application',
    resource: 'Figma Desktop',
    reason: 'UI wireframe assignment for CS capstone project',
    requestedDurationMinutes: 30,
    status: 'pending',
    createdAtIso: minsAgo(8),
  },
];

export const INITIAL_POLICIES: PolicyRecord[] = [
  {
    id: 'pol-1',
    scope: 'classroom',
    targetId: 'all',
    targetLabel: 'All Enrolled Computers (31)',
    permissionKey: 'software_install',
    requestedState: 'blocked',
    appliedStatus: 'applied',
    previousState: 'restricted',
    note: 'Enforced via Standard Local Windows User accounts (no AD required)',
    updatedAtIso: minsAgo(48),
  },
  {
    id: 'pol-2',
    scope: 'classroom',
    targetId: 'all',
    targetLabel: 'All Enrolled Computers (31)',
    permissionKey: 'usb_storage',
    requestedState: 'blocked',
    appliedStatus: 'applied',
    previousState: 'restricted',
    note: 'USBSTOR policy confirmed on 26 online simulated devices',
    updatedAtIso: minsAgo(45),
  },
  {
    id: 'pol-3',
    scope: 'classroom',
    targetId: 'all',
    targetLabel: 'All Enrolled Computers (31)',
    permissionKey: 'applications',
    requestedState: 'restricted',
    appliedStatus: 'unsupported',
    note: 'Full AppLocker GPO enforcement requires Windows 11 Education/Enterprise SKU on PC-27 (audit mode only)',
    updatedAtIso: minsAgo(38),
  },
  {
    id: 'pol-4',
    scope: 'computer',
    targetId: 'pc-23',
    targetLabel: 'PC-23',
    permissionKey: 'websites',
    requestedState: 'restricted',
    appliedStatus: 'failed',
    note: 'Outdated client v0.9.4 did not acknowledge Edge policy payload',
    updatedAtIso: minsAgo(19),
  },
  {
    id: 'pol-5',
    scope: 'group',
    targetId: 'grp-row-d',
    targetLabel: 'Row D · Pod',
    permissionKey: 'printing',
    requestedState: 'scheduled',
    appliedStatus: 'pending',
    scheduleLabel: 'Mon–Fri · 10:00 – 11:30',
    note: 'Awaiting PC-29 reconnect before confirming schedule',
    updatedAtIso: minsAgo(12),
  },
];

export const INITIAL_WEBSITES: WebsiteRule[] = [
  { id: 'web-1', domain: 'colab.research.google.com', category: 'AI & ML', action: 'allow', isEducational: true, notes: 'Cloud notebooks for AI lessons' },
  { id: 'web-2', domain: 'docs.python.org', category: 'Documentation', action: 'allow', isEducational: true },
  { id: 'web-3', domain: 'instagram.com', category: 'Social Media', action: 'block', isEducational: false },
  { id: 'web-4', domain: 'tiktok.com', category: 'Social Media', action: 'block', isEducational: false },
];

export const INITIAL_LOGS: ActivityLog[] = [
  {
    id: 'log-1',
    actorName: 'Ramesh Kumar',
    actorRole: 'SUPER_ADMIN',
    action: 'STUDENT_ACCOUNT_CREATED',
    category: 'student_account',
    summary: 'Created standard local account "arun6a" (Class 6A · Arun) on PC-01 (simulated; password never stored)',
    outcome: 'success',
    timestampIso: daysAgo(5),
    targetComputer: 'PC-01',
    targetUsername: 'arun6a',
    admissionNumber: 'ADM-2026-001',
    metadata: { accountType: 'standard_local', passwordStored: false, profilePath: 'C:\\Users\\arun6a' },
  },
  {
    id: 'log-2',
    actorName: 'Ramesh Kumar',
    actorRole: 'SUPER_ADMIN',
    action: 'STUDENT_ACCOUNT_CREATED',
    category: 'student_account',
    summary: 'Created standard local account "ravi7a" (Class 7A · Ravi) on PC-01 (simulated; separate profile)',
    outcome: 'success',
    timestampIso: daysAgo(5),
    targetComputer: 'PC-01',
    targetUsername: 'ravi7a',
    admissionNumber: 'ADM-2026-002',
    metadata: { accountType: 'standard_local', passwordStored: false, profilePath: 'C:\\Users\\ravi7a' },
  },
  {
    id: 'log-3',
    actorName: 'Ramesh Kumar',
    actorRole: 'SUPER_ADMIN',
    action: 'STUDENT_ACCOUNT_CREATED',
    category: 'student_account',
    summary: 'Created standard local account "priya8a" (Class 8A · Priya) on PC-01 (simulated; separate profile)',
    outcome: 'success',
    timestampIso: daysAgo(5),
    targetComputer: 'PC-01',
    targetUsername: 'priya8a',
    admissionNumber: 'ADM-2026-003',
    metadata: { accountType: 'standard_local', passwordStored: false, profilePath: 'C:\\Users\\priya8a' },
  },
  {
    id: 'log-4',
    actorName: 'Ramesh Kumar',
    actorRole: 'SUPER_ADMIN',
    action: 'COMPUTER_REASSIGNED',
    category: 'computer_reassign',
    summary: 'Reassigned Kavya (ADM-2026-009) from PC-03 to PC-04; old profile C:\\Users\\kavya8b preserved (not deleted)',
    outcome: 'success',
    timestampIso: daysAgo(2),
    targetComputer: 'PC-04',
    targetUsername: 'kavya8b',
    admissionNumber: 'ADM-2026-009',
    metadata: { fromComputer: 'PC-03', toComputer: 'PC-04', oldProfilePreserved: true, passwordStored: false },
  },
  {
    id: 'log-5',
    actorName: 'Ramesh Kumar',
    actorRole: 'SUPER_ADMIN',
    action: 'PASSWORD_RESET',
    category: 'password_reset',
    summary: 'Dispatched transient password reset for "priya8a" on PC-01 (simulated; password redacted & not stored)',
    outcome: 'success',
    timestampIso: daysAgo(1),
    targetComputer: 'PC-01',
    targetUsername: 'priya8a',
    admissionNumber: 'ADM-2026-003',
    metadata: { passwordStored: false, credentialsRedacted: true },
  },
  {
    id: 'log-6',
    actorName: 'Priya Nair',
    actorRole: 'TEACHER',
    action: 'ACCOUNT_DISABLED',
    category: 'account_status',
    summary: 'Disabled local account "dev6b" on PC-09 (profile files preserved)',
    outcome: 'success',
    timestampIso: hoursAgo(8),
    targetComputer: 'PC-09',
    targetUsername: 'dev6b',
    admissionNumber: 'ADM-2026-017',
    metadata: { newStatus: 'disabled', filesPreserved: true },
  },
  {
    id: 'log-7',
    actorName: 'Enrollment Gateway',
    actorRole: 'LAB_ASSISTANT',
    action: 'ENROLLMENT_REQUESTED',
    category: 'enrollment',
    summary: 'Authenticated enrollment request received from PC-32 (pending admin approval)',
    outcome: 'partial',
    timestampIso: minsAgo(16),
    targetComputer: 'PC-32',
    metadata: { fingerprint: 'A4F9:12C0:77E1:9B3D', requiresApproval: true },
  },
  {
    id: 'log-8',
    actorName: 'Ramesh Kumar',
    actorRole: 'SUPER_ADMIN',
    action: 'POLICY_FAIL',
    category: 'policy',
    summary: 'PC-23 failed policy acknowledgment — outdated client v0.9.4',
    outcome: 'failed',
    timestampIso: minsAgo(19),
    targetComputer: 'PC-23',
    targetCount: 1,
  },
];

export const INITIAL_NOTIFICATIONS: NotificationItem[] = [
  { id: 'notif-1', severity: 'warning', title: '1 Device Awaiting Enrollment Approval', message: 'PC-32 submitted an authenticated enrollment request.', computerName: 'PC-32', read: false, timestampIso: minsAgo(16) },
  { id: 'notif-2', severity: 'warning', title: 'PC-07 Account Provisioning Queued', message: 'Account "harsh11a" will provision when PC-07 reconnects.', computerName: 'PC-07', read: false, timestampIso: minsAgo(40) },
  { id: 'notif-3', severity: 'info', title: 'Simulation Mode Active', message: 'No live computers are modified during development.', read: true, timestampIso: hoursAgo(4) },
];

export const PERMISSION_DEFAULT_LABELS: Record<PermissionKey, string> = {
  internet: 'Internet Access',
  websites: 'Approved Websites',
  applications: 'Approved Applications',
  usb_storage: 'USB Storage',
  software_install: 'Software Install',
  file_downloads: 'File Downloads',
  printing: 'Printing',
  bluetooth: 'Bluetooth',
  windows_settings: 'Windows Settings',
  shared_folders: 'Shared Folders',
};
