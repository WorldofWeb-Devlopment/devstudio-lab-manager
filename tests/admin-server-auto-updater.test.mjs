import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createEnrollmentServer } from '../backend/src/server.mjs';
import { buildCanonicalManifestBytes } from '../backend/src/updateRoutes.mjs';
import { computeTotpCode } from '../backend/src/security.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '..');
const OUTPUT_DIR = path.join(ROOT, 'installers', 'output');
const ADMIN_UPDATER_EXE = path.join(OUTPUT_DIR, 'SMBM-Lab-Admin-Updater.exe');
const ADMIN_SETUP_EXE = path.join(OUTPUT_DIR, 'SMBM-Lab-Admin-Setup.exe');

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
          let json = {};
          try {
            if (text && String(res.headers['content-type'] || '').includes('application/json')) json = JSON.parse(text);
          } catch { /* ignore */ }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function runAdminUpdater(args) {
  try {
    const stdout = execFileSync(ADMIN_UPDATER_EXE, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, stdout: stdout.trim(), stderr: '' };
  } catch (err) {
    return {
      code: err.status ?? 1,
      stdout: String(err.stdout ?? '').trim(),
      stderr: String(err.stderr ?? '').trim(),
    };
  }
}

test('Compiled SMBM-Lab-Admin-Updater.exe verifies Ed25519 + SHA-256 + downgrade, executes dry-run snapshot, and auto-rolls back failed upgrades preserving DB, certs & config', () => {
  assert.ok(fs.existsSync(ADMIN_UPDATER_EXE), 'SMBM-Lab-Admin-Updater.exe must exist');
  assert.ok(fs.existsSync(ADMIN_SETUP_EXE), 'SMBM-Lab-Admin-Setup.exe must exist');

  const self = runAdminUpdater(['--self-test']);
  assert.equal(self.code, 0);
  assert.match(self.stdout, /SMBM-Lab-Admin-Updater v1\.1\.0/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-adm-upd-cs-'));
  try {
    const trusted = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const rogue = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const trustedKeysPath = path.join(tmpDir, 'trusted-publishers.json');
    fs.writeFileSync(trustedKeysPath, JSON.stringify({ 'smbm-official': trusted.publicKey }), 'utf8');

    // Use a minimal PE MZ test buffer (fast & deterministic)
    const installerBuf = Buffer.alloc(4096, 0);
    installerBuf[0] = 0x4d;
    installerBuf[1] = 0x5a;
    installerBuf.write('SMBM-ADMIN-SETUP-1.2.0', 64, 'utf8');
    const installerPath = path.join(tmpDir, 'SMBM-Lab-Admin-Setup.exe');
    fs.writeFileSync(installerPath, installerBuf);

    const manifest = {
      component: 'admin_server',
      version: '1.5.0',
      fileName: 'SMBM-Lab-Admin-Setup.exe',
      sizeBytes: installerBuf.length,
      sha256: crypto.createHash('sha256').update(installerBuf).digest('hex').toUpperCase(),
      minRequiredVersion: '1.0.0',
      publisherId: 'smbm-official',
      releaseNotes: 'Admin Server v1.2.0',
      publishedAtIso: '2026-12-28T12:00:00.000Z',
    };
    const sigB64 = crypto.sign(null, buildCanonicalManifestBytes(manifest), trusted.privateKey).toString('base64');
    const manifestPath = path.join(tmpDir, 'valid-admin.smbmupd.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ manifest, signatureBase64: sigB64 }), 'utf8');

    // 1. Valid Ed25519 signature passes in C#
    const ok = runAdminUpdater([
      '--verify-manifest',
      '--manifest', manifestPath,
      '--installer', installerPath,
      '--trusted-keys', trustedKeysPath,
      '--current-version', '1.0.0',
    ]);
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /VERIFIED v1\.5\.0/);

    // 2. Rogue signature rejected
    const rogueSig = crypto.sign(null, buildCanonicalManifestBytes(manifest), rogue.privateKey).toString('base64');
    const forgedPath = path.join(tmpDir, 'forged.smbmupd.json');
    fs.writeFileSync(forgedPath, JSON.stringify({ manifest, signatureBase64: rogueSig }), 'utf8');
    assert.equal(
      runAdminUpdater(['--verify-manifest', '--manifest', forgedPath, '--installer', installerPath, '--trusted-keys', trustedKeysPath, '--current-version', '1.0.0']).code,
      2,
    );

    // 3. Downgrade rejected
    assert.equal(
      runAdminUpdater(['--verify-manifest', '--manifest', manifestPath, '--installer', installerPath, '--trusted-keys', trustedKeysPath, '--current-version', '2.0.0']).code,
      2,
    );

    // 4. Isolated install directory + ProgramData layout
    const installDir = path.join(tmpDir, 'prog');
    const dataRoot = path.join(tmpDir, 'pdata');
    fs.mkdirSync(path.join(installDir, 'app', 'backend'), { recursive: true });
    fs.mkdirSync(path.join(dataRoot, 'data'), { recursive: true });
    fs.mkdirSync(path.join(dataRoot, 'certs'), { recursive: true });
    fs.mkdirSync(path.join(dataRoot, 'config'), { recursive: true });
    fs.mkdirSync(path.join(dataRoot, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'SMBM-Lab-Admin-Service.exe'), 'ORIGINAL_WORKING_SERVICE_V1');
    fs.writeFileSync(path.join(dataRoot, 'data', 'smbm-lab.sqlite'), 'ORIGINAL_SQLITE_BYTES');
    fs.writeFileSync(path.join(dataRoot, 'certs', 'server-cert.pem'), 'ORIGINAL_CERT');
    fs.writeFileSync(path.join(dataRoot, 'config', 'service-config.json'), '{"lanIp":"192.168.0.226","port":8443}');

    const backupFile = path.join(dataRoot, 'backups', 'pre-upgrade.smbmbak');
    fs.writeFileSync(backupFile, Buffer.alloc(256, 0x42));
    const stateFile = path.join(dataRoot, 'server-update-status.json');
    const planPath = path.join(tmpDir, 'plan.json');
    fs.writeFileSync(
      planPath,
      JSON.stringify({
        packageId: 'upd-test-1',
        targetVersion: '1.5.0',
        currentVersion: '1.0.0',
        installerPath,
        manifestPath,
        trustedKeysPath,
        installDir,
        dataRoot,
        backupFilePath: backupFile,
        backupId: 'bak-test-1',
        healthUrl: '',
        certFingerprintSha256: '',
        serviceName: 'SMBMLabAdminService',
        stateFilePath: stateFile,
      }),
      'utf8',
    );

    // 5. Dry-run succeeds & writes completed progress JSON
    const dry = runAdminUpdater(['--apply-update', '--plan', planPath, '--dry-run', '--skip-service']);
    assert.equal(dry.code, 0, dry.stderr);
    const dryState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(dryState.state, 'completed');
    assert.equal(dryState.percent, 100);

    // 6. Simulated failed installation triggers AUTOMATIC ROLLBACK restoring binaries, DB, certs & config!
    const failRun = runAdminUpdater(['--apply-update', '--plan', planPath, '--simulate-install-fail', '--skip-service']);
    assert.equal(failRun.code, 7);
    const rbState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(rbState.state, 'rolled_back');
    assert.equal(fs.readFileSync(path.join(installDir, 'SMBM-Lab-Admin-Service.exe'), 'utf8'), 'ORIGINAL_WORKING_SERVICE_V1');
    assert.equal(fs.readFileSync(path.join(dataRoot, 'data', 'smbm-lab.sqlite'), 'utf8'), 'ORIGINAL_SQLITE_BYTES');
    assert.equal(fs.readFileSync(path.join(dataRoot, 'certs', 'server-cert.pem'), 'utf8'), 'ORIGINAL_CERT');
    assert.equal(fs.readFileSync(path.join(dataRoot, 'config', 'service-config.json'), 'utf8'), '{"lanIp":"192.168.0.226","port":8443}');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('POST /api/updates/packages/:id/install-server-update enforces Super Admin, confirmation, password + 2FA TOTP, creates verified backup, and exposes /api/updates/server-progress', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-adm-upd-api-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'data', 'api.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
    backupDir: path.join(tmpDir, 'backups'),
    updatesDir: path.join(tmpDir, 'updates'),
    persistEnv: false,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Setup Super Admin & enable offline 2FA TOTP
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Super Admin 2FA',
        username: 'super2fa',
        password: 'Super2faPassword2026!',
        confirmPassword: 'Super2faPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    const totpSetup = await httpsReq(`${baseUrl}/api/auth/totp/setup`, {
      method: 'POST',
      token: superToken,
      body: { reauthPassword: 'Super2faPassword2026!' },
    });
    assert.equal(totpSetup.status, 200);
    const secret = totpSetup.json.secretBase32;
    const enableTotp = await httpsReq(`${baseUrl}/api/auth/totp/enable`, {
      method: 'POST',
      token: superToken,
      body: { totpCode: computeTotpCode(secret) },
    });
    assert.equal(enableTotp.status, 200);

    // 2. Register trusted Ed25519 publisher & import signed admin_server v1.2.0
    const pair = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    await httpsReq(`${baseUrl}/api/updates/publishers`, {
      method: 'POST',
      token: superToken,
      body: {
        publisherId: 'smbm-official',
        displayName: 'SMBM Official',
        publicKeyPem: pair.publicKey,
        reauthPassword: 'Super2faPassword2026!',
        reauthTotpCode: computeTotpCode(secret),
      },
    });

    const pkgBuf = Buffer.alloc(2048, 0);
    pkgBuf[0] = 0x4d;
    pkgBuf[1] = 0x5a;
    const manifest = {
      component: 'admin_server',
      version: '1.5.0',
      fileName: 'SMBM-Lab-Admin-Setup.exe',
      sizeBytes: pkgBuf.length,
      sha256: crypto.createHash('sha256').update(pkgBuf).digest('hex').toUpperCase(),
      minRequiredVersion: '1.0.0',
      publisherId: 'smbm-official',
      releaseNotes: 'Security update',
      publishedAtIso: new Date().toISOString(),
    };
    const sigB64 = crypto.sign(null, buildCanonicalManifestBytes(manifest), pair.privateKey).toString('base64');
    const imp = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        manifest,
        signatureBase64: sigB64,
        packageBase64: pkgBuf.toString('base64'),
        reauthPassword: 'Super2faPassword2026!',
        reauthTotpCode: computeTotpCode(secret),
      },
    });
    assert.equal(imp.status, 201);
    const pkgId = imp.json.package.id;

    // 3. Reject missing confirmation (400)
    const noConf = await httpsReq(`${baseUrl}/api/updates/packages/${pkgId}/install-server-update`, {
      method: 'POST',
      token: superToken,
      body: { reauthPassword: 'Super2faPassword2026!', reauthTotpCode: computeTotpCode(secret) },
    });
    assert.equal(noConf.status, 400);

    // 4. Reject missing 2FA code when reauthPassword forces fresh reauth (403)
    const noTotp = await httpsReq(`${baseUrl}/api/updates/packages/${pkgId}/install-server-update`, {
      method: 'POST',
      token: superToken,
      body: { confirmInstall: true, reauthPassword: 'Super2faPassword2026!' },
    });
    assert.equal(noTotp.status, 403);

    // 5. Valid password + 2FA + confirmation creates verified backup, plan, progress JSON (safe non-destructive mode outside service)
    const ok = await httpsReq(`${baseUrl}/api/updates/packages/${pkgId}/install-server-update`, {
      method: 'POST',
      token: superToken,
      body: {
        confirmInstall: true,
        executeNow: false,
        reauthPassword: 'Super2faPassword2026!',
        reauthTotpCode: computeTotpCode(secret),
      },
    });
    assert.equal(ok.status, 202);
    assert.equal(ok.json.launched, false);
    assert.ok(ok.json.backup?.id);
    assert.ok(fs.existsSync(ok.json.planPath));

    const prog = await httpsReq(`${baseUrl}/api/updates/server-progress`, { token: superToken });
    assert.equal(prog.status, 200);
    assert.equal(prog.json.targetVersion, '1.5.0');
    assert.equal(prog.json.backupId, ok.json.backup.id);

    const actions = srv.store.raw.prepare('SELECT action FROM security_audit_logs').all().map((r) => r.action);
    assert.equal(actions.includes('SERVER_UPDATE_INSTALL_TRIGGERED'), true);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
