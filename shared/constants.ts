import type { PermissionMeta, RoleKey } from './types';

export const APP_VERSION = '1.4.0';
export const DEFAULT_STUDENT_COUNT = 31;

export const CLASS_OPTIONS = ['6', '7', '8', '9', '10', '11', '12'] as const;
export const SECTION_OPTIONS = ['A', 'B', 'C', 'D'] as const;

export const RESERVED_WINDOWS_USERNAMES = new Set([
  'administrator',
  'guest',
  'defaultaccount',
  'wdagutilityaccount',
  'system',
  'local service',
  'network service',
  'public',
  'all users',
  'default',
  'default user',
  'admin',
  'root',
]);

export const FORBIDDEN_ALL_COMPUTER_TOKENS = new Set([
  'all',
  'all computers',
  'all_computers',
  'all-computers',
  'every',
  'any',
  '*',
  'broadcast',
  'lab',
  'entire lab',
]);

export const PERMISSION_CATALOG: PermissionMeta[] = [
  {
    key: 'internet',
    label: 'Internet Access',
    description: 'Outbound internet connectivity for student seats',
    mechanism: 'Windows Firewall / LAN Gateway Policy',
    skuRequirement: 'Windows 11 Pro (LAN gateway recommended)',
  },
  {
    key: 'websites',
    label: 'Approved Websites',
    description: 'URL allowlist/blocklist inside managed browsers',
    mechanism: 'Edge & Chrome Enterprise Policies (ADMX)',
    skuRequirement: 'Windows 11 Pro (Browser-level; DNS filter for network-wide)',
  },
  {
    key: 'applications',
    label: 'Approved Applications',
    description: 'Restrict execution to classroom-approved binaries',
    mechanism: 'Microsoft AppLocker / WDAC',
    skuRequirement: 'Full AppLocker GPO requires Edu/Ent SKU; audit/WDAC on Pro',
  },
  {
    key: 'usb_storage',
    label: 'USB Storage Access',
    description: 'Removable flash drives and external storage devices',
    mechanism: 'USBSTOR / Device Installation Restrictions',
    skuRequirement: 'Windows 11 Pro + Management Service',
  },
  {
    key: 'software_install',
    label: 'Software Installation',
    description: 'Prevent unauthorized installers and setup executables',
    mechanism: 'Standard User Account + Installer Policy',
    skuRequirement: 'Windows 11 Pro (Student must be Standard User)',
  },
  {
    key: 'file_downloads',
    label: 'File Downloads',
    description: 'Control browser downloads and save locations',
    mechanism: 'Managed Browser DownloadRestrictions Policy',
    skuRequirement: 'Windows 11 Pro (Edge/Chrome)',
  },
  {
    key: 'printing',
    label: 'Printing',
    description: 'Access to lab network and local printers',
    mechanism: 'Print Spooler / Printer Policy',
    skuRequirement: 'Windows 11 Pro + Management Service',
  },
  {
    key: 'bluetooth',
    label: 'Bluetooth',
    description: 'Bluetooth radio pairing and file transfer',
    mechanism: 'Device / Bluetooth Policy CSP',
    skuRequirement: 'Windows 11 Pro + Management Service',
  },
  {
    key: 'windows_settings',
    label: 'Windows Settings Access',
    description: 'Control Panel and sensitive OS setting pages',
    mechanism: 'SettingsPageVisibility Policy',
    skuRequirement: 'Windows 11 Pro + Management Service',
  },
  {
    key: 'shared_folders',
    label: 'Shared Folder Access',
    description: 'LAN SMB shares outside designated classroom folders',
    mechanism: 'Windows Firewall SMB / Share ACL',
    skuRequirement: 'Windows 11 Pro + LAN Policy',
  },
];

export const ROLE_DEFINITIONS: Record<
  RoleKey,
  { label: string; badge: string; description: string; capabilities: string[] }
> = {
  SUPER_ADMIN: {
    label: 'Super Admin',
    badge: 'Full Access',
    description: 'Full authorized lab management, local account provisioning, device enrollment, policies, and audit logs.',
    capabilities: [
      'Approve or revoke authenticated Windows client enrollments',
      'Create, reset password, enable/disable, and reassign student local accounts',
      'Import student rosters via Excel with validation',
      'Configure policies, classroom modes, and security settings',
    ],
  },
  TEACHER: {
    label: 'Teacher',
    badge: 'Classroom Control',
    description: 'Manage classroom modes, view assigned students per PC, and approve temporary access requests.',
    capabilities: [
      'View computers and assigned students by class & section',
      'Switch classroom modes and apply lab policies',
      'Approve or reject temporary student access requests',
      'Export sanitized history and attendance summaries',
    ],
  },
  LAB_ASSISTANT: {
    label: 'Lab Assistant',
    badge: 'Operations',
    description: 'Monitor system health, enrolled devices, preserved profiles, and troubleshooting history.',
    capabilities: [
      'Inspect device specs, client versions, and enrollment status',
      'View assigned student accounts and preserved profiles per PC',
      'Verify account provisioning sync states',
      'Cannot modify global security policies or device trust keys',
    ],
  },
  STUDENT: {
    label: 'Student',
    badge: 'Standard User',
    description: 'Signs in via Windows native login with a separate standard local user profile on one assigned PC.',
    capabilities: [
      'Standard local account on exactly one assigned computer',
      'Separate Windows user profile preserving personal files',
      'No administrative or software installation privileges',
      'Zero shared passwords or roaming domain dependencies',
    ],
  },
};

export const SOCKET_EVENTS = {
  DEVICE_CONNECTED: 'device:connected',
  DEVICE_DISCONNECTED: 'device:disconnected',
  DEVICE_HEARTBEAT: 'device:heartbeat',
  METRICS_UPDATED: 'device:metrics_updated',
  ENROLLMENT_REQUESTED: 'enrollment:requested',
  ENROLLMENT_APPROVED: 'enrollment:approved',
  ENROLLMENT_REVOKED: 'enrollment:revoked',
  ACCOUNT_PROVISION_REQUESTED: 'account:provision_requested',
  ACCOUNT_PROVISIONED: 'account:provisioned',
  ACCOUNT_PROVISION_FAILED: 'account:provision_failed',
  ACCOUNT_PASSWORD_RESET: 'account:password_reset',
  ACCOUNT_STATUS_CHANGED: 'account:status_changed',
  ACCOUNT_PROFILE_PRESERVED: 'account:profile_preserved',
  POLICY_ASSIGNED: 'policy:assigned',
  POLICY_APPLIED: 'policy:applied',
  POLICY_FAILED: 'policy:failed',
  POLICY_UNSUPPORTED: 'policy:unsupported',
  ACCESS_REQUESTED: 'access:requested',
  ACCESS_APPROVED: 'access:approved',
  ACCESS_REJECTED: 'access:rejected',
  ACCESS_EXPIRED: 'access:expired',
} as const;
