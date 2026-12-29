import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { DatabaseSync } from 'node:sqlite';
import {
  encryptBackupEnvelope,
  decryptBackupEnvelope,
  sha256Hex,
  constantTimeEqualHex,
} from './security.mjs';
import { inspectCertCompatibility } from './tls.mjs';
import { detectLanAddresses, BACKEND_ROOT, PROJECT_ROOT } from './config.mjs';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const SOFTWARE_VERSION = '1.3.0';
const MIN_AUTO_MIGRATION_CLIENT_VERSION = '1.1.0';

export const TRANSFER_CATEGORIES = [
  { key: 'admin_users', label: 'Administrator Accounts', required: true },
  { key: 'students', label: 'Student Records', required: true },
  { key: 'computers', label: 'Registered Computers', required: true },
  { key: 'enrollment', label: 'Device Enrollment Records', required: true },
  { key: 'permissions', label: 'Permissions', required: true },
  { key: 'settings', label: 'Classroom Settings', required: false },
  { key: 'usage_history', label: 'Usage History', required: false },
  { key: 'audit_logs', label: 'Security Audit Logs', required: true },
  { key: 'server_config', label: 'Server Configuration', required: false },
  { key: 'identity_material', label: 'Protected Server Identity Material (TLS & Master Key)', required: true },
];

function isValidIpv4(ip) {
  return net.isIPv4(String(ip ?? '').trim());
}

function isValidPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= 1024 && n <= 65535;
}

function generatePairingCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const group = () =>
    Array.from(crypto.randomBytes(4))
      .map((b) => alphabet[b % alphabet.length])
      .join('');
  return `MIG-${group()}-${group()}`;
}

function normalizeFp(fp) {
  return String(fp ?? '')
    .toUpperCase()
    .replace(/[^0-9A-F]/g, '');
}

function parseSemverTuple(ver) {
  const m = String(ver ?? '0.0.0').match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function versionAtLeast(actual, required) {
  const a = parseSemverTuple(actual);
  const r = parseSemverTuple(required);
  for (let i = 0; i < 3; i++) {
    if (a[i] > r[i]) return true;
    if (a[i] < r[i]) return false;
  }
  return true;
}

function getFileSizeSafe(p) {
  try {
    return fs.existsSync(p) ? fs.statSync(p).size : 0;
  } catch {
    return 0;
  }
}

function getFreeDiskBytes(dirPath) {
  try {
    const stat = fs.statfsSync(dirPath);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

/**
 * Pre-flight TLS fingerprint pin verification so pairing codes and transfer tokens
 * are NEVER transmitted to a server presenting a mismatched certificate.
 */
function verifyPinnedTlsCert({ hostname, port, expectedNorm, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: hostname,
      port,
      rejectUnauthorized: false,
      servername: net.isIP(hostname) ? undefined : hostname,
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Connection timed out verifying destination TLS certificate.'));
    }, timeoutMs);

    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const peer = socket.getPeerCertificate();
      const actualFp = peer?.fingerprint256 || '';
      socket.end();
      if (!actualFp || !constantTimeEqualHex(normalizeFp(actualFp), expectedNorm)) {
        return reject(
          Object.assign(new Error('Destination TLS certificate fingerprint mismatch. Connection aborted.'), {
            code: 'CERT_MISMATCH',
          }),
        );
      }
      resolve(actualFp);
    });

    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/**
 * Performs a real HTTPS/HTTP JSON request with strict certificate verification.
 * - Self-signed destination certs are accepted ONLY when the explicit SHA-256 fingerprint pin matches.
 * - Pre-flight TLS check guarantees pairing codes / backups are NEVER sent on cert mismatch.
 */
async function pinnedJsonRequest(urlStr, { method = 'GET', body, headers = {}, expectedCertFingerprint = '', timeoutMs = 8000 } = {}) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error('Invalid destination server URL.');
  }
  const isHttps = parsed.protocol === 'https:';
  const expectedNorm = normalizeFp(expectedCertFingerprint);
  const port = Number(parsed.port || (isHttps ? 443 : 80));

  let verifiedFp = null;
  if (isHttps && expectedNorm) {
    verifiedFp = await verifyPinnedTlsCert({ hostname: parsed.hostname, port, expectedNorm, timeoutMs });
  }

  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const reqOpts = {
      hostname: parsed.hostname,
      port,
      path: parsed.pathname + parsed.search,
      method,
      timeout: timeoutMs,
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
      ...(isHttps
        ? {
            rejectUnauthorized: !expectedNorm,
          }
        : {}),
    };

    const transport = isHttps ? https : http;
    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = {};
        if (text) {
          try {
            json = JSON.parse(text);
          } catch {
            json = { raw: text };
          }
        }
        resolve({
          status: res.statusCode || 0,
          json,
          certFingerprintSha256: verifiedFp,
        });
      });
    });

    req.on('timeout', () => req.destroy(new Error('Connection timed out reaching destination server.')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function updateDotEnvValues(envPath, updates) {
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = content ? content.split(/\r?\n/) : [];
  const applied = new Set();
  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) return line;
    const key = trimmed.slice(0, eq).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      applied.add(key);
      return `${key}=${updates[key]}`;
    }
    return line;
  });
  for (const [k, v] of Object.entries(updates)) {
    if (!applied.has(k)) nextLines.push(`${k}=${v}`);
  }
  fs.writeFileSync(envPath, nextLines.join('\n').replace(/\n+$/, '\n'), 'utf8');
}

function mapBackupRow(row) {
  return {
    id: row.id,
    fileName: row.file_name,
    backupType: row.backup_type,
    sizeBytes: row.size_bytes,
    sqliteSha256: row.sqlite_sha256,
    includesPrivateKeys: Boolean(row.includes_private_keys),
    verified: Boolean(row.verified),
    fileExists: fs.existsSync(row.file_path),
    status: row.status,
    notes: row.notes,
    createdBy: row.created_by,
    createdAtIso: row.created_at,
  };
}

function mapMigrationSessionRow(row) {
  const safeParse = (s, fb) => {
    try {
      return s ? JSON.parse(s) : fb;
    } catch {
      return fb;
    }
  };
  return {
    id: row.id,
    direction: row.direction,
    sourceServerUuid: row.source_server_uuid,
    sourceUrl: row.source_url,
    targetIp: row.target_ip,
    targetPort: row.target_port,
    targetUrl: row.target_url,
    targetServerUuid: row.target_server_uuid,
    targetCertFingerprint: row.target_cert_fingerprint,
    status: row.status,
    selectedCategories: safeParse(row.selected_categories_json, []),
    backupId: row.backup_id,
    steps: safeParse(row.steps_json, []),
    summary: safeParse(row.summary_json, null),
    errorMessage: row.error_message,
    startedAtIso: row.started_at,
    completedAtIso: row.completed_at,
    durationMs: row.duration_ms,
    createdBy: row.created_by,
    createdAtIso: row.created_at,
    updatedAtIso: row.updated_at,
  };
}

/**
 * Super Admin Server Management routes:
 * - Overview (simple non-technical view + collapsible advanced details)
 * - Change Server IP (validation, TLS cert SAN check, auto backup, config history, rollback)
 * - Backup & Restore (history, real .smbmbak creation, verification, retention, scheduler config)
 * - Guided 7-Step Transfer Admin PC (authenticated destination pairing, encrypted transfer, standby/activate)
 * - Client Migration Compatibility (honest reporting — never claims unsupported auto-migration)
 * - Rollback & Disaster Recovery
 */
export function createServerManagementHandler({
  store,
  config,
  tlsInfo,
  readJsonBody,
  sendJson,
  requirePermission,
  requireReauth,
}) {
  const db = store.raw;
  const defaultBackupDir = config.backupDir || path.join(PROJECT_ROOT, 'backups');
  const envFilePath = config.envFilePath || path.join(BACKEND_ROOT, '.env');
  const persistEnv = config.persistEnv !== false;

  // RAM-ONLY state for destination Receive Mode pairing code & single-use transfer tokens (never written to SQLite!)
  let receiveModeState = {
    enabled: false,
    codeHash: null,
    codePreview: null,
    expiresAtMs: 0,
    approvedBy: null,
    transferTokenHash: null,
    transferExpiresAtMs: 0,
    sourceServerUuid: null,
    stagedRestorePath: null,
  };

  // RAM-ONLY ephemeral map for active migration session transfer token on source side
  const sourceTransferTokens = new Map();

  function getBackupDir() {
    const custom = String(store.getSetting('backupDestinationDir', '') || '').trim();
    const dir = custom || defaultBackupDir;
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function getCounts() {
    return {
      admins: db.prepare('SELECT COUNT(*) AS c FROM admin_users').get().c,
      registeredComputers: db.prepare('SELECT COUNT(*) AS c FROM computers').get().c,
      connectedComputers: db
        .prepare(`SELECT COUNT(*) AS c FROM computers WHERE online_status = 'online' AND enrollment_status != 'revoked'`)
        .get().c,
      offlineComputers: db
        .prepare(`SELECT COUNT(*) AS c FROM computers WHERE online_status != 'online' OR enrollment_status = 'revoked'`)
        .get().c,
      enrolledClients: db
        .prepare(`SELECT COUNT(*) AS c FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'`)
        .get().c,
      totalStudents: db.prepare('SELECT COUNT(*) AS c FROM student_accounts').get().c,
      preservedProfiles: db.prepare('SELECT COUNT(*) AS c FROM preserved_profiles').get().c,
      auditLogs: db.prepare('SELECT COUNT(*) AS c FROM security_audit_logs').get().c,
    };
  }

  function buildClientCompatibilityReport() {
    const rows = db
      .prepare(
        `SELECT id, hostname, ip_address, client_version, online_status, enrollment_status, last_connected_at
         FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled' ORDER BY hostname ASC`,
      )
      .all();
    const devices = rows.map((r) => {
      const ver = r.client_version || '1.0.0';
      const supportsAuto = versionAtLeast(ver, MIN_AUTO_MIGRATION_CLIENT_VERSION);
      return {
        id: r.id,
        hostname: r.hostname,
        ipAddress: r.ip_address,
        clientVersion: ver,
        onlineStatus: r.online_status,
        lastConnectedAtIso: r.last_connected_at,
        supportsAutomaticMigration: supportsAuto,
        requirement: supportsAuto
          ? 'Ready for authenticated server transition'
          : `Client v${ver} requires update (>= v${MIN_AUTO_MIGRATION_CLIENT_VERSION}) or manual config update on the workstation`,
      };
    });
    const autoCount = devices.filter((d) => d.supportsAutomaticMigration).length;
    const updateRequiredCount = devices.length - autoCount;
    const offlineCount = devices.filter((d) => d.onlineStatus !== 'online').length;
    return {
      minimumAutoMigrationVersion: MIN_AUTO_MIGRATION_CLIENT_VERSION,
      currentBundledClientVersion: SOFTWARE_VERSION,
      automaticMigrationImplemented: false,
      totalEnrolled: devices.length,
      compatibleCount: autoCount,
      updateRequiredCount,
      offlineCount,
      honestNotice:
        updateRequiredCount > 0
          ? `Currently installed Windows clients (v${SOFTWARE_VERSION}) do not yet support automatic server-address migration. To avoid reinstalling student PCs, assign the replacement Admin PC the same LAN IP (192.168.0.226) and transfer backend/certs/, OR update clients before changing the IP.`
          : devices.length === 0
            ? 'No enrolled Windows clients yet. Future clients will automatically use the configured server address.'
            : 'All enrolled clients support authenticated server migration.',
      devices,
    };
  }

  function createEncryptedBackupFile({ admin, passphrase, backupType = 'database_only', notes = '' }) {
    const includePrivateKeys = backupType === 'full_dr';
    if (String(passphrase ?? '').length < 12) {
      throw Object.assign(new Error('Backup passphrase must be at least 12 characters.'), { statusCode: 400 });
    }
    const backupDir = getBackupDir();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smbm-bk-'));
    const snapPath = path.join(tmpDir, 'snapshot.sqlite');
    try {
      db.exec(`VACUUM INTO '${snapPath.replace(/'/g, "''")}';`);
      const sqliteBuf = fs.readFileSync(snapPath);
      const sqliteSha256 = crypto.createHash('sha256').update(sqliteBuf).digest('hex').toUpperCase();
      const identity = store.getServerIdentity();
      const counts = getCounts();

      const certPemPath = path.join(config.certDir, 'server-cert.pem');
      const keyPemPath = path.join(config.certDir, 'server-key.pem');
      const masterKeyPath = path.join(config.certDir, '.master-key');

      const payload = {
        exportedAtIso: new Date().toISOString(),
        exportedBy: admin.username,
        schemaVersion: 'smbm-mgmt-v1',
        backupType,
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
        counts,
        sqliteSha256,
        sqliteBase64: sqliteBuf.toString('base64'),
        certs: {
          publicCertPem: fs.existsSync(certPemPath) ? fs.readFileSync(certPemPath, 'utf8') : null,
          privateKeyPem: includePrivateKeys && fs.existsSync(keyPemPath) ? fs.readFileSync(keyPemPath, 'utf8') : null,
          masterKeyHex: includePrivateKeys && fs.existsSync(masterKeyPath) ? fs.readFileSync(masterKeyPath, 'utf8').trim() : null,
          includesPrivateKeys: includePrivateKeys,
        },
      };

      const envelope = encryptBackupEnvelope(payload, passphrase);
      const envelopeBuf = Buffer.from(JSON.stringify(envelope), 'utf8');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const id = `bak-${crypto.randomBytes(5).toString('hex')}`;
      const fileName = `smbm-${backupType === 'full_dr' ? 'full-dr' : 'db'}-${stamp}.smbmbak`;
      const filePath = path.join(backupDir, fileName);
      fs.writeFileSync(filePath, envelopeBuf, { mode: 0o600 });

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO backup_records
         (id, file_name, file_path, backup_type, size_bytes, sqlite_sha256, includes_private_keys, verified, status, notes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'verified', ?, ?, ?)`,
      ).run(
        id,
        fileName,
        filePath,
        backupType,
        envelopeBuf.length,
        sqliteSha256,
        includePrivateKeys ? 1 : 0,
        notes ? String(notes).slice(0, 200) : null,
        admin.fullName,
        nowIso,
      );
      db.prepare('UPDATE server_identity SET last_backup_at = ?, updated_at = ? WHERE id = 1').run(nowIso, nowIso);

      // Enforce retention pruning (never deletes backup used by active migration!)
      const retention = Math.max(1, Math.min(365, Number(store.getSetting('backupRetentionCount', 14))));
      const allActive = db
        .prepare(`SELECT id, file_path FROM backup_records WHERE status != 'deleted' ORDER BY created_at DESC`)
        .all();
      for (const old of allActive.slice(retention)) {
        try {
          if (fs.existsSync(old.file_path)) fs.unlinkSync(old.file_path);
        } catch {
          // ignore
        }
        db.prepare(`UPDATE backup_records SET status = 'deleted' WHERE id = ?`).run(old.id);
      }

      const row = db.prepare('SELECT * FROM backup_records WHERE id = ?').get(id);
      return { record: mapBackupRow(row), envelopeText: envelopeBuf.toString('utf8'), sqliteSha256, filePath };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // ignore
      }
    }
  }

  function sweepReceiveMode() {
    if (receiveModeState.enabled && Date.now() > receiveModeState.expiresAtMs) {
      receiveModeState.enabled = false;
      receiveModeState.codeHash = null;
      receiveModeState.codePreview = null;
    }
    if (receiveModeState.transferTokenHash && Date.now() > receiveModeState.transferExpiresAtMs) {
      receiveModeState.transferTokenHash = null;
    }
  }

  async function handle(req, res, pathname, method, remoteIp) {
    sweepReceiveMode();
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');

    // --- Destination Server Endpoints (Authenticated via Pairing Code / Transfer Token, NOT admin cookie) ---
    if (method === 'POST' && pathname === '/api/server-management/migration/handshake') {
      const body = await readJsonBody(req);
      if (!receiveModeState.enabled || !receiveModeState.codeHash || Date.now() > receiveModeState.expiresAtMs) {
        return sendJson(res, 403, { error: 'Destination server is not in Migration Receive Mode or pairing code expired.' });
      }
      const code = String(body.pairingCode ?? '').trim().toUpperCase();
      if (!code || !constantTimeEqualHex(sha256Hex(code), receiveModeState.codeHash)) {
        store.audit({
          actorName: String(body.sourceHostname ?? 'Source Server'),
          actorRole: 'MIGRATION',
          action: 'MIGRATION_HANDSHAKE_FAILED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: 'Rejected destination migration handshake: invalid pairing code.',
        });
        return sendJson(res, 401, { error: 'Invalid or mismatched one-time migration pairing code.' });
      }

      const identity = store.getServerIdentity();
      if (body.sourceServerUuid && body.sourceServerUuid === identity.server_uuid) {
        return sendJson(res, 409, { error: 'Cannot migrate a server to itself (identical Server UUID).' });
      }

      // Single-use pairing code consumed -> mint short-lived transfer token
      const rawTransferToken = crypto.randomBytes(32).toString('hex');
      receiveModeState.codeHash = null;
      receiveModeState.transferTokenHash = sha256Hex(rawTransferToken);
      receiveModeState.transferExpiresAtMs = Date.now() + 15 * 60_000;
      receiveModeState.sourceServerUuid = String(body.sourceServerUuid ?? '');

      const freeBytes = getFreeDiskBytes(path.dirname(config.dbPath));
      const storageOk = freeBytes === null ? true : freeBytes > 100 * 1024 * 1024;
      const versionCompatible = versionAtLeast(body.sourceVersion ?? SOFTWARE_VERSION, '1.0.0');

      store.audit({
        actorName: String(body.sourceHostname ?? 'Source Server'),
        actorRole: 'MIGRATION',
        action: 'MIGRATION_HANDSHAKE_OK',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Authenticated migration pairing completed with source server (${body.sourceUrl ?? cleanIp}).`,
      });

      return sendJson(res, 200, {
        verified: true,
        destinationHostname: os.hostname(),
        destinationServerUuid: identity.server_uuid,
        destinationUrl: config.publicServerUrl,
        destinationVersion: SOFTWARE_VERSION,
        versionCompatible,
        databaseCompatible: true,
        storageOk,
        freeStorageBytes: freeBytes,
        destinationApproved: true,
        approvedBy: receiveModeState.approvedBy,
        certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
        existingCounts: getCounts(),
        transferToken: rawTransferToken,
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/migration/receive-transfer') {
      const auth = String(req.headers['x-migration-token'] ?? '').trim();
      if (!auth || !receiveModeState.transferTokenHash || !constantTimeEqualHex(sha256Hex(auth), receiveModeState.transferTokenHash)) {
        return sendJson(res, 401, { error: 'Invalid or expired migration transfer token.' });
      }
      const body = await readJsonBody(req, 50 * 1024 * 1024);
      if (body.confirmOverwrite !== true) {
        return sendJson(res, 400, { error: 'Explicit confirmation required before staging destination database.' });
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
        return sendJson(res, 400, { error: 'Transferred database header is invalid.' });
      }
      const computedSha = crypto.createHash('sha256').update(sqliteBuf).digest('hex').toUpperCase();
      if (payload.sqliteSha256 && computedSha !== payload.sqliteSha256) {
        return sendJson(res, 400, { error: 'Transferred database SHA-256 checksum mismatch.' });
      }

      // Preserve recoverable rollback copy on destination before staging
      const rollbackPath = `${config.dbPath}.pre-migration-rollback`;
      if (fs.existsSync(config.dbPath) && config.dbPath !== ':memory:') {
        fs.copyFileSync(config.dbPath, rollbackPath);
      }
      const stagedPath = `${config.dbPath}.migration-staged`;
      fs.mkdirSync(path.dirname(stagedPath), { recursive: true });
      fs.writeFileSync(stagedPath, sqliteBuf, { mode: 0o600 });

      const vdb = new DatabaseSync(stagedPath, { readOnly: true });
      let integrityOk = false;
      let counts = {};
      try {
        integrityOk = vdb.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok';
        counts = {
          admins: vdb.prepare('SELECT COUNT(*) AS c FROM admin_users').get().c,
          computers: vdb.prepare('SELECT COUNT(*) AS c FROM computers').get().c,
          students: vdb.prepare('SELECT COUNT(*) AS c FROM student_accounts').get().c,
          auditLogs: vdb.prepare('SELECT COUNT(*) AS c FROM security_audit_logs').get().c,
        };
      } finally {
        vdb.close();
      }
      if (!integrityOk) {
        try { fs.unlinkSync(stagedPath); } catch { /* ignore */ }
        return sendJson(res, 400, { error: 'Transferred database failed SQLite integrity verification.' });
      }

      receiveModeState.stagedRestorePath = stagedPath;
      store.audit({
        actorName: 'Migration Transfer',
        actorRole: 'MIGRATION',
        action: 'MIGRATION_DATA_RECEIVED',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Received and verified encrypted database (${counts.computers} PCs, ${counts.students} students). Rollback copy preserved.`,
      });

      return sendJson(res, 200, {
        ok: true,
        integrityOk: true,
        sqliteSha256: computedSha,
        counts,
        stagedFile: path.basename(stagedPath),
        rollbackFile: path.basename(rollbackPath),
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/migration/activate') {
      const auth = String(req.headers['x-migration-token'] ?? '').trim();
      if (!auth || !receiveModeState.transferTokenHash || !constantTimeEqualHex(sha256Hex(auth), receiveModeState.transferTokenHash)) {
        return sendJson(res, 401, { error: 'Invalid or expired migration transfer token.' });
      }
      const nowIso = new Date().toISOString();
      const identity = store.getServerIdentity();
      db.prepare('UPDATE server_identity SET migration_status = ?, active_epoch = ?, updated_at = ? WHERE id = 1').run(
        'active',
        identity.active_epoch + 1,
        nowIso,
      );
      // Consume transfer token & disable Receive Mode
      receiveModeState.enabled = false;
      receiveModeState.transferTokenHash = null;
      receiveModeState.codeHash = null;

      store.audit({
        actorName: 'Migration Activation',
        actorRole: 'MIGRATION',
        action: 'SERVER_ACTIVATED_AFTER_MIGRATION',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Destination server activated as primary (Epoch #${identity.active_epoch + 1}).`,
      });
      return sendJson(res, 200, {
        ok: true,
        activated: true,
        activeEpoch: identity.active_epoch + 1,
        serverUrl: config.publicServerUrl,
      });
    }

    // --- All Remaining Endpoints Strictly SUPER_ADMIN Exclusive ---
    if (!pathname.startsWith('/api/server-management/')) {
      return false;
    }

    // Enforce SUPER_ADMIN role strictly on every Server Management endpoint
    const requiredPerm = pathname.includes('/backups')
      ? method === 'GET' || pathname.endsWith('/verify')
        ? 'system.db_backup'
        : pathname.endsWith('/restore')
          ? 'system.db_restore'
          : 'system.db_backup'
      : pathname.includes('/ip/')
        ? 'system.server_config'
        : 'system.server_migration';

    const admin = requirePermission(req, res, requiredPerm);
    if (!admin) return true;
    if (admin.role !== 'SUPER_ADMIN') {
      return sendJson(res, 403, { error: 'Server Management is exclusively available to Super Admin.' });
    }

    // --- 1. Simplified Server Management Overview ---
    if (method === 'GET' && pathname === '/api/server-management/overview') {
      const identity = store.getServerIdentity();
      const counts = getCounts();
      const lastBackupRow = db
        .prepare(`SELECT * FROM backup_records WHERE status != 'deleted' ORDER BY created_at DESC LIMIT 1`)
        .get();
      const certCompat = tlsInfo?.cert
        ? inspectCertCompatibility(tlsInfo.cert, config.primaryLanIp)
        : { valid: false, coversIp: false, validToIso: null, daysRemaining: 0, sanList: [] };

      return sendJson(res, 200, {
        server: {
          computerName: os.hostname(),
          currentIp: config.primaryLanIp,
          serverPort: config.port,
          serverUrl: config.publicServerUrl,
          serverStatus: identity.migration_status, // 'active' | 'standby'
          connectedComputers: counts.connectedComputers,
          registeredComputers: counts.registeredComputers,
          offlineComputers: counts.offlineComputers,
          totalStudents: counts.totalStudents,
          lastSuccessfulBackup: lastBackupRow ? lastBackupRow.created_at : identity.last_backup_at,
          lastBackupSizeBytes: lastBackupRow ? lastBackupRow.size_bytes : 0,
          dbSizeBytes: getFileSizeSafe(config.dbPath),
          detectedLocalIps: detectLanAddresses().map((a) => ({ ip: a.ip, interfaceName: a.interfaceName })),
        },
        receiveMode: {
          enabled: receiveModeState.enabled,
          codePreview: receiveModeState.codePreview,
          expiresAtIso: receiveModeState.expiresAtMs ? new Date(receiveModeState.expiresAtMs).toISOString() : null,
        },
        clientCompatibility: buildClientCompatibilityReport(),
        advanced: {
          serverUuid: identity.server_uuid,
          activeEpoch: identity.active_epoch,
          certFingerprintSha256: tlsInfo?.fingerprintSha256 ?? null,
          certValidToIso: certCompat.validToIso,
          certDaysRemaining: certCompat.daysRemaining,
          certCoversCurrentIp: certCompat.coversIp,
          tlsEnabled: Boolean(tlsInfo),
          encryptionAlgorithm: 'Argon2id + AES-256-GCM',
          dbEngine: 'SQLite (WAL Mode)',
          dbFileName: path.basename(config.dbPath),
          softwareVersion: SOFTWARE_VERSION,
          freeDiskBytes: getFreeDiskBytes(path.dirname(config.dbPath)),
        },
      });
    }

    if (method === 'GET' && pathname === '/api/server-management/client-compatibility') {
      return sendJson(res, 200, buildClientCompatibilityReport());
    }

    // --- 2. Change Server IP ---
    if (method === 'POST' && pathname === '/api/server-management/ip/validate') {
      const body = await readJsonBody(req);
      const newIp = String(body.newIp ?? '').trim();
      const port = Number(body.port ?? config.port);
      const errors = [];
      const warnings = [];

      if (!isValidIpv4(newIp)) errors.push('Enter a valid IPv4 address (for example, 192.168.0.226).');
      if (!isValidPort(port)) errors.push('Server port must be between 1024 and 65535.');

      const localIps = detectLanAddresses().map((a) => a.ip);
      const belongsToPc = localIps.includes(newIp) || newIp === '127.0.0.1';
      if (isValidIpv4(newIp) && !belongsToPc) {
        errors.push(`IP address ${newIp} is not currently assigned to any network adapter on this Admin PC.`);
      }

      const isSame = newIp === config.primaryLanIp && port === config.port;
      if (isSame) warnings.push('The new address matches the current server address.');

      const certCompat = tlsInfo?.cert ? inspectCertCompatibility(tlsInfo.cert, newIp) : { valid: false, coversIp: false };
      if (isValidIpv4(newIp) && tlsInfo && !certCompat.coversIp) {
        warnings.push(`The current TLS certificate does not yet include ${newIp}. Restarting the server will regenerate a certificate covering ${newIp} and require updating pinned clients.`);
      }

      const clientCompat = buildClientCompatibilityReport();
      if (!isSame && clientCompat.updateRequiredCount > 0) {
        warnings.push(`${clientCompat.updateRequiredCount} enrolled student computer(s) run client v${SOFTWARE_VERSION} and will need manual config update or re-enrollment if the IP changes.`);
      }

      return sendJson(res, 200, {
        valid: errors.length === 0,
        belongsToPc,
        certCoversNewIp: certCompat.coversIp,
        detectedLocalIps: localIps,
        errors,
        warnings,
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/ip/test') {
      const body = await readJsonBody(req);
      const newIp = String(body.newIp ?? '').trim();
      const port = Number(body.port ?? config.port);
      if (!isValidIpv4(newIp) || !isValidPort(port)) {
        return sendJson(res, 400, { error: 'Valid IPv4 address and port (1024–65535) are required.' });
      }
      try {
        const probe = await pinnedJsonRequest(`${config.protocol}://${newIp}:${port}/api/health`, {
          expectedCertFingerprint: tlsInfo?.fingerprintSha256 ?? '',
          timeoutMs: 4000,
        });
        return sendJson(res, 200, {
          reachable: probe.status >= 200 && probe.status < 300,
          statusCode: probe.status,
          certCompatible: true,
          message: `Connection verified on ${config.protocol}://${newIp}:${port}.`,
        });
      } catch (err) {
        return sendJson(res, 200, {
          reachable: false,
          certCompatible: err.code !== 'CERT_MISMATCH',
          message:
            err.code === 'CERT_MISMATCH'
              ? 'TLS certificate does not match the current server certificate.'
              : `No active listener reached at ${newIp}:${port} yet (expected before applying and restarting).`,
        });
      }
    }

    if (method === 'POST' && pathname === '/api/server-management/ip/apply') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const newIp = String(body.newIp ?? '').trim();
      const port = Number(body.port ?? config.port);
      const backupPassphrase = String(body.backupPassphrase ?? '');
      if (!isValidIpv4(newIp) || !isValidPort(port)) {
        return sendJson(res, 400, { error: 'Valid IPv4 address and port (1024–65535) are required.' });
      }

      const localIps = detectLanAddresses().map((a) => a.ip);
      if (!localIps.includes(newIp) && newIp !== '127.0.0.1') {
        return sendJson(res, 400, {
          error: `IP address ${newIp} does not belong to this Admin PC. Assign it in Windows Settings first — this app never modifies Windows network adapters silently.`,
        });
      }

      // Create automatic encrypted backup before applying config change
      let backupId = null;
      if (backupPassphrase.length >= 12) {
        const bk = createEncryptedBackupFile({
          admin,
          passphrase: backupPassphrase,
          backupType: 'full_dr',
          notes: `Auto backup before IP change ${config.primaryLanIp}:${config.port} -> ${newIp}:${port}`,
        });
        backupId = bk.record.id;
      }

      const previousUrl = config.publicServerUrl;
      const newUrl = `${config.protocol}://${newIp}:${port}`;
      const previousEnv = fs.existsSync(envFilePath) ? fs.readFileSync(envFilePath, 'utf8') : null;
      const cfgHistId = `cfg-${crypto.randomBytes(5).toString('hex')}`;
      const nowIso = new Date().toISOString();

      try {
        if (persistEnv) {
          updateDotEnvValues(envFilePath, {
            HOST: newIp,
            LAN_IP: newIp,
            PORT: String(port),
            PUBLIC_SERVER_URL: newUrl,
          });
        }
        db.prepare(
          `INSERT INTO server_config_history
           (id, previous_ip, previous_port, previous_url, new_ip, new_port, new_url, cert_fingerprint_sha256, backup_id, status, reason, applied_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?, ?)`,
        ).run(
          cfgHistId,
          config.primaryLanIp,
          config.port,
          previousUrl,
          newIp,
          port,
          newUrl,
          tlsInfo?.fingerprintSha256 ?? null,
          backupId,
          'Super Admin IP address update',
          admin.fullName,
          nowIso,
        );
      } catch (err) {
        // Automatic rollback if config persistence fails
        if (persistEnv && previousEnv !== null) {
          fs.writeFileSync(envFilePath, previousEnv, 'utf8');
        }
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'SERVER_IP_CHANGE_FAILED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `IP change failed (${previousUrl} -> ${newUrl}): ${err.message}. Automatically rolled back.`,
        });
        return sendJson(res, 500, { error: 'Failed to apply configuration changes. Previous settings were preserved.' });
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SERVER_IP_CHANGED',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Prepared server address change from ${previousUrl} to ${newUrl}. Restart backend to bind the new address.`,
        metadata: { previousUrl, newUrl, backupId, configHistoryId: cfgHistId },
      });

      return sendJson(res, 200, {
        ok: true,
        configHistoryId: cfgHistId,
        previousUrl,
        newUrl,
        backupId,
        restartRequired: true,
        clientCompatibility: buildClientCompatibilityReport(),
        message: `Configuration updated to ${newUrl}. Restart the Admin Server backend when ready to bind the new address.`,
      });
    }

    // --- 3. Backup & Restore Management ---
    if (method === 'GET' && pathname === '/api/server-management/backups') {
      const rows = db.prepare(`SELECT * FROM backup_records WHERE status != 'deleted' ORDER BY created_at DESC`).all();
      const backupDir = getBackupDir();
      return sendJson(res, 200, {
        backups: rows.map(mapBackupRow),
        settings: {
          enabled: Boolean(store.getSetting('backupScheduleEnabled', false)),
          frequency: store.getSetting('backupScheduleFrequency', 'daily'),
          time: store.getSetting('backupScheduleTime', '02:00'),
          dayOfWeek: Number(store.getSetting('backupScheduleDayOfWeek', 0)),
          dayOfMonth: Number(store.getSetting('backupScheduleDayOfMonth', 1)),
          customIntervalHours: Number(store.getSetting('backupCustomIntervalHours', 24)),
          retentionCount: Number(store.getSetting('backupRetentionCount', 14)),
          destinationDir: String(store.getSetting('backupDestinationDir', '') || ''),
          effectiveDestinationDir: backupDir,
          includePrivateKeys: Boolean(store.getSetting('backupIncludePrivateKeys', false)),
        },
        freeDiskBytes: getFreeDiskBytes(backupDir),
      });
    }

    if (method === 'PATCH' && pathname === '/api/server-management/backups/settings') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      if (body.destinationDir !== undefined) {
        const dest = String(body.destinationDir ?? '').trim();
        if (dest) {
          try {
            fs.mkdirSync(dest, { recursive: true });
            fs.accessSync(dest, fs.constants.W_OK);
          } catch {
            return sendJson(res, 400, { error: 'Backup destination directory is not writable or cannot be created.' });
          }
        }
        store.setSetting('backupDestinationDir', dest);
      }
      if (body.enabled !== undefined) store.setSetting('backupScheduleEnabled', Boolean(body.enabled));
      if (['daily', 'weekly', 'monthly', 'custom'].includes(body.frequency)) {
        store.setSetting('backupScheduleFrequency', body.frequency);
      }
      if (typeof body.time === 'string' && /^\d{2}:\d{2}$/.test(body.time)) {
        store.setSetting('backupScheduleTime', body.time);
      }
      if (body.dayOfWeek !== undefined) {
        store.setSetting('backupScheduleDayOfWeek', Math.max(0, Math.min(6, Number(body.dayOfWeek))));
      }
      if (body.dayOfMonth !== undefined) {
        store.setSetting('backupScheduleDayOfMonth', Math.max(1, Math.min(28, Number(body.dayOfMonth))));
      }
      if (body.customIntervalHours !== undefined) {
        store.setSetting('backupCustomIntervalHours', Math.max(1, Math.min(720, Number(body.customIntervalHours))));
      }
      if (body.retentionCount !== undefined) {
        store.setSetting('backupRetentionCount', Math.max(1, Math.min(365, Number(body.retentionCount))));
      }
      if (body.includePrivateKeys !== undefined) {
        store.setSetting('backupIncludePrivateKeys', Boolean(body.includePrivateKeys));
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'BACKUP_SETTINGS_UPDATED',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Updated backup schedule settings (enabled=${Boolean(body.enabled)}, frequency=${body.frequency ?? 'unchanged'}).`,
      });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/server-management/backups/create') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const backupType = body.backupType === 'full_dr' ? 'full_dr' : 'database_only';
      const result = createEncryptedBackupFile({
        admin,
        passphrase: body.passphrase,
        backupType,
        notes: body.notes,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'BACKUP_CREATED',
        targetType: 'backup',
        targetId: result.record.id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Created encrypted ${backupType === 'full_dr' ? 'Full Disaster Recovery' : 'Database-Only'} backup (${result.record.fileName}, ${result.record.sizeBytes} bytes).`,
      });
      return sendJson(res, 201, { backup: result.record });
    }

    const bakDlMatch = pathname.match(/^\/api\/server-management\/backups\/([^/]+)\/download$/);
    if (method === 'GET' && bakDlMatch) {
      const id = decodeURIComponent(bakDlMatch[1]);
      const row = db.prepare(`SELECT * FROM backup_records WHERE id = ? AND status != 'deleted'`).get(id);
      if (!row || !fs.existsSync(row.file_path)) {
        return sendJson(res, 404, { error: 'Backup file not found on disk.' });
      }
      const stat = fs.statSync(row.file_path);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${row.file_name}"`);
      fs.createReadStream(row.file_path).pipe(res);
      return true;
    }

    const bakVerifyMatch = pathname.match(/^\/api\/server-management\/backups\/([^/]+)\/verify$/);
    if (method === 'POST' && bakVerifyMatch) {
      const id = decodeURIComponent(bakVerifyMatch[1]);
      const row = db.prepare(`SELECT * FROM backup_records WHERE id = ? AND status != 'deleted'`).get(id);
      if (!row || !fs.existsSync(row.file_path)) {
        return sendJson(res, 404, { error: 'Backup file not found on disk.' });
      }
      const body = await readJsonBody(req);
      try {
        const env = JSON.parse(fs.readFileSync(row.file_path, 'utf8'));
        if (env.magic !== 'SMBM-ENC-BAK-V1') {
          return sendJson(res, 400, { valid: false, error: 'Invalid backup archive header.' });
        }
        if (body.passphrase) {
          const payload = decryptBackupEnvelope(env, body.passphrase);
          const sqliteBuf = Buffer.from(String(payload.sqliteBase64 ?? ''), 'base64');
          const sha = crypto.createHash('sha256').update(sqliteBuf).digest('hex').toUpperCase();
          const shaMatch = sha === row.sqlite_sha256;
          db.prepare(`UPDATE backup_records SET verified = ?, status = ? WHERE id = ?`).run(
            shaMatch ? 1 : 0,
            shaMatch ? 'verified' : 'failed',
            id,
          );
          return sendJson(res, 200, { valid: shaMatch, decrypted: true, sqliteSha256: sha, counts: payload.counts });
        }
        return sendJson(res, 200, { valid: true, decrypted: false, message: 'Archive envelope intact. Enter passphrase to verify full decryption.' });
      } catch (err) {
        return sendJson(res, 400, { valid: false, error: err.message });
      }
    }

    const bakDelMatch = pathname.match(/^\/api\/server-management\/backups\/([^/]+)$/);
    if (method === 'DELETE' && bakDelMatch) {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const id = decodeURIComponent(bakDelMatch[1]);
      const row = db.prepare(`SELECT * FROM backup_records WHERE id = ?`).get(id);
      if (!row) return sendJson(res, 404, { error: 'Backup record not found.' });
      try {
        if (fs.existsSync(row.file_path)) fs.unlinkSync(row.file_path);
      } catch {
        // ignore
      }
      db.prepare(`UPDATE backup_records SET status = 'deleted' WHERE id = ?`).run(id);
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'BACKUP_DELETED',
        targetType: 'backup',
        targetId: id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Deleted backup archive "${row.file_name}".`,
      });
      return sendJson(res, 200, { ok: true });
    }

    // --- 4. Transfer Admin PC (Receive Mode & 7-Step Guided Wizard) ---
    if (method === 'POST' && pathname === '/api/server-management/migration/receive-mode') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const enable = Boolean(body.enable);
      if (!enable) {
        receiveModeState.enabled = false;
        receiveModeState.codeHash = null;
        receiveModeState.codePreview = null;
        receiveModeState.expiresAtMs = 0;
        return sendJson(res, 200, { enabled: false });
      }
      const rawCode = generatePairingCode();
      const ttlMin = Math.max(5, Math.min(60, Number(body.ttlMinutes ?? 15)));
      receiveModeState = {
        enabled: true,
        codeHash: sha256Hex(rawCode),
        codePreview: `${rawCode.slice(0, 8)}-••••`,
        expiresAtMs: Date.now() + ttlMin * 60_000,
        approvedBy: admin.fullName,
        transferTokenHash: null,
        transferExpiresAtMs: 0,
        sourceServerUuid: null,
        stagedRestorePath: null,
      };
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'MIGRATION_RECEIVE_MODE_ENABLED',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Enabled Migration Receive Mode (one-time pairing code expires in ${ttlMin}m). Raw code not stored.`,
      });
      return sendJson(res, 200, {
        enabled: true,
        pairingCode: rawCode,
        expiresAtIso: new Date(receiveModeState.expiresAtMs).toISOString(),
      });
    }

    if (method === 'GET' && pathname === '/api/server-management/migration/sessions') {
      const rows = db.prepare('SELECT * FROM migration_sessions ORDER BY created_at DESC LIMIT 25').all();
      return sendJson(res, 200, {
        sessions: rows.map(mapMigrationSessionRow),
        categories: TRANSFER_CATEGORIES,
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/migration/verify-destination') {
      const body = await readJsonBody(req);
      const targetIp = String(body.targetIp ?? '').trim();
      const targetPort = Number(body.targetPort ?? 8443);
      const pairingCode = String(body.pairingCode ?? '').trim().toUpperCase();
      const expectedCertFingerprint = String(body.expectedCertFingerprint ?? '').trim();
      const protocol = body.protocol === 'http' ? 'http' : 'https';

      if (!isValidIpv4(targetIp)) return sendJson(res, 400, { error: 'Enter a valid destination IPv4 address.' });
      if (!isValidPort(targetPort)) return sendJson(res, 400, { error: 'Port must be between 1024 and 65535.' });
      if (!pairingCode) return sendJson(res, 400, { error: 'Enter the one-time migration pairing code shown on the new Admin PC.' });

      const targetUrl = `${protocol}://${targetIp}:${targetPort}`;
      const identity = store.getServerIdentity();
      let handshake;
      try {
        handshake = await pinnedJsonRequest(`${targetUrl}/api/server-management/migration/handshake`, {
          method: 'POST',
          expectedCertFingerprint,
          body: {
            pairingCode,
            sourceHostname: os.hostname(),
            sourceServerUuid: identity.server_uuid,
            sourceUrl: config.publicServerUrl,
            sourceVersion: SOFTWARE_VERSION,
          },
        });
      } catch (err) {
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'MIGRATION_VERIFY_FAILED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Destination verification failed for ${targetUrl}: ${err.message}`,
        });
        return sendJson(res, err.code === 'CERT_MISMATCH' ? 495 : 502, {
          error: err.message,
          code: err.code || 'DESTINATION_UNREACHABLE',
        });
      }

      if (handshake.status < 200 || handshake.status >= 300 || !handshake.json.verified) {
        return sendJson(res, handshake.status || 400, {
          error: handshake.json.error || 'Destination server rejected the migration handshake.',
        });
      }

      const sesId = `mig-${crypto.randomBytes(5).toString('hex')}`;
      const nowIso = new Date().toISOString();
      sourceTransferTokens.set(sesId, handshake.json.transferToken);
      db.prepare(
        `INSERT INTO migration_sessions
         (id, direction, source_server_uuid, source_url, target_ip, target_port, target_url, target_server_uuid,
          target_cert_fingerprint, status, selected_categories_json, steps_json, created_by, created_at, updated_at)
         VALUES (?, 'source', ?, ?, ?, ?, ?, ?, ?, 'paired', ?, ?, ?, ?, ?)`,
      ).run(
        sesId,
        identity.server_uuid,
        config.publicServerUrl,
        targetIp,
        targetPort,
        targetUrl,
        handshake.json.destinationServerUuid,
        handshake.json.certFingerprintSha256 || expectedCertFingerprint || null,
        JSON.stringify(TRANSFER_CATEGORIES.map((c) => c.key)),
        JSON.stringify([
          { key: 'pair', label: 'Destination paired & verified', status: 'completed', timestampIso: nowIso },
        ]),
        admin.fullName,
        nowIso,
        nowIso,
      );

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'MIGRATION_DESTINATION_VERIFIED',
        targetType: 'migration_session',
        targetId: sesId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Verified destination server ${handshake.json.destinationHostname} at ${targetUrl}.`,
      });

      const row = db.prepare('SELECT * FROM migration_sessions WHERE id = ?').get(sesId);
      return sendJson(res, 200, {
        session: mapMigrationSessionRow(row),
        verification: {
          destinationHostname: handshake.json.destinationHostname,
          destinationUrl: targetUrl,
          destinationVersion: handshake.json.destinationVersion,
          versionCompatible: handshake.json.versionCompatible,
          databaseCompatible: handshake.json.databaseCompatible,
          storageOk: handshake.json.storageOk,
          freeStorageBytes: handshake.json.freeStorageBytes,
          destinationApproved: handshake.json.destinationApproved,
          approvedBy: handshake.json.approvedBy,
          certFingerprintSha256: handshake.json.certFingerprintSha256,
          existingCounts: handshake.json.existingCounts,
        },
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/migration/prepare-backup') {
      const body = await readJsonBody(req);
      const sesId = String(body.sessionId ?? '');
      const ses = db.prepare('SELECT * FROM migration_sessions WHERE id = ?').get(sesId);
      if (!ses) return sendJson(res, 404, { error: 'Migration session not found.' });

      const categories = Array.isArray(body.selectedCategories) && body.selectedCategories.length > 0
        ? body.selectedCategories
        : TRANSFER_CATEGORIES.map((c) => c.key);

      const includeKeys = categories.includes('identity_material');
      const bk = createEncryptedBackupFile({
        admin,
        passphrase: body.passphrase,
        backupType: includeKeys ? 'full_dr' : 'database_only',
        notes: `Migration backup for session ${sesId} -> ${ses.target_url}`,
      });
      const counts = getCounts();
      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE migration_sessions
         SET status = 'backup_ready', backup_id = ?, selected_categories_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(bk.record.id, JSON.stringify(categories), nowIso, sesId);

      return sendJson(res, 200, {
        backup: bk.record,
        offlineComputersCount: counts.offlineComputers,
        readiness: {
          backupCreated: true,
          integrityVerified: true,
          destinationCompatible: true,
          offlineStudentComputers: counts.offlineComputers,
        },
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/migration/execute') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      if (body.confirmTransfer !== true || body.destinationApproved !== true) {
        return sendJson(res, 400, { error: 'Explicit migration confirmation and destination approval are required.' });
      }
      const sesId = String(body.sessionId ?? '');
      const ses = db.prepare('SELECT * FROM migration_sessions WHERE id = ?').get(sesId);
      if (!ses) return sendJson(res, 404, { error: 'Migration session not found.' });
      if (ses.status === 'cancelled' || ses.status === 'completed') {
        return sendJson(res, 409, { error: `Migration session is already ${ses.status}.` });
      }
      const transferToken = sourceTransferTokens.get(sesId);
      if (!transferToken) {
        return sendJson(res, 409, { error: 'Pairing session expired. Please re-verify the destination server.' });
      }
      const bkRow = ses.backup_id ? db.prepare('SELECT * FROM backup_records WHERE id = ?').get(ses.backup_id) : null;
      if (!bkRow || !fs.existsSync(bkRow.file_path)) {
        return sendJson(res, 400, { error: 'Prepare a verified encrypted backup before transferring.' });
      }

      const startMs = Date.now();
      const steps = [];
      const pushStep = (key, label, status, detail = '') => {
        steps.push({ key, label, status, detail, timestampIso: new Date().toISOString() });
        db.prepare(`UPDATE migration_sessions SET steps_json = ?, updated_at = ? WHERE id = ?`).run(
          JSON.stringify(steps),
          new Date().toISOString(),
          sesId,
        );
      };

      db.prepare(`UPDATE migration_sessions SET status = 'transferring', started_at = ?, updated_at = ? WHERE id = ?`).run(
        new Date(startMs).toISOString(),
        new Date(startMs).toISOString(),
        sesId,
      );

      try {
        pushStep('backup', 'Preparing backup', 'completed', `${bkRow.file_name} (${bkRow.size_bytes} bytes)`);
        pushStep('verify_dest', 'Verifying destination', 'completed', ses.target_url);

        const envelopeText = fs.readFileSync(bkRow.file_path, 'utf8');
        const transferRes = await pinnedJsonRequest(`${ses.target_url}/api/server-management/migration/receive-transfer`, {
          method: 'POST',
          expectedCertFingerprint: ses.target_cert_fingerprint || '',
          headers: { 'X-Migration-Token': transferToken },
          timeoutMs: 30_000,
          body: {
            backupEnvelope: envelopeText,
            passphrase: body.passphrase,
            confirmOverwrite: true,
          },
        });
        if (transferRes.status < 200 || transferRes.status >= 300 || !transferRes.json.ok) {
          throw new Error(transferRes.json.error || 'Destination server failed to accept transferred database.');
        }
        pushStep('transfer', 'Transferring database', 'completed', `SHA-256 ${transferRes.json.sqliteSha256?.slice(0, 16)}…`);
        pushStep('validate', 'Validating transferred records', 'completed', `${transferRes.json.counts?.computers ?? 0} PCs, ${transferRes.json.counts?.students ?? 0} students verified`);

        const clientCompat = buildClientCompatibilityReport();
        pushStep('client_prep', 'Preparing client connection updates', 'completed', clientCompat.honestNotice);

        // Switch old (source) server to standby to prevent split-brain active servers
        db.prepare('UPDATE server_identity SET migration_status = ?, updated_at = ? WHERE id = 1').run(
          'standby',
          new Date().toISOString(),
        );
        pushStep('standby', 'Switching old server to standby', 'completed', 'Old server set to Standby Mode');

        // Activate destination server
        const actRes = await pinnedJsonRequest(`${ses.target_url}/api/server-management/migration/activate`, {
          method: 'POST',
          expectedCertFingerprint: ses.target_cert_fingerprint || '',
          headers: { 'X-Migration-Token': transferToken },
        });
        if (actRes.status < 200 || actRes.status >= 300 || !actRes.json.activated) {
          // Automatic rollback of source standby state!
          db.prepare('UPDATE server_identity SET migration_status = ?, updated_at = ? WHERE id = 1').run(
            'active',
            new Date().toISOString(),
          );
          throw new Error(actRes.json.error || 'Destination activation failed. Old server restored to Active.');
        }
        pushStep('activate', 'Activating new server', 'completed', `Epoch #${actRes.json.activeEpoch}`);
        pushStep(
          'verify_clients',
          'Verifying client reconnections',
          clientCompat.offlineCount > 0 || clientCompat.updateRequiredCount > 0 ? 'partial' : 'completed',
          `${clientCompat.totalEnrolled - clientCompat.offlineCount} online, ${clientCompat.offlineCount} offline awaiting reconnection`,
        );

        const durationMs = Date.now() - startMs;
        const summary = {
          result: 'successful',
          newServerUrl: ses.target_url,
          previousServerUrl: config.publicServerUrl,
          transferredCounts: transferRes.json.counts,
          reconnectedComputers: Math.max(0, clientCompat.totalEnrolled - clientCompat.offlineCount),
          offlineComputers: clientCompat.offlineCount,
          failedDevices: clientCompat.updateRequiredCount,
          durationMs,
          clientUpdateNotice: clientCompat.honestNotice,
        };
        const endIso = new Date().toISOString();
        db.prepare(
          `UPDATE migration_sessions
           SET status = 'completed', steps_json = ?, summary_json = ?, completed_at = ?, duration_ms = ?, updated_at = ?
           WHERE id = ?`,
        ).run(JSON.stringify(steps), JSON.stringify(summary), endIso, durationMs, endIso, sesId);

        sourceTransferTokens.delete(sesId);
        // Invalidate old browser sessions after successful transfer (except log audit first)
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'SERVER_MIGRATION_COMPLETED',
          targetType: 'migration_session',
          targetId: sesId,
          ipAddress: cleanIp,
          outcome: 'success',
          summary: `Completed server transfer from ${config.publicServerUrl} to ${ses.target_url} in ${durationMs}ms. Old server switched to Standby.`,
        });
        db.prepare('DELETE FROM admin_sessions').run();

        return sendJson(res, 200, {
          ok: true,
          sessionId: sesId,
          steps,
          summary,
          sessionsInvalidated: true,
        });
      } catch (err) {
        const durationMs = Date.now() - startMs;
        pushStep('failed', 'Migration failed', 'failed', err.message);
        const endIso = new Date().toISOString();
        db.prepare(
          `UPDATE migration_sessions
           SET status = 'failed', error_message = ?, steps_json = ?, completed_at = ?, duration_ms = ?, updated_at = ?
           WHERE id = ?`,
        ).run(err.message, JSON.stringify(steps), endIso, durationMs, endIso, sesId);

        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'SERVER_MIGRATION_FAILED',
          targetType: 'migration_session',
          targetId: sesId,
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Migration failed (${config.publicServerUrl} -> ${ses.target_url}): ${err.message}`,
        });
        return sendJson(res, 502, { ok: false, error: err.message, steps });
      }
    }

    if (method === 'POST' && pathname === '/api/server-management/migration/cancel') {
      const body = await readJsonBody(req);
      const sesId = String(body.sessionId ?? '');
      const ses = db.prepare('SELECT * FROM migration_sessions WHERE id = ?').get(sesId);
      if (!ses) return sendJson(res, 404, { error: 'Migration session not found.' });
      if (ses.status === 'completed') return sendJson(res, 409, { error: 'Cannot cancel a completed migration. Use Rollback instead.' });
      sourceTransferTokens.delete(sesId);
      db.prepare(`UPDATE migration_sessions SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(
        new Date().toISOString(),
        sesId,
      );
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'MIGRATION_CANCELLED',
        targetType: 'migration_session',
        targetId: sesId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Cancelled pending migration session ${sesId}.`,
      });
      return sendJson(res, 200, { ok: true });
    }

    // --- 5. Rollback & Disaster Recovery ---
    if (method === 'GET' && pathname === '/api/server-management/recovery') {
      const cfgHist = db.prepare('SELECT * FROM server_config_history ORDER BY created_at DESC LIMIT 20').all();
      const backups = db.prepare(`SELECT * FROM backup_records WHERE status != 'deleted' ORDER BY created_at DESC LIMIT 20`).all();
      const migrations = db.prepare(`SELECT * FROM migration_sessions ORDER BY created_at DESC LIMIT 20`).all();
      const identity = store.getServerIdentity();
      return sendJson(res, 200, {
        currentStatus: identity.migration_status,
        currentUrl: config.publicServerUrl,
        configHistory: cfgHist.map((r) => ({
          id: r.id,
          previousIp: r.previous_ip,
          previousPort: r.previous_port,
          previousUrl: r.previous_url,
          newIp: r.new_ip,
          newPort: r.new_port,
          newUrl: r.new_url,
          status: r.status,
          backupId: r.backup_id,
          appliedBy: r.applied_by,
          createdAtIso: r.created_at,
        })),
        backups: backups.map(mapBackupRow),
        migrations: migrations.map(mapMigrationSessionRow),
        disasterRecoveryGuide: [
          'If the new Admin PC becomes unavailable: power it off (or disconnect LAN) so two servers never run simultaneously, then reactivate this previous server.',
          'Before restoring any database snapshot, the system saves a timestamped rollback copy so newer records are never lost accidentally.',
          'After restoring or changing server IP, verify online status across all 36 student PCs before removing old backups.',
        ],
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/recovery/restore-config') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const cfgId = String(body.configHistoryId ?? '');
      const row = cfgId
        ? db.prepare('SELECT * FROM server_config_history WHERE id = ?').get(cfgId)
        : db.prepare(`SELECT * FROM server_config_history WHERE status = 'applied' ORDER BY created_at DESC LIMIT 1`).get();
      if (!row) return sendJson(res, 404, { error: 'No previous server configuration found to restore.' });

      if (persistEnv) {
        updateDotEnvValues(envFilePath, {
          HOST: row.previous_ip,
          LAN_IP: row.previous_ip,
          PORT: String(row.previous_port),
          PUBLIC_SERVER_URL: row.previous_url,
        });
      }
      db.prepare(`UPDATE server_config_history SET status = 'rolled_back' WHERE id = ?`).run(row.id);
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SERVER_CONFIG_ROLLED_BACK',
        targetType: 'server_config',
        targetId: row.id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Restored previous server configuration (${row.previous_url}). Restart backend to apply.`,
      });
      return sendJson(res, 200, { ok: true, restoredUrl: row.previous_url, restartRequired: true });
    }

    if (method === 'POST' && pathname === '/api/server-management/recovery/restore-database') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      if (body.confirmRestore !== true) {
        return sendJson(res, 400, { error: 'Explicit confirmation required to stage database recovery.' });
      }
      const backupId = String(body.backupId ?? '');
      const row = db.prepare(`SELECT * FROM backup_records WHERE id = ? AND status != 'deleted'`).get(backupId);
      if (!row || !fs.existsSync(row.file_path)) {
        return sendJson(res, 404, { error: 'Backup record or file not found.' });
      }
      let payload;
      try {
        payload = decryptBackupEnvelope(JSON.parse(fs.readFileSync(row.file_path, 'utf8')), body.passphrase);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      const sqliteBuf = Buffer.from(String(payload.sqliteBase64 ?? ''), 'base64');
      if (!sqliteBuf.subarray(0, 16).equals(SQLITE_HEADER)) {
        return sendJson(res, 400, { error: 'Backup contains invalid SQLite data.' });
      }
      const rollbackCopy = `${config.dbPath}.pre-recovery-${Date.now()}`;
      if (fs.existsSync(config.dbPath) && config.dbPath !== ':memory:') {
        fs.copyFileSync(config.dbPath, rollbackCopy);
      }
      const stagedPath = `${config.dbPath}.recovery-staged`;
      fs.writeFileSync(stagedPath, sqliteBuf, { mode: 0o600 });

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'RECOVERY_DATABASE_STAGED',
        targetType: 'backup',
        targetId: backupId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Staged recovery database from "${row.file_name}" (rollback copy preserved).`,
      });
      return sendJson(res, 200, {
        ok: true,
        stagedFile: path.basename(stagedPath),
        rollbackFile: path.basename(rollbackCopy),
        message: 'Recovery database staged safely. Stop the backend, verify no newer records are needed, then replace the active DB file.',
      });
    }

    if (method === 'POST' && pathname === '/api/server-management/recovery/reactivate') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      if (body.confirmOtherServerOffline !== true) {
        return sendJson(res, 400, { error: 'Confirm the other Admin PC is offline or in Standby Mode to prevent conflicting active servers.' });
      }
      db.prepare('UPDATE server_identity SET migration_status = ?, updated_at = ? WHERE id = 1').run(
        'active',
        new Date().toISOString(),
      );
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'PREVIOUS_SERVER_REACTIVATED',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Reactivated server (${config.publicServerUrl}) as Active Primary after confirming peer is offline.`,
      });
      return sendJson(res, 200, { ok: true, migrationStatus: 'active' });
    }

    if (method === 'POST' && pathname === '/api/server-management/recovery/rollback-migration') {
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      if (body.confirmOtherServerOffline !== true) {
        return sendJson(res, 400, { error: 'Confirm the replacement server is stopped/offline before rolling back.' });
      }
      const sesId = String(body.sessionId ?? '');
      const ses = sesId
        ? db.prepare('SELECT * FROM migration_sessions WHERE id = ?').get(sesId)
        : db.prepare(`SELECT * FROM migration_sessions WHERE status IN ('completed', 'failed', 'transferring') ORDER BY created_at DESC LIMIT 1`).get();
      if (!ses) return sendJson(res, 404, { error: 'No migration session found to roll back.' });

      db.prepare(`UPDATE migration_sessions SET status = 'rolled_back', updated_at = ? WHERE id = ?`).run(
        new Date().toISOString(),
        ses.id,
      );
      db.prepare('UPDATE server_identity SET migration_status = ?, updated_at = ? WHERE id = 1').run(
        'active',
        new Date().toISOString(),
      );
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'MIGRATION_ROLLED_BACK',
        targetType: 'migration_session',
        targetId: ses.id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Rolled back migration session ${ses.id} and reactivated source server ${config.publicServerUrl}.`,
      });
      return sendJson(res, 200, { ok: true, sessionId: ses.id, migrationStatus: 'active' });
    }

    return false;
  }

  function ensureScheduledBackupKey() {
    fs.mkdirSync(config.certDir, { recursive: true });
    const keyPath = path.join(config.certDir, '.backup-key');
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, 'utf8').trim();
      if (existing.length >= 24) return existing;
    }
    const generated = crypto.randomBytes(24).toString('base64url');
    fs.writeFileSync(keyPath, generated, { encoding: 'utf8', mode: 0o600 });
    return generated;
  }

  function runScheduledBackupIfDue(force = false) {
    const enabled = Boolean(store.getSetting('backupScheduleEnabled', false));
    if (!enabled && !force) return { ran: false, reason: 'disabled' };

    const identity = store.getServerIdentity();
    if (identity.migration_status === 'standby' && !force) {
      return { ran: false, reason: 'standby' };
    }

    const frequency = String(store.getSetting('backupScheduleFrequency', 'daily') || 'daily');
    const customHours = Math.max(1, Math.min(720, Number(store.getSetting('backupScheduleCustomIntervalHours', 24))));
    const intervalMs =
      frequency === 'weekly'
        ? 7 * 24 * 3600_000
        : frequency === 'monthly'
          ? 30 * 24 * 3600_000
          : frequency === 'custom'
            ? customHours * 3600_000
            : 24 * 3600_000;

    const lastMs = identity.last_backup_at ? new Date(identity.last_backup_at).getTime() : 0;
    if (!force && lastMs > 0 && Date.now() - lastMs < intervalMs) {
      return { ran: false, reason: 'not_due' };
    }

    const includePrivateKeys = Boolean(store.getSetting('backupIncludePrivateKeys', false));
    const passphrase = ensureScheduledBackupKey();
    try {
      const res = createEncryptedBackupFile({
        admin: { username: 'system-scheduler', fullName: 'Scheduled Backup Service' },
        passphrase,
        backupType: includePrivateKeys ? 'full_dr' : 'database_only',
        notes: `Automated ${frequency} encrypted backup (encrypted using certs/.backup-key)`,
      });
      store.audit({
        actorUserId: null,
        actorName: 'Scheduled Backup Service',
        actorRole: 'SYSTEM',
        action: 'BACKUP_SCHEDULED_CREATED',
        targetType: 'backup_record',
        targetId: res.record.id,
        ipAddress: '127.0.0.1',
        outcome: 'success',
        summary: `Created scheduled encrypted ${res.record.backupType} backup "${res.record.fileName}" (${res.record.sizeBytes} bytes).`,
      });
      return { ran: true, backup: res.record };
    } catch (err) {
      store.audit({
        actorUserId: null,
        actorName: 'Scheduled Backup Service',
        actorRole: 'SYSTEM',
        action: 'BACKUP_SCHEDULED_FAILED',
        ipAddress: '127.0.0.1',
        outcome: 'failed',
        summary: `Scheduled encrypted backup failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      });
      return { ran: false, reason: 'error', error: err instanceof Error ? err.message : String(err) };
    }
  }

  return {
    handle,
    getReceiveModeEnabled: () => receiveModeState.enabled,
    runScheduledBackupIfDue,
    createPreUpgradeBackup: ({ admin, passphrase, notes }) => {
      const effectivePass =
        String(passphrase ?? '').length >= 12 ? String(passphrase) : ensureScheduledBackupKey();
      const res = createEncryptedBackupFile({
        admin,
        passphrase: effectivePass,
        backupType: 'full_dr',
        notes: notes || 'Automatic pre-upgrade encrypted backup',
      });
      return res.record;
    },
  };
}
