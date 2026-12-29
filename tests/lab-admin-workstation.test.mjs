import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { createEnrollmentServer } from '../backend/src/server.mjs';
import { sha256Hex } from '../backend/src/security.mjs';

function httpsReq(urlStr, { method = 'GET', body, token, headers = {} } = {}) {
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
          ...headers,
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

test('Lab Admin workstation IP assignment, verification, reassignment, session invalidation, and audit logging', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-ws-assign-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'ws.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Setup primary Super Admin
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Primary Super Admin',
        username: 'superws',
        password: 'SuperWsPassword2026!',
        confirmPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    // Seed registered workstations directly (enrolled PC at 127.0.0.1, manual PC at 192.168.0.210, revoked PC)
    const nowIso = new Date().toISOString();
    const deviceToken = `dev-${crypto.randomBytes(16).toString('hex')}`;
    const deviceUuid = crypto.randomUUID();
    srv.store.raw
      .prepare(
        `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, device_uuid, device_token_hash, online_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'windows_client', 'enrolled', ?, ?, 'online', ?, ?)`,
      )
      .run('pc-enrolled-loopback', 'ADMIN-WS-LOOPBACK', '127.0.0.1', 'Admin', deviceUuid, sha256Hex(deviceToken), nowIso, nowIso);

    srv.store.raw
      .prepare(
        `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, online_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'manual', 'manual', 'offline', ?, ?)`,
      )
      .run('pc-manual-210', 'LAB-ADMIN-PC-210', '192.168.0.210', 'Admin', nowIso, nowIso);

    srv.store.raw
      .prepare(
        `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, online_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'windows_client', 'revoked', 'offline', ?, ?)`,
      )
      .run('pc-revoked', 'REVOKED-PC', '192.168.0.244', 'Admin', nowIso, nowIso);

    // Also add a student record assigned to a separate student PC to verify student assignments remain untouched
    srv.store.raw
      .prepare(
        `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, online_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'manual', 'manual', 'online', ?, ?)`,
      )
      .run('pc-student-01', 'STU-PC-01', '192.168.0.50', 'Lab 1', nowIso, nowIso);
    srv.store.raw
      .prepare(
        `INSERT INTO student_accounts (id, admission_number, student_name, class_name, section, username, assigned_computer_id, profile_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('stu-1', 'ADM-1001', 'Arun Kumar', '7', 'A', 'arun.k', 'pc-student-01', 'C:\\Users\\arun.k', nowIso, nowIso);

    // 2. Super Admin can list non-revoked registered workstations
    const wsRes = await httpsReq(`${baseUrl}/api/admin/workstations`, { token: superToken });
    assert.equal(wsRes.status, 200);
    const wsIds = wsRes.json.workstations.map((w) => w.id);
    assert.equal(wsIds.includes('pc-enrolled-loopback'), true);
    assert.equal(wsIds.includes('pc-manual-210'), true);
    assert.equal(wsIds.includes('pc-revoked'), false, 'Revoked workstations must not appear in dropdown');

    // 3. Reject invalid IPv4, missing IP when restricted, and revoked workstation on creation
    const badIp = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Bad IP Lab',
        username: 'badipadmin',
        password: 'LabPassword2026!',
        confirmPassword: 'LabPassword2026!',
        assignedComputerName: 'PC-BAD',
        assignedIpAddress: '999.168.0.1',
        restrictToAssignedComputer: true,
        reauthPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(badIp.status, 400);

    const missingIp = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Missing IP Lab',
        username: 'missingip',
        password: 'LabPassword2026!',
        confirmPassword: 'LabPassword2026!',
        assignedComputerName: 'PC-NOIP',
        restrictToAssignedComputer: true,
        reauthPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(missingIp.status, 400);

    const revokedWs = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Revoked WS Lab',
        username: 'revokedws',
        password: 'LabPassword2026!',
        confirmPassword: 'LabPassword2026!',
        assignedComputerId: 'pc-revoked',
        restrictToAssignedComputer: true,
        reauthPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(revokedWs.status, 400);

    // 4. Create Lab Admin assigned to 192.168.0.210 (restricted) — mismatches our loopback IP 127.0.0.1
    const createLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab Admin Assigned',
        username: 'labassign',
        password: 'LabAssignPassword2026!',
        confirmPassword: 'LabAssignPassword2026!',
        permissions: ['computers.view', 'students.create'],
        assignedComputerId: 'pc-manual-210',
        assignedComputerName: 'LAB-ADMIN-PC-210',
        assignedIpAddress: '192.168.0.210',
        restrictToAssignedComputer: true,
        reauthPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(createLab.status, 201);
    const labId = createLab.json.user.id;
    assert.equal(createLab.json.user.assignedIpAddress, '192.168.0.210');
    assert.equal(createLab.json.user.assignedComputerName, 'LAB-ADMIN-PC-210');
    assert.equal(createLab.json.user.restrictToAssignedComputer, true);

    // 5. Login from mismatched server-observed IP (127.0.0.1) MUST be rejected even if body spoofs IP
    const spoofLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: {
        username: 'labassign',
        password: 'LabAssignPassword2026!',
        clientIp: '192.168.0.210',
        ipAddress: '192.168.0.210',
      },
      headers: {
        'X-Forwarded-For': '192.168.0.210',
        'X-Real-IP': '192.168.0.210',
      },
    });
    assert.equal(spoofLogin.status, 403);
    assert.equal(spoofLogin.json.code, 'WORKSTATION_UNAUTHORIZED');

    // 6. Reassigning WITHOUT reauthPassword MUST fail (first expire the Super Admin session's reauth window)
    srv.store.raw.prepare('UPDATE admin_sessions SET reauth_until = NULL').run();
    const noReauth = await httpsReq(`${baseUrl}/api/admin/users/${labId}/assign-workstation`, {
      method: 'POST',
      token: superToken,
      body: {
        assignedComputerId: 'pc-enrolled-loopback',
        restrictToAssignedComputer: true,
      },
    });
    assert.equal(noReauth.status, 403);
    assert.equal(noReauth.json.code, 'REAUTH_REQUIRED');

    // Reassign with WRONG Super Admin password MUST fail
    const badReauth = await httpsReq(`${baseUrl}/api/admin/users/${labId}/assign-workstation`, {
      method: 'POST',
      token: superToken,
      body: {
        assignedComputerId: 'pc-enrolled-loopback',
        restrictToAssignedComputer: true,
        reauthPassword: 'WrongPassword123!',
      },
    });
    assert.equal(badReauth.status, 403);
    assert.equal(badReauth.json.code, 'REAUTH_FAILED');

    // 7. Valid reassignment to enrolled workstation ADMIN-WS-LOOPBACK (127.0.0.1)
    const reassign = await httpsReq(`${baseUrl}/api/admin/users/${labId}/assign-workstation`, {
      method: 'POST',
      token: superToken,
      body: {
        assignedComputerId: 'pc-enrolled-loopback',
        assignedComputerName: 'ADMIN-WS-LOOPBACK',
        assignedIpAddress: '127.0.0.1',
        restrictToAssignedComputer: true,
        reauthPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(reassign.status, 200);
    assert.equal(reassign.json.user.username, 'labassign');
    assert.deepEqual(reassign.json.user.permissions.sort(), ['computers.view', 'students.create']);
    assert.equal(reassign.json.user.assignedDeviceUuid, deviceUuid);

    // 8. Login with WRONG X-Device-Token MUST be rejected
    const badTokenLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labassign', password: 'LabAssignPassword2026!' },
      headers: { 'X-Device-Token': 'dev-forged-token-0000' },
    });
    assert.equal(badTokenLogin.status, 403);
    assert.equal(badTokenLogin.json.code, 'WORKSTATION_UNAUTHORIZED');

    // 9. Login from newly assigned workstation with valid X-Device-Token SUCCEEDS
    const goodLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labassign', password: 'LabAssignPassword2026!' },
      headers: { 'X-Device-Token': deviceToken },
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.json.user.lastLoginIp, '127.0.0.1');
    const labToken = goodLogin.json.token;

    // 10. Lab Admin MUST be blocked from Super Admin workstation endpoints
    const labWsList = await httpsReq(`${baseUrl}/api/admin/workstations`, { token: labToken });
    assert.equal(labWsList.status, 403);
    const labSelfReassign = await httpsReq(`${baseUrl}/api/admin/users/${labId}/assign-workstation`, {
      method: 'POST',
      token: labToken,
      body: { assignedIpAddress: '192.168.0.199', restrictToAssignedComputer: false },
    });
    assert.equal(labSelfReassign.status, 403);

    // 11. Reassigning back to 192.168.0.210 immediately INVALIDATES old Lab Admin session!
    const moveAway = await httpsReq(`${baseUrl}/api/admin/users/${labId}/assign-workstation`, {
      method: 'POST',
      token: superToken,
      body: {
        assignedComputerId: 'pc-manual-210',
        assignedComputerName: 'LAB-ADMIN-PC-210',
        assignedIpAddress: '192.168.0.210',
        restrictToAssignedComputer: true,
        reauthPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(moveAway.status, 200);
    assert.equal(moveAway.json.revokedSessionsCount, 1);

    const staleSessionCheck = await httpsReq(`${baseUrl}/api/computers`, { token: labToken });
    assert.equal(staleSessionCheck.status, 401);

    // 12. Verify active session IP mismatch terminates session immediately on next request
    const reloginBack = await httpsReq(`${baseUrl}/api/admin/users/${labId}/assign-workstation`, {
      method: 'POST',
      token: superToken,
      body: {
        assignedComputerId: 'pc-enrolled-loopback',
        restrictToAssignedComputer: true,
        reauthPassword: 'SuperWsPassword2026!',
      },
    });
    assert.equal(reloginBack.status, 200);
    const freshLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labassign', password: 'LabAssignPassword2026!' },
    });
    assert.equal(freshLogin.status, 200);
    const activeToken = freshLogin.json.token;

    // Simulate workstation IP drifting in DB without updating session
    srv.store.raw.prepare('UPDATE admin_users SET assigned_ip_address = ? WHERE id = ?').run('192.168.0.222', labId);
    const mismatchSession = await httpsReq(`${baseUrl}/api/computers`, { token: activeToken });
    assert.equal(mismatchSession.status, 403);
    assert.equal(mismatchSession.json.code, 'WORKSTATION_UNAUTHORIZED');

    // 13. Audit logs record both blocked login and workstation reassignments
    const auditRes = await httpsReq(`${baseUrl}/api/admin/audit-logs`, { token: superToken });
    assert.equal(auditRes.status, 200);
    const actions = auditRes.json.logs.map((l) => l.action);
    assert.equal(actions.includes('LAB_ADMIN_LOGIN_BLOCKED_WORKSTATION'), true);
    assert.equal(actions.includes('LAB_ADMIN_WORKSTATION_CHANGED'), true);

    // 14. Student assignment and central server IP remain untouched
    const stuRow = srv.store.raw.prepare('SELECT assigned_computer_id FROM student_accounts WHERE id = ?').get('stu-1');
    assert.equal(stuRow.assigned_computer_id, 'pc-student-01');
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
