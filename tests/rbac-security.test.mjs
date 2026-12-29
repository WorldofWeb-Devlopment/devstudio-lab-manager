import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { createEnrollmentServer } from '../backend/src/server.mjs';
import { computeTotpCode } from '../backend/src/security.mjs';

function httpsReq(urlStr, { method = 'GET', body, token, cookie, csrfToken, rawText = false } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = {
      Accept: rawText ? '*/*' : 'application/json',
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    };
    const req = https.request(
      { hostname: parsed.hostname, port: parsed.port, path: parsed.pathname + parsed.search, method, rejectUnauthorized: false, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (rawText) {
            resolve({ status: res.statusCode, text, headers: res.headers });
            return;
          }
          resolve({ status: res.statusCode, json: text ? JSON.parse(text) : {}, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function extractCookies(setCookieHeaders = []) {
  const map = {};
  for (const line of setCookieHeaders) {
    const pair = line.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) map[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  const cookieHeader = Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');
  return { map, cookieHeader };
}

async function setupFreshServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-rbac-test-'));
  const dbPath = path.join(tmpDir, 'rbac.sqlite');
  const certDir = path.join(tmpDir, 'certs');
  const srv = createEnrollmentServer({ host: '127.0.0.1', port: 0, dbPath, certDir });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;
  return {
    srv,
    info,
    baseUrl,
    dbPath,
    certDir,
    tmpDir,
    cleanup: async () => {
      await srv.stop();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // ignore transient Windows temp cleanup lock
      }
    },
  };
}

test('RBAC: Super Admin setup, Argon2id, HttpOnly+CSRF cookies, 2FA, recovery codes, lockout', async () => {
  const ctx = await setupFreshServer();
  try {
    const setup = await httpsReq(`${ctx.baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Principal Admin',
        username: 'principal',
        email: 'principal@smbm.edu.in',
        password: 'SuperPassword2026!',
        confirmPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    assert.equal(setup.json.user.role, 'SUPER_ADMIN');
    assert.equal(setup.json.user.isPrimarySuperAdmin, true);
    assert.equal(setup.json.recoveryCodes.length, 10);

    // Public duplicate Super Admin registration blocked
    const dup = await httpsReq(`${ctx.baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { fullName: 'Rogue', username: 'rogue', password: 'RoguePassword123!', confirmPassword: 'RoguePassword123!' },
    });
    assert.equal(dup.status, 409);

    // Verify HttpOnly + SameSite=Strict + Secure cookies set
    const setCookies = setup.headers['set-cookie'] || [];
    assert.equal(setCookies.some((c) => c.startsWith('smbm_session=') && /HttpOnly/i.test(c) && /SameSite=Strict/i.test(c) && /Secure/i.test(c)), true);
    const { map: cookieMap, cookieHeader } = extractCookies(setCookies);
    const csrfToken = decodeURIComponent(cookieMap.smbm_csrf);

    // CSRF protection blocks cookie mutation without X-CSRF-Token
    const badCsrf = await httpsReq(`${ctx.baseUrl}/api/computers/manual`, {
      method: 'POST',
      cookie: cookieHeader,
      body: { hostname: 'CSRF-PC', ipAddress: '192.168.0.55', groupId: 'Lab' },
    });
    assert.equal(badCsrf.status, 403);
    assert.equal(badCsrf.json.code, 'CSRF_INVALID');

    // Succeeds WITH valid CSRF token header
    const okCsrf = await httpsReq(`${ctx.baseUrl}/api/computers/manual`, {
      method: 'POST',
      cookie: cookieHeader,
      csrfToken,
      body: { hostname: 'CSRF-PC', ipAddress: '192.168.0.55', groupId: 'Lab' },
    });
    assert.equal(okCsrf.status, 201);

    // Verify Argon2id hash in SQLite & zero raw recovery codes stored
    const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
    const admRow = db.prepare('SELECT password_hash FROM admin_users WHERE username = ?').get('principal');
    assert.equal(admRow.password_hash.startsWith('argon2id:'), true);
    const rcDump = JSON.stringify(db.prepare('SELECT * FROM recovery_codes').all());
    for (const rc of setup.json.recoveryCodes) {
      assert.equal(rcDump.includes(rc), false);
    }
    db.close();

    // Offline TOTP 2FA setup & enable (requires reauth first)
    const totpNoReauth = await httpsReq(`${ctx.baseUrl}/api/auth/totp/setup`, {
      method: 'POST',
      token: setup.json.token,
      body: {},
    });
    assert.equal(totpNoReauth.status, 403);
    assert.equal(totpNoReauth.json.code, 'REAUTH_REQUIRED');

    const totpSetup = await httpsReq(`${ctx.baseUrl}/api/auth/totp/setup`, {
      method: 'POST',
      token: setup.json.token,
      body: { reauthPassword: 'SuperPassword2026!' },
    });
    assert.equal(totpSetup.status, 200);
    const validTotp = computeTotpCode(totpSetup.json.secretBase32);
    const totpEnable = await httpsReq(`${ctx.baseUrl}/api/auth/totp/enable`, {
      method: 'POST',
      token: setup.json.token,
      body: { totpCode: validTotp },
    });
    assert.equal(totpEnable.status, 200);

    // Login now demands 6-digit TOTP code
    const loginNoTotp = await httpsReq(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'principal', password: 'SuperPassword2026!' },
    });
    assert.equal(loginNoTotp.status, 401);
    assert.equal(loginNoTotp.json.totpRequired, true);

    const loginWithTotp = await httpsReq(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'principal', password: 'SuperPassword2026!', totpCode: computeTotpCode(totpSetup.json.secretBase32) },
    });
    assert.equal(loginWithTotp.status, 200);

    // Account recovery with single-use recovery code invalidates previous sessions and blocks reuse
    const firstCode = setup.json.recoveryCodes[0];
    const recOk = await httpsReq(`${ctx.baseUrl}/api/auth/recover`, {
      method: 'POST',
      body: {
        username: 'principal',
        recoveryCode: firstCode,
        newPassword: 'RecoveredPassword2026!',
        confirmPassword: 'RecoveredPassword2026!',
      },
    });
    assert.equal(recOk.status, 200);
    assert.equal(recOk.json.remainingRecoveryCodes, 9);

    const oldSes = await httpsReq(`${ctx.baseUrl}/api/auth/me`, { token: loginWithTotp.json.token });
    assert.equal(oldSes.status, 401);

    const recReuse = await httpsReq(`${ctx.baseUrl}/api/auth/recover`, {
      method: 'POST',
      body: {
        username: 'principal',
        recoveryCode: firstCode,
        newPassword: 'AnotherPassword2026!',
        confirmPassword: 'AnotherPassword2026!',
      },
    });
    assert.equal(recReuse.status, 401);

    // Login rate limiting / lockout after 5 cumulative failed auth attempts (1 failed recovery + 4 bad passwords)
    for (let i = 0; i < 4; i++) {
      const bad = await httpsReq(`${ctx.baseUrl}/api/auth/login`, {
        method: 'POST',
        body: { username: 'principal', password: 'WrongPassword1!' },
      });
      assert.equal(bad.status, 401);
    }
    const locked = await httpsReq(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'principal', password: 'RecoveredPassword2026!', totpCode: computeTotpCode(totpSetup.json.secretBase32) },
    });
    assert.equal(locked.status, 429);
  } finally {
    await ctx.cleanup();
  }
});

test('RBAC: Lab Admin boundaries, session invalidation, audit protection, and backup/migration staging', async () => {
  const ctx = await setupFreshServer();
  try {
    const setup = await httpsReq(`${ctx.baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Super Owner',
        username: 'owner',
        password: 'OwnerPassword2026!',
        confirmPassword: 'OwnerPassword2026!',
      },
    });
    const superToken = setup.json.token;

    // Cannot create second SUPER_ADMIN via admin endpoint
    const badSuper = await httpsReq(`${ctx.baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        role: 'SUPER_ADMIN',
        fullName: 'Fake Super',
        username: 'fakesuper',
        password: 'FakePassword123!',
        confirmPassword: 'FakePassword123!',
        reauthPassword: 'OwnerPassword2026!',
      },
    });
    assert.equal(badSuper.status, 403);

    // Cannot assign Super Admin-exclusive or unimplemented classroom permissions to Lab Admin
    const badPerms = await httpsReq(`${ctx.baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab One',
        username: 'lab1',
        password: 'LabPassword123!',
        confirmPassword: 'LabPassword123!',
        permissions: ['computers.view', 'system.admin_management'],
        reauthPassword: 'OwnerPassword2026!',
      },
    });
    assert.equal(badPerms.status, 403);

    const badClassroom = await httpsReq(`${ctx.baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab One',
        username: 'lab1',
        password: 'LabPassword123!',
        confirmPassword: 'LabPassword123!',
        permissions: ['computers.view', 'classroom.unknown_permission'],
        reauthPassword: 'OwnerPassword2026!',
      },
    });
    assert.equal(badClassroom.status, 403);

    // Create legitimate Lab Admin with limited permissions (view computers + edit students only)
    const labRes = await httpsReq(`${ctx.baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab Assistant One',
        username: 'lab1',
        email: 'lab1@smbm.edu.in',
        password: 'LabPassword123!',
        confirmPassword: 'LabPassword123!',
        permissions: ['computers.view', 'students.edit'],
        reauthPassword: 'OwnerPassword2026!',
      },
    });
    assert.equal(labRes.status, 201);
    const labId = labRes.json.user.id;

    // Cannot disable or delete the primary Super Admin
    const disSuper = await httpsReq(`${ctx.baseUrl}/api/admin/users/${setup.json.user.id}/status`, {
      method: 'POST',
      token: superToken,
      body: { isActive: false, reauthPassword: 'OwnerPassword2026!' },
    });
    assert.equal(disSuper.status, 403);
    const delSuper = await httpsReq(`${ctx.baseUrl}/api/admin/users/${setup.json.user.id}`, {
      method: 'DELETE',
      token: superToken,
      body: { reauthPassword: 'OwnerPassword2026!' },
    });
    assert.equal(delSuper.status, 403);

    // Lab Admin signs in (role determined automatically)
    const labLogin = await httpsReq(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'lab1', password: 'LabPassword123!' },
    });
    assert.equal(labLogin.status, 200);
    assert.equal(labLogin.json.user.role, 'LAB_ADMIN');
    const labToken = labLogin.json.token;

    // Permitted route succeeds
    const canView = await httpsReq(`${ctx.baseUrl}/api/computers`, { token: labToken });
    assert.equal(canView.status, 200);

    // Unauthorized routes strictly return 403
    for (const [method, endpoint, body] of [
      ['POST', '/api/computers/manual', { hostname: 'NO-PC', ipAddress: '192.168.0.200', groupId: 'Lab' }],
      ['POST', '/api/enrollment/batches', { label: 'Nope', maxComputers: 5, ttlMinutes: 60 }],
      ['GET', '/api/admin/users', undefined],
      ['GET', '/api/admin/sessions', undefined],
      ['GET', '/api/admin/audit-logs', undefined],
      ['GET', '/api/migration/status', undefined],
      ['PATCH', '/api/settings', { heartbeatIntervalSeconds: 20 }],
      ['DELETE', '/api/history/usage', { confirmDelete: true }],
      ['PUT', `/api/admin/users/${labId}/permissions`, { permissions: ['computers.view', 'computers.remove'] }],
    ]) {
      const r = await httpsReq(`${ctx.baseUrl}${endpoint}`, { method, token: labToken, body });
      assert.equal(r.status, 403, `Expected 403 for LAB_ADMIN ${method} ${endpoint}, got ${r.status}`);
    }

    // Super Admin password reset IMMEDIATELY invalidates Lab Admin session
    const rst = await httpsReq(`${ctx.baseUrl}/api/admin/users/${labId}/reset-password`, {
      method: 'POST',
      token: superToken,
      body: {
        newPassword: 'LabPassword456!',
        confirmPassword: 'LabPassword456!',
        reauthPassword: 'OwnerPassword2026!',
      },
    });
    assert.equal(rst.status, 200);
    const deadSes = await httpsReq(`${ctx.baseUrl}/api/computers`, { token: labToken });
    assert.equal(deadSes.status, 401);

    // Disable Lab Admin -> login rejected (403)
    const dis = await httpsReq(`${ctx.baseUrl}/api/admin/users/${labId}/status`, {
      method: 'POST',
      token: superToken,
      body: { isActive: false, reauthPassword: 'OwnerPassword2026!' },
    });
    assert.equal(dis.status, 200);
    const disabledLogin = await httpsReq(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'lab1', password: 'LabPassword456!' },
    });
    assert.equal(disabledLogin.status, 403);

    // Protected security audit logs CANNOT be deleted; ordinary usage history CAN with confirmation + reauth
    const delAudit = await httpsReq(`${ctx.baseUrl}/api/admin/audit-logs`, { method: 'DELETE', token: superToken });
    assert.equal(delAudit.status, 403);
    const delHist = await httpsReq(`${ctx.baseUrl}/api/history/usage`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, reauthPassword: 'OwnerPassword2026!' },
    });
    assert.equal(delHist.status, 200);
    const auditAfter = await httpsReq(`${ctx.baseUrl}/api/admin/audit-logs`, { token: superToken });
    assert.equal(auditAfter.status, 200);
    assert.equal(auditAfter.json.logs.some((l) => l.action === 'USAGE_HISTORY_DELETED'), true);
    const rawAuditText = JSON.stringify(auditAfter.json.logs);
    assert.equal(rawAuditText.includes('OwnerPassword2026!'), false);
    assert.equal(rawAuditText.includes('LabPassword456!'), false);

    // Encrypted backup export + dry-run validate + staged restore (live DB untouched)
    const migStatus = await httpsReq(`${ctx.baseUrl}/api/migration/status`, { token: superToken });
    assert.equal(migStatus.status, 200);
    assert.ok(migStatus.json.identity.serverUuid.startsWith('srv-'));

    const exportRes = await httpsReq(`${ctx.baseUrl}/api/migration/backup/export`, {
      method: 'POST',
      token: superToken,
      rawText: true,
      body: { passphrase: 'OfflineBackupPassphrase#2026', includePrivateKeys: true, reauthPassword: 'OwnerPassword2026!' },
    });
    assert.equal(exportRes.status, 200);

    const badPassVal = await httpsReq(`${ctx.baseUrl}/api/migration/backup/validate`, {
      method: 'POST',
      token: superToken,
      body: { backupEnvelope: exportRes.text, passphrase: 'WrongPassphrase123!', reauthPassword: 'OwnerPassword2026!' },
    });
    assert.equal(badPassVal.status, 400);

    const okVal = await httpsReq(`${ctx.baseUrl}/api/migration/backup/validate`, {
      method: 'POST',
      token: superToken,
      body: { backupEnvelope: exportRes.text, passphrase: 'OfflineBackupPassphrase#2026', reauthPassword: 'OwnerPassword2026!' },
    });
    assert.equal(okVal.status, 200);
    assert.equal(okVal.json.integrityOk, true);
    assert.equal(okVal.json.includesPrivateKeys, true);
    assert.equal(okVal.json.warnings.length > 0, true); // Active server conflict warning!

    const staged = await httpsReq(`${ctx.baseUrl}/api/migration/backup/restore`, {
      method: 'POST',
      token: superToken,
      body: {
        backupEnvelope: exportRes.text,
        passphrase: 'OfflineBackupPassphrase#2026',
        confirmRestore: true,
        allowStageWhileActive: true,
        reauthPassword: 'OwnerPassword2026!',
      },
    });
    assert.equal(staged.status, 200);
    assert.equal(fs.existsSync(`${ctx.dbPath}.restore-staged`), true);
  } finally {
    await ctx.cleanup();
  }
});

test('RBAC: Non-destructive legacy scrypt admin migration requires owner confirmation token and preserves data', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-legacy-mig-'));
  const dbPath = path.join(tmpDir, 'legacy.sqlite');
  const certDir = path.join(tmpDir, 'certs');
  fs.mkdirSync(certDir, { recursive: true });

  // Seed legacy pre-RBAC DB with scrypt password hash + existing computer
  const salt = crypto.randomBytes(16).toString('hex');
  const scryptHex = crypto.scryptSync('LegacyPass123!', salt, 64).toString('hex');
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE admin_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE computers (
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
  `);
  legacyDb
    .prepare('INSERT INTO admin_users VALUES (?, ?, ?, ?, ?, ?)')
    .run('adm-old', 'oldadmin', 'Old Lab Admin', 'SUPER_ADMIN', `scrypt:${salt}:${scryptHex}`, '2026-01-01T00:00:00.000Z');
  legacyDb
    .prepare(
      `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, online_status, created_at, updated_at)
       VALUES ('pc-vivek', 'VIVEK-PC', '192.168.0.231', 'Pilot', 'windows_client', 'enrolled', 'online', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run();
  legacyDb.close();

  const srv = createEnrollmentServer({ host: '127.0.0.1', port: 0, dbPath, certDir });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    const health = await httpsReq(`${baseUrl}/api/health`);
    assert.equal(health.json.setupRequired, false);
    assert.equal(health.json.migrationRequired, true);
    const tokenPath = path.join(certDir, '.owner-migration-token');
    assert.equal(fs.existsSync(tokenPath), true);
    const ownerToken = fs.readFileSync(tokenPath, 'utf8').trim();

    // Existing legacy admin logs in (scrypt verifies and auto-upgrades to argon2id)
    const login = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'oldadmin', password: 'LegacyPass123!' },
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.migrationRequired, true);

    // Wrong owner token rejected
    const badMig = await httpsReq(`${baseUrl}/api/auth/migrate-super-admin`, {
      method: 'POST',
      token: login.json.token,
      body: {
        currentPassword: 'LegacyPass123!',
        ownerToken: 'OWNER-INVALID',
        fullName: 'Primary Super Admin',
        username: 'oldadmin',
        newPassword: 'NewSuperPassword2026!',
        confirmPassword: 'NewSuperPassword2026!',
      },
    });
    assert.equal(badMig.status, 403);

    // Valid owner token completes migration, consumes token file, preserves VIVEK-PC
    const okMig = await httpsReq(`${baseUrl}/api/auth/migrate-super-admin`, {
      method: 'POST',
      token: login.json.token,
      body: {
        currentPassword: 'LegacyPass123!',
        ownerToken,
        fullName: 'Primary Super Admin',
        username: 'oldadmin',
        email: 'head@smbm.edu.in',
        newPassword: 'NewSuperPassword2026!',
        confirmPassword: 'NewSuperPassword2026!',
      },
    });
    assert.equal(okMig.status, 200);
    assert.equal(okMig.json.user.isPrimarySuperAdmin, true);
    assert.equal(okMig.json.recoveryCodes.length, 10);
    assert.equal(fs.existsSync(tokenPath), false);

    // Existing computer VIVEK-PC preserved untouched
    const pcs = await httpsReq(`${baseUrl}/api/computers`, { token: okMig.json.token });
    assert.equal(pcs.status, 200);
    assert.equal(pcs.json.computers.some((p) => p.hostname === 'VIVEK-PC'), true);

    // Password upgraded to Argon2id
    const checkDb = new DatabaseSync(dbPath, { readOnly: true });
    const row = checkDb.prepare('SELECT password_hash FROM admin_users WHERE id = ?').get('adm-old');
    assert.equal(row.password_hash.startsWith('argon2id:'), true);
    checkDb.close();
  } finally {
    await srv.stop();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore
    }
  }
});
