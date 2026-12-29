import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '../..');
export const BACKEND_ROOT = path.resolve(__dirname, '..');

/**
 * Loads key=value pairs from backend/.env without overriding explicit environment variables.
 */
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv(path.join(BACKEND_ROOT, '.env'));

/**
 * Dynamically detects all non-internal IPv4 LAN addresses.
 * Never hardcodes school IP addresses in code.
 */
export function detectLanAddresses() {
  const interfaces = os.networkInterfaces();
  const found = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        found.push({ interfaceName: name, ip: addr.address, netmask: addr.netmask });
      }
    }
  }
  return found;
}

export function loadConfig() {
  const lanAddresses = detectLanAddresses();
  const primaryLanIp = process.env.LAN_IP || lanAddresses[0]?.ip || '127.0.0.1';
  const port = Number(process.env.PORT || 8443);
  const host = process.env.HOST || primaryLanIp;
  const useTls = process.env.ALLOW_HTTP_DEV !== '1';
  const protocol = useTls ? 'https' : 'http';
  const publicServerUrl = (process.env.PUBLIC_SERVER_URL || `${protocol}://${primaryLanIp}:${port}`).replace(/\/+$/, '');

  return {
    host,
    port,
    useTls,
    protocol,
    primaryLanIp,
    lanAddresses,
    hostname: os.hostname(),
    publicServerUrl,
    dbPath: process.env.DB_PATH || path.join(PROJECT_ROOT, 'database', 'smbm-lab.sqlite'),
    certDir: process.env.CERT_DIR || path.join(BACKEND_ROOT, 'certs'),
    backupDir: process.env.BACKUP_DIR || path.join(PROJECT_ROOT, 'backups'),
    updatesDir:
      process.env.UPDATES_DIR ||
      (process.env.BACKUP_DIR
        ? path.join(path.dirname(process.env.BACKUP_DIR), 'updates')
        : path.join(PROJECT_ROOT, 'updates')),
    softwareRepoDir:
      process.env.SOFTWARE_REPO_DIR ||
      (process.env.BACKUP_DIR
        ? path.join(path.dirname(process.env.BACKUP_DIR), 'software-repo')
        : path.join(PROJECT_ROOT, 'software-repo')),
    sharedFilesDir:
      process.env.SHARED_FILES_DIR ||
      (process.env.BACKUP_DIR
        ? path.join(path.dirname(process.env.BACKUP_DIR), 'shared-files')
        : path.join(PROJECT_ROOT, 'shared-files')),
    collectedWorkDir:
      process.env.COLLECTED_WORK_DIR ||
      (process.env.BACKUP_DIR
        ? path.join(path.dirname(process.env.BACKUP_DIR), 'collected-work')
        : path.join(PROJECT_ROOT, 'collected-work')),
    staticDistDir: process.env.STATIC_DIST_DIR || path.join(PROJECT_ROOT, 'admin-dashboard', 'dist'),
    clientExePath:
      process.env.CLIENT_EXE_PATH || path.join(PROJECT_ROOT, 'installers', 'output', 'SMBM-Lab-Client.exe'),
    allowedOrigins: (
      process.env.ALLOWED_ORIGINS ||
      'http://127.0.0.1:5173,http://localhost:5173,https://127.0.0.1:5173,https://localhost:5173'
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    defaultHeartbeatTimeoutSeconds: Number(process.env.HEARTBEAT_TIMEOUT_SECONDS || 30),
    defaultHeartbeatIntervalSeconds: Number(process.env.HEARTBEAT_INTERVAL_SECONDS || 10),
    defaultEnrollmentCodeTtlMinutes: Number(process.env.ENROLLMENT_CODE_TTL_MINUTES || 60),
    adminSessionTtlHours: Number(process.env.ADMIN_SESSION_TTL_HOURS || 12),
  };
}
