import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  hashPasswordArgon2id,
  verifyPasswordWithUpgrade,
  sha256Hex as securitySha256Hex,
} from './security.mjs';
import {
  PERMISSION_CATALOG,
  ROLE_IDS,
  DEFAULT_LAB_ADMIN_PERMISSIONS,
  ALL_SUPER_ADMIN_PERMISSIONS,
} from './permissions.mjs';

const SECRET_KEYS = new Set([
  'password',
  'temporarypassword',
  'newpassword',
  'confirmpassword',
  'currentpassword',
  'reauthpassword',
  'backuppassphrase',
  'passphrase',
  'passwordhash',
  'token',
  'devicetoken',
  'rawtoken',
  'batchtoken',
  'enrollmentcode',
  'rawcode',
  'recoverycode',
  'recoverycodes',
  'totpcode',
  'totpsecret',
  'totpsecretenc',
  'csrftoken',
  'ownertoken',
  'secret',
]);

export function redactSecrets(input) {
  if (!input || typeof input !== 'object') return input;
  if (Array.isArray(input)) return input.map(redactSecrets);
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (SECRET_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object') {
      out[k] = redactSecrets(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function sha256Hex(value) {
  return securitySha256Hex(value);
}

export function hashPassword(password) {
  return hashPasswordArgon2id(password);
}

export function verifyPassword(password, storedHash) {
  return verifyPasswordWithUpgrade(password, storedHash).valid;
}

export { verifyPasswordWithUpgrade };

/**
 * Non-destructive migration so removing a computer record (e.g., revoked VIVEK-PC)
 * NEVER hits SQLITE_CONSTRAINT_FOREIGNKEY and ALWAYS preserves student records and job history.
 */
function migrateNullableComputerFks(db) {
  const stuCols = db.prepare('PRAGMA table_info(student_accounts)').all();
  const stuAssignedCol = stuCols.find((c) => c.name === 'assigned_computer_id');
  const hasLastHost = stuCols.some((c) => c.name === 'last_assigned_hostname');

  const jobCols = db.prepare('PRAGMA table_info(account_provisioning_jobs)').all();
  const jobPcCol = jobCols.find((c) => c.name === 'computer_id');

  const needsStuRebuild = stuAssignedCol && stuAssignedCol.notnull === 1;
  const needsJobRebuild = jobPcCol && jobPcCol.notnull === 1;

  if (!needsStuRebuild && !needsJobRebuild && hasLastHost) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE;');

    if (needsStuRebuild) {
      db.exec(`
        CREATE TABLE student_accounts_new (
          id TEXT PRIMARY KEY,
          admission_number TEXT NOT NULL UNIQUE COLLATE NOCASE,
          student_name TEXT NOT NULL,
          class_name TEXT NOT NULL,
          section TEXT NOT NULL,
          username TEXT NOT NULL COLLATE NOCASE,
          assigned_computer_id TEXT,
          last_assigned_hostname TEXT,
          account_type TEXT NOT NULL DEFAULT 'standard_local' CHECK(account_type = 'standard_local'),
          windows_native_login INTEGER NOT NULL DEFAULT 1 CHECK(windows_native_login = 1),
          account_status TEXT NOT NULL DEFAULT 'active' CHECK(account_status IN ('active', 'disabled')),
          provisioning_status TEXT NOT NULL DEFAULT 'pending',
          profile_path TEXT NOT NULL,
          must_change_password INTEGER NOT NULL DEFAULT 1,
          last_password_reset_at TEXT,
          last_result_message TEXT,
          last_result_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(assigned_computer_id, username),
          FOREIGN KEY (assigned_computer_id) REFERENCES computers(id) ON DELETE SET NULL
        );

        INSERT INTO student_accounts_new
          (id, admission_number, student_name, class_name, section, username, assigned_computer_id,
           last_assigned_hostname, account_type, windows_native_login, account_status,
           provisioning_status, profile_path, must_change_password, last_password_reset_at,
           last_result_message, last_result_at, created_at, updated_at)
        SELECT
          s.id, s.admission_number, s.student_name, s.class_name, s.section, s.username, s.assigned_computer_id,
          c.hostname, s.account_type, s.windows_native_login, s.account_status,
          s.provisioning_status, s.profile_path, s.must_change_password, s.last_password_reset_at,
          s.last_result_message, s.last_result_at, s.created_at, s.updated_at
        FROM student_accounts s
        LEFT JOIN computers c ON c.id = s.assigned_computer_id;

        DROP TABLE student_accounts;
        ALTER TABLE student_accounts_new RENAME TO student_accounts;
      `);
    } else if (!hasLastHost) {
      db.exec('ALTER TABLE student_accounts ADD COLUMN last_assigned_hostname TEXT;');
    }

    if (needsJobRebuild) {
      db.exec(`
        CREATE TABLE account_provisioning_jobs_new (
          id TEXT PRIMARY KEY,
          student_id TEXT NOT NULL,
          computer_id TEXT,
          hostname TEXT NOT NULL,
          action TEXT NOT NULL CHECK(action IN ('create_standard_local_user', 'reset_password', 'enable_account', 'disable_account')),
          admission_number TEXT NOT NULL,
          student_name TEXT NOT NULL,
          username TEXT NOT NULL,
          must_change_password INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'claimed', 'succeeded', 'dry_run_succeeded', 'failed', 'expired', 'cancelled')),
          execution_mode TEXT,
          result_message TEXT,
          error_code TEXT,
          password_stored INTEGER NOT NULL DEFAULT 0 CHECK(password_stored = 0),
          expires_at TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          claimed_at TEXT,
          completed_at TEXT,
          FOREIGN KEY (student_id) REFERENCES student_accounts(id),
          FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE SET NULL
        );

        INSERT INTO account_provisioning_jobs_new
          (id, student_id, computer_id, hostname, action, admission_number, student_name, username,
           must_change_password, status, execution_mode, result_message, error_code, password_stored,
           expires_at, created_by, created_at, claimed_at, completed_at)
        SELECT
          id, student_id, computer_id, hostname, action, admission_number, student_name, username,
          must_change_password, status, execution_mode, result_message, error_code, password_stored,
          expires_at, created_by, created_at, claimed_at, completed_at
        FROM account_provisioning_jobs;

        DROP TABLE account_provisioning_jobs;
        ALTER TABLE account_provisioning_jobs_new RENAME TO account_provisioning_jobs;
      `);
    }

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

/**
 * Non-destructive migration making account_provisioning_jobs.student_id nullable
 * with ON DELETE SET NULL so Super Admin can delete a student record while
 * preserving completed/pending provisioning job history if desired.
 */
function migrateNullableStudentJobFk(db) {
  const jobCols = db.prepare('PRAGMA table_info(account_provisioning_jobs)').all();
  const stuIdCol = jobCols.find((c) => c.name === 'student_id');
  const fks = db.prepare('PRAGMA foreign_key_list(account_provisioning_jobs)').all();
  const stuFk = fks.find((fk) => fk.from === 'student_id');
  const alreadyMigrated =
    stuIdCol && stuIdCol.notnull === 0 && stuFk && String(stuFk.on_delete).toUpperCase() === 'SET NULL';
  if (alreadyMigrated) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE;');
    db.exec(`
      CREATE TABLE account_provisioning_jobs_new (
        id TEXT PRIMARY KEY,
        student_id TEXT,
        computer_id TEXT,
        hostname TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('create_standard_local_user', 'reset_password', 'enable_account', 'disable_account')),
        admission_number TEXT NOT NULL,
        student_name TEXT NOT NULL,
        username TEXT NOT NULL,
        must_change_password INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'claimed', 'succeeded', 'dry_run_succeeded', 'failed', 'expired', 'cancelled')),
        execution_mode TEXT,
        result_message TEXT,
        error_code TEXT,
        password_stored INTEGER NOT NULL DEFAULT 0 CHECK(password_stored = 0),
        expires_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        claimed_at TEXT,
        completed_at TEXT,
        FOREIGN KEY (student_id) REFERENCES student_accounts(id) ON DELETE SET NULL,
        FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE SET NULL
      );

      INSERT INTO account_provisioning_jobs_new
        (id, student_id, computer_id, hostname, action, admission_number, student_name, username,
         must_change_password, status, execution_mode, result_message, error_code, password_stored,
         expires_at, created_by, created_at, claimed_at, completed_at)
      SELECT
        id, student_id, computer_id, hostname, action, admission_number, student_name, username,
        must_change_password, status, execution_mode, result_message, error_code, password_stored,
        expires_at, created_by, created_at, claimed_at, completed_at
      FROM account_provisioning_jobs;

      DROP TABLE account_provisioning_jobs;
      ALTER TABLE account_provisioning_jobs_new RENAME TO account_provisioning_jobs;
    `);
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

/**
 * Non-destructive migration enabling Bulk Enrollment requests (nullable enrollment_code_id + batch ID).
 * Preserves all existing single-device enrollment_requests rows untouched.
 */
function migrateBulkEnrollmentColumns(db) {
  const cols = db.prepare('PRAGMA table_info(enrollment_requests)').all();
  const codeCol = cols.find((c) => c.name === 'enrollment_code_id');
  const hasBatchCol = cols.some((c) => c.name === 'enrollment_batch_id');
  if (codeCol && codeCol.notnull === 0 && hasBatchCol) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE;');
    db.exec(`
      CREATE TABLE enrollment_requests_new (
        id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        ip_address TEXT NOT NULL,
        windows_version TEXT NOT NULL,
        client_version TEXT NOT NULL,
        device_uuid TEXT NOT NULL UNIQUE,
        pending_token_hash TEXT NOT NULL UNIQUE,
        public_key_fingerprint TEXT,
        enrollment_code_id TEXT,
        enrollment_batch_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        requested_at TEXT NOT NULL,
        reviewed_at TEXT,
        reviewed_by TEXT,
        notes TEXT,
        FOREIGN KEY (enrollment_code_id) REFERENCES enrollment_codes(id),
        FOREIGN KEY (enrollment_batch_id) REFERENCES enrollment_batches(id)
      );

      INSERT INTO enrollment_requests_new
        (id, hostname, ip_address, windows_version, client_version, device_uuid, pending_token_hash,
         public_key_fingerprint, enrollment_code_id, enrollment_batch_id, status, requested_at,
         reviewed_at, reviewed_by, notes)
      SELECT
        id, hostname, ip_address, windows_version, client_version, device_uuid, pending_token_hash,
        public_key_fingerprint, enrollment_code_id, ${hasBatchCol ? 'enrollment_batch_id' : 'NULL'},
        status, requested_at, reviewed_at, reviewed_by, notes
      FROM enrollment_requests;

      DROP TABLE enrollment_requests;
      ALTER TABLE enrollment_requests_new RENAME TO enrollment_requests;
    `);
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function addColumnIfMissing(db, tableName, colName, colDef) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!cols.some((c) => c.name === colName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${colDef};`);
  }
}

/**
 * Non-destructive RBAC, Session Security, Audit Log, Recovery Code, and Server Identity migration.
 * Preserves ALL existing admin accounts, computers, students, profiles, jobs, and history rows.
 * Existing pre-RBAC admins receive is_primary_super_admin = 0 so the server enforces
 * explicit authenticated + local server-owner confirmation to upgrade into primary Super Admin.
 */
function migrateRbacSchema(db) {
  // Extend admin_users non-destructively
  addColumnIfMissing(db, 'admin_users', 'email', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'role_id', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(db, 'admin_users', 'is_primary_super_admin', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'admin_users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'admin_users', 'totp_secret_enc', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'last_login_at', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'last_login_ip', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'password_changed_at', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'updated_at', 'TEXT');
  // Lab Admin assigned workstation / IP login restriction (independent of Server Management & student assignments)
  addColumnIfMissing(db, 'admin_users', 'assigned_computer_id', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'assigned_computer_name', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'assigned_ip_address', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'assigned_device_uuid', 'TEXT');
  addColumnIfMissing(db, 'admin_users', 'restrict_to_assigned_computer', 'INTEGER NOT NULL DEFAULT 0');

  // Extend admin_sessions non-destructively
  addColumnIfMissing(db, 'admin_sessions', 'csrf_token_hash', 'TEXT');
  addColumnIfMissing(db, 'admin_sessions', 'device_info', 'TEXT');
  addColumnIfMissing(db, 'admin_sessions', 'ip_address', 'TEXT');
  addColumnIfMissing(db, 'admin_sessions', 'last_activity_at', 'TEXT');
  addColumnIfMissing(db, 'admin_sessions', 'reauth_until', 'TEXT');
  addColumnIfMissing(db, 'admin_sessions', 'revoked_at', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      is_system INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permissions (
      key TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      is_implemented INTEGER NOT NULL DEFAULT 1,
      super_admin_exclusive INTEGER NOT NULL DEFAULT 0,
      default_lab_admin INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS admin_permissions (
      user_id TEXT NOT NULL,
      permission_key TEXT NOT NULL,
      granted_by TEXT,
      granted_at TEXT NOT NULL,
      PRIMARY KEY (user_id, permission_key),
      FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE,
      FOREIGN KEY (permission_key) REFERENCES permissions(key) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS recovery_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code_salt TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      code_preview TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE
    );

    -- Protected, append-only security audit log (NEVER cleared by usage history deletion)
    CREATE TABLE IF NOT EXISTS security_audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      target_computer TEXT,
      ip_address TEXT,
      outcome TEXT NOT NULL CHECK(outcome IN ('success', 'partial', 'failed')),
      summary TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_attempts (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      success INTEGER NOT NULL,
      reason TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS server_identity (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      server_uuid TEXT NOT NULL UNIQUE,
      server_name TEXT NOT NULL,
      active_epoch INTEGER NOT NULL DEFAULT 1,
      migration_status TEXT NOT NULL DEFAULT 'active',
      last_backup_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const now = new Date().toISOString();

  // Seed system roles (idempotent)
  const upsertRole = db.prepare(`
    INSERT INTO roles (id, name, label, description, is_system, created_at)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      description = excluded.description
  `);
  upsertRole.run(
    ROLE_IDS.SUPER_ADMIN,
    'SUPER_ADMIN',
    'Super Admin',
    'Full administrative authority including Lab Admin management, security audit logs, system configuration, backups, and server migration.',
    now,
  );
  upsertRole.run(
    ROLE_IDS.LAB_ADMIN,
    'LAB_ADMIN',
    'Lab Admin',
    'Delegated laboratory administrator governed by granular permissions assigned by the Super Admin.',
    now,
  );

  // Sync canonical permission catalog (idempotent)
  const upsertPerm = db.prepare(`
    INSERT INTO permissions (key, category, label, description, is_implemented, super_admin_exclusive, default_lab_admin)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      category = excluded.category,
      label = excluded.label,
      description = excluded.description,
      is_implemented = excluded.is_implemented,
      super_admin_exclusive = excluded.super_admin_exclusive,
      default_lab_admin = excluded.default_lab_admin
  `);
  for (const p of PERMISSION_CATALOG) {
    upsertPerm.run(
      p.key,
      p.category,
      p.label,
      p.description,
      p.implemented ? 1 : 0,
      p.superAdminExclusive ? 1 : 0,
      p.defaultLabAdmin ? 1 : 0,
    );
  }

  // Backfill role_id for any existing pre-RBAC admins without overwriting role/credentials
  db.prepare(`UPDATE admin_users SET role_id = ? WHERE role_id IS NULL AND role = 'SUPER_ADMIN'`).run(
    ROLE_IDS.SUPER_ADMIN,
  );
  db.prepare(`UPDATE admin_users SET role_id = ? WHERE role_id IS NULL AND role != 'SUPER_ADMIN'`).run(
    ROLE_IDS.LAB_ADMIN,
  );
  db.prepare(`UPDATE admin_users SET updated_at = COALESCE(updated_at, created_at)`).run();

  // Seed unique server identity row (never changes existing UUID!)
  const existingIdentity = db.prepare('SELECT id FROM server_identity WHERE id = 1').get();
  if (!existingIdentity) {
    db.prepare(
      `INSERT INTO server_identity (id, server_uuid, server_name, active_epoch, migration_status, created_at, updated_at)
       VALUES (1, ?, ?, 1, 'active', ?, ?)`,
    ).run(`srv-${crypto.randomUUID()}`, os.hostname(), now, now);
  }
}

/**
 * Real persistent SQLite database using built-in Node.js node:sqlite.
 * All migrations are strictly non-destructive so existing enrolled computers,
 * students, provisioning jobs, preserved profiles, and history logs remain intact.
 *
 * SECURITY INVARIANT:
 * Student Windows passwords NEVER have a column in SQLite and are NEVER logged.
 */
export function openDatabase(dbPath, defaults) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS computers (
      id TEXT PRIMARY KEY,
      hostname TEXT NOT NULL UNIQUE COLLATE NOCASE,
      ip_address TEXT NOT NULL,
      group_id TEXT NOT NULL DEFAULT 'Unassigned',
      source TEXT NOT NULL,
      enrollment_status TEXT NOT NULL,
      device_uuid TEXT UNIQUE,
      device_token_hash TEXT UNIQUE,
      public_key_fingerprint TEXT,
      windows_version TEXT,
      client_version TEXT,
      online_status TEXT NOT NULL DEFAULT 'offline',
      last_connected_at TEXT,
      last_heartbeat_at TEXT,
      enrolled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS enrollment_codes (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      code_hash TEXT NOT NULL UNIQUE,
      code_preview TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_request_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS enrollment_batches (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      token_preview TEXT NOT NULL,
      max_computers INTEGER NOT NULL CHECK(max_computers >= 1 AND max_computers <= 200),
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'exhausted', 'expired', 'cancelled')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      cancelled_at TEXT
    );

    CREATE TABLE IF NOT EXISTS enrollment_requests (
      id TEXT PRIMARY KEY,
      hostname TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      windows_version TEXT NOT NULL,
      client_version TEXT NOT NULL,
      device_uuid TEXT NOT NULL UNIQUE,
      pending_token_hash TEXT NOT NULL UNIQUE,
      public_key_fingerprint TEXT,
      enrollment_code_id TEXT,
      enrollment_batch_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      requested_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewed_by TEXT,
      notes TEXT,
      FOREIGN KEY (enrollment_code_id) REFERENCES enrollment_codes(id),
      FOREIGN KEY (enrollment_batch_id) REFERENCES enrollment_batches(id)
    );

    -- Phase 2: Fixed Computer Assignment Student Accounts (NO password column!)
    -- Nullable assigned_computer_id preserves student records if a revoked computer is removed.
    CREATE TABLE IF NOT EXISTS student_accounts (
      id TEXT PRIMARY KEY,
      admission_number TEXT NOT NULL UNIQUE COLLATE NOCASE,
      student_name TEXT NOT NULL,
      class_name TEXT NOT NULL,
      section TEXT NOT NULL,
      username TEXT NOT NULL COLLATE NOCASE,
      assigned_computer_id TEXT,
      last_assigned_hostname TEXT,
      account_type TEXT NOT NULL DEFAULT 'standard_local' CHECK(account_type = 'standard_local'),
      windows_native_login INTEGER NOT NULL DEFAULT 1 CHECK(windows_native_login = 1),
      account_status TEXT NOT NULL DEFAULT 'active' CHECK(account_status IN ('active', 'disabled')),
      provisioning_status TEXT NOT NULL DEFAULT 'pending',
      profile_path TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      last_password_reset_at TEXT,
      last_result_message TEXT,
      last_result_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(assigned_computer_id, username),
      FOREIGN KEY (assigned_computer_id) REFERENCES computers(id) ON DELETE SET NULL
    );

    -- Append-only ledger ensuring old Windows profiles & files are NEVER auto-deleted
    CREATE TABLE IF NOT EXISTS preserved_profiles (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      admission_number TEXT NOT NULL,
      student_name TEXT NOT NULL,
      class_name TEXT NOT NULL,
      section TEXT NOT NULL,
      username TEXT NOT NULL,
      computer_id TEXT NOT NULL,
      hostname TEXT NOT NULL,
      profile_path TEXT NOT NULL,
      preserved INTEGER NOT NULL DEFAULT 1 CHECK(preserved = 1),
      account_disabled_on_old_pc INTEGER NOT NULL DEFAULT 1,
      moved_to_computer_id TEXT,
      moved_to_hostname TEXT,
      reason TEXT,
      moved_at TEXT NOT NULL
    );

    -- Provisioning job ledger (password_stored CHECK enforces ZERO passwords in SQLite)
    -- Nullable student_id and computer_id preserve job history if a student or revoked computer is removed.
    CREATE TABLE IF NOT EXISTS account_provisioning_jobs (
      id TEXT PRIMARY KEY,
      student_id TEXT,
      computer_id TEXT,
      hostname TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('create_standard_local_user', 'reset_password', 'enable_account', 'disable_account')),
      admission_number TEXT NOT NULL,
      student_name TEXT NOT NULL,
      username TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'claimed', 'succeeded', 'dry_run_succeeded', 'failed', 'expired', 'cancelled')),
      execution_mode TEXT,
      result_message TEXT,
      error_code TEXT,
      password_stored INTEGER NOT NULL DEFAULT 0 CHECK(password_stored = 0),
      expires_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      claimed_at TEXT,
      completed_at TEXT,
      FOREIGN KEY (student_id) REFERENCES student_accounts(id) ON DELETE SET NULL,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS history_logs (
      id TEXT PRIMARY KEY,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      target_computer TEXT,
      outcome TEXT NOT NULL,
      summary TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  migrateNullableComputerFks(db);
  migrateNullableStudentJobFk(db);
  migrateBulkEnrollmentColumns(db);
  migrateRbacSchema(db);

  // Server Management tables: Backup History, Guided Migration Sessions, and IP/Config Rollback History
  db.exec(`
    CREATE TABLE IF NOT EXISTS backup_records (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      backup_type TEXT NOT NULL CHECK(backup_type IN ('database_only', 'full_dr')),
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sqlite_sha256 TEXT NOT NULL,
      includes_private_keys INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready', 'verified', 'failed', 'deleted')),
      notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS migration_sessions (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL DEFAULT 'source' CHECK(direction IN ('source', 'destination')),
      source_server_uuid TEXT NOT NULL,
      source_url TEXT NOT NULL,
      target_ip TEXT,
      target_port INTEGER,
      target_url TEXT,
      target_server_uuid TEXT,
      target_cert_fingerprint TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'paired', 'backup_ready', 'transferring', 'completed', 'failed', 'cancelled', 'rolled_back')),
      selected_categories_json TEXT,
      backup_id TEXT,
      steps_json TEXT,
      summary_json TEXT,
      error_message TEXT,
      started_at TEXT,
      completed_at TEXT,
      duration_ms INTEGER,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS server_config_history (
      id TEXT PRIMARY KEY,
      previous_ip TEXT NOT NULL,
      previous_port INTEGER NOT NULL,
      previous_url TEXT NOT NULL,
      new_ip TEXT NOT NULL,
      new_port INTEGER NOT NULL,
      new_url TEXT NOT NULL,
      cert_fingerprint_sha256 TEXT,
      backup_id TEXT,
      status TEXT NOT NULL DEFAULT 'applied' CHECK(status IN ('applied', 'rolled_back', 'failed')),
      reason TEXT,
      applied_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Software Updates Module: Trusted Ed25519 publishers, signed packages, history & per-computer status
    CREATE TABLE IF NOT EXISTS software_update_trusted_publishers (
      id TEXT PRIMARY KEY,
      publisher_id TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      public_key_pem TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      added_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS software_update_packages (
      id TEXT PRIMARY KEY,
      component TEXT NOT NULL CHECK(component IN ('admin_server', 'student_client')),
      version TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      min_required_version TEXT NOT NULL DEFAULT '0.0.0',
      publisher_id TEXT NOT NULL,
      signature_base64 TEXT NOT NULL,
      manifest_json TEXT NOT NULL,
      release_notes TEXT,
      published_at TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available', 'staged', 'scheduled', 'applied', 'superseded', 'rolled_back', 'rejected')),
      scheduled_for TEXT,
      backup_id TEXT,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(component, version)
    );

    CREATE TABLE IF NOT EXISTS software_update_history (
      id TEXT PRIMARY KEY,
      package_id TEXT,
      component TEXT NOT NULL CHECK(component IN ('admin_server', 'student_client')),
      from_version TEXT,
      to_version TEXT,
      target_computer_id TEXT,
      target_hostname TEXT,
      action TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('success', 'failed')),
      summary TEXT NOT NULL,
      backup_id TEXT,
      performed_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS computer_update_status (
      computer_id TEXT PRIMARY KEY,
      installed_version TEXT NOT NULL,
      target_version TEXT,
      package_id TEXT,
      status TEXT NOT NULL DEFAULT 'up_to_date',
      download_progress INTEGER NOT NULL DEFAULT 0,
      install_progress INTEGER NOT NULL DEFAULT 0,
      rollback_status TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      scheduled_for TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
    );

    -- 3rd-Party Software Deployment Module (Offline School LAN HTTPS)
    CREATE TABLE IF NOT EXISTS deployed_software_packages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      version TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      installer_type TEXT NOT NULL CHECK(installer_type IN ('exe', 'msi')),
      silent_args TEXT NOT NULL DEFAULT '',
      requires_reboot INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS software_deployment_status (
      package_id TEXT NOT NULL,
      computer_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      progress_percent INTEGER NOT NULL DEFAULT 0,
      exit_code INTEGER,
      message TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (package_id, computer_id),
      FOREIGN KEY (package_id) REFERENCES deployed_software_packages(id) ON DELETE CASCADE,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
    );

    -- Classroom Management Controls v1.3.0 (Lock, Power, Internet, USB, Apps, Websites)
    CREATE TABLE IF NOT EXISTS classroom_policies (
      computer_id TEXT PRIMARY KEY,
      screen_locked INTEGER NOT NULL DEFAULT 0,
      lock_message TEXT NOT NULL DEFAULT 'Please pay attention to your teacher.',
      internet_blocked INTEGER NOT NULL DEFAULT 0,
      usb_blocked INTEGER NOT NULL DEFAULT 0,
      safe_filter_enabled INTEGER NOT NULL DEFAULT 0,
      wallpaper_locked INTEGER NOT NULL DEFAULT 1,
      blocked_apps_json TEXT NOT NULL DEFAULT '[]',
      blocked_websites_json TEXT NOT NULL DEFAULT '[]',
      policy_version INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS classroom_commands (
      id TEXT PRIMARY KEY,
      computer_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('restart', 'shutdown')),
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'claimed', 'executed', 'cancelled', 'expired', 'failed')),
      result_message TEXT,
      expires_at TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS classroom_policy_acks (
      computer_id TEXT PRIMARY KEY,
      applied_version INTEGER NOT NULL DEFAULT 0,
      lock_applied INTEGER NOT NULL DEFAULT 0,
      internet_applied INTEGER NOT NULL DEFAULT 0,
      usb_applied INTEGER NOT NULL DEFAULT 0,
      apps_applied INTEGER NOT NULL DEFAULT 0,
      websites_applied INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
    );

    -- File & Folder Share + Student Work Collection v1.4.0
    CREATE TABLE IF NOT EXISTS shared_file_packages (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      extract_zip INTEGER NOT NULL DEFAULT 0,
      auto_open INTEGER NOT NULL DEFAULT 0,
      target_folder TEXT NOT NULL DEFAULT 'desktop' CHECK(target_folder IN ('desktop', 'documents')),
      notes TEXT,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shared_file_deliveries (
      package_id TEXT NOT NULL,
      computer_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      message TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (package_id, computer_id),
      FOREIGN KEY (package_id) REFERENCES shared_file_packages(id) ON DELETE CASCADE,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS student_submissions (
      id TEXT PRIMARY KEY,
      computer_id TEXT,
      hostname TEXT NOT NULL,
      student_name TEXT NOT NULL,
      class_section TEXT NOT NULL,
      period_label TEXT,
      file_name TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      submission_date TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS collect_work_requests (
      id TEXT PRIMARY KEY,
      computer_id TEXT NOT NULL,
      class_section TEXT NOT NULL,
      period_label TEXT,
      instructions TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'prompted', 'submitted', 'expired')),
      expires_at TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
    );
  `);

  // Non-destructive migration for v1.1.0 Auto-Updater progress/retry columns and flexible status CHECK
  addColumnIfMissing(db, 'classroom_policies', 'safe_filter_enabled', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'classroom_policies', 'wallpaper_locked', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(db, 'computer_update_status', 'download_progress', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'computer_update_status', 'install_progress', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'computer_update_status', 'rollback_status', 'TEXT');
  addColumnIfMissing(db, 'computer_update_status', 'retry_count', 'INTEGER NOT NULL DEFAULT 0');
  const cusSql = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='computer_update_status'`).get()?.sql || '';
  if (cusSql.includes('CHECK(status IN')) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec(`
        CREATE TABLE computer_update_status_new (
          computer_id TEXT PRIMARY KEY,
          installed_version TEXT NOT NULL,
          target_version TEXT,
          package_id TEXT,
          status TEXT NOT NULL DEFAULT 'up_to_date',
          download_progress INTEGER NOT NULL DEFAULT 0,
          install_progress INTEGER NOT NULL DEFAULT 0,
          rollback_status TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          scheduled_for TEXT,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (computer_id) REFERENCES computers(id) ON DELETE CASCADE
        );
        INSERT INTO computer_update_status_new
          (computer_id, installed_version, target_version, package_id, status, download_progress, install_progress, rollback_status, retry_count, last_error, scheduled_for, updated_at)
        SELECT
          computer_id, installed_version, target_version, package_id, status,
          COALESCE(download_progress, 0), COALESCE(install_progress, 0), rollback_status, COALESCE(retry_count, 0),
          last_error, scheduled_for, updated_at
        FROM computer_update_status;
        DROP TABLE computer_update_status;
        ALTER TABLE computer_update_status_new RENAME TO computer_update_status;
      `);
      db.exec('COMMIT;');
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  const seedSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)',
  );
  const now = new Date().toISOString();
  seedSetting.run('enrollmentCodeTtlMinutes', JSON.stringify(defaults.defaultEnrollmentCodeTtlMinutes), now);
  seedSetting.run('heartbeatTimeoutSeconds', JSON.stringify(defaults.defaultHeartbeatTimeoutSeconds), now);
  seedSetting.run('heartbeatIntervalSeconds', JSON.stringify(defaults.defaultHeartbeatIntervalSeconds), now);
  seedSetting.run('labName', JSON.stringify('SMBM LAB MANAGER'), now);
  seedSetting.run('institutionName', JSON.stringify('DNU SMBM National Public School'), now);
  seedSetting.run('provisioningJobTtlMinutes', JSON.stringify(10), now);
  seedSetting.run('adminSessionTtlMinutes', JSON.stringify((defaults.adminSessionTtlHours ?? 12) * 60), now);
  seedSetting.run('adminIdleTimeoutMinutes', JSON.stringify(60), now);
  // Automatic backup scheduler defaults (disabled until Super Admin configures a passphrase/policy)
  seedSetting.run('backupScheduleEnabled', JSON.stringify(false), now);
  seedSetting.run('backupScheduleFrequency', JSON.stringify('daily'), now);
  seedSetting.run('backupScheduleTime', JSON.stringify('02:00'), now);
  seedSetting.run('backupScheduleDayOfWeek', JSON.stringify(0), now);
  seedSetting.run('backupScheduleDayOfMonth', JSON.stringify(1), now);
  seedSetting.run('backupCustomIntervalHours', JSON.stringify(24), now);
  seedSetting.run('backupRetentionCount', JSON.stringify(14), now);
  seedSetting.run('backupDestinationDir', JSON.stringify(''), now);
  seedSetting.run('backupIncludePrivateKeys', JSON.stringify(false), now);

  return {
    raw: db,

    getSetting(key, fallback) {
      const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
      if (!row) return fallback;
      try {
        return JSON.parse(row.value_json);
      } catch {
        return fallback;
      }
    },

    getAllSettings() {
      const rows = db.prepare('SELECT key, value_json FROM settings').all();
      const out = {};
      for (const row of rows) {
        try {
          out[row.key] = JSON.parse(row.value_json);
        } catch {
          // ignore malformed
        }
      }
      return out;
    },

    setSetting(key, value) {
      db.prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run(key, JSON.stringify(value), new Date().toISOString());
    },

    log({ actorName, actorRole, category, action, targetComputer = null, outcome = 'success', summary, metadata = null }) {
      const safeMeta = metadata ? redactSecrets(metadata) : null;
      db.prepare(
        `INSERT INTO history_logs
         (id, actor_name, actor_role, category, action, target_computer, outcome, summary, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `log-${crypto.randomBytes(6).toString('hex')}`,
        String(actorName || 'System'),
        String(actorRole || 'SYSTEM'),
        String(category || 'system'),
        String(action),
        targetComputer ? String(targetComputer) : null,
        String(outcome),
        String(summary),
        safeMeta ? JSON.stringify(safeMeta) : null,
        new Date().toISOString(),
      );
    },

    /**
     * Append-only protected security audit log (separate from deletable usage history).
     * Automatically redacts secrets before persisting.
     */
    audit({
      actorUserId = null,
      actorName,
      actorRole,
      action,
      targetType = null,
      targetId = null,
      targetComputer = null,
      ipAddress = null,
      outcome = 'success',
      summary,
      metadata = null,
    }) {
      const safeMeta = metadata ? redactSecrets(metadata) : null;
      db.prepare(
        `INSERT INTO security_audit_logs
         (id, actor_user_id, actor_name, actor_role, action, target_type, target_id, target_computer,
          ip_address, outcome, summary, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `aud-${crypto.randomBytes(6).toString('hex')}`,
        actorUserId ? String(actorUserId) : null,
        String(actorName || 'System'),
        String(actorRole || 'SYSTEM'),
        String(action),
        targetType ? String(targetType) : null,
        targetId ? String(targetId) : null,
        targetComputer ? String(targetComputer) : null,
        ipAddress ? String(ipAddress).replace(/^::ffff:/, '') : null,
        outcome === 'failed' || outcome === 'partial' ? outcome : 'success',
        String(summary),
        safeMeta ? JSON.stringify(safeMeta) : null,
        new Date().toISOString(),
      );
    },

    recordAuthAttempt({ username, ipAddress, success, reason = null, userAgent = null }) {
      db.prepare(
        `INSERT INTO auth_attempts (id, username, ip_address, success, reason, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `att-${crypto.randomBytes(6).toString('hex')}`,
        String(username || '').slice(0, 80),
        String(ipAddress || 'unknown').replace(/^::ffff:/, '').slice(0, 64),
        success ? 1 : 0,
        reason ? String(reason).slice(0, 120) : null,
        userAgent ? String(userAgent).slice(0, 200) : null,
        new Date().toISOString(),
      );
    },

    getUserPermissions(userId, role) {
      if (role === 'SUPER_ADMIN') return [...ALL_SUPER_ADMIN_PERMISSIONS];
      const rows = db
        .prepare(
          `SELECT ap.permission_key
           FROM admin_permissions ap
           JOIN permissions p ON p.key = ap.permission_key
           WHERE ap.user_id = ? AND p.is_implemented = 1 AND p.super_admin_exclusive = 0`,
        )
        .all(userId);
      return rows.map((r) => r.permission_key);
    },

    setUserPermissions(userId, permissionKeys, grantedBy) {
      const nowIso = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare('DELETE FROM admin_permissions WHERE user_id = ?').run(userId);
        const ins = db.prepare(
          `INSERT INTO admin_permissions (user_id, permission_key, granted_by, granted_at)
           VALUES (?, ?, ?, ?)`,
        );
        for (const key of permissionKeys) {
          ins.run(userId, key, grantedBy || 'Super Admin', nowIso);
        }
        db.exec('COMMIT;');
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    },

    seedDefaultLabAdminPermissions(userId, grantedBy) {
      this.setUserPermissions(userId, DEFAULT_LAB_ADMIN_PERMISSIONS, grantedBy);
    },

    getServerIdentity() {
      return db.prepare('SELECT * FROM server_identity WHERE id = 1').get();
    },

    close() {
      db.close();
    },
  };
}
