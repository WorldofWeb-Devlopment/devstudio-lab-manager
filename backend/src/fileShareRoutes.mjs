import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './security.mjs';
import { buildZipBuffer } from './zipBuilder.mjs';

const MAX_STREAM_BYTES = 500 * 1024 * 1024; // 500 MiB streaming cap (replaces old 85 MB base64 cap!)
const COLLECT_TTL_MS = 30 * 60_000; // 30 minutes
const BLOCKED_SCRIPT_EXT_RE = /\.(bat|cmd|ps1|vbs|vbe|jse|wsf|scr|pif|hta|com)$/i;
const SAFE_OPEN_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|pdf|txt|html?|pptx?|docx?|xlsx?|csv|mp4|mp3)$/i;

function sanitizeFileName(rawName) {
  let decoded = '';
  try {
    decoded = decodeURIComponent(String(rawName ?? '')).trim();
  } catch {
    decoded = String(rawName ?? '').trim();
  }
  const base = path.basename(decoded).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!base || base === '.' || base === '..') return null;
  if (base.length > 140) {
    const ext = path.extname(base);
    return base.slice(0, 140 - ext.length) + ext;
  }
  return base;
}

function sanitizeSegment(raw, fallback = 'General') {
  const clean = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 48);
  return clean || fallback;
}

function formatDateYmd(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatTimeStamp(date = new Date()) {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${h}-${m}-${s}`;
}

function streamRequestToFile(req, destPath, maxBytes) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(destPath, { mode: 0o600 });
    let total = 0;
    let failed = false;

    const fail = (err) => {
      if (failed) return;
      failed = true;
      out.destroy();
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch { /* ignore */ }
      reject(err);
    };

    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        req.pause();
        fail(Object.assign(new Error(`File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`), { statusCode: 413 }));
        return;
      }
      hash.update(chunk);
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });

    req.on('end', () => {
      if (failed) return;
      out.end(() => {
        if (total === 0) {
          try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch { /* ignore */ }
          return reject(Object.assign(new Error('Uploaded file is empty.'), { statusCode: 400 }));
        }
        resolve({ sizeBytes: total, sha256: hash.digest('hex').toUpperCase() });
      });
    });

    req.on('error', fail);
    out.on('error', fail);
  });
}

function dirSizeBytes(dir) {
  let total = 0;
  if (!dir || !fs.existsSync(dir)) return 0;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += dirSizeBytes(full);
      else total += fs.statSync(full).size;
    } catch { /* ignore */ }
  }
  return total;
}

/**
 * File & Folder Share + Student Work Collection API (v1.4.0).
 * - Teacher -> Students: streaming upload up to 500 MB (images, PDFs, Office, code, ZIP folders)
 * - Optional auto-extract ZIP & optional auto-open safe media/docs on student desktop
 * - Students -> Teacher: zero-password "Submit Work" dialog organized by Date / Class / PC_Name_Time
 * - Dashboard filter + individual download + Download All as ZIP + Storage cleanup
 */
export function createFileShareHandler({
  store,
  config,
  readJsonBody,
  sendJson,
  requirePermission,
  requireAnyPermission,
  getBearerToken,
}) {
  const db = store.raw;
  const sharedDir = path.resolve(
    config.sharedFilesDir || path.join(path.dirname(config.backupDir || path.dirname(config.dbPath)), 'shared-files'),
  );
  const collectedDir = path.resolve(
    config.collectedWorkDir || path.join(path.dirname(config.backupDir || path.dirname(config.dbPath)), 'collected-work'),
  );
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.mkdirSync(collectedDir, { recursive: true });

  function sweepExpiredCollectRequests() {
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE collect_work_requests SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?`,
    ).run(nowIso);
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

  function decodeHeader(req, name) {
    const raw = req.headers[name.toLowerCase()];
    if (raw === undefined || raw === null) return '';
    try {
      return decodeURIComponent(String(raw));
    } catch {
      return String(raw);
    }
  }

  async function handle(req, res, pathname, method, remoteIp) {
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');
    sweepExpiredCollectRequests();

    // --- Enrolled Windows Client Endpoints ---
    if (method === 'GET' && pathname === '/api/client/files/next') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;

      const f = db
        .prepare(
          `SELECT p.id, p.title, p.file_name, p.size_bytes, p.sha256, p.extract_zip, p.auto_open, p.target_folder
           FROM shared_file_deliveries d
           JOIN shared_file_packages p ON p.id = d.package_id
           WHERE d.computer_id = ? AND d.status IN ('pending', 'offline_waiting')
           ORDER BY d.updated_at ASC LIMIT 1`,
        )
        .get(pc.id);

      const cr = db
        .prepare(
          `SELECT id, class_section, period_label, instructions
           FROM collect_work_requests
           WHERE computer_id = ? AND status = 'pending' AND expires_at > ?
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(pc.id, new Date().toISOString());

      if (cr) {
        db.prepare(`UPDATE collect_work_requests SET status = 'prompted' WHERE id = ?`).run(cr.id);
      }

      return sendJson(res, 200, {
        hasFile: f ? 'true' : 'false',
        packageId: f ? f.id : '',
        title: f ? f.title : '',
        fileName: f ? f.file_name : '',
        sizeBytes: f ? String(f.size_bytes) : '0',
        sha256: f ? f.sha256 : '',
        extractZip: f && f.extract_zip ? 'true' : 'false',
        autoOpen: f && f.auto_open ? 'true' : 'false',
        targetFolder: f ? f.target_folder : 'desktop',
        downloadPath: f ? `/api/client/files/${encodeURIComponent(f.id)}/download` : '',
        hasCollectRequest: cr ? 'true' : 'false',
        collectRequestId: cr ? cr.id : '',
        collectClassSection: cr ? cr.class_section : '',
        collectPeriodLabel: cr ? (cr.period_label || '') : '',
        collectInstructions: cr ? (cr.instructions || '') : '',
      });
    }

    const clientDlMatch = pathname.match(/^\/api\/client\/files\/([^/]+)\/download$/);
    if (method === 'GET' && clientDlMatch) {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const pkgId = decodeURIComponent(clientDlMatch[1]);
      const pkg = db.prepare('SELECT * FROM shared_file_packages WHERE id = ?').get(pkgId);
      if (!pkg || !fs.existsSync(pkg.stored_path)) {
        return sendJson(res, 404, { error: 'Shared file not found.' });
      }
      const stat = fs.statSync(pkg.stored_path);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.file_name}"`);
      res.setHeader('X-Checksum-SHA256', pkg.sha256);
      fs.createReadStream(pkg.stored_path).pipe(res);
      return true;
    }

    const clientRepMatch = pathname.match(/^\/api\/client\/files\/([^/]+)\/report$/);
    if (method === 'POST' && clientRepMatch) {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const pkgId = decodeURIComponent(clientRepMatch[1]);
      const body = await readJsonBody(req);
      const status = String(body.status ?? '');
      if (!new Set(['downloading', 'delivered', 'failed']).has(status)) {
        return sendJson(res, 400, { error: 'Invalid delivery status.' });
      }
      db.prepare(
        `UPDATE shared_file_deliveries SET status = ?, message = ?, updated_at = ?
         WHERE package_id = ? AND computer_id = ?`,
      ).run(status, String(body.message ?? '').slice(0, 250), new Date().toISOString(), pkgId, pc.id);
      return sendJson(res, 200, { ok: true, status });
    }

    if (method === 'POST' && pathname === '/api/client/files/submit') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;

      const rawStudent = decodeHeader(req, 'x-student-name').trim().slice(0, 80);
      const rawClass = decodeHeader(req, 'x-class-section').trim().slice(0, 30);
      const rawPeriod = decodeHeader(req, 'x-period-label').trim().slice(0, 40);
      const rawCollectId = decodeHeader(req, 'x-collect-request-id').trim().slice(0, 40);
      const fileName = sanitizeFileName(decodeHeader(req, 'x-file-name'));

      if (!rawStudent) return sendJson(res, 400, { error: 'Student name is required.' });
      if (!rawClass) return sendJson(res, 400, { error: 'Class / Section is required.' });
      if (!fileName) return sendJson(res, 400, { error: 'Valid file name is required.' });
      if (BLOCKED_SCRIPT_EXT_RE.test(fileName)) {
        return sendJson(res, 400, { error: 'Executable script files (.bat, .ps1, .vbs, .cmd) cannot be submitted.' });
      }

      const now = new Date();
      const dateStr = formatDateYmd(now);
      const classFolder = sanitizeSegment(rawClass, 'Unassigned');
      const hostFolder = sanitizeSegment(pc.hostname, 'PC');
      const studentFolder = sanitizeSegment(rawStudent, 'Student');
      const subDir = path.join(
        collectedDir,
        dateStr,
        classFolder,
        `${hostFolder}_${studentFolder}_${formatTimeStamp(now)}`,
      );
      fs.mkdirSync(subDir, { recursive: true });
      const destPath = path.join(subDir, fileName);

      const { sizeBytes, sha256 } = await streamRequestToFile(req, destPath, MAX_STREAM_BYTES);
      const id = `sub-${crypto.randomBytes(5).toString('hex')}`;
      db.prepare(
        `INSERT INTO student_submissions
         (id, computer_id, hostname, student_name, class_section, period_label, file_name, stored_path, size_bytes, sha256, submission_date, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        pc.id,
        pc.hostname,
        rawStudent,
        rawClass.toUpperCase(),
        rawPeriod || null,
        fileName,
        destPath,
        sizeBytes,
        sha256,
        dateStr,
        now.toISOString(),
      );

      if (rawCollectId) {
        db.prepare(`UPDATE collect_work_requests SET status = 'submitted' WHERE id = ? AND computer_id = ?`).run(
          rawCollectId,
          pc.id,
        );
      }

      store.log({
        actorName: `${rawStudent} (${rawClass.toUpperCase()})`,
        actorRole: 'STUDENT',
        category: 'file_share',
        action: 'STUDENT_WORK_SUBMITTED',
        targetComputer: pc.hostname,
        outcome: 'success',
        summary: `${rawStudent} (${rawClass.toUpperCase()}) submitted "${fileName}" from ${pc.hostname} (${sizeBytes} bytes).`,
      });

      return sendJson(res, 201, {
        ok: true,
        submissionId: id,
        fileName,
        sizeBytes,
        savedFolder: `${dateStr}/${classFolder}/${path.basename(subDir)}`,
      });
    }

    // --- Admin Dashboard Endpoints ---
    if (!pathname.startsWith('/api/files')) return false;

    if (method === 'GET' && pathname === '/api/files/overview') {
      const admin = requireAnyPermission(req, res, ['classroom.file_share', 'classroom.collect_work']);
      if (!admin) return true;

      const url = new URL(req.url || '/', 'http://localhost');
      const filterDate = (url.searchParams.get('date') || '').trim();
      const filterClass = (url.searchParams.get('classSection') || '').trim().toUpperCase();
      const filterPc = (url.searchParams.get('hostname') || '').trim().toLowerCase();
      const filterQ = (url.searchParams.get('q') || '').trim().toLowerCase();

      const pkgs = db.prepare('SELECT * FROM shared_file_packages ORDER BY created_at DESC').all();
      const deliveries = db
        .prepare(
          `SELECT d.*, c.hostname, c.ip_address, c.online_status
           FROM shared_file_deliveries d
           JOIN computers c ON c.id = d.computer_id
           ORDER BY c.hostname ASC`,
        )
        .all();

      const delByPkg = new Map();
      const countsByPkg = new Map();
      for (const d of deliveries) {
        const list = delByPkg.get(d.package_id) ?? [];
        list.push({
          computerId: d.computer_id,
          hostname: d.hostname,
          ipAddress: d.ip_address,
          onlineStatus: d.online_status,
          status: d.status,
          message: d.message || '',
          updatedAtIso: d.updated_at,
        });
        delByPkg.set(d.package_id, list);

        const c = countsByPkg.get(d.package_id) ?? { total: 0, delivered: 0, pending: 0, offlineWaiting: 0, failed: 0 };
        c.total += 1;
        if (d.status === 'delivered') c.delivered += 1;
        else if (d.status === 'failed') c.failed += 1;
        else if (d.status === 'offline_waiting') c.offlineWaiting += 1;
        else c.pending += 1;
        countsByPkg.set(d.package_id, c);
      }

      let subRows = db.prepare('SELECT * FROM student_submissions ORDER BY submitted_at DESC LIMIT 500').all();
      const allClasses = Array.from(new Set(subRows.map((s) => s.class_section))).sort();
      const allDates = Array.from(new Set(subRows.map((s) => s.submission_date))).sort().reverse();

      if (filterDate) subRows = subRows.filter((s) => s.submission_date === filterDate);
      if (filterClass) subRows = subRows.filter((s) => s.class_section.toUpperCase() === filterClass);
      if (filterPc) subRows = subRows.filter((s) => s.hostname.toLowerCase().includes(filterPc));
      if (filterQ) {
        subRows = subRows.filter(
          (s) =>
            s.student_name.toLowerCase().includes(filterQ) ||
            s.file_name.toLowerCase().includes(filterQ) ||
            s.class_section.toLowerCase().includes(filterQ) ||
            s.hostname.toLowerCase().includes(filterQ),
        );
      }

      const computers = db
        .prepare(
          `SELECT id, hostname, ip_address, group_id, online_status
           FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'
           ORDER BY hostname ASC`,
        )
        .all();

      const sharedBytes = dirSizeBytes(sharedDir);
      const collectedBytes = dirSizeBytes(collectedDir);

      return sendJson(res, 200, {
        sharedFiles: pkgs.map((p) => ({
          id: p.id,
          title: p.title,
          fileName: p.file_name,
          sizeBytes: p.size_bytes,
          sha256: p.sha256,
          extractZip: Boolean(p.extract_zip),
          autoOpen: Boolean(p.auto_open),
          targetFolder: p.target_folder,
          notes: p.notes || '',
          uploadedBy: p.uploaded_by,
          createdAtIso: p.created_at,
          fileExists: p.stored_path ? fs.existsSync(p.stored_path) : false,
          counts: countsByPkg.get(p.id) ?? { total: 0, delivered: 0, pending: 0, offlineWaiting: 0, failed: 0 },
          deliveries: delByPkg.get(p.id) ?? [],
        })),
        submissions: subRows.map((s) => ({
          id: s.id,
          computerId: s.computer_id,
          hostname: s.hostname,
          studentName: s.student_name,
          classSection: s.class_section,
          periodLabel: s.period_label || '',
          fileName: s.file_name,
          sizeBytes: s.size_bytes,
          submissionDate: s.submission_date,
          submittedAtIso: s.submitted_at,
          fileExists: s.stored_path ? fs.existsSync(s.stored_path) : false,
        })),
        filters: { classes: allClasses, dates: allDates },
        computers: computers.map((c) => ({
          id: c.id,
          hostname: c.hostname,
          ipAddress: c.ip_address,
          groupId: c.group_id,
          onlineStatus: c.online_status,
        })),
        storage: {
          sharedBytes,
          collectedBytes,
          totalBytes: sharedBytes + collectedBytes,
          maxFileSizeMb: Math.round(MAX_STREAM_BYTES / (1024 * 1024)),
        },
      });
    }

    // Teacher streaming upload -> delivers to Desktop\Lab Files or Documents\Lab Files
    if (method === 'POST' && pathname === '/api/files/share') {
      const admin = requirePermission(req, res, 'classroom.file_share');
      if (!admin) return true;

      const fileName = sanitizeFileName(decodeHeader(req, 'x-file-name'));
      if (!fileName) return sendJson(res, 400, { error: 'Valid filename is required.' });
      if (BLOCKED_SCRIPT_EXT_RE.test(fileName)) {
        return sendJson(res, 400, { error: 'Script files (.bat, .cmd, .ps1, .vbs) cannot be shared for safety.' });
      }

      const title = decodeHeader(req, 'x-title').trim().slice(0, 120) || fileName;
      const notes = decodeHeader(req, 'x-notes').trim().slice(0, 300);
      const extractZip = decodeHeader(req, 'x-extract-zip') === 'true' && /\.zip$/i.test(fileName);
      const autoOpen = decodeHeader(req, 'x-auto-open') === 'true' && SAFE_OPEN_EXT_RE.test(fileName);
      const targetFolder = decodeHeader(req, 'x-target-folder') === 'documents' ? 'documents' : 'desktop';
      const rawIds = decodeHeader(req, 'x-computer-ids').trim();

      const id = `shr-${crypto.randomBytes(5).toString('hex')}`;
      const storedPath = path.join(sharedDir, `${id}-${fileName}`);
      const { sizeBytes, sha256 } = await streamRequestToFile(req, storedPath, MAX_STREAM_BYTES);

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO shared_file_packages
         (id, title, file_name, stored_path, size_bytes, sha256, mime_type, extract_zip, auto_open, target_folder, notes, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'application/octet-stream', ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        title,
        fileName,
        storedPath,
        sizeBytes,
        sha256,
        extractZip ? 1 : 0,
        autoOpen ? 1 : 0,
        targetFolder,
        notes,
        admin.fullName,
        nowIso,
      );

      let targetPcs;
      if (rawIds) {
        const wanted = rawIds.split(',').map((s) => s.trim()).filter(Boolean);
        targetPcs = wanted
          .map((cid) => db.prepare(`SELECT id, online_status FROM computers WHERE id = ? AND enrollment_status = 'enrolled'`).get(cid))
          .filter(Boolean);
      } else {
        targetPcs = db
          .prepare(`SELECT id, online_status FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'`)
          .all();
      }

      let offlineWaitingCount = 0;
      for (const pc of targetPcs) {
        const st = pc.online_status === 'online' ? 'pending' : 'offline_waiting';
        if (st === 'offline_waiting') offlineWaitingCount += 1;
        db.prepare(
          `INSERT INTO shared_file_deliveries (package_id, computer_id, status, message, updated_at)
           VALUES (?, ?, ?, 'Queued for student delivery', ?)`,
        ).run(id, pc.id, st, nowIso);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLASSROOM_FILE_SHARED',
        targetType: 'shared_file_package',
        targetId: id,
        targetComputer: targetPcs.length === 1 ? targetPcs[0].id : `${targetPcs.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Shared "${fileName}" (${sizeBytes} bytes) to ${targetPcs.length} computer(s) (${offlineWaitingCount} offline/waiting).`,
      });

      return sendJson(res, 201, {
        ok: true,
        id,
        fileName,
        sizeBytes,
        sha256,
        queuedCount: targetPcs.length,
        offlineWaitingCount,
      });
    }

    const delShareMatch = pathname.match(/^\/api\/files\/share\/([^/]+)$/);
    if (method === 'DELETE' && delShareMatch) {
      const admin = requirePermission(req, res, 'classroom.file_share');
      if (!admin) return true;
      const pkgId = decodeURIComponent(delShareMatch[1]);
      const pkg = db.prepare('SELECT * FROM shared_file_packages WHERE id = ?').get(pkgId);
      if (!pkg) return sendJson(res, 404, { error: 'Shared file not found.' });
      try { if (pkg.stored_path && fs.existsSync(pkg.stored_path)) fs.unlinkSync(pkg.stored_path); } catch { /* ignore */ }
      db.prepare('DELETE FROM shared_file_packages WHERE id = ?').run(pkgId);
      return sendJson(res, 200, { ok: true });
    }

    // Teacher requests students to submit work (triggers Submit Work popup on student PCs)
    if (method === 'POST' && pathname === '/api/files/collect/request') {
      const admin = requirePermission(req, res, 'classroom.collect_work');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const classSection = String(body.classSection ?? '').trim().slice(0, 30).toUpperCase();
      const periodLabel = String(body.periodLabel ?? '').trim().slice(0, 40);
      const instructions = String(body.instructions ?? 'Please submit your completed lab file.').trim().slice(0, 200);
      if (!classSection) return sendJson(res, 400, { error: 'Enter a Class / Section label (e.g., 7A).' });

      const targetIds = Array.isArray(body.computerIds) && body.computerIds.length > 0
        ? body.computerIds.map(String)
        : db.prepare(`SELECT id FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled'`).all().map((r) => r.id);

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + COLLECT_TTL_MS).toISOString();
      let count = 0;
      for (const cid of targetIds) {
        const pc = db.prepare(`SELECT id FROM computers WHERE id = ? AND enrollment_status = 'enrolled'`).get(cid);
        if (!pc) continue;
        db.prepare(
          `INSERT INTO collect_work_requests
           (id, computer_id, class_section, period_label, instructions, status, expires_at, requested_by, created_at)
           VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        ).run(`col-${crypto.randomBytes(5).toString('hex')}`, pc.id, classSection, periodLabel || null, instructions, expiresAtIso, admin.fullName, nowIso);
        count += 1;
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'COLLECT_WORK_REQUESTED',
        targetComputer: `${count} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Requested student work submissions for Class ${classSection}${periodLabel ? ` (${periodLabel})` : ''} across ${count} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count, classSection, expiresAtIso });
    }

    // Download all / filtered student submissions as one clean folder-organized ZIP
    if (method === 'GET' && pathname === '/api/files/submissions/download-zip') {
      const admin = requirePermission(req, res, 'classroom.collect_work');
      if (!admin) return true;
      const url = new URL(req.url || '/', 'http://localhost');
      const filterDate = (url.searchParams.get('date') || '').trim();
      const filterClass = (url.searchParams.get('classSection') || '').trim().toUpperCase();

      let rows = db.prepare('SELECT * FROM student_submissions ORDER BY submitted_at ASC').all();
      if (filterDate) rows = rows.filter((r) => r.submission_date === filterDate);
      if (filterClass) rows = rows.filter((r) => r.class_section.toUpperCase() === filterClass);

      const entries = [];
      for (const r of rows) {
        if (!r.stored_path || !fs.existsSync(r.stored_path)) continue;
        const zipFolder = `${r.submission_date}/${sanitizeSegment(r.class_section, 'Class')}/${sanitizeSegment(r.hostname, 'PC')}_${sanitizeSegment(r.student_name, 'Student')}_${r.id.slice(-4)}`;
        entries.push({
          name: `${zipFolder}/${r.file_name}`,
          data: fs.readFileSync(r.stored_path),
        });
      }
      if (entries.length === 0) {
        return sendJson(res, 404, { error: 'No submission files match the current filter.' });
      }
      const zipBuf = buildZipBuffer(entries);
      const outName = `SMBM-Collected-Work${filterClass ? `-${filterClass}` : ''}${filterDate ? `-${filterDate}` : ''}.zip`;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.end(zipBuf);
      return true;
    }

    const subDlMatch = pathname.match(/^\/api\/files\/submissions\/([^/]+)\/download$/);
    if (method === 'GET' && subDlMatch) {
      const admin = requirePermission(req, res, 'classroom.collect_work');
      if (!admin) return true;
      const sub = db.prepare('SELECT * FROM student_submissions WHERE id = ?').get(decodeURIComponent(subDlMatch[1]));
      if (!sub || !fs.existsSync(sub.stored_path)) {
        return sendJson(res, 404, { error: 'Submission file not found.' });
      }
      const stat = fs.statSync(sub.stored_path);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${sanitizeSegment(sub.class_section)}_${sanitizeSegment(sub.student_name)}_${sub.file_name}"`);
      fs.createReadStream(sub.stored_path).pipe(res);
      return true;
    }

    const subDelMatch = pathname.match(/^\/api\/files\/submissions\/([^/]+)$/);
    if (method === 'DELETE' && subDelMatch) {
      const admin = requirePermission(req, res, 'classroom.collect_work');
      if (!admin) return true;
      const sub = db.prepare('SELECT * FROM student_submissions WHERE id = ?').get(decodeURIComponent(subDelMatch[1]));
      if (!sub) return sendJson(res, 404, { error: 'Submission not found.' });
      try { if (sub.stored_path && fs.existsSync(sub.stored_path)) fs.unlinkSync(sub.stored_path); } catch { /* ignore */ }
      db.prepare('DELETE FROM student_submissions WHERE id = ?').run(sub.id);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/files/submissions/clear') {
      const admin = requirePermission(req, res, 'classroom.collect_work');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const filterDate = body.date ? String(body.date).trim() : '';
      const olderThanDays = body.olderThanDays !== undefined ? Number(body.olderThanDays) : null;

      let rows = db.prepare('SELECT * FROM student_submissions').all();
      if (filterDate) {
        rows = rows.filter((r) => r.submission_date === filterDate);
      } else if (olderThanDays !== null && Number.isFinite(olderThanDays) && olderThanDays >= 0) {
        const cutoff = Date.now() - olderThanDays * 86400_000;
        rows = rows.filter((r) => new Date(r.submitted_at).getTime() <= cutoff);
      } else {
        return sendJson(res, 400, { error: 'Specify a date or olderThanDays to clear.' });
      }

      let deletedCount = 0;
      for (const r of rows) {
        try { if (r.stored_path && fs.existsSync(r.stored_path)) fs.unlinkSync(r.stored_path); } catch { /* ignore */ }
        db.prepare('DELETE FROM student_submissions WHERE id = ?').run(r.id);
        deletedCount += 1;
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'COLLECTED_WORK_CLEARED',
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Cleared ${deletedCount} collected student submission(s) to free disk space.`,
      });
      return sendJson(res, 200, { ok: true, deletedCount });
    }

    return false;
  }

  return { handle };
}
