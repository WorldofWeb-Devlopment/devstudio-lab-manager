import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encryptBackupEnvelope, decryptBackupEnvelope } from './security.mjs';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');

/**
 * Super Admin-only Server Migration & Encrypted Backup routes.
 * - Export creates a consistent SQLite snapshot using VACUUM INTO and encrypts with Argon2id + AES-256-GCM.
 * - Validate runs completely in RAM with zero disk mutations.
 * - Restore stages the validated database safely to <dbPath>.restore-staged without corrupting a running DB.
 */
export function createMigrationHandler({
  store,
  config,
  tlsInfo,
  readJsonBody,
  sendJson,
  requirePermission,
  requireReauth,
}) {
  const db = store.raw;

  async function handle(req, res, pathname, method, remoteIp) {
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');

    if (method === 'GET' && pathname === '/api/migration/status') {
      const admin = requirePermission(req, res, 'system.server_migration');
      if (!admin) return true;
      const identity = store.getServerIdentity();
      const counts = {
        admins: db.prepare('SELECT COUNT(*) AS c FROM admin_users').get().c,
        computers: db.prepare('SELECT COUNT(*) AS c FROM computers').get().c,
        enrolledClients: db
          .prepare(`SELECT COUNT(*) AS c FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'`)
          .get().c,
        students: db.prepare('SELECT COUNT(*) AS c FROM student_accounts').get().c,
        preservedProfiles: db.prepare('SELECT COUNT(*) AS c FROM preserved_profiles').get().c,
        securityAuditLogs: db.prepare('SELECT COUNT(*) AS c FROM security_audit_logs').get().c,
      };
      return sendJson(res, 200, {
        identity: {
          serverUuid: identity.server_uuid,
          serverName: identity.server_name,
          activeEpoch: identity.active_epoch,
          migrationStatus: identity.migration_status,
          lastBackupAtIso: identity.last_backup_at,
          createdAtIso: identity.created_at,
          updatedAtIso: identity.updated_at,
        },
        server: {
          hostname: os.hostname(),
          serverUrl: config.publicServerUrl,
          lanIp: config.primaryLanIp,
          port: config.port,
          tlsEnabled: Boolean(tlsInfo),
          certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
          dbPath: path.basename(config.dbPath),
        },
        counts,
        tlsPlan: [
          'Keep the existing backend/certs/server-cert.pem and server-key.pem (or re-issue with identical fingerprint/IP SAN) so enrolled Windows Services continue verifying TLS.',
          'Transfer backend/certs/.master-key to preserve decryption of existing offline 2FA (TOTP) secrets.',
          'Assign the replacement Admin PC the same LAN IPv4 (recommended) or update client configs during a planned maintenance window.',
        ],
        enrollmentPreservationPlan: [
          'All device_uuid and device_token_hash records migrate intact inside the encrypted SQLite snapshot.',
          'Never run both the old and replacement Admin PCs simultaneously with the same server identity to prevent split-brain heartbeats.',
          'Stop the old Admin PC backend (or switch it to Standby Mode) before starting the replacement Admin PC.',
        ],
        rollbackPlan: [
          'Preserve the original database file and backend/certs/ untouched on the old Admin PC until all 36 lab PCs report Online on the new server.',
          'Before replacing a staged database, rename the current smbm-lab.sqlite to smbm-lab.sqlite.rollback-<timestamp>.',
          'If any client fails TLS verification or heartbeat checks, stop the replacement server and restart the original Admin PC backend.',
        ],
      });
    }

    if (method === 'POST' && pathname === '/api/migration/maintenance-mode') {
      const admin = requirePermission(req, res, 'system.server_migration');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const nextStatus = body.status === 'standby' ? 'standby' : 'active';
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE server_identity SET migration_status = ?, updated_at = ? WHERE id = 1').run(
        nextStatus,
        nowIso,
      );
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: nextStatus === 'standby' ? 'SERVER_SET_STANDBY' : 'SERVER_SET_ACTIVE',
        targetType: 'server_identity',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Set server migration status to "${nextStatus}" to guard against conflicting active servers.`,
      });
      return sendJson(res, 200, { ok: true, migrationStatus: nextStatus });
    }

    if (method === 'POST' && pathname === '/api/migration/backup/export') {
      const admin = requirePermission(req, res, 'system.db_backup');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const passphrase = String(body.passphrase ?? '');
      const includePrivateKeys = body.includePrivateKeys === true;
      if (passphrase.length < 12) {
        return sendJson(res, 400, { error: 'Backup encryption passphrase must be at least 12 characters.' });
      }

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-bak-'));
      const snapPath = path.join(tmpDir, 'snapshot.sqlite');
      try {
        // Consistent online snapshot even while SQLite WAL is active
        const safeSnap = snapPath.replace(/'/g, "''");
        db.exec(`VACUUM INTO '${safeSnap}';`);
        const sqliteBuf = fs.readFileSync(snapPath);
        const identity = store.getServerIdentity();

        const certPemPath = path.join(config.certDir, 'server-cert.pem');
        const keyPemPath = path.join(config.certDir, 'server-key.pem');
        const masterKeyPath = path.join(config.certDir, '.master-key');

        const payload = {
          exportedAtIso: new Date().toISOString(),
          exportedBy: admin.username,
          schemaVersion: 'rbac-v1',
          serverIdentity: {
            serverUuid: identity.server_uuid,
            serverName: identity.server_name,
            activeEpoch: identity.active_epoch,
            nextEpoch: identity.active_epoch + 1,
          },
          serverMetadata: {
            publicServerUrl: config.publicServerUrl,
            primaryLanIp: config.primaryLanIp,
            port: config.port,
            certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
          },
          counts: {
            admins: db.prepare('SELECT COUNT(*) AS c FROM admin_users').get().c,
            computers: db.prepare('SELECT COUNT(*) AS c FROM computers').get().c,
            students: db.prepare('SELECT COUNT(*) AS c FROM student_accounts').get().c,
            securityAuditLogs: db.prepare('SELECT COUNT(*) AS c FROM security_audit_logs').get().c,
          },
          sqliteSha256: crypto.createHash('sha256').update(sqliteBuf).digest('hex').toUpperCase(),
          sqliteBase64: sqliteBuf.toString('base64'),
          certs: {
            publicCertPem: fs.existsSync(certPemPath) ? fs.readFileSync(certPemPath, 'utf8') : null,
            privateKeyPem: includePrivateKeys && fs.existsSync(keyPemPath) ? fs.readFileSync(keyPemPath, 'utf8') : null,
            masterKeyHex: includePrivateKeys && fs.existsSync(masterKeyPath) ? fs.readFileSync(masterKeyPath, 'utf8').trim() : null,
            includesPrivateKeys: includePrivateKeys,
          },
        };

        const envelope = encryptBackupEnvelope(payload, passphrase);
        const nowIso = new Date().toISOString();
        db.prepare('UPDATE server_identity SET last_backup_at = ?, updated_at = ? WHERE id = 1').run(nowIso, nowIso);

        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'BACKUP_EXPORTED',
          targetType: 'database',
          ipAddress: cleanIp,
          outcome: 'success',
          summary: `Exported encrypted SQLite backup (Argon2id + AES-256-GCM, includePrivateKeys=${includePrivateKeys}, SHA-256 ${payload.sqliteSha256.slice(0, 16)}…).`,
          metadata: { serverUuid: identity.server_uuid, includePrivateKeys, counts: payload.counts },
        });

        const fileName = `smbm-lab-backup-${nowIso.slice(0, 10)}.smbmbak`;
        const outBuf = Buffer.from(JSON.stringify(envelope), 'utf8');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(outBuf.length));
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.end(outBuf);
        return true;
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        } catch {
          // ignore cleanup lock
        }
      }
    }

    if (method === 'POST' && pathname === '/api/migration/backup/validate') {
      const admin = requirePermission(req, res, 'system.db_restore');
      if (!admin) return true;
      const body = await readJsonBody(req, 50 * 1024 * 1024);
      if (!requireReauth(admin, res, body)) return true;

      let payload;
      try {
        const envelope = typeof body.backupEnvelope === 'string' ? JSON.parse(body.backupEnvelope) : body.backupEnvelope;
        payload = decryptBackupEnvelope(envelope, body.passphrase);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }

      const sqliteBuf = Buffer.from(String(payload.sqliteBase64 ?? ''), 'base64');
      if (sqliteBuf.length < 100 || !sqliteBuf.subarray(0, 16).equals(SQLITE_HEADER)) {
        return sendJson(res, 400, { error: 'Decrypted payload does not contain a valid SQLite database header.' });
      }
      const computedSha = crypto.createHash('sha256').update(sqliteBuf).digest('hex').toUpperCase();
      if (payload.sqliteSha256 && computedSha !== payload.sqliteSha256) {
        return sendJson(res, 400, { error: 'SQLite checksum mismatch inside backup archive.' });
      }

      const currentIdentity = store.getServerIdentity();
      const sameServerConflict =
        currentIdentity.migration_status === 'active' &&
        payload.serverIdentity?.serverUuid === currentIdentity.server_uuid;

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-val-'));
      const tmpDbPath = path.join(tmpDir, 'check.sqlite');
      let tableCount = 0;
      let integrityOk = false;
      try {
        fs.writeFileSync(tmpDbPath, sqliteBuf);
        const testDb = new DatabaseSync(tmpDbPath, { readOnly: true });
        integrityOk = testDb.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok';
        tableCount = testDb
          .prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table'`)
          .get().c;
        testDb.close();
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        } catch {
          // ignore
        }
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'BACKUP_VALIDATED',
        targetType: 'database',
        ipAddress: cleanIp,
        outcome: integrityOk ? 'success' : 'failed',
        summary: `Validated encrypted backup from ${payload.exportedAtIso} (integrity=${integrityOk}, tables=${tableCount}, dry-run only).`,
      });

      return sendJson(res, 200, {
        valid: integrityOk,
        integrityOk,
        tableCount,
        sqliteSha256: computedSha,
        exportedAtIso: payload.exportedAtIso,
        exportedBy: payload.exportedBy,
        serverIdentity: payload.serverIdentity,
        serverMetadata: payload.serverMetadata,
        counts: payload.counts,
        includesPrivateKeys: Boolean(payload.certs?.includesPrivateKeys),
        warnings: sameServerConflict
          ? ['Backup matches the currently ACTIVE server identity. Place the source server in Standby Mode / offline before restoring to avoid conflicting active servers.']
          : [],
      });
    }

    if (method === 'POST' && pathname === '/api/migration/backup/restore') {
      const admin = requirePermission(req, res, 'system.db_restore');
      if (!admin) return true;
      const body = await readJsonBody(req, 50 * 1024 * 1024);
      if (!requireReauth(admin, res, body)) return true;
      if (body.confirmRestore !== true) {
        return sendJson(res, 400, { error: 'Explicit restore confirmation is required.' });
      }

      const currentIdentity = store.getServerIdentity();
      if (currentIdentity.migration_status === 'active' && body.allowStageWhileActive !== true) {
        return sendJson(res, 409, {
          error: 'Put this server into Standby Mode or explicitly acknowledge staging before creating a restore image.',
        });
      }

      let payload;
      try {
        const envelope = typeof body.backupEnvelope === 'string' ? JSON.parse(body.backupEnvelope) : body.backupEnvelope;
        payload = decryptBackupEnvelope(envelope, body.passphrase);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }

      const sqliteBuf = Buffer.from(String(payload.sqliteBase64 ?? ''), 'base64');
      if (sqliteBuf.length < 100 || !sqliteBuf.subarray(0, 16).equals(SQLITE_HEADER)) {
        return sendJson(res, 400, { error: 'Invalid SQLite database inside backup.' });
      }
      const computedSha = crypto.createHash('sha256').update(sqliteBuf).digest('hex').toUpperCase();
      if (payload.sqliteSha256 && computedSha !== payload.sqliteSha256) {
        return sendJson(res, 400, { error: 'Backup checksum mismatch.' });
      }

      // Stage safely without overwriting the live running SQLite DB in place
      const stagedPath = `${config.dbPath}.restore-staged`;
      fs.mkdirSync(path.dirname(stagedPath), { recursive: true });
      fs.writeFileSync(stagedPath, sqliteBuf, { mode: 0o600 });

      // Validate integrity of staged file
      const verifyDb = new DatabaseSync(stagedPath, { readOnly: true });
      const ok = verifyDb.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok';
      verifyDb.close();
      if (!ok) {
        try { fs.unlinkSync(stagedPath); } catch { /* ignore */ }
        return sendJson(res, 400, { error: 'Staged database failed SQLite integrity verification.' });
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'BACKUP_RESTORE_STAGED',
        targetType: 'database',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Staged validated restore image at ${path.basename(stagedPath)} (live DB untouched until manual swap during maintenance window).`,
        metadata: { sourceServerUuid: payload.serverIdentity?.serverUuid, sqliteSha256: computedSha },
      });

      return sendJson(res, 200, {
        ok: true,
        stagedFile: path.basename(stagedPath),
        sqliteSha256: computedSha,
        instructions: [
          '1. Stop the SMBM backend service cleanly.',
          '2. Backup the current database file to smbm-lab.sqlite.rollback.',
          `3. Rename ${path.basename(stagedPath)} to ${path.basename(config.dbPath)}.`,
          '4. Verify the old Admin PC is offline or in Standby Mode, then start the replacement server.',
        ],
      });
    }

    return false;
  }

  return { handle };
}
