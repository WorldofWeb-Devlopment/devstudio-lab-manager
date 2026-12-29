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
import { sha256Hex } from '../backend/src/security.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '..');
const OUTPUT_DIR = path.join(ROOT, 'installers', 'output');
const UPDATER_EXE = path.join(OUTPUT_DIR, 'SMBM-Lab-Updater.exe');
const SETUP_EXE = path.join(OUTPUT_DIR, 'SMBM-Lab-Setup.exe');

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
          const text = buf.toString('utf8');
          let json = {};
          try {
            if (text && String(res.headers['content-type'] || '').includes('application/json')) {
              json = JSON.parse(text);
            }
          } catch { /* ignore */ }
          resolve({ status: res.statusCode, headers: res.headers, json, buf, text });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function runUpdater(args) {
  try {
    const stdout = execFileSync(UPDATER_EXE, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, stdout: stdout.trim(), stderr: '' };
  } catch (err) {
    return {
      code: err.status ?? 1,
      stdout: String(err.stdout ?? '').trim(),
      stderr: String(err.stderr ?? '').trim(),
    };
  }
}

test('Compiled SMBM-Lab-Updater.exe v1.1.0 performs genuine cross-platform Ed25519 + SHA-256 + downgrade verification & safe rollback', () => {
  assert.ok(fs.existsSync(UPDATER_EXE), 'SMBM-Lab-Updater.exe must exist');
  assert.ok(fs.existsSync(SETUP_EXE), 'SMBM-Lab-Setup.exe must exist');

  const self = runUpdater(['--self-test']);
  assert.equal(self.code, 0);
  assert.match(self.stdout, /v1\.1\.0/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-updater-cs-'));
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

    const installerBuf = fs.readFileSync(SETUP_EXE);
    const sha256 = crypto.createHash('sha256').update(installerBuf).digest('hex').toUpperCase();
    const manifest = {
      component: 'student_client',
      version: '1.1.0',
      fileName: 'SMBM-Lab-Setup.exe',
      sizeBytes: installerBuf.length,
      sha256,
      minRequiredVersion: '1.0.0',
      publisherId: 'smbm-official',
      releaseNotes: 'Auto-updater v1.1.0',
      publishedAtIso: '2026-12-28T12:00:00.000Z',
    };
    const sigB64 = crypto.sign(null, buildCanonicalManifestBytes(manifest), trusted.privateKey).toString('base64');
    const manifestPath = path.join(tmpDir, 'valid.smbmupd.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ manifest, signatureBase64: sigB64 }), 'utf8');

    // 1. Valid Node.js Ed25519 signature verifies inside C# SMBM-Lab-Updater.exe!
    const ok = runUpdater([
      '--verify-manifest',
      '--manifest', manifestPath,
      '--installer', SETUP_EXE,
      '--trusted-keys', trustedKeysPath,
      '--current-version', '1.0.0',
    ]);
    assert.equal(ok.code, 0, `Expected valid signature to pass in C#: ${ok.stderr}`);
    assert.match(ok.stdout, /VERIFIED v1\.1\.0/);

    // 2. Forged signature (rogue key) MUST be rejected!
    const rogueSig = crypto.sign(null, buildCanonicalManifestBytes(manifest), rogue.privateKey).toString('base64');
    const forgedPath = path.join(tmpDir, 'forged.smbmupd.json');
    fs.writeFileSync(forgedPath, JSON.stringify({ manifest, signatureBase64: rogueSig }), 'utf8');
    const badSig = runUpdater([
      '--verify-manifest',
      '--manifest', forgedPath,
      '--installer', SETUP_EXE,
      '--trusted-keys', trustedKeysPath,
      '--current-version', '1.0.0',
    ]);
    assert.equal(badSig.code, 2);
    assert.match(badSig.stderr, /signature/i);

    // 3. Corrupted / modified installer bytes MUST be rejected!
    const corruptExe = path.join(tmpDir, 'corrupt.exe');
    const flipped = Buffer.from(installerBuf);
    flipped[512] ^= 0xaa;
    fs.writeFileSync(corruptExe, flipped);
    const badHash = runUpdater([
      '--verify-manifest',
      '--manifest', manifestPath,
      '--installer', corruptExe,
      '--trusted-keys', trustedKeysPath,
      '--current-version', '1.0.0',
    ]);
    assert.equal(badHash.code, 2);
    assert.match(badHash.stderr, /checksum|sha-256/i);

    // 4. Version downgrade (1.2.0 -> 1.1.0) MUST be rejected!
    const downRes = runUpdater([
      '--verify-manifest',
      '--manifest', manifestPath,
      '--installer', SETUP_EXE,
      '--trusted-keys', trustedKeysPath,
      '--current-version', '1.2.0',
    ]);
    assert.equal(downRes.code, 2);
    assert.match(downRes.stderr, /downgrade/i);

    // 5. Rollback restores previous working binary cleanly without touching config
    const bkDir = path.join(tmpDir, 'bk');
    const instDir = path.join(tmpDir, 'inst');
    fs.mkdirSync(bkDir, { recursive: true });
    fs.mkdirSync(instDir, { recursive: true });
    fs.writeFileSync(path.join(bkDir, 'SMBM-Lab-Service.exe'), 'OLD_WORKING_V1');
    fs.writeFileSync(path.join(instDir, 'SMBM-Lab-Service.exe'), 'BROKEN_V1_1');
    fs.writeFileSync(path.join(instDir, 'device-config.json'), '{"status":"approved"}');
    const rb = runUpdater(['--rollback', '--backup-dir', bkDir, '--install-dir', instDir, '--skip-service']);
    assert.equal(rb.code, 0);
    assert.equal(fs.readFileSync(path.join(instDir, 'SMBM-Lab-Service.exe'), 'utf8'), 'OLD_WORKING_V1');
    assert.equal(fs.readFileSync(path.join(instDir, 'device-config.json'), 'utf8'), '{"status":"approved"}');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('36 simulated student clients: rollout, interrupted downloads, auto-rollback, retry failed, offline recovery, and zero enrollment/student data loss', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-36-upd-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'upd36.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
    backupDir: path.join(tmpDir, 'backups'),
    updatesDir: path.join(tmpDir, 'updates'),
    persistEnv: false,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Super Admin 36',
        username: 'super36upd',
        password: 'Super36UpdPassword!',
        confirmPassword: 'Super36UpdPassword!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    // Seed trusted Ed25519 publisher
    const pair = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    assert.equal(
      (await httpsReq(`${baseUrl}/api/updates/publishers`, {
        method: 'POST',
        token: superToken,
        body: {
          publisherId: 'smbm-official',
          displayName: 'SMBM Official',
          publicKeyPem: pair.publicKey,
          reauthPassword: 'Super36UpdPassword!',
        },
      })).status,
      201,
    );

    // Import signed v1.1.0 Student Client installer
    const setupBuf = fs.readFileSync(SETUP_EXE);
    const manifest = {
      component: 'student_client',
      version: '1.1.0',
      fileName: 'SMBM-Lab-Setup.exe',
      sizeBytes: setupBuf.length,
      sha256: crypto.createHash('sha256').update(setupBuf).digest('hex').toUpperCase(),
      minRequiredVersion: '1.0.0',
      publisherId: 'smbm-official',
      releaseNotes: '36-PC pilot auto-updater release',
      publishedAtIso: new Date().toISOString(),
    };
    const sigB64 = crypto.sign(null, buildCanonicalManifestBytes(manifest), pair.privateKey).toString('base64');
    const imp = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        manifest,
        signatureBase64: sigB64,
        packageBase64: setupBuf.toString('base64'),
        reauthPassword: 'Super36UpdPassword!',
      },
    });
    assert.equal(imp.status, 201);
    const pkgId = imp.json.package.id;

    // Seed 36 enrolled student PCs (28 online, 8 offline) + 36 student accounts
    const db = srv.store.raw;
    const nowIso = new Date().toISOString();
    const clients = [];
    for (let i = 1; i <= 36; i++) {
      const id = `pc-${String(i).padStart(2, '0')}`;
      const host = `LAB-PC-${String(i).padStart(2, '0')}`;
      const rawTok = `tok-${id}-${crypto.randomBytes(6).toString('hex')}`;
      const online = i <= 28 ? 'online' : 'offline';
      db.prepare(
        `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, device_uuid, device_token_hash, client_version, online_status, created_at, updated_at)
         VALUES (?, ?, ?, 'Lab 1', 'windows_client', 'enrolled', ?, ?, '1.0.0', ?, ?, ?)`,
      ).run(id, host, `192.168.0.${100 + i}`, crypto.randomUUID(), sha256Hex(rawTok), online, nowIso, nowIso);
      db.prepare(
        `INSERT INTO student_accounts (id, admission_number, student_name, class_name, section, username, assigned_computer_id, profile_path, created_at, updated_at)
         VALUES (?, ?, ?, '7', 'A', ?, ?, ?, ?, ?)`,
      ).run(`stu-${i}`, `ADM-36-${i}`, `Student ${i}`, `stu${i}`, id, `C:\\Users\\stu${i}`, nowIso, nowIso);
      clients.push({ id, host, rawTok, online });
    }

    // Distribute Update All 36 PCs
    const dist = await httpsReq(`${baseUrl}/api/updates/packages/${pkgId}/distribute-clients`, {
      method: 'POST',
      token: superToken,
      body: { reauthPassword: 'Super36UpdPassword!' },
    });
    assert.equal(dist.status, 200);
    assert.equal(dist.json.stagedCount, 36);
    assert.equal(dist.json.offlineWaitingCount, 8);

    // 20 online PCs succeed, 4 fail (interrupted download), 4 roll back (failed health check)
    for (let i = 0; i < 20; i++) {
      const c = clients[i];
      await httpsReq(`${baseUrl}/api/client/updates/report`, { method: 'POST', token: c.rawTok, body: { packageId: pkgId, targetVersion: '1.1.0', installedVersion: '1.0.0', status: 'downloading', downloadProgress: 50, installProgress: 0 } });
      await httpsReq(`${baseUrl}/api/client/updates/report`, { method: 'POST', token: c.rawTok, body: { packageId: pkgId, targetVersion: '1.1.0', installedVersion: '1.1.0', status: 'updated', downloadProgress: 100, installProgress: 100, rollbackStatus: 'not_needed' } });
    }
    for (let i = 20; i < 24; i++) {
      await httpsReq(`${baseUrl}/api/client/updates/report`, { method: 'POST', token: clients[i].rawTok, body: { packageId: pkgId, targetVersion: '1.1.0', installedVersion: '1.0.0', status: 'failed', downloadProgress: 42, installProgress: 0, errorMessage: 'Download interrupted over LAN.' } });
    }
    for (let i = 24; i < 28; i++) {
      await httpsReq(`${baseUrl}/api/client/updates/report`, { method: 'POST', token: clients[i].rawTok, body: { packageId: pkgId, targetVersion: '1.1.0', installedVersion: '1.0.0', status: 'rolled_back', downloadProgress: 100, installProgress: 0, rollbackStatus: 'restored', errorMessage: 'Post-upgrade health check failed; auto-rolled back.' } });
    }

    // Check dashboard summary counts before retry
    let ov = await httpsReq(`${baseUrl}/api/updates/overview`, { token: superToken });
    assert.equal(ov.json.summary.totalEnrolled, 36);
    assert.equal(ov.json.summary.updatedSuccessfully, 20);
    assert.equal(ov.json.summary.failed, 4);
    assert.equal(ov.json.summary.rolledBack, 4);
    assert.equal(ov.json.summary.offlineWaiting, 8);

    // Retry Failed Updates re-queues all 8 failed/rolled-back PCs
    const retry = await httpsReq(`${baseUrl}/api/updates/packages/${pkgId}/retry-failed`, {
      method: 'POST',
      token: superToken,
      body: { reauthPassword: 'Super36UpdPassword!' },
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.json.retriedCount, 8);

    // All 8 offline PCs come back online, fetch latest update over LAN, and complete
    for (let i = 28; i < 36; i++) {
      db.prepare(`UPDATE computers SET online_status = 'online' WHERE id = ?`).run(clients[i].id);
      const lat = await httpsReq(`${baseUrl}/api/client/updates/latest`, { token: clients[i].rawTok });
      assert.equal(lat.json.updateAvailable, true);
      await httpsReq(`${baseUrl}/api/client/updates/report`, { method: 'POST', token: clients[i].rawTok, body: { packageId: pkgId, targetVersion: '1.1.0', installedVersion: '1.1.0', status: 'updated', downloadProgress: 100, installProgress: 100 } });
    }

    // Verify all 36 enrollments & 36 student accounts remain 100% intact!
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM computers').get().c, 36);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM student_accounts').get().c, 36);
    ov = await httpsReq(`${baseUrl}/api/updates/overview`, { token: superToken });
    assert.equal(ov.json.summary.updatedSuccessfully, 28);
    assert.equal(ov.json.summary.failed, 0);
    assert.equal(ov.json.summary.rolledBack, 0);
    assert.equal(ov.json.summary.offlineWaiting, 0);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
