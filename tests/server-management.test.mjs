import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { createEnrollmentServer } from '../backend/src/server.mjs';

function httpsReq(urlStr, { method = 'GET', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        rejectUnauthorized: false,
        headers: {
          Accept: 'application/json',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: text ? JSON.parse(text) : {} });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function createIsolatedServer(label) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `smbm-srv-${label}-`));
  const dbPath = path.join(tmpDir, `${label}.sqlite`);
  const certDir = path.join(tmpDir, 'certs');
  const backupDir = path.join(tmpDir, 'backups');
  const envFilePath = path.join(tmpDir, 'test.env');
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath,
    certDir,
    backupDir,
    envFilePath,
    persistEnv: false, // Never touch real backend/.env
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;
  const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    body: {
      fullName: `Super ${label}`,
      username: 'superadmin',
      password: 'SuperPassword2026!',
      confirmPassword: 'SuperPassword2026!',
    },
  });
  assert.equal(setup.status, 201);
  return {
    srv,
    info,
    baseUrl,
    tmpDir,
    dbPath,
    backupDir,
    token: setup.json.token,
    cleanup: async () => {
      await srv.stop();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // ignore transient Windows cleanup lock
      }
    },
  };
}

test('Server Management: Dual simulated servers, 36 clients, IP change, backups, pairing failures, cert mismatch, transfer, and rollback', async () => {
  const srvA = await createIsolatedServer('srcA');
  const srvB = await createIsolatedServer('dstB');

  try {
    // 1. Seed 36 authorized simulated student PCs on Server A (30 online, 6 offline) + 1 student
    const nowIso = new Date().toISOString();
    const insPc = srvA.srv.store.raw.prepare(
      `INSERT INTO computers
       (id, hostname, ip_address, group_id, source, enrollment_status, device_uuid, device_token_hash,
        windows_version, client_version, online_status, last_connected_at, last_heartbeat_at, enrolled_at, created_at, updated_at)
       VALUES (?, ?, ?, 'Main Lab', 'windows_client', 'enrolled', ?, ?, 'Windows 11 Pro', '1.0.0', ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 1; i <= 36; i++) {
      const online = i <= 30 ? 'online' : 'offline';
      insPc.run(
        `pc-${String(i).padStart(2, '0')}`,
        `LAB-PC-${String(i).padStart(2, '0')}`,
        `192.168.0.${10 + i}`,
        `dev-uuid-${i}`,
        `tok-hash-${i}`,
        online,
        nowIso,
        online === 'online' ? nowIso : null,
        nowIso,
        nowIso,
        nowIso,
      );
    }
    srvA.srv.store.raw.prepare(
      `INSERT INTO student_accounts
       (id, admission_number, student_name, class_name, section, username, assigned_computer_id,
        last_assigned_hostname, account_type, windows_native_login, account_status, provisioning_status,
        profile_path, must_change_password, created_at, updated_at)
       VALUES ('stu-1', 'ADM-001', 'Arun', '6', 'A', 'arun6a', 'pc-01', 'LAB-PC-01', 'standard_local', 1, 'active', 'provisioned', 'C:\\\\Users\\\\arun6a', 0, ?, ?)`,
    ).run(nowIso, nowIso);

    // 2. Unauthorized Lab Admin blocked from ALL Server Management endpoints
    const labRes = await httpsReq(`${srvA.baseUrl}/api/admin/users`, {
      method: 'POST',
      token: srvA.token,
      body: {
        fullName: 'Lab User',
        username: 'labmgmt',
        password: 'LabPassword2026!',
        confirmPassword: 'LabPassword2026!',
        permissions: ['computers.view'],
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(labRes.status, 201);
    const labLogin = await httpsReq(`${srvA.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labmgmt', password: 'LabPassword2026!' },
    });
    const labToken = labLogin.json.token;

    for (const [method, ep, body] of [
      ['GET', '/api/server-management/overview', undefined],
      ['POST', '/api/server-management/ip/validate', { newIp: '127.0.0.1', port: 8443 }],
      ['POST', '/api/server-management/ip/apply', { newIp: '127.0.0.1', port: 8443 }],
      ['GET', '/api/server-management/backups', undefined],
      ['POST', '/api/server-management/backups/create', { backupType: 'database_only', passphrase: 'Passphrase12345!' }],
      ['POST', '/api/server-management/migration/receive-mode', { enable: true }],
      ['GET', '/api/server-management/recovery', undefined],
    ]) {
      const r = await httpsReq(`${srvA.baseUrl}${ep}`, { method, token: labToken, body });
      assert.equal(r.status, 403, `Expected 403 for LAB_ADMIN ${method} ${ep}, got ${r.status}`);
    }

    // 3. Overview reflects 36 PCs (30 online, 6 offline) & honest client compatibility
    const ov = await httpsReq(`${srvA.baseUrl}/api/server-management/overview`, { token: srvA.token });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.server.registeredComputers, 36);
    assert.equal(ov.json.server.connectedComputers, 30);
    assert.equal(ov.json.server.offlineComputers, 6);
    assert.equal(ov.json.server.totalStudents, 1);
    assert.equal(ov.json.clientCompatibility.automaticMigrationImplemented, false);
    assert.equal(ov.json.clientCompatibility.updateRequiredCount, 36);
    assert.ok(ov.json.advanced.serverUuid);

    // 4. Change Server IP validations, wrong password rejection, apply + rollback config
    const badIpVal = await httpsReq(`${srvA.baseUrl}/api/server-management/ip/validate`, {
      method: 'POST',
      token: srvA.token,
      body: { newIp: '999.168.0.1', port: 8443 },
    });
    assert.equal(badIpVal.json.valid, false);

    const foreignIpVal = await httpsReq(`${srvA.baseUrl}/api/server-management/ip/validate`, {
      method: 'POST',
      token: srvA.token,
      body: { newIp: '10.255.255.250', port: 8443 },
    });
    assert.equal(foreignIpVal.json.valid, false);

    const wrongPwApply = await httpsReq(`${srvA.baseUrl}/api/server-management/ip/apply`, {
      method: 'POST',
      token: srvA.token,
      body: { newIp: '127.0.0.1', port: 8443, reauthPassword: 'WrongPassword!' },
    });
    assert.equal(wrongPwApply.status, 403);

    const okIpApply = await httpsReq(`${srvA.baseUrl}/api/server-management/ip/apply`, {
      method: 'POST',
      token: srvA.token,
      body: {
        newIp: '127.0.0.1',
        port: 8444,
        reauthPassword: 'SuperPassword2026!',
        backupPassphrase: 'AutoIpBackupPassword2026!',
      },
    });
    assert.equal(okIpApply.status, 200);
    assert.ok(okIpApply.json.backupId);

    const restoreCfg = await httpsReq(`${srvA.baseUrl}/api/server-management/recovery/restore-config`, {
      method: 'POST',
      token: srvA.token,
      body: { configHistoryId: okIpApply.json.configHistoryId, reauthPassword: 'SuperPassword2026!' },
    });
    assert.equal(restoreCfg.status, 200);

    // 5. Encrypted backups (DB-only & Full DR), integrity verify & schedule settings
    const dbBak = await httpsReq(`${srvA.baseUrl}/api/server-management/backups/create`, {
      method: 'POST',
      token: srvA.token,
      body: {
        backupType: 'database_only',
        passphrase: 'DbOnlyBackupPassword2026!',
        notes: 'Test DB-only',
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(dbBak.status, 201);
    assert.equal(dbBak.json.backup.includesPrivateKeys, false);

    const verBak = await httpsReq(`${srvA.baseUrl}/api/server-management/backups/${dbBak.json.backup.id}/verify`, {
      method: 'POST',
      token: srvA.token,
      body: { passphrase: 'DbOnlyBackupPassword2026!' },
    });
    assert.equal(verBak.status, 200);
    assert.equal(verBak.json.valid, true);
    assert.equal(verBak.json.counts.registeredComputers, 36);

    const sched = await httpsReq(`${srvA.baseUrl}/api/server-management/backups/settings`, {
      method: 'PATCH',
      token: srvA.token,
      body: {
        enabled: true,
        frequency: 'daily',
        time: '03:00',
        retentionCount: 10,
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(sched.status, 200);

    // 6. Destination Receive Mode, Pairing Errors (invalid dest, cert mismatch, wrong code, valid handshake)
    const recvOn = await httpsReq(`${srvB.baseUrl}/api/server-management/migration/receive-mode`, {
      method: 'POST',
      token: srvB.token,
      body: { enable: true, ttlMinutes: 15, reauthPassword: 'SuperPassword2026!' },
    });
    assert.equal(recvOn.status, 200);
    const pairingCode = recvOn.json.pairingCode;

    // Invalid destination port rejected by validation (400)
    const invalidPort = await httpsReq(`${srvA.baseUrl}/api/server-management/migration/verify-destination`, {
      method: 'POST',
      token: srvA.token,
      body: { targetIp: '127.0.0.1', targetPort: 1, pairingCode },
    });
    assert.equal(invalidPort.status, 400);

    // Unreachable destination port returns 502
    const badDest = await httpsReq(`${srvA.baseUrl}/api/server-management/migration/verify-destination`, {
      method: 'POST',
      token: srvA.token,
      body: { targetIp: '127.0.0.1', targetPort: 59999, pairingCode },
    });
    assert.equal(badDest.status, 502);

    // Certificate fingerprint mismatch rejected strictly
    const badCert = await httpsReq(`${srvA.baseUrl}/api/server-management/migration/verify-destination`, {
      method: 'POST',
      token: srvA.token,
      body: {
        targetIp: '127.0.0.1',
        targetPort: srvB.info.port,
        pairingCode,
        expectedCertFingerprint: '00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF',
      },
    });
    assert.equal(badCert.status, 495);
    assert.equal(badCert.json.code, 'CERT_MISMATCH');

    // Wrong pairing code rejected
    const badCode = await httpsReq(`${srvA.baseUrl}/api/server-management/migration/verify-destination`, {
      method: 'POST',
      token: srvA.token,
      body: {
        targetIp: '127.0.0.1',
        targetPort: srvB.info.port,
        pairingCode: 'MIG-0000-0000',
        expectedCertFingerprint: srvB.info.certFingerprintSha256,
      },
    });
    assert.equal(badCode.status, 401);

    // Valid authenticated pairing succeeds
    const pairOk = await httpsReq(`${srvA.baseUrl}/api/server-management/migration/verify-destination`, {
      method: 'POST',
      token: srvA.token,
      body: {
        targetIp: '127.0.0.1',
        targetPort: srvB.info.port,
        pairingCode,
        expectedCertFingerprint: srvB.info.certFingerprintSha256,
      },
    });
    assert.equal(pairOk.status, 200);
    assert.equal(pairOk.json.verification.destinationApproved, true);
    const sessionId = pairOk.json.session.id;

    // 7. Prepare backup & Execute full transfer from Server A -> Server B
    const prep = await httpsReq(`${srvA.baseUrl}/api/server-management/migration/prepare-backup`, {
      method: 'POST',
      token: srvA.token,
      body: {
        sessionId,
        selectedCategories: ['admin_users', 'students', 'computers', 'enrollment', 'permissions', 'audit_logs', 'identity_material'],
        passphrase: 'MigrationTransferPass2026!',
      },
    });
    assert.equal(prep.status, 200);
    assert.equal(prep.json.offlineComputersCount, 6);

    const execRes = await httpsReq(`${srvA.baseUrl}/api/server-management/migration/execute`, {
      method: 'POST',
      token: srvA.token,
      body: {
        sessionId,
        passphrase: 'MigrationTransferPass2026!',
        confirmTransfer: true,
        destinationApproved: true,
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(execRes.status, 200);
    assert.equal(execRes.json.summary.result, 'successful');
    assert.equal(execRes.json.summary.transferredCounts.computers, 36);
    assert.equal(execRes.json.summary.transferredCounts.students, 1);
    assert.equal(execRes.json.summary.offlineComputers, 6);
    assert.equal(execRes.json.sessionsInvalidated, true);

    // Old Server A browser session MUST now be invalidated (401)
    const deadSession = await httpsReq(`${srvA.baseUrl}/api/auth/me`, { token: srvA.token });
    assert.equal(deadSession.status, 401);

    // Verify Server B received intact SQLite staged copy with all 36 computers + student
    const stagedPath = `${srvB.dbPath}.migration-staged`;
    assert.equal(fs.existsSync(stagedPath), true);
    const stagedDb = new DatabaseSync(stagedPath, { readOnly: true });
    assert.equal(stagedDb.prepare('SELECT COUNT(*) AS c FROM computers').get().c, 36);
    assert.equal(stagedDb.prepare('SELECT COUNT(*) AS c FROM student_accounts').get().c, 1);
    stagedDb.close();

    // Sign back into Server A to test Rollback & simultaneous active-server guard
    const relogin = await httpsReq(`${srvA.baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'superadmin', password: 'SuperPassword2026!' },
    });
    assert.equal(relogin.status, 200);
    const aToken2 = relogin.json.token;

    // Must reject reactivation without confirming other server offline
    const noGuard = await httpsReq(`${srvA.baseUrl}/api/server-management/recovery/reactivate`, {
      method: 'POST',
      token: aToken2,
      body: { confirmOtherServerOffline: false, reauthPassword: 'SuperPassword2026!' },
    });
    assert.equal(noGuard.status, 400);

    // Rollback migration restores Server A to active cleanly
    const rb = await httpsReq(`${srvA.baseUrl}/api/server-management/recovery/rollback-migration`, {
      method: 'POST',
      token: aToken2,
      body: { sessionId, confirmOtherServerOffline: true, reauthPassword: 'SuperPassword2026!' },
    });
    assert.equal(rb.status, 200);
    assert.equal(rb.json.migrationStatus, 'active');

    // Audit log hygiene: ZERO passwords or pairing codes stored
    const audits = await httpsReq(`${srvA.baseUrl}/api/admin/audit-logs`, { token: aToken2 });
    const dump = JSON.stringify(audits.json.logs);
    assert.equal(dump.includes('SuperPassword2026!'), false);
    assert.equal(dump.includes('MigrationTransferPass2026!'), false);
    assert.equal(dump.includes(pairingCode), false);
  } finally {
    await srvA.cleanup();
    await srvB.cleanup();
  }
});
