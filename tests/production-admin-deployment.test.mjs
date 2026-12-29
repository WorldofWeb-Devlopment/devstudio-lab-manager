import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEnrollmentServer } from '../backend/src/server.mjs';
import { decryptBackupEnvelope } from '../backend/src/security.mjs';
import { DatabaseSync } from 'node:sqlite';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '..');
const DIST_DIR = path.join(ROOT, 'admin-dashboard', 'dist');
const OUTPUT_DIR = path.join(ROOT, 'installers', 'output');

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
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json = {};
          try {
            if (text && String(res.headers['content-type'] || '').includes('application/json')) {
              json = JSON.parse(text);
            }
          } catch {
            json = {};
          }
          resolve({ status: res.statusCode, headers: res.headers, text, buf, json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Production HTTPS server serves React SPA, blocks traversal, exports public cert, authenticates admins, and runs scheduled encrypted backups', async () => {
  assert.ok(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'Production admin-dashboard/dist/index.html must exist');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-prod-deploy-'));
  const backupDir = path.join(tmpDir, 'backups');
  const certDir = path.join(tmpDir, 'certs');
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'prod.sqlite'),
    certDir,
    backupDir,
    staticDistDir: DIST_DIR,
    persistEnv: false,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Serves production index.html at / and React Router deep links
    const rootRes = await httpsReq(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.match(String(rootRes.headers['content-type']), /text\/html/);
    assert.equal(rootRes.headers['cache-control'], 'no-store');
    assert.ok(rootRes.text.includes('<!doctype html>') || rootRes.text.includes('<div id="root">'));

    const routeRes = await httpsReq(`${baseUrl}/admin-management`);
    assert.equal(routeRes.status, 200);
    assert.match(String(routeRes.headers['content-type']), /text\/html/);

    // 2. Serves hashed JS asset with immutable cache header
    const jsMatch = rootRes.text.match(/src="(\/assets\/[^"]+\.js)"/);
    assert.ok(jsMatch, 'index.html must reference built JS bundle under /assets/');
    const assetRes = await httpsReq(`${baseUrl}${jsMatch[1]}`);
    assert.equal(assetRes.status, 200);
    assert.match(String(assetRes.headers['content-type']), /javascript/);
    assert.match(String(assetRes.headers['cache-control']), /immutable/);

    // 3. Blocks path traversal strictly (never exposes backend source)
    const travRes = await httpsReq(`${baseUrl}/%2e%2e/%2e%2e/backend/src/server.mjs`);
    assert.equal(travRes.status, 200); // SPA fallback returns index.html, NOT server.mjs!
    assert.equal(travRes.text.includes('createEnrollmentServer'), false, 'Traversal must NEVER leak backend source');

    // 4. Exports public TLS cert without private key
    const certRes = await httpsReq(`${baseUrl}/api/client-installer/trust-cert`);
    assert.equal(certRes.status, 200);
    assert.ok(certRes.text.includes('BEGIN CERTIFICATE'));
    assert.equal(certRes.text.includes('PRIVATE KEY'), false, 'Public cert endpoint must NEVER leak private key');

    // 5. Same-origin authenticated Super Admin setup & API check
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Prod Super Admin',
        username: 'prodsuper',
        password: 'ProdSuperPassword2026!',
        confirmPassword: 'ProdSuperPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const cookieHeader = Array.isArray(setup.headers['set-cookie'])
      ? setup.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ')
      : '';
    assert.ok(cookieHeader.includes('smbm_session='), 'Must issue HttpOnly session cookie');
    assert.ok(cookieHeader.includes('smbm_csrf='), 'Must issue CSRF cookie');

    // 6. Scheduled encrypted backup creates verifiable .smbmbak using certs/.backup-key (NOT stored in SQLite)
    srv.store.setSetting('backupScheduleEnabled', true);
    srv.store.setSetting('backupScheduleFrequency', 'daily');
    const bkRes = srv.runScheduledBackupIfDue(true);
    assert.equal(bkRes.ran, true);
    assert.ok(bkRes.backup?.fileName.endsWith('.smbmbak'));

    const backupKeyPath = path.join(certDir, '.backup-key');
    assert.ok(fs.existsSync(backupKeyPath), 'Protected local .backup-key must exist outside SQLite');
    const backupKey = fs.readFileSync(backupKeyPath, 'utf8').trim();
    const rawEnvelope = JSON.parse(fs.readFileSync(path.join(backupDir, bkRes.backup.fileName), 'utf8'));
    const decrypted = decryptBackupEnvelope(rawEnvelope, backupKey);
    assert.equal(decrypted.counts.admins, 1);

    // Ensure key is NOT stored in SQLite settings
    const allSettings = JSON.stringify(srv.store.getAllSettings());
    assert.equal(allSettings.includes(backupKey), false, 'Backup encryption key must NEVER be stored in SQLite');

    // Audit log recorded scheduled backup
    const auditActions = srv.store.raw
      .prepare('SELECT action FROM security_audit_logs')
      .all()
      .map((r) => r.action);
    assert.equal(auditActions.includes('BACKUP_SCHEDULED_CREATED'), true);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Built SMBM-Lab-Admin-Service.exe launches backend cleanly in isolated console mode and installer artifacts exist', async () => {
  const svcExe = path.join(OUTPUT_DIR, 'SMBM-Lab-Admin-Service.exe');
  const setupExe = path.join(OUTPUT_DIR, 'SMBM-Lab-Admin-Setup.exe');
  assert.ok(fs.existsSync(svcExe), 'SMBM-Lab-Admin-Service.exe must exist');
  assert.ok(fs.existsSync(setupExe), 'SMBM-Lab-Admin-Setup.exe must exist');
  assert.ok(fs.statSync(setupExe).size > 10 * 1024 * 1024, 'Setup installer must bundle Node.js runtime (>10 MB)');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-svc-iso-'));
  const testPort = 18443 + Math.floor(Math.random() * 1000);
  const cfgPath = path.join(tmpDir, 'service-config.json');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      nodeExePath: process.execPath,
      backendScriptPath: path.join(ROOT, 'backend', 'src', 'server.mjs'),
      workingDir: path.join(ROOT, 'backend'),
      host: '127.0.0.1',
      lanIp: '127.0.0.1',
      port: testPort,
      publicServerUrl: `https://127.0.0.1:${testPort}`,
      dbPath: path.join(tmpDir, 'data', 'iso.sqlite'),
      certDir: path.join(tmpDir, 'certs'),
      backupDir: path.join(tmpDir, 'backups'),
      staticDistDir: DIST_DIR,
      clientExePath: path.join(OUTPUT_DIR, 'SMBM-Lab-Client.exe'),
      logDir: path.join(tmpDir, 'logs'),
    }),
    'utf8',
  );

  const proc = spawn(svcExe, ['--console', '--config', cfgPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  try {
    let healthOk = false;
    let spaOk = false;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        const h = await httpsReq(`https://127.0.0.1:${testPort}/api/health`);
        if (h.status === 200) {
          healthOk = true;
          const p = await httpsReq(`https://127.0.0.1:${testPort}/`);
          spaOk = p.status === 200 && p.text.includes('<!doctype html>');
          break;
        }
      } catch {
        // still booting
      }
    }
    assert.equal(healthOk, true, 'Supervised backend must respond on /api/health over HTTPS');
    assert.equal(spaOk, true, 'Supervised backend must serve production React dashboard at /');

    // Ask supervisor to stop cleanly via stdin ENTER
    proc.stdin.write('\n');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        proc.kill();
        resolve();
      }, 5000);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });

    const logFile = path.join(tmpDir, 'logs', 'admin-service.log');
    assert.ok(fs.existsSync(logFile), 'Supervisor must write rotating log file');
  } finally {
    try { proc.kill(); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Migration preserves DB & TLS cert fingerprint, scheduled backup recovers on replacement Admin PC with .backup-key, and production RBAC + Lab Admin IP restriction work over HTTPS', async () => {
  const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-mig-src-'));
  const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-mig-dst-'));
  const srcDbPath = path.join(srcRoot, 'database', 'smbm-lab.sqlite');
  const srcCertDir = path.join(srcRoot, 'backend', 'certs');
  const srcBackupDir = path.join(srcRoot, 'backups');
  fs.mkdirSync(path.dirname(srcDbPath), { recursive: true });

  const srcSrv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: srcDbPath,
    certDir: srcCertDir,
    backupDir: srcBackupDir,
    staticDistDir: DIST_DIR,
    persistEnv: false,
  });
  const srcInfo = await srcSrv.start();
  const srcUrl = `https://127.0.0.1:${srcInfo.port}`;
  let srcStopped = false;

  try {
    // 1. Seed source server with Super Admin, enrolled PC, Lab Admin w/ IP restriction
    const setup = await httpsReq(`${srcUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Original Super Admin',
        username: 'origsuper',
        password: 'OrigSuperPassword2026!',
        confirmPassword: 'OrigSuperPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;
    const origUuid = srcSrv.store.getServerIdentity().server_uuid;
    const origCertFp = srcInfo.certFingerprintSha256;

    const pcRes = await httpsReq(`${srcUrl}/api/computers/manual`, {
      method: 'POST',
      token: superToken,
      body: { hostname: 'ADMIN-PC-ALLOW', ipAddress: '127.0.0.1', groupId: 'Admin' },
    });
    assert.equal(pcRes.status, 201);

    const labRes = await httpsReq(`${srcUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Restricted Lab Admin',
        username: 'labipcheck',
        password: 'LabIpPassword2026!',
        confirmPassword: 'LabIpPassword2026!',
        permissions: ['computers.view'],
        assignedComputerName: 'OTHER-PC',
        assignedIpAddress: '192.168.0.219',
        restrictToAssignedComputer: true,
        reauthPassword: 'OrigSuperPassword2026!',
      },
    });
    assert.equal(labRes.status, 201);

    // 2. Create full DR scheduled encrypted backup using certs/.backup-key
    srcSrv.store.setSetting('backupScheduleEnabled', true);
    srcSrv.store.setSetting('backupScheduleFrequency', 'daily');
    srcSrv.store.setSetting('backupIncludePrivateKeys', true);
    const sched = srcSrv.runScheduledBackupIfDue(true);
    assert.equal(sched.ran, true);
    const bakFile = path.join(srcBackupDir, sched.backup.fileName);
    const bakKeyFile = path.join(srcCertDir, '.backup-key');
    assert.ok(fs.existsSync(bakFile));
    assert.ok(fs.existsSync(bakKeyFile));

    // Close source before simulating read-only copy migration
    await srcSrv.stop();
    srcStopped = true;

    // 3. Simulate installer migration copy into replacement Admin PC ProgramData layout
    const dstDbDir = path.join(dstRoot, 'data');
    const dstCertDir = path.join(dstRoot, 'certs');
    const dstBackupDir = path.join(dstRoot, 'backups');
    fs.mkdirSync(dstDbDir, { recursive: true });
    fs.mkdirSync(dstCertDir, { recursive: true });
    fs.mkdirSync(dstBackupDir, { recursive: true });

    fs.copyFileSync(srcDbPath, path.join(dstDbDir, 'smbm-lab.sqlite'));
    for (const f of fs.readdirSync(srcCertDir)) {
      fs.copyFileSync(path.join(srcCertDir, f), path.join(dstCertDir, f));
    }

    // Boot replacement server over HTTPS with migrated DB & certs
    const dstSrv = createEnrollmentServer({
      host: '127.0.0.1',
      port: 0,
      dbPath: path.join(dstDbDir, 'smbm-lab.sqlite'),
      certDir: dstCertDir,
      backupDir: dstBackupDir,
      staticDistDir: DIST_DIR,
      persistEnv: false,
    });
    const dstInfo = await dstSrv.start();
    const dstUrl = `https://127.0.0.1:${dstInfo.port}`;

    try {
      // Exact server UUID and TLS certificate SHA-256 fingerprint MUST be preserved!
      assert.equal(dstSrv.store.getServerIdentity().server_uuid, origUuid);
      assert.equal(dstInfo.certFingerprintSha256, origCertFp);

      // Browser cookie login works for Super Admin over same-origin HTTPS
      const login = await httpsReq(`${dstUrl}/api/auth/login`, {
        method: 'POST',
        body: { username: 'origsuper', password: 'OrigSuperPassword2026!' },
      });
      assert.equal(login.status, 200);
      const setCookies = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'] : [];
      const cookieHdr = setCookies.map((c) => c.split(';')[0]).join('; ');
      const csrfCookie = setCookies.find((c) => c.startsWith('smbm_csrf=')) || '';
      const csrfToken = decodeURIComponent((csrfCookie.split(';')[0] || '').split('=')[1] || '');
      assert.ok(cookieHdr.includes('smbm_session='));
      assert.ok(csrfToken.length >= 16);

      // Super Admin accesses Admin Management & Server Management via cookies
      const usersCheck = await httpsReq(`${dstUrl}/api/admin/users`, { headers: { Cookie: cookieHdr } });
      assert.equal(usersCheck.status, 200);
      const smCheck = await httpsReq(`${dstUrl}/api/server-management/overview`, { headers: { Cookie: cookieHdr } });
      assert.equal(smCheck.status, 200);

      // Lab Admin restricted to 192.168.0.219 MUST be blocked from 127.0.0.1 even with spoofed X-Forwarded-For
      const labBlocked = await httpsReq(`${dstUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'X-Forwarded-For': '192.168.0.219' },
        body: { username: 'labipcheck', password: 'LabIpPassword2026!' },
      });
      assert.equal(labBlocked.status, 403);

      // Super Admin reassigns Lab Admin to 127.0.0.1 using cookie + CSRF token
      const reassign = await httpsReq(`${dstUrl}/api/admin/users/${labRes.json.user.id}/assign-workstation`, {
        method: 'POST',
        headers: { Cookie: cookieHdr, 'X-CSRF-Token': csrfToken },
        body: {
          assignedComputerName: 'ADMIN-PC-ALLOW',
          assignedIpAddress: '127.0.0.1',
          restrictToAssignedComputer: true,
          reauthPassword: 'OrigSuperPassword2026!',
        },
      });
      assert.equal(reassign.status, 200);

      // Lab Admin now logs in from matching IP (127.0.0.1) via browser cookie, but STILL gets 403 on Super Admin pages!
      const labOk = await httpsReq(`${dstUrl}/api/auth/login`, {
        method: 'POST',
        body: { username: 'labipcheck', password: 'LabIpPassword2026!' },
      });
      assert.equal(labOk.status, 200);
      const labCookie = (Array.isArray(labOk.headers['set-cookie']) ? labOk.headers['set-cookie'] : [])
        .map((c) => c.split(';')[0])
        .join('; ');
      const labComputers = await httpsReq(`${dstUrl}/api/computers`, { headers: { Cookie: labCookie } });
      assert.equal(labComputers.status, 200);
      const labAdminUsers = await httpsReq(`${dstUrl}/api/admin/users`, { headers: { Cookie: labCookie } });
      assert.equal(labAdminUsers.status, 403);
      const labServerMgmt = await httpsReq(`${dstUrl}/api/server-management/overview`, { headers: { Cookie: labCookie } });
      assert.equal(labServerMgmt.status, 403);

      // 4. Scheduled backup recovery on replacement Admin PC with .backup-key (wrong key MUST fail!)
      const envJson = JSON.parse(fs.readFileSync(bakFile, 'utf8'));
      const goodKey = fs.readFileSync(bakKeyFile, 'utf8').trim();
      assert.throws(() => decryptBackupEnvelope(envJson, 'wrong-backup-passphrase-12345'));

      const recovered = decryptBackupEnvelope(envJson, goodKey);
      assert.equal(recovered.serverIdentity.serverUuid, origUuid);
      assert.equal(recovered.certs.includesPrivateKeys, true);
      assert.ok(recovered.certs.privateKeyPem && recovered.certs.privateKeyPem.includes('PRIVATE KEY'));

      const restoredDbPath = path.join(dstRoot, 'restored-check.sqlite');
      fs.writeFileSync(restoredDbPath, Buffer.from(recovered.sqliteBase64, 'base64'));
      const rdb = new DatabaseSync(restoredDbPath, { readOnly: true });
      try {
        assert.equal(rdb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.equal(rdb.prepare('SELECT COUNT(*) AS c FROM computers').get().c, 1);
        assert.equal(rdb.prepare('SELECT COUNT(*) AS c FROM admin_users').get().c, 2);
      } finally {
        rdb.close();
      }
    } finally {
      await dstSrv.stop();
    }
  } finally {
    if (!srcStopped) {
      try { await srcSrv.stop(); } catch { /* ignore */ }
    }
    fs.rmSync(srcRoot, { recursive: true, force: true });
    fs.rmSync(dstRoot, { recursive: true, force: true });
  }
});
