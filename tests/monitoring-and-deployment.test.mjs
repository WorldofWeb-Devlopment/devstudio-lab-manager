import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { createEnrollmentServer } from '../backend/src/server.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(TEST_DIR, '..');
const DIST_DIR = path.join(ROOT_DIR, 'admin-dashboard', 'dist');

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
          const buf = Buffer.concat(chunks);
          const ct = String(res.headers['content-type'] || '');
          let json = null;
          if (ct.includes('application/json')) {
            try {
              json = JSON.parse(buf.toString('utf8'));
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// Minimal valid JPEG SOI + EOI frame bytes (starts with FF D8)
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

// Minimal valid Windows PE MZ header payload for .exe upload test
const VALID_PE_STUB = Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(128, 0x90)]);

test('v1.2.0 School Logo, Screen Monitoring, and 3rd-Party Software Deployment', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-v120-iso-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'smbm-v120.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
    backupDir: path.join(tmpDir, 'backups'),
    updatesDir: path.join(tmpDir, 'updates'),
    softwareRepoDir: path.join(tmpDir, 'software-repo'),
    staticDistDir: DIST_DIR,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Version check + School Logo served cleanly over HTTPS
    const health = await httpsReq(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.json.version, '1.4.0');

    const logoResp = await httpsReq(`${baseUrl}/school-logo.png`);
    assert.equal(logoResp.status, 200);
    assert.match(String(logoResp.headers['content-type']), /image\/png/i);
    assert.ok(logoResp.buf.length > 10000, 'Expected full school logo PNG');
    assert.deepEqual(logoResp.buf.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    // 2. Super Admin setup
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Principal Super Admin',
        username: 'superv120',
        password: 'SuperPassword2026!',
        confirmPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    // 3. Create two Lab Admins: one WITHOUT screen monitoring, one WITH screen monitoring
    const labNoMon = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab Restricted',
        username: 'labnomon',
        password: 'LabPassword2026!',
        confirmPassword: 'LabPassword2026!',
        permissions: ['computers.view'],
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(labNoMon.status, 201);
    const labNoMonLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labnomon', password: 'LabPassword2026!' },
    });
    const labNoMonToken = labNoMonLogin.json.token;

    const labWithMon = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab Teacher Monitor',
        username: 'labmon',
        password: 'LabPassword2026!',
        confirmPassword: 'LabPassword2026!',
        permissions: ['computers.view', 'classroom.screen_monitoring'],
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(labWithMon.status, 201);
    const labWithMonLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labmon', password: 'LabPassword2026!' },
    });
    const labWithMonToken = labWithMonLogin.json.token;

    // 4. Enroll two simulated student Windows clients (one online, one offline)
    const code1 = await httpsReq(`${baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: superToken,
      body: { label: 'PC1', ttlMinutes: 30 },
    });
    const enr1 = await httpsReq(`${baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: {
        hostname: 'LAB-PC-01',
        ipAddress: '192.168.0.101',
        windowsVersion: 'Windows 11 Pro 24H2',
        clientVersion: '1.2.0',
        enrollmentCode: code1.json.oneTimeCode,
      },
    });
    assert.equal(enr1.status, 202);
    const devToken1 = enr1.json.deviceToken;
    const app1 = await httpsReq(`${baseUrl}/api/enrollment/requests/${enr1.json.requestId}/approve`, {
      method: 'POST',
      token: superToken,
      body: { groupId: 'Row A' },
    });
    assert.equal(app1.status, 200);
    const pc1Id = app1.json.computer.id;

    // Heartbeat PC-01 so it is online
    await httpsReq(`${baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: devToken1,
      body: { hostname: 'LAB-PC-01', ipAddress: '192.168.0.101', windowsVersion: 'Windows 11 Pro 24H2', clientVersion: '1.2.0' },
    });

    const code2 = await httpsReq(`${baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: superToken,
      body: { label: 'PC2', ttlMinutes: 30 },
    });
    const enr2 = await httpsReq(`${baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: {
        hostname: 'LAB-PC-02',
        ipAddress: '192.168.0.102',
        windowsVersion: 'Windows 11 Pro 24H2',
        clientVersion: '1.2.0',
        enrollmentCode: code2.json.oneTimeCode,
      },
    });
    const app2 = await httpsReq(`${baseUrl}/api/enrollment/requests/${enr2.json.requestId}/approve`, {
      method: 'POST',
      token: superToken,
      body: { groupId: 'Row A' },
    });
    assert.equal(app2.status, 200);
    const pc2Id = app2.json.computer.id;
    // Disconnect PC-02 so it is offline
    await httpsReq(`${baseUrl}/api/client/disconnect`, { method: 'POST', token: enr2.json.deviceToken, body: {} });

    // 5. Screen Monitoring RBAC & idle/grid/zoom lifecycle
    const deniedMon = await httpsReq(`${baseUrl}/api/monitoring/computers`, { token: labNoMonToken });
    assert.equal(deniedMon.status, 403, 'Unauthorized Lab Admin must get 403 on monitoring');

    // Initially idle before anyone opens grid
    const idleMode = await httpsReq(`${baseUrl}/api/client/screen/mode`, { token: devToken1 });
    assert.equal(idleMode.status, 200);
    assert.equal(idleMode.json.mode, 'idle');

    // Reject invalid non-JPEG payload
    const badFrame = await httpsReq(`${baseUrl}/api/client/screen/frame`, {
      method: 'POST',
      token: devToken1,
      body: { jpegBase64: Buffer.from('not-a-jpeg').toString('base64'), windowTitle: 'Test' },
    });
    assert.equal(badFrame.status, 400);

    // Authorized Lab Admin opens monitoring grid -> mode flips to grid
    const monList = await httpsReq(`${baseUrl}/api/monitoring/computers`, { token: labWithMonToken });
    assert.equal(monList.status, 200);
    assert.equal(monList.json.computers.length, 2);

    const gridMode = await httpsReq(`${baseUrl}/api/client/screen/mode`, { token: devToken1 });
    assert.equal(gridMode.json.mode, 'grid');

    // Student PC-01 sends valid JPEG frame + active window title
    const postFrame = await httpsReq(`${baseUrl}/api/client/screen/frame`, {
      method: 'POST',
      token: devToken1,
      body: {
        jpegBase64: VALID_JPEG.toString('base64'),
        windowTitle: 'Scratch 3 - Animation Project',
        width: 480,
        height: 270,
        mode: 'grid',
      },
    });
    assert.equal(postFrame.status, 200);

    // Super Admin zooms in on PC-01 -> returns JPEG + X-Window-Title + switches PC-01 to zoom + logs audit
    const zoomFrame = await httpsReq(`${baseUrl}/api/monitoring/computers/${pc1Id}/frame?zoom=1`, { token: superToken });
    assert.equal(zoomFrame.status, 200);
    assert.equal(zoomFrame.headers['content-type'], 'image/jpeg');
    assert.equal(decodeURIComponent(String(zoomFrame.headers['x-window-title'])), 'Scratch 3 - Animation Project');
    assert.deepEqual(zoomFrame.buf, VALID_JPEG);

    const zoomMode = await httpsReq(`${baseUrl}/api/client/screen/mode`, { token: devToken1 });
    assert.equal(zoomMode.json.mode, 'zoom');

    // Verify SCREEN_ZOOM_VIEWED audit log recorded
    const audits = await httpsReq(`${baseUrl}/api/admin/audit-logs`, { token: superToken });
    assert.equal(audits.status, 200);
    assert.ok(audits.json.logs.some((l) => l.action === 'SCREEN_ZOOM_VIEWED' && l.targetComputer === 'LAB-PC-01'));

    // 6. Software Deployment RBAC, validation, upload, SHA-256 download, deploy, report, delete
    const deniedDep = await httpsReq(`${baseUrl}/api/deployments/overview`, { token: labWithMonToken });
    assert.equal(deniedDep.status, 403, 'Lab Admin must never access Software Deployment');

    // Reject shell-injection silentArgs
    const badArgs = await httpsReq(`${baseUrl}/api/deployments/packages`, {
      method: 'POST',
      token: superToken,
      body: {
        name: 'BadApp',
        version: '1.0',
        fileName: 'BadApp.exe',
        silentArgs: '/S && whoami',
        packageBase64: VALID_PE_STUB.toString('base64'),
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(badArgs.status, 400);

    // Reject non-exe/msi extension
    const badExt = await httpsReq(`${baseUrl}/api/deployments/packages`, {
      method: 'POST',
      token: superToken,
      body: {
        name: 'Script',
        version: '1.0',
        fileName: 'evil.bat',
        silentArgs: '',
        packageBase64: VALID_PE_STUB.toString('base64'),
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(badExt.status, 400);

    // Upload valid PE .exe installer
    const expectedSha = crypto.createHash('sha256').update(VALID_PE_STUB).digest('hex').toUpperCase();
    const upload = await httpsReq(`${baseUrl}/api/deployments/packages`, {
      method: 'POST',
      token: superToken,
      body: {
        name: 'Scratch 3 Desktop',
        version: '3.29.1',
        fileName: 'Scratch3-Setup.exe',
        silentArgs: '/S',
        requiresReboot: false,
        notes: 'Approved CBSE lab app',
        packageBase64: VALID_PE_STUB.toString('base64'),
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(upload.status, 201);
    assert.equal(upload.json.package.sha256, expectedSha);
    const pkgId = upload.json.package.id;

    // Deploy to all enrolled PCs -> PC-01 pending, PC-02 offline_waiting
    const deploy = await httpsReq(`${baseUrl}/api/deployments/packages/${pkgId}/deploy`, {
      method: 'POST',
      token: superToken,
      body: { reauthPassword: 'SuperPassword2026!' },
    });
    assert.equal(deploy.status, 200);
    assert.equal(deploy.json.queuedCount, 2);
    assert.equal(deploy.json.offlineWaitingCount, 1);

    // Student PC-01 polls /next flat endpoint & downloads verified binary
    const nextDep = await httpsReq(`${baseUrl}/api/client/deployments/next`, { token: devToken1 });
    assert.equal(nextDep.status, 200);
    assert.equal(nextDep.json.hasDeployment, true);
    assert.equal(nextDep.json.packageId, pkgId);
    assert.equal(nextDep.json.sha256, expectedSha);

    const dl = await httpsReq(`${baseUrl}${nextDep.json.downloadPath}`, { token: devToken1 });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['x-checksum-sha256'], expectedSha);
    assert.deepEqual(dl.buf, VALID_PE_STUB);

    // Student PC-01 reports installed (exitCode 0)
    const rep = await httpsReq(`${baseUrl}/api/client/deployments/${pkgId}/report`, {
      method: 'POST',
      token: devToken1,
      body: { status: 'installed', progressPercent: 100, exitCode: 0, message: 'Installed successfully.' },
    });
    assert.equal(rep.status, 200);

    // Overview reflects 1 installed + 1 offline waiting
    const ov = await httpsReq(`${baseUrl}/api/deployments/overview`, { token: superToken });
    assert.equal(ov.status, 200);
    const pkgRow = ov.json.packages.find((p) => p.id === pkgId);
    assert.equal(pkgRow.counts.installed, 1);
    assert.equal(pkgRow.counts.offlineWaiting, 1);

    // Delete package cleanly
    const del = await httpsReq(`${baseUrl}/api/deployments/packages/${pkgId}`, {
      method: 'DELETE',
      token: superToken,
      body: { reauthPassword: 'SuperPassword2026!' },
    });
    assert.equal(del.status, 200);

    const ovAfter = await httpsReq(`${baseUrl}/api/deployments/overview`, { token: superToken });
    assert.equal(ovAfter.json.packages.length, 0);

    // Verify pc2Id was still tracked cleanly before deletion
    assert.ok(pc2Id);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
