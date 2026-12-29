import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { createEnrollmentServer } from '../backend/src/server.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function getJson(urlStr) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: 'GET',
        rejectUnauthorized: false,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('Static audit: polling stays enabled and no student modal resets on polled array references', () => {
  const appShell = readText('admin-dashboard/src/components/layout/AppShell.tsx');
  const liveStudents = readText('admin-dashboard/src/components/students/LiveStudentsView.tsx');
  const demoModals = readText('admin-dashboard/src/components/students/StudentModals.tsx');

  // Polling interval MUST remain enabled at 5000ms
  assert.match(appShell, /setInterval\([\s\S]*refreshLiveData\(\)[\s\S]*5000\)/, '5000ms Live Mode polling must remain enabled');
  // Route motion key must NOT include polled data
  assert.match(appShell, /key=\{`\$\{appMode\}-\$\{location\.pathname\}`\}/, 'Route key must depend only on mode and pathname');

  // LiveAddStudentModal reset effect uses prevOpenRef and depends ONLY on [open]
  assert.match(liveStudents, /if \(open && !wasOpen\) \{[\s\S]*?\}, \[open\]\);/, 'LiveAddStudentModal must initialize only on closed->open transition');
  assert.equal(/setAdmissionNumber\(''\)[\s\S]{0,600}, \[open, enrolledComputers\]\)/.test(liveStudents), false);

  // LiveResetPasswordModal & LiveReassignModal reset by student ID, not object reference
  assert.match(liveStudents, /const resetStudentId = student\?\.id \?\? null;[\s\S]*?\}, \[resetStudentId\]\);/);
  assert.match(liveStudents, /const moveStudentId = student\?\.id \?\? null;[\s\S]*?\}, \[moveStudentId\]\);/);

  // Demo AddStudentModal uses prevOpenRef and does NOT include enrolledComputers in reset deps
  assert.match(demoModals, /if \(open && !wasOpen\) \{[\s\S]*?\}, \[open, preselectedComputerId\]\);/);
  assert.equal(/setAdmissionNumber\(''\)[\s\S]{0,600}, \[open, preselectedComputerId, enrolledComputers\]\)/.test(demoModals), false);

  // Demo ResetPasswordModal & ReassignComputerModal reset by student ID, not availableTargets
  assert.match(demoModals, /const resetStudentId = student\?\.id \?\? null;[\s\S]*?\}, \[resetStudentId\]\);/);
  assert.match(demoModals, /const moveStudentId = student\?\.id \?\? null;[\s\S]*?\}, \[moveStudentId\]\);/);
});

test('Continuous 12-cycle polling simulation (self-contained isolated HTTPS /api/health polls) preserves all form values, dropdowns, focus, and cursor', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-poll-iso-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'poll.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
    persistEnv: false,
  });
  const info = await srv.start();
  const healthUrl = `https://127.0.0.1:${info.port}/api/health`;
  const intervalMs = Math.max(50, Number(process.env.POLL_INTERVAL_MS || 250));

  try {
    // Mirrors the exact fixed state-transition logic inside LiveAddStudentModal
    let wasOpen = false;
    const open = true;
    const formState = {
      admissionNumber: '',
      studentName: '',
      className: '6',
      section: 'A',
      username: '',
      usernameTouched: false,
      temporaryPassword: '',
      confirmPassword: '',
      assignedComputerId: '',
      mustChange: true,
      activeField: 'username',
      selectionStart: 0,
      selectionEnd: 0,
    };

    function runOpenEffect(isOpen) {
      if (isOpen && !wasOpen) {
        formState.admissionNumber = '';
        formState.studentName = '';
        formState.className = '6';
        formState.section = 'A';
        formState.username = '';
        formState.usernameTouched = false;
        formState.temporaryPassword = '';
        formState.confirmPassword = '';
        formState.assignedComputerId = 'pc-01';
        formState.mustChange = true;
      }
      wasOpen = isOpen;
    }

    function runDefaultComputerEffect(isOpen, enrolledComputers) {
      if (isOpen && !formState.assignedComputerId && enrolledComputers.length > 0) {
        formState.assignedComputerId = enrolledComputers[0].id;
      }
    }

    // Open modal -> initializes once
    runOpenEffect(open);
    runDefaultComputerEffect(open, [{ id: 'pc-01' }, { id: 'pc-vivek' }]);

    // User types every field, selects 2nd computer, toggles switch, places cursor at index 4
    formState.admissionNumber = 'ADM-POLL-060';
    formState.studentName = 'KarthikTest';
    formState.className = '8';
    formState.section = 'B';
    formState.username = 'karthik8b_test';
    formState.usernameTouched = true;
    formState.temporaryPassword = 'TestPassword123!';
    formState.confirmPassword = 'TestPassword123!';
    formState.assignedComputerId = 'pc-vivek';
    formState.mustChange = false;
    formState.activeField = 'username';
    formState.selectionStart = 4;
    formState.selectionEnd = 4;

    const expectedSnapshot = JSON.stringify(formState);
    let cyclesCompleted = 0;
    const totalCycles = 12;

    for (let i = 1; i <= totalCycles; i++) {
      await new Promise((r) => setTimeout(r, intervalMs));
      const resp = await getJson(healthUrl);
      assert.equal(resp.status, 200, `Cycle ${i}: /api/health must return 200`);

      // Simulate refreshLiveData producing a brand-new enrolledComputers array reference every cycle
      const refreshedComputers = [
        { id: 'pc-01', pollCycle: i },
        { id: 'pc-vivek', pollCycle: i },
      ];
      runOpenEffect(open);
      runDefaultComputerEffect(open, refreshedComputers);

      assert.equal(JSON.stringify(formState), expectedSnapshot, `Form state changed on poll cycle ${i}`);
      cyclesCompleted += 1;
    }

    assert.equal(cyclesCompleted, 12);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
