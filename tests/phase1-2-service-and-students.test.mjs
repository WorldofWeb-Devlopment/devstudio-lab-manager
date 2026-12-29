import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createEnrollmentServer } from '../backend/src/server.mjs';

const execFileAsync = promisify(execFile);
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_EXE = path.resolve(TEST_DIR, '../installers/output/SMBM-Lab-Client.exe');
const SERVICE_EXE = path.resolve(TEST_DIR, '../installers/output/SMBM-Lab-Service.exe');
const TRAY_EXE = path.resolve(TEST_DIR, '../installers/output/SMBM-Lab-Tray.exe');

function httpsRequest(urlStr, { method = 'GET', body, token } = {}) {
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
            json = JSON.parse(text);
          } catch {
            json = {};
          }
          resolve({ status: res.statusCode, json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function setupIsolatedEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-p2-test-'));
  const dbPath = path.join(tmpDir, 'isolated.sqlite');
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

  const setup = await httpsRequest(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'admin', fullName: 'Lab Admin', password: 'AdminPassword123!' },
  });
  const adminToken = setup.json.token;

  // Enroll two isolated test PCs using the REAL compiled SMBM-Lab-Client.exe
  const enrollPc = async (hostname) => {
    const code = await httpsRequest(`${baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: adminToken,
      body: { label: hostname, ttlMinutes: 15 },
    });
    const cfgPath = path.join(tmpDir, `${hostname}.json`);
    await execFileAsync(CLIENT_EXE, [
      '--self-test-enroll',
      baseUrl,
      info.certFingerprintSha256,
      code.json.oneTimeCode,
      hostname,
      cfgPath,
    ]);
    const reqs = await httpsRequest(`${baseUrl}/api/enrollment/requests`, { token: adminToken });
    const reqRow = reqs.json.requests.find((r) => r.hostname === hostname);
    const appr = await httpsRequest(`${baseUrl}/api/enrollment/requests/${reqRow.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { groupId: 'Pilot Lab' },
    });
    return { computer: appr.json.computer, cfgPath };
  };

  const pc1 = await enrollPc('TEST-VIVEK-PC');
  const pc2 = await enrollPc('TEST-PC-02');
  const ledgerPath = path.join(tmpDir, 'managed-accounts.json');

  return {
    baseUrl,
    dbPath,
    tmpDir,
    adminToken,
    pc1,
    pc2,
    ledgerPath,
    cleanup: async () => {
      await srv.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('Phase 1/2 binaries exist and installer bundle reports all three executables', async () => {
  assert.equal(fs.existsSync(CLIENT_EXE), true);
  assert.equal(fs.existsSync(SERVICE_EXE), true);
  assert.equal(fs.existsSync(TRAY_EXE), true);

  const env = await setupIsolatedEnv();
  try {
    const bundle = await httpsRequest(`${env.baseUrl}/api/client-installer/bundle`);
    assert.equal(bundle.status, 200);
    assert.equal(bundle.json.binaries.length, 4);
    assert.ok(bundle.json.binaries.every((b) => b.available === true));
  } finally {
    await env.cleanup();
  }
});

test('Phase 2 Student provisioning, zero password storage, dry-run Windows Service execution, unmanaged guard, and reassignment', async () => {
  const env = await setupIsolatedEnv();
  try {
    const SECRET_PW = 'TempStudentPass99!';
    const RESET_PW = 'ResetStudentPass88!';
    const MOVE_PW = 'MovedStudentPass77!';

    // Reject "All Computers" and reserved Windows names
    const allReject = await httpsRequest(`${env.baseUrl}/api/students`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        admissionNumber: 'ADM-BAD',
        studentName: 'Bad',
        className: '6',
        section: 'A',
        username: 'bad6a',
        temporaryPassword: SECRET_PW,
        confirmPassword: SECRET_PW,
        assignedComputerId: 'All Computers',
      },
    });
    assert.equal(allReject.status, 400);

    const reservedReject = await httpsRequest(`${env.baseUrl}/api/students`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        admissionNumber: 'ADM-BAD2',
        studentName: 'Admin Try',
        className: '6',
        section: 'A',
        username: 'Administrator',
        temporaryPassword: SECRET_PW,
        confirmPassword: SECRET_PW,
        assignedComputerId: env.pc1.computer.id,
      },
    });
    assert.equal(reservedReject.status, 400);

    // Add valid student assigned to TEST-VIVEK-PC
    const created = await httpsRequest(`${env.baseUrl}/api/students`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        admissionNumber: 'ADM-2026-001',
        studentName: 'Arun',
        className: '6',
        section: 'A',
        username: 'arun6a',
        temporaryPassword: SECRET_PW,
        confirmPassword: SECRET_PW,
        assignedComputerId: env.pc1.computer.id,
      },
    });
    assert.equal(created.status, 201);
    const studentId = created.json.student.id;
    assert.equal(created.json.student.accountType, 'standard_local');

    // Run REAL compiled SMBM-Lab-Service.exe in isolated Dry-Run mode to claim & ack job over pinned TLS 1.2!
    const { stdout: createOut } = await execFileAsync(SERVICE_EXE, [
      '--dry-run-process-once',
      env.pc1.cfgPath,
      env.ledgerPath,
    ]);
    assert.match(createOut, /DRY-RUN/i);

    // After claim, server RAM MUST hold 0 active transient secrets!
    const jobsAfter = await httpsRequest(`${env.baseUrl}/api/provisioning/jobs`, { token: env.adminToken });
    assert.equal(jobsAfter.json.activeTransientSecretsCount, 0);
    assert.equal(jobsAfter.json.jobs[0].status, 'dry_run_succeeded');

    // Verify reset password succeeds for managed account in Dry-Run mode
    const resetRes = await httpsRequest(`${env.baseUrl}/api/students/${studentId}/reset-password`, {
      method: 'POST',
      token: env.adminToken,
      body: { temporaryPassword: RESET_PW, confirmPassword: RESET_PW },
    });
    assert.equal(resetRes.status, 202);
    await execFileAsync(SERVICE_EXE, ['--dry-run-process-once', env.pc1.cfgPath, env.ledgerPath]);

    // Verify unmanaged account guard: clear ledger and try disable -> MUST fail with UNMANAGED_ACCOUNT_REFUSED!
    const emptyLedger = path.join(env.tmpDir, 'empty-ledger.json');
    await httpsRequest(`${env.baseUrl}/api/students/${studentId}/status`, {
      method: 'POST',
      token: env.adminToken,
      body: { accountStatus: 'disabled' },
    });
    await execFileAsync(SERVICE_EXE, ['--dry-run-process-once', env.pc1.cfgPath, emptyLedger]);
    const jobsRefused = await httpsRequest(`${env.baseUrl}/api/provisioning/jobs`, { token: env.adminToken });
    assert.equal(jobsRefused.json.jobs[0].errorCode, 'UNMANAGED_ACCOUNT_REFUSED');
    assert.equal(jobsRefused.json.jobs[0].status, 'failed');

    // Reassignment without confirmation MUST fail
    const badMove = await httpsRequest(`${env.baseUrl}/api/students/${studentId}/reassign`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        targetComputerId: env.pc2.computer.id,
        confirmPreserveOldProfile: false,
        temporaryPassword: MOVE_PW,
        confirmPassword: MOVE_PW,
      },
    });
    assert.equal(badMove.status, 400);

    // Reassignment with confirmation preserves old profile on TEST-VIVEK-PC
    const moveOk = await httpsRequest(`${env.baseUrl}/api/students/${studentId}/reassign`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        targetComputerId: env.pc2.computer.id,
        confirmPreserveOldProfile: true,
        disableOldAccount: true,
        temporaryPassword: MOVE_PW,
        confirmPassword: MOVE_PW,
        reason: 'Pilot seat move',
      },
    });
    assert.equal(moveOk.status, 200);

    const preserved = await httpsRequest(`${env.baseUrl}/api/students/preserved-profiles`, { token: env.adminToken });
    assert.equal(preserved.json.preservedProfiles.length, 1);
    assert.equal(preserved.json.preservedProfiles[0].hostname, 'TEST-VIVEK-PC');
    assert.equal(preserved.json.preservedProfiles[0].preserved, true);

    // Dry-Run ledger MUST stay isolated from real managed-accounts.json
    assert.equal(fs.existsSync(env.ledgerPath), false, 'Dry-Run must never write to real managed-accounts.json');
    const dryRunLedger = path.join(env.tmpDir, 'managed-accounts.dryrun.json');
    assert.equal(fs.existsSync(dryRunLedger), true, 'Dry-Run writes to managed-accounts.dryrun.json');

    // Provision Now endpoint verification (on TEST-VIVEK-PC -> create a 2nd Dry-Run validated student)
    const PROV_PW = 'ProvNowPass55!';
    const s2Res = await httpsRequest(`${env.baseUrl}/api/students`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        admissionNumber: 'ADM-2026-002',
        studentName: 'Ravi',
        className: '7',
        section: 'A',
        username: 'ravi7a',
        temporaryPassword: SECRET_PW,
        confirmPassword: SECRET_PW,
        assignedComputerId: env.pc1.computer.id,
      },
    });
    const s2Id = s2Res.json.student.id;
    await execFileAsync(SERVICE_EXE, ['--dry-run-process-once', env.pc1.cfgPath, env.ledgerPath]);

    // Missing confirmLiveProvision MUST fail (400)
    const badProv = await httpsRequest(`${env.baseUrl}/api/students/${s2Id}/provision-now`, {
      method: 'POST',
      token: env.adminToken,
      body: { temporaryPassword: PROV_PW, confirmPassword: PROV_PW, confirmLiveProvision: false },
    });
    assert.equal(badProv.status, 400);

    // Valid Provision Now queues job with RAM-only transient password and sets student status=pending
    const okProv = await httpsRequest(`${env.baseUrl}/api/students/${s2Id}/provision-now`, {
      method: 'POST',
      token: env.adminToken,
      body: { temporaryPassword: PROV_PW, confirmPassword: PROV_PW, confirmLiveProvision: true },
    });
    assert.equal(okProv.status, 202);
    const sListAfter = await httpsRequest(`${env.baseUrl}/api/students`, { token: env.adminToken });
    assert.equal(sListAfter.json.students.find((s) => s.id === s2Id).provisioningStatus, 'pending');

    // Claiming both queued jobs for TEST-VIVEK-PC (initial + Provision Now) leaves ONLY TEST-PC-02's pending secret (count === 1)
    await execFileAsync(SERVICE_EXE, ['--dry-run-process-once', env.pc1.cfgPath, env.ledgerPath]);
    await execFileAsync(SERVICE_EXE, ['--dry-run-process-once', env.pc1.cfgPath, env.ledgerPath]);
    const jobsPostProv = await httpsRequest(`${env.baseUrl}/api/provisioning/jobs`, { token: env.adminToken });
    assert.equal(jobsPostProv.json.activeTransientSecretsCount, 1);

    // Host-locked --set-live-provisioning CLI checks on isolated config
    const rawCfg = fs.readFileSync(env.pc1.cfgPath, 'utf8').replace(/^\uFEFF/, '');
    const parsedCfg = JSON.parse(rawCfg);
    assert.equal(parsedCfg.enableLiveAccountProvisioning, 'false');

    // Wrong host MUST fail
    let wrongHostFailed = false;
    try {
      await execFileAsync(SERVICE_EXE, ['--set-live-provisioning', 'true', '--confirm-host', 'WRONG-PC', env.pc1.cfgPath]);
    } catch {
      wrongHostFailed = true;
    }
    assert.equal(wrongHostFailed, true);

    // Unapproved (pending) device MUST fail to enable live provisioning
    let unapprovedFailed = false;
    try {
      await execFileAsync(SERVICE_EXE, ['--set-live-provisioning', 'true', '--confirm-host', 'TEST-VIVEK-PC', env.pc1.cfgPath]);
    } catch {
      unapprovedFailed = true;
    }
    assert.equal(unapprovedFailed, true);

    // Mark isolated test config as approved, toggle ON then OFF, and confirm token/pin/URL preserved
    parsedCfg.status = 'approved';
    fs.writeFileSync(env.pc1.cfgPath, JSON.stringify(parsedCfg), 'utf8');
    await execFileAsync(SERVICE_EXE, ['--set-live-provisioning', 'true', '--confirm-host', 'TEST-VIVEK-PC', env.pc1.cfgPath]);
    const cfgOn = JSON.parse(fs.readFileSync(env.pc1.cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    assert.equal(cfgOn.enableLiveAccountProvisioning, 'true');
    assert.equal(cfgOn.deviceUuid, parsedCfg.deviceUuid);
    assert.equal(cfgOn.serverUrl, parsedCfg.serverUrl);
    assert.equal(cfgOn.certFingerprintSha256, parsedCfg.certFingerprintSha256);
    assert.ok(cfgOn.protectedDeviceToken.length > 50, 'DPAPI re-encrypted token must remain populated');
    // Confirm the preserved DPAPI token STILL authenticates a live heartbeat after toggling ON
    const { stdout: hbAfterToggle } = await execFileAsync(CLIENT_EXE, ['--self-test-heartbeat', env.pc1.cfgPath]);
    assert.match(hbAfterToggle, /HEARTBEAT_OK/);

    await execFileAsync(SERVICE_EXE, ['--set-live-provisioning', 'false', '--confirm-host', 'TEST-VIVEK-PC', env.pc1.cfgPath]);
    const cfgOff = JSON.parse(fs.readFileSync(env.pc1.cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    assert.equal(cfgOff.enableLiveAccountProvisioning, 'false');
    const { stdout: hbAfterOff } = await execFileAsync(CLIENT_EXE, ['--self-test-heartbeat', env.pc1.cfgPath]);
    assert.match(hbAfterOff, /HEARTBEAT_OK/);

    // Revoking TEST-PC-02 cancels pending job and wipes RAM transient password!
    await httpsRequest(`${env.baseUrl}/api/computers/${env.pc2.computer.id}/revoke`, {
      method: 'POST',
      token: env.adminToken,
    });
    const jobsRevoked = await httpsRequest(`${env.baseUrl}/api/provisioning/jobs`, { token: env.adminToken });
    assert.equal(jobsRevoked.json.activeTransientSecretsCount, 0);
    assert.ok(jobsRevoked.json.jobs.some((j) => j.hostname === 'TEST-PC-02' && j.status === 'cancelled'));

    // DEEP SECURITY AUDIT: read raw SQLite file & tables to verify ZERO passwords persisted anywhere!
    const db = new DatabaseSync(env.dbPath, { readOnly: true });
    const dump = JSON.stringify({
      students: db.prepare('SELECT * FROM student_accounts').all(),
      jobs: db.prepare('SELECT * FROM account_provisioning_jobs').all(),
      preserved: db.prepare('SELECT * FROM preserved_profiles').all(),
      logs: db.prepare('SELECT * FROM history_logs').all(),
    });
    db.close();

    for (const secret of [SECRET_PW, RESET_PW, MOVE_PW, PROV_PW, 'AdminPassword123!']) {
      assert.equal(dump.includes(secret), false, `Secret leaked into SQLite database!`);
    }
  } finally {
    await env.cleanup();
  }
});
