import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { createEnrollmentServer } from '../backend/src/server.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const DASH_SRC = path.resolve(TEST_DIR, '../admin-dashboard/src');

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

test('Static UI guarantees: Lab Admin sees only Computers & Students, no Demo Mode or technical cards, direct URLs blocked', () => {
  const shell = fs.readFileSync(path.join(DASH_SRC, 'components/layout/AppShell.tsx'), 'utf8');
  assert.match(shell, /const LAB_ADMIN_NAV_ITEMS: NavItem\[\] = \[\s*\{ to: '\/computers'.*\},\s*\{ to: '\/students'.*\},\s*\];/);
  assert.equal(shell.includes("const labAllowedPaths = ['/computers', '/students'];"), true);
  assert.equal(shell.includes('<Navigate to="/computers" replace />'), true);
  assert.equal(shell.includes('{!isLabAdmin && ('), true);
  assert.equal(shell.includes('!sidebarCollapsed && !isLabAdmin &&'), true);
  // Profile + logout remain visible
  assert.equal(shell.includes('onClick={() => void logoutAdmin()}'), true);

  const computers = fs.readFileSync(path.join(DASH_SRC, 'pages/ComputersPage.tsx'), 'utf8');
  assert.equal(computers.includes('canAdd'), true);
  assert.equal(computers.includes('canBulk'), true);
  assert.equal(computers.includes('canRevoke'), true);
  assert.equal(computers.includes('canRemove'), true);
  assert.equal(computers.includes('{isSuper && (\n        <Card className="p-4 flex flex-col lg:flex-row'), true);

  const students = fs.readFileSync(path.join(DASH_SRC, 'components/students/LiveStudentsView.tsx'), 'utf8');
  assert.equal(students.includes('canCreate'), true);
  assert.equal(students.includes('canReset'), true);
  assert.equal(students.includes('canDisable'), true);
  assert.equal(students.includes('canAssign'), true);
});

test('Independent role verification: Super Admin full access vs simplified Lab Admin strict API isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-roles-iso-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'roles.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Super Admin setup & full verification
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'School Super Admin',
        username: 'superowner',
        password: 'SuperPassword2026!',
        confirmPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    const superOverview = await httpsReq(`${baseUrl}/api/live/overview`, { token: superToken });
    assert.equal(superOverview.status, 200);
    assert.ok(superOverview.json.server?.serverUrl, 'Super Admin receives server configuration');
    assert.ok(superOverview.json.clientInstaller, 'Super Admin receives client installer metadata');

    for (const ep of ['/api/settings', '/api/history', '/api/rbac/catalog', '/api/admin/users', '/api/admin/audit-logs', '/api/migration/status']) {
      const r = await httpsReq(`${baseUrl}${ep}`, { token: superToken });
      assert.equal(r.status, 200, `Super Admin must access ${ep}, got ${r.status}`);
    }

    // Add a computer so view-only Lab Admin sees real data
    const pc = await httpsReq(`${baseUrl}/api/computers/manual`, {
      method: 'POST',
      token: superToken,
      body: { hostname: 'LAB-VIEW-01', ipAddress: '192.168.0.120', groupId: 'Row A' },
    });
    assert.equal(pc.status, 201);

    // 2. Create Lab Admin with ONLY computers.view (no history, no settings, no add/remove/revoke/bulk)
    const createLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Simple Lab Admin',
        username: 'labview',
        password: 'LabViewPassword2026!',
        confirmPassword: 'LabViewPassword2026!',
        permissions: ['computers.view'],
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(createLab.status, 201);

    const labLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labview', password: 'LabViewPassword2026!' },
    });
    assert.equal(labLogin.status, 200);
    assert.equal(labLogin.json.user.role, 'LAB_ADMIN');
    const labToken = labLogin.json.token;

    // Lab Admin CAN view computers and overview WITHOUT technical server config details
    const labOverview = await httpsReq(`${baseUrl}/api/live/overview`, { token: labToken });
    assert.equal(labOverview.status, 200);
    assert.equal(labOverview.json.server, null, 'Server config MUST be hidden from Lab Admin');
    assert.equal(labOverview.json.clientInstaller, null, 'Client installer hash MUST be hidden from Lab Admin');
    assert.equal(labOverview.json.counts.totalComputers, 1);

    const labPcs = await httpsReq(`${baseUrl}/api/computers`, { token: labToken });
    assert.equal(labPcs.status, 200);
    assert.equal(labPcs.json.computers.length, 1);

    // Lab Admin CANNOT access ANY hidden or unauthorized API endpoint (even direct calls)
    for (const [method, ep, body] of [
      ['GET', '/api/settings', undefined],
      ['PATCH', '/api/settings', { heartbeatIntervalSeconds: 20 }],
      ['GET', '/api/history', undefined],
      ['DELETE', '/api/history/usage', { confirmDelete: true }],
      ['GET', '/api/rbac/catalog', undefined],
      ['GET', '/api/admin/users', undefined],
      ['GET', '/api/admin/sessions', undefined],
      ['GET', '/api/admin/audit-logs', undefined],
      ['GET', '/api/migration/status', undefined],
      ['GET', '/api/enrollment/codes', undefined],
      ['POST', '/api/enrollment/codes', { label: 'Bad', ttlMinutes: 30 }],
      ['GET', '/api/enrollment/batches', undefined],
      ['POST', '/api/enrollment/batches', { label: 'Bad', maxComputers: 5, ttlMinutes: 60 }],
      ['POST', '/api/computers/manual', { hostname: 'NO', ipAddress: '192.168.0.199', groupId: 'A' }],
      ['POST', `/api/computers/${pc.json.computer.id}/revoke`, undefined],
      ['DELETE', `/api/computers/${pc.json.computer.id}`, undefined],
      ['GET', '/api/students', undefined],
    ]) {
      const r = await httpsReq(`${baseUrl}${ep}`, { method, token: labToken, body });
      assert.equal(r.status, 403, `Expected 403 for LAB_ADMIN ${method} ${ep}, got ${r.status}`);
    }

    // 3. Even if a Lab Admin receives default Lab Admin permissions, history & reports remain excluded by default
    const defaultLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Default Lab Admin',
        username: 'labdefault',
        password: 'LabDefaultPass2026!',
        confirmPassword: 'LabDefaultPass2026!',
        reauthPassword: 'SuperPassword2026!',
      },
    });
    assert.equal(defaultLab.status, 201);
    assert.equal(defaultLab.json.user.permissions.includes('reports.view_history'), false);
    assert.equal(defaultLab.json.user.permissions.includes('reports.export'), false);
    assert.equal(defaultLab.json.user.permissions.includes('computers.remove'), false);
    assert.equal(defaultLab.json.user.permissions.includes('computers.bulk_enroll'), false);
    assert.equal(defaultLab.json.user.permissions.includes('computers.revoke'), false);
  } finally {
    await srv.stop();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore
    }
  }
});
