import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { sha256Hex } from './security.mjs';

const COMMAND_TTL_MS = 5 * 60_000; // 5 minutes — stale restart/shutdown commands never execute unexpectedly

// System-critical executables that MUST NEVER be blocked (prevents bricking Windows or breaking SMBM client)
const PROTECTED_APPS = new Set([
  'explorer.exe',
  'csrss.exe',
  'winlogon.exe',
  'wininit.exe',
  'services.exe',
  'lsass.exe',
  'smss.exe',
  'svchost.exe',
  'dwm.exe',
  'taskmgr.exe',
  'sihost.exe',
  'conhost.exe',
  'rundll32.exe',
  'smbm-lab-service.exe',
  'smbm-lab-tray.exe',
  'smbm-lab-client.exe',
  'smbm-lab-updater.exe',
  'smbm-lab-admin-service.exe',
  'smbm-lab-admin-updater.exe',
]);

const EXE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,60}\.exe$/i;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;

function sanitizeBlockedApps(rawList) {
  if (!Array.isArray(rawList)) return { ok: false, error: 'blockedApps must be an array of .exe names.' };
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const clean = String(item ?? '').trim().toLowerCase();
    if (!clean) continue;
    const normalized = clean.endsWith('.exe') ? clean : `${clean}.exe`;
    if (!EXE_NAME_RE.test(normalized)) {
      return { ok: false, error: `Invalid application executable name: "${item}". Use names like roblox.exe or discord.exe.` };
    }
    if (PROTECTED_APPS.has(normalized)) {
      return { ok: false, error: `System or SMBM executable "${normalized}" cannot be blocked for safety.` };
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return { ok: true, list: out.slice(0, 100) };
}

function sanitizeBlockedWebsites(rawList, serverHost) {
  if (!Array.isArray(rawList)) return { ok: false, error: 'blockedWebsites must be an array of domain names.' };
  const out = [];
  const seen = new Set();
  const protectedHost = String(serverHost ?? '').trim().toLowerCase();
  for (const item of rawList) {
    let clean = String(item ?? '').trim().toLowerCase();
    if (!clean) continue;
    clean = clean.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').replace(/:\d+$/, '');
    if (clean === 'localhost' || clean === protectedHost || net.isIP(clean)) {
      return { ok: false, error: `Domain or IP "${clean}" cannot be blocked (protected local/server address).` };
    }
    if (!DOMAIN_RE.test(clean)) {
      return { ok: false, error: `Invalid domain name: "${item}". Use domains like youtube.com or instagram.com.` };
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return { ok: true, list: out.slice(0, 200) };
}

function safeParseJsonArray(str) {
  try {
    const parsed = JSON.parse(String(str || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const CLASSROOM_CONTROL_PERMS = [
  'classroom.screen_lock',
  'classroom.power_control',
  'classroom.internet_restrict',
  'classroom.usb_restrict',
  'classroom.app_restrict',
  'classroom.website_restrict',
];

/**
 * Classroom Management Controls API (v1.3.0):
 * - Screen Lock / Unlock
 * - Restart / Shutdown (short-lived 5m TTL commands + 30s student warning)
 * - Internet Restrictions (keeps school LAN & Admin Server reachable!)
 * - USB Removable Storage Restrictions (USBSTOR only; never keyboards/mice)
 * - Application Restrictions (sanitized .exe block list, protected system processes refused)
 * - Website Restrictions (reversible marked block in Windows hosts file)
 */
export function createClassroomControlHandler({
  store,
  config,
  readJsonBody,
  sendJson,
  requirePermission,
  requireAnyPermission,
  getBearerToken,
}) {
  const db = store.raw;

  function sweepExpiredCommands() {
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE classroom_commands
       SET status = 'expired', result_message = 'Command expired before client checked in.', updated_at = ?
       WHERE status = 'pending' AND expires_at <= ?`,
    ).run(nowIso, nowIso);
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

  function getOrCreatePolicyRow(computerId) {
    let row = db.prepare('SELECT * FROM classroom_policies WHERE computer_id = ?').get(computerId);
    if (!row) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT OR IGNORE INTO classroom_policies
         (computer_id, screen_locked, lock_message, internet_blocked, usb_blocked, blocked_apps_json, blocked_websites_json, policy_version, updated_by, updated_at)
         VALUES (?, 0, 'Please pay attention to your teacher.', 0, 0, '[]', '[]', 1, 'System', ?)`,
      ).run(computerId, nowIso);
      row = db.prepare('SELECT * FROM classroom_policies WHERE computer_id = ?').get(computerId);
    }
    return row;
  }

  function resolveTargetComputerIds(rawIds) {
    if (Array.isArray(rawIds) && rawIds.length > 0) {
      const valid = [];
      for (const id of rawIds) {
        const pc = db
          .prepare(`SELECT id, hostname FROM computers WHERE id = ? AND source = 'windows_client' AND enrollment_status = 'enrolled'`)
          .get(String(id));
        if (pc) valid.push(pc);
      }
      return valid;
    }
    return db
      .prepare(`SELECT id, hostname FROM computers WHERE source = 'windows_client' AND enrollment_status = 'enrolled' ORDER BY hostname ASC`)
      .all();
  }

  let wallpaperCache = { path: null, mtimeMs: -1, sizeBytes: 0, sha256: '' };

  function resolveWallpaperInfo() {
    const candidates = [
      path.join(config.staticDistDir || '', 'school-wallpaper.jpg'),
      path.join(path.dirname(config.staticDistDir || ''), 'public', 'school-wallpaper.jpg'),
      path.join(path.dirname(path.dirname(config.staticDistDir || '')), 'installers', 'assets', 'school-wallpaper.jpg'),
    ];
    const found = candidates.find((p) => p && fs.existsSync(p));
    if (!found) return null;
    try {
      const stat = fs.statSync(found);
      if (wallpaperCache.path === found && wallpaperCache.mtimeMs === stat.mtimeMs && wallpaperCache.sizeBytes === stat.size) {
        return wallpaperCache;
      }
      const buf = fs.readFileSync(found);
      wallpaperCache = {
        path: found,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        sha256: crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(),
      };
      return wallpaperCache;
    } catch {
      return null;
    }
  }

  function getLockStateForComputer(computerId) {
    const row = db.prepare('SELECT screen_locked, lock_message FROM classroom_policies WHERE computer_id = ?').get(computerId);
    return {
      screenLocked: Boolean(row?.screen_locked),
      lockMessage: row?.lock_message || 'Please pay attention to your teacher.',
    };
  }

  async function handle(req, res, pathname, method, remoteIp) {
    const cleanIp = String(remoteIp ?? '').replace(/^::ffff:/, '');
    sweepExpiredCommands();

    // --- Enrolled Windows Client Endpoints (flat JSON for C# 5 reliability) ---
    if (method === 'GET' && pathname === '/api/client/classroom/state') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const p = getOrCreatePolicyRow(pc.id);
      const apps = safeParseJsonArray(p.blocked_apps_json);
      const sites = safeParseJsonArray(p.blocked_websites_json);
      const cmd = db
        .prepare(
          `SELECT id, action, reason FROM classroom_commands
           WHERE computer_id = ? AND status = 'pending' AND expires_at > ?
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(pc.id, new Date().toISOString());

      if (cmd) {
        db.prepare(`UPDATE classroom_commands SET status = 'claimed', updated_at = ? WHERE id = ?`).run(
          new Date().toISOString(),
          cmd.id,
        );
      }

      const wpInfo = resolveWallpaperInfo();
      return sendJson(res, 200, {
        policyVersion: String(p.policy_version),
        screenLocked: p.screen_locked ? 'true' : 'false',
        lockMessage: p.lock_message || 'Please pay attention to your teacher.',
        internetBlocked: p.internet_blocked ? 'true' : 'false',
        usbBlocked: p.usb_blocked ? 'true' : 'false',
        safeFilterEnabled: p.safe_filter_enabled ? 'true' : 'false',
        wallpaperLocked: p.wallpaper_locked === 0 ? 'false' : 'true',
        wallpaperSha256: wpInfo ? wpInfo.sha256 : '',
        blockedAppsCsv: apps.join(','),
        blockedWebsitesCsv: sites.join(','),
        serverHostIp: String(config.primaryLanIp || config.host || ''),
        pendingCommandId: cmd ? cmd.id : '',
        pendingCommandAction: cmd ? cmd.action : '',
        pendingCommandReason: cmd ? (cmd.reason || '') : '',
      });
    }

    if (method === 'GET' && pathname === '/api/client/classroom/wallpaper') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const wpInfo = resolveWallpaperInfo();
      if (!wpInfo) return sendJson(res, 404, { error: 'School wallpaper image not found on server.' });
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': wpInfo.sizeBytes,
        'X-Wallpaper-SHA256': wpInfo.sha256,
        'Cache-Control': 'private, max-age=300',
      });
      fs.createReadStream(wpInfo.path).pipe(res);
      return true;
    }

    if (method === 'POST' && pathname === '/api/client/classroom/ack') {
      const pc = resolveApprovedDevice(req, res);
      if (!pc) return true;
      const body = await readJsonBody(req);
      const nowIso = new Date().toISOString();

      if (body.appliedVersion !== undefined) {
        db.prepare(
          `INSERT INTO classroom_policy_acks
           (computer_id, applied_version, lock_applied, internet_applied, usb_applied, apps_applied, websites_applied, last_error, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(computer_id) DO UPDATE SET
             applied_version = excluded.applied_version,
             lock_applied = excluded.lock_applied,
             internet_applied = excluded.internet_applied,
             usb_applied = excluded.usb_applied,
             apps_applied = excluded.apps_applied,
             websites_applied = excluded.websites_applied,
             last_error = excluded.last_error,
             updated_at = excluded.updated_at`,
        ).run(
          pc.id,
          Math.max(0, Number(body.appliedVersion || 0)),
          body.lockApplied ? 1 : 0,
          body.internetApplied ? 1 : 0,
          body.usbApplied ? 1 : 0,
          body.appsApplied ? 1 : 0,
          body.websitesApplied ? 1 : 0,
          body.lastError ? String(body.lastError).slice(0, 300) : null,
          nowIso,
        );
      }

      if (body.commandId) {
        const st = body.commandSuccess ? 'executed' : 'failed';
        db.prepare(
          `UPDATE classroom_commands SET status = ?, result_message = ?, updated_at = ?
           WHERE id = ? AND computer_id = ?`,
        ).run(st, String(body.commandMessage || '').slice(0, 250), nowIso, String(body.commandId), pc.id);
      }

      return sendJson(res, 200, { ok: true });
    }

    // --- Admin Dashboard Classroom Controls API ---
    if (!pathname.startsWith('/api/classroom')) return false;

    if (method === 'GET' && pathname === '/api/classroom/overview') {
      const admin = requireAnyPermission(req, res, CLASSROOM_CONTROL_PERMS);
      if (!admin) return true;

      const pcs = db
        .prepare(
          `SELECT id, hostname, ip_address, group_id, online_status, windows_version, client_version, last_heartbeat_at
           FROM computers
           WHERE source = 'windows_client' AND enrollment_status = 'enrolled'
           ORDER BY hostname ASC`,
        )
        .all();

      const policies = new Map(
        db.prepare('SELECT * FROM classroom_policies').all().map((r) => [r.computer_id, r]),
      );
      const acks = new Map(
        db.prepare('SELECT * FROM classroom_policy_acks').all().map((r) => [r.computer_id, r]),
      );
      const recentCommands = db
        .prepare(
          `SELECT c.*, pc.hostname
           FROM classroom_commands c
           JOIN computers pc ON pc.id = c.computer_id
           ORDER BY c.created_at DESC LIMIT 25`,
        )
        .all();

      return sendJson(res, 200, {
        computers: pcs.map((pc) => {
          const p = policies.get(pc.id);
          const a = acks.get(pc.id);
          const version = p ? p.policy_version : 1;
          return {
            id: pc.id,
            hostname: pc.hostname,
            ipAddress: pc.ip_address,
            groupId: pc.group_id,
            onlineStatus: pc.online_status,
            clientVersion: pc.client_version,
            screenLocked: Boolean(p?.screen_locked),
            lockMessage: p?.lock_message || 'Please pay attention to your teacher.',
            internetBlocked: Boolean(p?.internet_blocked),
            usbBlocked: Boolean(p?.usb_blocked),
            safeFilterEnabled: Boolean(p?.safe_filter_enabled),
            wallpaperLocked: p ? p.wallpaper_locked !== 0 : true,
            blockedApps: safeParseJsonArray(p?.blocked_apps_json),
            blockedWebsites: safeParseJsonArray(p?.blocked_websites_json),
            policyVersion: version,
            appliedVersion: a ? a.applied_version : 0,
            synced: Boolean(a && a.applied_version >= version && !a.last_error),
            lastError: a?.last_error || null,
            lastSyncedAtIso: a?.updated_at || null,
            updatedBy: p?.updated_by || null,
            updatedAtIso: p?.updated_at || null,
          };
        }),
        recentCommands: recentCommands.map((c) => ({
          id: c.id,
          computerId: c.computer_id,
          hostname: c.hostname,
          action: c.action,
          reason: c.reason || '',
          status: c.status,
          resultMessage: c.result_message || '',
          requestedBy: c.requested_by,
          createdAtIso: c.created_at,
        })),
        protectedApps: Array.from(PROTECTED_APPS).sort(),
      });
    }

    if (method === 'POST' && pathname === '/api/classroom/lock') {
      const admin = requirePermission(req, res, 'classroom.screen_lock');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const locked = Boolean(body.locked);
      const lockMessage = String(body.message ?? 'Please pay attention to your teacher.').trim().slice(0, 200) || 'Please pay attention to your teacher.';
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowIso = new Date().toISOString();
      for (const pc of targets) {
        getOrCreatePolicyRow(pc.id);
        db.prepare(
          `UPDATE classroom_policies
           SET screen_locked = ?, lock_message = ?, policy_version = policy_version + 1, updated_by = ?, updated_at = ?
           WHERE computer_id = ?`,
        ).run(locked ? 1 : 0, lockMessage, admin.fullName, nowIso, pc.id);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: locked ? 'CLASSROOM_SCREEN_LOCK' : 'CLASSROOM_SCREEN_UNLOCK',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `${locked ? 'Locked' : 'Unlocked'} screen on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, locked });
    }

    if (method === 'POST' && pathname === '/api/classroom/power') {
      const admin = requirePermission(req, res, 'classroom.power_control');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const action = body.action === 'shutdown' ? 'shutdown' : body.action === 'restart' ? 'restart' : null;
      if (!action) return sendJson(res, 400, { error: 'Action must be "restart" or "shutdown".' });
      if (!body.confirmAction) {
        return sendJson(res, 400, { error: 'Explicit confirmation is required before sending a restart or shutdown command.' });
      }
      const reason = String(body.reason ?? `Requested by ${admin.fullName}`).trim().slice(0, 160);
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + COMMAND_TTL_MS).toISOString();

      for (const pc of targets) {
        const id = `cmd-${crypto.randomBytes(5).toString('hex')}`;
        db.prepare(
          `INSERT INTO classroom_commands (id, computer_id, action, reason, status, expires_at, requested_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        ).run(id, pc.id, action, reason, expiresAtIso, admin.fullName, nowIso, nowIso);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: action === 'restart' ? 'CLASSROOM_POWER_RESTART' : 'CLASSROOM_POWER_SHUTDOWN',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Queued ${action} (30s student warning, 5m TTL) on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, action, expiresAtIso });
    }

    if (method === 'POST' && pathname === '/api/classroom/internet') {
      const admin = requirePermission(req, res, 'classroom.internet_restrict');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const blocked = Boolean(body.blocked);
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowIso = new Date().toISOString();
      for (const pc of targets) {
        getOrCreatePolicyRow(pc.id);
        db.prepare(
          `UPDATE classroom_policies
           SET internet_blocked = ?, policy_version = policy_version + 1, updated_by = ?, updated_at = ?
           WHERE computer_id = ?`,
        ).run(blocked ? 1 : 0, admin.fullName, nowIso, pc.id);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLASSROOM_INTERNET_POLICY',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `${blocked ? 'Blocked external internet (school LAN kept online)' : 'Restored internet access'} on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, blocked });
    }

    if (method === 'POST' && pathname === '/api/classroom/usb') {
      const admin = requirePermission(req, res, 'classroom.usb_restrict');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const blocked = Boolean(body.blocked);
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowIso = new Date().toISOString();
      for (const pc of targets) {
        getOrCreatePolicyRow(pc.id);
        db.prepare(
          `UPDATE classroom_policies
           SET usb_blocked = ?, policy_version = policy_version + 1, updated_by = ?, updated_at = ?
           WHERE computer_id = ?`,
        ).run(blocked ? 1 : 0, admin.fullName, nowIso, pc.id);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLASSROOM_USB_POLICY',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `${blocked ? 'Blocked removable USB storage' : 'Allowed removable USB storage'} on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, blocked });
    }

    if (method === 'POST' && pathname === '/api/classroom/apps') {
      const admin = requirePermission(req, res, 'classroom.app_restrict');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const check = sanitizeBlockedApps(body.blockedApps);
      if (!check.ok) return sendJson(res, 400, { error: check.error });
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowIso = new Date().toISOString();
      const jsonStr = JSON.stringify(check.list);
      for (const pc of targets) {
        getOrCreatePolicyRow(pc.id);
        db.prepare(
          `UPDATE classroom_policies
           SET blocked_apps_json = ?, policy_version = policy_version + 1, updated_by = ?, updated_at = ?
           WHERE computer_id = ?`,
        ).run(jsonStr, admin.fullName, nowIso, pc.id);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLASSROOM_APPS_POLICY',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Updated blocked apps (${check.list.length}) on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, blockedApps: check.list });
    }

    if (method === 'POST' && pathname === '/api/classroom/websites') {
      const admin = requirePermission(req, res, 'classroom.website_restrict');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const check = sanitizeBlockedWebsites(body.blockedWebsites, config.primaryLanIp);
      if (!check.ok) return sendJson(res, 400, { error: check.error });
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowIso = new Date().toISOString();
      const jsonStr = JSON.stringify(check.list);
      for (const pc of targets) {
        getOrCreatePolicyRow(pc.id);
        db.prepare(
          `UPDATE classroom_policies
           SET blocked_websites_json = ?, policy_version = policy_version + 1, updated_by = ?, updated_at = ?
           WHERE computer_id = ?`,
        ).run(jsonStr, admin.fullName, nowIso, pc.id);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLASSROOM_WEBSITES_POLICY',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `Updated blocked websites (${check.list.length}) on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, blockedWebsites: check.list });
    }

    if (method === 'POST' && pathname === '/api/classroom/safe-filter') {
      const admin = requirePermission(req, res, 'classroom.website_restrict');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const enabled = Boolean(body.enabled);
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowIso = new Date().toISOString();
      for (const pc of targets) {
        getOrCreatePolicyRow(pc.id);
        db.prepare(
          `UPDATE classroom_policies
           SET safe_filter_enabled = ?, policy_version = policy_version + 1, updated_by = ?, updated_at = ?
           WHERE computer_id = ?`,
        ).run(enabled ? 1 : 0, admin.fullName, nowIso, pc.id);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLASSROOM_SAFE_FILTER_POLICY',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `${enabled ? 'Enabled 18+ Safe Content Filter (Cloudflare Families DNS + SafeSearch)' : 'Disabled 18+ Safe Content Filter (restored DHCP DNS)'} on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, enabled });
    }

    if (method === 'POST' && pathname === '/api/classroom/wallpaper-lock') {
      const admin = requirePermission(req, res, 'classroom.website_restrict');
      if (!admin) return true;
      const body = await readJsonBody(req);
      const locked = Boolean(body.locked);
      const targets = resolveTargetComputerIds(body.computerIds);
      if (targets.length === 0) return sendJson(res, 400, { error: 'No enrolled computers found for this action.' });

      const nowIso = new Date().toISOString();
      for (const pc of targets) {
        getOrCreatePolicyRow(pc.id);
        db.prepare(
          `UPDATE classroom_policies
           SET wallpaper_locked = ?, policy_version = policy_version + 1, updated_by = ?, updated_at = ?
           WHERE computer_id = ?`,
        ).run(locked ? 1 : 0, admin.fullName, nowIso, pc.id);
      }

      store.audit({
        actorUserId: admin.userId,
        actorName: admin.fullName,
        actorRole: admin.role,
        action: 'CLASSROOM_WALLPAPER_LOCK_POLICY',
        targetComputer: targets.length === 1 ? targets[0].hostname : `${targets.length} computers`,
        ipAddress: cleanIp,
        outcome: 'success',
        summary: `${locked ? 'Locked official school building wallpaper (blocked changes)' : 'Unlocked desktop wallpaper'} on ${targets.length} computer(s).`,
      });
      return sendJson(res, 200, { ok: true, count: targets.length, locked });
    }

    return false;
  }

  return { handle, getLockStateForComputer };
}
