import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertCircle, CheckCircle2, Eye, EyeOff, Circle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/primitives';

/**
 * Red border styling applied to invalid inputs/selects.
 */
export function invalidFieldClass(hasError?: boolean): string {
  if (!hasError) return '';
  return 'border-[#dc2626] dark:border-[#ff453a] bg-[#fef2f2]/50 dark:bg-[#ff453a]/10 focus:border-[#dc2626] dark:focus:border-[#ff453a]';
}

/**
 * Apple-inspired modal error banner.
 * Light red background, red alert icon, dark red readable text, 12px radius, smooth fade-in.
 */
export function FormErrorBanner({
  message,
  className,
}: {
  message?: string | null;
  className?: string;
}) {
  return (
    <AnimatePresence>
      {message ? (
        <motion.div
          key="form-error"
          role="alert"
          aria-live="assertive"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          className={cn(
            'flex items-start gap-2.5 rounded-[12px] border border-[#fca5a5] bg-[#fef2f2] px-3.5 py-2.5 text-xs font-medium text-[#991b1b] dark:border-[#ff453a]/40 dark:bg-[#ff453a]/14 dark:text-[#ff6961]',
            className,
          )}
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-[#dc2626] dark:text-[#ff453a]" />
          <span className="leading-snug break-words">{message}</span>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * Individual field validation error placed directly below its input.
 */
export function FieldError({ message }: { message?: string | null }) {
  return (
    <AnimatePresence>
      {message ? (
        <motion.p
          key="field-error"
          role="alert"
          initial={{ opacity: 0, y: -2 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="mt-1 flex items-center gap-1 text-[11px] font-medium text-[#b91c1c] dark:text-[#ff6961]"
        >
          <AlertCircle className="h-3 w-3 shrink-0 text-[#dc2626] dark:text-[#ff453a]" />
          <span>{message}</span>
        </motion.p>
      ) : null}
    </AnimatePresence>
  );
}

export interface PasswordRequirementCheck {
  label: string;
  met: boolean;
}

/**
 * Exact client mirror of backend/src/security.mjs validateAdminPasswordPolicy().
 */
export function getAdminPasswordChecks(password: string, username = ''): PasswordRequirementCheck[] {
  const cleanUser = username.trim().toLowerCase();
  return [
    { label: 'At least 10 characters', met: password.length >= 10 },
    { label: 'One uppercase letter (A–Z)', met: /[A-Z]/.test(password) },
    { label: 'One lowercase letter (a–z)', met: /[a-z]/.test(password) },
    { label: 'One number (0–9)', met: /[0-9]/.test(password) },
    {
      label: 'Does not match username',
      met: password.length > 0 && (!cleanUser || password.toLowerCase() !== cleanUser),
    },
  ];
}

export function validateAdminPasswordClient(password: string, username = ''): string | null {
  if (!password) return 'Password is required.';
  if (password.length < 10) return 'Password must be at least 10 characters.';
  if (password.length > 128) return 'Password must be 128 characters or fewer.';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must contain uppercase, lowercase, and a number.';
  }
  if (username.trim() && password.toLowerCase() === username.trim().toLowerCase()) {
    return 'Password must not match the username.';
  }
  return null;
}

/**
 * Exact client mirror of backend/src/studentRoutes.mjs validateTemporaryPassword().
 */
export function getStudentPasswordChecks(password: string, username = ''): PasswordRequirementCheck[] {
  const cleanUser = username.trim().toLowerCase();
  return [
    { label: 'Minimum 6 chars required (10+ recommended)', met: password.length >= 6 },
    { label: 'At least one letter (A–Z / a–z)', met: /[a-zA-Z]/.test(password) },
    { label: 'At least one number (0–9)', met: /[0-9]/.test(password) },
    {
      label: 'Does not match username',
      met: password.length > 0 && (!cleanUser || password.toLowerCase() !== cleanUser),
    },
  ];
}

export function validateStudentPasswordClient(password: string, username = ''): string | null {
  if (!password) return 'Temporary password is required.';
  if (password.length < 6) return 'Temporary password must be at least 6 characters.';
  if (password.length > 127) return 'Temporary password must be 127 characters or fewer.';
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Include at least one letter and one number.';
  }
  if (username.trim() && password.toLowerCase() === username.trim().toLowerCase()) {
    return 'Temporary password must not match the username.';
  }
  return null;
}

/**
 * Reusable live-validated password + confirm password fields with:
 * - Character count
 * - Show / hide toggle icons
 * - Actual backend requirement checklist
 * - Confirm password match indicator
 * - Red borders + inline field errors
 */
export function LivePasswordFields({
  password,
  confirmPassword,
  onPasswordChange,
  onConfirmPasswordChange,
  username = '',
  mode = 'admin',
  passwordLabel = 'Password *',
  confirmLabel = 'Confirm Password *',
  passwordPlaceholder,
  confirmPlaceholder = 'Re-enter password',
  passwordError,
  confirmError,
  gridClassName = 'grid grid-cols-1 sm:grid-cols-2 gap-3',
}: {
  password: string;
  confirmPassword: string;
  onPasswordChange: (val: string) => void;
  onConfirmPasswordChange: (val: string) => void;
  username?: string;
  mode?: 'admin' | 'student';
  passwordLabel?: string;
  confirmLabel?: string;
  passwordPlaceholder?: string;
  confirmPlaceholder?: string;
  passwordError?: string | null;
  confirmError?: string | null;
  gridClassName?: string;
}) {
  const [showPw, setShowPw] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const checks =
    mode === 'admin'
      ? getAdminPasswordChecks(password, username)
      : getStudentPasswordChecks(password, username);

  const minLen = mode === 'admin' ? 10 : 6;
  const confirmMismatch = confirmPassword.length > 0 && confirmPassword !== password;
  const confirmMatches = confirmPassword.length > 0 && confirmPassword === password;
  const computedConfirmErr = confirmError || (confirmMismatch ? 'Passwords do not match.' : null);

  return (
    <div className="space-y-2.5">
      <div className={gridClassName}>
        <div>
          <label className="mb-1 flex items-center justify-between font-medium text-[var(--text-secondary)]">
            <span>{passwordLabel}</span>
            <span
              className={cn(
                'tabular-nums text-[10px] font-medium',
                password.length === 0
                  ? 'text-[var(--text-muted)]'
                  : password.length >= minLen
                    ? 'text-[#16a34a] dark:text-[#30d158]'
                    : 'text-[#d97706] dark:text-[#ffd60a]',
              )}
            >
              {password.length} / {minLen}+ chars
            </span>
          </label>
          <div className="relative">
            <Input
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={(e) => onPasswordChange(e.target.value)}
              placeholder={passwordPlaceholder ?? (mode === 'admin' ? 'Min 10 chars (A–Z, a–z, 0–9)' : 'Min 6 chars (letter + number)')}
              autoComplete="new-password"
              aria-invalid={Boolean(passwordError)}
              className={cn('pr-9', invalidFieldClass(Boolean(passwordError)))}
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
          <FieldError message={passwordError} />
        </div>

        <div>
          <label className="mb-1 flex items-center justify-between font-medium text-[var(--text-secondary)]">
            <span>{confirmLabel}</span>
            {confirmMatches && (
              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#16a34a] dark:text-[#30d158]">
                <CheckCircle2 className="h-3 w-3" /> Matched
              </span>
            )}
          </label>
          <div className="relative">
            <Input
              type={showConfirm ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(e) => onConfirmPasswordChange(e.target.value)}
              placeholder={confirmPlaceholder}
              autoComplete="new-password"
              aria-invalid={Boolean(computedConfirmErr)}
              className={cn('pr-9', invalidFieldClass(Boolean(computedConfirmErr)))}
            />
            <button
              type="button"
              onClick={() => setShowConfirm((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
            >
              {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <FieldError message={computedConfirmErr} />
        </div>
      </div>

      {/* Compact live requirements checklist matching exact backend rules */}
      <div className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)]/80 px-3 py-2 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
        {checks.map((c) => (
          <div
            key={c.label}
            className={cn(
              'flex items-center gap-1.5 text-[10.5px] transition-colors',
              c.met
                ? 'text-[#15803d] dark:text-[#30d158] font-medium'
                : 'text-[var(--text-muted)]',
            )}
          >
            {c.met ? (
              <CheckCircle2 className="h-3 w-3 shrink-0" />
            ) : (
              <Circle className="h-3 w-3 shrink-0 opacity-60" />
            )}
            <span>{c.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
