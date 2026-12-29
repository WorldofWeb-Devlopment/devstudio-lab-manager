import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { sha256Hex } from './security.mjs';

export const ADMIN_SERVER_VERSION = '1.4.1';
export const BUNDLED_CLIENT_VERSION = '1.4.1';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const ALLOWED_COMPONENTS = new Set(['admin_server', 'student_client']);
const SAFE_INSTALLER_EXT = /\.exe$/i;

export function isValidSemver(v) {
  return SEMVER_RE.test(String(v ?? '').trim());
}

export function compareSemver(a, b) {
  const ma = String(a ?? '').trim().match(SEMVER_RE);
  const mb = String(b ?? '').trim().match(SEMVER_RE);
  if (!ma || !mb) return 0;
  for (let i = 1; i <= 3; i++) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  const pa = ma[4] || '';
  const pb = mb[4] || '';
  if (!pa && pb) return 1;
  if (pa && !pb) return -1;
  if (pa === pb) return 0;
  return pa > pb ? 1 : -1;
}

/**
 * Produces the canonical UTF-8 byte sequence signed by the publisher's Ed25519 private key.
 * Order and keys are deterministic across platforms.
 */
export function buildCanonicalManifestBytes(manifest) {
  const canonical = {
    component: String(manifest.component ?? ''),
    fileName: String(manifest.fileName ?? ''),
    minRequiredVersion: String(manifest.minRequiredVersion ?? '0.0.0'),
    publishedAtIso: String(manifest.publishedAtIso ?? ''),
    publisherId: String(manifest.publisherId ?? ''),
    releaseNotes: String(manifest.releaseNotes ?? ''),
    sha256: String(manifest.sha256 ?? '').toUpperCase(),
    sizeBytes: Number(manifest.sizeBytes ?? 0),
    version: String(manifest.version ?? ''),
  };
  return Buffer.from(JSON.stringify(canonical), 'utf8');
}

export function verifyManifestEd25519Signature(manifest, signatureBase64, publicKeyPem) {
  try {
    const sigBuf = Buffer.from(String(signatureBase64 ?? '').trim(), 'base64');
    if (sigBuf.length !== 64) return false;
    const pub = crypto.createPublicKey(String(publicKeyPem ?? ''));
    if (pub.asymmetricKeyType !== 'ed25519') return false;
    const data = buildCanonicalManifestBytes(manifest);
    return crypto.verify(null, data, pub, sigBuf);
  } catch {
    return false;
  }
}

function sanitizeInstallerFileName(rawName) {
  const base = path.basename(String(rawName ?? '').trim());
  if (!base || base !== String(rawName ?? '').trim()) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,120}$/.test(base)) return null;
  if (!SAFE_INSTALLER_EXT.test(base)) return null;
  return base;
}

function mapPackageRow(row) {
  return {
    id: row.id,
    component: row.component,
    version: row.version,
    fileName: row.file_name,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    minRequiredVersion: row.min_required_version,
    publisherId: row.publisher_id,
    signatureBase64: row.signature_base64,
    releaseNotes: row.release_notes ?? '',
    publishedAtIso: row.published_at,
    verified: Boolean(row.verified),
    status: row.status,
    scheduledForIso: row.scheduled_for ?? null,
    backupId: row.backup_id ?? null,
    uploadedBy: row.uploaded_by,
    createdAtIso: row.created_at,
    updatedAtIso: row.updated_at,
    fileExists: row.file_path ? fs.existsSync(row.file_path) : false,
  };
}

function mapHistoryRow(row) {
  return {
    id: row.id,
    packageId: row.package_id ?? null,
    component: row.component,
    fromVersion: row.from_version ?? null,
    toVersion: row.to_version ?? null,
    targetComputerId: row.target_computer_id ?? null,
    targetHostname: row.target_hostname ?? null,
    action: row.action,
    outcome: row.outcome,
    summary: row.summary,
    backupId: row.backup_id ?? null,
    performedBy: row.performed_by,
    timestampIso: row.created_at,
  };
}

export function createSoftwareUpdatesHandler({
  store,
  config,
  readJsonBody,
  sendJson,
  requireAdmin,
  requireReauth,
  getBearerToken,
  createPreUpgradeBackup,
}) {
  const db = store.raw;
  const updatesDir = path.resolve(config.updatesDir || path.join(path.dirname(config.dbPath), '..', 'updates'));
  fs.mkdirSync(updatesDir, { recursive: true });

  function ensureSuperAdmin(req, res, actionDesc) {
    const admin = requireAdmin(req, res);
    if (!admin) return null;
    if (admin.role !== 'SUPER_ADMIN') {
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'ACCESS_DENIED',
        ipAddress: req.socket.remoteAddress,
        outcome: 'failed',
        summary: `Denied "${admin.username}" from ${actionDesc} (Super Admin exclusive).`,
      });
      sendJson(res, 403, {
        code: 'SUPER_ADMIN_ONLY',
        error: 'Software Updates management is exclusive to Super Admin.',
      });
      return null;
    }
    return admin;
  }

  function resolveApprovedDevice(req, res) {
    const rawToken = getBearerToken(req);
    if (!rawToken) {
      sendJson(res, 401, { error: 'Missing device token.' });
      return null;
    }
    const pc = db.prepare('SELECT * FROM computers WHERE device_token_hash = ?').get(sha256Hex(rawToken));
    if (!pc || pc.enrollment_status !== 'enrolled') {
      sendJson(res, 403, { error: 'Approved enrolled device required.' });
      return null;
    }
    return pc;
  }

  function recordHistory({
    packageId = null,
    component,
    fromVersion = null,
    toVersion = null,
    targetComputerId = null,
    targetHostname = null,
    action,
    outcome = 'success',
    summary,
    backupId = null,
    performedBy,
  }) {
    db.prepare(
      `INSERT INTO software_update_history
       (id, package_id, component, from_version, to_version, target_computer_id, target_hostname,
        action, outcome, summary, backup_id, performed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `updh-${crypto.randomBytes(6).toString('hex')}`,
      packageId,
      component,
      fromVersion,
      toVersion,
      targetComputerId,
      targetHostname,
      action,
      outcome,
      String(summary).slice(0, 400),
      backupId,
      performedBy,
      new Date().toISOString(),
    );
  }

  function buildOverview() {
    const installedServerVersion = String(store.getSetting('installedAdminServerVersion', ADMIN_SERVER_VERSION));
    const packages = db
      .prepare('SELECT * FROM software_update_packages ORDER BY created_at DESC')
      .all()
      .map(mapPackageRow);

    const publishers = db
      .prepare(
        'SELECT id, publisher_id, display_name, public_key_pem, is_active, added_by, created_at FROM software_update_trusted_publishers ORDER BY created_at DESC',
      )
      .all()
      .map((r) => ({
        id: r.id,
        publisherId: r.publisher_id,
        displayName: r.display_name,
        publicKeyFingerprint: crypto
          .createHash('sha256')
          .update(r.public_key_pem)
          .digest('hex')
          .toUpperCase()
          .slice(0, 24),
        isActive: Boolean(r.is_active),
        addedBy: r.added_by,
        createdAtIso: r.created_at,
      }));

    const history = db
      .prepare('SELECT * FROM software_update_history ORDER BY created_at DESC LIMIT 150')
      .all()
      .map(mapHistoryRow);

    const latestServerPkg =
      packages
        .filter((p) => p.component === 'admin_server' && p.verified && p.status !== 'rolled_back' && p.status !== 'rejected')
        .sort((a, b) => compareSemver(b.version, a.version))[0] ?? null;

    const latestClientPkg =
      packages
        .filter((p) => p.component === 'student_client' && p.verified && p.status !== 'rolled_back' && p.status !== 'rejected')
        .sort((a, b) => compareSemver(b.version, a.version))[0] ?? null;

    const computers = db
      .prepare(
        `SELECT c.id, c.hostname, c.ip_address, c.client_version, c.online_status, c.enrollment_status,
                u.installed_version AS upd_installed, u.target_version, u.package_id, u.status AS upd_status,
                u.download_progress, u.install_progress, u.rollback_status, u.retry_count,
                u.last_error, u.scheduled_for, u.updated_at AS upd_updated_at
         FROM computers c
         LEFT JOIN computer_update_status u ON u.computer_id = c.id
         WHERE c.source = 'windows_client' AND c.enrollment_status != 'revoked'
         ORDER BY c.hostname ASC`,
      )
      .all()
      .map((r) => {
        const installed = r.upd_installed || r.client_version || '1.0.0';
        let status = r.upd_status || 'up_to_date';
        if (!r.upd_status && latestClientPkg && compareSemver(latestClientPkg.version, installed) > 0) {
          status = 'update_available';
        }
        return {
          computerId: r.id,
          hostname: r.hostname,
          ipAddress: r.ip_address,
          onlineStatus: r.online_status,
          installedVersion: installed,
          availableVersion: latestClientPkg?.version ?? BUNDLED_CLIENT_VERSION,
          targetVersion: r.target_version ?? null,
          packageId: r.package_id ?? null,
          status,
          downloadProgress: Number(r.download_progress ?? (status === 'updated' || status === 'up_to_date' ? 100 : 0)),
          installProgress: Number(r.install_progress ?? (status === 'updated' || status === 'up_to_date' ? 100 : 0)),
          rollbackStatus: r.rollback_status ?? (status === 'rolled_back' ? 'restored' : null),
          retryCount: Number(r.retry_count ?? 0),
          lastError: r.last_error ?? null,
          scheduledForIso: r.scheduled_for ?? null,
          updatedAtIso: r.upd_updated_at ?? null,
        };
      });

    const summary = {
      totalEnrolled: computers.length,
      upToDate: computers.filter((c) => c.status === 'up_to_date').length,
      updatedSuccessfully: computers.filter((c) => c.status === 'updated').length,
      updateAvailable: computers.filter((c) => c.status === 'update_available').length,
      downloading: computers.filter((c) => c.status === 'downloading' || c.status === 'verifying').length,
      installing: computers.filter((c) => c.status === 'installing' || c.status === 'updating').length,
      failed: computers.filter((c) => c.status === 'failed').length,
      offlineWaiting: computers.filter((c) => c.status === 'offline_waiting' || c.status === 'waiting_idle' || (c.onlineStatus !== 'online' && (c.status === 'staged' || c.status === 'scheduled'))).length,
      rolledBack: computers.filter((c) => c.status === 'rolled_back').length,
    };

    return {
      installed: {
        adminServerVersion: installedServerVersion,
        studentClientBundledVersion: BUNDLED_CLIENT_VERSION,
      },
      available: {
        adminServer:
          latestServerPkg && compareSemver(latestServerPkg.version, installedServerVersion) > 0
            ? latestServerPkg
            : null,
        studentClient:
          latestClientPkg && compareSemver(latestClientPkg.version, '1.0.0') > 0
            ? latestClientPkg
            : null,
      },
      summary,
      publishers,
      packages,
      computers,
      history,
      updatesDir,
      offlineMode: true,
    };
  }

  async function handle(req, res, pathname, method, remoteIp) {
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');

    // --- Enrolled Windows Client Offline LAN Update Distribution ---
    if (method === 'GET' && pathname === '/api/client/updates/latest') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const st = db.prepare('SELECT * FROM computer_update_status WHERE computer_id = ?').get(pc.id);
      const installed = st?.installed_version || pc.client_version || BUNDLED_CLIENT_VERSION;
      const pkg = st?.package_id
        ? db.prepare(`SELECT * FROM software_update_packages WHERE id = ? AND component = 'student_client' AND verified = 1`).get(st.package_id)
        : db
            .prepare(`SELECT * FROM software_update_packages WHERE component = 'student_client' AND verified = 1 AND status IN ('available', 'scheduled', 'staged') ORDER BY created_at DESC LIMIT 1`)
            .get();

      if (!pkg || compareSemver(pkg.version, installed) <= 0) {
        return sendJson(res, 200, { updateAvailable: false, installedVersion: installed });
      }
      return sendJson(res, 200, {
        updateAvailable: true,
        installedVersion: installed,
        package: mapPackageRow(pkg),
        manifest: JSON.parse(pkg.manifest_json),
        downloadPath: `/api/client/updates/${encodeURIComponent(pkg.id)}/download`,
        upgradeArgs: `/VERYSILENT /NORESTART /SUPPRESSMSGBOXES /LOG="%TEMP%\\smbm-client-upgrade-${pkg.version}.log"`,
      });
    }

    const clientDlMatch = pathname.match(/^\/api\/client\/updates\/([^/]+)\/download$/);
    if (method === 'GET' && clientDlMatch) {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const pkgId = decodeURIComponent(clientDlMatch[1]);
      const pkg = db
        .prepare(`SELECT * FROM software_update_packages WHERE id = ? AND component = 'student_client' AND verified = 1`)
        .get(pkgId);
      if (!pkg || !fs.existsSync(pkg.file_path)) {
        return sendJson(res, 404, { error: 'Signed update package not found.' });
      }
      const data = fs.readFileSync(pkg.file_path);
      const actualSha = crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
      if (actualSha !== pkg.sha256) {
        return sendJson(res, 500, { error: 'Package integrity check failed on disk. Download aborted.' });
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(data.length));
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.file_name}"`);
      res.setHeader('X-Checksum-SHA256', pkg.sha256);
      res.setHeader('X-Signature-Ed25519', pkg.signature_base64);
      res.setHeader('X-Publisher-Id', pkg.publisher_id);
      res.end(data);
      return true;
    }

    if (method === 'POST' && pathname === '/api/client/updates/report') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const body = await readJsonBody(req);
      const status = String(body.status ?? '');
      const allowed = new Set([
        'downloading',
        'verifying',
        'waiting_idle',
        'installing',
        'updating',
        'updated',
        'failed',
        'rolled_back',
        'offline_waiting',
        'up_to_date',
      ]);
      if (!allowed.has(status)) return sendJson(res, 400, { error: 'Invalid update status.' });
      const installedVersion = isValidSemver(body.installedVersion)
        ? String(body.installedVersion).trim()
        : pc.client_version || '1.0.0';
      const packageId = body.packageId ? String(body.packageId).trim() : null;
      const lastError = body.errorMessage ? String(body.errorMessage).slice(0, 300) : null;
      const dlProgress = Math.max(0, Math.min(100, Number(body.downloadProgress ?? (status === 'updated' || status === 'installing' || status === 'verifying' ? 100 : 0))));
      const instProgress = Math.max(0, Math.min(100, Number(body.installProgress ?? (status === 'updated' ? 100 : 0))));
      const rollbackStatus = body.rollbackStatus
        ? String(body.rollbackStatus).slice(0, 40)
        : status === 'rolled_back'
          ? 'restored'
          : null;
      const nowIso = new Date().toISOString();

      db.prepare(
        `INSERT INTO computer_update_status
         (computer_id, installed_version, target_version, package_id, status, download_progress, install_progress, rollback_status, last_error, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(computer_id) DO UPDATE SET
           installed_version = excluded.installed_version,
           target_version = COALESCE(excluded.target_version, computer_update_status.target_version),
           package_id = COALESCE(excluded.package_id, computer_update_status.package_id),
           status = excluded.status,
           download_progress = excluded.download_progress,
           install_progress = excluded.install_progress,
           rollback_status = COALESCE(excluded.rollback_status, computer_update_status.rollback_status),
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      ).run(pc.id, installedVersion, body.targetVersion || installedVersion, packageId, status, dlProgress, instProgress, rollbackStatus, lastError, nowIso);

      if (status === 'updated' || status === 'up_to_date') {
        db.prepare('UPDATE computers SET client_version = ?, updated_at = ? WHERE id = ?').run(
          installedVersion,
          nowIso,
          pc.id,
        );
      }

      // Only append history entries for meaningful state transitions (skip noisy mid-download ticks)
      if (status !== 'downloading' || dlProgress === 0 || dlProgress === 100) {
        recordHistory({
          packageId,
          component: 'student_client',
          fromVersion: pc.client_version || '1.0.0',
          toVersion: installedVersion,
          targetComputerId: pc.id,
          targetHostname: pc.hostname,
          action: status === 'updated' ? 'applied' : status,
          outcome: status === 'failed' ? 'failed' : 'success',
          summary: lastError || `Client ${pc.hostname} reported update status "${status}" (v${installedVersion}).`,
          performedBy: pc.hostname,
        });
      }

      return sendJson(res, 200, { ok: true, status, installedVersion, downloadProgress: dlProgress, installProgress: instProgress, rollbackStatus });
    }

    // --- Super Admin-Only Software Updates API ---
    if (!pathname.startsWith('/api/updates')) return false;

    if (method === 'GET' && pathname === '/api/updates/overview') {
      const admin = ensureSuperAdmin(req, res, 'viewing Software Updates');
      if (!admin) return true;
      return sendJson(res, 200, buildOverview());
    }

    // Manage Trusted Publisher Ed25519 Public Keys
    if (method === 'POST' && pathname === '/api/updates/publishers') {
      const admin = ensureSuperAdmin(req, res, 'adding a trusted update publisher');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const publisherId = String(body.publisherId ?? '').trim();
      const displayName = String(body.displayName ?? '').trim();
      const publicKeyPem = String(body.publicKeyPem ?? '').trim();

      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(publisherId)) {
        return sendJson(res, 400, { error: 'Publisher ID must be 3–64 characters (letters, numbers, ., _, -).' });
      }
      if (!displayName) return sendJson(res, 400, { error: 'Display name is required.' });
      if (/PRIVATE KEY/i.test(publicKeyPem)) {
        return sendJson(res, 400, { error: 'Never upload a private key. Provide the Ed25519 public key PEM only.' });
      }
      try {
        const keyObj = crypto.createPublicKey(publicKeyPem);
        if (keyObj.asymmetricKeyType !== 'ed25519') {
          return sendJson(res, 400, { error: 'Trusted publisher key must be an Ed25519 public key (PEM).' });
        }
      } catch {
        return sendJson(res, 400, { error: 'Invalid Ed25519 public key PEM format.' });
      }

      const dup = db
        .prepare('SELECT id FROM software_update_trusted_publishers WHERE publisher_id = ?')
        .get(publisherId);
      if (dup) return sendJson(res, 409, { error: `Publisher "${publisherId}" is already registered.` });

      const id = `pub-${crypto.randomBytes(5).toString('hex')}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO software_update_trusted_publishers (id, publisher_id, display_name, public_key_pem, is_active, added_by, created_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      ).run(id, publisherId, displayName, publicKeyPem, admin.fullName, nowIso);

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'UPDATE_PUBLISHER_ADDED',
        targetType: 'trusted_publisher',
        targetId: id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Added trusted Ed25519 update publisher "${publisherId}" (${displayName}).`,
      });

      return sendJson(res, 201, { ok: true, id, publisherId, displayName });
    }

    const delPubMatch = pathname.match(/^\/api\/updates\/publishers\/([^/]+)$/);
    if (method === 'DELETE' && delPubMatch) {
      const admin = ensureSuperAdmin(req, res, 'removing a trusted update publisher');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const pubId = decodeURIComponent(delPubMatch[1]);
      const row = db.prepare('SELECT * FROM software_update_trusted_publishers WHERE id = ?').get(pubId);
      if (!row) return sendJson(res, 404, { error: 'Trusted publisher not found.' });
      db.prepare('DELETE FROM software_update_trusted_publishers WHERE id = ?').run(pubId);
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'UPDATE_PUBLISHER_REMOVED',
        targetType: 'trusted_publisher',
        targetId: pubId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Removed trusted update publisher "${row.publisher_id}".`,
      });
      return sendJson(res, 200, { ok: true });
    }

    // Import & Verify Digitally Signed Update Package (Rejects arbitrary/unsigned/tampered EXEs!)
    if (method === 'POST' && pathname === '/api/updates/packages/import') {
      const admin = ensureSuperAdmin(req, res, 'importing a signed update package');
      if (!admin) return true;
      const body = await readJsonBody(req, 65 * 1024 * 1024);
      if (!requireReauth(admin, res, body)) return true;

      const manifest = body.manifest;
      const signatureBase64 = String(body.signatureBase64 ?? '').trim();
      const packageBase64 = String(body.packageBase64 ?? '').trim();

      if (!manifest || typeof manifest !== 'object') {
        return sendJson(res, 400, {
          code: 'UNSIGNED_PACKAGE_REJECTED',
          error: 'Arbitrary executable uploads are rejected. A signed update manifest (.smbmupd.json) is required.',
        });
      }
      if (!signatureBase64) {
        return sendJson(res, 400, {
          code: 'MISSING_SIGNATURE',
          error: 'Digital signature (Ed25519) is required to import an update package.',
        });
      }
      if (!packageBase64) {
        return sendJson(res, 400, { error: 'Update installer package content is required.' });
      }

      const component = String(manifest.component ?? '').trim();
      const version = String(manifest.version ?? '').trim();
      const minRequiredVersion = String(manifest.minRequiredVersion ?? '0.0.0').trim();
      const publisherId = String(manifest.publisherId ?? '').trim();
      const fileName = sanitizeInstallerFileName(manifest.fileName);

      if (!ALLOWED_COMPONENTS.has(component)) {
        return sendJson(res, 400, { error: 'Manifest component must be "admin_server" or "student_client".' });
      }
      if (!isValidSemver(version)) {
        return sendJson(res, 400, { error: 'Manifest version must use semantic versioning (e.g., 1.1.0).' });
      }
      if (!isValidSemver(minRequiredVersion)) {
        return sendJson(res, 400, { error: 'minRequiredVersion must use semantic versioning.' });
      }
      if (!fileName) {
        return sendJson(res, 400, { error: 'Only safe Inno Setup installer .exe filenames are permitted.' });
      }

      // Check trusted publisher exists and is active
      const publisher = db
        .prepare('SELECT * FROM software_update_trusted_publishers WHERE publisher_id = ? AND is_active = 1')
        .get(publisherId);
      if (!publisher) {
        recordHistory({
          component,
          toVersion: version,
          action: 'rejected',
          outcome: 'failed',
          summary: `Rejected package ${fileName} v${version}: untrusted publisher "${publisherId || 'unknown'}".`,
          performedBy: admin.fullName,
        });
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'UPDATE_PACKAGE_REJECTED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Rejected update package ${fileName} v${version}: untrusted publisher "${publisherId}".`,
        });
        return sendJson(res, 403, {
          code: 'UNTRUSTED_PUBLISHER',
          error: `Publisher "${publisherId}" is not in the Trusted Publishers list.`,
        });
      }

      // Verify Ed25519 publisher signature over canonical manifest
      const sigOk = verifyManifestEd25519Signature(manifest, signatureBase64, publisher.public_key_pem);
      if (!sigOk) {
        recordHistory({
          component,
          toVersion: version,
          action: 'rejected',
          outcome: 'failed',
          summary: `Rejected package ${fileName} v${version}: invalid Ed25519 publisher signature.`,
          performedBy: admin.fullName,
        });
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'UPDATE_PACKAGE_REJECTED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Rejected update package ${fileName} v${version}: signature verification failed.`,
        });
        return sendJson(res, 403, {
          code: 'INVALID_SIGNATURE',
          error: 'Publisher digital signature verification failed. Package may be forged or modified.',
        });
      }

      // Verify exact SHA-256 checksum and byte size of uploaded installer bytes
      const pkgBuf = Buffer.from(packageBase64, 'base64');
      if (pkgBuf.length < 2 || pkgBuf[0] !== 0x4d || pkgBuf[1] !== 0x5a) {
        return sendJson(res, 400, {
          code: 'INVALID_PE_INSTALLER',
          error: 'Uploaded file is not a valid Windows PE installer executable.',
        });
      }
      const actualSha = crypto.createHash('sha256').update(pkgBuf).digest('hex').toUpperCase();
      const expectedSha = String(manifest.sha256 ?? '').trim().toUpperCase();
      if (pkgBuf.length !== Number(manifest.sizeBytes) || actualSha !== expectedSha) {
        recordHistory({
          component,
          toVersion: version,
          action: 'rejected',
          outcome: 'failed',
          summary: `Rejected package ${fileName} v${version}: SHA-256 checksum or byte size mismatch (tampered package).`,
          performedBy: admin.fullName,
        });
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'UPDATE_PACKAGE_REJECTED',
          ipAddress: cleanIp,
          outcome: 'failed',
          summary: `Rejected modified update package ${fileName} v${version}: integrity check failed.`,
        });
        return sendJson(res, 400, {
          code: 'CHECKSUM_MISMATCH',
          error: 'Package SHA-256 checksum or size does not match the signed manifest. Upload rejected.',
        });
      }

      // Prevent accidental version downgrade
      const currentVersion =
        component === 'admin_server'
          ? String(store.getSetting('installedAdminServerVersion', ADMIN_SERVER_VERSION))
          : '1.0.0';
      if (compareSemver(version, currentVersion) < 0) {
        return sendJson(res, 409, {
          code: 'DOWNGRADE_REJECTED',
          error: `Version ${version} is older than installed ${component} version ${currentVersion}. Use Rollback to revert instead.`,
        });
      }
      if (compareSemver(currentVersion, minRequiredVersion) < 0) {
        return sendJson(res, 409, {
          code: 'MIN_VERSION_NOT_MET',
          error: `Installed version ${currentVersion} does not meet minimum required version ${minRequiredVersion}.`,
        });
      }

      const dupPkg = db
        .prepare('SELECT id FROM software_update_packages WHERE component = ? AND version = ?')
        .get(component, version);
      if (dupPkg) {
        return sendJson(res, 409, { error: `Update package ${component} v${version} is already imported.` });
      }

      // Persist verified package into local offline LAN repository
      const storedName = `${component}-${version}-${fileName}`;
      const storedPath = path.join(updatesDir, storedName);
      fs.writeFileSync(storedPath, pkgBuf, { mode: 0o600 });

      const pkgId = `upd-${crypto.randomBytes(6).toString('hex')}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO software_update_packages
         (id, component, version, file_name, file_path, size_bytes, sha256, min_required_version,
          publisher_id, signature_base64, manifest_json, release_notes, published_at, verified,
          status, uploaded_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'available', ?, ?, ?)`,
      ).run(
        pkgId,
        component,
        version,
        fileName,
        storedPath,
        pkgBuf.length,
        actualSha,
        minRequiredVersion,
        publisherId,
        signatureBase64,
        JSON.stringify(manifest),
        String(manifest.releaseNotes ?? '').slice(0, 4000),
        String(manifest.publishedAtIso ?? nowIso),
        admin.fullName,
        nowIso,
        nowIso,
      );

      // Update per-computer status for student_client packages
      if (component === 'student_client') {
        const pcs = db
          .prepare(`SELECT id, client_version FROM computers WHERE source = 'windows_client' AND enrollment_status != 'revoked'`)
          .all();
        for (const pc of pcs) {
          const curVer = pc.client_version || BUNDLED_CLIENT_VERSION;
          if (compareSemver(version, curVer) > 0) {
            db.prepare(
              `INSERT INTO computer_update_status (computer_id, installed_version, target_version, package_id, status, updated_at)
               VALUES (?, ?, ?, ?, 'update_available', ?)
               ON CONFLICT(computer_id) DO UPDATE SET
                 target_version = excluded.target_version,
                 package_id = excluded.package_id,
                 status = 'update_available',
                 updated_at = excluded.updated_at`,
            ).run(pc.id, curVer, version, pkgId, nowIso);
          }
        }
      }

      recordHistory({
        packageId: pkgId,
        component,
        fromVersion: currentVersion,
        toVersion: version,
        action: 'imported',
        outcome: 'success',
        summary: `Verified & imported signed ${component} v${version} (${fileName}, publisher=${publisherId}).`,
        performedBy: admin.fullName,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'UPDATE_PACKAGE_IMPORTED',
        targetType: 'software_update_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Imported verified signed package ${component} v${version} (SHA-256 ${actualSha.slice(0, 16)}…, publisher=${publisherId}).`,
      });

      const created = db.prepare('SELECT * FROM software_update_packages WHERE id = ?').get(pkgId);
      return sendJson(res, 201, { ok: true, package: mapPackageRow(created) });
    }

    // Download verified package (Super Admin)
    const dlMatch = pathname.match(/^\/api\/updates\/packages\/([^/]+)\/download$/);
    if (method === 'GET' && dlMatch) {
      const admin = ensureSuperAdmin(req, res, 'downloading an update package');
      if (!admin) return true;
      const pkg = db
        .prepare('SELECT * FROM software_update_packages WHERE id = ? AND verified = 1')
        .get(decodeURIComponent(dlMatch[1]));
      if (!pkg || !fs.existsSync(pkg.file_path)) {
        return sendJson(res, 404, { error: 'Update package not found on disk.' });
      }
      const data = fs.readFileSync(pkg.file_path);
      const actualSha = crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
      if (actualSha !== pkg.sha256) {
        return sendJson(res, 500, { error: 'Stored package checksum mismatch. Download aborted.' });
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(data.length));
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.file_name}"`);
      res.setHeader('X-Checksum-SHA256', pkg.sha256);
      res.end(data);
      return true;
    }

    // Schedule Update Maintenance Window
    const schedMatch = pathname.match(/^\/api\/updates\/packages\/([^/]+)\/schedule$/);
    if (method === 'POST' && schedMatch) {
      const admin = ensureSuperAdmin(req, res, 'scheduling a software update');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;
      const pkgId = decodeURIComponent(schedMatch[1]);
      const pkg = db.prepare('SELECT * FROM software_update_packages WHERE id = ? AND verified = 1').get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Verified update package not found.' });
      const scheduledForIso = String(body.scheduledForIso ?? '').trim();
      if (!scheduledForIso || Number.isNaN(new Date(scheduledForIso).getTime())) {
        return sendJson(res, 400, { error: 'Provide a valid scheduled date/time (ISO-8601).' });
      }
      const nowIso = new Date().toISOString();
      db.prepare(`UPDATE software_update_packages SET status = 'scheduled', scheduled_for = ?, updated_at = ? WHERE id = ?`).run(
        scheduledForIso,
        nowIso,
        pkgId,
      );

      let targetedCount = 0;
      if (pkg.component === 'student_client') {
        const targetIds = Array.isArray(body.computerIds) && body.computerIds.length > 0
          ? body.computerIds
          : db
              .prepare(`SELECT id FROM computers WHERE source = 'windows_client' AND enrollment_status != 'revoked'`)
              .all()
              .map((r) => r.id);
        for (const cid of targetIds) {
          const pc = db.prepare('SELECT id, hostname, client_version FROM computers WHERE id = ?').get(String(cid));
          if (!pc) continue;
          db.prepare(
            `INSERT INTO computer_update_status (computer_id, installed_version, target_version, package_id, status, scheduled_for, updated_at)
             VALUES (?, ?, ?, ?, 'scheduled', ?, ?)
             ON CONFLICT(computer_id) DO UPDATE SET
               target_version = excluded.target_version,
               package_id = excluded.package_id,
               status = 'scheduled',
               scheduled_for = excluded.scheduled_for,
               updated_at = excluded.updated_at`,
          ).run(pc.id, pc.client_version || BUNDLED_CLIENT_VERSION, pkg.version, pkgId, scheduledForIso, nowIso);
          targetedCount += 1;
        }
      }

      recordHistory({
        packageId: pkgId,
        component: pkg.component,
        toVersion: pkg.version,
        action: 'scheduled',
        outcome: 'success',
        summary: `Scheduled ${pkg.component} v${pkg.version} for ${scheduledForIso}${targetedCount > 0 ? ` (${targetedCount} computer(s))` : ''}.`,
        performedBy: admin.fullName,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'UPDATE_SCHEDULED',
        targetType: 'software_update_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Scheduled update ${pkg.component} v${pkg.version} for ${scheduledForIso}.`,
      });
      return sendJson(res, 200, { ok: true, scheduledForIso, targetedCount });
    }

    // Stage Admin Server Upgrade (MANDATORY automatic encrypted backup first!)
    const stateFilePath = path.join(updatesDir, 'server-update-status.json');

    if (method === 'GET' && pathname === '/api/updates/server-progress') {
      const admin = ensureSuperAdmin(req, res, 'viewing server update progress');
      if (!admin) return true;
      if (!fs.existsSync(stateFilePath)) {
        return sendJson(res, 200, { active: false, state: 'idle', percent: 0, message: '' });
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
        return sendJson(res, 200, { active: !['completed', 'rolled_back', 'failed', 'idle'].includes(parsed.state), ...parsed });
      } catch {
        return sendJson(res, 200, { active: false, state: 'idle', percent: 0, message: '' });
      }
    }

    const installSrvMatch = pathname.match(/^\/api\/updates\/packages\/([^/]+)\/install-server-update$/);
    if (method === 'POST' && installSrvMatch) {
      const admin = ensureSuperAdmin(req, res, 'installing an Admin Server update');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (body.confirmInstall !== true) {
        return sendJson(res, 400, { error: 'Explicit confirmation is required before installing an Admin Server update.' });
      }
      if (!requireReauth(admin, res, body)) return true;

      const pkgId = decodeURIComponent(installSrvMatch[1]);
      const pkg = db
        .prepare(`SELECT * FROM software_update_packages WHERE id = ? AND component = 'admin_server' AND verified = 1`)
        .get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Verified Admin Server update package not found.' });
      if (!fs.existsSync(pkg.file_path)) {
        return sendJson(res, 404, { error: 'Update installer file is missing from disk.' });
      }

      // Re-verify package SHA-256 on disk BEFORE creating backup or invoking updater
      const actualSha = crypto.createHash('sha256').update(fs.readFileSync(pkg.file_path)).digest('hex').toUpperCase();
      if (actualSha !== pkg.sha256) {
        return sendJson(res, 400, { error: 'Package SHA-256 integrity mismatch on disk. Installation aborted.' });
      }

      // Automatically create and verify encrypted full DR backup
      const backupRes = createPreUpgradeBackup({
        admin,
        passphrase: body.backupPassphrase,
        notes: `Automatic verified full DR backup before Admin Server install v${pkg.version}`,
      });
      if (!backupRes || !backupRes.id) {
        return sendJson(res, 500, { error: 'Automatic pre-upgrade backup failed. Installation aborted.' });
      }

      const nowIso = new Date().toISOString();
      const backupFilePath = backupRes.filePath || path.join(config.backupDir || path.join(path.dirname(config.dbPath), '..', 'backups'), backupRes.fileName);

      // Export trusted Ed25519 public keys ONLY (never private keys) + signed manifest wrapper
      const pubRows = db
        .prepare(`SELECT publisher_id, public_key_pem FROM software_update_trusted_publishers WHERE is_active = 1`)
        .all();
      const pubMap = {};
      for (const r of pubRows) {
        if (String(r.public_key_pem).includes('BEGIN PUBLIC KEY') && !/PRIVATE KEY/i.test(r.public_key_pem)) {
          pubMap[r.publisher_id] = r.public_key_pem;
        }
      }
      const trustedKeysPath = path.join(updatesDir, 'admin-trusted-publishers.json');
      fs.writeFileSync(trustedKeysPath, JSON.stringify(pubMap, null, 2), 'utf8');

      const manifestPath = path.join(updatesDir, `${pkg.id}-manifest.smbmupd.json`);
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({ manifest: JSON.parse(pkg.manifest_json), signatureBase64: pkg.signature_base64 }, null, 2),
        'utf8',
      );

      const currentVersion = String(store.getSetting('installedAdminServerVersion', ADMIN_SERVER_VERSION));
      const installDir = path.dirname(path.dirname(path.resolve(config.staticDistDir || updatesDir)));
      const dataRoot = path.dirname(path.resolve(config.dbPath));
      const planPath = path.join(updatesDir, `admin-upgrade-plan-${pkg.id}.json`);
      const planObj = {
        packageId: pkg.id,
        targetVersion: pkg.version,
        currentVersion,
        installerPath: pkg.file_path,
        manifestPath,
        trustedKeysPath,
        installDir,
        dataRoot: path.dirname(dataRoot),
        backupFilePath,
        backupId: backupRes.id,
        healthUrl: `${config.publicServerUrl}/api/health`,
        certFingerprintSha256: '',
        serviceName: 'SMBMLabAdminService',
        stateFilePath,
      };
      fs.writeFileSync(planPath, JSON.stringify(planObj, null, 2), 'utf8');

      const updaterExe = path.join(path.dirname(config.clientExePath), 'SMBM-Lab-Admin-Updater.exe');
      const updaterAvailable = fs.existsSync(updaterExe);
      const executeDetached = Boolean(body.executeNow) && process.env.SMBM_ADMIN_SERVICE_MODE === '1' && updaterAvailable;

      const initialState = {
        state: executeDetached ? 'queued' : 'staged_for_install',
        percent: executeDetached ? 10 : 25,
        message: executeDetached
          ? `Backup ${backupRes.id} verified. Launching SMBM-Lab-Admin-Updater.exe...`
          : `Backup ${backupRes.id} verified & upgrade plan prepared. Run updater manually on non-service dev hosts.`,
        targetVersion: pkg.version,
        previousVersion: currentVersion,
        backupId: backupRes.id,
        startedAtIso: nowIso,
        updatedAtIso: nowIso,
      };
      fs.writeFileSync(stateFilePath, JSON.stringify(initialState, null, 2), 'utf8');

      if (executeDetached) {
        const child = spawn(updaterExe, ['--apply-update', '--plan', planPath], {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
      }

      db.prepare(`UPDATE software_update_packages SET status = 'staged', backup_id = ?, updated_at = ? WHERE id = ?`).run(
        backupRes.id,
        nowIso,
        pkgId,
      );

      recordHistory({
        packageId: pkgId,
        component: 'admin_server',
        fromVersion: currentVersion,
        toVersion: pkg.version,
        action: executeDetached ? 'installing' : 'staged',
        outcome: 'success',
        backupId: backupRes.id,
        summary: `Verified backup ${backupRes.id} created and Admin Server v${pkg.version} ${executeDetached ? 'auto-update launched' : 'plan prepared (dry-run safe mode)'}.`,
        performedBy: admin.fullName,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SERVER_UPDATE_INSTALL_TRIGGERED',
        targetType: 'software_update_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Triggered Admin Server v${pkg.version} update (backup=${backupRes.id}, detachedLaunched=${executeDetached}).`,
      });

      return sendJson(res, 202, {
        ok: true,
        launched: executeDetached,
        updaterAvailable,
        planPath,
        backup: backupRes,
        progress: initialState,
        command: `"${updaterExe}" --apply-update --plan "${planPath}"`,
      });
    }

    const stageMatch = pathname.match(/^\/api\/updates\/packages\/([^/]+)\/stage-server-upgrade$/);
    if (method === 'POST' && stageMatch) {
      const admin = ensureSuperAdmin(req, res, 'staging an Admin Server upgrade');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const pkgId = decodeURIComponent(stageMatch[1]);
      const pkg = db
        .prepare(`SELECT * FROM software_update_packages WHERE id = ? AND component = 'admin_server' AND verified = 1`)
        .get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Verified Admin Server update package not found.' });

      // Automatic encrypted backup before staging server upgrade
      const backupRes = createPreUpgradeBackup({
        admin,
        passphrase: body.backupPassphrase,
        notes: `Automatic pre-upgrade backup before Admin Server v${pkg.version}`,
      });
      if (!backupRes || !backupRes.id) {
        return sendJson(res, 500, { error: 'Pre-upgrade backup failed. Server upgrade was NOT staged.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(`UPDATE software_update_packages SET status = 'staged', backup_id = ?, updated_at = ? WHERE id = ?`).run(
        backupRes.id,
        nowIso,
        pkgId,
      );

      const upgradeCommand = `"${pkg.file_path}" /VERYSILENT /NORESTART /SUPPRESSMSGBOXES /LOG="%TEMP%\\smbm-admin-upgrade-${pkg.version}.log"`;
      recordHistory({
        packageId: pkgId,
        component: 'admin_server',
        fromVersion: String(store.getSetting('installedAdminServerVersion', ADMIN_SERVER_VERSION)),
        toVersion: pkg.version,
        action: 'staged',
        outcome: 'success',
        backupId: backupRes.id,
        summary: `Created automatic pre-upgrade backup ${backupRes.fileName} and staged Admin Server v${pkg.version}.`,
        performedBy: admin.fullName,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SERVER_UPDATE_STAGED',
        targetType: 'software_update_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Staged Admin Server upgrade v${pkg.version} with automatic backup ${backupRes.id}. Live server NOT modified automatically.`,
      });

      return sendJson(res, 200, {
        ok: true,
        packageId: pkgId,
        backup: backupRes,
        upgradeCommand,
        preservedNotice:
          'SQLite database, TLS certificates, enrollment records, accounts, permissions, and service configuration in C:\\ProgramData\\SMBM Lab Admin are preserved.',
      });
    }

    // Distribute Student Client Update for Offline LAN Download
    const distMatch = pathname.match(/^\/api\/updates\/packages\/([^/]+)\/distribute-clients$/);
    if (method === 'POST' && distMatch) {
      const admin = ensureSuperAdmin(req, res, 'distributing a student client update');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const pkgId = decodeURIComponent(distMatch[1]);
      const pkg = db
        .prepare(`SELECT * FROM software_update_packages WHERE id = ? AND component = 'student_client' AND verified = 1`)
        .get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Verified Student Client update package not found.' });

      const targetIds = Array.isArray(body.computerIds) && body.computerIds.length > 0
        ? body.computerIds
        : db
            .prepare(`SELECT id FROM computers WHERE source = 'windows_client' AND enrollment_status != 'revoked'`)
            .all()
            .map((r) => r.id);

      const nowIso = new Date().toISOString();
      let stagedCount = 0;
      let offlineWaitingCount = 0;
      for (const cid of targetIds) {
        const pc = db.prepare('SELECT id, hostname, client_version, online_status FROM computers WHERE id = ?').get(String(cid));
        if (!pc) continue;
        const targetStatus = pc.online_status === 'online' ? 'staged' : 'offline_waiting';
        if (targetStatus === 'offline_waiting') offlineWaitingCount += 1;
        db.prepare(
          `INSERT INTO computer_update_status (computer_id, installed_version, target_version, package_id, status, download_progress, install_progress, last_error, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, 0, NULL, ?)
           ON CONFLICT(computer_id) DO UPDATE SET
             target_version = excluded.target_version,
             package_id = excluded.package_id,
             status = excluded.status,
             download_progress = 0,
             install_progress = 0,
             last_error = NULL,
             updated_at = excluded.updated_at`,
        ).run(pc.id, pc.client_version || '1.0.0', pkg.version, pkgId, targetStatus, nowIso);
        stagedCount += 1;
      }

      db.prepare(`UPDATE software_update_packages SET status = 'staged', updated_at = ? WHERE id = ?`).run(
        nowIso,
        pkgId,
      );

      recordHistory({
        packageId: pkgId,
        component: 'student_client',
        toVersion: pkg.version,
        action: 'staged',
        outcome: 'success',
        summary: `Staged Student Client v${pkg.version} for offline LAN HTTPS distribution to ${stagedCount} enrolled computer(s) (${offlineWaitingCount} offline/waiting).`,
        performedBy: admin.fullName,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLIENT_UPDATE_DISTRIBUTED',
        targetType: 'software_update_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Staged Student Client v${pkg.version} for ${stagedCount} enrolled PC(s) (${offlineWaitingCount} offline/waiting).`,
      });

      return sendJson(res, 200, { ok: true, stagedCount, offlineWaitingCount, offlineDownloadPath: `/api/client/updates/${pkgId}/download` });
    }

    // Retry Failed / Rolled-Back Updates (Super Admin only)
    const retryMatch = pathname.match(/^\/api\/updates\/packages\/([^/]+)\/retry-failed$/);
    if (method === 'POST' && retryMatch) {
      const admin = ensureSuperAdmin(req, res, 'retrying failed updates');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const pkgId = decodeURIComponent(retryMatch[1]);
      const pkg = db
        .prepare(`SELECT * FROM software_update_packages WHERE id = ? AND component = 'student_client' AND verified = 1`)
        .get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Verified Student Client update package not found.' });

      const failedRows = db
        .prepare(
          `SELECT u.computer_id, u.retry_count, c.online_status, c.hostname
           FROM computer_update_status u
           JOIN computers c ON c.id = u.computer_id
           WHERE u.package_id = ? AND u.status IN ('failed', 'rolled_back')`,
        )
        .all(pkgId);

      const filterSet = Array.isArray(body.computerIds) && body.computerIds.length > 0
        ? new Set(body.computerIds.map(String))
        : null;

      const nowIso = new Date().toISOString();
      let retriedCount = 0;
      for (const row of failedRows) {
        if (filterSet && !filterSet.has(row.computer_id)) continue;
        const nextStatus = row.online_status === 'online' ? 'staged' : 'offline_waiting';
        db.prepare(
          `UPDATE computer_update_status
           SET status = ?, download_progress = 0, install_progress = 0, last_error = NULL,
               retry_count = COALESCE(retry_count, 0) + 1, updated_at = ?
           WHERE computer_id = ?`,
        ).run(nextStatus, nowIso, row.computer_id);
        retriedCount += 1;
      }

      if (retriedCount > 0) {
        recordHistory({
          packageId: pkgId,
          component: 'student_client',
          toVersion: pkg.version,
          action: 'retry',
          outcome: 'success',
          summary: `Queued retry for ${retriedCount} failed/rolled-back computer(s) targeting v${pkg.version}.`,
          performedBy: admin.fullName,
        });
        store.audit({
          actorUserId: admin.userId,
          actorName: admin.fullName,
          actorRole: admin.role,
          action: 'CLIENT_UPDATE_RETRY_QUEUED',
          targetType: 'software_update_package',
          targetId: pkgId,
          ipAddress: cleanIp,
          outcome: 'success',
          summary: `Queued retry for ${retriedCount} failed/rolled-back PC(s) (v${pkg.version}).`,
        });
      }

      return sendJson(res, 200, { ok: true, retriedCount });
    }

    // Rollback Update (Records rollback, links pre-upgrade backup, resets target statuses)
    const rbMatch = pathname.match(/^\/api\/updates\/packages\/([^/]+)\/rollback$/);
    if (method === 'POST' && rbMatch) {
      const admin = ensureSuperAdmin(req, res, 'rolling back a software update');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const pkgId = decodeURIComponent(rbMatch[1]);
      const pkg = db.prepare('SELECT * FROM software_update_packages WHERE id = ?').get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Update package not found.' });

      const reason = String(body.reason ?? 'Super Admin requested rollback').trim().slice(0, 300);
      const nowIso = new Date().toISOString();
      db.prepare(`UPDATE software_update_packages SET status = 'rolled_back', updated_at = ? WHERE id = ?`).run(
        nowIso,
        pkgId,
      );

      if (pkg.component === 'student_client') {
        db.prepare(`UPDATE computer_update_status SET status = 'rolled_back', target_version = NULL, updated_at = ? WHERE package_id = ?`).run(
          nowIso,
          pkgId,
        );
      }

      recordHistory({
        packageId: pkgId,
        component: pkg.component,
        fromVersion: pkg.version,
        toVersion: String(store.getSetting('installedAdminServerVersion', ADMIN_SERVER_VERSION)),
        action: 'rolled_back',
        outcome: 'success',
        backupId: pkg.backup_id ?? null,
        summary: `Rolled back ${pkg.component} v${pkg.version}. Reason: ${reason}`,
        performedBy: admin.fullName,
      });
      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'UPDATE_ROLLED_BACK',
        targetType: 'software_update_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Rolled back ${pkg.component} v${pkg.version} (backup=${pkg.backup_id ?? 'none'}). Reason: ${reason}`,
      });

      return sendJson(res, 200, {
        ok: true,
        packageId: pkgId,
        backupId: pkg.backup_id ?? null,
        instructions:
          pkg.component === 'admin_server'
            ? [
                pkg.backup_id
                  ? `Restore pre-upgrade backup (${pkg.backup_id}) under Server Management → Rollback & Recovery.`
                  : 'No automatic backup linked to this package; restore your most recent verified .smbmbak backup if needed.',
                'Re-run the previous signed SMBM-Lab-Admin-Setup.exe installer to revert binaries without losing ProgramData.',
              ]
            : [
                'Clients linked to this package are marked Rolled Back and will no longer pull this installer.',
                'To revert an already-upgraded workstation, run the previous signed SMBM-Lab-Setup.exe locally with administrator approval.',
              ],
      });
    }

    return false;
  }

  return { handle };
}
