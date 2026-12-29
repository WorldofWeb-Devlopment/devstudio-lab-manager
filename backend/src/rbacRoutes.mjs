import crypto from 'node:crypto';
import net from 'node:net';
import {
  PERMISSION_CATALOG,
  ROLE_IDS,
  validateLabAdminPermissionList,
} from './permissions.mjs';
import {
  hashPasswordArgon2id,
  verifyPasswordWithUpgrade,
  validateAdminPasswordPolicy,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
  constantTimeEqualHex,
  generateTotpSecret,
  buildTotpUri,
  verifyTotpCode,
  encryptStringGcm,
  decryptStringGcm,
  verifyOwnerMigrationToken,
  consumeOwnerMigrationToken,
  sha256Hex,
} from './security.mjs';

function isValidUsername(name) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,62}$/.test(String(name ?? '').trim());
}

function isValidEmail(email) {
  const clean = String(email ?? '').trim();
  if (!clean) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) && clean.length <= 160;
}

function isValidIpv4(ip) {
  return net.isIPv4(String(ip ?? '').trim());
}

function resolveWorkstationAssignment(db, body) {
  const rawPcId = String(body.assignedComputerId ?? '').trim();
  let assignedComputerId = null;
  let assignedComputerName = String(body.assignedComputerName ?? '').trim().slice(0, 64) || null;
  let assignedIpAddress = String(body.assignedIpAddress ?? '').trim() || null;
  let assignedDeviceUuid = null;
  const restrictToAssignedComputer = Boolean(body.restrictToAssignedComputer);

  if (rawPcId) {
    const pc = db.prepare('SELECT * FROM computers WHERE id = ?').get(rawPcId);
    if (!pc) return { error: 'Selected registered workstation was not found.' };
    if (pc.enrollment_status === 'revoked') {
      return { error: `Workstation "${pc.hostname}" is revoked and cannot be assigned to a Lab Admin.` };
    }
    assignedComputerId = pc.id;
    assignedComputerName = assignedComputerName || pc.hostname;
    assignedIpAddress = assignedIpAddress || pc.ip_address;
    assignedDeviceUuid = pc.device_uuid || null;
  }

  if (assignedIpAddress && !isValidIpv4(assignedIpAddress)) {
    return { error: 'Assigned IP Address must be a valid IPv4 address (e.g., 192.168.0.210).' };
  }
  if (restrictToAssignedComputer && !assignedIpAddress) {
    return { error: 'Assigned IP Address is required when restricting login to an assigned computer.' };
  }
  if (restrictToAssignedComputer && !assignedComputerName) {
    return { error: 'Assigned Computer Name is required when restricting login to an assigned computer.' };
  }

  return {
    assignedComputerId,
    assignedComputerName,
    assignedIpAddress,
    assignedDeviceUuid,
    restrictToAssignedComputer: restrictToAssignedComputer ? 1 : 0,
  };
}

function mapAdminRow(row, store, activeSessionCount = 0) {
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    email: row.email ?? null,
    role: row.role,
    isActive: Boolean(row.is_active),
    isPrimarySuperAdmin: Boolean(row.is_primary_super_admin),
    totpEnabled: Boolean(row.totp_enabled),
    lastLoginAtIso: row.last_login_at ?? null,
    lastLoginIp: row.last_login_ip ?? null,
    passwordChangedAtIso: row.password_changed_at ?? null,
    assignedComputerId: row.assigned_computer_id ?? null,
    assignedComputerName: row.assigned_computer_name ?? null,
    assignedIpAddress: row.assigned_ip_address ?? null,
    assignedDeviceUuid: row.assigned_device_uuid ?? null,
    restrictToAssignedComputer: Boolean(row.restrict_to_assigned_computer),
    activeSessionCount,
    permissions: store.getUserPermissions(row.id, row.role),
    createdAtIso: row.created_at,
    updatedAtIso: row.updated_at ?? row.created_at,
  };
}

export function createAndStoreRecoveryCodes(db, userId, count = 10) {
  const plainCodes = generateRecoveryCodes(count);
  const nowIso = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
    const ins = db.prepare(
      `INSERT INTO recovery_codes (id, user_id, code_salt, code_hash, code_preview, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    );
    for (const code of plainCodes) {
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashRecoveryCode(code, salt);
      const preview = `${code.slice(0, 10)}-••••-${code.slice(-4)}`;
      ins.run(`rc-${crypto.randomBytes(6).toString('hex')}`, userId, salt, hash, preview, nowIso);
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
  return plainCodes;
}

export function createRbacHandler({
  store,
  config,
  masterKey,
  readJsonBody,
  sendJson,
  requireAdmin,
  requirePermission,
  requireReauth,
  issueSessionCookiesAndToken,
  clearSessionResponseCookies,
  recoverRateLimit,
}) {
  const db = store.raw;

  async function handle(req, res, pathname, method, remoteIp) {
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');

    // --- Public Recovery via Single-Use Recovery Code ---
    if (method === 'POST' && pathname === '/api/auth/recover') {
      if (!recoverRateLimit(cleanIp)) {
        return sendJson(res, 429, { error: 'Too many recovery attempts. Please wait 15 minutes.' });
      }
      const body = await readJsonBody(req);
      const username = String(body.username ?? '').trim();
      const recoveryCode = normalizeRecoveryCode(body.recoveryCode);
      const newPassword = String(body.newPassword ?? '');
      const confirmPassword = String(body.confirmPassword ?? newPassword);

      if (!username || !recoveryCode || !newPassword) {
        return sendJson(res, 400, { error: 'Username, recovery code, and new password are required.' });
      }
      if (newPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'New password and confirmation do not match.' });
      }
      const pwErr = validateAdminPasswordPolicy(newPassword, username);
      if (pwErr) return sendJson(res, 400, { error: pwErr });

      const user = db.prepare('SELECT * FROM admin_users WHERE username = ?').get(username);
      if (!user || !user.is_active) {
        store.recordAuthAttempt({
          username,
          ipAddress: cleanIp,
          success: false,
          reason: 'recovery_failed_user',
          userAgent: req.headers['user-agent'],
        });
        return sendJson(res, 401, { error: 'Invalid username or recovery code.' });
      }

      const candidates = db
        .prepare('SELECT id, code_salt, code_hash, code_preview FROM recovery_codes WHERE user_id = ? AND used_at IS NULL')
        .all(user.id);
      let matched = null;
      for (const rc of candidates) {
        const computed = hashRecoveryCode(recoveryCode, rc.code_salt);
        if (constantTimeEqualHex(computed, rc.code_hash)) {
          matched = rc;
          break;
        }
      }
      if (!matched) {
        store.recordAuthAttempt({
          username,
          ipAddress: cleanIp,
          success: false,
          reason: 'recovery_failed_code',
          userAgent: req.headers['user-agent'],
        });
        store.audit({
          actorUserId: user.id,
          actorName: user.full_name,
          actorRole: user.role,
          action: 'RECOVERY_CODE_FAILED',
          targetType: 'admin_user',
          targetId: user.id,
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Failed account recovery attempt for "${user.username}".`,
        });
        return sendJson(res, 401, { error: 'Invalid username or recovery code.' });
      }

      const nowIso = new Date().toISOString();
      const newHash = hashPasswordArgon2id(newPassword);
      db.exec('BEGIN IMMEDIATE;');
      try {
        const upd = db
          .prepare('UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
          .run(nowIso, matched.id);
        if (upd.changes !== 1) {
          db.exec('ROLLBACK;');
          return sendJson(res, 409, { error: 'Recovery code was already used.' });
        }
        db.prepare('UPDATE admin_users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?').run(
          newHash,
          nowIso,
          nowIso,
          user.id,
        );
        // Immediate invalidation of all existing sessions
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(user.id);
        db.exec('COMMIT;');
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }

      const remaining = db
        .prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ? AND used_at IS NULL')
        .get(user.id).c;

      store.audit({
        actorUserId: user.id,
        actorName: user.full_name,
        actorRole: user.role,
        action: 'ACCOUNT_RECOVERED',
        targetType: 'admin_user',
        targetId: user.id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Account "${user.username}" recovered using single-use recovery code ${matched.code_preview}. All active sessions invalidated. ${remaining} code(s) remaining.`,
      });

      return sendJson(res, 200, {
        ok: true,
        remainingRecoveryCodes: remaining,
        message: 'Password reset succeeded and all previous sessions were signed out. Sign in with your new password.',
      });
    }

    // --- Reauthentication for Sensitive Operations ---
    if (method === 'POST' && pathname === '/api/auth/reauth') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const body = await readJsonBody(req);
      const password = String(body.password ?? '');
      const totpCode = String(body.totpCode ?? '').trim();
      const user = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(admin.userId);
      if (!user) return sendJson(res, 401, { error: 'Account not found.' });

      const pwCheck = verifyPasswordWithUpgrade(password, user.password_hash);
      if (!pwCheck.valid) {
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'REAUTH_FAILED',
          targetType: 'admin_session',
          targetId: admin.sessionId,
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Failed reauthentication prompt for "${admin.username}".`,
        });
        return sendJson(res, 401, { error: 'Incorrect password.' });
      }
      if (user.totp_enabled && user.totp_secret_enc) {
        const secret = decryptStringGcm(user.totp_secret_enc, masterKey);
        if (!verifyTotpCode(secret, totpCode)) {
          return sendJson(res, 401, { error: 'Valid 6-digit authenticator code required.' });
        }
      }
      if (pwCheck.needsUpgrade) {
        db.prepare('UPDATE admin_users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
          hashPasswordArgon2id(password),
          new Date().toISOString(),
          user.id,
        );
      }

      const reauthUntilIso = new Date(Date.now() + 5 * 60_000).toISOString();
      db.prepare('UPDATE admin_sessions SET reauth_until = ? WHERE id = ?').run(reauthUntilIso, admin.sessionId);
      return sendJson(res, 200, { ok: true, reauthUntilIso });
    }

    // --- Legacy Admin -> Primary Super Admin Migration ---
    if (method === 'POST' && pathname === '/api/auth/migrate-super-admin') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const existingPrimary = db
        .prepare('SELECT id FROM admin_users WHERE is_primary_super_admin = 1')
        .get();
      if (existingPrimary) {
        return sendJson(res, 409, { error: 'Primary Super Admin is already configured.' });
      }

      const body = await readJsonBody(req);
      const currentPassword = String(body.currentPassword ?? '');
      const ownerToken = String(body.ownerToken ?? '').trim();
      const fullName = String(body.fullName ?? admin.fullName).trim();
      const username = String(body.username ?? admin.username).trim();
      const email = String(body.email ?? '').trim() || null;
      const newPassword = String(body.newPassword ?? '');
      const confirmPassword = String(body.confirmPassword ?? '');

      if (!isValidUsername(username)) {
        return sendJson(res, 400, { error: 'Username must be 3-63 chars (letters, numbers, ., _, -).' });
      }
      if (!isValidEmail(email)) {
        return sendJson(res, 400, { error: 'Enter a valid email address or leave blank.' });
      }
      if (newPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'New password and confirmation do not match.' });
      }
      const pwErr = validateAdminPasswordPolicy(newPassword, username);
      if (pwErr) return sendJson(res, 400, { error: pwErr });

      const user = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(admin.userId);
      if (!verifyPasswordWithUpgrade(currentPassword, user.password_hash).valid) {
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'SUPER_ADMIN_MIGRATION_FAILED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Migration rejected: incorrect current administrator password for "${admin.username}".`,
        });
        return sendJson(res, 401, { error: 'Current administrator password is incorrect.' });
      }

      if (!verifyOwnerMigrationToken(config.certDir, ownerToken)) {
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'SUPER_ADMIN_MIGRATION_FAILED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: 'Migration rejected: invalid local server-owner confirmation token.',
        });
        return sendJson(res, 403, {
          error: 'Invalid local server-owner confirmation token. Read it from backend/certs/.owner-migration-token on the Admin PC.',
        });
      }

      const nowIso = new Date().toISOString();
      const newHash = hashPasswordArgon2id(newPassword);
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(
          `UPDATE admin_users
           SET username = ?, full_name = ?, email = ?, role = 'SUPER_ADMIN', role_id = ?,
               is_primary_super_admin = 1, is_active = 1, password_hash = ?,
               password_changed_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(username, fullName, email, ROLE_IDS.SUPER_ADMIN, newHash, nowIso, nowIso, user.id);
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(user.id);
        db.exec('COMMIT;');
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }

      const recoveryCodes = createAndStoreRecoveryCodes(db, user.id, 10);
      consumeOwnerMigrationToken(config.certDir);

      const session = issueSessionCookiesAndToken(req, res, {
        userId: user.id,
        ipAddress: cleanIp,
      });

      store.audit({
        actorUserId: user.id,
        actorName: fullName,
        actorRole: 'SUPER_ADMIN',
        action: 'SUPER_ADMIN_MIGRATED',
        targetType: 'admin_user',
        targetId: user.id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Upgraded existing administrator "${username}" to Primary Super Admin (Argon2id + 10 recovery codes generated).`,
      });

      const updated = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(user.id);
      return sendJson(res, 200, {
        ...session,
        user: mapAdminRow(updated, store, 1),
        recoveryCodes,
      });
    }

    // --- Own Password Change ---
    if (method === 'POST' && pathname === '/api/auth/change-password') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const body = await readJsonBody(req);
      const currentPassword = String(body.currentPassword ?? '');
      const newPassword = String(body.newPassword ?? '');
      const confirmPassword = String(body.confirmPassword ?? '');

      if (newPassword !== confirmPassword) {
        return sendJson(res, 400, { error: 'New password and confirmation do not match.' });
      }
      const pwErr = validateAdminPasswordPolicy(newPassword, admin.username);
      if (pwErr) return sendJson(res, 400, { error: pwErr });

      const user = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(admin.userId);
      if (!verifyPasswordWithUpgrade(currentPassword, user.password_hash).valid) {
        return sendJson(res, 401, { error: 'Current password is incorrect.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE admin_users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?').run(
        hashPasswordArgon2id(newPassword),
        nowIso,
        nowIso,
        admin.userId,
      );
      // Invalidate all other sessions immediately
      db.prepare('DELETE FROM admin_sessions WHERE user_id = ? AND id != ?').run(admin.userId, admin.sessionId);

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'ADMIN_PASSWORD_CHANGED',
        targetType: 'admin_user',
        targetId: admin.userId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Administrator "${admin.username}" changed their own password (other sessions invalidated).`,
      });

      return sendJson(res, 200, { ok: true, message: 'Password updated and other active sessions signed out.' });
    }

    // --- Regenerate Recovery Codes (requires reauth) ---
    if (method === 'GET' && pathname === '/api/auth/recovery-codes/status') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const rows = db
        .prepare('SELECT code_preview, used_at, created_at FROM recovery_codes WHERE user_id = ? ORDER BY created_at DESC')
        .all(admin.userId);
      return sendJson(res, 200, {
        total: rows.length,
        remaining: rows.filter((r) => !r.used_at).length,
        codes: rows.map((r) => ({ preview: r.code_preview, usedAtIso: r.used_at, createdAtIso: r.created_at })),
      });
    }

    if (method === 'POST' && pathname === '/api/auth/recovery-codes/regenerate') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const recoveryCodes = createAndStoreRecoveryCodes(db, admin.userId, 10);
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'RECOVERY_CODES_REGENERATED',
        targetType: 'admin_user',
        targetId: admin.userId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Generated 10 fresh single-use recovery codes for "${admin.username}" (previous codes invalidated).`,
      });
      return sendJson(res, 200, { recoveryCodes });
    }

    // --- Offline Authenticator 2FA (TOTP) ---
    if (method === 'POST' && pathname === '/api/auth/totp/setup') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const secretBase32 = generateTotpSecret();
      const enc = encryptStringGcm(secretBase32, masterKey);
      db.prepare('UPDATE admin_users SET totp_secret_enc = ?, totp_enabled = 0, updated_at = ? WHERE id = ?').run(
        enc,
        new Date().toISOString(),
        admin.userId,
      );
      return sendJson(res, 200, {
        secretBase32,
        otpauthUri: buildTotpUri({ secretBase32, username: admin.username }),
      });
    }

    if (method === 'POST' && pathname === '/api/auth/totp/enable') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const body = await readJsonBody(req);
      const totpCode = String(body.totpCode ?? '').trim();
      const user = db.prepare('SELECT totp_secret_enc FROM admin_users WHERE id = ?').get(admin.userId);
      if (!user?.totp_secret_enc) {
        return sendJson(res, 400, { error: 'Run 2FA setup first to generate a secret key.' });
      }
      const secret = decryptStringGcm(user.totp_secret_enc, masterKey);
      if (!verifyTotpCode(secret, totpCode)) {
        return sendJson(res, 400, { error: 'Invalid 6-digit authenticator code.' });
      }
      db.prepare('UPDATE admin_users SET totp_enabled = 1, updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        admin.userId,
      );
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'TOTP_2FA_ENABLED',
        targetType: 'admin_user',
        targetId: admin.userId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Enabled offline authenticator 2FA for "${admin.username}".`,
      });
      return sendJson(res, 200, { ok: true, totpEnabled: true });
    }

    if (method === 'POST' && pathname === '/api/auth/totp/disable') {
      const admin = requireAdmin(req, res);
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      db.prepare('UPDATE admin_users SET totp_enabled = 0, totp_secret_enc = NULL, updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        admin.userId,
      );
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'TOTP_2FA_DISABLED',
        targetType: 'admin_user',
        targetId: admin.userId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Disabled offline authenticator 2FA for "${admin.username}".`,
      });
      return sendJson(res, 200, { ok: true, totpEnabled: false });
    }

    // --- Permission Catalog (Super Admin only) ---
    if (method === 'GET' && pathname === '/api/rbac/catalog') {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const roles = db.prepare('SELECT id, name, label, description FROM roles ORDER BY name DESC').all();
      return sendJson(res, 200, {
        permissions: PERMISSION_CATALOG,
        roles,
        myPermissions: store.getUserPermissions(admin.userId, admin.role),
      });
    }

    // --- Registered Admin Workstations List (Read-Only, Super Admin only) ---
    if (method === 'GET' && pathname === '/api/admin/workstations') {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const rows = db
        .prepare(
          `SELECT id, hostname, ip_address, group_id, source, enrollment_status, online_status, device_uuid
           FROM computers WHERE enrollment_status != 'revoked' ORDER BY hostname ASC`,
        )
        .all();
      return sendJson(res, 200, {
        workstations: rows.map((r) => ({
          id: r.id,
          hostname: r.hostname,
          ipAddress: r.ip_address,
          groupId: r.group_id,
          source: r.source,
          enrollmentStatus: r.enrollment_status,
          onlineStatus: r.online_status,
          deviceUuid: r.device_uuid ?? null,
        })),
      });
    }

    // --- Super Admin-Only Admin Management ---
    if (method === 'GET' && pathname === '/api/admin/users') {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const nowIso = new Date().toISOString();
      const rows = db.prepare('SELECT * FROM admin_users ORDER BY role DESC, username ASC').all();
      const sesCounts = db
        .prepare('SELECT user_id, COUNT(*) AS cnt FROM admin_sessions WHERE expires_at > ? AND revoked_at IS NULL GROUP BY user_id')
        .all(nowIso);
      const countMap = new Map(sesCounts.map((r) => [r.user_id, r.cnt]));
      return sendJson(res, 200, {
        users: rows.map((r) => mapAdminRow(r, store, countMap.get(r.id) ?? 0)),
      });
    }

    if (method === 'POST' && pathname === '/api/admin/users') {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      // Only Lab Admin accounts may be created here (only ONE primary Super Admin initially; no public Super Admin signup)
      if (String(body.role ?? 'LAB_ADMIN').toUpperCase() === 'SUPER_ADMIN') {
        return sendJson(res, 403, { error: 'Creating additional Super Admin accounts is disabled. Only Lab Admin accounts can be created.' });
      }

      const username = String(body.username ?? '').trim();
      const fullName = String(body.fullName ?? '').trim();
      const email = String(body.email ?? '').trim() || null;
      const password = String(body.password ?? '');
      const confirmPassword = String(body.confirmPassword ?? password);

      if (!isValidUsername(username)) {
        return sendJson(res, 400, { error: 'Username must be 3-63 characters (letters, numbers, ., _, -).' });
      }
      if (!fullName) return sendJson(res, 400, { error: 'Full name is required.' });
      if (!isValidEmail(email)) return sendJson(res, 400, { error: 'Invalid email address.' });
      if (password !== confirmPassword) return sendJson(res, 400, { error: 'Passwords do not match.' });
      const pwErr = validateAdminPasswordPolicy(password, username);
      if (pwErr) return sendJson(res, 400, { error: pwErr });

      const existing = db.prepare('SELECT id FROM admin_users WHERE username = ?').get(username);
      if (existing) return sendJson(res, 409, { error: `Administrator "${username}" already exists.` });

      let permissionsToSet;
      if (Array.isArray(body.permissions)) {
        const check = validateLabAdminPermissionList(body.permissions);
        if (check.error) return sendJson(res, 403, { error: check.error });
        permissionsToSet = check.permissions;
      }

      const ws = resolveWorkstationAssignment(db, body);
      if (ws.error) return sendJson(res, 400, { error: ws.error });

      const id = `adm-${crypto.randomBytes(6).toString('hex')}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO admin_users
         (id, username, full_name, email, role, role_id, is_active, is_primary_super_admin,
          password_hash, password_changed_at, assigned_computer_id, assigned_computer_name,
          assigned_ip_address, assigned_device_uuid, restrict_to_assigned_computer, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'LAB_ADMIN', ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        username,
        fullName,
        email,
        ROLE_IDS.LAB_ADMIN,
        hashPasswordArgon2id(password),
        nowIso,
        ws.assignedComputerId,
        ws.assignedComputerName,
        ws.assignedIpAddress,
        ws.assignedDeviceUuid,
        ws.restrictToAssignedComputer,
        nowIso,
        nowIso,
      );

      if (permissionsToSet) {
        store.setUserPermissions(id, permissionsToSet, admin.fullName);
      } else {
        store.seedDefaultLabAdminPermissions(id, admin.fullName);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'LAB_ADMIN_CREATED',
        targetType: 'admin_user',
        targetId: id,
        targetComputer: ws.assignedComputerName,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Created Lab Admin account "${username}" (${fullName})${ws.assignedIpAddress ? ` assigned to ${ws.assignedComputerName || 'workstation'} (${ws.assignedIpAddress}, restricted=${Boolean(ws.restrictToAssignedComputer)})` : ''}.`,
        metadata: {
          permissionsCount: store.getUserPermissions(id, 'LAB_ADMIN').length,
          assignedIpAddress: ws.assignedIpAddress,
          restrictToAssignedComputer: Boolean(ws.restrictToAssignedComputer),
        },
      });

      const created = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(id);
      return sendJson(res, 201, { user: mapAdminRow(created, store, 0) });
    }

    const editUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (method === 'PATCH' && editUserMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const targetId = decodeURIComponent(editUserMatch[1]);
      const target = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      if (!target) return sendJson(res, 404, { error: 'Administrator not found.' });
      if (target.role === 'SUPER_ADMIN' && target.id !== admin.userId) {
        return sendJson(res, 403, { error: 'Cannot modify another Super Admin account.' });
      }
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const fullName = body.fullName !== undefined ? String(body.fullName).trim() : target.full_name;
      const email = body.email !== undefined ? String(body.email).trim() || null : target.email;
      if (!fullName) return sendJson(res, 400, { error: 'Full name cannot be empty.' });
      if (!isValidEmail(email)) return sendJson(res, 400, { error: 'Invalid email address.' });

      const wsFieldsProvided =
        body.assignedComputerId !== undefined ||
        body.assignedComputerName !== undefined ||
        body.assignedIpAddress !== undefined ||
        body.restrictToAssignedComputer !== undefined;

      let ws = {
        assignedComputerId: target.assigned_computer_id,
        assignedComputerName: target.assigned_computer_name,
        assignedIpAddress: target.assigned_ip_address,
        assignedDeviceUuid: target.assigned_device_uuid,
        restrictToAssignedComputer: target.restrict_to_assigned_computer ? 1 : 0,
      };
      let workstationChanged = false;

      if (target.role !== 'SUPER_ADMIN' && wsFieldsProvided) {
        const parsedWs = resolveWorkstationAssignment(db, {
          assignedComputerId: body.assignedComputerId !== undefined ? body.assignedComputerId : target.assigned_computer_id,
          assignedComputerName: body.assignedComputerName !== undefined ? body.assignedComputerName : target.assigned_computer_name,
          assignedIpAddress: body.assignedIpAddress !== undefined ? body.assignedIpAddress : target.assigned_ip_address,
          restrictToAssignedComputer:
            body.restrictToAssignedComputer !== undefined ? body.restrictToAssignedComputer : Boolean(target.restrict_to_assigned_computer),
        });
        if (parsedWs.error) return sendJson(res, 400, { error: parsedWs.error });
        ws = parsedWs;
        workstationChanged =
          ws.assignedComputerId !== target.assigned_computer_id ||
          ws.assignedComputerName !== target.assigned_computer_name ||
          ws.assignedIpAddress !== target.assigned_ip_address ||
          ws.assignedDeviceUuid !== target.assigned_device_uuid ||
          ws.restrictToAssignedComputer !== (target.restrict_to_assigned_computer ? 1 : 0);
      }

      db.prepare(
        `UPDATE admin_users
         SET full_name = ?, email = ?, assigned_computer_id = ?, assigned_computer_name = ?,
             assigned_ip_address = ?, assigned_device_uuid = ?, restrict_to_assigned_computer = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        fullName,
        email,
        ws.assignedComputerId,
        ws.assignedComputerName,
        ws.assignedIpAddress,
        ws.assignedDeviceUuid,
        ws.restrictToAssignedComputer,
        new Date().toISOString(),
        targetId,
      );

      if (workstationChanged) {
        // Immediately invalidate previous Lab Admin sessions on workstation/IP change
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(targetId);
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'LAB_ADMIN_WORKSTATION_CHANGED',
          targetType: 'admin_user',
          targetId,
          targetComputer: ws.assignedComputerName,
          ipAddress: cleanIp,
          outcome: 'success',
          summary: `Changed assigned workstation for Lab Admin "${target.username}": ${target.assigned_computer_name || 'None'} (${target.assigned_ip_address || '—'}) -> ${ws.assignedComputerName || 'None'} (${ws.assignedIpAddress || '—'}, restricted=${Boolean(ws.restrictToAssignedComputer)}). Previous sessions invalidated.`,
          metadata: {
            previousComputerName: target.assigned_computer_name,
            previousIpAddress: target.assigned_ip_address,
            newComputerName: ws.assignedComputerName,
            newIpAddress: ws.assignedIpAddress,
            restrictToAssignedComputer: Boolean(ws.restrictToAssignedComputer),
            sessionsInvalidated: true,
          },
        });
      } else {
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'ADMIN_UPDATED',
          targetType: 'admin_user',
          targetId,
          ipAddress: cleanIp,
          outcome: 'success',
          summary: `Updated profile details for administrator "${target.username}".`,
        });
      }

      const updated = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      return sendJson(res, 200, { user: mapAdminRow(updated, store, 0), sessionsInvalidated: workstationChanged });
    }

    // Dedicated Super Admin-only endpoint: Change Assigned Computer / IP for a Lab Admin
    const assignWsMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/assign-workstation$/);
    if (method === 'POST' && assignWsMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const targetId = decodeURIComponent(assignWsMatch[1]);
      const target = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      if (!target) return sendJson(res, 404, { error: 'Administrator not found.' });
      if (target.role === 'SUPER_ADMIN') {
        return sendJson(res, 403, { error: 'Workstation IP restriction applies only to Lab Admin accounts.' });
      }
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const ws = resolveWorkstationAssignment(db, body);
      if (ws.error) return sendJson(res, 400, { error: ws.error });

      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE admin_users
         SET assigned_computer_id = ?, assigned_computer_name = ?, assigned_ip_address = ?,
             assigned_device_uuid = ?, restrict_to_assigned_computer = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        ws.assignedComputerId,
        ws.assignedComputerName,
        ws.assignedIpAddress,
        ws.assignedDeviceUuid,
        ws.restrictToAssignedComputer,
        nowIso,
        targetId,
      );

      // Immediately invalidate ALL previous Lab Admin sessions (preserving username & permissions)
      const revoked = db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(targetId).changes;

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'LAB_ADMIN_WORKSTATION_CHANGED',
        targetType: 'admin_user',
        targetId,
        targetComputer: ws.assignedComputerName,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Reassigned Lab Admin "${target.username}" from ${target.assigned_computer_name || 'Unassigned'} (${target.assigned_ip_address || '—'}) to ${ws.assignedComputerName || 'Unassigned'} (${ws.assignedIpAddress || '—'}, restricted=${Boolean(ws.restrictToAssignedComputer)}). Invalidated ${revoked} active session(s).`,
        metadata: {
          previousComputerName: target.assigned_computer_name,
          previousIpAddress: target.assigned_ip_address,
          newComputerName: ws.assignedComputerName,
          newIpAddress: ws.assignedIpAddress,
          verifiedDeviceUuid: ws.assignedDeviceUuid,
          restrictToAssignedComputer: Boolean(ws.restrictToAssignedComputer),
          revokedSessionsCount: revoked,
        },
      });

      const updated = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      return sendJson(res, 200, {
        ok: true,
        user: mapAdminRow(updated, store, 0),
        revokedSessionsCount: revoked,
      });
    }

    if (method === 'DELETE' && editUserMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const targetId = decodeURIComponent(editUserMatch[1]);
      const target = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      if (!target) return sendJson(res, 404, { error: 'Administrator not found.' });
      if (target.role === 'SUPER_ADMIN') {
        const superCount = db.prepare(`SELECT COUNT(*) AS c FROM admin_users WHERE role = 'SUPER_ADMIN' AND is_active = 1`).get().c;
        if (superCount <= 1 || target.is_primary_super_admin) {
          return sendJson(res, 403, { error: 'Cannot delete the primary or last remaining Super Admin account.' });
        }
      }
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(targetId);
      db.prepare('DELETE FROM admin_users WHERE id = ?').run(targetId);
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'LAB_ADMIN_DELETED',
        targetType: 'admin_user',
        targetId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Deleted Lab Admin account "${target.username}".`,
      });
      return sendJson(res, 200, { ok: true });
    }

    const userStatusMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/status$/);
    if (method === 'POST' && userStatusMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const targetId = decodeURIComponent(userStatusMatch[1]);
      const target = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      if (!target) return sendJson(res, 404, { error: 'Administrator not found.' });
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const isActive = Boolean(body.isActive);

      if (!isActive && target.role === 'SUPER_ADMIN') {
        const activeSupers = db
          .prepare(`SELECT COUNT(*) AS c FROM admin_users WHERE role = 'SUPER_ADMIN' AND is_active = 1`)
          .get().c;
        if (activeSupers <= 1 || target.is_primary_super_admin) {
          return sendJson(res, 403, { error: 'Cannot disable the primary or last remaining Super Admin.' });
        }
      }
      if (!isActive && target.id === admin.userId) {
        return sendJson(res, 400, { error: 'You cannot disable your own active account.' });
      }

      db.prepare('UPDATE admin_users SET is_active = ?, updated_at = ? WHERE id = ?').run(
        isActive ? 1 : 0,
        new Date().toISOString(),
        targetId,
      );
      if (!isActive) {
        // Immediate session invalidation after account disablement
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(targetId);
      }
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: isActive ? 'ADMIN_ENABLED' : 'ADMIN_DISABLED',
        targetType: 'admin_user',
        targetId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `${isActive ? 'Enabled' : 'Disabled'} administrator "${target.username}"${isActive ? '' : ' and invalidated all active sessions'}.`,
      });
      const updated = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      return sendJson(res, 200, { user: mapAdminRow(updated, store, 0) });
    }

    const userResetMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reset-password$/);
    if (method === 'POST' && userResetMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const targetId = decodeURIComponent(userResetMatch[1]);
      const target = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      if (!target) return sendJson(res, 404, { error: 'Administrator not found.' });
      if (target.role === 'SUPER_ADMIN' && target.id !== admin.userId) {
        return sendJson(res, 403, { error: 'Cannot reset another Super Admin password.' });
      }
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const newPassword = String(body.newPassword ?? '');
      const confirmPassword = String(body.confirmPassword ?? newPassword);
      if (newPassword !== confirmPassword) return sendJson(res, 400, { error: 'Passwords do not match.' });
      const pwErr = validateAdminPasswordPolicy(newPassword, target.username);
      if (pwErr) return sendJson(res, 400, { error: pwErr });

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE admin_users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?').run(
        hashPasswordArgon2id(newPassword),
        nowIso,
        nowIso,
        targetId,
      );
      // Immediate session invalidation after password reset
      db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(targetId);

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'ADMIN_PASSWORD_RESET',
        targetType: 'admin_user',
        targetId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Reset password for "${target.username}" and invalidated all active sessions.`,
      });
      return sendJson(res, 200, { ok: true, message: 'Password reset and all active sessions revoked.' });
    }

    const userPermsMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/permissions$/);
    if (method === 'PUT' && userPermsMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const targetId = decodeURIComponent(userPermsMatch[1]);
      const target = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      if (!target) return sendJson(res, 404, { error: 'Administrator not found.' });
      if (target.role === 'SUPER_ADMIN') {
        return sendJson(res, 403, { error: 'Super Admin permissions are locked and cannot be downgraded or altered.' });
      }
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const check = validateLabAdminPermissionList(body.permissions);
      if (check.error) return sendJson(res, 403, { error: check.error });

      const before = store.getUserPermissions(targetId, target.role);
      store.setUserPermissions(targetId, check.permissions, admin.fullName);

      const labelMap = new Map(PERMISSION_CATALOG.map((p) => [p.key, p.label]));
      const beforeSet = new Set(before);
      const afterSet = new Set(check.permissions);
      const added = check.permissions.filter((k) => !beforeSet.has(k));
      const removed = before.filter((k) => !afterSet.has(k));
      const addedLabels = added.map((k) => labelMap.get(k) ?? k);
      const removedLabels = removed.map((k) => labelMap.get(k) ?? k);
      const diffParts = [];
      if (addedLabels.length > 0) diffParts.push(`Added: ${addedLabels.join(', ')}`);
      if (removedLabels.length > 0) diffParts.push(`Removed: ${removedLabels.join(', ')}`);
      const diffText = diffParts.length > 0 ? ` — ${diffParts.join(' · ')}` : ' — No changes';

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'PERMISSIONS_UPDATED',
        targetType: 'admin_user',
        targetId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Updated permissions for Lab Admin "${target.username}" (${check.permissions.length} enabled)${diffText}.`,
        metadata: { before, after: check.permissions, added, removed },
      });

      const updated = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(targetId);
      return sendJson(res, 200, { user: mapAdminRow(updated, store, 0) });
    }

    const loginHistMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/login-history$/);
    if (method === 'GET' && loginHistMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const targetId = decodeURIComponent(loginHistMatch[1]);
      const target = db.prepare('SELECT username FROM admin_users WHERE id = ?').get(targetId);
      if (!target) return sendJson(res, 404, { error: 'Administrator not found.' });
      const attempts = db
        .prepare('SELECT id, username, ip_address, success, reason, user_agent, created_at FROM auth_attempts WHERE LOWER(username) = LOWER(?) ORDER BY created_at DESC LIMIT 100')
        .all(target.username);
      return sendJson(res, 200, {
        attempts: attempts.map((a) => ({
          id: a.id,
          username: a.username,
          ipAddress: a.ip_address,
          success: Boolean(a.success),
          reason: a.reason,
          userAgent: a.user_agent,
          timestampIso: a.created_at,
        })),
      });
    }

    // --- Session Management (Super Admin only) ---
    if (method === 'GET' && pathname === '/api/admin/sessions') {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const nowIso = new Date().toISOString();
      const rows = db
        .prepare(
          `SELECT s.id, s.user_id, s.device_info, s.ip_address, s.created_at, s.last_activity_at, s.expires_at,
                  u.username, u.full_name, u.role
           FROM admin_sessions s
           JOIN admin_users u ON u.id = s.user_id
           WHERE s.expires_at > ? AND s.revoked_at IS NULL
           ORDER BY COALESCE(s.last_activity_at, s.created_at) DESC`,
        )
        .all(nowIso);
      return sendJson(res, 200, {
        sessions: rows.map((r) => ({
          id: r.id,
          userId: r.user_id,
          username: r.username,
          fullName: r.full_name,
          role: r.role,
          deviceInfo: r.device_info || 'Browser',
          ipAddress: r.ip_address || 'unknown',
          loginTimeIso: r.created_at,
          lastActivityIso: r.last_activity_at || r.created_at,
          expiresAtIso: r.expires_at,
          isCurrent: r.id === admin.sessionId,
        })),
      });
    }

    const revokeSesMatch = pathname.match(/^\/api\/admin\/sessions\/([^/]+)\/revoke$/);
    if (method === 'POST' && revokeSesMatch) {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const sesId = decodeURIComponent(revokeSesMatch[1]);
      const row = db
        .prepare(
          `SELECT s.id, u.username, u.full_name FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id WHERE s.id = ?`,
        )
        .get(sesId);
      if (!row) return sendJson(res, 404, { error: 'Session not found.' });
      db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(sesId);
      if (sesId === admin.sessionId) {
        clearSessionResponseCookies(res);
      }
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SESSION_FORCE_LOGOUT',
        targetType: 'admin_session',
        targetId: sesId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Forced logout of session for "${row.username}".`,
      });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/admin/sessions/revoke-all') {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const includeCurrent = body.includeCurrent === true;
      const targetUserId = body.userId ? String(body.userId) : null;

      let changes = 0;
      if (targetUserId) {
        changes = db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(targetUserId).changes;
      } else if (includeCurrent) {
        changes = db.prepare('DELETE FROM admin_sessions').run().changes;
        clearSessionResponseCookies(res);
      } else {
        changes = db.prepare('DELETE FROM admin_sessions WHERE id != ?').run(admin.sessionId).changes;
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SESSIONS_REVOKED_ALL',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: targetUserId
          ? `Revoked all ${changes} active session(s) for user ${targetUserId}.`
          : `Revoked ${changes} active session(s) (includeCurrent=${includeCurrent}).`,
      });
      return sendJson(res, 200, { ok: true, revokedCount: changes });
    }

    // --- Protected Security Audit Logs (Super Admin ONLY — Append-Only, NEVER Deletable) ---
    if (method === 'GET' && pathname === '/api/admin/audit-logs') {
      const admin = requirePermission(req, res, 'system.admin_management');
      if (!admin) return true;
      const rows = db
        .prepare('SELECT * FROM security_audit_logs ORDER BY created_at DESC LIMIT 1000')
        .all();
      return sendJson(res, 200, {
        logs: rows.map((r) => {
          let metadata = undefined;
          if (r.metadata_json) {
            try {
              metadata = JSON.parse(r.metadata_json);
            } catch {
              metadata = undefined;
            }
          }
          return {
            id: r.id,
            actorUserId: r.actor_user_id,
            actorName: r.actor_name,
            actorRole: r.actor_role,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            targetComputer: r.target_computer,
            ipAddress: r.ip_address,
            outcome: r.outcome,
            summary: r.summary,
            metadata,
            timestampIso: r.created_at,
          };
        }),
      });
    }

    if (method === 'DELETE' && pathname.startsWith('/api/admin/audit-logs')) {
      return sendJson(res, 403, { error: 'Security audit logs are immutable and cannot be deleted.' });
    }

    // --- Ordinary Usage History Deletion (Super Admin + Reauth + Confirmation ONLY) ---
    if (method === 'DELETE' && pathname === '/api/history/usage') {
      const admin = requirePermission(req, res, 'reports.delete_history');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (body.confirmDelete !== true) {
        return sendJson(res, 400, { error: 'Explicit confirmation is required to delete ordinary usage history.' });
      }
      if (!requireReauth(admin, res, body)) return true;
      const beforeCount = db.prepare('SELECT COUNT(*) AS c FROM history_logs').get().c;
      const del = db.prepare('DELETE FROM history_logs').run();

      // Always record deletion inside the PROTECTED security audit log!
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'USAGE_HISTORY_DELETED',
        targetType: 'history_logs',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Deleted ${del.changes} ordinary usage history entry(ies) (of ${beforeCount}). Protected security audit logs untouched.`,
      });
      return sendJson(res, 200, { ok: true, deletedCount: del.changes });
    }

    return false;
  }

  return { handle };
}
