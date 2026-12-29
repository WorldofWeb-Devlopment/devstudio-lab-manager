import { sha256Hex } from './security.mjs';

const MAX_FRAME_BYTES = 2 * 1024 * 1024; // 2 MiB max single JPEG frame
const GRID_WATCH_TTL_MS = 10_000;
const ZOOM_WATCH_TTL_MS = 8_000;
const ZOOM_AUDIT_THROTTLE_MS = 60_000;

/**
 * Classroom Screen Monitoring over encrypted school LAN HTTPS.
 * - Strictly RAM-only latest frame per computer (no permanent video recording, zero disk bloat)
 * - Transparent on student PCs (SMBM-Lab-Tray.exe displays monitoring status)
 * - Authorized for SUPER_ADMIN or LAB_ADMIN with classroom.screen_monitoring permission
 * - Idle-aware: tells clients to send 0 frames when no teacher is viewing
 */
export function createScreenMonitoringHandler({
  store,
  readJsonBody,
  sendJson,
  requirePermission,
  getBearerToken,
  getLockStateForComputer,
}) {
  const db = store.raw;
  const frames = new Map(); // computerId -> { jpegBuf, width, height, windowTitle, mode, capturedAtMs, capturedAtIso }
  const zoomWatchUntil = new Map(); // computerId -> expiresMs
  const zoomAuditLast = new Map(); // `${userId}:${computerId}` -> timestampMs
  let gridWatchUntilMs = 0;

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

  function getDesiredModeForComputer(computerId) {
    const now = Date.now();
    if ((zoomWatchUntil.get(computerId) ?? 0) > now) {
      return { mode: 'zoom', intervalMs: 450, maxWidth: 1280, quality: 80 };
    }
    if (gridWatchUntilMs > now) {
      return { mode: 'grid', intervalMs: 2500, maxWidth: 480, quality: 62 };
    }
    return { mode: 'idle', intervalMs: 3000, maxWidth: 480, quality: 55 };
  }

  async function handle(req, res, pathname, method, remoteIp) {
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');

    // --- Enrolled Windows Client: Poll desired mode & upload latest JPEG frame ---
    if (method === 'GET' && pathname === '/api/client/screen/mode') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      return sendJson(res, 200, getDesiredModeForComputer(pc.id));
    }

    if (method === 'POST' && pathname === '/api/client/screen/frame') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const body = await readJsonBody(req, 4 * 1024 * 1024);
      const jpegB64 = String(body.jpegBase64 ?? '').trim();
      const windowTitle = String(body.windowTitle ?? '').trim().slice(0, 200);
      const width = Math.max(0, Math.min(4096, Number(body.width ?? 0)));
      const height = Math.max(0, Math.min(4096, Number(body.height ?? 0)));
      const mode = body.mode === 'zoom' ? 'zoom' : 'grid';

      if (jpegB64) {
        const buf = Buffer.from(jpegB64, 'base64');
        // Validate JPEG SOI magic bytes (FF D8) & max size
        if (buf.length < 4 || buf.length > MAX_FRAME_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8) {
          return sendJson(res, 400, { error: 'Invalid JPEG screen frame.' });
        }
        const nowMs = Date.now();
        frames.set(pc.id, {
          jpegBuf: buf,
          width,
          height,
          windowTitle,
          mode,
          capturedAtMs: nowMs,
          capturedAtIso: new Date(nowMs).toISOString(),
        });
      }

      const lock = typeof getLockStateForComputer === 'function'
        ? getLockStateForComputer(pc.id)
        : { screenLocked: false, lockMessage: '' };
      return sendJson(res, 200, {
        ok: true,
        ...getDesiredModeForComputer(pc.id),
        screenLocked: lock.screenLocked ? 'true' : 'false',
        lockMessage: lock.lockMessage || '',
      });
    }

    // --- Authorized Admin Dashboard Monitoring Endpoints ---
    if (method === 'GET' && pathname === '/api/monitoring/computers') {
      const admin = requirePermission(req, res, 'classroom.screen_monitoring');
      if (!admin) return true;
      gridWatchUntilMs = Date.now() + GRID_WATCH_TTL_MS;

      const rows = db
        .prepare(
          `SELECT id, hostname, ip_address, group_id, online_status, windows_version, last_heartbeat_at
           FROM computers
           WHERE source = 'windows_client' AND enrollment_status = 'enrolled'
           ORDER BY hostname ASC`,
        )
        .all();

      const nowMs = Date.now();
      return sendJson(res, 200, {
        computers: rows.map((r) => {
          const f = frames.get(r.id);
          const fresh = Boolean(f && nowMs - f.capturedAtMs < 30_000);
          return {
            id: r.id,
            hostname: r.hostname,
            ipAddress: r.ip_address,
            groupId: r.group_id,
            onlineStatus: r.online_status,
            windowsVersion: r.windows_version,
            lastHeartbeatAtIso: r.last_heartbeat_at,
            hasFrame: Boolean(f),
            isFresh: fresh,
            windowTitle: f?.windowTitle || '',
            width: f?.width || 0,
            height: f?.height || 0,
            mode: f?.mode || 'idle',
            lastFrameAtIso: f?.capturedAtIso || null,
          };
        }),
        gridActive: true,
        timestampIso: new Date(nowMs).toISOString(),
      });
    }

    const frameMatch = pathname.match(/^\/api\/monitoring\/computers\/([^/]+)\/frame$/);
    if (method === 'GET' && frameMatch) {
      const admin = requirePermission(req, res, 'classroom.screen_monitoring');
      if (!admin) return true;
      const computerId = decodeURIComponent(frameMatch[1]);
      const url = new URL(req.url || '/', 'http://localhost');
      const isZoom = url.searchParams.get('zoom') === '1';

      if (isZoom) {
        zoomWatchUntil.set(computerId, Date.now() + ZOOM_WATCH_TTL_MS);
        const auditKey = `${admin.userId}:${computerId}`;
        const lastAudit = zoomAuditLast.get(auditKey) ?? 0;
        if (Date.now() - lastAudit > ZOOM_AUDIT_THROTTLE_MS) {
          zoomAuditLast.set(auditKey, Date.now());
          const pc = db.prepare('SELECT hostname FROM computers WHERE id = ?').get(computerId);
          store.audit({
            actorUserId: admin.userId,
            actorName: admin.fullName,
            actorRole: admin.role,
            action: 'SCREEN_ZOOM_VIEWED',
            targetType: 'computer',
            targetId: computerId,
            targetComputer: pc?.hostname ?? computerId,
            ipAddress: cleanIp,
            outcome: 'success',
            summary: `${admin.fullName} opened live HD screen view for ${pc?.hostname ?? computerId}.`,
          });
        }
      } else {
        gridWatchUntilMs = Date.now() + GRID_WATCH_TTL_MS;
      }

      const f = frames.get(computerId);
      if (!f) {
        res.statusCode = 204;
        res.end();
        return true;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Content-Length', String(f.jpegBuf.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Window-Title', encodeURIComponent(f.windowTitle || ''));
      res.setHeader('X-Captured-At', f.capturedAtIso);
      res.setHeader('X-Frame-Mode', f.mode);
      res.end(f.jpegBuf);
      return true;
    }

    return false;
  }

  return { handle };
}
