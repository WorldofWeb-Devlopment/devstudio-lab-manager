import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { createEnrollmentServer } from '../backend/src/server.mjs';
import { sha256Hex } from '../backend/src/security.mjs';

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

test('Student deletion & provisioning results management: removed PCs, offline PCs, Dry-Run w/ 0 PCs, active job protection, admission reuse, RBAC & audit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-stu-del-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'stu-del.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Setup Primary Super Admin
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Super Admin Owner',
        username: 'superdel',
        password: 'SuperDelPassword2026!',
        confirmPassword: 'SuperDelPassword2026!',
      },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    // 2. Create Lab Admin WITH all student permissions to prove deletion is strictly SUPER_ADMIN only
    const createLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: {
        fullName: 'Lab Admin Full Students',
        username: 'labstudel',
        password: 'LabStuPassword2026!',
        confirmPassword: 'LabStuPassword2026!',
        permissions: [
          'computers.view',
          'students.create',
          'students.edit',
          'students.disable',
          'students.reset_password',
          'students.assign_computer',
        ],
        reauthPassword: 'SuperDelPassword2026!',
      },
    });
    assert.equal(createLab.status, 201);
    const labLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'labstudel', password: 'LabStuPassword2026!' },
    });
    assert.equal(labLogin.status, 200);
    const labToken = labLogin.json.token;

    const db = srv.store.raw;
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 600_000).toISOString();

    // SCENARIO A: Dry-Run student record when ZERO computers are enrolled!
    db.prepare(
      `INSERT INTO student_accounts (id, admission_number, student_name, class_name, section, username, assigned_computer_id, last_assigned_hostname, provisioning_status, profile_path, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'dry_run_verified', ?, ?, ?)`,
    ).run('stu-dry-zero', 'ADM-DRY-001', 'Dry Zero Student', '6', 'A', 'dryzero', 'OLD-REMOVED-PC', 'C:\\Users\\dryzero', nowIso, nowIso);

    db.prepare(
      `INSERT INTO account_provisioning_jobs (id, student_id, computer_id, hostname, action, admission_number, student_name, username, status, execution_mode, result_message, password_stored, expires_at, created_by, created_at, completed_at)
       VALUES (?, ?, NULL, ?, 'create_standard_local_user', ?, ?, ?, 'dry_run_succeeded', 'dry_run', 'Dry-run OK', 0, ?, 'Super Admin', ?, ?)`,
    ).run('job-dry-1', 'stu-dry-zero', 'OLD-REMOVED-PC', 'ADM-DRY-001', 'Dry Zero Student', 'dryzero', futureIso, nowIso, nowIso);

    // Unauthorized Lab Admin MUST get 403 on ALL deletion endpoints
    const labDelStu = await httpsReq(`${baseUrl}/api/students/stu-dry-zero`, {
      method: 'DELETE',
      token: labToken,
      body: { confirmDelete: true, deleteCompletedJobs: true },
    });
    assert.equal(labDelStu.status, 403);
    const labDelJob = await httpsReq(`${baseUrl}/api/provisioning/jobs/job-dry-1`, {
      method: 'DELETE',
      token: labToken,
      body: { confirmDelete: true },
    });
    assert.equal(labDelJob.status, 403);
    const labBulkDel = await httpsReq(`${baseUrl}/api/provisioning/jobs/bulk-delete`, {
      method: 'POST',
      token: labToken,
      body: { jobIds: ['job-dry-1'], confirmDelete: true },
    });
    assert.equal(labBulkDel.status, 403);
    const labClear = await httpsReq(`${baseUrl}/api/provisioning/jobs/clear-completed`, {
      method: 'POST',
      token: labToken,
      body: { confirmDelete: true },
    });
    assert.equal(labClear.status, 403);

    // Expire Super Admin reauth window to verify reauthentication is strictly required
    db.prepare('UPDATE admin_sessions SET reauth_until = NULL').run();
    const noConfirm = await httpsReq(`${baseUrl}/api/students/stu-dry-zero`, {
      method: 'DELETE',
      token: superToken,
      body: { deleteCompletedJobs: false },
    });
    assert.equal(noConfirm.status, 400);

    const noReauth = await httpsReq(`${baseUrl}/api/students/stu-dry-zero`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, deleteCompletedJobs: false },
    });
    assert.equal(noReauth.status, 403);
    assert.equal(noReauth.json.code, 'REAUTH_REQUIRED');

    const badReauth = await httpsReq(`${baseUrl}/api/students/stu-dry-zero`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, deleteCompletedJobs: false, reauthPassword: 'WrongPassword!' },
    });
    assert.equal(badReauth.status, 403);
    assert.equal(badReauth.json.code, 'REAUTH_FAILED');

    // Delete Dry-Run student (0 computers enrolled) WITHOUT deleting completed provisioning job -> job preserved w/ student_id = NULL!
    const delDryZero = await httpsReq(`${baseUrl}/api/students/stu-dry-zero`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, deleteCompletedJobs: false, reauthPassword: 'SuperDelPassword2026!' },
    });
    assert.equal(delDryZero.status, 200);
    assert.equal(delDryZero.json.deletedCompletedJobsCount, 0);
    assert.equal(delDryZero.json.keptActiveJobsCount, 0);

    const preservedDryJob = db.prepare('SELECT * FROM account_provisioning_jobs WHERE id = ?').get('job-dry-1');
    assert.ok(preservedDryJob, 'Completed job MUST be preserved when checkbox is unchecked');
    assert.equal(preservedDryJob.student_id, null);

    // SCENARIO B: Enroll an offline PC & an online PC; test removed PC, offline PC, active jobs & admission reuse
    db.prepare(
      `INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, device_uuid, device_token_hash, online_status, created_at, updated_at)
       VALUES (?, ?, ?, 'Lab 1', 'windows_client', 'enrolled', ?, ?, 'offline', ?, ?)`,
    ).run('pc-offline', 'OFFLINE-PC-01', '192.168.0.130', crypto.randomUUID(), sha256Hex('tok-off'), nowIso, nowIso);

    const stuOff = await httpsReq(`${baseUrl}/api/students`, {
      method: 'POST',
      token: superToken,
      body: {
        admissionNumber: 'ADM-OFF-002',
        studentName: 'Offline Student',
        className: '7',
        section: 'B',
        username: 'offstu',
        temporaryPassword: 'TempPassword123',
        confirmPassword: 'TempPassword123',
        assignedComputerId: 'pc-offline',
      },
    });
    assert.equal(stuOff.status, 201);
    const stuOffId = stuOff.json.student.id;
    const pendingJobId = stuOff.json.job.id;

    // Add a completed job and a claimed (processing) job for offline student
    db.prepare(
      `INSERT INTO account_provisioning_jobs (id, student_id, computer_id, hostname, action, admission_number, student_name, username, status, execution_mode, result_message, password_stored, expires_at, created_by, created_at, completed_at)
       VALUES (?, ?, 'pc-offline', 'OFFLINE-PC-01', 'create_standard_local_user', 'ADM-OFF-002', 'Offline Student', 'offstu', 'succeeded', 'live', 'Created OK', 0, ?, 'Super Admin', ?, ?)`,
    ).run('job-done-off', stuOffId, futureIso, nowIso, nowIso);
    db.prepare(
      `INSERT INTO account_provisioning_jobs (id, student_id, computer_id, hostname, action, admission_number, student_name, username, status, result_message, password_stored, expires_at, created_by, created_at, claimed_at)
       VALUES (?, ?, 'pc-offline', 'OFFLINE-PC-01', 'reset_password', 'ADM-OFF-002', 'Offline Student', 'offstu', 'claimed', 'In progress', 0, ?, 'Super Admin', ?, ?)`,
    ).run('job-claimed-off', stuOffId, futureIso, nowIso, nowIso);

    // Individual delete on PENDING or CLAIMED job MUST be rejected (409)!
    const delPending = await httpsReq(`${baseUrl}/api/provisioning/jobs/${pendingJobId}`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, reauthPassword: 'SuperDelPassword2026!' },
    });
    assert.equal(delPending.status, 409);

    const delClaimed = await httpsReq(`${baseUrl}/api/provisioning/jobs/job-claimed-off`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, reauthPassword: 'SuperDelPassword2026!' },
    });
    assert.equal(delClaimed.status, 409);

    // Delete offline student WITH deleteCompletedJobs=true -> completed job deleted, pending & claimed jobs KEPT!
    const delOff = await httpsReq(`${baseUrl}/api/students/${stuOffId}`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, deleteCompletedJobs: true, reauthPassword: 'SuperDelPassword2026!' },
    });
    assert.equal(delOff.status, 200);
    assert.equal(delOff.json.deletedCompletedJobsCount, 1);
    assert.equal(delOff.json.keptActiveJobsCount, 2);
    assert.equal(db.prepare('SELECT id FROM account_provisioning_jobs WHERE id = ?').get('job-done-off'), undefined);
    assert.ok(db.prepare('SELECT id FROM account_provisioning_jobs WHERE id = ?').get(pendingJobId));
    assert.ok(db.prepare('SELECT id FROM account_provisioning_jobs WHERE id = ?').get('job-claimed-off'));

    // Admission number ADM-OFF-002 can now be REUSED immediately!
    const reuse = await httpsReq(`${baseUrl}/api/students`, {
      method: 'POST',
      token: superToken,
      body: {
        admissionNumber: 'ADM-OFF-002',
        studentName: 'Reused Admission Student',
        className: '8',
        section: 'A',
        username: 'reused8a',
        temporaryPassword: 'TempPassword456',
        confirmPassword: 'TempPassword456',
        assignedComputerId: 'pc-offline',
      },
    });
    assert.equal(reuse.status, 201);

    // Verify deleted students do not reappear on GET /api/students
    const stuList = await httpsReq(`${baseUrl}/api/students`, { token: superToken });
    assert.equal(stuList.status, 200);
    assert.equal(stuList.json.students.length, 1);
    assert.equal(stuList.json.students[0].studentName, 'Reused Admission Student');

    // SCENARIO C: Bulk Delete & Clear All Completed Results (skips/preserves active jobs)
    db.prepare(
      `INSERT INTO account_provisioning_jobs (id, student_id, computer_id, hostname, action, admission_number, student_name, username, status, result_message, password_stored, expires_at, created_by, created_at, completed_at)
       VALUES
         ('job-fail-1', NULL, NULL, 'OLD-PC', 'create_standard_local_user', 'X1', 'X1', 'x1', 'failed', 'Err', 0, ?, 'Super Admin', ?, ?),
         ('job-exp-1', NULL, NULL, 'OLD-PC', 'create_standard_local_user', 'X2', 'X2', 'x2', 'expired', 'Exp', 0, ?, 'Super Admin', ?, ?),
         ('job-canc-1', NULL, NULL, 'OLD-PC', 'create_standard_local_user', 'X3', 'X3', 'x3', 'cancelled', 'Canc', 0, ?, 'Super Admin', ?, ?)`,
    ).run(futureIso, nowIso, nowIso, futureIso, nowIso, nowIso, futureIso, nowIso, nowIso);

    // Individual delete on failed job
    const delFail = await httpsReq(`${baseUrl}/api/provisioning/jobs/job-fail-1`, {
      method: 'DELETE',
      token: superToken,
      body: { confirmDelete: true, reauthPassword: 'SuperDelPassword2026!' },
    });
    assert.equal(delFail.status, 200);

    // Bulk delete mixes deletable + pending -> deletes only deletable, skips pending!
    const bulkRes = await httpsReq(`${baseUrl}/api/provisioning/jobs/bulk-delete`, {
      method: 'POST',
      token: superToken,
      body: {
        jobIds: ['job-exp-1', pendingJobId],
        confirmDelete: true,
        reauthPassword: 'SuperDelPassword2026!',
      },
    });
    assert.equal(bulkRes.status, 200);
    assert.equal(bulkRes.json.deletedCount, 1);
    assert.equal(bulkRes.json.skippedActiveCount, 1);

    // Clear all completed results -> removes job-dry-1 and job-canc-1, preserves pending & claimed!
    const clearRes = await httpsReq(`${baseUrl}/api/provisioning/jobs/clear-completed`, {
      method: 'POST',
      token: superToken,
      body: { confirmDelete: true, reauthPassword: 'SuperDelPassword2026!' },
    });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.json.deletedCount, 2);
    assert.equal(clearRes.json.keptActiveCount, 3); // pendingJobId + job-claimed-off + reuse's pending job

    // SCENARIO D: Protected security_audit_logs preserved and recorded all deletion events
    const auditRes = await httpsReq(`${baseUrl}/api/admin/audit-logs`, { token: superToken });
    assert.equal(auditRes.status, 200);
    const actions = auditRes.json.logs.map((l) => l.action);
    assert.equal(actions.includes('STUDENT_RECORD_DELETED'), true);
    assert.equal(actions.includes('PROVISIONING_JOB_DELETED'), true);
    assert.equal(actions.includes('PROVISIONING_JOBS_BULK_DELETED'), true);
    assert.equal(actions.includes('PROVISIONING_JOBS_CLEARED'), true);
    assert.equal(actions.includes('ACCESS_DENIED'), true);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
