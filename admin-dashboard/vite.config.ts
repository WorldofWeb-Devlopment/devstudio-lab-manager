import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function readBackendEnv(envPath: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return map;
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    map[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return map;
}

const backendRoot = path.resolve(__dirname, '../backend');
const backendEnv = readBackendEnv(path.join(backendRoot, '.env'));
const backendTarget =
  process.env.VITE_BACKEND_TARGET ||
  backendEnv.PUBLIC_SERVER_URL ||
  'https://192.168.0.226:8443';

const certPath = path.join(backendRoot, 'certs', 'server-cert.pem');
const tlsCaAgent = fs.existsSync(certPath)
  ? new https.Agent({ ca: fs.readFileSync(certPath), rejectUnauthorized: true })
  : undefined;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, '../shared'),
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
    proxy: {
      '/api': {
        target: backendTarget,
        changeOrigin: true,
        secure: true, // Strictly verify backend TLS certificate using pinned server-cert.pem CA
        ...(tlsCaAgent ? { agent: tlsCaAgent } : {}),
      },
    },
  },
});
