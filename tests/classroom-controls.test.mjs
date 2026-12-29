import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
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

test('v1.3.0 Classroom Controls: RBAC, Lock/Unlock, Power, Internet, USB, Apps, Websites, Protection & Audit Logs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-v130-iso-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'smbm-v130.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
    backupDir: path.join(tmpDir, 'backups'),
    updatesDir: path.join(tmpDir, 'updates'),
    softwareRepoDir: path.join(tmpDir, 'software-repo'),
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Health version === 1.3.0
    const health = await httpsReq(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.json.version, '1.4.1');

    // 2. Super Admin setup
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Principal Super Admin',
        username: 'superv130',
        password: 'SuperPassword2026!',
        confirmPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    // Confirm all 6 classroom permissions are marked implemented=true in RBAC catalog
    const catalog = await httpsReq(`${baseUrl}/api/rbac/catalog`, { token: superToken });
    assert.equal(catalog.status, 200);
    for (const k of [
      'classroom.screen_monitoring',
      'classroom.screen_lock',
      'classroom.power_control',
      'classroom.internet_restrict',
      'classroom.usb_restrict',
      'classroom.app_restrict',
      'classroom.website_restrict',
    ]) {
      const p = catalog.json.permissions.find((x) => x.key === k);
      assert.ok(p, `Missing permission ${k}`);
      assert.equal(p.implemented, true, `Permission ${k} must be implemented=true`);
    }

    // 3. Create restricted Lab Admin (only screen_lock, no power/internet/usb/apps/websites)
    const createLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lock Only Teacher',
        username: 'lablockonly',
        password: 'LabPassword2026!',
        confirmPassword: 'LabPassword2026!',
        permissions: ['computers.view', 'classroom.screen_lock'],
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(createLab.status, 201);
    const labLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'lablockonly', password: 'LabPassword2026!' },
    });
    const labToken = labLogin.json.token;

    // 4. Enroll one simulated student Windows client
    const code = await httpsReq(`${baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: superToken,
      body: { label: 'PC1', ttlMinutes: 30 },
    });
    const enr = await httpsReq(`${baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: {
        hostname: 'LAB-CTRL-01',
        ipAddress: '192.168.0.150',
        windowsVersion: 'Windows 10 Pro',
        clientVersion: '1.3.0',
        enrollmentCode: code.json.oneTimeCode,
      },
    });
    assert.equal(enr.status, 202);
    const devToken = enr.json.deviceToken;
    const approve = await httpsReq(`${baseUrl}/api/enrollment/requests/${enr.json.requestId}/approve`, {
      method: 'POST',
      token: superToken,
      body: { groupId: 'Row A' },
    });
    assert.equal(approve.status, 200);
    const pcId = approve.json.computer.id;

    // 5. RBAC checks for lock-only Lab Admin
    const labOverview = await httpsReq(`${baseUrl}/api/classroom/overview`, { token: labToken });
    assert.equal(labOverview.status, 200);

    const labLockOk = await httpsReq(`${baseUrl}/api/classroom/lock`, {
      method: 'POST',
      token: labToken,
      body: { computerIds: [pcId], locked: true, message: 'Look at projector' },
    });
    assert.equal(labLockOk.status, 200);

    for (const [ep, payload] of [
      ['/api/classroom/power', { computerIds: [pcId], action: 'restart', confirmAction: true }],
      ['/api/classroom/internet', { computerIds: [pcId], blocked: true }],
      ['/api/classroom/usb', { computerIds: [pcId], blocked: true }],
      ['/api/classroom/apps', { computerIds: [pcId], blockedApps: ['discord.exe'] }],
      ['/api/classroom/websites', { computerIds: [pcId], blockedWebsites: ['youtube.com'] }],
    ]) {
      const denied = await httpsReq(`${baseUrl}${ep}`, { method: 'POST', token: labToken, body: payload });
      assert.equal(denied.status, 403, `Lock-only Lab Admin must get 403 on ${ep}`);
    }

    // 6. Super Admin applies Internet, USB, Apps, Websites & Power (with validation checks)
    assert.equal(
      (await httpsReq(`${baseUrl}/api/classroom/internet`, {
        method: 'POST',
        token: superToken,
        body: { computerIds: [pcId], blocked: true },
      })).status,
      200,
    );
    assert.equal(
      (await httpsReq(`${baseUrl}/api/classroom/usb`, {
        method: 'POST',
        token: superToken,
        body: { computerIds: [pcId], blocked: true },
      })).status,
      200,
    );

    // Protected executable must be refused
    const badApp = await httpsReq(`${baseUrl}/api/classroom/apps`, {
      method: 'POST',
      token: superToken,
      body: { computerIds: [pcId], blockedApps: ['explorer.exe'] },
    });
    assert.equal(badApp.status, 400);

    const goodApp = await httpsReq(`${baseUrl}/api/classroom/apps`, {
      method: 'POST',
      token: superToken,
      body: { computerIds: [pcId], blockedApps: ['robloxplayerbeta.exe', 'discord'] },
    });
    assert.equal(goodApp.status, 200);
    assert.deepEqual(goodApp.json.blockedApps, ['robloxplayerbeta.exe', 'discord.exe']);

    // Localhost / server IP must be refused in website restrictions
    const badSite = await httpsReq(`${baseUrl}/api/classroom/websites`, {
      method: 'POST',
      token: superToken,
      body: { computerIds: [pcId], blockedWebsites: ['localhost'] },
    });
    assert.equal(badSite.status, 400);

    const goodSite = await httpsReq(`${baseUrl}/api/classroom/websites`, {
      method: 'POST',
      token: superToken,
      body: { computerIds: [pcId], blockedWebsites: ['https://www.youtube.com/watch?v=123', 'instagram.com'] },
    });
    assert.equal(goodSite.status, 200);
    assert.deepEqual(goodSite.json.blockedWebsites, ['youtube.com', 'instagram.com']);

    // Safe Content Filter (18+ block + forced SafeSearch) RBAC & toggle
    const deniedSafe = await httpsReq(`${baseUrl}/api/classroom/safe-filter`, {
      method: 'POST',
      token: labToken,
      body: { computerIds: [pcId], enabled: true },
    });
    assert.equal(deniedSafe.status, 403);
    const okSafe = await httpsReq(`${baseUrl}/api/classroom/safe-filter`, {
      method: 'POST',
      token: superToken,
      body: { computerIds: [pcId], enabled: true },
    });
    assert.equal(okSafe.status, 200);

    // Power requires confirmAction
    const badPower = await httpsReq(`${baseUrl}/api/classroom/power`, {
      method: 'POST',
      token: superToken,
      body: { computerIds: [pcId], action: 'restart', confirmAction: false },
    });
    assert.equal(badPower.status, 400);

    const okPower = await httpsReq(`${baseUrl}/api/classroom/power`, {
      method: 'POST',
      token: superToken,
      body: { computerIds: [pcId], action: 'restart', reason: 'Class ended', confirmAction: true },
    });
    assert.equal(okPower.status, 200);

    // 7. Student PC polls /api/client/classroom/state -> receives flat JSON with all policies + single-use command
    const state = await httpsReq(`${baseUrl}/api/client/classroom/state`, { token: devToken });
    assert.equal(state.status, 200);
    assert.equal(state.json.screenLocked, 'true');
    assert.equal(state.json.lockMessage, 'Look at projector');
    assert.equal(state.json.internetBlocked, 'true');
    assert.equal(state.json.usbBlocked, 'true');
    assert.equal(state.json.blockedAppsCsv, 'robloxplayerbeta.exe,discord.exe');
    assert.equal(state.json.blockedWebsitesCsv, 'youtube.com,instagram.com');
    assert.equal(state.json.safeFilterEnabled, 'true');
    assert.equal(state.json.pendingCommandAction, 'restart');
    assert.ok(state.json.pendingCommandId);

    // Acknowledging marks synced=true and command executed
    const ack = await httpsReq(`${baseUrl}/api/client/classroom/ack`, {
      method: 'POST',
      token: devToken,
      body: {
        appliedVersion: Number(state.json.policyVersion),
        lockApplied: true,
        internetApplied: true,
        usbApplied: true,
        appsApplied: true,
        websitesApplied: true,
        commandId: state.json.pendingCommandId,
        commandSuccess: true,
        commandMessage: 'restart scheduled (30s warning shown to student).',
      },
    });
    assert.equal(ack.status, 200);

    const ovAfter = await httpsReq(`${baseUrl}/api/classroom/overview`, { token: superToken });
    assert.equal(ovAfter.json.computers[0].synced, true);
    assert.equal(ovAfter.json.recentCommands[0].status, 'executed');

    // Audit logs recorded all classroom control events
    const audits = await httpsReq(`${baseUrl}/api/admin/audit-logs`, { token: superToken });
    const actions = new Set(audits.json.logs.map((l) => l.action));
    for (const a of [
      'CLASSROOM_SCREEN_LOCK',
      'CLASSROOM_POWER_RESTART',
      'CLASSROOM_INTERNET_POLICY',
      'CLASSROOM_USB_POLICY',
      'CLASSROOM_APPS_POLICY',
      'CLASSROOM_WEBSITES_POLICY',
    ]) {
      assert.ok(actions.has(a), `Missing audit log ${a}`);
    }
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
