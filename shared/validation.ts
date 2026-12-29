import { FORBIDDEN_ALL_COMPUTER_TOKENS, RESERVED_WINDOWS_USERNAMES } from './constants';
import type { Computer, StudentAccount } from './types';

export interface FieldValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates a Windows local account username.
 * Windows rules: 1-20 chars, cannot contain \ / " [ ] : ; | = , + * ? < > @
 * Cannot end with a period or space, cannot be a reserved OS account name.
 */
export function validateWindowsUsername(username: string): FieldValidationResult {
  const trimmed = username.trim();
  if (!trimmed) return { valid: false, error: 'Username is required.' };
  if (trimmed.length > 20) return { valid: false, error: 'Windows username must be 20 characters or fewer.' };
  if (/[\\/"[\]:;|=,+*?<>@]/.test(trimmed)) {
    return { valid: false, error: 'Contains characters forbidden in Windows local usernames.' };
  }
  if (/\s/.test(trimmed)) {
    return { valid: false, error: 'Username cannot contain spaces.' };
  }
  if (trimmed.endsWith('.')) {
    return { valid: false, error: 'Windows username cannot end with a period.' };
  }
  if (RESERVED_WINDOWS_USERNAMES.has(trimmed.toLowerCase())) {
    return { valid: false, error: `"${trimmed}" is a reserved system account name.` };
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return { valid: false, error: 'Use only letters, numbers, dots, underscores, or hyphens.' };
  }
  return { valid: true };
}

export function validateWindowsPassword(password: string, username?: string): FieldValidationResult {
  if (!password) return { valid: false, error: 'Password is required.' };
  if (password.length < 6) return { valid: false, error: 'Password must be at least 6 characters.' };
  if (password.length > 127) return { valid: false, error: 'Password must be 127 characters or fewer.' };
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return { valid: false, error: 'Include at least one letter and one number.' };
  }
  if (username && password.toLowerCase() === username.trim().toLowerCase()) {
    return { valid: false, error: 'Password must not match the username.' };
  }
  return { valid: true };
}

export function getPasswordStrength(password: string): { score: number; label: string; color: string } {
  if (!password) return { score: 0, label: 'Enter password', color: '#71717a' };
  let score = 0;
  if (password.length >= 6) score += 1;
  if (password.length >= 10) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/[0-9]/.test(password)) score += 1;
  if (/[^a-zA-Z0-9]/.test(password)) score += 1;
  if (score <= 1) return { score, label: 'Weak', color: '#ef4444' };
  if (score <= 3) return { score, label: 'Moderate', color: '#f59e0b' };
  return { score, label: 'Strong', color: '#22c55e' };
}

/**
 * Enforces the Fixed Computer Assignment model:
 * Every student must be assigned to EXACTLY ONE enrolled computer.
 * Explicitly rejects "All Computers", wildcards, or empty values.
 */
export function validateSingleComputerAssignment(
  value: string,
  computers: Pick<Computer, 'id' | 'hostname' | 'enrollmentStatus'>[],
): { valid: boolean; computer?: Pick<Computer, 'id' | 'hostname' | 'enrollmentStatus'>; error?: string } {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return { valid: false, error: 'Assigned computer is required.' };
  }
  if (FORBIDDEN_ALL_COMPUTER_TOKENS.has(normalized)) {
    return {
      valid: false,
      error: '"All Computers" assignment is disabled. Each student must be assigned to exactly one computer.',
    };
  }
  const match = computers.find(
    (c) => c.id.toLowerCase() === normalized || c.hostname.toLowerCase() === normalized,
  );
  if (!match) {
    return { valid: false, error: `Computer "${value.trim()}" was not found in enrolled computers.` };
  }
  if (match.enrollmentStatus !== 'enrolled') {
    return {
      valid: false,
      error: `Computer ${match.hostname} is ${match.enrollmentStatus}. Only approved enrolled computers can receive accounts.`,
    };
  }
  return { valid: true, computer: match };
}

export function suggestWindowsUsername(studentName: string, className: string, section: string): string {
  const cleanName = studentName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 12);
  const cleanClass = className.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 4);
  const cleanSection = section.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 2);
  const combined = `${cleanName}${cleanClass}${cleanSection}`.slice(0, 20);
  return combined || 'student';
}

export function isUsernameTakenOnComputer(
  username: string,
  computerId: string,
  students: Pick<StudentAccount, 'id' | 'username' | 'assignedComputerId'>[],
  excludeStudentId?: string,
): boolean {
  const target = username.trim().toLowerCase();
  return students.some(
    (s) =>
      s.id !== excludeStudentId &&
      s.assignedComputerId === computerId &&
      s.username.toLowerCase() === target,
  );
}

/**
 * Normalizes class strings like "Class 6", "Grade 6", "6A", "6" -> { className: "6", section?: "A" }
 */
export function normalizeClassLabel(rawClass: string): string {
  return rawClass.replace(/^(class|grade|std\.?)\s*/i, '').trim();
}

export function formatClassSection(className: string, section: string): string {
  const cls = normalizeClassLabel(className);
  const sec = section.trim().toUpperCase();
  return `Class ${cls}${sec}`;
}

export function buildWindowsProfilePath(username: string): string {
  return `C:\\Users\\${username.trim()}`;
}

/**
 * Defensive helper to strip any accidental password keys before persisting or logging.
 */
export function redactSecrets<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const secretKeys = new Set([
    'password',
    'newpassword',
    'confirmpassword',
    'oldpassword',
    'secret',
    'token',
    'enrollmenttoken',
    'rawtoken',
  ]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (secretKeys.has(k.toLowerCase())) {
      out[k] = '[REDACTED_NEVER_STORED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = redactSecrets(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}
