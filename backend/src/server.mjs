import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { loadConfig } from './config.mjs';
import { ensureTlsCredentials } from './tls.mjs';
import { openDatabase, hashPassword, verifyPasswordWithUpgrade, sha256Hex } from './db.mjs';
import {
  ensureMasterKey,
  ensureOwnerMigrationToken,
  decryptStringGcm,
  verifyTotpCode,
  validateAdminPasswordPolicy,
  parseCookies,
  serializeSessionCookies,
  clearSessionCookies,
  constantTimeEqualHex,
} from './security.mjs';
import { ROLE_IDS } from './permissions.mjs';
import { createStudentProvisioningHandler } from './studentRoutes.mjs';
import { createBulkEnrollmentHandler } from './bulkEnrollmentRoutes.mjs';
import { createRbacHandler, createAndStoreRecoveryCodes } from './rbacRoutes.mjs';
import { createMigrationHandler } from './migrationRoutes.mjs';
import { createServerManagementHandler } from './serverManagementRoutes.mjs';
import { createSoftwareUpdatesHandler, ADMIN_SERVER_VERSION, BUNDLED_CLIENT_VERSION } from './updateRoutes.mjs';
import { createScreenMonitoringHandler } from './screenMonitoringRoutes.mjs';
import { createSoftwareDeploymentHandler } from './deploymentRoutes.mjs';
import { createClassroomControlHandler } from './classroomControlRoutes.mjs';
import { createFileShareHandler } from './fileShareRoutes.mjs';

function isValidIpv4(ip) {
  return net.isIPv4(String(ip ?? '').trim());
}

function isValidHostname(name) {
  const clean = String(name ?? '').trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(clean);
}

/**
 * Generates a high-entropy, unambiguous, unique single-use enrollment code.
 * Format: SMBM-XXXX-XXXX-XXXX (no 0/O/1/I ambiguity).
 */
function generateEnrollmentCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const group = () =>
    Array.from(crypto.randomBytes(4))
      .map((b) => alphabet[b % alphabet.length])
      .join('');
  return `SMBM-${group()}-${group()}-${group()}`;
}

function getInstallerStatus(clientExePath) {
  if (!fs.existsSync(clientExePath)) {
    return { available: false, fileName: 'SMBM-Lab-Client.exe', sizeBytes: 0, sha256: null, updatedAtIso: null };
  }
  const stat = fs.statSync(clientExePath);
  if (stat.size < 1024) {
    return { available: false, fileName: 'SMBM-Lab-Client.exe', sizeBytes: stat.size, sha256: null, updatedAtIso: null };
  }
  const buf = fs.readFileSync(clientExePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
  return {
    available: true,
    fileName: 'SMBM-Lab-Client.exe',
    sizeBytes: stat.size,
    sha256,
    updatedAtIso: stat.mtime.toISOString(),
  };
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request payload too large.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function getBearerToken(req) {
  const header = String(req.headers.authorization ?? '');
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

function mapComputerRow(row) {
  return {
    id: row.id,
    hostname: row.hostname,
    ipAddress: row.ip_address,
    groupId: row.group_id,
    source: row.source,
    enrollmentStatus: row.enrollment_status,
    deviceUuid: row.device_uuid,
    publicKeyFingerprint: row.public_key_fingerprint,
    windowsVersion: row.windows_version,
    clientVersion: row.client_version,
    onlineStatus: row.online_status,
    lastConnectedAtIso: row.last_connected_at,
    lastHeartbeatAtIso: row.last_heartbeat_at,
    enrolledAtIso: row.enrolled_at,
    createdAtIso: row.created_at,
    updatedAtIso: row.updated_at,
  };
}

function mapRequestRow(row) {
  return {
    id: row.id,
    hostname: row.hostname,
    ipAddress: row.ip_address,
    windowsVersion: row.windows_version,
    clientVersion: row.client_version,
    deviceUuid: row.device_uuid,
    publicKeyFingerprint: row.public_key_fingerprint,
    enrollmentCodeId: row.enrollment_code_id,
    enrollmentBatchId: row.enrollment_batch_id ?? null,
    status: row.status,
    requestedAtIso: row.requested_at,
    reviewedAtIso: row.reviewed_at,
    reviewedBy: row.reviewed_by,
    notes: row.notes,
  };
}

function mapCodeRow(row) {
  const isExpired = row.status === 'active' && new Date(row.expires_at).getTime() <= Date.now();
  return {
    id: row.id,
    label: row.label,
    codePreview: row.code_preview,
    expiresAtIso: row.expires_at,
    usedAtIso: row.used_at,
    usedByRequestId: row.used_by_request_id,
    status: isExpired ? 'expired' : row.status,
    createdBy: row.created_by,
    createdAtIso: row.created_at,
  };
}

function mapHistoryRow(row) {
  let metadata = undefined;
  if (row.metadata_json) {
    try {
      metadata = JSON.parse(row.metadata_json);
    } catch {
      metadata = undefined;
    }
  }
  return {
    id: row.id,
    actorName: row.actor_name,
    actorRole: row.actor_role,
    category: row.category,
    action: row.action,
    targetComputer: row.target_computer,
    outcome: row.outcome,
    summary: row.summary,
    metadata,
    timestampIso: row.created_at,
  };
}

/**
 * Simple in-memory sliding-window rate limiter to protect enrollment & login endpoints.
 */
function createRateLimiter({ maxAttempts, windowMs }) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    const list = (buckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (list.length >= maxAttempts) {
      buckets.set(key, list);
      return false;
    }
    list.push(now);
    buckets.set(key, list);
    return true;
  };
}

export function createEnrollmentServer(overrides = {}) {
  const config = { ...loadConfig(), ...overrides };
  const store = openDatabase(config.dbPath, config);
  const db = store.raw;

  let tlsInfo = null;
  if (config.useTls) {
    tlsInfo = ensureTlsCredentials({
      certDir: config.certDir,
      lanAddresses: [
        { interfaceName: 'configured', ip: config.primaryLanIp },
        ...config.lanAddresses,
      ],
      hostname: config.hostname,
    });
  }

  const enrollRateLimit = createRateLimiter({ maxAttempts: 120, windowMs: 60_000 });
  const loginRateLimit = createRateLimiter({ maxAttempts: 15, windowMs: 60_000 });
  const recoverRateLimit = createRateLimiter({ maxAttempts: 5, windowMs: 15 * 60_000 });
  const masterKey = ensureMasterKey(config.certDir);

  function isMigrationRequired() {
    const adminCount = db.prepare('SELECT COUNT(*) AS count FROM admin_users').get().count;
    if (adminCount === 0) return false;
    const primaryCount = db
      .prepare('SELECT COUNT(*) AS count FROM admin_users WHERE is_primary_super_admin = 1')
      .get().count;
    return primaryCount === 0;
  }

  let ownerMigrationInfo = null;
  if (isMigrationRequired()) {
    ownerMigrationInfo = ensureOwnerMigrationToken(config.certDir);
  }

  function formatSessionUser(row) {
    const permissions = store.getUserPermissions(row.id, row.role);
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
      permissions,
    };
  }

  function issueSessionCookiesAndToken(req, res, { userId, ipAddress }) {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const nowIso = new Date().toISOString();
    const ttlMinutes = Math.max(5, Math.min(10080, Number(store.getSetting('adminSessionTtlMinutes', config.adminSessionTtlHours * 60))));
    const maxAgeSeconds = ttlMinutes * 60;
    const expiresAtIso = new Date(Date.now() + maxAgeSeconds * 1000).toISOString();
    const deviceInfo = String(req.headers['user-agent'] ?? 'Unknown Client').slice(0, 180);
    const cleanIp = String(ipAddress ?? '').replace(/^::ffff:/, '').slice(0, 64);

    db.prepare(
      `INSERT INTO admin_sessions
       (id, user_id, token_hash, csrf_token_hash, device_info, ip_address, expires_at, last_activity_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `ses-${crypto.randomBytes(6).toString('hex')}`,
      userId,
      sha256Hex(rawToken),
      sha256Hex(csrfToken),
      deviceInfo,
      cleanIp,
      expiresAtIso,
      nowIso,
      nowIso,
    );

    res.setHeader(
      'Set-Cookie',
      serializeSessionCookies({
        sessionToken: rawToken,
        csrfToken,
        maxAgeSeconds,
        secure: Boolean(config.useTls),
      }),
    );

    return { token: rawToken, csrfToken, expiresAtIso };
  }

  function clearSessionResponseCookies(res) {
    res.setHeader('Set-Cookie', clearSessionCookies(Boolean(config.useTls)));
  }

  const studentProvisioning = createStudentProvisioningHandler({
    store,
    config,
    readJsonBody,
    sendJson,
    requireAdmin,
    requirePermission,
    requireAnyPermission,
    requireReauth,
    getBearerToken,
  });

  const bulkEnrollment = createBulkEnrollmentHandler({
    store,
    config,
    tlsInfo,
    readJsonBody,
    sendJson,
    requireAdmin,
    requirePermission,
    enrollRateLimit,
  });

  const rbacRoutes = createRbacHandler({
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
  });

  const migrationRoutes = createMigrationHandler({
    store,
    config,
    tlsInfo,
    readJsonBody,
    sendJson,
    requirePermission,
    requireReauth,
  });

  const serverManagement = createServerManagementHandler({
    store,
    config,
    tlsInfo,
    readJsonBody,
    sendJson,
    requirePermission,
    requireReauth,
  });

  const softwareUpdates = createSoftwareUpdatesHandler({
    store,
    config,
    readJsonBody,
    sendJson,
    requireAdmin,
    requireReauth,
    getBearerToken,
    createPreUpgradeBackup: (opts) => serverManagement.createPreUpgradeBackup(opts),
  });

  const classroomControls = createClassroomControlHandler({
    store,
    config,
    readJsonBody,
    sendJson,
    requirePermission,
    requireAnyPermission,
    getBearerToken,
  });

  const fileShare = createFileShareHandler({
    store,
    config,
    readJsonBody,
    sendJson,
    requirePermission,
    requireAnyPermission,
    getBearerToken,
  });

  const screenMonitoring = createScreenMonitoringHandler({
    store,
    readJsonBody,
    sendJson,
    requirePermission,
    getBearerToken,
    getLockStateForComputer: (id) => classroomControls.getLockStateForComputer(id),
  });

  const softwareDeployment = createSoftwareDeploymentHandler({
    store,
    config,
    readJsonBody,
    sendJson,
    requireAdmin,
    requireReauth,
    getBearerToken,
  });

  function sweepExpiredAndOffline() {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const timeoutSec = Number(store.getSetting('heartbeatTimeoutSeconds', config.defaultHeartbeatTimeoutSeconds));
    const cutoffIso = new Date(nowMs - timeoutSec * 1000).toISOString();

    // Mark active codes whose TTL passed as expired
    db.prepare(
      `UPDATE enrollment_codes SET status = 'expired' WHERE status = 'active' AND expires_at <= ?`,
    ).run(nowIso);

    // Mark online Windows clients offline if heartbeat timed out
    const timedOut = db
      .prepare(
        `SELECT id, hostname FROM computers
         WHERE source = 'windows_client' AND online_status = 'online' AND last_heartbeat_at IS NOT NULL AND last_heartbeat_at < ?`,
      )
      .all(cutoffIso);

    for (const pc of timedOut) {
      db.prepare(`UPDATE computers SET online_status = 'offline', updated_at = ? WHERE id = ?`).run(nowIso, pc.id);
      store.log({
        actorName: 'Heartbeat Monitor',
        actorRole: 'SYSTEM',
        category: 'heartbeat',
        action: 'CLIENT_OFFLINE_TIMEOUT',
        targetComputer: pc.hostname,
        outcome: 'partial',
        summary: `${pc.hostname} marked offline after missing heartbeats (> ${timeoutSec}s).`,
        metadata: { timeoutSeconds: timeoutSec },
      });
    }
  }

  function resolveAdminSession(req, { checkCsrf = false } = {}) {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies.smbm_session || null;
    const bearerToken = getBearerToken(req);
    const token = cookieToken || bearerToken;
    const authViaCookie = Boolean(cookieToken && !bearerToken);

    if (!token) return { admin: null, error: 'Admin authentication required.', status: 401 };
    const tokenHash = sha256Hex(token);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const row = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.role, u.is_active, u.is_primary_super_admin,
                u.totp_enabled, u.last_login_at, u.last_login_ip,
                u.assigned_computer_id, u.assigned_computer_name, u.assigned_ip_address,
                u.assigned_device_uuid, u.restrict_to_assigned_computer,
                s.id AS session_id, s.csrf_token_hash, s.last_activity_at, s.reauth_until, s.expires_at, s.revoked_at
         FROM admin_sessions s
         JOIN admin_users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL`,
      )
      .get(tokenHash, nowIso);
    if (!row) return { admin: null, error: 'Admin authentication required.', status: 401 };
    if (!row.is_active) {
      db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(row.id);
      return { admin: null, error: 'Account has been disabled.', status: 403 };
    }

    // Enforce assigned workstation IP restriction on active Lab Admin sessions (server-observed IP only)
    if (row.role !== 'SUPER_ADMIN' && row.restrict_to_assigned_computer) {
      const reqIp = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      if (!row.assigned_ip_address || reqIp !== row.assigned_ip_address) {
        db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(row.session_id);
        return {
          admin: null,
          error: 'Session terminated: request did not originate from your assigned workstation IP.',
          status: 403,
          code: 'WORKSTATION_UNAUTHORIZED',
        };
      }
    }

    // Idle timeout enforcement
    const idleTimeoutMin = Math.max(5, Math.min(1440, Number(store.getSetting('adminIdleTimeoutMinutes', 60))));
    const lastActMs = new Date(row.last_activity_at || row.expires_at).getTime();
    if (Number.isFinite(lastActMs) && nowMs - lastActMs > idleTimeoutMin * 60_000) {
      db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(row.session_id);
      return { admin: null, error: 'Session expired due to inactivity. Please sign in again.', status: 401 };
    }

    // CSRF double-submit verification for cookie-authenticated mutating requests
    const method = (req.method || 'GET').toUpperCase();
    const isMutating = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    if (checkCsrf && authViaCookie && isMutating) {
      const headerCsrf = String(req.headers['x-csrf-token'] ?? '').trim();
      if (!headerCsrf || !row.csrf_token_hash || !constantTimeEqualHex(sha256Hex(headerCsrf), row.csrf_token_hash)) {
        return { admin: null, error: 'Invalid or missing CSRF token.', status: 403, code: 'CSRF_INVALID' };
      }
    }

    // Refresh last_activity_at
    db.prepare('UPDATE admin_sessions SET last_activity_at = ? WHERE id = ?').run(nowIso, row.session_id);

    const permissions = store.getUserPermissions(row.id, row.role);
    return {
      admin: {
        userId: row.id,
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
        permissions,
        sessionId: row.session_id,
        reauthUntilIso: row.reauth_until ?? null,
        authViaCookie,
      },
      error: null,
      status: 200,
    };
  }

  function setCorsHeaders(req, res) {
    const origin = req.headers.origin;
    if (origin && (config.allowedOrigins.includes(origin) || origin.startsWith('http://127.0.0.1:') || origin.startsWith('http://localhost:'))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token, X-File-Name, X-Title, X-Notes, X-Extract-Zip, X-Auto-Open, X-Target-Folder, X-Computer-Ids');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
  }

  function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(body);
  }

  function requireAdmin(req, res) {
    const result = resolveAdminSession(req, { checkCsrf: true });
    if (!result.admin) {
      sendJson(res, result.status || 401, {
        error: result.error || 'Admin authentication required.',
        ...(result.code ? { code: result.code } : {}),
      });
      return null;
    }
    return result.admin;
  }

  function requirePermission(req, res, permKey) {
    const admin = requireAdmin(req, res);
    if (!admin) return null;
    if (isMigrationRequired() && permKey.startsWith('system.')) {
      sendJson(res, 403, {
        code: 'MIGRATION_REQUIRED',
        error: 'Complete the Super Admin account migration before accessing system administration.',
      });
      return null;
    }
    if (admin.role === 'SUPER_ADMIN') return admin;
    if (!admin.permissions.includes(permKey)) {
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'ACCESS_DENIED',
        ipAddress: req.socket.remoteAddress,
        outcome: 'failed',
        summary: `Denied "${admin.username}" access to ${req.method} ${req.url} (missing permission: ${permKey}).`,
      });
      sendJson(res, 403, {
        code: 'PERMISSION_DENIED',
        error: `You do not have permission for this action (${permKey}).`,
      });
      return null;
    }
    return admin;
  }

  function requireAnyPermission(req, res, permKeys) {
    const admin = requireAdmin(req, res);
    if (!admin) return null;
    if (admin.role === 'SUPER_ADMIN') return admin;
    if (permKeys.some((k) => admin.permissions.includes(k))) return admin;
    sendJson(res, 403, {
      code: 'PERMISSION_DENIED',
      error: 'You do not have permission to access this resource.',
    });
    return null;
  }

  function requireReauth(admin, res, body = {}) {
    // Allow inline reauthPassword OR valid recent reauth_until timestamp
    if (body && typeof body.reauthPassword === 'string' && body.reauthPassword.length > 0) {
      const user = db.prepare('SELECT password_hash, totp_enabled, totp_secret_enc FROM admin_users WHERE id = ?').get(admin.userId);
      if (user && verifyPasswordWithUpgrade(body.reauthPassword, user.password_hash).valid) {
        if (user.totp_enabled && user.totp_secret_enc) {
          const secret = decryptStringGcm(user.totp_secret_enc, masterKey);
          if (!verifyTotpCode(secret, body.reauthTotpCode)) {
            sendJson(res, 403, { code: 'REAUTH_REQUIRED', error: 'Valid 6-digit authenticator code required.' });
            return false;
          }
        }
        const reauthUntilIso = new Date(Date.now() + 5 * 60_000).toISOString();
        db.prepare('UPDATE admin_sessions SET reauth_until = ? WHERE id = ?').run(reauthUntilIso, admin.sessionId);
        return true;
      }
      sendJson(res, 403, { code: 'REAUTH_FAILED', error: 'Reauthentication password is incorrect.' });
      return false;
    }
    if (admin.reauthUntilIso && new Date(admin.reauthUntilIso).getTime() > Date.now()) {
      return true;
    }
    // Check DB directly in case header/session updated
    const sRow = db.prepare('SELECT reauth_until FROM admin_sessions WHERE id = ?').get(admin.sessionId);
    if (sRow?.reauth_until && new Date(sRow.reauth_until).getTime() > Date.now()) {
      return true;
    }
    sendJson(res, 403, {
      code: 'REAUTH_REQUIRED',
      error: 'Please reauthenticate with your password to confirm this sensitive operation.',
    });
    return false;
  }

  async function handleRequest(req, res) {
    setCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';
    const remoteIp = req.socket.remoteAddress || 'unknown';

    try {
      sweepExpiredAndOffline();
      studentProvisioning.sweepExpiredJobs();
      bulkEnrollment.sweepExpiredBatches();

      const handledByRbac = await rbacRoutes.handle(req, res, pathname, method, remoteIp);
      if (handledByRbac !== false) return;

      const handledByMigration = await migrationRoutes.handle(req, res, pathname, method, remoteIp);
      if (handledByMigration !== false) return;

      const handledByServerMgmt = await serverManagement.handle(req, res, pathname, method, remoteIp);
      if (handledByServerMgmt !== false) return;

      const handledByUpdates = await softwareUpdates.handle(req, res, pathname, method, remoteIp);
      if (handledByUpdates !== false) return;

      const handledByMonitoring = await screenMonitoring.handle(req, res, pathname, method, remoteIp);
      if (handledByMonitoring !== false) return;

      const handledByDeployments = await softwareDeployment.handle(req, res, pathname, method, remoteIp);
      if (handledByDeployments !== false) return;

      const handledByClassroom = await classroomControls.handle(req, res, pathname, method, remoteIp);
      if (handledByClassroom !== false) return;

      const handledByFiles = await fileShare.handle(req, res, pathname, method, remoteIp);
      if (handledByFiles !== false) return;

      const handledByBulk = await bulkEnrollment.handle(req, res, pathname, method, remoteIp);
      if (handledByBulk !== false) return;

      const handledByStudents = await studentProvisioning.handle(req, res, pathname, method);
      if (handledByStudents !== false) return;

      // --- Public Health & Installer Discovery ---
      if (method === 'GET' && pathname === '/api/client-installer/trust-cert') {
        const certPath = path.join(config.certDir, 'server-cert.pem');
        if (!fs.existsSync(certPath)) {
          return sendJson(res, 404, { error: 'Server TLS certificate not found.' });
        }
        const certBuf = fs.readFileSync(certPath);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-x509-ca-cert');
        res.setHeader('Content-Length', String(certBuf.length));
        res.setHeader('Content-Disposition', 'attachment; filename="SMBM-Lab-Server-CA.crt"');
        res.end(certBuf);
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        const adminCount = db.prepare('SELECT COUNT(*) AS count FROM admin_users').get().count;
        const migrationNeeded = isMigrationRequired();
        if (migrationNeeded && !ownerMigrationInfo) {
          ownerMigrationInfo = ensureOwnerMigrationToken(config.certDir);
        }
        const installer = getInstallerStatus(config.clientExePath);
        return sendJson(res, 200, {
          status: 'ok',
          service: 'SMBM LAB MANAGER Enrollment Server',
          version: store.getSetting('installedAdminServerVersion', ADMIN_SERVER_VERSION),
          clientVersion: BUNDLED_CLIENT_VERSION,
          protocol: config.protocol,
          tlsEnabled: Boolean(tlsInfo),
          certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
          serverUrl: config.publicServerUrl,
          lanIp: config.primaryLanIp,
          lanAddresses: config.lanAddresses,
          port: config.port,
          databaseEngine: 'sqlite (node:sqlite)',
          setupRequired: adminCount === 0,
          migrationRequired: migrationNeeded,
          heartbeatIntervalSeconds: store.getSetting('heartbeatIntervalSeconds', config.defaultHeartbeatIntervalSeconds),
          heartbeatTimeoutSeconds: store.getSetting('heartbeatTimeoutSeconds', config.defaultHeartbeatTimeoutSeconds),
          enrollmentCodeTtlMinutes: store.getSetting('enrollmentCodeTtlMinutes', config.defaultEnrollmentCodeTtlMinutes),
          adminSessionTtlMinutes: store.getSetting('adminSessionTtlMinutes', config.adminSessionTtlHours * 60),
          adminIdleTimeoutMinutes: store.getSetting('adminIdleTimeoutMinutes', 60),
          clientInstaller: installer,
          timestampIso: new Date().toISOString(),
        });
      }

      if (method === 'GET' && pathname === '/api/server/cert') {
        if (!tlsInfo) return sendJson(res, 404, { error: 'TLS is not enabled on this server.' });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-pem-file');
        res.setHeader('Content-Disposition', 'attachment; filename="smbm-lab-server-cert.pem"');
        res.setHeader('X-Cert-Fingerprint-SHA256', tlsInfo.fingerprintSha256);
        res.end(tlsInfo.cert);
        return;
      }

      if (method === 'GET' && pathname === '/api/client-installer/status') {
        return sendJson(res, 200, getInstallerStatus(config.clientExePath));
      }

      if (method === 'GET' && pathname === '/api/client-installer/download') {
        const info = getInstallerStatus(config.clientExePath);
        if (!info.available) {
          return sendJson(res, 404, {
            error: 'SMBM-Lab-Client.exe has not been built yet. Build the Windows client before downloading.',
          });
        }
        const stat = fs.statSync(config.clientExePath);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Content-Disposition', 'attachment; filename="SMBM-Lab-Client.exe"');
        res.setHeader('X-Checksum-SHA256', info.sha256);
        fs.createReadStream(config.clientExePath).pipe(res);
        return;
      }

      // --- Admin Authentication (Argon2id + HttpOnly Cookies + CSRF + 2FA + Audit) ---
      if (method === 'POST' && pathname === '/api/auth/setup') {
        const existingCount = db.prepare('SELECT COUNT(*) AS count FROM admin_users').get().count;
        if (existingCount > 0) {
          return sendJson(res, 409, { error: 'Primary Super Admin account is already configured. Public registration is disabled.' });
        }
        const body = await readJsonBody(req);
        const username = String(body.username ?? '').trim();
        const fullName = String(body.fullName ?? username).trim();
        const email = String(body.email ?? '').trim() || null;
        const password = String(body.password ?? '');
        const confirmPassword = body.confirmPassword !== undefined ? String(body.confirmPassword) : password;
        if (!isValidHostname(username) || username.length < 3) {
          return sendJson(res, 400, { error: 'Admin username must be 3-63 characters (letters, numbers, ., _, -).' });
        }
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return sendJson(res, 400, { error: 'Enter a valid email address or leave blank.' });
        }
        if (password !== confirmPassword) {
          return sendJson(res, 400, { error: 'Password and Confirm Password do not match.' });
        }
        const pwErr = validateAdminPasswordPolicy(password, username);
        if (pwErr) {
          return sendJson(res, 400, { error: pwErr });
        }
        const nowIso = new Date().toISOString();
        const userId = `adm-${crypto.randomBytes(6).toString('hex')}`;
        db.prepare(
          `INSERT INTO admin_users
           (id, username, full_name, email, role, role_id, is_active, is_primary_super_admin, password_hash, password_changed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'SUPER_ADMIN', ?, 1, 1, ?, ?, ?, ?)`,
        ).run(userId, username, fullName, email, ROLE_IDS.SUPER_ADMIN, hashPassword(password), nowIso, nowIso, nowIso);

        const recoveryCodes = createAndStoreRecoveryCodes(db, userId, 10);
        const session = issueSessionCookiesAndToken(req, res, { userId, ipAddress: remoteIp });

        store.log({
          actorName: fullName,
          actorRole: 'SUPER_ADMIN',
          category: 'auth',
          action: 'ADMIN_INITIALIZED',
          summary: `Created primary Super Admin account "${username}" (Argon2id).`,
        });
        store.audit({
          actorUserId: userId,
          actorName: fullName,
          actorRole: 'SUPER_ADMIN',
          action: 'SUPER_ADMIN_INITIALIZED',
          targetType: 'admin_user',
          targetId: userId,
          ipAddress: remoteIp,
          outcome: 'success',
          summary: `Primary Super Admin "${username}" initialized with Argon2id hashing and 10 single-use recovery codes.`,
        });

        const created = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(userId);
        return sendJson(res, 201, {
          ...session,
          user: formatSessionUser(created),
          recoveryCodes,
        });
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const cleanIp = String(remoteIp).replace(/^::ffff:/, '');
        if (!loginRateLimit(cleanIp)) {
          return sendJson(res, 429, { error: 'Too many login attempts from this address. Please wait a minute.' });
        }
        const body = await readJsonBody(req);
        const username = String(body.username ?? '').trim();
        const password = String(body.password ?? '');
        const totpCode = String(body.totpCode ?? '').trim();

        // Per-username lockout check (5 failed attempts in last 15 min)
        const cutoffIso = new Date(Date.now() - 15 * 60_000).toISOString();
        const recentFails = db
          .prepare(
            `SELECT COUNT(*) AS c FROM auth_attempts
             WHERE LOWER(username) = LOWER(?) AND success = 0 AND created_at > ?`,
          )
          .get(username, cutoffIso).c;
        if (username && recentFails >= 5) {
          store.audit({
            actorName: username,
            actorRole: 'UNKNOWN',
            action: 'ADMIN_LOGIN_LOCKED',
            ipAddress: cleanIp,
            outcome: 'failed',
            summary: `Temporarily blocked login for "${username}" after ${recentFails} failed attempts.`,
          });
          return sendJson(res, 429, { error: 'Account temporarily locked after repeated failed attempts. Try again in 15 minutes.' });
        }

        const user = db.prepare('SELECT * FROM admin_users WHERE username = ?').get(username);
        const pwCheck = user ? verifyPasswordWithUpgrade(password, user.password_hash) : { valid: false, needsUpgrade: false };
        if (!user || !pwCheck.valid) {
          store.recordAuthAttempt({
            username,
            ipAddress: cleanIp,
            success: false,
            reason: user ? 'bad_password' : 'unknown_user',
            userAgent: req.headers['user-agent'],
          });
          store.audit({
            actorUserId: user?.id ?? null,
            actorName: user?.full_name ?? (username || 'Unknown'),
            actorRole: user?.role ?? 'UNKNOWN',
            action: 'ADMIN_LOGIN_FAILED',
            ipAddress: cleanIp,
            outcome: 'failed',
            summary: `Failed sign-in attempt for username "${username || '(empty)'}".`,
          });
          return sendJson(res, 401, { error: 'Invalid username or password.' });
        }

        if (!user.is_active) {
          store.recordAuthAttempt({
            username,
            ipAddress: cleanIp,
            success: false,
            reason: 'account_disabled',
            userAgent: req.headers['user-agent'],
          });
          store.audit({
            actorUserId: user.id,
            actorName: user.full_name,
            actorRole: user.role,
            action: 'ADMIN_LOGIN_DISABLED',
            ipAddress: cleanIp,
            outcome: 'failed',
            summary: `Rejected login for disabled administrator "${user.username}".`,
          });
          return sendJson(res, 403, { error: 'This administrator account has been disabled by the Super Admin.' });
        }

        // Enforce Lab Admin Assigned Computer / IP restriction using SERVER-OBSERVED IP & verified device identity
        // Never trusts any browser-supplied IP field in the request body!
        if (user.role !== 'SUPER_ADMIN' && user.restrict_to_assigned_computer) {
          const expectedIp = String(user.assigned_ip_address ?? '').trim();
          const ipMatches = Boolean(expectedIp) && cleanIp === expectedIp;
          let deviceIdentityOk = true;
          let denyReason = '';

          if (!ipMatches) {
            deviceIdentityOk = false;
            denyReason = `Unauthorized workstation IP (${cleanIp}). Sign in only from your assigned computer${user.assigned_computer_name ? ` "${user.assigned_computer_name}"` : ''}.`;
          } else if (user.assigned_device_uuid) {
            const pc = db
              .prepare('SELECT id, hostname, ip_address, enrollment_status, device_uuid, device_token_hash FROM computers WHERE device_uuid = ?')
              .get(user.assigned_device_uuid);
            if (!pc || pc.enrollment_status !== 'enrolled') {
              deviceIdentityOk = false;
              denyReason = 'Assigned enrolled workstation is revoked or no longer registered.';
            } else if (pc.ip_address !== cleanIp) {
              deviceIdentityOk = false;
              denyReason = 'Server-observed IP does not match the enrolled workstation heartbeat IP.';
            } else {
              // If an authenticated device companion sends X-Device-Token, cryptographically verify it
              const presentedDeviceToken = String(req.headers['x-device-token'] ?? '').trim();
              if (presentedDeviceToken && (!pc.device_token_hash || !constantTimeEqualHex(sha256Hex(presentedDeviceToken), pc.device_token_hash))) {
                deviceIdentityOk = false;
                denyReason = 'Workstation device identity token verification failed.';
              }
            }
          }

          if (!deviceIdentityOk) {
            store.recordAuthAttempt({
              username: user.username,
              ipAddress: cleanIp,
              success: false,
              reason: 'unauthorized_workstation',
              userAgent: req.headers['user-agent'],
            });
            store.audit({
              actorUserId: user.id,
              actorName: user.full_name,
              actorRole: user.role,
              action: 'LAB_ADMIN_LOGIN_BLOCKED_WORKSTATION',
              targetType: 'admin_user',
              targetId: user.id,
              targetComputer: user.assigned_computer_name ?? null,
              ipAddress: cleanIp,
              outcome: 'failed',
              summary: `Blocked Lab Admin "${user.username}" login from unauthorized workstation IP ${cleanIp} (assigned: ${user.assigned_computer_name || '—'} / ${expectedIp || '—'}).`,
            });
            return sendJson(res, 403, { code: 'WORKSTATION_UNAUTHORIZED', error: denyReason });
          }
        }

        // Optional offline TOTP 2FA verification
        if (user.totp_enabled && user.totp_secret_enc) {
          if (!totpCode) {
            return sendJson(res, 401, {
              code: 'TOTP_REQUIRED',
              totpRequired: true,
              error: 'Enter the 6-digit code from your authenticator app.',
            });
          }
          const secret = decryptStringGcm(user.totp_secret_enc, masterKey);
          if (!verifyTotpCode(secret, totpCode)) {
            store.recordAuthAttempt({
              username,
              ipAddress: cleanIp,
              success: false,
              reason: 'bad_totp',
              userAgent: req.headers['user-agent'],
            });
            store.audit({
              actorUserId: user.id,
              actorName: user.full_name,
              actorRole: user.role,
              action: 'TOTP_LOGIN_FAILED',
              ipAddress: cleanIp,
              outcome: 'failed',
              summary: `Failed 2FA verification for "${user.username}".`,
            });
            return sendJson(res, 401, {
              code: 'TOTP_INVALID',
              totpRequired: true,
              error: 'Invalid 6-digit authenticator code.',
            });
          }
        }

        const nowIso = new Date().toISOString();
        // Transparently upgrade legacy scrypt hash to Argon2id on successful sign-in
        if (pwCheck.needsUpgrade) {
          db.prepare('UPDATE admin_users SET password_hash = ?, password_changed_at = COALESCE(password_changed_at, ?), updated_at = ? WHERE id = ?').run(
            hashPassword(password),
            nowIso,
            nowIso,
            user.id,
          );
        }
        db.prepare('UPDATE admin_users SET last_login_at = ?, last_login_ip = ?, updated_at = ? WHERE id = ?').run(
          nowIso,
          cleanIp,
          nowIso,
          user.id,
        );

        const session = issueSessionCookiesAndToken(req, res, { userId: user.id, ipAddress: cleanIp });
        store.recordAuthAttempt({
          username: user.username,
          ipAddress: cleanIp,
          success: true,
          userAgent: req.headers['user-agent'],
        });
        store.log({
          actorName: user.full_name,
          actorRole: user.role,
          category: 'auth',
          action: 'ADMIN_LOGIN',
          summary: `Administrator "${user.username}" (${user.role}) signed in.`,
        });
        store.audit({
          actorUserId: user.id,
          actorName: user.full_name,
          actorRole: user.role,
          action: 'ADMIN_LOGIN',
          targetType: 'admin_user',
          targetId: user.id,
          ipAddress: cleanIp,
          outcome: 'success',
          summary: `Administrator "${user.username}" (${user.role}) signed in successfully.`,
        });

        const updatedUser = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(user.id);
        return sendJson(res, 200, {
          ...session,
          migrationRequired: isMigrationRequired(),
          user: formatSessionUser(updatedUser),
        });
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const result = resolveAdminSession(req, { checkCsrf: false });
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies.smbm_session || getBearerToken(req);
        if (token) {
          db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256Hex(token));
        }
        clearSessionResponseCookies(res);
        if (result.admin) {
          store.audit({
            actorUserId: result.admin.userId,
            actorName: result.admin.fullName,
            actorRole: result.admin.role,
            action: 'ADMIN_LOGOUT',
            targetType: 'admin_user',
            targetId: result.admin.userId,
            ipAddress: remoteIp,
            outcome: 'success',
            summary: `Administrator "${result.admin.username}" signed out.`,
          });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const admin = requireAdmin(req, res);
        if (!admin) return;
        const cookies = parseCookies(req.headers.cookie);
        return sendJson(res, 200, {
          user: admin,
          csrfToken: cookies.smbm_csrf || null,
          migrationRequired: isMigrationRequired(),
        });
      }

      // --- Windows Client Authenticated Endpoints (Enrollment + Heartbeat Only) ---
      if (method === 'POST' && pathname === '/api/client/enroll') {
        if (!enrollRateLimit(remoteIp)) {
          return sendJson(res, 429, { error: 'Too many enrollment attempts. Please wait a minute.' });
        }
        const body = await readJsonBody(req);
        const hostname = String(body.hostname ?? '').trim();
        const ipAddress = String(body.ipAddress ?? remoteIp.replace(/^::ffff:/, '')).trim();
        const windowsVersion = String(body.windowsVersion ?? 'Windows (Unknown version)').trim().slice(0, 120);
        const clientVersion = String(body.clientVersion ?? '1.0.0').trim().slice(0, 32);
        const enrollmentCode = String(body.enrollmentCode ?? '').trim().toUpperCase();
        const publicKeyFingerprint = body.publicKeyFingerprint
          ? String(body.publicKeyFingerprint).trim().slice(0, 120)
          : null;

        if (!isValidHostname(hostname)) {
          return sendJson(res, 400, { error: 'Valid computer name is required.' });
        }
        if (!isValidIpv4(ipAddress)) {
          return sendJson(res, 400, { error: 'Valid IPv4 address is required.' });
        }
        if (!enrollmentCode) {
          return sendJson(res, 400, { error: 'One-time enrollment code is required.' });
        }

        const codeHash = sha256Hex(enrollmentCode);
        const nowIso = new Date().toISOString();
        const requestId = `enr-${crypto.randomBytes(6).toString('hex')}`;
        const deviceUuid = `dev-${crypto.randomUUID()}`;
        const rawDeviceToken = crypto.randomBytes(32).toString('hex');
        const pendingTokenHash = sha256Hex(rawDeviceToken);

        // Atomic single-use code consumption inside a transaction
        db.exec('BEGIN IMMEDIATE');
        try {
          const codeRow = db.prepare('SELECT * FROM enrollment_codes WHERE code_hash = ?').get(codeHash);
          if (!codeRow) {
            db.exec('ROLLBACK');
            store.log({
              actorName: hostname,
              actorRole: 'CLIENT',
              category: 'enrollment',
              action: 'ENROLLMENT_REJECTED_BAD_CODE',
              targetComputer: hostname,
              outcome: 'failed',
              summary: `Rejected enrollment attempt from ${hostname} (${ipAddress}): invalid enrollment code.`,
            });
            return sendJson(res, 401, { error: 'Invalid enrollment code.' });
          }
          if (codeRow.status === 'used') {
            db.exec('ROLLBACK');
            return sendJson(res, 409, { error: 'This enrollment code has already been used (single-use).' });
          }
          if (codeRow.status === 'revoked') {
            db.exec('ROLLBACK');
            return sendJson(res, 403, { error: 'This enrollment code has been revoked.' });
          }
          if (codeRow.status !== 'active' || codeRow.expires_at <= nowIso) {
            db.prepare(`UPDATE enrollment_codes SET status = 'expired' WHERE id = ?`).run(codeRow.id);
            db.exec('COMMIT');
            return sendJson(res, 410, { error: 'This enrollment code has expired.' });
          }

          const updated = db
            .prepare(
              `UPDATE enrollment_codes
               SET status = 'used', used_at = ?, used_by_request_id = ?
               WHERE id = ? AND status = 'active'`,
            )
            .run(nowIso, requestId, codeRow.id);

          if (updated.changes !== 1) {
            db.exec('ROLLBACK');
            return sendJson(res, 409, { error: 'This enrollment code was already consumed.' });
          }

          db.prepare(
            `INSERT INTO enrollment_requests
             (id, hostname, ip_address, windows_version, client_version, device_uuid, pending_token_hash, public_key_fingerprint, enrollment_code_id, status, requested_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          ).run(
            requestId,
            hostname,
            ipAddress,
            windowsVersion,
            clientVersion,
            deviceUuid,
            pendingTokenHash,
            publicKeyFingerprint,
            codeRow.id,
            nowIso,
          );

          db.exec('COMMIT');
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // ignore
          }
          throw err;
        }

        store.log({
          actorName: hostname,
          actorRole: 'CLIENT',
          category: 'enrollment',
          action: 'ENROLLMENT_REQUESTED',
          targetComputer: hostname,
          outcome: 'partial',
          summary: `Incoming Windows client enrollment request from ${hostname} (${ipAddress}, ${windowsVersion}). Pending admin approval.`,
          metadata: { requestId, deviceUuid, ipAddress, windowsVersion, clientVersion },
        });

        return sendJson(res, 202, {
          requestId,
          deviceUuid,
          deviceToken: rawDeviceToken,
          status: 'pending',
          pollIntervalSeconds: 5,
          heartbeatIntervalSeconds: store.getSetting('heartbeatIntervalSeconds', config.defaultHeartbeatIntervalSeconds),
          message: 'Enrollment request submitted. Waiting for administrator approval.',
        });
      }

      if (method === 'GET' && pathname === '/api/client/status') {
        const rawToken = getBearerToken(req);
        if (!rawToken) return sendJson(res, 401, { error: 'Missing device token.' });
        const tokenHash = sha256Hex(rawToken);

        const computer = db.prepare('SELECT * FROM computers WHERE device_token_hash = ?').get(tokenHash);
        if (computer) {
          const status = computer.enrollment_status === 'revoked' ? 'revoked' : 'approved';
          return sendJson(res, 200, {
            status,
            computerId: computer.id,
            hostname: computer.hostname,
            onlineStatus: computer.online_status,
            lastConnectedAtIso: computer.last_connected_at,
            heartbeatIntervalSeconds: store.getSetting('heartbeatIntervalSeconds', config.defaultHeartbeatIntervalSeconds),
            serverTimeIso: new Date().toISOString(),
          });
        }

        const requestRow = db
          .prepare('SELECT * FROM enrollment_requests WHERE pending_token_hash = ?')
          .get(tokenHash);
        if (requestRow) {
          return sendJson(res, 200, {
            status: requestRow.status,
            requestId: requestRow.id,
            hostname: requestRow.hostname,
            pollIntervalSeconds: 5,
            serverTimeIso: new Date().toISOString(),
          });
        }

        return sendJson(res, 401, { error: 'Device token not recognized.' });
      }

      if (method === 'POST' && pathname === '/api/client/heartbeat') {
        const rawToken = getBearerToken(req);
        if (!rawToken) return sendJson(res, 401, { error: 'Missing device token.' });
        const tokenHash = sha256Hex(rawToken);

        const computer = db.prepare('SELECT * FROM computers WHERE device_token_hash = ?').get(tokenHash);
        if (!computer) {
          const pending = db
            .prepare('SELECT status FROM enrollment_requests WHERE pending_token_hash = ?')
            .get(tokenHash);
          if (pending) {
            return sendJson(res, 403, { error: `Device cannot send heartbeats while status is "${pending.status}".` });
          }
          return sendJson(res, 401, { error: 'Unrecognized device token.' });
        }
        if (computer.enrollment_status !== 'enrolled') {
          return sendJson(res, 403, { error: `Device authorization is ${computer.enrollment_status}.` });
        }

        const body = await readJsonBody(req);
        const hostname = body.hostname && isValidHostname(body.hostname) ? String(body.hostname).trim() : computer.hostname;
        const ipAddress =
          body.ipAddress && isValidIpv4(body.ipAddress)
            ? String(body.ipAddress).trim()
            : computer.ip_address;
        const windowsVersion = body.windowsVersion
          ? String(body.windowsVersion).trim().slice(0, 120)
          : computer.windows_version;
        const clientVersion = body.clientVersion
          ? String(body.clientVersion).trim().slice(0, 32)
          : computer.client_version;

        const nowIso = new Date().toISOString();
        const wasOffline = computer.online_status !== 'online';

        db.prepare(
          `UPDATE computers
           SET hostname = ?, ip_address = ?, windows_version = ?, client_version = ?,
               online_status = 'online', last_connected_at = ?, last_heartbeat_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(hostname, ipAddress, windowsVersion, clientVersion, nowIso, nowIso, nowIso, computer.id);

        if (wasOffline) {
          store.log({
            actorName: hostname,
            actorRole: 'CLIENT',
            category: 'heartbeat',
            action: 'CLIENT_ONLINE',
            targetComputer: hostname,
            outcome: 'success',
            summary: `${hostname} connected (${ipAddress} · ${windowsVersion}).`,
            metadata: { ipAddress, windowsVersion, clientVersion },
          });
        }

        return sendJson(res, 200, {
          ok: true,
          computerId: computer.id,
          hostname,
          onlineStatus: 'online',
          lastConnectedAtIso: nowIso,
          heartbeatIntervalSeconds: store.getSetting('heartbeatIntervalSeconds', config.defaultHeartbeatIntervalSeconds),
        });
      }

      if (method === 'POST' && pathname === '/api/client/disconnect') {
        const rawToken = getBearerToken(req);
        if (!rawToken) return sendJson(res, 401, { error: 'Missing device token.' });
        const tokenHash = sha256Hex(rawToken);
        const computer = db.prepare('SELECT * FROM computers WHERE device_token_hash = ?').get(tokenHash);
        if (!computer) return sendJson(res, 404, { error: 'Device not found.' });

        const nowIso = new Date().toISOString();
        db.prepare(`UPDATE computers SET online_status = 'offline', updated_at = ? WHERE id = ?`).run(
          nowIso,
          computer.id,
        );
        store.log({
          actorName: computer.hostname,
          actorRole: 'CLIENT',
          category: 'heartbeat',
          action: 'CLIENT_DISCONNECTED',
          targetComputer: computer.hostname,
          outcome: 'success',
          summary: `${computer.hostname} disconnected cleanly.`,
        });
        return sendJson(res, 200, { ok: true, onlineStatus: 'offline' });
      }

      // --- Admin-Protected Live Mode Endpoints ---
      if (method === 'GET' && pathname === '/api/live/overview') {
        const admin = requireAnyPermission(req, res, ['computers.view', 'computers.add', 'computers.bulk_enroll']);
        if (!admin) return;
        const totalComputers = db.prepare('SELECT COUNT(*) AS c FROM computers').get().c;
        const onlineComputers = db
          .prepare(`SELECT COUNT(*) AS c FROM computers WHERE online_status = 'online' AND enrollment_status != 'revoked'`)
          .get().c;
        const enrolledClients = db
          .prepare(`SELECT COUNT(*) AS c FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'`)
          .get().c;
        const manualComputers = db
          .prepare(`SELECT COUNT(*) AS c FROM computers WHERE source = 'manual'`)
          .get().c;
        const pendingRequests = db
          .prepare(`SELECT COUNT(*) AS c FROM enrollment_requests WHERE status = 'pending'`)
          .get().c;
        const activeCodes = db
          .prepare(`SELECT COUNT(*) AS c FROM enrollment_codes WHERE status = 'active'`)
          .get().c;

        const isSuper = admin.role === 'SUPER_ADMIN';
        return sendJson(res, 200, {
          counts: {
            totalComputers,
            onlineComputers,
            offlineComputers: Math.max(0, totalComputers - onlineComputers),
            enrolledClients,
            manualComputers,
            pendingRequests: isSuper || admin.permissions.includes('computers.add') || admin.permissions.includes('computers.bulk_enroll')
              ? pendingRequests
              : 0,
            activeCodes: isSuper || admin.permissions.includes('computers.add') ? activeCodes : 0,
          },
          // Technical server configuration & installer hashes are hidden from Lab Admin
          server: isSuper
            ? {
                serverUrl: config.publicServerUrl,
                lanIp: config.primaryLanIp,
                lanAddresses: config.lanAddresses,
                port: config.port,
                tlsEnabled: Boolean(tlsInfo),
                certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
                databaseEngine: 'sqlite (node:sqlite)',
                heartbeatIntervalSeconds: store.getSetting('heartbeatIntervalSeconds', config.defaultHeartbeatIntervalSeconds),
                heartbeatTimeoutSeconds: store.getSetting('heartbeatTimeoutSeconds', config.defaultHeartbeatTimeoutSeconds),
              }
            : null,
          clientInstaller: isSuper ? getInstallerStatus(config.clientExePath) : null,
        });
      }

      if (method === 'GET' && pathname === '/api/computers') {
        const admin = requireAnyPermission(req, res, [
          'computers.view',
          'computers.add',
          'computers.bulk_enroll',
          'students.create',
          'students.assign_computer',
        ]);
        if (!admin) return;
        const rows = db.prepare('SELECT * FROM computers ORDER BY hostname ASC').all();
        const countRows = db
          .prepare('SELECT assigned_computer_id, COUNT(*) AS cnt FROM student_accounts WHERE assigned_computer_id IS NOT NULL GROUP BY assigned_computer_id')
          .all();
        const countMap = new Map(countRows.map((r) => [r.assigned_computer_id, r.cnt]));
        return sendJson(res, 200, {
          computers: rows.map((row) => ({
            ...mapComputerRow(row),
            assignedStudentCount: countMap.get(row.id) ?? 0,
          })),
        });
      }

      if (method === 'POST' && pathname === '/api/computers/manual') {
        const admin = requirePermission(req, res, 'computers.add');
        if (!admin) return;
        const body = await readJsonBody(req);
        const hostname = String(body.hostname ?? '').trim();
        const ipAddress = String(body.ipAddress ?? '').trim();
        const groupId = String(body.groupId ?? 'Unassigned').trim() || 'Unassigned';

        if (!isValidHostname(hostname)) {
          return sendJson(res, 400, { error: 'Enter a valid computer name (letters, numbers, ., _, -).' });
        }
        if (!isValidIpv4(ipAddress)) {
          return sendJson(res, 400, { error: 'Enter a valid IPv4 address (e.g., 192.168.0.101).' });
        }
        const exists = db.prepare('SELECT id FROM computers WHERE hostname = ?').get(hostname);
        if (exists) {
          return sendJson(res, 409, { error: `Computer "${hostname}" is already registered.` });
        }

        const id = `pc-${crypto.randomBytes(6).toString('hex')}`;
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO computers
           (id, hostname, ip_address, group_id, source, enrollment_status, online_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'manual', 'manual', 'offline', ?, ?)`,
        ).run(id, hostname, ipAddress, groupId, nowIso, nowIso);

        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'computer',
          action: 'COMPUTER_MANUAL_REGISTERED',
          targetComputer: hostname,
          outcome: 'success',
          summary: `Manually registered ${hostname} (${ipAddress}) in group "${groupId}".`,
          metadata: { ipAddress, groupId, source: 'manual' },
        });
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'COMPUTER_MANUAL_REGISTERED',
          targetType: 'computer',
          targetId: id,
          targetComputer: hostname,
          ipAddress: remoteIp,
          outcome: 'success',
          summary: `Manually registered ${hostname} (${ipAddress}) in group "${groupId}".`,
        });

        const row = db.prepare('SELECT * FROM computers WHERE id = ?').get(id);
        return sendJson(res, 201, { computer: mapComputerRow(row) });
      }

      const revokePcMatch = pathname.match(/^\/api\/computers\/([^/]+)\/revoke$/);
      if (method === 'POST' && revokePcMatch) {
        const admin = requirePermission(req, res, 'computers.revoke');
        if (!admin) return;
        const pcId = decodeURIComponent(revokePcMatch[1]);
        const row = db.prepare('SELECT * FROM computers WHERE id = ?').get(pcId);
        if (!row) return sendJson(res, 404, { error: 'Computer not found.' });

        const nowIso = new Date().toISOString();
        db.prepare(
          `UPDATE computers
           SET enrollment_status = 'revoked', online_status = 'offline', device_token_hash = NULL, updated_at = ?
           WHERE id = ?`,
        ).run(nowIso, pcId);

        if (row.device_uuid) {
          db.prepare(
            `UPDATE enrollment_requests SET status = 'revoked', reviewed_at = ?, reviewed_by = ?
             WHERE device_uuid = ?`,
          ).run(nowIso, admin.fullName, row.device_uuid);
        }
        studentProvisioning.scrubSecretsForComputer(pcId);

        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'enrollment',
          action: 'DEVICE_REVOKED',
          targetComputer: row.hostname,
          outcome: 'success',
          summary: `Revoked device authorization for ${row.hostname}. Future client heartbeats blocked.`,
        });
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'DEVICE_REVOKED',
          targetType: 'computer',
          targetId: pcId,
          targetComputer: row.hostname,
          ipAddress: remoteIp,
          outcome: 'success',
          summary: `Revoked device authorization for ${row.hostname}.`,
        });

        const updated = db.prepare('SELECT * FROM computers WHERE id = ?').get(pcId);
        return sendJson(res, 200, { computer: mapComputerRow(updated) });
      }

      const deletePcMatch = pathname.match(/^\/api\/computers\/([^/]+)$/);
      if (method === 'DELETE' && deletePcMatch) {
        const admin = requirePermission(req, res, 'computers.remove');
        if (!admin) return;
        const pcId = decodeURIComponent(deletePcMatch[1]);
        const row = db.prepare('SELECT * FROM computers WHERE id = ?').get(pcId);
        if (!row) return sendJson(res, 404, { error: 'Computer not found.' });

        const body = await readJsonBody(req);
        const unassignStudents =
          url.searchParams.get('unassignStudents') === 'true' || body.unassignStudents === true;

        const assignedStudents = db
          .prepare(
            `SELECT id, admission_number, student_name, class_name, section, username, profile_path
             FROM student_accounts WHERE assigned_computer_id = ?`,
          )
          .all(pcId);

        if (assignedStudents.length > 0 && !unassignStudents) {
          return sendJson(res, 409, {
            code: 'STUDENTS_ASSIGNED',
            error: `${row.hostname} has ${assignedStudents.length} assigned student record(s). Confirm unassigning them to remove the computer while preserving student records and history.`,
            assignedCount: assignedStudents.length,
            assignedStudents: assignedStudents.map((s) => ({
              id: s.id,
              admissionNumber: s.admission_number,
              studentName: s.student_name,
              className: s.class_name,
              section: s.section,
              username: s.username,
            })),
          });
        }

        const nowIso = new Date().toISOString();
        // Cancel pending/claimed jobs and scrub any transient RAM passwords BEFORE deleting
        studentProvisioning.scrubSecretsForComputer(pcId);

        db.exec('BEGIN IMMEDIATE;');
        try {
          // Preserve student records and profile history if any students were assigned
          for (const stu of assignedStudents) {
            db.prepare(
              `INSERT INTO preserved_profiles
               (id, student_id, admission_number, student_name, class_name, section, username, computer_id, hostname,
                profile_path, preserved, account_disabled_on_old_pc, moved_to_computer_id, moved_to_hostname, reason, moved_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, ?, ?)`,
            ).run(
              `pres-${crypto.randomBytes(6).toString('hex')}`,
              stu.id,
              stu.admission_number,
              stu.student_name,
              stu.class_name,
              stu.section,
              stu.username,
              pcId,
              row.hostname,
              stu.profile_path,
              `Computer record ${row.hostname} removed from dashboard (physical account and files preserved)`,
              nowIso,
            );
          }

          if (assignedStudents.length > 0) {
            db.prepare(
              `UPDATE student_accounts
               SET assigned_computer_id = NULL,
                   last_assigned_hostname = ?,
                   provisioning_status = 'unassigned',
                   last_result_message = ?,
                   last_result_at = ?,
                   updated_at = ?
               WHERE assigned_computer_id = ?`,
            ).run(
              row.hostname,
              `Unassigned because ${row.hostname} was removed from the dashboard. Student record and physical Windows files preserved.`,
              nowIso,
              nowIso,
              pcId,
            );
          }

          // Preserve all provisioning job history rows (keep hostname intact, null FK)
          db.prepare('UPDATE account_provisioning_jobs SET computer_id = NULL WHERE computer_id = ?').run(pcId);

          // Remove computer record from dashboard registry
          db.prepare('DELETE FROM computers WHERE id = ?').run(pcId);
          db.exec('COMMIT;');
        } catch (err) {
          try {
            db.exec('ROLLBACK;');
          } catch {
            // ignore
          }
          throw err;
        }

        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'computer',
          action: 'COMPUTER_REMOVED',
          targetComputer: row.hostname,
          outcome: 'success',
          summary:
            assignedStudents.length > 0
              ? `Removed ${row.hostname} (${row.enrollment_status}) from dashboard; unassigned and preserved ${assignedStudents.length} student record(s) and history. Physical Windows accounts/files untouched.`
              : `Removed ${row.hostname} (${row.enrollment_status}) from dashboard. Physical Windows accounts/files untouched.`,
          metadata: {
            previousStatus: row.enrollment_status,
            unassignedStudentsCount: assignedStudents.length,
            studentRecordsPreserved: true,
            historyPreserved: true,
            physicalAccountsDeleted: false,
          },
        });

        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'COMPUTER_REMOVED',
          targetType: 'computer',
          targetId: pcId,
          targetComputer: row.hostname,
          ipAddress: remoteIp,
          outcome: 'success',
          summary: `Removed ${row.hostname} from dashboard (${assignedStudents.length} student record(s) preserved).`,
        });

        return sendJson(res, 200, {
          ok: true,
          hostname: row.hostname,
          unassignedStudentsCount: assignedStudents.length,
        });
      }

      // Enrollment Codes (Unique, Expiring, Single-Use)
      if (method === 'GET' && pathname === '/api/enrollment/codes') {
        const admin = requirePermission(req, res, 'computers.add');
        if (!admin) return;
        const rows = db.prepare('SELECT * FROM enrollment_codes ORDER BY created_at DESC').all();
        return sendJson(res, 200, { codes: rows.map(mapCodeRow) });
      }

      if (method === 'POST' && pathname === '/api/enrollment/codes') {
        const admin = requirePermission(req, res, 'computers.add');
        if (!admin) return;
        const body = await readJsonBody(req);
        const label = String(body.label ?? 'Single-Use Enrollment Code').trim().slice(0, 80) || 'Enrollment Code';
        const defaultTtl = Number(store.getSetting('enrollmentCodeTtlMinutes', config.defaultEnrollmentCodeTtlMinutes));
        const ttlMinutes = Math.max(5, Math.min(24 * 60, Number(body.ttlMinutes ?? defaultTtl)));

        let rawCode;
        let codeHash;
        do {
          rawCode = generateEnrollmentCode();
          codeHash = sha256Hex(rawCode);
        } while (db.prepare('SELECT id FROM enrollment_codes WHERE code_hash = ?').get(codeHash));

        const id = `code-${crypto.randomBytes(6).toString('hex')}`;
        const codePreview = `${rawCode.slice(0, 9)}-••••-${rawCode.slice(-4)}`;
        const nowIso = new Date().toISOString();
        const expiresAtIso = new Date(Date.now() + ttlMinutes * 60_000).toISOString();

        db.prepare(
          `INSERT INTO enrollment_codes
           (id, label, code_hash, code_preview, expires_at, status, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
        ).run(id, label, codeHash, codePreview, expiresAtIso, admin.fullName, nowIso);

        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'enrollment',
          action: 'ENROLLMENT_CODE_CREATED',
          outcome: 'success',
          summary: `Generated unique single-use enrollment code "${label}" (${codePreview}, expires in ${ttlMinutes}m).`,
          metadata: { codePreview, ttlMinutes, singleUse: true, rawCodeStored: false },
        });

        const row = db.prepare('SELECT * FROM enrollment_codes WHERE id = ?').get(id);
        return sendJson(res, 201, { code: mapCodeRow(row), oneTimeCode: rawCode });
      }

      const revokeCodeMatch = pathname.match(/^\/api\/enrollment\/codes\/([^/]+)\/revoke$/);
      if (method === 'POST' && revokeCodeMatch) {
        const admin = requirePermission(req, res, 'computers.add');
        if (!admin) return;
        const codeId = decodeURIComponent(revokeCodeMatch[1]);
        const row = db.prepare('SELECT * FROM enrollment_codes WHERE id = ?').get(codeId);
        if (!row) return sendJson(res, 404, { error: 'Enrollment code not found.' });
        if (row.status !== 'active') return sendJson(res, 409, { error: `Code is already ${row.status}.` });
        db.prepare(`UPDATE enrollment_codes SET status = 'revoked' WHERE id = ?`).run(codeId);
        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'enrollment',
          action: 'ENROLLMENT_CODE_REVOKED',
          outcome: 'success',
          summary: `Revoked unused enrollment code ${row.code_preview}.`,
        });
        const updated = db.prepare('SELECT * FROM enrollment_codes WHERE id = ?').get(codeId);
        return sendJson(res, 200, { code: mapCodeRow(updated) });
      }

      // Enrollment Requests (Approve / Reject)
      if (method === 'GET' && pathname === '/api/enrollment/requests') {
        const admin = requireAnyPermission(req, res, ['computers.view', 'computers.add', 'computers.bulk_enroll']);
        if (!admin) return;
        const rows = db.prepare('SELECT * FROM enrollment_requests ORDER BY requested_at DESC').all();
        return sendJson(res, 200, { requests: rows.map(mapRequestRow) });
      }

      const approveMatch = pathname.match(/^\/api\/enrollment\/requests\/([^/]+)\/approve$/);
      if (method === 'POST' && approveMatch) {
        const admin = requireAnyPermission(req, res, ['computers.add', 'computers.bulk_enroll']);
        if (!admin) return;
        const reqId = decodeURIComponent(approveMatch[1]);
        const body = await readJsonBody(req);
        const groupId = String(body.groupId ?? 'Enrolled Lab').trim() || 'Enrolled Lab';

        const enr = db.prepare('SELECT * FROM enrollment_requests WHERE id = ?').get(reqId);
        if (!enr) return sendJson(res, 404, { error: 'Enrollment request not found.' });
        if (enr.status !== 'pending') {
          return sendJson(res, 409, { error: `Enrollment request is already ${enr.status}.` });
        }

        const existingHost = db.prepare('SELECT * FROM computers WHERE hostname = ?').get(enr.hostname);
        const nowIso = new Date().toISOString();
        let computerId;

        db.exec('BEGIN IMMEDIATE');
        try {
          if (existingHost) {
            computerId = existingHost.id;
            db.prepare(
              `UPDATE computers
               SET ip_address = ?, group_id = ?, source = 'windows_client', enrollment_status = 'enrolled',
                   device_uuid = ?, device_token_hash = ?, public_key_fingerprint = ?,
                   windows_version = ?, client_version = ?, online_status = 'online',
                   last_connected_at = ?, last_heartbeat_at = ?, enrolled_at = ?, updated_at = ?
               WHERE id = ?`,
            ).run(
              enr.ip_address,
              groupId,
              enr.device_uuid,
              enr.pending_token_hash,
              enr.public_key_fingerprint,
              enr.windows_version,
              enr.client_version,
              nowIso,
              nowIso,
              nowIso,
              nowIso,
              existingHost.id,
            );
          } else {
            computerId = `pc-${crypto.randomBytes(6).toString('hex')}`;
            db.prepare(
              `INSERT INTO computers
               (id, hostname, ip_address, group_id, source, enrollment_status, device_uuid, device_token_hash,
                public_key_fingerprint, windows_version, client_version, online_status, last_connected_at,
                last_heartbeat_at, enrolled_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'windows_client', 'enrolled', ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?)`,
            ).run(
              computerId,
              enr.hostname,
              enr.ip_address,
              groupId,
              enr.device_uuid,
              enr.pending_token_hash,
              enr.public_key_fingerprint,
              enr.windows_version,
              enr.client_version,
              nowIso,
              nowIso,
              nowIso,
              nowIso,
              nowIso,
            );
          }

          db.prepare(
            `UPDATE enrollment_requests SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ?`,
          ).run(nowIso, admin.fullName, reqId);
          db.exec('COMMIT');
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // ignore
          }
          throw err;
        }

        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'enrollment',
          action: 'ENROLLMENT_APPROVED',
          targetComputer: enr.hostname,
          outcome: 'success',
          summary: `Approved Windows client ${enr.hostname} (${enr.ip_address} · ${enr.windows_version}).`,
          metadata: { requestId: reqId, computerId, deviceUuid: enr.device_uuid, groupId },
        });

        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'ENROLLMENT_APPROVED',
          targetType: 'computer',
          targetId: computerId,
          targetComputer: enr.hostname,
          ipAddress: remoteIp,
          outcome: 'success',
          summary: `Approved Windows client ${enr.hostname} (${enr.ip_address}).`,
        });

        const pcRow = db.prepare('SELECT * FROM computers WHERE id = ?').get(computerId);
        return sendJson(res, 200, { computer: mapComputerRow(pcRow) });
      }

      const rejectMatch = pathname.match(/^\/api\/enrollment\/requests\/([^/]+)\/reject$/);
      if (method === 'POST' && rejectMatch) {
        const admin = requireAnyPermission(req, res, ['computers.add', 'computers.bulk_enroll']);
        if (!admin) return;
        const reqId = decodeURIComponent(rejectMatch[1]);
        const body = await readJsonBody(req);
        const notes = body.notes ? String(body.notes).trim().slice(0, 200) : 'Rejected by administrator';

        const enr = db.prepare('SELECT * FROM enrollment_requests WHERE id = ?').get(reqId);
        if (!enr) return sendJson(res, 404, { error: 'Enrollment request not found.' });
        if (enr.status !== 'pending') {
          return sendJson(res, 409, { error: `Enrollment request is already ${enr.status}.` });
        }

        const nowIso = new Date().toISOString();
        db.prepare(
          `UPDATE enrollment_requests SET status = 'rejected', reviewed_at = ?, reviewed_by = ?, notes = ? WHERE id = ?`,
        ).run(nowIso, admin.fullName, notes, reqId);

        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'enrollment',
          action: 'ENROLLMENT_REJECTED',
          targetComputer: enr.hostname,
          outcome: 'success',
          summary: `Rejected enrollment request from ${enr.hostname}: ${notes}`,
        });

        const updated = db.prepare('SELECT * FROM enrollment_requests WHERE id = ?').get(reqId);
        return sendJson(res, 200, { request: mapRequestRow(updated) });
      }

      // History & Settings (Super Admin only)
      if (method === 'GET' && pathname === '/api/history') {
        const admin = requireAdmin(req, res);
        if (!admin) return;
        if (admin.role !== 'SUPER_ADMIN') {
          return sendJson(res, 403, { code: 'SUPER_ADMIN_ONLY', error: 'History is restricted to Super Admin.' });
        }
        const rows = db.prepare('SELECT * FROM history_logs ORDER BY created_at DESC LIMIT 500').all();
        return sendJson(res, 200, { logs: rows.map(mapHistoryRow) });
      }

      if (method === 'GET' && pathname === '/api/settings') {
        const admin = requirePermission(req, res, 'system.server_config');
        if (!admin) return;
        return sendJson(res, 200, {
          settings: store.getAllSettings(),
          server: {
            serverUrl: config.publicServerUrl,
            lanIp: config.primaryLanIp,
            lanAddresses: config.lanAddresses,
            port: config.port,
            tlsEnabled: Boolean(tlsInfo),
            certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
            databaseEngine: 'sqlite (node:sqlite)',
          },
          clientInstaller: getInstallerStatus(config.clientExePath),
        });
      }

      if (method === 'PATCH' && pathname === '/api/settings') {
        const admin = requirePermission(req, res, 'system.server_config');
        if (!admin) return;
        const body = await readJsonBody(req);
        if (!requireReauth(admin, res, body)) return;
        if (body.heartbeatTimeoutSeconds !== undefined) {
          const v = Math.max(15, Math.min(300, Number(body.heartbeatTimeoutSeconds)));
          store.setSetting('heartbeatTimeoutSeconds', v);
        }
        if (body.heartbeatIntervalSeconds !== undefined) {
          const v = Math.max(5, Math.min(120, Number(body.heartbeatIntervalSeconds)));
          store.setSetting('heartbeatIntervalSeconds', v);
        }
        if (body.enrollmentCodeTtlMinutes !== undefined) {
          const v = Math.max(5, Math.min(1440, Number(body.enrollmentCodeTtlMinutes)));
          store.setSetting('enrollmentCodeTtlMinutes', v);
        }
        if (body.adminSessionTtlMinutes !== undefined) {
          const v = Math.max(5, Math.min(10080, Number(body.adminSessionTtlMinutes)));
          store.setSetting('adminSessionTtlMinutes', v);
        }
        if (body.adminIdleTimeoutMinutes !== undefined) {
          const v = Math.max(5, Math.min(1440, Number(body.adminIdleTimeoutMinutes)));
          store.setSetting('adminIdleTimeoutMinutes', v);
        }
        store.log({
          actorName: admin.fullName,
          actorRole: admin.role,
          category: 'settings',
          action: 'SETTINGS_UPDATED',
          outcome: 'success',
          summary: 'Updated Live Mode enrollment, heartbeat, and session timeout settings.',
        });
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'SERVER_CONFIG_UPDATED',
          targetType: 'settings',
          ipAddress: remoteIp,
          outcome: 'success',
          summary: 'Updated server configuration and/or session security timeouts.',
        });
        return sendJson(res, 200, { settings: store.getAllSettings() });
      }

      // --- Production Static Frontend (React SPA served together over HTTPS on port 8443) ---
      if ((method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/')) {
        const distRoot = config.staticDistDir ? path.resolve(config.staticDistDir) : null;
        if (distRoot && fs.existsSync(path.join(distRoot, 'index.html'))) {
          const MIME = {
            '.html': 'text/html; charset=utf-8',
            '.js': 'application/javascript; charset=utf-8',
            '.mjs': 'application/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.json': 'application/json; charset=utf-8',
            '.svg': 'image/svg+xml',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.webp': 'image/webp',
            '.ico': 'image/x-icon',
            '.woff': 'font/woff',
            '.woff2': 'font/woff2',
            '.ttf': 'font/ttf',
            '.map': 'application/json; charset=utf-8',
          };
          const relReq = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
          const candidate = path.resolve(distRoot, relReq);
          // Strict path traversal guard: never serve files outside distRoot
          const insideRoot =
            candidate === distRoot ||
            candidate.startsWith(distRoot + path.sep);
          const isStaticFile =
            insideRoot && fs.existsSync(candidate) && fs.statSync(candidate).isFile();

          const targetFile = isStaticFile ? candidate : path.join(distRoot, 'index.html');
          const ext = path.extname(targetFile).toLowerCase();
          const data = fs.readFileSync(targetFile);
          res.statusCode = 200;
          res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
          res.setHeader('Content-Length', String(data.length));
          if (targetFile.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-store');
          } else if (pathname.startsWith('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
          if (method === 'HEAD') {
            res.end();
          } else {
            res.end(data);
          }
          return;
        }
      }

      return sendJson(res, 404, { error: 'Endpoint not found.' });
    } catch (err) {
      const statusCode = err?.statusCode || 500;
      if (statusCode >= 500) {
        console.error('[SMBM Server Error]', err);
      }
      return sendJson(res, statusCode, {
        error: statusCode >= 500 ? 'Internal server error.' : err.message,
      });
    }
  }

  const server = tlsInfo
    ? https.createServer({ key: tlsInfo.key, cert: tlsInfo.cert }, handleRequest)
    : http.createServer(handleRequest);

  const sweepTimer = setInterval(sweepExpiredAndOffline, 5000);
  sweepTimer.unref?.();

  const backupTimer = setInterval(() => {
    try {
      serverManagement.runScheduledBackupIfDue(false);
    } catch {
      // never crash the server due to scheduled backup check
    }
  }, 5 * 60_000);
  backupTimer.unref?.();

  return {
    server,
    config,
    tlsInfo,
    store,
    runScheduledBackupIfDue: (force = false) => serverManagement.runScheduledBackupIfDue(force),
    start() {
      return new Promise((resolve) => {
        server.listen(config.port, config.host, () => {
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;
          const actualUrl = `${config.protocol}://${config.primaryLanIp}:${actualPort}`;
          resolve({
            port: actualPort,
            serverUrl: actualUrl,
            tlsEnabled: Boolean(tlsInfo),
            certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
          });
        });
      });
    },
    stop() {
      clearInterval(sweepTimer);
      clearInterval(backupTimer);
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => {
          store.close();
          resolve();
        });
      });
    },
  };
}

// Direct CLI execution: node backend/src/server.mjs
const isMain = process.argv[1] && process.argv[1].endsWith('server.mjs');
if (isMain) {
  const instance = createEnrollmentServer();
  instance.start().then((info) => {
    console.log('');
    console.log('=======================================================');
    console.log(' SMBM LAB MANAGER — Live Enrollment Server Started');
    console.log('=======================================================');
    console.log(` Bound Host     : ${instance.config.host}:${info.port}`);
    console.log(` LAN Server URL : ${info.serverUrl}`);
    console.log(` TLS Enabled    : ${info.tlsEnabled ? 'YES (HTTPS)' : 'NO (DEV HTTP)'}`);
    if (info.certFingerprintSha256) {
      console.log(` Cert SHA-256   : ${info.certFingerprintSha256}`);
    }
    console.log(` Database       : ${instance.config.dbPath}`);
    console.log(` Installer      : ${getInstallerStatus(instance.config.clientExePath).available ? 'READY' : 'NOT BUILT'}`);
    console.log(` Web Dashboard  : ${fs.existsSync(path.join(instance.config.staticDistDir, 'index.html')) ? 'BUNDLED (Same-origin HTTPS)' : 'NOT FOUND'}`);
    console.log(` Backup Dir     : ${instance.config.backupDir}`);
    if (instance.store.raw.prepare('SELECT COUNT(*) AS c FROM admin_users').get().c > 0 &&
        instance.store.raw.prepare('SELECT COUNT(*) AS c FROM admin_users WHERE is_primary_super_admin = 1').get().c === 0) {
      console.log('-------------------------------------------------------');
      console.log(' ACTION REQUIRED: Legacy admin upgrade to Super Admin');
      console.log(` Local owner confirmation file: ${instance.config.certDir}\\.owner-migration-token`);
      console.log(' Read that file locally on this Admin PC when signing in.');
      console.log('-------------------------------------------------------');
    }
    console.log('=======================================================');
    console.log('');
  });
}
