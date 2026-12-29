import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { createEnrollmentServer } from '../backend/src/server.mjs';
import { validateAdminPasswordPolicy } from '../backend/src/security.mjs';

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

test('Static guarantee: all target modal forms render FormErrorBanner in sticky Modal footer above buttons', () => {
  const checks = [
    'pages/AdminManagementPage.tsx',
    'components/computers/AddComputerModal.tsx',
    'components/students/LiveStudentsView.tsx',
    'components/students/StudentModals.tsx',
    'components/ui/ReauthModal.tsx',
  ];
  for (const rel of checks) {
    const src = fs.readFileSync(path.join(DASH_SRC, rel), 'utf8');
    assert.equal(src.includes('errorBanner={<FormErrorBanner'), true, `${rel} must pass FormErrorBanner to Modal.errorBanner`);
    assert.equal(src.includes('FieldError'), true, `${rel} must render FieldError beneath invalid inputs`);
    assert.equal(src.includes('invalidFieldClass'), true, `${rel} must highlight invalid inputs with red borders`);
  }

  const loginSrc = fs.readFileSync(path.join(DASH_SRC, 'pages/LoginPage.tsx'), 'utf8');
  assert.equal(loginSrc.includes('<FormErrorBanner message={error} />'), true);
  assert.equal(loginSrc.includes('<LivePasswordFields'), true);

  const primitivesSrc = fs.readFileSync(path.join(DASH_SRC, 'components/ui/primitives.tsx'), 'utf8');
  const errIdx = primitivesSrc.indexOf('{errorBanner}');
  const footerIdx = primitivesSrc.indexOf('{footer &&');
  assert.ok(errIdx > 0 && footerIdx > errIdx, 'Modal must render errorBanner directly above footer buttons');
});

test('Live password rules match backend validateAdminPasswordPolicy across all edge cases', () => {
  assert.match(validateAdminPasswordPolicy('Short1A', 'admin'), /10 characters/);
  assert.match(validateAdminPasswordPolicy('lowercase1234', 'admin'), /uppercase/i);
  assert.match(validateAdminPasswordPolicy('UPPERCASE1234', 'admin'), /lowercase/i);
  assert.match(validateAdminPasswordPolicy('NoNumbersHere!', 'admin'), /number/i);
  assert.match(validateAdminPasswordPolicy('AdminPass123', 'AdminPass123'), /match the username/i);
  assert.equal(validateAdminPasswordPolicy('ValidPass2026!', 'superadmin'), null);
});

test('API validation errors across Create Lab Admin, Edit Admin, Reset Password, Add Computer, Add Student, Login & Recovery', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-val-err-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'val.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Setup validation errors
    const badSetup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { fullName: 'Admin', username: 'owner', password: 'weak', confirmPassword: 'weak' },
    });
    assert.equal(badSetup.status, 400);
    assert.match(badSetup.json.error, /10 characters/);

    const mismatchSetup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { fullName: 'Admin', username: 'owner', password: 'StrongPassword123!', confirmPassword: 'OtherPassword123!' },
    });
    assert.equal(mismatchSetup.status, 400);
    assert.match(mismatchSetup.json.error, /match/i);

    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { fullName: 'Owner', username: 'owner', password: 'StrongPassword123!', confirmPassword: 'StrongPassword123!' },
    });
    assert.equal(setup.status, 201);
    const superToken = setup.json.token;

    // 2. Login & Recovery validation errors
    const badLogin = await httpsReq(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      body: { username: 'owner', password: 'WrongPassword1!' },
    });
    assert.equal(badLogin.status, 401);
    assert.ok(badLogin.json.error);

    const badRec = await httpsReq(`${baseUrl}/api/auth/recover`, {
      method: 'POST',
      body: { username: 'owner', recoveryCode: 'SMBM-RC-FAKE-CODE', newPassword: 'NewPassword2026!', confirmPassword: 'NewPassword2026!' },
    });
    assert.equal(badRec.status, 401);
    assert.match(badRec.json.error, /recovery code/i);

    // 3. Create Lab Admin validation errors (weak pw, mismatch, bad email, duplicate)
    const weakLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: { fullName: 'Lab', username: 'labone', password: 'short', confirmPassword: 'short', reauthPassword: 'StrongPassword123!' },
    });
    assert.equal(weakLab.status, 400);
    assert.match(weakLab.json.error, /10 characters/);

    const badEmailLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: { fullName: 'Lab', username: 'labone', email: 'not-an-email', password: 'ValidLabPassword1!', confirmPassword: 'ValidLabPassword1!', reauthPassword: 'StrongPassword123!' },
    });
    assert.equal(badEmailLab.status, 400);
    assert.match(badEmailLab.json.error, /email/i);

    const okLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: { fullName: 'Lab One', username: 'labone', password: 'ValidLabPassword1!', confirmPassword: 'ValidLabPassword1!', reauthPassword: 'StrongPassword123!' },
    });
    assert.equal(okLab.status, 201);
    const labId = okLab.json.user.id;

    const dupLab = await httpsReq(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      token: superToken,
      body: { fullName: 'Lab Dup', username: 'labone', password: 'ValidLabPassword1!', confirmPassword: 'ValidLabPassword1!', reauthPassword: 'StrongPassword123!' },
    });
    assert.equal(dupLab.status, 409);
    assert.match(dupLab.json.error, /already exists/i);

    // 4. Edit Lab Admin & Reset Password errors
    const badEdit = await httpsReq(`${baseUrl}/api/admin/users/${labId}`, {
      method: 'PATCH',
      token: superToken,
      body: { fullName: '', email: 'bad', reauthPassword: 'StrongPassword123!' },
    });
    assert.equal(badEdit.status, 400);

    const badReset = await httpsReq(`${baseUrl}/api/admin/users/${labId}/reset-password`, {
      method: 'POST',
      token: superToken,
      body: { newPassword: 'weak', confirmPassword: 'weak', reauthPassword: 'StrongPassword123!' },
    });
    assert.equal(badReset.status, 400);

    // 5. Add Computer validation errors
    const badIp = await httpsReq(`${baseUrl}/api/computers/manual`, {
      method: 'POST',
      token: superToken,
      body: { hostname: 'PC-VAL-1', ipAddress: '999.999.0.1', groupId: 'Row A' },
    });
    assert.equal(badIp.status, 400);
    assert.match(badIp.json.error, /IPv4/i);

    const okPc = await httpsReq(`${baseUrl}/api/computers/manual`, {
      method: 'POST',
      token: superToken,
      body: { hostname: 'PC-VAL-1', ipAddress: '192.168.0.101', groupId: 'Row A' },
    });
    assert.equal(okPc.status, 201);

    const dupPc = await httpsReq(`${baseUrl}/api/computers/manual`, {
      method: 'POST',
      token: superToken,
      body: { hostname: 'PC-VAL-1', ipAddress: '192.168.0.102', groupId: 'Row A' },
    });
    assert.equal(dupPc.status, 409);

    // 6. Add Student validation errors
    const badStu = await httpsReq(`${baseUrl}/api/students`, {
      method: 'POST',
      token: superToken,
      body: {
        admissionNumber: '',
        studentName: 'Arun',
        className: '6',
        section: 'A',
        username: 'arun6a',
        temporaryPassword: 'abc',
        confirmPassword: 'xyz',
        assignedComputerId: okPc.json.computer.id,
      },
    });
    assert.equal(badStu.status, 400);
  } finally {
    await srv.stop();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore transient Windows cleanup lock
    }
  }
});
