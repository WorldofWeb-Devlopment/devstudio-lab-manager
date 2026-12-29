import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ARGON2_PARAMS = {
  memory: 65536, // 64 MiB
  passes: 3,
  parallelism: 1,
  tagLength: 32,
};

/**
 * Hashes a password with native Node.js Argon2id (v24.7+).
 * Stored format: argon2id:m=65536,t=3,p=1:<saltHex>:<hashHex>
 */
export function hashPasswordArgon2id(password) {
  const salt = crypto.randomBytes(16);
  const tag = crypto.argon2Sync('argon2id', {
    message: String(password),
    nonce: salt,
    ...ARGON2_PARAMS,
  });
  return `argon2id:m=${ARGON2_PARAMS.memory},t=${ARGON2_PARAMS.passes},p=${ARGON2_PARAMS.parallelism}:${salt.toString('hex')}:${tag.toString('hex')}`;
}

/**
 * Verifies Argon2id or legacy scrypt password hashes in constant time.
 * Returns { valid: boolean, needsUpgrade: boolean }.
 */
export function verifyPasswordWithUpgrade(password, storedHash) {
  const raw = String(storedHash ?? '');
  if (raw.startsWith('argon2id:')) {
    const parts = raw.split(':');
    if (parts.length !== 4) return { valid: false, needsUpgrade: false };
    const [, paramStr, saltHex, hashHex] = parts;
    const params = { memory: 65536, passes: 3, parallelism: 1 };
    for (const kv of paramStr.split(',')) {
      const [k, v] = kv.split('=');
      if (k === 'm') params.memory = Number(v);
      if (k === 't') params.passes = Number(v);
      if (k === 'p') params.parallelism = Number(v);
    }
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.argon2Sync('argon2id', {
      message: String(password),
      nonce: salt,
      memory: params.memory,
      passes: params.passes,
      parallelism: params.parallelism,
      tagLength: expected.length,
    });
    if (actual.length !== expected.length) return { valid: false, needsUpgrade: false };
    const valid = crypto.timingSafeEqual(actual, expected);
    const needsUpgrade =
      valid &&
      (params.memory < ARGON2_PARAMS.memory ||
        params.passes < ARGON2_PARAMS.passes ||
        params.parallelism < ARGON2_PARAMS.parallelism);
    return { valid, needsUpgrade };
  }

  // Legacy scrypt support for non-destructive migration of existing admin account
  if (raw.startsWith('scrypt:')) {
    const parts = raw.split(':');
    if (parts.length !== 3) return { valid: false, needsUpgrade: false };
    const [, salt, hex] = parts;
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length);
    if (expected.length !== actual.length) return { valid: false, needsUpgrade: false };
    const valid = crypto.timingSafeEqual(expected, actual);
    return { valid, needsUpgrade: valid };
  }

  return { valid: false, needsUpgrade: false };
}

export function validateAdminPasswordPolicy(password, username = '') {
  const p = String(password ?? '');
  if (p.length < 10) return 'Password must be at least 10 characters.';
  if (p.length > 128) return 'Password must be 128 characters or fewer.';
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/[0-9]/.test(p)) {
    return 'Password must contain uppercase, lowercase, and a number.';
  }
  if (username && p.toLowerCase() === String(username).trim().toLowerCase()) {
    return 'Password must not match the username.';
  }
  return null;
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function constantTimeEqualHex(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Loads or creates a 256-bit local server master key for encrypting TOTP secrets at rest.
 * Stored outside SQLite in certs/.master-key (mode 0600).
 */
export function ensureMasterKey(certDir) {
  if (process.env.SERVER_MASTER_KEY && /^[0-9a-fA-F]{64}$/.test(process.env.SERVER_MASTER_KEY.trim())) {
    return Buffer.from(process.env.SERVER_MASTER_KEY.trim(), 'hex');
  }
  fs.mkdirSync(certDir, { recursive: true });
  const keyPath = path.join(certDir, '.master-key');
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

export function encryptStringGcm(plaintext, keyBuf) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `gcm:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptStringGcm(payload, keyBuf) {
  const parts = String(payload ?? '').split(':');
  if (parts.length !== 4 || parts[0] !== 'gcm') throw new Error('Invalid encrypted secret format.');
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/**
 * Generates or reads the one-time local server-owner confirmation token required
 * to migrate a legacy admin account into the primary Super Admin.
 * Never exposed over HTTP — owner reads it directly on the Admin PC console/filesystem.
 */
export function ensureOwnerMigrationToken(certDir) {
  fs.mkdirSync(certDir, { recursive: true });
  const tokenPath = path.join(certDir, '.owner-migration-token');
  if (fs.existsSync(tokenPath)) {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (existing.length >= 16) return { token: existing, tokenPath };
  }
  const token = `OWNER-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
  fs.writeFileSync(tokenPath, token, { encoding: 'utf8', mode: 0o600 });
  return { token, tokenPath };
}

export function consumeOwnerMigrationToken(certDir) {
  const tokenPath = path.join(certDir, '.owner-migration-token');
  try {
    if (fs.existsSync(tokenPath)) fs.unlinkSync(tokenPath);
  } catch {
    // ignore
  }
}

export function verifyOwnerMigrationToken(certDir, candidate) {
  const tokenPath = path.join(certDir, '.owner-migration-token');
  if (!fs.existsSync(tokenPath)) return false;
  const expected = fs.readFileSync(tokenPath, 'utf8').trim();
  const actual = String(candidate ?? '').trim();
  if (!expected || !actual) return false;
  return constantTimeEqualHex(sha256Hex(expected), sha256Hex(actual));
}

/* --- Single-Use Recovery Codes (stored ONLY as salted SHA-256 hashes) --- */
export function generateRecoveryCodes(count = 10) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const group = () =>
    Array.from(crypto.randomBytes(4))
      .map((b) => alphabet[b % alphabet.length])
      .join('');
  const codes = [];
  for (let i = 0; i < count; i++) {
    codes.push(`SMBM-RC-${group()}-${group()}`);
  }
  return codes;
}

export function normalizeRecoveryCode(raw) {
  return String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
}

export function hashRecoveryCode(rawCode, saltHex) {
  const norm = normalizeRecoveryCode(rawCode);
  return sha256Hex(`${saltHex}:${norm}`);
}

/* --- Pure Node.js RFC 6238 Offline TOTP (SHA-1, 6 digits, 30s period) --- */
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(str) {
  const clean = String(str ?? '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function buildTotpUri({ secretBase32, username, issuer = 'SMBM LAB MANAGER' }) {
  const label = encodeURIComponent(`${issuer}:${username}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

export function computeTotpCode(secretBase32, stepOffset = 0, timestampMs = Date.now()) {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(timestampMs / 30_000) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

export function verifyTotpCode(secretBase32, candidate, windowSteps = 1) {
  const clean = String(candidate ?? '').trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const expected = computeTotpCode(secretBase32, offset);
    if (constantTimeEqualHex(expected, clean)) return true;
  }
  return false;
}

/* --- Encrypted Backup Envelope (Argon2id + AES-256-GCM) --- */
const BACKUP_MAGIC = 'SMBM-ENC-BAK-V1';

export function encryptBackupEnvelope(payloadObj, passphrase) {
  const pass = String(passphrase ?? '');
  if (pass.length < 12) {
    throw new Error('Backup encryption passphrase must be at least 12 characters.');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.argon2Sync('argon2id', {
    message: pass,
    nonce: salt,
    ...ARGON2_PARAMS,
  });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  key.fill(0);

  return {
    magic: BACKUP_MAGIC,
    kdf: 'argon2id',
    kdfParams: { ...ARGON2_PARAMS },
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

export function decryptBackupEnvelope(envelope, passphrase) {
  if (!envelope || envelope.magic !== BACKUP_MAGIC || envelope.cipher !== 'aes-256-gcm') {
    throw new Error('Unrecognized or unsupported SMBM backup format.');
  }
  const pass = String(passphrase ?? '');
  if (!pass) throw new Error('Backup passphrase is required.');
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const authTag = Buffer.from(envelope.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const kp = envelope.kdfParams || ARGON2_PARAMS;

  const key = crypto.argon2Sync('argon2id', {
    message: pass,
    nonce: salt,
    memory: Number(kp.memory || ARGON2_PARAMS.memory),
    passes: Number(kp.passes || ARGON2_PARAMS.passes),
    parallelism: Number(kp.parallelism || ARGON2_PARAMS.parallelism),
    tagLength: 32,
  });
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const dec = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(dec);
  } catch {
    throw new Error('Incorrect backup passphrase or corrupted backup archive.');
  } finally {
    key.fill(0);
  }
}

/* --- Cookie Parsing & Formatting --- */
export function parseCookies(cookieHeader) {
  const out = {};
  const raw = String(cookieHeader ?? '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function serializeSessionCookies({ sessionToken, csrfToken, maxAgeSeconds, secure }) {
  const sec = secure ? '; Secure' : '';
  return [
    `smbm_session=${encodeURIComponent(sessionToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${sec}`,
    `smbm_csrf=${encodeURIComponent(csrfToken)}; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${sec}`,
  ];
}

export function clearSessionCookies(secure) {
  const sec = secure ? '; Secure' : '';
  return [
    `smbm_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${sec}`,
    `smbm_csrf=; SameSite=Strict; Path=/; Max-Age=0${sec}`,
  ];
}
