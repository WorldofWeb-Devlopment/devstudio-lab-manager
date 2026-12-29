import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createEnrollmentServer } from '../backend/src/server.mjs';

const execFileAsync = promisify(execFile);
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TEST_DIR, '..');
const OUTPUT_DIR = path.join(ROOT, 'installers', 'output');
const SETUP_EXE = path.join(OUTPUT_DIR, 'SMBM-Lab-Setup.exe');
const CLIENT_EXE = path.join(OUTPUT_DIR, 'SMBM-Lab-Client.exe');
const SETUP_SCRIPT = path.join(ROOT, 'installers', 'scripts', 'setup-service.ps1');
const UNINSTALL_SCRIPT = path.join(ROOT, 'installers', 'scripts', 'uninstall-service.ps1');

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

test('SMBM-Lab-Setup.exe exists, is a valid PE executable, and requests admin approval', () => {
  assert.equal(fs.existsSync(SETUP_EXE), true, 'SMBM-Lab-Setup.exe must exist inside installers/output/');
  const stat = fs.statSync(SETUP_EXE);
  assert.ok(stat.size > 500_000, `Expected full compressed Inno Setup binary, got ${stat.size} bytes`);
  const buf = fs.readFileSync(SETUP_EXE);
  assert.equal(buf[0], 0x4d); // 'M'
  assert.equal(buf[1], 0x5a); // 'Z'
  // Inno Setup compiles asInvoker in the outer PE manifest and elevates via ShellExecuteEx("runas")
  // when PrivilegesRequired=admin is set in the script (with no user override allowed).
  assert.equal(buf.includes('requestedExecutionLevel'), true, 'Installer must contain a Windows UAC manifest');
  const iss = fs.readFileSync(path.join(ROOT, 'installers', 'SMBM-Lab-Setup.iss'), 'utf8');
  assert.match(iss, /^PrivilegesRequired=admin$/m, 'Inno Setup script must enforce PrivilegesRequired=admin');
  assert.match(iss, /^PrivilegesRequiredOverridesAllowed=$/m, 'Installer must disallow overriding admin requirement');
});

test('Isolated installer fresh enrollment (via stdin code file), upgrade preservation, rollback, and safe uninstall', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-setup-iso-'));
  const installDir = path.join(tmpDir, 'App');
  const dataDir = path.join(tmpDir, 'Data');
  const dbPath = path.join(tmpDir, 'iso.sqlite');
  const certDir = path.join(tmpDir, 'certs');
  fs.mkdirSync(installDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  // Stage bundled executables into isolated install dir
  for (const name of ['SMBM-Lab-Client.exe', 'SMBM-Lab-Service.exe', 'SMBM-Lab-Tray.exe']) {
    fs.copyFileSync(path.join(OUTPUT_DIR, name), path.join(installDir, name));
  }

  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath,
    certDir,
    clientExePath: CLIENT_EXE,
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: { username: 'admin', fullName: 'Admin', password: 'AdminPassword123!' },
    });
    const adminToken = setup.json.token;

    const codeRes = await httpsReq(`${baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: adminToken,
      body: { label: 'Setup ISO Test', ttlMinutes: 15 },
    });
    const rawCode = codeRes.json.oneTimeCode;
    const codeFile = path.join(tmpDir, 'enr-code.tmp');
    fs.writeFileSync(codeFile, rawCode, 'utf8');

    // 1. Fresh install via setup-service.ps1 (IsolatedTestMode skips SCM/icacls/HKLM)
    await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      SETUP_SCRIPT,
      '-InstallDir',
      installDir,
      '-DataDir',
      dataDir,
      '-ServerUrl',
      baseUrl,
      '-ComputerName',
      'ISO-SETUP-PC',
      '-CertPin',
      info.certFingerprintSha256,
      '-EnrollmentCodeFile',
      codeFile,
      '-IsolatedTestMode',
    ]);

    // Temp code file MUST be deleted immediately
    assert.equal(fs.existsSync(codeFile), false, 'Temp enrollment code file must be deleted');

    const cfgPath = path.join(dataDir, 'device-config.json');
    assert.equal(fs.existsSync(cfgPath), true);
    const cfgRaw = fs.readFileSync(cfgPath, 'utf8');
    const cfg = JSON.parse(cfgRaw.replace(/^\uFEFF/, ''));
    assert.equal(cfg.computerName, 'ISO-SETUP-PC');
    assert.equal(cfg.enableLiveAccountProvisioning, 'false', 'Live account provisioning MUST remain disabled by default');
    assert.equal(cfgRaw.includes(rawCode), false, 'Raw enrollment code must never persist in device-config.json');

    const installLog = fs.readFileSync(path.join(dataDir, 'install.log'), 'utf8');
    assert.equal(installLog.includes(rawCode), false, 'Raw enrollment code must never appear in install.log');

    // 2. Upgrade install (blank code preserves existing device-config.json & managed-accounts.json)
    const ledgerPath = path.join(dataDir, 'managed-accounts.json');
    fs.writeFileSync(ledgerPath, 'arun6a|ADM-2026-001|2026-12-28T00:00:00Z\n', 'utf8');
    const beforeCfg = fs.readFileSync(cfgPath, 'utf8');
    const beforeLedger = fs.readFileSync(ledgerPath, 'utf8');

    await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      SETUP_SCRIPT,
      '-InstallDir',
      installDir,
      '-DataDir',
      dataDir,
      '-ServerUrl',
      baseUrl,
      '-ComputerName',
      'ISO-SETUP-PC',
      '-CertPin',
      info.certFingerprintSha256,
      '-IsolatedTestMode',
    ]);
    assert.equal(fs.readFileSync(cfgPath, 'utf8'), beforeCfg, 'Upgrade must preserve existing enrollment config');
    assert.equal(fs.readFileSync(ledgerPath, 'utf8'), beforeLedger, 'Upgrade must preserve managed-accounts.json');

    // 3. Rollback test: simulate failure after backup and verify restoration
    let failedAsExpected = false;
    try {
      await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        SETUP_SCRIPT,
        '-InstallDir',
        installDir,
        '-DataDir',
        dataDir,
        '-IsolatedTestMode',
        '-SimulateFailureAfterBackup',
      ]);
    } catch {
      failedAsExpected = true;
    }
    assert.equal(failedAsExpected, true, 'Simulated failure must return non-zero exit');
    assert.equal(fs.readFileSync(cfgPath, 'utf8'), beforeCfg, 'Rollback must restore device-config.json');
    assert.equal(fs.readFileSync(ledgerPath, 'utf8'), beforeLedger, 'Rollback must restore managed-accounts.json');
    assert.match(fs.readFileSync(path.join(dataDir, 'install.log'), 'utf8'), /Rolled back/i);

    // 4. Uninstall test: preserves student files, enrollment config, managed-accounts, and logs
    await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      UNINSTALL_SCRIPT,
      '-DataDir',
      dataDir,
      '-IsolatedTestMode',
    ]);
    assert.equal(fs.existsSync(cfgPath), true);
    assert.equal(fs.existsSync(ledgerPath), true);
    assert.match(fs.readFileSync(path.join(dataDir, 'install.log'), 'utf8'), /Preserved all student/i);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
