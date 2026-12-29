import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { FieldError, FormErrorBanner, invalidFieldClass } from '@/components/ui/FormFeedback';
import { Button, Input, Modal } from '@/components/ui/primitives';

export function ReauthModal({
  open,
  title = 'Confirm Administrator Identity',
  description = 'Enter your current password to authorize this sensitive operation.',
  totpEnabled = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title?: string;
  description?: string;
  totpEnabled?: boolean;
  onConfirm: (creds: { password: string; totpCode?: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; totpCode?: string }>({});

  useEffect(() => {
    if (open) {
      setPassword('');
      setTotpCode('');
      setError('');
      setFieldErrors({});
      setShowPw(false);
    }
  }, [open]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError('');
    const nextFields: { password?: string; totpCode?: string } = {};
    if (!password) nextFields.password = 'Current password is required.';
    if (totpEnabled && totpCode.trim().length !== 6) {
      nextFields.totpCode = 'Enter the 6-digit code from your authenticator app.';
    }
    if (Object.keys(nextFields).length > 0) {
      setFieldErrors(nextFields);
      setError('Please fix the highlighted field(s) above.');
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      await onConfirm({ password, ...(totpEnabled ? { totpCode: totpCode.trim() } : {}) });
      onCancel();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reauthentication failed.';
      setError(msg);
      if (/authenticator|code|totp/i.test(msg)) setFieldErrors({ totpCode: msg });
      else setFieldErrors({ password: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      maxWidth="max-w-md"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" variant="primary" disabled={busy} onClick={() => void handleSubmit()}>
            {busy ? 'Verifying…' : 'Verify & Continue'}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs" noValidate>
        <div className="flex items-center gap-2.5 rounded-[10px] border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-3 py-2 text-[11px] text-[var(--text-primary)]">
          <Lock className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
          Reauthentication stays valid for 5 minutes for sensitive actions.
        </div>

        <div>
          <label className="block mb-1 font-medium text-[var(--text-secondary)]">Current Password *</label>
          <div className="relative">
            <Input
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: undefined }));
              }}
              autoComplete="current-password"
              autoFocus
              aria-invalid={Boolean(fieldErrors.password)}
              className={`pr-9 ${invalidFieldClass(Boolean(fieldErrors.password))}`}
            />
            <button
              type="button"
              onClick={() => setShowPw((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              aria-label={showPw ? 'Hide password' : 'Show password'}
            >
              {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <FieldError message={fieldErrors.password} />
        </div>

        {totpEnabled && (
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">6-Digit Authenticator Code *</label>
            <Input
              value={totpCode}
              onChange={(e) => {
                setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                if (fieldErrors.totpCode) setFieldErrors((f) => ({ ...f, totpCode: undefined }));
              }}
              placeholder="000000"
              inputMode="numeric"
              aria-invalid={Boolean(fieldErrors.totpCode)}
              className={`font-mono tracking-[0.2em] ${invalidFieldClass(Boolean(fieldErrors.totpCode))}`}
            />
            <FieldError message={fieldErrors.totpCode} />
          </div>
        )}
      </form>
    </Modal>
  );
}
