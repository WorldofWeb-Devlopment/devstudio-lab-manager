import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { createEnrollmentServer } from '../backend/src/server.mjs';

function httpsReq(urlStr, { method = 'GET', body, rawBuf, headers = {}, token } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = rawBuf ? rawBuf : body !== undefined ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        rejectUnauthorized: false,
        headers: {
          ...(rawBuf ? { 'Content-Type': 'application/octet-stream' } : payload ? { 'Content-Type': 'application/json' } : {}),
          ...(payload ? { 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const ct = String(res.headers['content-type'] || '');
          let json = null;
          if (ct.includes('application/json')) {
            try { json = JSON.parse(buf.toString('utf8')); } catch { json = null; }
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('v1.4.0 File & Folder Share + Zero-Password Student Work Collection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-v140-iso-'));
  const srv = createEnrollmentServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(tmpDir, 'smbm-v140.sqlite'),
    certDir: path.join(tmpDir, 'certs'),
    backupDir: path.join(tmpDir, 'backups'),
    updatesDir: path.join(tmpDir, 'updates'),
    softwareRepoDir: path.join(tmpDir, 'software-repo'),
    sharedFilesDir: path.join(tmpDir, 'shared-files'),
    collectedWorkDir: path.join(tmpDir, 'collected-work'),
  });
  const info = await srv.start();
  const baseUrl = `https://127.0.0.1:${info.port}`;

  try {
    // 1. Health version === 1.4.0
    const h = await httpsReq(`${baseUrl}/api/health`);
    assert.equal(h.status, 200);
    assert.equal(h.json.version, '1.4.1');

    // 2. Setup Super Admin & enroll one simulated student PC
    const setup = await httpsReq(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      body: {
        fullName: 'Principal Super Admin',
        username: 'superv140',
        password: 'SuperPassword2026!',
        confirmPassword: 'SuperPassword2026!',
      },
    });
    const superToken = setup.json.token;

    const code = await httpsReq(`${baseUrl}/api/enrollment/codes`, {
      method: 'POST',
      token: superToken,
      body: { label: 'PC1', ttlMinutes: 30 },
    });
    const enr = await httpsReq(`${baseUrl}/api/client/enroll`, {
      method: 'POST',
      body: {
        hostname: 'LAB-PC-01',
        ipAddress: '192.168.0.111',
        windowsVersion: 'Windows 11 Pro',
        clientVersion: '1.4.0',
        enrollmentCode: code.json.oneTimeCode,
      },
    });
    const devToken = enr.json.deviceToken;
    await httpsReq(`${baseUrl}/api/enrollment/requests/${enr.json.requestId}/approve`, {
      method: 'POST',
      token: superToken,
      body: { groupId: 'Row A' },
    });

    // 3. Reject unsafe script upload (.bat)
    const badFile = await httpsReq(`${baseUrl}/api/files/share`, {
      method: 'POST',
      token: superToken,
      rawBuf: Buffer.from('echo hi'),
      headers: { 'X-File-Name': 'evil.bat', 'X-Title': 'Bad' },
    });
    assert.equal(badFile.status, 400);

    // 4. Streaming upload of teacher image (PNG bytes) with autoOpen=true
    const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.alloc(256, 0xab)]);
    const expectedSha = crypto.createHash('sha256').update(imgBytes).digest('hex').toUpperCase();
    const up = await httpsReq(`${baseUrl}/api/files/share`, {
      method: 'POST',
      token: superToken,
      rawBuf: imgBytes,
      headers: {
        'X-File-Name': encodeURIComponent('HTML-Diagram.png'),
        'X-Title': encodeURIComponent('Class 7 HTML Diagram'),
        'X-Target-Folder': 'desktop',
        'X-Auto-Open': 'true',
        'X-Extract-Zip': 'false',
      },
    });
    assert.equal(up.status, 201);
    assert.equal(up.json.sha256, expectedSha);
    assert.equal(up.json.queuedCount, 1);

    // 5. Teacher triggers "Collect Work" request for Class 7A
    const colReq = await httpsReq(`${baseUrl}/api/files/collect/request`, {
      method: 'POST',
      token: superToken,
      body: { classSection: '7A', periodLabel: 'Period 2', instructions: 'Submit index.html' },
    });
    assert.equal(colReq.status, 200);

    // 6. Student client polls /api/client/files/next -> gets BOTH shared file & collect request
    const next = await httpsReq(`${baseUrl}/api/client/files/next`, { token: devToken });
    assert.equal(next.status, 200);
    assert.equal(next.json.hasFile, 'true');
    assert.equal(next.json.fileName, 'HTML-Diagram.png');
    assert.equal(next.json.autoOpen, 'true');
    assert.equal(next.json.hasCollectRequest, 'true');
    assert.equal(next.json.collectClassSection, '7A');

    // Download & verify SHA-256
    const dl = await httpsReq(`${baseUrl}${next.json.downloadPath}`, { token: devToken });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['x-checksum-sha256'], expectedSha);
    assert.deepEqual(dl.buf, imgBytes);

    // Report delivered
    const rep = await httpsReq(`${baseUrl}/api/client/files/${next.json.packageId}/report`, {
      method: 'POST',
      token: devToken,
      body: { status: 'delivered', message: 'Saved to Desktop\\Lab Files' },
    });
    assert.equal(rep.status, 200);

    // 7. Two different students submit work from SAME PC (no password!)
    const arunWork = Buffer.from('<h1>Arun 7A Project</h1>');
    const priyaWork = Buffer.from('<h1>Priya 6A Project</h1>');

    const sub1 = await httpsReq(`${baseUrl}/api/client/files/submit`, {
      method: 'POST',
      token: devToken,
      rawBuf: arunWork,
      headers: {
        'X-Student-Name': encodeURIComponent('Arun'),
        'X-Class-Section': encodeURIComponent('7A'),
        'X-Period-Label': encodeURIComponent('Period 2'),
        'X-File-Name': encodeURIComponent('index.html'),
        'X-Collect-Request-Id': next.json.collectRequestId,
      },
    });
    assert.equal(sub1.status, 201);
    assert.match(sub1.json.savedFolder, /\/7A\/LAB-PC-01_Arun_/);

    const sub2 = await httpsReq(`${baseUrl}/api/client/files/submit`, {
      method: 'POST',
      token: devToken,
      rawBuf: priyaWork,
      headers: {
        'X-Student-Name': encodeURIComponent('Priya'),
        'X-Class-Section': encodeURIComponent('6A'),
        'X-File-Name': encodeURIComponent('project.html'),
      },
    });
    assert.equal(sub2.status, 201);
    assert.match(sub2.json.savedFolder, /\/6A\/LAB-PC-01_Priya_/);

    // 8. Overview filter by classSection=7A returns only Arun's file
    const ov7A = await httpsReq(`${baseUrl}/api/files/overview?classSection=7A`, { token: superToken });
    assert.equal(ov7A.status, 200);
    assert.equal(ov7A.json.submissions.length, 1);
    assert.equal(ov7A.json.submissions[0].studentName, 'Arun');
    assert.equal(ov7A.json.sharedFiles[0].counts.delivered, 1);
    assert.ok(ov7A.json.storage.totalBytes > 0);

    // 9. Download All as ZIP works cleanly
    const zipRes = await httpsReq(`${baseUrl}/api/files/submissions/download-zip`, { token: superToken });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers['content-type'], 'application/zip');
    assert.deepEqual(zipRes.buf.subarray(0, 4), Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    // 10. Clear submissions & verify cleanup
    const clr = await httpsReq(`${baseUrl}/api/files/submissions/clear`, {
      method: 'POST',
      token: superToken,
      body: { olderThanDays: 0 },
    });
    assert.equal(clr.status, 200);
    assert.equal(clr.json.deletedCount, 2);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
