import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const OPENSSL_CANDIDATES = [
  'openssl',
  'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
  'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe',
];

function findOpenSsl() {
  for (const candidate of OPENSSL_CANDIDATES) {
    try {
      if (candidate.includes('\\') && !fs.existsSync(candidate)) continue;
      execFileSync(candidate, ['version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // try next
    }
  }
  return null;
}

/* --- Minimal RFC 5280 ASN.1 DER encoder for self-signed X.509 v3 LAN TLS certs --- */
function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

const derSeq = (...items) => derTag(0x30, Buffer.concat(items));
const derSet = (...items) => derTag(0x31, Buffer.concat(items));
const derOctet = (buf) => derTag(0x04, buf);
const derBitString = (buf, unusedBits = 0) => derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), buf]));
const derNull = () => Buffer.from([0x05, 0x00]);
const derBool = (val) => Buffer.from([0x01, 0x01, val ? 0xff : 0x00]);
const derUtf8 = (str) => derTag(0x0c, Buffer.from(str, 'utf8'));

function derInt(bufOrNum) {
  const buf = typeof bufOrNum === 'number' ? Buffer.from([bufOrNum]) : Buffer.from(bufOrNum);
  let i = 0;
  while (i < buf.length - 1 && buf[i] === 0 && (buf[i + 1] & 0x80) === 0) i++;
  const trimmed = buf.subarray(i);
  if (trimmed[0] & 0x80) {
    return derTag(0x02, Buffer.concat([Buffer.from([0x00]), trimmed]));
  }
  return derTag(0x02, trimmed);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const bytes = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const enc = [val & 0x7f];
    val = Math.floor(val / 128);
    while (val > 0) {
      enc.unshift((val & 0x7f) | 0x80);
      val = Math.floor(val / 128);
    }
    bytes.push(...enc);
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtcTime(date) {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function ipv4ToBytes(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return Buffer.from(parts);
}

function toPem(der, label) {
  const b64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

function generateSelfSignedCertNode({ sanDns, sanIps }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f; // positive integer

  const sigAlg = derSeq(derOid('1.2.840.113549.1.1.11'), derNull()); // sha256WithRSAEncryption

  const rdn = derSeq(
    derSet(derSeq(derOid('2.5.4.10'), derUtf8('DNU SMBM National Public School'))),
    derSet(derSeq(derOid('2.5.4.3'), derUtf8('SMBM Lab Manager Server'))),
  );

  const notBefore = new Date(Date.now() - 60_000);
  const notAfter = new Date(Date.now() + 365 * 86400_000);
  const validity = derSeq(derUtcTime(notBefore), derUtcTime(notAfter));

  const sanEntries = [
    ...sanDns.map((d) => derTag(0x82, Buffer.from(d, 'ascii'))),
    ...sanIps.map((ip) => ipv4ToBytes(ip)).filter(Boolean).map((b) => derTag(0x87, b)),
  ];

  // Extensions: basicConstraints (CA:TRUE), keyUsage (digitalSignature, keyEncipherment, keyCertSign), extKeyUsage (serverAuth), SAN
  const extBasic = derSeq(derOid('2.5.29.19'), derBool(true), derOctet(derSeq(derBool(true))));
  const extKeyUsage = derSeq(
    derOid('2.5.29.15'),
    derBool(true),
    derOctet(derBitString(Buffer.from([0xa4]), 2)), // bits 0 (digitalSig), 2 (keyEncipherment), 5 (keyCertSign)
  );
  const extEku = derSeq(derOid('2.5.29.37'), derOctet(derSeq(derOid('1.3.6.1.5.5.7.3.1'))));
  const extSan = derSeq(derOid('2.5.29.17'), derOctet(derSeq(...sanEntries)));
  const extensions = derTag(0xa3, derSeq(extBasic, extKeyUsage, extEku, extSan));

  const tbsCertificate = derSeq(
    derTag(0xa0, derInt(2)), // X.509 v3
    derInt(serial),
    sigAlg,
    rdn,
    validity,
    rdn,
    publicKey,
    extensions,
  );

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derSeq(tbsCertificate, sigAlg, derBitString(signature, 0));
  return { cert: toPem(certDer, 'CERTIFICATE'), key: privateKey };
}

export function computeCertFingerprintSha256(certPem) {
  const x509 = new crypto.X509Certificate(certPem);
  return x509.fingerprint256;
}

/**
 * Inspects an X.509 certificate for validity period and whether a given IPv4 address
 * is covered by its Subject Alternative Name (SAN) extension.
 */
export function inspectCertCompatibility(certPem, ipv4) {
  if (!certPem) {
    return { valid: false, coversIp: false, validToIso: null, daysRemaining: 0, sanList: [] };
  }
  const x509 = new crypto.X509Certificate(certPem);
  const validToMs = new Date(x509.validTo).getTime();
  const daysRemaining = Math.max(0, Math.floor((validToMs - Date.now()) / 86400_000));
  const sanRaw = String(x509.subjectAltName ?? '');
  const sanList = sanRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const cleanIp = String(ipv4 ?? '').trim();
  const coversIp = Boolean(cleanIp) && sanList.some((entry) => entry === `IP Address:${cleanIp}`);
  return {
    valid: validToMs > Date.now(),
    coversIp,
    validToIso: new Date(validToMs).toISOString(),
    daysRemaining,
    sanList,
    fingerprintSha256: x509.fingerprint256,
  };
}

/**
 * Loads existing TLS certificate/key pair or generates a local self-signed SAN certificate
 * covering localhost, 127.0.0.1, machine hostname, and all detected LAN IPv4 addresses.
 * Uses pure Node.js crypto (no OpenSSL dependency required) when OpenSSL is unavailable.
 */
export function ensureTlsCredentials({ certDir, lanAddresses, hostname }) {
  fs.mkdirSync(certDir, { recursive: true });
  const certPath = path.join(certDir, 'server-cert.pem');
  const keyPath = path.join(certDir, 'server-key.pem');
  const metaPath = path.join(certDir, 'server-cert-meta.json');

  const sanIps = Array.from(new Set(['127.0.0.1', ...lanAddresses.map((x) => x.ip)]));
  const sanDns = Array.from(new Set(['localhost', hostname].filter(Boolean)));
  const expectedSanKey = `${sanDns.join(',')}|${sanIps.join(',')}`;

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    const existingCert = fs.readFileSync(certPath, 'utf8');
    const existingKey = fs.readFileSync(keyPath, 'utf8');
    let reuse = true;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const x509 = new crypto.X509Certificate(existingCert);
      const validTo = new Date(x509.validTo).getTime();
      if (meta.sanKey !== expectedSanKey || validTo - Date.now() < 7 * 86400_000) {
        reuse = false;
      }
    } catch {
      reuse = true;
    }
    if (reuse) {
      return {
        cert: existingCert,
        key: existingKey,
        certPath,
        keyPath,
        fingerprintSha256: computeCertFingerprintSha256(existingCert),
        generated: false,
      };
    }
  }

  let cert;
  let key;
  const openssl = findOpenSsl();
  if (openssl) {
    const sanEntries = [
      ...sanDns.map((d, i) => `DNS.${i + 1} = ${d}`),
      ...sanIps.map((ip, i) => `IP.${i + 1} = ${ip}`),
    ].join('\n');
    const cnfPath = path.join(certDir, 'openssl-san.cnf');
    fs.writeFileSync(
      cnfPath,
      `[req]\ndefault_bits = 2048\nprompt = no\ndefault_md = sha256\nx509_extensions = v3_req\ndistinguished_name = dn\n[dn]\nCN = SMBM Lab Manager Server\nO = DNU SMBM National Public School\n[v3_req]\nsubjectAltName = @alt_names\nbasicConstraints = CA:TRUE\nkeyUsage = digitalSignature, keyEncipherment, keyCertSign\nextendedKeyUsage = serverAuth\n[alt_names]\n${sanEntries}\n`,
      'utf8',
    );
    execFileSync(
      openssl,
      ['req', '-x509', '-nodes', '-days', '365', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath, '-config', cnfPath],
      { stdio: 'ignore' },
    );
    try {
      fs.unlinkSync(cnfPath);
    } catch {
      // ignore
    }
    cert = fs.readFileSync(certPath, 'utf8');
    key = fs.readFileSync(keyPath, 'utf8');
  } else {
    const generated = generateSelfSignedCertNode({ sanDns, sanIps });
    cert = generated.cert;
    key = generated.key;
    fs.writeFileSync(certPath, cert, 'utf8');
    fs.writeFileSync(keyPath, key, 'utf8');
  }

  // Validate generated cert parses cleanly with Node X509Certificate
  const fingerprintSha256 = computeCertFingerprintSha256(cert);
  fs.writeFileSync(metaPath, JSON.stringify({ sanKey: expectedSanKey, createdAtIso: new Date().toISOString() }, null, 2));

  return {
    cert,
    key,
    certPath,
    keyPath,
    fingerprintSha256,
    generated: true,
  };
}
