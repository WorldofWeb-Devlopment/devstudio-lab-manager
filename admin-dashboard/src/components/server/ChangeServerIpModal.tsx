import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, Radio, ShieldCheck } from 'lucide-react';
import { liveApi } from '@/lib/liveApi';
import { FieldError, FormErrorBanner, invalidFieldClass } from '@/components/ui/FormFeedback';
import { Badge, Button, Input, Modal } from '@/components/ui/primitives';

export function ChangeServerIpModal({
  open,
  onClose,
  currentIp,
  currentPort,
  detectedLocalIps,
  totpEnabled,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  currentIp: string;
  currentPort: number;
  detectedLocalIps: Array<{ ip: string; interfaceName: string }>;
  totpEnabled: boolean;
  onApplied: (message: string) => void;
}) {
  const [newIp, setNewIp] = useState(currentIp);
  const [port, setPort] = useState(currentPort || 8443);
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [showPw, setShowPw] = useState(false);

  const [validation, setValidation] = useState<{
    valid: boolean;
    belongsToPc: boolean;
    certCoversNewIp: boolean;
    errors: string[];
    warnings: string[];
  } | null>(null);
  const [testResult, setTestResult] = useState<{ reachable: boolean; certCompatible: boolean; message: string } | null>(null);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setNewIp(currentIp);
      setPort(currentPort || 8443);
      setPassword('');
      setTotpCode('');
      setBackupPassphrase('');
      setValidation(null);
      setTestResult(null);
      setError('');
      setFieldErrors({});
      setShowPw(false);
    }
  }, [open, currentIp, currentPort]);

  const handleValidate = async () => {
    setError('');
    setFieldErrors({});
    setBusy(true);
    try {
      const res = await liveApi.validateServerIp({ newIp: newIp.trim(), port: Number(port) });
      setValidation(res);
      if (!res.valid) {
        setError(res.errors[0] || 'IP validation failed.');
        if (res.errors.some((e) => /port/i.test(e))) setFieldErrors({ port: res.errors.find((e) => /port/i.test(e)) || '' });
        if (res.errors.some((e) => /ip|adapter/i.test(e))) setFieldErrors((f) => ({ ...f, newIp: res.errors.find((e) => /ip|adapter/i.test(e)) || '' }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to validate IP.');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await liveApi.testServerIp({ newIp: newIp.trim(), port: Number(port) });
      setTestResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    setError('');
    const errs: Record<string, string> = {};
    if (!newIp.trim()) errs.newIp = 'New Server IP is required.';
    if (!password) errs.password = 'Enter your Super Admin password to confirm.';
    if (totpEnabled && totpCode.trim().length !== 6) errs.totpCode = 'Enter your 6-digit authenticator code.';
    if (backupPassphrase && backupPassphrase.length < 12) {
      errs.backupPassphrase = 'Backup passphrase must be at least 12 characters (or leave blank to skip auto backup).';
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above before applying changes.');
      return;
    }

    setFieldErrors({});
    setBusy(true);
    try {
      const res = await liveApi.applyServerIp({
        newIp: newIp.trim(),
        port: Number(port),
        reauthPassword: password,
        ...(totpEnabled ? { reauthTotpCode: totpCode.trim() } : {}),
        ...(backupPassphrase.length >= 12 ? { backupPassphrase } : {}),
      });
      setPassword('');
      setTotpCode('');
      setBackupPassphrase('');
      onApplied(res.message);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to apply server IP changes.';
      setError(msg);
      if (/password/i.test(msg)) setFieldErrors({ password: msg });
      else if (/ip|adapter/i.test(msg)) setFieldErrors({ newIp: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title="Change Server IP"
      description="Safely update the LAN address this Admin Server listens on without altering Windows network settings."
      maxWidth="max-w-xl"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void handleValidate()}>Validate IP</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void handleTest()}>Test Connection</Button>
          <Button variant="primary" disabled={busy} onClick={() => void handleApply()}>
            {busy ? 'Applying…' : 'Apply Changes'}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Current Server IP</label>
            <Input readOnly value={currentIp} className="font-mono bg-[var(--bg)] text-[var(--text-muted)]" />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Server Port *</label>
            <Input
              type="number"
              min={1024}
              max={65535}
              value={port}
              onChange={(e) => {
                setPort(Number(e.target.value));
                if (fieldErrors.port) setFieldErrors((f) => ({ ...f, port: '' }));
              }}
              aria-invalid={Boolean(fieldErrors.port)}
              className={`font-mono ${invalidFieldClass(Boolean(fieldErrors.port))}`}
            />
            <FieldError message={fieldErrors.port} />
          </div>
        </div>

        <div>
          <label className="block mb-1 font-medium text-[var(--text-secondary)]">New Server IP (IPv4) *</label>
          <Input
            value={newIp}
            onChange={(e) => {
              setNewIp(e.target.value);
              setValidation(null);
              if (fieldErrors.newIp) setFieldErrors((f) => ({ ...f, newIp: '' }));
            }}
            placeholder="e.g., 192.168.0.226"
            aria-invalid={Boolean(fieldErrors.newIp)}
            className={`font-mono ${invalidFieldClass(Boolean(fieldErrors.newIp))}`}
          />
          <FieldError message={fieldErrors.newIp} />
          {detectedLocalIps.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5 items-center text-[10.5px] text-[var(--text-muted)]">
              <span>Detected on this PC:</span>
              {detectedLocalIps.map((a) => (
                <button
                  key={a.ip}
                  type="button"
                  onClick={() => setNewIp(a.ip)}
                  className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 font-mono hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                >
                  {a.ip} ({a.interfaceName})
                </button>
              ))}
            </div>
          )}
        </div>

        {validation && (
          <div
            className={`rounded-[12px] border p-3 space-y-1.5 ${
              validation.valid
                ? 'border-[#34C759]/35 bg-[#34C759]/10'
                : 'border-[#FF3B30]/35 bg-[#FF3B30]/10'
            }`}
          >
            <div className="font-semibold flex items-center gap-1.5">
              {validation.valid ? (
                <><CheckCircle2 className="h-4 w-4 text-[#16a34a]" /> Address Validated</>
              ) : (
                <><AlertTriangle className="h-4 w-4 text-[#FF3B30]" /> Validation Issues Found</>
              )}
              <Badge tone={validation.certCoversNewIp ? 'online' : 'warning'}>
                {validation.certCoversNewIp ? 'Certificate Matches' : 'Cert Update Needed'}
              </Badge>
            </div>
            {validation.errors.map((e) => <div key={e} className="text-[#b91c1c] dark:text-[#ff6961]">• {e}</div>)}
            {validation.warnings.map((w) => <div key={w} className="text-[#92400e] dark:text-[#ffd60a]">• {w}</div>)}
          </div>
        )}

        {testResult && (
          <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 flex items-center gap-2">
            <Radio className={`h-4 w-4 shrink-0 ${testResult.reachable ? 'text-[#34C759]' : 'text-[#FF9500]'}`} />
            <span>{testResult.message}</span>
          </div>
        )}

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3">
          <div className="font-semibold flex items-center gap-1.5 text-[var(--text-primary)]">
            <ShieldCheck className="h-4 w-4 text-[#007AFF]" /> Safety Backup &amp; Password Confirmation
          </div>
          <div>
            <label className="block mb-1 text-[var(--text-secondary)]">Auto-Backup Passphrase (Recommended, min 12 chars)</label>
            <Input
              type="password"
              value={backupPassphrase}
              onChange={(e) => {
                setBackupPassphrase(e.target.value);
                if (fieldErrors.backupPassphrase) setFieldErrors((f) => ({ ...f, backupPassphrase: '' }));
              }}
              placeholder="Creates an encrypted .smbmbak before applying"
              className={invalidFieldClass(Boolean(fieldErrors.backupPassphrase))}
            />
            <FieldError message={fieldErrors.backupPassphrase} />
          </div>
          <div>
            <label className="block mb-1 text-[var(--text-secondary)]">Super Admin Password *</label>
            <div className="relative">
              <Input
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
                }}
                autoComplete="current-password"
                aria-invalid={Boolean(fieldErrors.password)}
                className={`pr-9 ${invalidFieldClass(Boolean(fieldErrors.password))}`}
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] cursor-pointer"
              >
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <FieldError message={fieldErrors.password} />
          </div>
          {totpEnabled && (
            <div>
              <label className="block mb-1 text-[var(--text-secondary)]">6-Digit Authenticator Code *</label>
              <Input
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                inputMode="numeric"
                className={`font-mono tracking-[0.25em] ${invalidFieldClass(Boolean(fieldErrors.totpCode))}`}
              />
              <FieldError message={fieldErrors.totpCode} />
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
