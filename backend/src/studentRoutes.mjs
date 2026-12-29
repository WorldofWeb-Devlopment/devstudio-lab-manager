import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './db.mjs';

const FORBIDDEN_ALL_COMPUTERS = new Set([
  'all',
  'all computers',
  'all_computers',
  'all-computers',
  'every',
  'any',
  '*',
  'entire lab',
  'broadcast',
]);

const RESERVED_WINDOWS_USERNAMES = new Set([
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

const ALLOWED_CLIENT_BINARIES = new Map([
  ['SMBM-Lab-Setup.exe', 'Unified Windows setup wizard (Inno Setup 6, bundles Client + Service + Tray)'],
  ['SMBM-Lab-Client.exe', 'Standalone enrollment client (net4x)'],
  ['SMBM-Lab-Service.exe', 'Windows Service background agent (auto-start, DPAPI, safe provisioning)'],
  ['SMBM-Lab-Tray.exe', 'Visible system tray UI connected to SMBM-Lab-Service'],
]);

function validateWindowsUsername(username) {
  const trimmed = String(username ?? '').trim();
  if (!trimmed) return 'Username is required.';
  if (trimmed.length > 20) return 'Windows username must be 20 characters or fewer.';
  if (/[\\/"[\]:;|=,+*?<>@\s]/.test(trimmed)) return 'Username contains forbidden Windows characters or spaces.';
  if (trimmed.endsWith('.')) return 'Windows username cannot end with a period.';
  if (RESERVED_WINDOWS_USERNAMES.has(trimmed.toLowerCase())) {
    return `"${trimmed}" is a reserved Windows account name and cannot be managed.`;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) return 'Use only letters, numbers, dots, underscores, or hyphens.';
  return null;
}

function validateTemporaryPassword(password, username) {
  const p = String(password ?? '');
  if (!p) return 'Temporary password is required.';
  if (p.length < 6) return 'Temporary password must be at least 6 characters.';
  if (p.length > 127) return 'Temporary password must be 127 characters or fewer.';
  if (!/[a-zA-Z]/.test(p) || !/[0-9]/.test(p)) return 'Include at least one letter and one number.';
  if (username && p.toLowerCase() === String(username).trim().toLowerCase()) {
    return 'Temporary password must not match the username.';
  }
  return null;
}

function normalizeClassName(raw) {
  return String(raw ?? '').replace(/^(class|grade|std\.?)\s*/i, '').trim();
}

function mapStudentRow(row, preserved = [], latestJob = null) {
  return {
    id: row.id,
    admissionNumber: row.admission_number,
    studentName: row.student_name,
    className: row.class_name,
    section: row.section,
    username: row.username,
    assignedComputerId: row.assigned_computer_id,
    assignedHostname:
      row.assigned_hostname ?? (row.last_assigned_hostname ? `${row.last_assigned_hostname} (Removed)` : 'Unassigned'),
    lastAssignedHostname: row.last_assigned_hostname ?? null,
    assignedOnlineStatus: row.assigned_online_status ?? 'offline',
    accountType: row.account_type,
    windowsNativeLogin: Boolean(row.windows_native_login),
    accountStatus: row.account_status,
    provisioningStatus: row.provisioning_status,
    profilePath: row.profile_path,
    mustChangePasswordAtNextLogon: Boolean(row.must_change_password),
    passwordNeverStored: true,
    lastPasswordResetAtIso: row.last_password_reset_at,
    lastResultMessage: row.last_result_message,
    lastResultAtIso: row.last_result_at,
    previousAssignments: preserved,
    latestJob,
    createdAtIso: row.created_at,
    updatedAtIso: row.updated_at,
  };
}

function mapPreservedRow(row) {
  return {
    id: row.id,
    studentId: row.student_id,
    admissionNumber: row.admission_number,
    studentName: row.student_name,
    className: row.class_name,
    section: row.section,
    username: row.username,
    computerId: row.computer_id,
    hostname: row.hostname,
    profilePath: row.profile_path,
    preserved: true,
    accountDisabledOnOldPc: Boolean(row.account_disabled_on_old_pc),
    movedToComputerId: row.moved_to_computer_id,
    movedToHostname: row.moved_to_hostname,
    reason: row.reason,
    movedAtIso: row.moved_at,
  };
}

function mapJobRow(row) {
  return {
    id: row.id,
    studentId: row.student_id ?? null,
    computerId: row.computer_id,
    hostname: row.hostname,
    action: row.action,
    admissionNumber: row.admission_number,
    studentName: row.student_name,
    username: row.username,
    mustChangePasswordAtNextLogon: Boolean(row.must_change_password),
    status: row.status,
    executionMode: row.execution_mode,
    resultMessage: row.result_message,
    errorCode: row.error_code,
    passwordStored: false,
    expiresAtIso: row.expires_at,
    createdBy: row.created_by,
    createdAtIso: row.created_at,
    claimedAtIso: row.claimed_at,
    completedAtIso: row.completed_at,
  };
}

function inspectFile(filePath, fileName, description) {
  if (!fs.existsSync(filePath)) {
    return { available: false, fileName, description, sizeBytes: 0, sha256: null, updatedAtIso: null };
  }
  const stat = fs.statSync(filePath);
  if (stat.size < 1024) {
    return { available: false, fileName, description, sizeBytes: stat.size, sha256: null, updatedAtIso: null };
  }
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
  return {
    available: true,
    fileName,
    description,
    sizeBytes: stat.size,
    sha256,
    updatedAtIso: stat.mtime.toISOString(),
  };
}

/**
 * Registers Phase 1/2 Student Management & Provisioning Job routes.
 * Holds temporary passwords STRICTLY in a RAM-only TTL Map; wiped immediately on claim/expiry/revoke.
 */
export function createStudentProvisioningHandler({
  store,
  config,
  readJsonBody,
  sendJson,
  requireAdmin,
  requirePermission,
  requireAnyPermission,
  requireReauth,
  getBearerToken,
}) {
  const db = store.raw;
  const outputDir = path.dirname(config.clientExePath);

  function ensureSuperAdmin(req, res, actionDesc) {
    const admin = requireAdmin(req, res);
    if (!admin) return null;
    if (admin.role !== 'SUPER_ADMIN') {
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'ACCESS_DENIED',
        ipAddress: req.socket.remoteAddress,
        outcome: 'failed',
        summary: `Denied "${admin.username}" from ${actionDesc} (Super Admin exclusive).`,
      });
      sendJson(res, 403, {
        code: 'SUPER_ADMIN_ONLY',
        error: 'Only Super Admin can permanently delete student records or provisioning results.',
      });
      return null;
    }
    return admin;
  }

  // RAM-ONLY transient password map: jobId -> { password: string, expiresAtMs: number }
  // NEVER persisted to SQLite, NEVER written to disk, NEVER logged!
  const transientJobSecrets = new Map();

  function sweepExpiredJobs() {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    for (const [jobId, entry] of transientJobSecrets.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        entry.password = '';
        transientJobSecrets.delete(jobId);
      }
    }

    const expired = db
      .prepare(`SELECT id, student_id, action, hostname, username FROM account_provisioning_jobs WHERE status = 'pending' AND expires_at <= ?`)
      .all(nowIso);

    for (const job of expired) {
      transientJobSecrets.delete(job.id);
      db.prepare(
        `UPDATE account_provisioning_jobs
         SET status = 'expired', result_message = 'Job expired before Windows Service claimed it (transient password scrubbed from RAM).', completed_at = ?
         WHERE id = ?`,
      ).run(nowIso, job.id);

      if (job.action === 'create_standard_local_user' || job.action === 'reset_password') {
        db.prepare(
          `UPDATE student_accounts
           SET provisioning_status = 'failed', last_result_message = 'Expired before service claimed job. Re-submit with temporary password.', last_result_at = ?, updated_at = ?
           WHERE id = ? AND provisioning_status IN ('pending', 'offline_queued')`,
        ).run(nowIso, nowIso, job.student_id);
      }
    }
  }

  function scrubSecretsForComputer(computerId) {
    const jobs = db
      .prepare(`SELECT id FROM account_provisioning_jobs WHERE computer_id = ? AND status IN ('pending', 'claimed')`)
      .all(computerId);
    const nowIso = new Date().toISOString();
    for (const j of jobs) {
      const entry = transientJobSecrets.get(j.id);
      if (entry) {
        entry.password = '';
        transientJobSecrets.delete(j.id);
      }
      db.prepare(
        `UPDATE account_provisioning_jobs
         SET status = 'cancelled', result_message = 'Cancelled because device authorization was revoked.', completed_at = ?
         WHERE id = ?`,
      ).run(nowIso, j.id);
    }
  }

  function resolveSingleEnrolledComputer(rawId) {
    const trimmed = String(rawId ?? '').trim();
    if (!trimmed) return { error: 'Assigned computer is required.' };
    if (FORBIDDEN_ALL_COMPUTERS.has(trimmed.toLowerCase())) {
      return { error: '"All Computers" assignment is disabled. Assign exactly one enrolled computer.' };
    }
    const pc = db
      .prepare(`SELECT * FROM computers WHERE id = ? OR LOWER(hostname) = LOWER(?)`)
      .get(trimmed, trimmed);
    if (!pc) return { error: `Computer "${trimmed}" was not found.` };
    if (pc.enrollment_status !== 'enrolled') {
      return {
        error: `Computer ${pc.hostname} is "${pc.enrollment_status}". Only approved Windows Client computers can receive local accounts.`,
      };
    }
    return { computer: pc };
  }

  function queueProvisioningJob({
    studentId,
    computer,
    action,
    admissionNumber,
    studentName,
    username,
    mustChangePassword,
    createdBy,
    transientPassword = null,
  }) {
    const jobId = `job-${crypto.randomBytes(6).toString('hex')}`;
    const ttlMinutes = Math.max(2, Math.min(60, Number(store.getSetting('provisioningJobTtlMinutes', 10))));
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + ttlMinutes * 60_000).toISOString();

    db.prepare(
      `INSERT INTO account_provisioning_jobs
       (id, student_id, computer_id, hostname, action, admission_number, student_name, username, must_change_password, status, password_stored, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
    ).run(
      jobId,
      studentId,
      computer.id,
      computer.hostname,
      action,
      admissionNumber,
      studentName,
      username,
      mustChangePassword ? 1 : 0,
      expiresAtIso,
      createdBy,
      nowIso,
    );

    if (transientPassword !== null && transientPassword !== undefined) {
      transientJobSecrets.set(jobId, { password: String(transientPassword), expiresAtMs: nowMs + ttlMinutes * 60_000 });
    }

    return { jobId, expiresAtIso, ttlMinutes };
  }

  function resolveApprovedDevice(req, res) {
    const rawToken = getBearerToken(req);
    if (!rawToken) {
      sendJson(res, 401, { error: 'Missing device token.' });
      return null;
    }
    const tokenHash = sha256Hex(rawToken);
    const computer = db.prepare(`SELECT * FROM computers WHERE device_token_hash = ?`).get(tokenHash);
    if (!computer) {
      const pending = db
        .prepare(`SELECT status FROM enrollment_requests WHERE pending_token_hash = ?`)
        .get(tokenHash);
      if (pending) {
        sendJson(res, 403, { error: `Device status is "${pending.status}". Approved authorization required.` });
        return null;
      }
      sendJson(res, 401, { error: 'Unrecognized device token.' });
      return null;
    }
    if (computer.enrollment_status !== 'enrolled') {
      sendJson(res, 403, { error: `Device authorization is ${computer.enrollment_status}.` });
      return null;
    }
    return computer;
  }

  async function handle(req, res, pathname, method) {
    sweepExpiredJobs();

    // --- Installer Bundle Status & Downloads ---
    if (method === 'GET' && pathname === '/api/client-installer/bundle') {
      const items = [];
      for (const [fileName, description] of ALLOWED_CLIENT_BINARIES.entries()) {
        items.push(inspectFile(path.join(outputDir, fileName), fileName, description));
      }
      return sendJson(res, 200, { binaries: items });
    }

    const dlMatch = pathname.match(/^\/api\/client-installer\/download\/([^/]+)$/);
    if (method === 'GET' && dlMatch) {
      const fileName = decodeURIComponent(dlMatch[1]);
      if (!ALLOWED_CLIENT_BINARIES.has(fileName)) {
        return sendJson(res, 404, { error: 'Requested binary is not in the authorized installer bundle.' });
      }
      const targetPath = path.join(outputDir, fileName);
      const info = inspectFile(targetPath, fileName, ALLOWED_CLIENT_BINARIES.get(fileName));
      if (!info.available) {
        return sendJson(res, 404, { error: `${fileName} has not been built yet.` });
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(info.sizeBytes));
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Checksum-SHA256', info.sha256);
      fs.createReadStream(targetPath).pipe(res);
      return true;
    }

    // --- Authenticated Windows Client Service Provisioning Job Routes ---
    if (method === 'POST' && pathname === '/api/client/jobs/claim') {
      const computer = resolveApprovedDevice(req, res);
      if (!computer) return true;

      const nowIso = new Date().toISOString();
      let claimedRow = null;
      db.exec('BEGIN IMMEDIATE');
      try {
        const candidate = db
          .prepare(
            `SELECT * FROM account_provisioning_jobs
             WHERE computer_id = ? AND status = 'pending' AND expires_at > ?
             ORDER BY created_at ASC LIMIT 1`,
          )
          .get(computer.id, nowIso);
        if (candidate) {
          const upd = db
            .prepare(`UPDATE account_provisioning_jobs SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'pending'`)
            .run(nowIso, candidate.id);
          if (upd.changes === 1) {
            claimedRow = candidate;
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }

      if (!claimedRow) {
        return sendJson(res, 200, { job: null });
      }

      // Retrieve transient password from RAM and IMMEDIATELY delete it so it exists strictly in transit once
      const secretEntry = transientJobSecrets.get(claimedRow.id);
      const transientPassword = secretEntry ? secretEntry.password : null;
      if (secretEntry) {
        secretEntry.password = '';
        transientJobSecrets.delete(claimedRow.id);
      }

      const needsPassword =
        claimedRow.action === 'create_standard_local_user' || claimedRow.action === 'reset_password';
      if (needsPassword && !transientPassword) {
        db.prepare(
          `UPDATE account_provisioning_jobs
           SET status = 'expired', error_code = 'TRANSIENT_PASSWORD_UNAVAILABLE',
               result_message = 'Temporary password was no longer available in server RAM (e.g., server restarted). Re-submit from Admin Dashboard.',
               completed_at = ?
           WHERE id = ?`,
        ).run(nowIso, claimedRow.id);
        db.prepare(
          `UPDATE student_accounts
           SET provisioning_status = 'failed', last_result_message = 'Temporary password expired before delivery. Reset password to retry.',
               last_result_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(nowIso, nowIso, claimedRow.student_id);
        return sendJson(res, 200, { job: null });
      }

      return sendJson(res, 200, {
        job: {
          id: claimedRow.id,
          action: claimedRow.action,
          studentId: claimedRow.student_id,
          admissionNumber: claimedRow.admission_number,
          studentName: claimedRow.student_name,
          username: claimedRow.username,
          mustChangePasswordAtNextLogon: Boolean(claimedRow.must_change_password),
          accountType: 'standard_local',
          ...(needsPassword ? { temporaryPassword: transientPassword } : {}),
        },
      });
    }

    const ackMatch = pathname.match(/^\/api\/client\/jobs\/([^/]+)\/ack$/);
    if (method === 'POST' && ackMatch) {
      const computer = resolveApprovedDevice(req, res);
      if (!computer) return true;
      const jobId = decodeURIComponent(ackMatch[1]);
      const job = db
        .prepare(`SELECT * FROM account_provisioning_jobs WHERE id = ? AND computer_id = ?`)
        .get(jobId, computer.id);
      if (!job) {
        return sendJson(res, 404, { error: 'Provisioning job not found for this device.' });
      }

      // Defensive scrub in case secret lingered
      if (transientJobSecrets.has(jobId)) {
        transientJobSecrets.get(jobId).password = '';
        transientJobSecrets.delete(jobId);
      }

      const body = await readJsonBody(req);
      const success = Boolean(body.success);
      const dryRun = Boolean(body.dryRun);
      const message = String(body.message ?? (success ? 'Completed.' : 'Provisioning failed.')).slice(0, 300);
      const errorCode = body.errorCode ? String(body.errorCode).slice(0, 64) : null;
      const nowIso = new Date().toISOString();

      const jobStatus = success ? (dryRun ? 'dry_run_succeeded' : 'succeeded') : 'failed';
      const studentProvStatus = success ? (dryRun ? 'dry_run_verified' : 'provisioned') : 'failed';
      const executionMode = dryRun ? 'dry_run' : 'live';

      db.prepare(
        `UPDATE account_provisioning_jobs
         SET status = ?, execution_mode = ?, result_message = ?, error_code = ?, completed_at = ?
         WHERE id = ?`,
      ).run(jobStatus, executionMode, message, errorCode, nowIso, jobId);

      // Update student status only if this job targets the student's current assigned computer
      const studentRow = db.prepare(`SELECT assigned_computer_id FROM student_accounts WHERE id = ?`).get(job.student_id);
      if (studentRow && studentRow.assigned_computer_id === computer.id) {
        db.prepare(
          `UPDATE student_accounts
           SET provisioning_status = ?, last_result_message = ?, last_result_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(studentProvStatus, message, nowIso, nowIso, job.student_id);
      }

      store.log({
        actorName: computer.hostname,
        actorRole: 'CLIENT_SERVICE',
        category: 'provisioning',
        action: success ? (dryRun ? 'PROVISION_DRY_RUN_OK' : 'PROVISION_SUCCEEDED') : 'PROVISION_FAILED',
        targetComputer: computer.hostname,
        outcome: success ? 'success' : 'failed',
        summary: `${job.action} for "${job.username}" (${job.admission_number}) on ${computer.hostname}: ${message}`,
        metadata: {
          jobId,
          action: job.action,
          username: job.username,
          admissionNumber: job.admission_number,
          executionMode,
          errorCode,
          passwordStored: false,
        },
      });

      return sendJson(res, 200, { ok: true, status: jobStatus });
    }

    // --- Admin-Protected Student Management Routes ---
    const STUDENT_READ_PERMS = [
      'students.create',
      'students.edit',
      'students.disable',
      'students.reset_password',
      'students.assign_computer',
    ];
    if (method === 'GET' && pathname === '/api/students/preserved-profiles') {
      const admin = requireAnyPermission(req, res, STUDENT_READ_PERMS);
      if (!admin) return true;
      const rows = db.prepare(`SELECT * FROM preserved_profiles ORDER BY moved_at DESC`).all();
      return sendJson(res, 200, { preservedProfiles: rows.map(mapPreservedRow) });
    }

    if (method === 'GET' && pathname === '/api/provisioning/jobs') {
      const admin = requireAnyPermission(req, res, STUDENT_READ_PERMS);
      if (!admin) return true;
      const rows = db.prepare(`SELECT * FROM account_provisioning_jobs ORDER BY created_at DESC LIMIT 200`).all();
      return sendJson(res, 200, {
        jobs: rows.map(mapJobRow),
        activeTransientSecretsCount: transientJobSecrets.size,
      });
    }

    if (method === 'GET' && pathname === '/api/students') {
      const admin = requireAnyPermission(req, res, STUDENT_READ_PERMS);
      if (!admin) return true;
      const rows = db
        .prepare(
          `SELECT s.*, c.hostname AS assigned_hostname, c.online_status AS assigned_online_status
           FROM student_accounts s
           LEFT JOIN computers c ON c.id = s.assigned_computer_id
           ORDER BY s.created_at DESC`,
        )
        .all();

      const preservedAll = db.prepare(`SELECT * FROM preserved_profiles ORDER BY moved_at DESC`).all();
      const preservedByStudent = new Map();
      for (const p of preservedAll) {
        const list = preservedByStudent.get(p.student_id) ?? [];
        list.push(mapPreservedRow(p));
        preservedByStudent.set(p.student_id, list);
      }

      const jobsAll = db.prepare(`SELECT * FROM account_provisioning_jobs ORDER BY created_at DESC`).all();
      const latestJobByStudent = new Map();
      for (const j of jobsAll) {
        if (j.student_id && !latestJobByStudent.has(j.student_id)) {
          latestJobByStudent.set(j.student_id, mapJobRow(j));
        }
      }

      return sendJson(res, 200, {
        students: rows.map((r) =>
          mapStudentRow(r, preservedByStudent.get(r.id) ?? [], latestJobByStudent.get(r.id) ?? null),
        ),
        preservedProfilesCount: preservedAll.length,
      });
    }

    if (method === 'POST' && pathname === '/api/students') {
      const admin = requirePermission(req, res, 'students.create');
      if (!admin) return true;
      const body = await readJsonBody(req);

      const admissionNumber = String(body.admissionNumber ?? '').trim();
      const studentName = String(body.studentName ?? '').trim();
      const className = normalizeClassName(body.className);
      const section = String(body.section ?? '').trim().toUpperCase();
      const username = String(body.username ?? '').trim();
      const temporaryPassword = String(body.temporaryPassword ?? body.password ?? '');
      const confirmPassword = String(body.confirmPassword ?? '');
      const mustChangePassword = body.mustChangePassword !== false;

      if (!admissionNumber) return sendJson(res, 400, { error: 'Admission Number is required.' });
      if (!studentName) return sendJson(res, 400, { error: 'Student Name is required.' });
      if (!className) return sendJson(res, 400, { error: 'Class is required.' });
      if (!section) return sendJson(res, 400, { error: 'Section is required.' });

      const pcRes = resolveSingleEnrolledComputer(body.assignedComputerId ?? body.assignedComputer);
      if (pcRes.error) return sendJson(res, 400, { error: pcRes.error });
      const computer = pcRes.computer;

      const userErr = validateWindowsUsername(username);
      if (userErr) return sendJson(res, 400, { error: userErr });

      const passErr = validateTemporaryPassword(temporaryPassword, username);
      if (passErr) return sendJson(res, 400, { error: passErr });
      if (temporaryPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'Temporary Password and Confirm Password do not match.' });
      }

      const dupAdm = db.prepare(`SELECT id FROM student_accounts WHERE admission_number = ?`).get(admissionNumber);
      if (dupAdm) return sendJson(res, 409, { error: `Admission Number "${admissionNumber}" already exists.` });

      const dupUser = db
        .prepare(`SELECT id FROM student_accounts WHERE assigned_computer_id = ? AND username = ?`)
        .get(computer.id, username);
      if (dupUser) {
        return sendJson(res, 409, { error: `Username "${username}" is already assigned on ${computer.hostname}.` });
      }

      const studentId = `stu-${crypto.randomBytes(6).toString('hex')}`;
      const nowIso = new Date().toISOString();
      const profilePath = `C:\\Users\\${username}`;
      const provStatus = computer.online_status === 'online' ? 'queued' : 'offline_queued';
      const initialMsg =
        computer.online_status === 'online'
          ? `Queued for ${computer.hostname} Windows Service (password held transiently in RAM only).`
          : `${computer.hostname} is offline. Queued in RAM (expires if offline > 10m; password never written to SQLite).`;

      db.prepare(
        `INSERT INTO student_accounts
         (id, admission_number, student_name, class_name, section, username, assigned_computer_id,
          last_assigned_hostname, account_type, windows_native_login, account_status, provisioning_status,
          profile_path, must_change_password, last_result_message, last_result_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'standard_local', 1, 'active', ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        studentId,
        admissionNumber,
        studentName,
        className,
        section,
        username,
        computer.id,
        computer.hostname,
        provStatus,
        profilePath,
        mustChangePassword ? 1 : 0,
        initialMsg,
        nowIso,
        nowIso,
        nowIso,
      );

      const { jobId, expiresAtIso } = queueProvisioningJob({
        studentId,
        computer,
        action: 'create_standard_local_user',
        admissionNumber,
        studentName,
        username,
        mustChangePassword,
        createdBy: admin.fullName,
        transientPassword: temporaryPassword,
      });

      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'student_account',
        action: 'STUDENT_ACCOUNT_QUEUED',
        targetComputer: computer.hostname,
        outcome: 'success',
        summary: `Queued standard local account "${username}" (Class ${className}${section} · ${studentName}, ${admissionNumber}) on ${computer.hostname}. Password NOT stored.`,
        metadata: {
          studentId,
          jobId,
          admissionNumber,
          username,
          accountType: 'standard_local',
          passwordStored: false,
          profilePath,
          expiresAtIso,
        },
      });

      const createdRow = db
        .prepare(
          `SELECT s.*, c.hostname AS assigned_hostname, c.online_status AS assigned_online_status
           FROM student_accounts s LEFT JOIN computers c ON c.id = s.assigned_computer_id WHERE s.id = ?`,
        )
        .get(studentId);
      const jobRow = db.prepare(`SELECT * FROM account_provisioning_jobs WHERE id = ?`).get(jobId);

      return sendJson(res, 201, {
        student: mapStudentRow(createdRow, [], mapJobRow(jobRow)),
        job: mapJobRow(jobRow),
      });
    }

    const editStudentMatch = pathname.match(/^\/api\/students\/([^/]+)$/);
    if (method === 'PATCH' && editStudentMatch) {
      const admin = requirePermission(req, res, 'students.edit');
      if (!admin) return true;
      const studentId = decodeURIComponent(editStudentMatch[1]);
      const student = db.prepare(`SELECT * FROM student_accounts WHERE id = ?`).get(studentId);
      if (!student) return sendJson(res, 404, { error: 'Student account not found.' });

      const body = await readJsonBody(req);
      const admissionNumber =
        body.admissionNumber !== undefined ? String(body.admissionNumber).trim() : student.admission_number;
      const studentName =
        body.studentName !== undefined ? String(body.studentName).trim() : student.student_name;
      const className =
        body.className !== undefined ? normalizeClassName(body.className) : student.class_name;
      const section =
        body.section !== undefined ? String(body.section).trim().toUpperCase() : student.section;

      if (!admissionNumber) return sendJson(res, 400, { error: 'Admission Number is required.' });
      if (!studentName) return sendJson(res, 400, { error: 'Student Name is required.' });
      if (!className) return sendJson(res, 400, { error: 'Class is required.' });
      if (!section) return sendJson(res, 400, { error: 'Section is required.' });

      if (admissionNumber.toLowerCase() !== student.admission_number.toLowerCase()) {
        const dup = db
          .prepare(`SELECT id FROM student_accounts WHERE admission_number = ? AND id != ?`)
          .get(admissionNumber, studentId);
        if (dup) return sendJson(res, 409, { error: `Admission Number "${admissionNumber}" already exists.` });
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE student_accounts
         SET admission_number = ?, student_name = ?, class_name = ?, section = ?, updated_at = ?
         WHERE id = ?`,
      ).run(admissionNumber, studentName, className, section, nowIso, studentId);

      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'student_account',
        action: 'STUDENT_UPDATED',
        targetComputer: student.last_assigned_hostname ?? null,
        outcome: 'success',
        summary: `Updated student details for "${student.username}" (${studentName}, Class ${className}${section}).`,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'STUDENT_UPDATED',
        targetType: 'student_account',
        targetId: studentId,
        targetComputer: student.last_assigned_hostname ?? null,
        outcome: 'success',
        summary: `Edited student "${student.username}" (${admissionNumber}).`,
      });

      const updated = db
        .prepare(
          `SELECT s.*, c.hostname AS assigned_hostname, c.online_status AS assigned_online_status
           FROM student_accounts s LEFT JOIN computers c ON c.id = s.assigned_computer_id WHERE s.id = ?`,
        )
        .get(studentId);
      return sendJson(res, 200, { student: mapStudentRow(updated, [], null) });
    }

    const provisionNowMatch = pathname.match(/^\/api\/students\/([^/]+)\/provision-now$/);
    if (method === 'POST' && provisionNowMatch) {
      const admin = requirePermission(req, res, 'students.create');
      if (!admin) return true;
      const studentId = decodeURIComponent(provisionNowMatch[1]);
      const student = db.prepare(`SELECT * FROM student_accounts WHERE id = ?`).get(studentId);
      if (!student) return sendJson(res, 404, { error: 'Student account not found.' });

      if (student.provisioning_status === 'provisioned') {
        return sendJson(res, 409, {
          error: 'Student account is already provisioned on the assigned computer. Use Reset Password instead.',
        });
      }

      const body = await readJsonBody(req);
      if (body.confirmLiveProvision !== true) {
        return sendJson(res, 400, {
          error: 'Administrator confirmation required to queue Provision Now.',
        });
      }

      const temporaryPassword = String(body.temporaryPassword ?? body.password ?? '');
      const confirmPassword = String(body.confirmPassword ?? '');
      const mustChangePassword = body.mustChangePassword !== false;

      const passErr = validateTemporaryPassword(temporaryPassword, student.username);
      if (passErr) return sendJson(res, 400, { error: passErr });
      if (temporaryPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'Temporary Password and Confirm Password do not match.' });
      }

      const computer = db.prepare(`SELECT * FROM computers WHERE id = ?`).get(student.assigned_computer_id);
      if (!computer || computer.enrollment_status !== 'enrolled') {
        return sendJson(res, 409, { error: 'Assigned computer is not currently enrolled/authorized.' });
      }

      const nowIso = new Date().toISOString();
      const { jobId, expiresAtIso } = queueProvisioningJob({
        studentId,
        computer,
        action: 'create_standard_local_user',
        admissionNumber: student.admission_number,
        studentName: student.student_name,
        username: student.username,
        mustChangePassword,
        createdBy: admin.fullName,
        transientPassword: temporaryPassword,
      });

      const statusText =
        computer.online_status === 'online'
          ? `Provision Now queued for ${computer.hostname} (fresh temporary password held in RAM only).`
          : `${computer.hostname} is offline; Provision Now queued in RAM (password never stored).`;

      db.prepare(
        `UPDATE student_accounts
         SET must_change_password = ?, provisioning_status = 'pending',
             last_result_message = ?, last_result_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(mustChangePassword ? 1 : 0, statusText, nowIso, nowIso, studentId);

      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'provisioning',
        action: 'PROVISION_NOW_QUEUED',
        targetComputer: computer.hostname,
        outcome: 'success',
        summary: `Admin queued Provision Now for "${student.username}" (${student.admission_number}) on ${computer.hostname}. Password NOT stored.`,
        metadata: {
          jobId,
          studentId,
          username: student.username,
          admissionNumber: student.admission_number,
          confirmLiveProvision: true,
          passwordStored: false,
          expiresAtIso,
        },
      });

      const jobRow = db.prepare(`SELECT * FROM account_provisioning_jobs WHERE id = ?`).get(jobId);
      return sendJson(res, 202, { job: mapJobRow(jobRow) });
    }

    const resetMatch = pathname.match(/^\/api\/students\/([^/]+)\/reset-password$/);
    if (method === 'POST' && resetMatch) {
      const admin = requirePermission(req, res, 'students.reset_password');
      if (!admin) return true;
      const studentId = decodeURIComponent(resetMatch[1]);
      const student = db.prepare(`SELECT * FROM student_accounts WHERE id = ?`).get(studentId);
      if (!student) return sendJson(res, 404, { error: 'Student account not found.' });

      const body = await readJsonBody(req);
      const temporaryPassword = String(body.temporaryPassword ?? body.newPassword ?? '');
      const confirmPassword = String(body.confirmPassword ?? '');
      const mustChangePassword = body.mustChangePassword !== false;

      const passErr = validateTemporaryPassword(temporaryPassword, student.username);
      if (passErr) return sendJson(res, 400, { error: passErr });
      if (temporaryPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'Temporary Password and Confirm Password do not match.' });
      }

      const computer = db.prepare(`SELECT * FROM computers WHERE id = ?`).get(student.assigned_computer_id);
      if (!computer || computer.enrollment_status !== 'enrolled') {
        return sendJson(res, 409, { error: 'Assigned computer is not currently enrolled/authorized.' });
      }

      const nowIso = new Date().toISOString();
      const { jobId } = queueProvisioningJob({
        studentId,
        computer,
        action: 'reset_password',
        admissionNumber: student.admission_number,
        studentName: student.student_name,
        username: student.username,
        mustChangePassword,
        createdBy: admin.fullName,
        transientPassword: temporaryPassword,
      });

      db.prepare(
        `UPDATE student_accounts
         SET must_change_password = ?, last_password_reset_at = ?, provisioning_status = ?,
             last_result_message = ?, last_result_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        mustChangePassword ? 1 : 0,
        nowIso,
        computer.online_status === 'online' ? 'queued' : 'offline_queued',
        `Password reset queued for ${computer.hostname} (password NOT stored).`,
        nowIso,
        nowIso,
        studentId,
      );

      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'password_reset',
        action: 'PASSWORD_RESET_QUEUED',
        targetComputer: computer.hostname,
        outcome: 'success',
        summary: `Queued transient password reset for "${student.username}" (${student.admission_number}) on ${computer.hostname}. Password NOT stored.`,
        metadata: { jobId, studentId, username: student.username, passwordStored: false },
      });

      const jobRow = db.prepare(`SELECT * FROM account_provisioning_jobs WHERE id = ?`).get(jobId);
      return sendJson(res, 202, { job: mapJobRow(jobRow) });
    }

    const statusMatch = pathname.match(/^\/api\/students\/([^/]+)\/status$/);
    if (method === 'POST' && statusMatch) {
      const admin = requirePermission(req, res, 'students.disable');
      if (!admin) return true;
      const studentId = decodeURIComponent(statusMatch[1]);
      const student = db.prepare(`SELECT * FROM student_accounts WHERE id = ?`).get(studentId);
      if (!student) return sendJson(res, 404, { error: 'Student account not found.' });

      const body = await readJsonBody(req);
      const nextStatus = body.accountStatus === 'disabled' ? 'disabled' : 'active';
      const computer = db.prepare(`SELECT * FROM computers WHERE id = ?`).get(student.assigned_computer_id);
      if (!computer || computer.enrollment_status !== 'enrolled') {
        return sendJson(res, 409, { error: 'Assigned computer is not currently enrolled/authorized.' });
      }

      const action = nextStatus === 'active' ? 'enable_account' : 'disable_account';
      const nowIso = new Date().toISOString();
      const { jobId } = queueProvisioningJob({
        studentId,
        computer,
        action,
        admissionNumber: student.admission_number,
        studentName: student.student_name,
        username: student.username,
        mustChangePassword: false,
        createdBy: admin.fullName,
      });

      db.prepare(
        `UPDATE student_accounts
         SET account_status = ?, provisioning_status = ?, last_result_message = ?, last_result_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextStatus,
        computer.online_status === 'online' ? 'queued' : 'offline_queued',
        `${nextStatus === 'active' ? 'Enable' : 'Disable'} account queued for ${computer.hostname} (files preserved).`,
        nowIso,
        nowIso,
        studentId,
      );

      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'account_status',
        action: nextStatus === 'active' ? 'ACCOUNT_ENABLE_QUEUED' : 'ACCOUNT_DISABLE_QUEUED',
        targetComputer: computer.hostname,
        outcome: 'success',
        summary: `Queued ${action} for "${student.username}" on ${computer.hostname}. Profile & files preserved.`,
        metadata: { jobId, studentId, nextStatus, filesPreserved: true },
      });

      const jobRow = db.prepare(`SELECT * FROM account_provisioning_jobs WHERE id = ?`).get(jobId);
      return sendJson(res, 202, { job: mapJobRow(jobRow) });
    }

    const reassignMatch = pathname.match(/^\/api\/students\/([^/]+)\/reassign$/);
    if (method === 'POST' && reassignMatch) {
      const admin = requirePermission(req, res, 'students.assign_computer');
      if (!admin) return true;
      const studentId = decodeURIComponent(reassignMatch[1]);
      const student = db.prepare(`SELECT * FROM student_accounts WHERE id = ?`).get(studentId);
      if (!student) return sendJson(res, 404, { error: 'Student account not found.' });

      const body = await readJsonBody(req);
      if (body.confirmPreserveOldProfile !== true) {
        return sendJson(res, 400, {
          error: 'Explicit confirmation required: old Windows profile and student files will be preserved and NOT deleted.',
        });
      }

      const targetRes = resolveSingleEnrolledComputer(body.targetComputerId);
      if (targetRes.error) return sendJson(res, 400, { error: targetRes.error });
      const targetPc = targetRes.computer;
      if (targetPc.id === student.assigned_computer_id) {
        return sendJson(res, 400, { error: 'Student is already assigned to this computer.' });
      }

      const dupUser = db
        .prepare(`SELECT id FROM student_accounts WHERE assigned_computer_id = ? AND username = ? AND id != ?`)
        .get(targetPc.id, student.username, studentId);
      if (dupUser) {
        return sendJson(res, 409, { error: `Username "${student.username}" already exists on ${targetPc.hostname}.` });
      }

      const temporaryPassword = String(body.temporaryPassword ?? body.newPassword ?? '');
      const confirmPassword = String(body.confirmPassword ?? '');
      const passErr = validateTemporaryPassword(temporaryPassword, student.username);
      if (passErr) return sendJson(res, 400, { error: passErr });
      if (temporaryPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'Temporary Password and Confirm Password do not match.' });
      }

      const oldPc = student.assigned_computer_id
        ? db.prepare(`SELECT * FROM computers WHERE id = ?`).get(student.assigned_computer_id)
        : null;
      const previousHostLabel = oldPc?.hostname ?? student.last_assigned_hostname ?? 'Unassigned';
      const disableOldAccount = Boolean(oldPc) && body.disableOldAccount !== false;
      const reason = String(body.reason ?? 'Administrative reassignment').trim().slice(0, 200);
      const nowIso = new Date().toISOString();

      // Always record preserved old profile if student was previously assigned — NEVER delete old profiles or files!
      if (student.assigned_computer_id) {
        db.prepare(
          `INSERT INTO preserved_profiles
           (id, student_id, admission_number, student_name, class_name, section, username, computer_id, hostname,
            profile_path, preserved, account_disabled_on_old_pc, moved_to_computer_id, moved_to_hostname, reason, moved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        ).run(
          `pres-${crypto.randomBytes(6).toString('hex')}`,
          student.id,
          student.admission_number,
          student.student_name,
          student.class_name,
          student.section,
          student.username,
          student.assigned_computer_id,
          previousHostLabel,
          student.profile_path,
          disableOldAccount ? 1 : 0,
          targetPc.id,
          targetPc.hostname,
          reason,
          nowIso,
        );
      }

      // Optionally queue disable on old PC (preserves files!)
      if (disableOldAccount && oldPc && oldPc.enrollment_status === 'enrolled') {
        queueProvisioningJob({
          studentId,
          computer: oldPc,
          action: 'disable_account',
          admissionNumber: student.admission_number,
          studentName: student.student_name,
          username: student.username,
          mustChangePassword: false,
          createdBy: admin.fullName,
        });
      }

      // Queue new standard local user creation on target PC (transient password in RAM only!)
      const { jobId } = queueProvisioningJob({
        studentId,
        computer: targetPc,
        action: 'create_standard_local_user',
        admissionNumber: student.admission_number,
        studentName: student.student_name,
        username: student.username,
        mustChangePassword: true,
        createdBy: admin.fullName,
        transientPassword: temporaryPassword,
      });

      db.prepare(
        `UPDATE student_accounts
         SET assigned_computer_id = ?, last_assigned_hostname = ?, account_status = 'active',
             provisioning_status = ?, last_result_message = ?, last_result_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        targetPc.id,
        targetPc.hostname,
        targetPc.online_status === 'online' ? 'queued' : 'offline_queued',
        `Reassigned to ${targetPc.hostname}. Old profile preserved (${previousHostLabel}).`,
        nowIso,
        nowIso,
        studentId,
      );

      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'computer_reassign',
        action: 'COMPUTER_REASSIGNED',
        targetComputer: targetPc.hostname,
        outcome: 'success',
        summary: `Reassigned ${student.student_name} (${student.admission_number}) from ${oldPc?.hostname ?? 'old PC'} to ${targetPc.hostname}. Old profile preserved; password NOT stored.`,
        metadata: {
          jobId,
          fromComputer: oldPc?.hostname ?? student.assigned_computer_id,
          toComputer: targetPc.hostname,
          oldProfilePreserved: true,
          oldAccountDisabled: disableOldAccount,
          passwordStored: false,
        },
      });

      const jobRow = db.prepare(`SELECT * FROM account_provisioning_jobs WHERE id = ?`).get(jobId);
      return sendJson(res, 200, { job: mapJobRow(jobRow) });
    }

    // --- Super Admin-Only Permanent Deletion: Student Record ---
    const deleteStudentMatch = pathname.match(/^\/api\/students\/([^/]+)$/);
    if (method === 'DELETE' && deleteStudentMatch) {
      const admin = ensureSuperAdmin(req, res, 'deleting a student record');
      if (!admin) return true;
      const studentId = decodeURIComponent(deleteStudentMatch[1]);
      const student = db
        .prepare(
          `SELECT s.*, c.hostname AS assigned_hostname
           FROM student_accounts s
           LEFT JOIN computers c ON c.id = s.assigned_computer_id
           WHERE s.id = ?`,
        )
        .get(studentId);
      if (!student) return sendJson(res, 404, { error: 'Student account not found.' });

      const body = await readJsonBody(req);
      if (body.confirmDelete !== true) {
        return sendJson(res, 400, {
          error: 'Explicit deletion confirmation is required.',
        });
      }
      if (requireReauth && !requireReauth(admin, res, body)) return true;

      const deleteCompletedJobs = Boolean(body.deleteCompletedJobs);
      const assignedHostLabel =
        student.assigned_hostname ??
        (student.last_assigned_hostname ? `${student.last_assigned_hostname} (Removed)` : 'Unassigned');

      let deletedCompletedJobsCount = 0;
      let keptActiveJobsCount = 0;

      db.exec('BEGIN IMMEDIATE;');
      try {
        keptActiveJobsCount = db
          .prepare(
            `SELECT COUNT(*) AS c FROM account_provisioning_jobs
             WHERE student_id = ? AND status IN ('pending', 'claimed')`,
          )
          .get(studentId).c;

        if (deleteCompletedJobs) {
          // Only remove completed, dry-run, failed, expired, or cancelled results — NEVER pending/claimed jobs!
          const delJobs = db
            .prepare(
              `DELETE FROM account_provisioning_jobs
               WHERE student_id = ? AND status NOT IN ('pending', 'claimed')`,
            )
            .run(studentId);
          deletedCompletedJobsCount = delJobs.changes;
        }

        // Detach any remaining jobs cleanly so SQLite preserves them even on older DBs
        db.prepare(`UPDATE account_provisioning_jobs SET student_id = NULL WHERE student_id = ?`).run(studentId);

        // Delete strictly the student database record (NEVER deletes Windows accounts/profiles/files)
        db.prepare(`DELETE FROM student_accounts WHERE id = ?`).run(studentId);
        db.exec('COMMIT;');
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }

      const cleanIp = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      const summary =
        `Deleted student database record "${student.student_name}" (${student.admission_number}, @${student.username}, PC: ${assignedHostLabel}). ` +
        `Windows account, profile, and student files were NOT deleted. ` +
        `Completed jobs deleted: ${deletedCompletedJobsCount}. Active pending/processing jobs preserved: ${keptActiveJobsCount}.`;

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'STUDENT_RECORD_DELETED',
        targetType: 'student_account',
        targetId: studentId,
        targetComputer: student.assigned_hostname ?? student.last_assigned_hostname ?? null,
        ipAddress: cleanIp,
        outcome: 'success',
        summary,
        metadata: {
          admissionNumber: student.admission_number,
          studentName: student.student_name,
          username: student.username,
          assignedHostname: assignedHostLabel,
          deleteCompletedJobs,
          deletedCompletedJobsCount,
          keptActiveJobsCount,
          windowsAccountDeleted: false,
        },
      });
      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'student_account',
        action: 'STUDENT_RECORD_DELETED',
        targetComputer: student.assigned_hostname ?? student.last_assigned_hostname ?? null,
        outcome: 'success',
        summary,
      });

      return sendJson(res, 200, {
        ok: true,
        studentId,
        admissionNumber: student.admission_number,
        studentName: student.student_name,
        username: student.username,
        assignedHostname: assignedHostLabel,
        deletedCompletedJobsCount,
        keptActiveJobsCount,
      });
    }

    // --- Super Admin-Only Permanent Deletion: Provisioning Results ---
    if (method === 'POST' && pathname === '/api/provisioning/jobs/bulk-delete') {
      const admin = ensureSuperAdmin(req, res, 'bulk-deleting provisioning results');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (body.confirmDelete !== true) {
        return sendJson(res, 400, { error: 'Explicit confirmation is required.' });
      }
      const rawIds = Array.isArray(body.jobIds)
        ? [...new Set(body.jobIds.map((v) => String(v ?? '').trim()).filter(Boolean))]
        : [];
      if (rawIds.length === 0) {
        return sendJson(res, 400, { error: 'Select at least one completed provisioning result to delete.' });
      }
      if (requireReauth && !requireReauth(admin, res, body)) return true;

      let deletedCount = 0;
      let skippedActiveCount = 0;
      let notFoundCount = 0;

      db.exec('BEGIN IMMEDIATE;');
      try {
        const findStmt = db.prepare(`SELECT id, status FROM account_provisioning_jobs WHERE id = ?`);
        const delStmt = db.prepare(
          `DELETE FROM account_provisioning_jobs WHERE id = ? AND status NOT IN ('pending', 'claimed')`,
        );
        for (const id of rawIds) {
          const row = findStmt.get(id);
          if (!row) {
            notFoundCount += 1;
          } else if (row.status === 'pending' || row.status === 'claimed') {
            skippedActiveCount += 1;
          } else {
            deletedCount += delStmt.run(id).changes;
          }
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

      const cleanIp = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      const summary = `Deleted ${deletedCount} selected provisioning result(s). Skipped ${skippedActiveCount} active pending/processing job(s).`;
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'PROVISIONING_JOBS_BULK_DELETED',
        targetType: 'account_provisioning_jobs',
        ipAddress: cleanIp,
        outcome: 'success',
        summary,
        metadata: { requestedCount: rawIds.length, deletedCount, skippedActiveCount, notFoundCount },
      });
      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'provisioning',
        action: 'PROVISIONING_JOBS_BULK_DELETED',
        outcome: 'success',
        summary,
      });

      return sendJson(res, 200, { ok: true, deletedCount, skippedActiveCount, notFoundCount });
    }

    if (method === 'POST' && pathname === '/api/provisioning/jobs/clear-completed') {
      const admin = ensureSuperAdmin(req, res, 'clearing completed provisioning results');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (body.confirmDelete !== true) {
        return sendJson(res, 400, { error: 'Explicit confirmation is required.' });
      }
      if (requireReauth && !requireReauth(admin, res, body)) return true;

      let deletedCount = 0;
      let keptActiveCount = 0;
      db.exec('BEGIN IMMEDIATE;');
      try {
        keptActiveCount = db
          .prepare(`SELECT COUNT(*) AS c FROM account_provisioning_jobs WHERE status IN ('pending', 'claimed')`)
          .get().c;
        deletedCount = db
          .prepare(`DELETE FROM account_provisioning_jobs WHERE status NOT IN ('pending', 'claimed')`)
          .run().changes;
        db.exec('COMMIT;');
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }

      const cleanIp = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      const summary = `Cleared ${deletedCount} completed/failed/expired/Dry-Run provisioning result(s). Preserved ${keptActiveCount} pending/processing job(s).`;
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'PROVISIONING_JOBS_CLEARED',
        targetType: 'account_provisioning_jobs',
        ipAddress: cleanIp,
        outcome: 'success',
        summary,
        metadata: { deletedCount, keptActiveCount },
      });
      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'provisioning',
        action: 'PROVISIONING_JOBS_CLEARED',
        outcome: 'success',
        summary,
      });

      return sendJson(res, 200, { ok: true, deletedCount, keptActiveCount });
    }

    const deleteJobMatch = pathname.match(/^\/api\/provisioning\/jobs\/([^/]+)$/);
    if (method === 'DELETE' && deleteJobMatch) {
      const admin = ensureSuperAdmin(req, res, 'deleting a provisioning result');
      if (!admin) return true;
      const jobId = decodeURIComponent(deleteJobMatch[1]);
      const job = db.prepare(`SELECT * FROM account_provisioning_jobs WHERE id = ?`).get(jobId);
      if (!job) return sendJson(res, 404, { error: 'Provisioning result not found.' });
      if (job.status === 'pending' || job.status === 'claimed') {
        return sendJson(res, 409, {
          error: 'Pending or currently processing provisioning jobs cannot be deleted.',
        });
      }

      const body = await readJsonBody(req);
      if (body.confirmDelete !== true) {
        return sendJson(res, 400, { error: 'Explicit confirmation is required.' });
      }
      if (requireReauth && !requireReauth(admin, res, body)) return true;

      db.prepare(`DELETE FROM account_provisioning_jobs WHERE id = ? AND status NOT IN ('pending', 'claimed')`).run(jobId);

      const cleanIp = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      const summary = `Deleted provisioning result ${jobId} (${job.action} · ${job.username} on ${job.hostname}, status=${job.status}).`;
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'PROVISIONING_JOB_DELETED',
        targetType: 'account_provisioning_jobs',
        targetId: jobId,
        targetComputer: job.hostname,
        ipAddress: cleanIp,
        outcome: 'success',
        summary,
        metadata: { action: job.action, username: job.username, status: job.status, admissionNumber: job.admission_number },
      });
      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'provisioning',
        action: 'PROVISIONING_JOB_DELETED',
        targetComputer: job.hostname,
        outcome: 'success',
        summary,
      });

      return sendJson(res, 200, { ok: true, jobId });
    }

    return false;
  }

  return {
    handle,
    sweepExpiredJobs,
    scrubSecretsForComputer,
    transientSecretCount: () => transientJobSecrets.size,
  };
}
