import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './security.mjs';

const ALLOWED_EXT_RE = /\.(exe|msi)$/i;
// Block shell chaining / command-injection metacharacters in silent install args
const DANGEROUS_ARGS_RE = /[;&|`$<>^]/;

function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName ?? '').trim());
  if (!base || base !== String(rawName ?? '').trim()) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._() -]{2,120}$/.test(base)) return null;
  if (!ALLOWED_EXT_RE.test(base)) return null;
  return base;
}

function mapPackageRow(row, counts = {}) {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    fileName: row.file_name,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    installerType: row.installer_type,
    silentArgs: row.silent_args,
    requiresReboot: Boolean(row.requires_reboot),
    notes: row.notes ?? '',
    uploadedBy: row.uploaded_by,
    fileExists: row.file_path ? fs.existsSync(row.file_path) : false,
    counts: {
      total: counts.total ?? 0,
      installed: counts.installed ?? 0,
      pending: counts.pending ?? 0,
      failed: counts.failed ?? 0,
      offlineWaiting: counts.offlineWaiting ?? 0,
    },
    createdAtIso: row.created_at,
  };
}

/**
 * 3rd-Party Software Deployment Module (Offline School LAN HTTPS).
 * - Super Admin exclusive upload, deploy, retry, and delete
 * - Accepts approved .msi / .exe installers with SHA-256 verification
 * - Rejects shell metacharacters in silent install arguments
 * - Student PCs download over pinned TLS 1.2+, verify exact SHA-256, install silently, and report status
 */
export function createSoftwareDeploymentHandler({
  store,
  config,
  readJsonBody,
  sendJson,
  requireAdmin,
  requireReauth,
  getBearerToken,
}) {
  const db = store.raw;
  const repoDir = path.resolve(
    config.softwareRepoDir || path.join(path.dirname(config.backupDir || path.dirname(config.dbPath)), 'software-repo'),
  );
  fs.mkdirSync(repoDir, { recursive: true });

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
        error: 'Software Deployment is exclusive to Super Admin.',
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

  async function handle(req, res, pathname, method, remoteIp) {
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');

    // --- Enrolled Windows Client: Poll pending deployments, download verified installer, report result ---
    if (method === 'GET' && pathname === '/api/client/deployments/pending') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const rows = db
        .prepare(
          `SELECT p.id, p.name, p.version, p.file_name, p.size_bytes, p.sha256,
                  p.installer_type, p.silent_args, p.requires_reboot, s.status
           FROM software_deployment_status s
           JOIN deployed_software_packages p ON p.id = s.package_id
           WHERE s.computer_id = ? AND s.status IN ('pending', 'offline_waiting')
           ORDER BY s.updated_at ASC LIMIT 3`,
        )
        .all(pc.id);
      return sendJson(res, 200, {
        deployments: rows.map((r) => ({
          packageId: r.id,
          name: r.name,
          version: r.version,
          fileName: r.file_name,
          sizeBytes: r.size_bytes,
          sha256: r.sha256,
          installerType: r.installer_type,
          silentArgs: r.silent_args,
          requiresReboot: Boolean(r.requires_reboot),
          downloadPath: `/api/client/deployments/${encodeURIComponent(r.id)}/download`,
        })),
      });
    }

    if (method === 'GET' && pathname === '/api/client/deployments/next') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const r = db
        .prepare(
          `SELECT p.id, p.name, p.version, p.file_name, p.size_bytes, p.sha256,
                  p.installer_type, p.silent_args, p.requires_reboot
           FROM software_deployment_status s
           JOIN deployed_software_packages p ON p.id = s.package_id
           WHERE s.computer_id = ? AND s.status IN ('pending', 'offline_waiting')
           ORDER BY s.updated_at ASC LIMIT 1`,
        )
        .get(pc.id);
      if (!r) return sendJson(res, 200, { hasDeployment: false });
      return sendJson(res, 200, {
        hasDeployment: true,
        packageId: r.id,
        name: r.name,
        version: r.version,
        fileName: r.file_name,
        sizeBytes: r.size_bytes,
        sha256: r.sha256,
        installerType: r.installer_type,
        silentArgs: r.silent_args,
        requiresReboot: Boolean(r.requires_reboot),
        downloadPath: `/api/client/deployments/${encodeURIComponent(r.id)}/download`,
      });
    }

    const clientDlMatch = pathname.match(/^\/api\/client\/deployments\/([^/]+)\/download$/);
    if (method === 'GET' && clientDlMatch) {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const pkgId = decodeURIComponent(clientDlMatch[1]);
      const pkg = db.prepare('SELECT * FROM deployed_software_packages WHERE id = ?').get(pkgId);
      if (!pkg || !fs.existsSync(pkg.file_path)) {
        return sendJson(res, 404, { error: 'Deployment package not found.' });
      }
      const data = fs.readFileSync(pkg.file_path);
      const actualSha = crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
      if (actualSha !== pkg.sha256) {
        return sendJson(res, 500, { error: 'Package integrity check failed on server. Download aborted.' });
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(data.length));
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.file_name}"`);
      res.setHeader('X-Checksum-SHA256', pkg.sha256);
      res.end(data);
      return true;
    }

    const clientRepMatch = pathname.match(/^\/api\/client\/deployments\/([^/]+)\/report$/);
    if (method === 'POST' && clientRepMatch) {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const pkgId = decodeURIComponent(clientRepMatch[1]);
      const body = await readJsonBody(req);
      const status = String(body.status ?? '');
      const allowed = new Set(['downloading', 'installing', 'installed', 'failed']);
      if (!allowed.has(status)) return sendJson(res, 400, { error: 'Invalid deployment status.' });
      const progress = Math.max(0, Math.min(100, Number(body.progressPercent ?? (status === 'installed' ? 100 : 0))));
      const exitCode = body.exitCode !== undefined && body.exitCode !== null ? Number(body.exitCode) : null;
      const message = body.message ? String(body.message).slice(0, 300) : null;
      const nowIso = new Date().toISOString();

      db.prepare(
        `UPDATE software_deployment_status
         SET status = ?, progress_percent = ?, exit_code = ?, message = ?, updated_at = ?
         WHERE package_id = ? AND computer_id = ?`,
      ).run(status, progress, exitCode, message, nowIso, pkgId, pc.id);

      return sendJson(res, 200, { ok: true, status });
    }

    // --- Super Admin-Only Software Deployment API ---
    if (!pathname.startsWith('/api/deployments')) return false;

    if (method === 'GET' && pathname === '/api/deployments/overview') {
      const admin = ensureSuperAdmin(req, res, 'viewing Software Deployment');
      if (!admin) return true;

      const pkgs = db.prepare('SELECT * FROM deployed_software_packages ORDER BY created_at DESC').all();
      const statusRows = db
        .prepare(
          `SELECT s.*, c.hostname, c.ip_address, c.online_status
           FROM software_deployment_status s
           JOIN computers c ON c.id = s.computer_id
           ORDER BY c.hostname ASC`,
        )
        .all();

      const computers = db
        .prepare(
          `SELECT id, hostname, ip_address, group_id, online_status
           FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'
           ORDER BY hostname ASC`,
        )
        .all();

      const countsByPkg = new Map();
      const targetsByPkg = new Map();
      for (const s of statusRows) {
        const c = countsByPkg.get(s.package_id) ?? { total: 0, installed: 0, pending: 0, failed: 0, offlineWaiting: 0 };
        c.total += 1;
        if (s.status === 'installed') c.installed += 1;
        else if (s.status === 'failed') c.failed += 1;
        else if (s.status === 'offline_waiting') c.offlineWaiting += 1;
        else c.pending += 1;
        countsByPkg.set(s.package_id, c);

        const list = targetsByPkg.get(s.package_id) ?? [];
        list.push({
          computerId: s.computer_id,
          hostname: s.hostname,
          ipAddress: s.ip_address,
          onlineStatus: s.online_status,
          status: s.status,
          progressPercent: s.progress_percent,
          exitCode: s.exit_code,
          message: s.message,
          updatedAtIso: s.updated_at,
        });
        targetsByPkg.set(s.package_id, list);
      }

      return sendJson(res, 200, {
        packages: pkgs.map((p) => ({
          ...mapPackageRow(p, countsByPkg.get(p.id)),
          targets: targetsByPkg.get(p.id) ?? [],
        })),
        computers: computers.map((c) => ({
          id: c.id,
          hostname: c.hostname,
          ipAddress: c.ip_address,
          groupId: c.group_id,
          onlineStatus: c.online_status,
        })),
        repoDir,
      });
    }

    if (method === 'POST' && pathname === '/api/deployments/packages') {
      const admin = ensureSuperAdmin(req, res, 'uploading a software deployment package');
      if (!admin) return true;
      const body = await readJsonBody(req, 120 * 1024 * 1024);
      if (!requireReauth(admin, res, body)) return true;

      const name = String(body.name ?? '').trim().slice(0, 100);
      const version = String(body.version ?? '1.0').trim().slice(0, 40);
      const fileName = sanitizeFileName(body.fileName);
      const silentArgs = String(body.silentArgs ?? '').trim().slice(0, 200);
      const notes = String(body.notes ?? '').trim().slice(0, 500);
      const requiresReboot = Boolean(body.requiresReboot);
      const packageBase64 = String(body.packageBase64 ?? '').trim();

      if (!name) return sendJson(res, 400, { error: 'Software name is required (e.g., Scratch 3, Python 3.12).' });
      if (!fileName) return sendJson(res, 400, { error: 'Only valid .exe or .msi installer files are allowed.' });
      if (!packageBase64) return sendJson(res, 400, { error: 'Installer file content is required.' });
      if (DANGEROUS_ARGS_RE.test(silentArgs)) {
        return sendJson(res, 400, { error: 'Silent arguments must not contain shell operators (; & | ` $ < > ^).' });
      }

      const buf = Buffer.from(packageBase64, 'base64');
      if (buf.length < 64) return sendJson(res, 400, { error: 'Uploaded installer file is empty or too small.' });
      const ext = path.extname(fileName).toLowerCase();
      const installerType = ext === '.msi' ? 'msi' : 'exe';
      if (installerType === 'exe' && (buf[0] !== 0x4d || buf[1] !== 0x5a)) {
        return sendJson(res, 400, { error: 'Uploaded .exe is not a valid Windows PE executable.' });
      }

      const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
      const id = `app-${crypto.randomBytes(5).toString('hex')}`;
      const storedPath = path.join(repoDir, `${id}-${fileName}`);
      fs.writeFileSync(storedPath, buf, { mode: 0o600 });

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO deployed_software_packages
         (id, name, version, file_name, file_path, size_bytes, sha256, installer_type, silent_args, requires_reboot, notes, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        name,
        version,
        fileName,
        storedPath,
        buf.length,
        sha256,
        installerType,
        silentArgs || (installerType === 'msi' ? '/qn /norestart' : '/S'),
        requiresReboot ? 1 : 0,
        notes,
        admin.fullName,
        nowIso,
      );

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SOFTWARE_PACKAGE_UPLOADED',
        targetType: 'deployed_software_package',
        targetId: id,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Uploaded approved software package "${name}" v${version} (${fileName}, SHA-256 ${sha256.slice(0, 16)}…).`,
      });

      const created = db.prepare('SELECT * FROM deployed_software_packages WHERE id = ?').get(id);
      return sendJson(res, 201, { ok: true, package: mapPackageRow(created) });
    }

    const deployMatch = pathname.match(/^\/api\/deployments\/packages\/([^/]+)\/deploy$/);
    if (method === 'POST' && deployMatch) {
      const admin = ensureSuperAdmin(req, res, 'deploying software to student PCs');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const pkgId = decodeURIComponent(deployMatch[1]);
      const pkg = db.prepare('SELECT * FROM deployed_software_packages WHERE id = ?').get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Software package not found.' });

      const targetIds = Array.isArray(body.computerIds) && body.computerIds.length > 0
        ? body.computerIds.map(String)
        : db
            .prepare(`SELECT id FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'`)
            .all()
            .map((r) => r.id);

      const nowIso = new Date().toISOString();
      let queuedCount = 0;
      let offlineWaitingCount = 0;
      for (const cid of targetIds) {
        const pc = db.prepare('SELECT id, online_status FROM computers WHERE id = ?').get(cid);
        if (!pc) continue;
        const st = pc.online_status === 'online' ? 'pending' : 'offline_waiting';
        if (st === 'offline_waiting') offlineWaitingCount += 1;
        db.prepare(
          `INSERT INTO software_deployment_status (package_id, computer_id, status, progress_percent, exit_code, message, updated_at)
           VALUES (?, ?, ?, 0, NULL, 'Queued by Super Admin', ?)
           ON CONFLICT(package_id, computer_id) DO UPDATE SET
             status = excluded.status,
             progress_percent = 0,
             exit_code = NULL,
             message = 'Re-queued by Super Admin',
             updated_at = excluded.updated_at`,
        ).run(pkgId, pc.id, st, nowIso);
        queuedCount += 1;
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SOFTWARE_DEPLOYMENT_QUEUED',
        targetType: 'deployed_software_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Queued "${pkg.name}" v${pkg.version} for ${queuedCount} enrolled computer(s) (${offlineWaitingCount} offline/waiting).`,
      });

      return sendJson(res, 200, { ok: true, queuedCount, offlineWaitingCount });
    }

    const delMatch = pathname.match(/^\/api\/deployments\/packages\/([^/]+)$/);
    if (method === 'DELETE' && delMatch) {
      const admin = ensureSuperAdmin(req, res, 'removing a software deployment package');
      if (!admin) return true;
      const body = await readJsonBody(req);
      if (!requireReauth(admin, res, body)) return true;

      const pkgId = decodeURIComponent(delMatch[1]);
      const pkg = db.prepare('SELECT * FROM deployed_software_packages WHERE id = ?').get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Software package not found.' });
      try {
        if (pkg.file_path && fs.existsSync(pkg.file_path)) fs.unlinkSync(pkg.file_path);
      } catch { /* ignore */ }
      db.prepare('DELETE FROM deployed_software_packages WHERE id = ?').run(pkgId);

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'SOFTWARE_PACKAGE_DELETED',
        targetType: 'deployed_software_package',
        targetId: pkgId,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Deleted software package "${pkg.name}" v${pkg.version} from offline LAN repository.`,
      });

      return sendJson(res, 200, { ok: true });
    }

    return false;
  }

  return { handle };
}
