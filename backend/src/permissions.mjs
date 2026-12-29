/**
 * Canonical RBAC Permission Catalog for SMBM LAB MANAGER.
 * Single source of truth enforced strictly on the backend.
 *
 * - System Management permissions (plus Delete Usage History) are strictly Super Admin-exclusive.
 * - Unfinished Classroom Management features are explicitly marked implemented=false and disabled.
 */
export const PERMISSION_CATALOG = [
  // COMPUTER MANAGEMENT
  {
    key: 'computers.view',
    category: 'COMPUTER MANAGEMENT',
    label: 'View Computers',
    description: 'View enrolled computers, online/offline status, and hardware summaries.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },
  {
    key: 'computers.add',
    category: 'COMPUTER MANAGEMENT',
    label: 'Add Computers',
    description: 'Register manual computers and generate single-use enrollment codes.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },
  {
    key: 'computers.remove',
    category: 'COMPUTER MANAGEMENT',
    label: 'Remove Computers',
    description: 'Delete revoked or retired computer records while preserving student history.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'computers.bulk_enroll',
    category: 'COMPUTER MANAGEMENT',
    label: 'Bulk Enrollment',
    description: 'Create bulk enrollment batches, download packages, and bulk-approve devices.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'computers.revoke',
    category: 'COMPUTER MANAGEMENT',
    label: 'Revoke Computers',
    description: 'Revoke enrolled client certificates/tokens and block future heartbeats.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },

  // STUDENT MANAGEMENT
  {
    key: 'students.create',
    category: 'STUDENT MANAGEMENT',
    label: 'Create Students',
    description: 'Create student local account records and submit provisioning jobs.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },
  {
    key: 'students.edit',
    category: 'STUDENT MANAGEMENT',
    label: 'Edit Students',
    description: 'Update student name, admission number, class, or section details.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },
  {
    key: 'students.disable',
    category: 'STUDENT MANAGEMENT',
    label: 'Disable Students',
    description: 'Enable or disable managed standard local Windows student accounts.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },
  {
    key: 'students.reset_password',
    category: 'STUDENT MANAGEMENT',
    label: 'Reset Student Passwords',
    description: 'Issue one-time temporary password resets (never stored in database).',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },
  {
    key: 'students.assign_computer',
    category: 'STUDENT MANAGEMENT',
    label: 'Assign Computers',
    description: 'Assign or reassign students to a single fixed lab computer (preserves old profiles).',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },

  // CLASSROOM MANAGEMENT (Unavailable in current build — disabled honestly)
  {
    key: 'classroom.screen_monitoring',
    category: 'CLASSROOM MANAGEMENT',
    label: 'Screen Monitoring',
    description: 'View live authorized classroom workstation thumbnails and HD zoom over school LAN (audited & transparent).',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'classroom.screen_lock',
    category: 'CLASSROOM MANAGEMENT',
    label: 'Screen Lock and Unlock',
    description: 'Remotely display or dismiss an authorized attention lock overlay on student PCs.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'classroom.power_control',
    category: 'CLASSROOM MANAGEMENT',
    label: 'Restart and Shutdown',
    description: 'Send audited remote restart or shutdown commands to lab PCs with a 30-second student warning.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'classroom.internet_restrict',
    category: 'CLASSROOM MANAGEMENT',
    label: 'Internet Restrictions',
    description: 'Block or restore external internet access per computer while preserving school LAN connectivity.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'classroom.usb_restrict',
    category: 'CLASSROOM MANAGEMENT',
    label: 'USB Restrictions',
    description: 'Disable or enable removable USB storage drives without affecting keyboards or mice.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'classroom.app_restrict',
    category: 'CLASSROOM MANAGEMENT',
    label: 'Application Restrictions',
    description: 'Block specific approved-list executable names (e.g., games or chat apps) on lab PCs.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'classroom.website_restrict',
    category: 'CLASSROOM MANAGEMENT',
    label: 'Website Restrictions',
    description: 'Block specific website domains per computer via a reversible managed hosts block.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'classroom.file_share',
    category: 'CLASSROOM MANAGEMENT',
    label: 'File and Folder Share',
    description: 'Push images, PDFs, documents, and ZIP folders directly to student Desktop Lab Files.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },
  {
    key: 'classroom.collect_work',
    category: 'CLASSROOM MANAGEMENT',
    label: 'Collect Student Work',
    description: 'Request, filter, and download student work organized by date, class, computer, and name.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: true,
  },

  // REPORTS
  {
    key: 'reports.view_history',
    category: 'REPORTS',
    label: 'View History',
    description: 'View ordinary usage history and operational event logs.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'reports.export',
    category: 'REPORTS',
    label: 'Export Reports',
    description: 'Export CSV reports from permitted views.',
    implemented: true,
    superAdminExclusive: false,
    defaultLabAdmin: false,
  },
  {
    key: 'reports.delete_history',
    category: 'REPORTS',
    label: 'Delete Usage History',
    description: 'Delete ordinary usage history (protected security audit logs remain untouched).',
    implemented: true,
    superAdminExclusive: true,
    defaultLabAdmin: false,
  },

  // SYSTEM MANAGEMENT (Super Admin Exclusive)
  {
    key: 'system.admin_management',
    category: 'SYSTEM MANAGEMENT',
    label: 'Admin Management',
    description: 'Create, edit, disable, reset passwords, assign permissions, and manage sessions for Lab Admins.',
    implemented: true,
    superAdminExclusive: true,
    defaultLabAdmin: false,
  },
  {
    key: 'system.server_config',
    category: 'SYSTEM MANAGEMENT',
    label: 'Server Configuration',
    description: 'Modify server heartbeat intervals, timeouts, session timeout, and enrollment TTL.',
    implemented: true,
    superAdminExclusive: true,
    defaultLabAdmin: false,
  },
  {
    key: 'system.db_backup',
    category: 'SYSTEM MANAGEMENT',
    label: 'Database Backup',
    description: 'Export encrypted backups of the SQLite database and server configuration.',
    implemented: true,
    superAdminExclusive: true,
    defaultLabAdmin: false,
  },
  {
    key: 'system.db_restore',
    category: 'SYSTEM MANAGEMENT',
    label: 'Database Restore',
    description: 'Validate and stage encrypted backup restoration on an Admin PC.',
    implemented: true,
    superAdminExclusive: true,
    defaultLabAdmin: false,
  },
  {
    key: 'system.server_migration',
    category: 'SYSTEM MANAGEMENT',
    label: 'Server Migration',
    description: 'Transfer server identity, TLS certificate plan, and enrolled devices to a replacement Admin PC.',
    implemented: true,
    superAdminExclusive: true,
    defaultLabAdmin: false,
  },
];

export const PERMISSION_MAP = new Map(PERMISSION_CATALOG.map((p) => [p.key, p]));

export const DEFAULT_LAB_ADMIN_PERMISSIONS = PERMISSION_CATALOG.filter(
  (p) => p.defaultLabAdmin && p.implemented && !p.superAdminExclusive,
).map((p) => p.key);

export const ALL_SUPER_ADMIN_PERMISSIONS = PERMISSION_CATALOG.filter((p) => p.implemented).map((p) => p.key);

export const ROLE_IDS = {
  SUPER_ADMIN: 'role_super_admin',
  LAB_ADMIN: 'role_lab_admin',
};

export function validateLabAdminPermissionList(keys) {
  if (!Array.isArray(keys)) return { error: 'Permissions must be an array of permission keys.' };
  const unique = [...new Set(keys.map((k) => String(k).trim()).filter(Boolean))];
  for (const key of unique) {
    const meta = PERMISSION_MAP.get(key);
    if (!meta) return { error: `Unknown permission key: ${key}` };
    if (meta.superAdminExclusive) {
      return { error: `Permission "${meta.label}" is exclusive to Super Admin and cannot be assigned to Lab Admin.` };
    }
    if (!meta.implemented) {
      return { error: `Permission "${meta.label}" is not yet available in this build and cannot be enabled.` };
    }
  }
  return { permissions: unique };
}
