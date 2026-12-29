import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../backend/src/db.mjs';
import { createEnrollmentServer } from '../backend/src/server.mjs';

const execFileAsync = promisify(execFile);

function runClientBulkEnroll(exePath, args, stdinLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(exePath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.write(`${stdinLine}\n`);
    child.stdin.end();
  });
}

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_EXE = path.resolve(TEST_DIR, '../installers/output/SMBM-Lab-Client.exe');

function httpsReq(urlStr, { method = 'GET', body, token, rawBuffer = false } = {}) {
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
          Accept: rawBuffer ? '*/*' : 'application/json',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (rawBuffer) {
            resolve({ status: res.statusCode, buffer: buf, headers: res.headers });
            return;
          }
          const text = buf.toString('utf8');
          resolve({ status: res.statusCode, json: text ? JSON.parse(text) : {}, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function parseZipEntries(zipBuf) {
  const entries = new Map();
  let offset = 0;
  while (offset + 30 <= zipBuf.length && zipBuf.readUInt32LE(offset) === 0x04034b50) {
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = method === 0 ? zipBuf.subarray(dataStart, dataStart + compSize) : Buffer.alloc(0);
    entries.set(name, data);
    offset = dataStart + compSize;
  }
  return entries;
}

async function setupServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-bulk-test-'));
  const dbPath = path.join(tmpDir, 'bulk.sqlite');
  const certDir = path.join(tmpDir, 'certs');
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath,
    certDir,
    clientExePath: CLIENT_EXE,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;
  const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'admin', fullName: 'Lab Admin', password: 'AdminPassword123!' },
  });
  return {
    srv,
    info,
    baseUrl,
    dbPath,
    tmpDir,
    token: setup.json.token,
    cleanup: async () => {
      await srv.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('36 simulated bulk enrollments, ZIP package, duplicates, unauthorized, rejection, and bulk approval', async () => {
  const ctx = await setupServer();
  try {
    // 1. Create bulk enrollment batch (36 PCs, 2h expiration)
    const batchRes = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches`, {
      method: 'POST',
      token: ctx.token,
      body: { label: 'School Lab Batch — 36 PCs', maxComputers: 36, ttlMinutes: 120 },
    });
    assert.equal(batchRes.status, 201);
    const batchId = batchRes.json.batch.id;
    assert.equal(batchRes.json.batch.maxComputers, 36);
    assert.equal(batchRes.json.batch.status, 'active');

    // 2. Download real deployment package ZIP and inspect contents
    const zipRes = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches/${batchId}/package`, {
      token: ctx.token,
      rawBuffer: true,
    });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers['content-type'], 'application/zip');
    assert.equal(zipRes.buffer[0], 0x50); // 'P'
    assert.equal(zipRes.buffer[1], 0x4b); // 'K'
    const entries = parseZipEntries(zipRes.buffer);
    assert.equal(entries.has('SMBM-Lab-Setup.exe'), true);
    assert.equal(entries.has('deployment-config.json'), true);
    assert.equal(entries.has('README-DEPLOY.txt'), true);
    const deployCfg = JSON.parse(entries.get('deployment-config.json').toString('utf8'));
    assert.equal(deployCfg.batchId, batchId);
    assert.equal(deployCfg.certFingerprintSha256, ctx.info.certFingerprintSha256);
    assert.equal(deployCfg.requiresAdminApproval, true);
    assert.equal(deployCfg.liveAccountProvisioningDefault, false);
    const batchToken = deployCfg.batchToken;

    // 3. Unauthorized request (wrong batch token) MUST fail (401)
    const unauth = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId,
        batchToken: 'SMBM-BLK-INVALID',
        hostname: 'ROGUE-PC',
        ipAddress: '192.168.0.250',
        windowsVersion: 'Windows 11 Pro 24H2',
      },
    });
    assert.equal(unauth.status, 401);

    // 4. Enroll 36 distinct simulated Windows 11 Pro computers
    const enrolledUuids = new Set();
    const deviceTokens = new Map();
    const requestIds = [];
    for (let i = 1; i <= 36; i++) {
      const hostname = `LAB-PC-${String(i).padStart(2, '0')}`;
      const res = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
        method: 'POST',
        body: {
          batchId,
          batchToken,
          hostname,
          ipAddress: `192.168.0.${10 + i}`,
          windowsVersion: 'Windows 11 Pro 24H2 (Build 26100)',
          clientVersion: '1.0.0',
          publicKeyFingerprint: `FP-${String(i).padStart(4, '0')}:AA:BB:CC`,
        },
      });
      assert.equal(res.status, 202, `Expected 202 for ${hostname}, got ${res.status}`);
      assert.equal(res.json.status, 'pending');
      assert.equal(enrolledUuids.has(res.json.deviceUuid), false, 'Every device must get a unique UUID');
      enrolledUuids.add(res.json.deviceUuid);
      deviceTokens.set(hostname, res.json.deviceToken);
      requestIds.push(res.json.requestId);
    }
    assert.equal(enrolledUuids.size, 36);

    // 5. Pending device MUST NOT send heartbeat before admin approval
    const premature = await httpsReq(`${ctx.baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: deviceTokens.get('LAB-PC-01'),
      body: { hostname: 'LAB-PC-01', ipAddress: '192.168.0.11' },
    });
    assert.equal(premature.status, 403);

    // 6. 37th device MUST fail because batch exhausted at 36
    const overLimit = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId,
        batchToken,
        hostname: 'LAB-PC-37',
        ipAddress: '192.168.0.99',
        windowsVersion: 'Windows 11 Pro',
      },
    });
    assert.equal(overLimit.status, 409);

    // 7. Bulk approve without confirmReviewed MUST fail (400)
    const noConfirm = await httpsReq(`${ctx.baseUrl}/api/enrollment/requests/bulk-approve`, {
      method: 'POST',
      token: ctx.token,
      body: { requestIds: requestIds.slice(0, 34), confirmReviewed: false },
    });
    assert.equal(noConfirm.status, 400);

    // 8. Bulk approve 34 PCs and bulk reject 2 PCs
    const approveRes = await httpsReq(`${ctx.baseUrl}/api/enrollment/requests/bulk-approve`, {
      method: 'POST',
      token: ctx.token,
      body: { requestIds: requestIds.slice(0, 34), confirmReviewed: true, groupId: 'Main Lab' },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.approvedCount, 34);

    const rejectRes = await httpsReq(`${ctx.baseUrl}/api/enrollment/requests/bulk-reject`, {
      method: 'POST',
      token: ctx.token,
      body: { requestIds: requestIds.slice(34), confirmReviewed: true, notes: 'Unrecognized asset tags' },
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.json.rejectedCount, 2);

    // Overview shows exactly 34 enrolled computers and 0 pending
    const ov = await httpsReq(`${ctx.baseUrl}/api/live/overview`, { token: ctx.token });
    assert.equal(ov.json.counts.totalComputers, 34);
    assert.equal(ov.json.counts.pendingRequests, 0);

    // Approved PC sends heartbeat successfully; rejected PC cannot
    const okHb = await httpsReq(`${ctx.baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: deviceTokens.get('LAB-PC-01'),
      body: { hostname: 'LAB-PC-01', ipAddress: '192.168.0.11', windowsVersion: 'Windows 11 Pro 24H2' },
    });
    assert.equal(okHb.status, 200);
    const rejHb = await httpsReq(`${ctx.baseUrl}/api/client/heartbeat`, {
      method: 'POST',
      token: deviceTokens.get('LAB-PC-36'),
      body: { hostname: 'LAB-PC-36', ipAddress: '192.168.0.46' },
    });
    assert.equal(rejHb.status, 403);

    // 9. Duplicate, already-enrolled, and rejected re-enrollment checks on a new active batch
    const b2 = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches`, {
      method: 'POST',
      token: ctx.token,
      body: { label: 'Second Batch', maxComputers: 5, ttlMinutes: 60 },
    });
    const zip2 = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches/${b2.json.batch.id}/package`, {
      token: ctx.token,
      rawBuffer: true,
    });
    const cfg2 = JSON.parse(parseZipEntries(zip2.buffer).get('deployment-config.json').toString('utf8'));

    const dupEnrolled = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId: cfg2.batchId,
        batchToken: cfg2.batchToken,
        hostname: 'LAB-PC-01',
        ipAddress: '192.168.0.11',
        windowsVersion: 'Windows 11 Pro',
      },
    });
    assert.equal(dupEnrolled.status, 409);
    assert.equal(dupEnrolled.json.code, 'ALREADY_ENROLLED');

    const firstPend = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId: cfg2.batchId,
        batchToken: cfg2.batchToken,
        hostname: 'DUP-TEST-PC',
        ipAddress: '192.168.0.150',
        windowsVersion: 'Windows 11 Pro',
        publicKeyFingerprint: 'DUP-FP-1234',
      },
    });
    assert.equal(firstPend.status, 202);
    const secondPend = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId: cfg2.batchId,
        batchToken: cfg2.batchToken,
        hostname: 'DUP-TEST-PC',
        ipAddress: '192.168.0.150',
        windowsVersion: 'Windows 11 Pro',
        publicKeyFingerprint: 'DUP-FP-1234',
      },
    });
    assert.equal(secondPend.status, 409);
    assert.equal(secondPend.json.code, 'DUPLICATE_PENDING');

    // Reject DUP-TEST-PC and verify re-enrolling the rejected device in the same batch is blocked (403 DEVICE_REJECTED)
    const rejDup = await httpsReq(`${ctx.baseUrl}/api/enrollment/requests/bulk-reject`, {
      method: 'POST',
      token: ctx.token,
      body: { requestIds: [firstPend.json.requestId], confirmReviewed: true, notes: 'Rejected duplicate test' },
    });
    assert.equal(rejDup.status, 200);
    assert.equal(rejDup.json.rejectedCount, 1);

    const retryRejected = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId: cfg2.batchId,
        batchToken: cfg2.batchToken,
        hostname: 'DUP-TEST-PC',
        ipAddress: '192.168.0.150',
        windowsVersion: 'Windows 11 Pro',
      },
    });
    assert.equal(retryRejected.status, 403);
    assert.equal(retryRejected.json.code, 'DEVICE_REJECTED');

    // Cancel batch -> immediately blocks future enrollments and package download
    const cancel = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches/${cfg2.batchId}/cancel`, {
      method: 'POST',
      token: ctx.token,
    });
    assert.equal(cancel.status, 200);
    const afterCancel = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId: cfg2.batchId,
        batchToken: cfg2.batchToken,
        hostname: 'AFTER-CANCEL-PC',
        ipAddress: '192.168.0.151',
      },
    });
    assert.equal(afterCancel.status, 403);
    const dlAfterCancel = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches/${cfg2.batchId}/package`, {
      token: ctx.token,
      rawBuffer: true,
    });
    assert.equal(dlAfterCancel.status, 410);

    // 10. Expired batch auto-expires and rejects enrollment (410)
    const b3 = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches`, {
      method: 'POST',
      token: ctx.token,
      body: { label: 'Expired Test', maxComputers: 5, ttlMinutes: 60 },
    });
    const zip3 = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches/${b3.json.batch.id}/package`, {
      token: ctx.token,
      rawBuffer: true,
    });
    const cfg3 = JSON.parse(parseZipEntries(zip3.buffer).get('deployment-config.json').toString('utf8'));
    ctx.srv.store.raw
      .prepare('UPDATE enrollment_batches SET expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), cfg3.batchId);

    const expiredAttempt = await httpsReq(`${ctx.baseUrl}/api/client/enroll-bulk`, {
      method: 'POST',
      body: {
        batchId: cfg3.batchId,
        batchToken: cfg3.batchToken,
        hostname: 'LATE-PC',
        ipAddress: '192.168.0.160',
      },
    });
    assert.equal(expiredAttempt.status, 410);

    // 11. Security check: raw batch tokens NEVER stored in SQLite or history_logs
    const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
    const dump = JSON.stringify({
      batches: db.prepare('SELECT * FROM enrollment_batches').all(),
      logs: db.prepare('SELECT * FROM history_logs').all(),
    });
    db.close();
    assert.equal(dump.includes(batchToken), false);
    assert.equal(dump.includes(cfg2.batchToken), false);
    assert.equal(dump.includes(cfg3.batchToken), false);
  } finally {
    await ctx.cleanup();
  }
});

test('non-destructive migration upgrades legacy enrollment_requests schema without losing rows', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-bulk-mig-'));
  const dbPath = path.join(tmpDir, 'legacy.sqlite');
  let store = null;
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE enrollment_codes (
        id TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL UNIQUE,
        code_preview TEXT NOT NULL,
        label TEXT NOT NULL,
        max_uses INTEGER NOT NULL DEFAULT 1,
        uses_count INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE enrollment_requests (
        id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        ip_address TEXT NOT NULL,
        windows_version TEXT NOT NULL,
        client_version TEXT NOT NULL,
        device_uuid TEXT NOT NULL UNIQUE,
        pending_token_hash TEXT NOT NULL UNIQUE,
        public_key_fingerprint TEXT,
        enrollment_code_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        requested_at TEXT NOT NULL,
        reviewed_at TEXT,
        reviewed_by TEXT,
        notes TEXT,
        FOREIGN KEY (enrollment_code_id) REFERENCES enrollment_codes(id)
      );
      INSERT INTO enrollment_codes VALUES
        ('code-legacy', 'hash1', 'SMBM-XXXX', 'Legacy Single', 1, 1, '2027-01-01T00:00:00.000Z', 'Admin', '2026-01-01T00:00:00.000Z', NULL);
      INSERT INTO enrollment_requests VALUES
        ('enr-legacy', 'VIVEK-PC', '192.168.0.231', 'Windows 11 Pro', '1.0.0', 'dev-legacy-1', 'tokhash-legacy-1',
         'FP-LEGACY', 'code-legacy', 'approved', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z', 'Admin', NULL);
    `);
    legacy.close();

    store = openDatabase(dbPath, {
      defaultEnrollmentCodeTtlMinutes: 30,
      defaultHeartbeatTimeoutSeconds: 45,
      defaultHeartbeatIntervalSeconds: 15,
    });
    const cols = store.raw.prepare('PRAGMA table_info(enrollment_requests)').all();
    const codeCol = cols.find((c) => c.name === 'enrollment_code_id');
    const batchCol = cols.find((c) => c.name === 'enrollment_batch_id');
    assert.equal(codeCol.notnull, 0, 'enrollment_code_id must become nullable');
    assert.ok(batchCol, 'enrollment_batch_id column must be added');

    const preserved = store.raw.prepare('SELECT * FROM enrollment_requests WHERE id = ?').get('enr-legacy');
    assert.equal(preserved.hostname, 'VIVEK-PC');
    assert.equal(preserved.status, 'approved');
    assert.equal(preserved.enrollment_code_id, 'code-legacy');
    assert.equal(preserved.enrollment_batch_id, null);
    store.close();
    store = null;
  } finally {
    if (store) {
      try { store.close(); } catch { /* ignore */ }
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore transient Windows temp cleanup lock
    }
  }
});

test('compiled SMBM-Lab-Client.exe --enroll-bulk-stdin works over pinned TLS 1.2 and keeps live provisioning off', async () => {
  assert.equal(fs.existsSync(CLIENT_EXE), true, 'SMBM-Lab-Client.exe must be built first');
  const ctx = await setupServer();
  try {
    const batchRes = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches`, {
      method: 'POST',
      token: ctx.token,
      body: { label: 'EXE Bulk Test', maxComputers: 3, ttlMinutes: 60 },
    });
    assert.equal(batchRes.status, 201);
    const zipRes = await httpsReq(`${ctx.baseUrl}/api/enrollment/batches/${batchRes.json.batch.id}/package`, {
      token: ctx.token,
      rawBuffer: true,
    });
    const cfg = JSON.parse(parseZipEntries(zipRes.buffer).get('deployment-config.json').toString('utf8'));
    const outCfgPath = path.join(ctx.tmpDir, 'device-config.json');

    const cli = await runClientBulkEnroll(
      CLIENT_EXE,
      [
        '--enroll-bulk-stdin',
        ctx.baseUrl,
        ctx.info.certFingerprintSha256,
        cfg.batchId,
        'BULK-EXE-PC01',
        outCfgPath,
      ],
      cfg.batchToken,
    );
    assert.equal(cli.code, 0, `Expected exit 0, got ${cli.code}: stdout=${cli.stdout} stderr=${cli.stderr}`);
    assert.match(cli.stdout, /^BULK_ENROLLED:pending:/);
    assert.equal(fs.existsSync(outCfgPath), true);

    const savedRaw = fs.readFileSync(outCfgPath, 'utf8').replace(/^\uFEFF/, '');
    assert.equal(savedRaw.includes(cfg.batchToken), false, 'batchToken must never be saved to disk');
    const saved = JSON.parse(savedRaw);
    assert.equal(saved.enableLiveAccountProvisioning, 'false');
    assert.equal(saved.certFingerprintSha256, ctx.info.certFingerprintSha256);
    assert.equal(typeof saved.protectedDeviceToken, 'string');
    assert.equal(saved.protectedDeviceToken.length > 0, true);
    assert.equal(saved.deviceToken, undefined, 'Raw deviceToken must never be stored unencrypted');

    // Check server lists the incoming pending bulk request with batch ID
    const reqs = await httpsReq(`${ctx.baseUrl}/api/enrollment/requests`, { token: ctx.token });
    assert.equal(reqs.status, 200);
    const mine = reqs.json.requests.find((r) => r.hostname === 'BULK-EXE-PC01');
    assert.ok(mine, 'Server must list BULK-EXE-PC01 pending request');
    assert.equal(mine.enrollmentBatchId, cfg.batchId);
    assert.equal(mine.status, 'pending');

    // Confirm --version still works cleanly
    const ver = await execFileAsync(CLIENT_EXE, ['--version'], { windowsHide: true });
    assert.match(ver.stdout.trim(), /^SMBM-Lab-Client /);
  } finally {
    await ctx.cleanup();
  }
});
