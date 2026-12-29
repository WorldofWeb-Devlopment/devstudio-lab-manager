/**
 * Offline Ed25519 Release Signing Tool for SMBM LAB MANAGER Software Updates.
 *
 * Usage:
 *   1) Generate publisher keypair (store private key OFFLINE — never on the Lab Server):
 *      node backend/scripts/sign-update-package.mjs keygen --out ./release-keys
 *
 *   2) Sign a built Inno Setup installer (.exe) into a .smbmupd.json manifest:
 *      node backend/scripts/sign-update-package.mjs sign \
 *        --file installers/output/SMBM-Lab-Setup.exe \
 *        --component student_client \
 *        --version 1.1.0 \
 *        --min-version 1.0.0 \
 *        --publisher smbm-official \
 *        --notes "Bug fixes and performance improvements" \
 *        --key ./release-keys/publisher-private.pem \
 *        --out ./SMBM-Lab-Setup-1.1.0.smbmupd.json
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildCanonicalManifestBytes, isValidSemver } from '../src/updateRoutes.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      args[k] = v;
    }
  }
  return args;
}

const cmd = process.argv[2];
const args = parseArgs(process.argv.slice(3));

if (cmd === 'keygen') {
  const outDir = path.resolve(args.out || './release-keys');
  fs.mkdirSync(outDir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(path.join(outDir, 'publisher-public.pem'), publicKey, 'utf8');
  fs.writeFileSync(path.join(outDir, 'publisher-private.pem'), privateKey, { encoding: 'utf8', mode: 0o600 });
  console.log(`Generated Ed25519 keypair in ${outDir}`);
  console.log('Add publisher-public.pem to Software Updates -> Trusted Publishers.');
  console.log('Keep publisher-private.pem OFFLINE — never upload it to the server!');
} else if (cmd === 'sign') {
  const filePath = path.resolve(args.file || '');
  const component = String(args.component || '');
  const version = String(args.version || '');
  const minRequiredVersion = String(args['min-version'] || '1.0.0');
  const publisherId = String(args.publisher || '');
  const releaseNotes = String(args.notes || '');
  const keyPath = path.resolve(args.key || '');
  const outPath = path.resolve(args.out || `${path.basename(filePath)}.smbmupd.json`);

  if (!fs.existsSync(filePath)) throw new Error(`Installer not found: ${filePath}`);
  if (!fs.existsSync(keyPath)) throw new Error(`Private key not found: ${keyPath}`);
  if (!['admin_server', 'student_client'].includes(component)) throw new Error('component must be admin_server or student_client');
  if (!isValidSemver(version)) throw new Error('version must be valid semver (e.g., 1.1.0)');
  if (!publisherId) throw new Error('--publisher is required');

  const buf = fs.readFileSync(filePath);
  const manifest = {
    component,
    version,
    fileName: path.basename(filePath),
    sizeBytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(),
    minRequiredVersion,
    publisherId,
    releaseNotes,
    publishedAtIso: new Date().toISOString(),
  };

  const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
  const signatureBase64 = crypto.sign(null, buildCanonicalManifestBytes(manifest), privateKey).toString('base64');

  fs.writeFileSync(outPath, JSON.stringify({ manifest, signatureBase64 }, null, 2), 'utf8');
  console.log(`Signed update manifest written to ${outPath}`);
} else {
  console.log('Usage: node sign-update-package.mjs <keygen|sign> [options]');
  process.exit(1);
}
