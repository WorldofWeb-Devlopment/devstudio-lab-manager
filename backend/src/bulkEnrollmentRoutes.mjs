import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { sha256Hex } from './db.mjs';
import { buildZipBuffer } from './zipBuilder.mjs';

function isValidIpv4(ip) {
  return net.isIPv4(String(ip ?? '').trim());
}

function isValidHostname(name) {
  const clean = String(name ?? '').trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(clean);
}

function mapBatchRow(row, downloadAvailable) {
  const isExpired = row.status === 'active' && new Date(row.expires_at).getTime() <= Date.now();
  const status = isExpired ? 'expired' : row.status;
  return {
    id: row.id,
    label: row.label,
    tokenPreview: row.token_preview,
    maxComputers: row.max_computers,
    usedCount: row.used_count,
    expiresAtIso: row.expires_at,
    status,
    packageAvailable: status === 'active' && Boolean(downloadAvailable),
    createdBy: row.created_by,
    createdAtIso: row.created_at,
    cancelledAtIso: row.cancelled_at,
  };
}

/**
 * Registers time-limited, approval-gated Bulk Enrollment routes & Bulk Approve/Reject routes.
 * - Batch tokens are stored ONLY as SHA-256 hashes in SQLite.
 * - Raw batch token lives strictly in RAM for package download until expiry, cancel, or server restart.
 * - Every enrolled device receives a unique deviceUuid + deviceToken and MUST be approved by an admin.
 */
export function createBulkEnrollmentHandler({
  store,
  config,
  tlsInfo,
  readJsonBody,
  sendJson,
  requireAdmin,
  requirePermission,
  enrollRateLimit,
}) {
  const db = store.raw;
  const outputDir = path.dirname(config.clientExePath);
  const setupExePath = path.join(outputDir, 'SMBM-Lab-Setup.exe');

  // RAM-ONLY map: batchId -> { rawToken, expiresAtMs } (never persisted in SQLite or logs!)
  const ramBatchTokens = new Map();

  function sweepExpiredBatches() {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    for (const [batchId, entry] of ramBatchTokens.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        entry.rawToken = '';
        ramBatchTokens.delete(batchId);
      }
    }

    const expired = db
      .prepare(`SELECT id, label FROM enrollment_batches WHERE status = 'active' AND expires_at <= ?`)
      .all(nowIso);
    for (const b of expired) {
      ramBatchTokens.delete(b.id);
      db.prepare(`UPDATE enrollment_batches SET status = 'expired' WHERE id = ?`).run(b.id);
      store.log({
        actorName: 'Enrollment Gateway',
        actorRole: 'SYSTEM',
        category: 'enrollment',
        action: 'BULK_BATCH_EXPIRED',
        outcome: 'partial',
        summary: `Bulk enrollment batch "${b.label}" expired automatically.`,
        metadata: { batchId: b.id },
      });
    }
  }

  function approveSingleRequest(reqId, admin, groupId) {
    const enr = db.prepare('SELECT * FROM enrollment_requests WHERE id = ?').get(reqId);
    if (!enr) return { requestId: reqId, status: 'failed', message: 'Request not found.' };
    if (enr.status !== 'pending') {
      return { requestId: reqId, hostname: enr.hostname, status: 'failed', message: `Already ${enr.status}.` };
    }

    const existingHost = db.prepare('SELECT * FROM computers WHERE hostname = ?').get(enr.hostname);
    const nowIso = new Date().toISOString();
    let computerId;

    db.exec('BEGIN IMMEDIATE;');
    try {
      if (existingHost) {
        computerId = existingHost.id;
        db.prepare(
          `UPDATE computers
           SET ip_address = ?, group_id = ?, source = 'windows_client', enrollment_status = 'enrolled',
               device_uuid = ?, device_token_hash = ?, public_key_fingerprint = ?,
               windows_version = ?, client_version = ?, online_status = 'online',
               last_connected_at = ?, last_heartbeat_at = ?, enrolled_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          enr.ip_address,
          groupId,
          enr.device_uuid,
          enr.pending_token_hash,
          enr.public_key_fingerprint,
          enr.windows_version,
          enr.client_version,
          nowIso,
          nowIso,
          nowIso,
          nowIso,
          existingHost.id,
        );
      } else {
        computerId = `pc-${crypto.randomBytes(6).toString('hex')}`;
        db.prepare(
          `INSERT INTO computers
           (id, hostname, ip_address, group_id, source, enrollment_status, device_uuid, device_token_hash,
            public_key_fingerprint, windows_version, client_version, online_status, last_connected_at,
            last_heartbeat_at, enrolled_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'windows_client', 'enrolled', ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?)`,
        ).run(
          computerId,
          enr.hostname,
          enr.ip_address,
          groupId,
          enr.device_uuid,
          enr.pending_token_hash,
          enr.public_key_fingerprint,
          enr.windows_version,
          enr.client_version,
          nowIso,
          nowIso,
          nowIso,
          nowIso,
          nowIso,
        );
      }

      db.prepare(
        `UPDATE enrollment_requests SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ?`,
      ).run(nowIso, admin.fullName, reqId);
      db.exec('COMMIT;');
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      return { requestId: reqId, hostname: enr.hostname, status: 'failed', message: err.message };
    }

    store.log({
      actorName: admin.fullName,
      actorRole: admin.role,
      category: 'enrollment',
      action: 'ENROLLMENT_APPROVED',
      targetComputer: enr.hostname,
      outcome: 'success',
      summary: `Approved Windows client ${enr.hostname} (${enr.ip_address} · ${enr.windows_version}).`,
      metadata: {
        requestId: reqId,
        computerId,
        deviceUuid: enr.device_uuid,
        batchId: enr.enrollment_batch_id ?? null,
        groupId,
      },
    });
    return { requestId: reqId, hostname: enr.hostname, computerId, status: 'approved', message: 'Approved.' };
  }

  function rejectSingleRequest(reqId, admin, notes) {
    const enr = db.prepare('SELECT * FROM enrollment_requests WHERE id = ?').get(reqId);
    if (!enr) return { requestId: reqId, status: 'failed', message: 'Request not found.' };
    if (enr.status !== 'pending') {
      return { requestId: reqId, hostname: enr.hostname, status: 'failed', message: `Already ${enr.status}.` };
    }
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE enrollment_requests SET status = 'rejected', reviewed_at = ?, reviewed_by = ?, notes = ? WHERE id = ?`,
    ).run(nowIso, admin.fullName, notes, reqId);

    store.log({
      actorName: admin.fullName,
      actorRole: admin.role,
      category: 'enrollment',
      action: 'ENROLLMENT_REJECTED',
      targetComputer: enr.hostname,
      outcome: 'success',
      summary: `Rejected enrollment request from ${enr.hostname}: ${notes}`,
      metadata: { requestId: reqId, deviceUuid: enr.device_uuid, batchId: enr.enrollment_batch_id ?? null },
    });
    return { requestId: reqId, hostname: enr.hostname, status: 'rejected', message: 'Rejected.' };
  }

  async function handle(req, res, pathname, method, remoteIp) {
    sweepExpiredBatches();

    // --- Client Bulk Enrollment (Time-Limited Batch Token -> Pending Admin Approval) ---
    if (method === 'POST' && pathname === '/api/client/enroll-bulk') {
      if (!enrollRateLimit(remoteIp)) {
        return sendJson(res, 429, { error: 'Too many enrollment attempts. Please wait a minute.' });
      }
      const body = await readJsonBody(req);
      const batchId = String(body.batchId ?? '').trim();
      const batchToken = String(body.batchToken ?? '').trim();
      const hostname = String(body.hostname ?? '').trim();
      const ipAddress = String(body.ipAddress ?? remoteIp.replace(/^::ffff:/, '')).trim();
      const windowsVersion = String(body.windowsVersion ?? 'Windows 11 Pro').trim().slice(0, 120);
      const clientVersion = String(body.clientVersion ?? '1.0.0').trim().slice(0, 32);
      const publicKeyFingerprint = body.publicKeyFingerprint
        ? String(body.publicKeyFingerprint).trim().slice(0, 120)
        : null;

      if (!batchId || !batchToken) {
        return sendJson(res, 401, { error: 'Missing bulk enrollment batch credentials.' });
      }
      if (!isValidHostname(hostname)) {
        return sendJson(res, 400, { error: 'Valid computer name is required.' });
      }
      if (!isValidIpv4(ipAddress)) {
        return sendJson(res, 400, { error: 'Valid IPv4 address is required.' });
      }

      const tokenHash = sha256Hex(batchToken);
      const nowIso = new Date().toISOString();
      const requestId = `enr-${crypto.randomBytes(6).toString('hex')}`;
      const deviceUuid = `dev-${crypto.randomUUID()}`;
      const rawDeviceToken = crypto.randomBytes(32).toString('hex');
      const pendingTokenHash = sha256Hex(rawDeviceToken);

      db.exec('BEGIN IMMEDIATE;');
      try {
        const batch = db.prepare('SELECT * FROM enrollment_batches WHERE id = ?').get(batchId);
        if (!batch || batch.token_hash !== tokenHash) {
          db.exec('ROLLBACK;');
          store.log({
            actorName: hostname,
            actorRole: 'CLIENT',
            category: 'enrollment',
            action: 'BULK_ENROLLMENT_UNAUTHORIZED',
            targetComputer: hostname,
            outcome: 'failed',
            summary: `Rejected unauthorized bulk enrollment attempt from ${hostname} (${ipAddress}).`,
            metadata: { batchId },
          });
          return sendJson(res, 401, { error: 'Invalid bulk enrollment batch credential.' });
        }
        if (batch.status === 'cancelled') {
          db.exec('ROLLBACK;');
          return sendJson(res, 403, { error: 'This enrollment batch has been cancelled by the administrator.' });
        }
        if (batch.status === 'expired' || batch.expires_at <= nowIso) {
          db.prepare(`UPDATE enrollment_batches SET status = 'expired' WHERE id = ?`).run(batch.id);
          db.exec('COMMIT;');
          return sendJson(res, 410, { error: 'This bulk enrollment batch has expired.' });
        }
        if (batch.status === 'exhausted' || batch.used_count >= batch.max_computers) {
          db.exec('ROLLBACK;');
          return sendJson(res, 409, { error: `Batch limit reached (${batch.max_computers} computers).` });
        }

        // Prevent duplicate enrollment (already enrolled hostname, pending request, or rejected in this batch)
        const enrolledDup = db
          .prepare(`SELECT id, hostname FROM computers WHERE LOWER(hostname) = LOWER(?) AND enrollment_status = 'enrolled'`)
          .get(hostname);
        if (enrolledDup) {
          db.exec('ROLLBACK;');
          return sendJson(res, 409, {
            code: 'ALREADY_ENROLLED',
            error: `Computer "${hostname}" is already enrolled and approved.`,
          });
        }

        const pendingDup = db
          .prepare(
            `SELECT id FROM enrollment_requests
             WHERE status = 'pending' AND (LOWER(hostname) = LOWER(?) OR (? IS NOT NULL AND public_key_fingerprint = ?))`,
          )
          .get(hostname, publicKeyFingerprint, publicKeyFingerprint);
        if (pendingDup) {
          db.exec('ROLLBACK;');
          return sendJson(res, 409, {
            code: 'DUPLICATE_PENDING',
            error: `A pending enrollment request already exists for "${hostname}".`,
          });
        }

        const rejectedDup = db
          .prepare(
            `SELECT id FROM enrollment_requests
             WHERE enrollment_batch_id = ? AND status = 'rejected' AND LOWER(hostname) = LOWER(?)`,
          )
          .get(batch.id, hostname);
        if (rejectedDup) {
          db.exec('ROLLBACK;');
          return sendJson(res, 403, {
            code: 'DEVICE_REJECTED',
            error: `Computer "${hostname}" was rejected for this enrollment batch.`,
          });
        }

        const nextUsed = batch.used_count + 1;
        const nextStatus = nextUsed >= batch.max_computers ? 'exhausted' : 'active';
        db.prepare(`UPDATE enrollment_batches SET used_count = ?, status = ? WHERE id = ?`).run(
          nextUsed,
          nextStatus,
          batch.id,
        );
        if (nextStatus === 'exhausted') {
          ramBatchTokens.delete(batch.id);
        }

        db.prepare(
          `INSERT INTO enrollment_requests
           (id, hostname, ip_address, windows_version, client_version, device_uuid, pending_token_hash,
            public_key_fingerprint, enrollment_code_id, enrollment_batch_id, status, requested_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'pending', ?)`,
        ).run(
          requestId,
          hostname,
          ipAddress,
          windowsVersion,
          clientVersion,
          deviceUuid,
          pendingTokenHash,
          publicKeyFingerprint,
          batch.id,
          nowIso,
        );

        db.exec('COMMIT;');
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }

      store.log({
        actorName: hostname,
        actorRole: 'CLIENT',
        category: 'enrollment',
        action: 'BULK_ENROLLMENT_REQUESTED',
        targetComputer: hostname,
        outcome: 'partial',
        summary: `Incoming bulk enrollment request from ${hostname} (${ipAddress}, ${windowsVersion}) — pending admin approval.`,
        metadata: { requestId, batchId, deviceUuid, publicKeyFingerprint, autoApproved: false },
      });

      return sendJson(res, 202, {
        requestId,
        deviceUuid,
        deviceToken: rawDeviceToken,
        status: 'pending',
        pollIntervalSeconds: 5,
        heartbeatIntervalSeconds: store.getSetting('heartbeatIntervalSeconds', config.defaultHeartbeatIntervalSeconds),
        message: 'Bulk enrollment request submitted. Waiting for administrator approval.',
      });
    }

    // --- Admin Batch Management ---
    if (method === 'GET' && pathname === '/api/enrollment/batches') {
      const admin = requirePermission(req, res, 'computers.bulk_enroll');
      if (!admin) return true;
      const rows = db.prepare('SELECT * FROM enrollment_batches ORDER BY created_at DESC').all();
      return sendJson(res, 200, {
        batches: rows.map((r) => mapBatchRow(r, ramBatchTokens.has(r.id) && fs.existsSync(setupExePath))),
        setupExeAvailable: fs.existsSync(setupExePath),
      });
    }

    if (method === 'POST' && pathname === '/api/enrollment/batches') {
      const admin = requirePermission(req, res, 'computers.bulk_enroll');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const label = String(body.label ?? 'School Lab Batch').trim().slice(0, 80) || 'School Lab Batch';
      const maxComputers = Math.max(1, Math.min(200, Math.floor(Number(body.maxComputers ?? 36))));
      const ttlMinutes = Math.max(5, Math.min(24 * 60, Math.floor(Number(body.ttlMinutes ?? 120))));

      const id = `batch-${crypto.randomBytes(5).toString('hex')}`;
      const rawToken = `SMBM-BLK-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
      const tokenHash = sha256Hex(rawToken);
      const tokenPreview = `${rawToken.slice(0, 12)}-••••-${rawToken.slice(-4)}`;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtMs = nowMs + ttlMinutes * 60_000;
      const expiresAtIso = new Date(expiresAtMs).toISOString();

      db.prepare(
        `INSERT INTO enrollment_batches
         (id, label, token_hash, token_preview, max_computers, used_count, expires_at, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, 'active', ?, ?)`,
      ).run(id, label, tokenHash, tokenPreview, maxComputers, expiresAtIso, admin.fullName, nowIso);

      // Hold raw batch token strictly in RAM until expiry/cancel/restart for package download
      ramBatchTokens.set(id, { rawToken, expiresAtMs });

      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'enrollment',
        action: 'BULK_BATCH_CREATED',
        outcome: 'success',
        summary: `Created bulk enrollment batch "${label}" (max ${maxComputers} PCs, expires in ${ttlMinutes}m). Raw token not stored in DB.`,
        metadata: { batchId: id, maxComputers, ttlMinutes, expiresAtIso, rawTokenStored: false },
      });

      const row = db.prepare('SELECT * FROM enrollment_batches WHERE id = ?').get(id);
      return sendJson(res, 201, {
        batch: mapBatchRow(row, fs.existsSync(setupExePath)),
        packageUrl: `/api/enrollment/batches/${id}/package`,
      });
    }

    const pkgMatch = pathname.match(/^\/api\/enrollment\/batches\/([^/]+)\/package$/);
    if (method === 'GET' && pkgMatch) {
      const admin = requirePermission(req, res, 'computers.bulk_enroll');
      if (!admin) return true;
      const batchId = decodeURIComponent(pkgMatch[1]);
      const batch = db.prepare('SELECT * FROM enrollment_batches WHERE id = ?').get(batchId);
      if (!batch) return sendJson(res, 404, { error: 'Enrollment batch not found.' });
      if (batch.status !== 'active' || batch.expires_at <= new Date().toISOString()) {
        return sendJson(res, 410, { error: `Batch is ${batch.status}. Generate a new batch to download a package.` });
      }
      const ramEntry = ramBatchTokens.get(batchId);
      if (!ramEntry) {
        return sendJson(res, 410, {
          error: 'Batch package token is no longer held in server RAM (e.g., server restarted). Generate a fresh batch.',
        });
      }
      if (!fs.existsSync(setupExePath)) {
        return sendJson(res, 404, { error: 'SMBM-Lab-Setup.exe is not built yet.' });
      }

      // Include school-approved Ed25519 trusted publisher PUBLIC keys ONLY (never private keys!)
      const pubRows = db
        .prepare(
          `SELECT publisher_id, public_key_pem FROM software_update_trusted_publishers
           WHERE is_active = 1 ORDER BY publisher_id ASC`,
        )
        .all();
      const trustedPublishersMap = {};
      for (const row of pubRows) {
        const pem = String(row.public_key_pem ?? '').trim();
        if (pem.includes('BEGIN PUBLIC KEY') && !/PRIVATE KEY/i.test(pem)) {
          trustedPublishersMap[row.publisher_id] = pem;
        }
      }
      const trustedPublisherIds = Object.keys(trustedPublishersMap);

      const deploymentConfig = JSON.stringify(
        {
          mode: 'bulk',
          batchId: batch.id,
          batchName: batch.label,
          batchToken: ramEntry.rawToken,
          maxComputers: batch.max_computers,
          expiresAtIso: batch.expires_at,
          serverUrl: config.publicServerUrl,
          certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? '',
          requiresAdminApproval: true,
          liveAccountProvisioningDefault: false,
          trustedPublisherIds,
          trustedPublisherCount: trustedPublisherIds.length,
        },
        null,
        2,
      );

      const trustedPublishersJson = JSON.stringify(trustedPublishersMap, null, 2);

      const readmeTxt = [
        'SMBM LAB MANAGER — Bulk Deployment Package',
        '==========================================',
        `Batch Name : ${batch.label}`,
        `Max PCs    : ${batch.max_computers}`,
        `Expires At : ${batch.expires_at}`,
        `Server URL : ${config.publicServerUrl}`,
        `TLS Pin    : ${tlsInfo?.fingerprintSha256 ?? '(none)'}`,
        `Publishers : ${trustedPublisherIds.length > 0 ? trustedPublisherIds.join(', ') : '(none configured yet)'}`,
        '',
        'Instructions (on each authorized Windows 11 Pro student PC):',
        '1. Extract ALL files from this ZIP into a temporary folder.',
        '2. Run SMBM-Lab-Setup.exe (approve normal Windows UAC prompt).',
        '3. Click Welcome -> Install -> Finish (no IP or pin typing required!).',
        '4. Approve each incoming PC from Admin Dashboard -> Computers.',
        '',
        'Notes:',
        '- This batch token is time-limited and requires admin approval for every device.',
        '- Only Ed25519 PUBLIC verification keys are bundled (NEVER private signing keys).',
        '- Live Windows local account provisioning remains DISABLED by default.',
        '- Delete this package folder after deployment completes.',
        '',
      ].join('\r\n');

      const exeBuffer = fs.readFileSync(setupExePath);
      const zipEntries = [
        { name: 'SMBM-Lab-Setup.exe', data: exeBuffer },
        { name: 'deployment-config.json', data: deploymentConfig },
        { name: 'README-DEPLOY.txt', data: readmeTxt },
      ];
      if (trustedPublisherIds.length > 0) {
        zipEntries.push({ name: 'trusted-publishers.json', data: trustedPublishersJson });
      }
      const zipBuffer = buildZipBuffer(zipEntries);

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Content-Disposition', `attachment; filename="SMBM-Lab-Bulk-${batch.id}.zip"`);
      res.end(zipBuffer);
      return true;
    }

    const cancelMatch = pathname.match(/^\/api\/enrollment\/batches\/([^/]+)\/cancel$/);
    if (method === 'POST' && cancelMatch) {
      const admin = requirePermission(req, res, 'computers.bulk_enroll');
      if (!admin) return true;
      const batchId = decodeURIComponent(cancelMatch[1]);
      const batch = db.prepare('SELECT * FROM enrollment_batches WHERE id = ?').get(batchId);
      if (!batch) return sendJson(res, 404, { error: 'Enrollment batch not found.' });
      if (batch.status !== 'active') {
        return sendJson(res, 409, { error: `Batch is already ${batch.status}.` });
      }
      const nowIso = new Date().toISOString();
      const entry = ramBatchTokens.get(batchId);
      if (entry) {
        entry.rawToken = '';
        ramBatchTokens.delete(batchId);
      }
      db.prepare(`UPDATE enrollment_batches SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(
        nowIso,
        batchId,
      );
      store.log({
        actorName: admin.fullName,
        actorRole: admin.role,
        category: 'enrollment',
        action: 'BULK_BATCH_CANCELLED',
        outcome: 'success',
        summary: `Cancelled bulk enrollment batch "${batch.label}" (${batch.used_count}/${batch.max_computers} used).`,
        metadata: { batchId },
      });
      const updated = db.prepare('SELECT * FROM enrollment_batches WHERE id = ?').get(batchId);
      return sendJson(res, 200, { batch: mapBatchRow(updated, false) });
    }

    // --- Bulk Approval / Rejection ---
    if (method === 'POST' && pathname === '/api/enrollment/requests/bulk-approve') {
      const admin = requirePermission(req, res, 'computers.bulk_enroll');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (body.confirmReviewed !== true) {
        return sendJson(res, 400, { error: 'Administrator confirmation after reviewing device identities is required.' });
      }
      const requestIds = Array.isArray(body.requestIds) ? body.requestIds.filter(Boolean) : [];
      if (requestIds.length === 0) return sendJson(res, 400, { error: 'Select at least one enrollment request.' });
      const groupId = String(body.groupId ?? 'Enrolled Lab').trim() || 'Enrolled Lab';

      const results = requestIds.map((id) => approveSingleRequest(String(id), admin, groupId));
      const approvedCount = results.filter((r) => r.status === 'approved').length;
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'BULK_ENROLLMENT_APPROVED',
        outcome: approvedCount > 0 ? 'success' : 'partial',
        summary: `Bulk-approved ${approvedCount}/${results.length} enrollment request(s).`,
      });
      return sendJson(res, 200, { ok: true, approvedCount, total: results.length, results });
    }

    if (method === 'POST' && pathname === '/api/enrollment/requests/bulk-reject') {
      const admin = requirePermission(req, res, 'computers.bulk_enroll');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (body.confirmReviewed !== true) {
        return sendJson(res, 400, { error: 'Administrator confirmation after reviewing device identities is required.' });
      }
      const requestIds = Array.isArray(body.requestIds) ? body.requestIds.filter(Boolean) : [];
      if (requestIds.length === 0) return sendJson(res, 400, { error: 'Select at least one enrollment request.' });
      const notes = body.notes ? String(body.notes).trim().slice(0, 200) : 'Rejected in bulk review';

      const results = requestIds.map((id) => rejectSingleRequest(String(id), admin, notes));
      const rejectedCount = results.filter((r) => r.status === 'rejected').length;
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'BULK_ENROLLMENT_REJECTED',
        outcome: rejectedCount > 0 ? 'success' : 'partial',
        summary: `Bulk-rejected ${rejectedCount}/${results.length} enrollment request(s).`,
      });
      return sendJson(res, 200, { ok: true, rejectedCount, total: results.length, results });
    }

    return false;
  }

  return {
    handle,
    sweepExpiredBatches,
    ramTokenCount: () => ramBatchTokens.size,
  };
}
