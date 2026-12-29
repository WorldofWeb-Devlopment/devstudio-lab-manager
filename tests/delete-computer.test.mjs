import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { DatabaseSync } from 'node:sqlite';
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

test('Legacy NOT NULL FK SQLite migration preserves data and allows safe deletion of revoked VIVEK-PC', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-del-mig-'));
  const dbPath = path.join(tmpDir, 'legacy.sqlite');
  const certDir = path.join(tmpDir, 'certs');

  // Seed legacy database with old NOT NULL FK constraints (exact shape that caused HTTP 500)
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE computers (
      id TEXT PRIMARY KEY, hostname TEXT NOT NULL UNIQUE COLLATE NOCASE, ip_address TEXT NOT NULL,
      group_id TEXT NOT NULL DEFAULT 'Unassigned', source TEXT NOT NULL, enrollment_status TEXT NOT NULL,
      device_uuid TEXT UNIQUE, device_token_hash TEXT UNIQUE, public_key_fingerprint TEXT,
      windows_version TEXT, client_version TEXT, online_status TEXT NOT NULL DEFAULT 'offline',
      last_connected_at TEXT, last_heartbeat_at TEXT, enrolled_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE student_accounts (
      id TEXT PRIMARY KEY, admission_number TEXT NOT NULL UNIQUE COLLATE NOCASE, student_name TEXT NOT NULL,
      class_name TEXT NOT NULL, section TEXT NOT NULL, username TEXT NOT NULL COLLATE NOCASE,
      assigned_computer_id TEXT NOT NULL, account_type TEXT NOT NULL DEFAULT 'standard_local' CHECK(account_type = 'standard_local'),
      windows_native_login INTEGER NOT NULL DEFAULT 1 CHECK(windows_native_login = 1),
      account_status TEXT NOT NULL DEFAULT 'active' CHECK(account_status IN ('active', 'disabled')),
      provisioning_status TEXT NOT NULL DEFAULT 'pending', profile_path TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1, last_password_reset_at TEXT,
      last_result_message TEXT, last_result_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(assigned_computer_id, username),
      FOREIGN KEY (assigned_computer_id) REFERENCES computers(id)
    );
    CREATE TABLE account_provisioning_jobs (
      id TEXT PRIMARY KEY, student_id TEXT NOT NULL, computer_id TEXT NOT NULL, hostname TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('create_standard_local_user', 'reset_password', 'enable_account', 'disable_account')),
      admission_number TEXT NOT NULL, student_name TEXT NOT NULL, username TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'claimed', 'succeeded', 'dry_run_succeeded', 'failed', 'expired', 'cancelled')),
      execution_mode TEXT, result_message TEXT, error_code TEXT,
      password_stored INTEGER NOT NULL DEFAULT 0 CHECK(password_stored = 0),
      expires_at TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, claimed_at TEXT, completed_at TEXT,
      FOREIGN KEY (student_id) REFERENCES student_accounts(id),
      FOREIGN KEY (computer_id) REFERENCES computers(id)
    );
    INSERT INTO computers (id, hostname, ip_address, group_id, source, enrollment_status, online_status, created_at, updated_at)
    VALUES ('pc-vivek', 'VIVEK-PC', '192.168.0.231', 'Pilot', 'windows_client', 'revoked', 'offline', '2026-12-28T00:00:00Z', '2026-12-28T00:00:00Z');
    INSERT INTO student_accounts (id, admission_number, student_name, class_name, section, username, assigned_computer_id, provisioning_status, profile_path, created_at, updated_at)
    VALUES ('stu-1', 'ADM-2026-001', 'Arun', '6', 'A', 'arun6a', 'pc-vivek', 'dry_run_verified', 'C:\\Users\\arun6a', '2026-12-28T00:00:00Z', '2026-12-28T00:00:00Z');
    INSERT INTO account_provisioning_jobs (id, student_id, computer_id, hostname, action, admission_number, student_name, username, status, password_stored, expires_at, created_by, created_at)
    VALUES ('job-1', 'stu-1', 'pc-vivek', 'VIVEK-PC', 'create_standard_local_user', 'ADM-2026-001', 'Arun', 'arun6a', 'dry_run_succeeded', 0, '2026-12-28T01:00:00Z', 'Admin', '2026-12-28T00:00:00Z');
  `);
  legacy.close();

  const srv = createEnrollmentServer({ host: '127.0.0.1', port: 0, dbPath, certDir });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { username: 'admin', fullName: 'Lab Admin', password: 'AdminPassword123!' },
    });
    const token = setup.json.token;

    // 1. Computer list reports assignedStudentCount === 1
    const compsBefore = await httpsReq(`${baseUrl}/api/computers`, { token });
    assert.equal(compsBefore.json.computers.length, 1);
    assert.equal(compsBefore.json.computers[0].assignedStudentCount, 1);

    // 2. Deleting without unassignStudents returns 409 STUDENTS_ASSIGNED (never 500)
    const blocked = await httpsReq(`${baseUrl}/api/computers/pc-vivek`, { method: 'DELETE', token });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.code, 'STUDENTS_ASSIGNED');
    assert.equal(blocked.json.assignedCount, 1);

    // 3. Deleting WITH unassignStudents: true removes VIVEK-PC and preserves student + job history
    const deleted = await httpsReq(`${baseUrl}/api/computers/pc-vivek?unassignStudents=true`, {
      method: 'DELETE',
      token,
      body: { unassignStudents: true },
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.ok, true);
    assert.equal(deleted.json.hostname, 'VIVEK-PC');
    assert.equal(deleted.json.unassignedStudentsCount, 1);

    // Overview stats refreshed to 0 computers
    const ov = await httpsReq(`${baseUrl}/api/live/overview`, { token });
    assert.equal(ov.json.counts.totalComputers, 0);
    assert.equal(ov.json.counts.onlineComputers, 0);

    // Student record PRESERVED as Unassigned
    const students = await httpsReq(`${baseUrl}/api/students`, { token });
    assert.equal(students.json.students.length, 1);
    assert.equal(students.json.students[0].assignedComputerId, null);
    assert.equal(students.json.students[0].assignedHostname, 'VIVEK-PC (Removed)');
    assert.equal(students.json.students[0].provisioningStatus, 'unassigned');

    // Preserved profile record logged
    const preserved = await httpsReq(`${baseUrl}/api/students/preserved-profiles`, { token });
    assert.equal(preserved.json.preservedProfiles.length, 1);
    assert.equal(preserved.json.preservedProfiles[0].hostname, 'VIVEK-PC');

    // Provisioning job history PRESERVED (computerId null, hostname VIVEK-PC retained)
    const jobs = await httpsReq(`${baseUrl}/api/provisioning/jobs`, { token });
    assert.equal(jobs.json.jobs.length, 1);
    assert.equal(jobs.json.jobs[0].hostname, 'VIVEK-PC');
    assert.equal(jobs.json.jobs[0].computerId, null);

    // Activity history logged removal with physicalAccountsDeleted: false
    const hist = await httpsReq(`${baseUrl}/api/history`, { token });
    const remLog = hist.json.logs.find((l) => l.action === 'COMPUTER_REMOVED');
    assert.ok(remLog);
    assert.equal(remLog.metadata.physicalAccountsDeleted, false);
    assert.equal(remLog.metadata.unassignedStudentsCount, 1);

    // Reassigning the preserved unassigned student to a newly enrolled PC succeeds cleanly
    const codeRes = await httpsReq(`${baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token,
      body: { label: 'Replacement PC', ttlMinutes: 15 },
    });
    const enr = await httpsReq(`${baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: {
        hostname: 'PC-NEW-02',
        ipAddress: '192.168.0.232',
        windowsVersion: 'Windows 11 Pro',
        enrollmentCode: codeRes.json.oneTimeCode,
      },
    });
    const appr = await httpsReq(`${baseUrl}/api/enrollment/requests/${enr.json.requestId}/approve`, {
      method: 'POST',
      token,
      body: { groupId: 'Pilot' },
    });
    const moveRes = await httpsReq(`${baseUrl}/api/students/stu-1/reassign`, {
      method: 'POST',
      token,
      body: {
        targetComputerId: appr.json.computer.id,
        confirmPreserveOldProfile: true,
        temporaryPassword: 'NewPassword123!',
        confirmPassword: 'NewPassword123!',
      },
    });
    assert.equal(moveRes.status, 200);

    // Deleting a computer with 0 assigned students succeeds immediately without unassign flag
    const mPc = await httpsReq(`${baseUrl}/api/computers/manual`, {
      method: 'POST',
      token,
      body: { hostname: 'EMPTY-MANUAL', ipAddress: '192.168.0.250', groupId: 'Unassigned' },
    });
    const delEmpty = await httpsReq(`${baseUrl}/api/computers/${mPc.json.computer.id}`, {
      method: 'DELETE',
      token,
    });
    assert.equal(delEmpty.status, 200);
    assert.equal(delEmpty.json.unassignedStudentsCount, 0);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
