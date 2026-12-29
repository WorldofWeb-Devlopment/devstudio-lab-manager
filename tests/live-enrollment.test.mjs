import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createEnrollmentServer } from '../backend/src/server.mjs';

const execFileAsync = promisify(execFile);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_EXE_PATH = path.resolve(TEST_DIR, '../installers/output/SMBM-Lab-Client.exe');

function httpsRequest(urlStr, { method = 'GET', body, token, rejectUnauthorized = false } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        rejectUnauthorized,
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
          let json = {};
          try {
            json = JSON.parse(text);
          } catch {
            json = {};
          }
          resolve({ status: res.statusCode, json, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function createTempServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-live-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const certDir = path.join(tmpDir, 'certs');
  const clientExePath = CLIENT_EXE_PATH;
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath,
    certDir,
    clientExePath,
    defaultHeartbeatTimeoutSeconds: 1,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;
  return {
    srv,
    info,
    baseUrl,
    tmpDir,
    cleanup: async () => {
      await srv.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('Live Mode starts with 0 computers, enforces admin auth, supports manual registration, and protects secrets', async () => {
  const ctx = await createTempServer();
  try {
    const health = await httpsRequest(`${ctx.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.json.tlsEnabled, true);
    assert.ok(health.json.certFingerprintSha256);
    assert.equal(health.json.setupRequired, true);

    // Protected route rejects unauthenticated access
    const unauth = await httpsRequest(`${ctx.baseUrl}/api/live/overview`);
    assert.equal(unauth.status, 401);

    // First-time admin setup
    const setup = await httpsRequest(`${ctx.baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { username: 'admin', fullName: 'Lab Admin', password: 'StrongAdminPassword123!' },
    });
    assert.equal(setup.status, 201);
    const adminToken = setup.json.token;

    // Duplicate setup rejected
    const setupAgain = await httpsRequest(`${ctx.baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { username: 'admin2', fullName: 'Bad', password: 'StrongAdminPassword123!' },
    });
    assert.equal(setupAgain.status, 409);

    // Live Mode starts completely empty (0 computers, 0 pending requests, 0 online)
    const overview = await httpsRequest(`${ctx.baseUrl}/api/live/overview`, { token: adminToken });
    assert.equal(overview.status, 200);
    assert.equal(overview.json.counts.totalComputers, 0);
    assert.equal(overview.json.counts.onlineComputers, 0);
    assert.equal(overview.json.counts.pendingRequests, 0);

    // Manual Computer Registration works & validates IP
    const badManual = await httpsRequest(`${ctx.baseUrl}/api/computers/manual`, {
      method: 'POST',
      token: adminToken,
      body: { hostname: 'MANUAL-PC-1', ipAddress: 'not-an-ip', groupId: 'Row A · Front' },
    });
    assert.equal(badManual.status, 400);

    const manual = await httpsRequest(`${ctx.baseUrl}/api/computers/manual`, {
      method: 'POST',
      token: adminToken,
      body: { hostname: 'MANUAL-PC-1', ipAddress: '192.168.0.50', groupId: 'Row A · Front' },
    });
    assert.equal(manual.status, 201);
    assert.equal(manual.json.computer.hostname, 'MANUAL-PC-1');
    assert.equal(manual.json.computer.onlineStatus, 'offline');

    // Secret leak check on history logs
    const history = await httpsRequest(`${ctx.baseUrl}/api/history`, { token: adminToken });
    assert.equal(JSON.stringify(history.json).includes('StrongAdminPassword123!'), false);
  } finally {
    await ctx.cleanup();
  }
});

test('Single-use enrollment code, approval gating, heartbeat, disconnect, timeout, and revocation', async () => {
  const ctx = await createTempServer();
  try {
    const setup = await httpsRequest(`${ctx.baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { username: 'admin', fullName: 'Lab Admin', password: 'StrongAdminPassword123!' },
    });
    const adminToken = setup.json.token;

    // Generate unique single-use code
    const codeRes = await httpsRequest(`${ctx.baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: adminToken,
      body: { label: 'Pilot PC-01', ttlMinutes: 15 },
    });
    assert.equal(codeRes.status, 201);
    const rawCode = codeRes.json.oneTimeCode;
    assert.ok(rawCode.startsWith('SMBM-'));

    // Raw code must NOT appear in codes list or history
    const codesList = await httpsRequest(`${ctx.baseUrl}/api/enrollment/codes`, { token: adminToken });
    assert.equal(JSON.stringify(codesList.json).includes(rawCode), false);

    // Invalid code rejected
    const badEnroll = await httpsRequest(`${ctx.baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: { hostname: 'BAD-PC', ipAddress: '192.168.0.21', windowsVersion: 'Windows 11 Pro', enrollmentCode: 'SMBM-XXXX-YYYY-ZZZZ' },
    });
    assert.equal(badEnroll.status, 401);

    // Valid enrollment succeeds as pending
    const enroll = await httpsRequest(`${ctx.baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: {
        hostname: 'PILOT-PC-01',
        ipAddress: '192.168.0.101',
        windowsVersion: 'Windows 11 Pro 24H2 (Build 26100)',
        clientVersion: '1.0.0',
        enrollmentCode: rawCode,
      },
    });
    assert.equal(enroll.status, 202);
    assert.equal(enroll.json.status, 'pending');
    const deviceToken = enroll.json.deviceToken;
    const reqId = enroll.json.requestId;

    // Reusing the SAME single-use code MUST fail
    const reuse = await httpsRequest(`${ctx.baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: { hostname: 'EVIL-PC', ipAddress: '192.168.0.199', windowsVersion: 'Windows 11 Pro', enrollmentCode: rawCode },
    });
    assert.equal(reuse.status, 409);

    // Pending client MUST NOT be allowed to send heartbeats before approval
    const prematureHb = await httpsRequest(`${ctx.baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: deviceToken,
      body: { hostname: 'PILOT-PC-01', ipAddress: '192.168.0.101', windowsVersion: 'Windows 11 Pro 24H2' },
    });
    assert.equal(prematureHb.status, 403);

    // Admin approves request
    const approve = await httpsRequest(`${ctx.baseUrl}/api/enrollment/requests/${reqId}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { groupId: 'Row A · Front' },
    });
    assert.equal(approve.status, 200);
    const computerId = approve.json.computer.id;
    assert.equal(approve.json.computer.enrollmentStatus, 'enrolled');

    // Approved client sends heartbeat
    const hb = await httpsRequest(`${ctx.baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: deviceToken,
      body: {
        hostname: 'PILOT-PC-01',
        ipAddress: '192.168.0.102',
        windowsVersion: 'Windows 11 Pro 24H2 (Build 26100)',
        clientVersion: '1.0.0',
      },
    });
    assert.equal(hb.status, 200);
    assert.equal(hb.json.onlineStatus, 'online');

    // Verify updated IP & online status in computers list
    const list = await httpsRequest(`${ctx.baseUrl}/api/computers`, { token: adminToken });
    const pc = list.json.computers.find((c) => c.id === computerId);
    assert.equal(pc.ipAddress, '192.168.0.102');
    assert.equal(pc.onlineStatus, 'online');
    assert.ok(pc.lastConnectedAtIso);

    // Graceful disconnect marks offline immediately
    const dc = await httpsRequest(`${ctx.baseUrl}/api/client/disconnect`, { method: 'POST', token: deviceToken });
    assert.equal(dc.status, 200);
    const afterDc = await httpsRequest(`${ctx.baseUrl}/api/computers`, { token: adminToken });
    assert.equal(afterDc.json.computers.find((c) => c.id === computerId).onlineStatus, 'offline');

    // Reconnect and test heartbeat timeout sweep (timeout set to 1s in test server)
    await httpsRequest(`${ctx.baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: deviceToken,
      body: { hostname: 'PILOT-PC-01', ipAddress: '192.168.0.102', windowsVersion: 'Windows 11 Pro 24H2' },
    });
    await new Promise((r) => setTimeout(r, 1250));
    const afterTimeout = await httpsRequest(`${ctx.baseUrl}/api/computers`, { token: adminToken });
    assert.equal(afterTimeout.json.computers.find((c) => c.id === computerId).onlineStatus, 'offline');

    // Revoking device blocks future heartbeats immediately
    const revoke = await httpsRequest(`${ctx.baseUrl}/api/computers/${computerId}/revoke`, {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.json.computer.enrollmentStatus, 'revoked');

    const hbAfterRevoke = await httpsRequest(`${ctx.baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: deviceToken,
      body: { hostname: 'PILOT-PC-01', ipAddress: '192.168.0.102', windowsVersion: 'Windows 11 Pro 24H2' },
    });
    assert.equal(hbAfterRevoke.status, 403);
  } finally {
    await ctx.cleanup();
  }
});

test('Compiled SMBM-Lab-Client.exe connects over HTTPS with SHA-256 cert pinning, enrolls, heartbeats, and disconnects', async () => {
  const exePath = CLIENT_EXE_PATH;
  assert.equal(fs.existsSync(exePath), true, 'SMBM-Lab-Client.exe must exist');

  const ctx = await createTempServer();
  try {
    const setup = await httpsRequest(`${ctx.baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { username: 'admin', fullName: 'Lab Admin', password: 'StrongAdminPassword123!' },
    });
    const adminToken = setup.json.token;

    // Installer status endpoint reports real executable
    const inst = await httpsRequest(`${ctx.baseUrl}/api/client-installer/status`);
    assert.equal(inst.status, 200);
    assert.equal(inst.json.available, true);
    assert.ok(inst.json.sizeBytes > 10000);

    // Issue code for actual EXE client
    const codeRes = await httpsRequest(`${ctx.baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: adminToken,
      body: { label: 'Compiled EXE Test', ttlMinutes: 15 },
    });
    const cfgPath = path.join(ctx.tmpDir, 'client-config.json');

    // Run real compiled EXE enrollment over HTTPS with pinned cert SHA-256
    await execFileAsync(exePath, [
      '--self-test-enroll',
      ctx.baseUrl,
      ctx.info.certFingerprintSha256,
      codeRes.json.oneTimeCode,
      'EXE-PILOT-PC',
      cfgPath,
    ]);
    assert.equal(fs.existsSync(cfgPath), true);
    // DPAPI config MUST NOT contain the raw enrollment code
    const cfgRaw = fs.readFileSync(cfgPath, 'utf8');
    assert.equal(cfgRaw.includes(codeRes.json.oneTimeCode), false);

    // Verify request landed in backend as pending
    const reqs = await httpsRequest(`${ctx.baseUrl}/api/enrollment/requests`, { token: adminToken });
    const req = reqs.json.requests.find((r) => r.hostname === 'EXE-PILOT-PC');
    assert.ok(req);
    assert.equal(req.status, 'pending');

    // Approve request
    const approve = await httpsRequest(`${ctx.baseUrl}/api/enrollment/requests/${req.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { groupId: 'Enrolled Lab' },
    });
    assert.equal(approve.status, 200);

    // Run real compiled EXE heartbeat over HTTPS
    await execFileAsync(exePath, ['--self-test-heartbeat', cfgPath]);
    const listOnline = await httpsRequest(`${ctx.baseUrl}/api/computers`, { token: adminToken });
    const exePc = listOnline.json.computers.find((c) => c.hostname === 'EXE-PILOT-PC');
    assert.equal(exePc.onlineStatus, 'online');
    assert.ok(exePc.windowsVersion);

    // Run real compiled EXE graceful disconnect over HTTPS
    await execFileAsync(exePath, ['--self-test-disconnect', cfgPath]);
    const listOffline = await httpsRequest(`${ctx.baseUrl}/api/computers`, { token: adminToken });
    assert.equal(listOffline.json.computers.find((c) => c.hostname === 'EXE-PILOT-PC').onlineStatus, 'offline');
  } finally {
    await ctx.cleanup();
  }
});
