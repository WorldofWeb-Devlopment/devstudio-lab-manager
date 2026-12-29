import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { createEnrollmentServer } from '../backend/src/server.mjs';
import { buildCanonicalManifestBytes, compareSemver, isValidSemver } from '../backend/src/updateRoutes.mjs';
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

function makeFakePeInstaller(tag) {
  // Valid minimal MZ header prefix for isolated package verification tests
  const buf = Buffer.alloc(2048, 0);
  buf[0] = 0x4d; // 'M'
  buf[1] = 0x5a; // 'Z'
  buf.write(`SMBM-TEST-INSTALLER-${tag}`, 64, 'utf8');
  return buf;
}

function signPkg(buf, { component, version, fileName, publisherId, privateKey, minRequiredVersion = '1.0.0', releaseNotes = 'Release notes' }) {
  const manifest = {
    component,
    version,
    fileName,
    sizeBytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(),
    minRequiredVersion,
    publisherId,
    releaseNotes,
    publishedAtIso: new Date().toISOString(),
  };
  const signatureBase64 = crypto
    .sign(null, buildCanonicalManifestBytes(manifest), privateKey)
    .toString('base64');
  return { manifest, signatureBase64 };
}

test('Semver validation and comparison', () => {
  assert.equal(isValidSemver('1.0.0'), true);
  assert.equal(isValidSemver('2.4.1-beta.1'), true);
  assert.equal(isValidSemver('1.0'), false);
  assert.equal(isValidSemver('v1.0.0'), false);
  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
});

test('Software Updates: Super Admin only, Ed25519 signature & SHA-256 verification, rejects arbitrary/modified/untrusted/downgrade packages, offline LAN distribution, pre-upgrade backup & rollback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-updates-iso-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'upd.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
    backupDir: path.join(tmpDir, 'backups'),
    updatesDir: path.join(tmpDir, 'updates'),
    persistEnv: false,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Setup Primary Super Admin + Lab Admin
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Update Super Admin',
        username: 'superupd',
        password: 'SuperUpdPassword2026!',
        confirmPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    const createLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab Admin Blocked',
        username: 'labupd',
        password: 'LabUpdPassword2026!',
        confirmPassword: 'LabUpdPassword2026!',
        permissions: ['computers.view'],
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(createLab.status, 201);
    const labLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labupd', password: 'LabUpdPassword2026!' },
    });
    const labToken = labLogin.json.token;

    // Seed an enrolled student PC
    const rawDevToken = `dev-${crypto.randomBytes(12).toString('hex')}`;
    const nowIso = new Date().toISOString();
    srv.store.raw
      .prepare(
        `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, device_uuid, device_token_hash, client_version, online_status, created_at, updated_at)
         VALUES ('pc-stu-upd', 'LAB-PC-10', '192.168.0.110', 'Lab 1', 'windows_client', 'enrolled', ?, ?, '1.0.0', 'online', ?, ?)`,
      )
      .run(crypto.randomUUID(), sha256Hex(rawDevToken), nowIso, nowIso);

    // 2. Lab Admin MUST be denied on ALL /api/updates/* endpoints
    assert.equal((await httpsReq(`${baseUrl}/api/updates/overview`, { token: labToken })).status, 403);
    assert.equal(
      (await httpsReq(`${baseUrl}/api/updates/publishers`, { method: 'POST', token: labToken, body: {} })).status,
      403,
    );
    assert.equal(
      (await httpsReq(`${baseUrl}/api/updates/packages/import`, { method: 'POST', token: labToken, body: {} })).status,
      403,
    );

    // 3. Generate Ed25519 publisher keypair (private key NEVER uploaded!)
    const trustedPair = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const roguePair = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    // Reject uploading a private key as trusted publisher
    const privReject = await httpsReq(`${baseUrl}/api/updates/publishers`, {
      method: 'POST',
      token: superToken,
      body: {
        publisherId: 'smbm-official',
        displayName: 'Bad Private',
        publicKeyPem: trustedPair.privateKey,
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(privReject.status, 400);

    // Register trusted public key
    const addPub = await httpsReq(`${baseUrl}/api/updates/publishers`, {
      method: 'POST',
      token: superToken,
      body: {
        publisherId: 'smbm-official',
        displayName: 'SMBM Release Engineering',
        publicKeyPem: trustedPair.publicKey,
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(addPub.status, 201);

    // 4. Reject arbitrary executable upload without signed manifest
    const clientExe = makeFakePeInstaller('client-1.1.0');
    const unsignedRes = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        packageBase64: clientExe.toString('base64'),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(unsignedRes.status, 400);
    assert.equal(unsignedRes.json.code, 'UNSIGNED_PACKAGE_REJECTED');

    // 5. Reject untrusted publisher
    const untrustedSigned = signPkg(clientExe, {
      component: 'student_client',
      version: '1.1.0',
      fileName: 'SMBM-Lab-Setup.exe',
      publisherId: 'unknown-vendor',
      privateKey: roguePair.privateKey,
    });
    const untrustedRes = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        ...untrustedSigned,
        packageBase64: clientExe.toString('base64'),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(untrustedRes.status, 403);
    assert.equal(untrustedRes.json.code, 'UNTRUSTED_PUBLISHER');

    // 6. Reject wrong signature (signed with rogue key claiming to be smbm-official)
    const forgedSigned = signPkg(clientExe, {
      component: 'student_client',
      version: '1.1.0',
      fileName: 'SMBM-Lab-Setup.exe',
      publisherId: 'smbm-official',
      privateKey: roguePair.privateKey,
    });
    const forgedRes = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        ...forgedSigned,
        packageBase64: clientExe.toString('base64'),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(forgedRes.status, 403);
    assert.equal(forgedRes.json.code, 'INVALID_SIGNATURE');

    // 7. Reject tampered installer bytes (valid signature over original manifest, flipped byte in EXE)
    const validClientSigned = signPkg(clientExe, {
      component: 'student_client',
      version: '1.1.0',
      fileName: 'SMBM-Lab-Setup.exe',
      publisherId: 'smbm-official',
      privateKey: trustedPair.privateKey,
      releaseNotes: 'Adds auto server transition support.',
    });
    const tamperedExe = Buffer.from(clientExe);
    tamperedExe[100] ^= 0xff;
    const tamperedRes = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        ...validClientSigned,
        packageBase64: tamperedExe.toString('base64'),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(tamperedRes.status, 400);
    assert.equal(tamperedRes.json.code, 'CHECKSUM_MISMATCH');

    // 8. Reject version downgrade (0.9.0 < 1.0.0)
    const oldExe = makeFakePeInstaller('0.9.0');
    const downgradeSigned = signPkg(oldExe, {
      component: 'admin_server',
      version: '0.9.0',
      fileName: 'SMBM-Lab-Admin-Setup.exe',
      publisherId: 'smbm-official',
      privateKey: trustedPair.privateKey,
    });
    const downRes = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        ...downgradeSigned,
        packageBase64: oldExe.toString('base64'),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(downRes.status, 409);
    assert.equal(downRes.json.code, 'DOWNGRADE_REJECTED');

    // 9. Import valid signed Student Client v1.1.0 & distribute over offline LAN
    const importClient = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        ...validClientSigned,
        packageBase64: clientExe.toString('base64'),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(importClient.status, 201);
    const clientPkgId = importClient.json.package.id;

    const dist = await httpsReq(`${baseUrl}/api/updates/packages/${clientPkgId}/distribute-clients`, {
      method: 'POST',
      token: superToken,
      body: { reauthPassword: 'SuperUpdPassword2026!' },
    });
    assert.equal(dist.status, 200);
    assert.equal(dist.json.stagedCount, 1);

    // Enrolled student PC polls, downloads with checksum/signature headers, and reports updated!
    const latest = await httpsReq(`${baseUrl}/api/client/updates/latest`, { token: rawDevToken });
    assert.equal(latest.status, 200);
    assert.equal(latest.json.updateAvailable, true);
    assert.equal(latest.json.package.version, '1.1.0');

    const dl = await httpsReq(`${baseUrl}${latest.json.downloadPath}`, { token: rawDevToken });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['x-checksum-sha256'], validClientSigned.manifest.sha256);
    assert.equal(dl.headers['x-publisher-id'], 'smbm-official');
    assert.equal(dl.buf.equals(clientExe), true);

    const rep = await httpsReq(`${baseUrl}/api/client/updates/report`, {
      method: 'POST',
      token: rawDevToken,
      body: { status: 'updated', installedVersion: '1.1.0', packageId: clientPkgId },
    });
    assert.equal(rep.status, 200);

    // 10. Import valid signed Admin Server v1.2.0, schedule, backup+stage, and rollback
    const serverExe = makeFakePeInstaller('server-1.5.0');
    const serverSigned = signPkg(serverExe, {
      component: 'admin_server',
      version: '1.5.0',
      fileName: 'SMBM-Lab-Admin-Setup.exe',
      publisherId: 'smbm-official',
      privateKey: trustedPair.privateKey,
      releaseNotes: 'Performance & security improvements.',
    });
    const impSrv = await httpsReq(`${baseUrl}/api/updates/packages/import`, {
      method: 'POST',
      token: superToken,
      body: {
        ...serverSigned,
        packageBase64: serverExe.toString('base64'),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(impSrv.status, 201);
    const srvPkgId = impSrv.json.package.id;

    const sched = await httpsReq(`${baseUrl}/api/updates/packages/${srvPkgId}/schedule`, {
      method: 'POST',
      token: superToken,
      body: {
        scheduledForIso: new Date(Date.now() + 86400_000).toISOString(),
        reauthPassword: 'SuperUpdPassword2026!',
      },
    });
    assert.equal(sched.status, 200);

    const stage = await httpsReq(`${baseUrl}/api/updates/packages/${srvPkgId}/stage-server-upgrade`, {
      method: 'POST',
      token: superToken,
      body: { reauthPassword: 'SuperUpdPassword2026!' },
    });
    assert.equal(stage.status, 200);
    assert.ok(stage.json.backup?.id, 'Pre-upgrade automatic encrypted backup MUST be created');
    assert.match(stage.json.upgradeCommand, /\/VERYSILENT \/NORESTART/);

    const rb = await httpsReq(`${baseUrl}/api/updates/packages/${srvPkgId}/rollback`, {
      method: 'POST',
      token: superToken,
      body: { reason: 'Isolated rollback test', reauthPassword: 'SuperUpdPassword2026!' },
    });
    assert.equal(rb.status, 200);
    assert.equal(rb.json.backupId, stage.json.backup.id);

    // 11. Audit log & overview confirm complete trail
    const overview = await httpsReq(`${baseUrl}/api/updates/overview`, { token: superToken });
    assert.equal(overview.status, 200);
    assert.equal(overview.json.computers[0].installedVersion, '1.1.0');
    assert.equal(overview.json.computers[0].status, 'updated');
    assert.ok(overview.json.history.length >= 6);

    const auditActions = srv.store.raw.prepare('SELECT action FROM security_audit_logs').all().map((r) => r.action);
    assert.equal(auditActions.includes('UPDATE_PACKAGE_REJECTED'), true);
    assert.equal(auditActions.includes('UPDATE_PACKAGE_IMPORTED'), true);
    assert.equal(auditActions.includes('SERVER_UPDATE_STAGED'), true);
    assert.equal(auditActions.includes('UPDATE_ROLLED_BACK'), true);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
