import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FolderArchive,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import {
  CLASS_OPTIONS,
  SECTION_OPTIONS,
  buildWindowsProfilePath,
  formatClassSection,
  getPasswordStrength,
  suggestWindowsUsername,
  type StudentAccount,
} from '@shared/index';
import { useLabStore } from '@/store/useLabStore';
import {
  downloadStudentExcelTemplate,
  parseAndValidateStudentExcel,
  scrubImportPasswords,
  type ExcelParseResult,
} from '@/lib/excelImport';
import { formatRelativeTime } from '@/lib/utils';
import {
  FieldError,
  FormErrorBanner,
  LivePasswordFields,
  invalidFieldClass,
  validateStudentPasswordClient,
} from '@/components/ui/FormFeedback';
import { Badge, Button, Input, Modal, Select, Toggle } from '@/components/ui/primitives';

export function AddStudentModal({
  open,
  onClose,
  preselectedComputerId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  preselectedComputerId?: string;
  onCreated?: (message: string) => void;
}) {
  const { computers, students, createStudentAccount } = useLabStore();
  const enrolledComputers = useMemo(
    () => computers.filter((c) => c.enrollmentStatus === 'enrolled'),
    [computers],
  );

  const [admissionNumber, setAdmissionNumber] = useState('');
  const [studentName, setStudentName] = useState('');
  const [className, setClassName] = useState<string>('6');
  const [section, setSection] = useState<string>('A');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [assignedComputerId, setAssignedComputerId] = useState('');
  const [mustChange, setMustChange] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const prevOpenRef = useRef(false);

  // Initialize form values ONLY when modal transitions from closed -> open.
  // Independent from background telemetry polling updates to enrolledComputers.
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      setAdmissionNumber('');
      setStudentName('');
      setClassName('6');
      setSection('A');
      setUsername('');
      setUsernameTouched(false);
      setPassword('');
      setConfirmPassword('');
      setAssignedComputerId(preselectedComputerId ?? enrolledComputers[0]?.id ?? '');
      setMustChange(false);
      setShowPassword(false);
      setError('');
      setFieldErrors({});
    } else if (!open && wasOpen) {
      setPassword('');
      setConfirmPassword('');
    }
  }, [open, preselectedComputerId]);

  useEffect(() => {
    if (open && !assignedComputerId && enrolledComputers.length > 0) {
      setAssignedComputerId(preselectedComputerId ?? enrolledComputers[0].id);
    }
  }, [open, assignedComputerId, preselectedComputerId, enrolledComputers]);

  // Auto-suggest Windows username until user edits it manually
  useEffect(() => {
    if (!usernameTouched && studentName.trim()) {
      setUsername(suggestWindowsUsername(studentName, className, section));
    }
  }, [studentName, className, section, usernameTouched]);

  void showPassword;
  void getPasswordStrength;

  const countByPc = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of students) {
      map.set(s.assignedComputerId, (map.get(s.assignedComputerId) ?? 0) + 1);
    }
    return map;
  }, [students]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    setError('');
    const errs: Record<string, string> = {};
    if (!admissionNumber.trim()) errs.admissionNumber = 'Admission Number is required.';
    if (!studentName.trim()) errs.studentName = 'Student Name is required.';
    if (!username.trim()) errs.username = 'Username is required.';
    const pwErr = validateStudentPasswordClient(password, username);
    if (pwErr) errs.password = pwErr;
    if (!confirmPassword) errs.confirmPassword = 'Confirm password is required.';
    else if (password !== confirmPassword) errs.confirmPassword = 'Passwords do not match.';
    if (!assignedComputerId) errs.assignedComputerId = 'Select an enrolled computer.';

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above before creating the local user.');
      return;
    }

    setFieldErrors({});
    const result = createStudentAccount({
      admissionNumber,
      studentName,
      className,
      section,
      username,
      password,
      confirmPassword,
      assignedComputerId,
      mustChangePasswordAtNextLogon: mustChange,
    });

    if (!result.ok) {
      setError(result.message);
      if (/admission/i.test(result.message)) setFieldErrors({ admissionNumber: result.message });
      else if (/username/i.test(result.message)) setFieldErrors({ username: result.message });
      else if (/password/i.test(result.message)) setFieldErrors({ password: result.message });
      return;
    }

    // Immediately scrub transient password state after dispatch
    setPassword('');
    setConfirmPassword('');
    onCreated?.(result.message);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        setPassword('');
        setConfirmPassword('');
        onClose();
      }}
      title="Add Student Account"
      description="Creates a standard Windows local account with a separate user profile on exactly one assigned computer."
      maxWidth="max-w-xl"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" variant="primary" onClick={() => handleSubmit()}>
            <ShieldCheck className="h-4 w-4" /> Create Local User
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs" noValidate>
        <div className="flex items-start gap-2.5 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 text-[11px] text-[var(--text-secondary)]">
          <Lock className="h-4 w-4 text-[#16a34a] shrink-0 mt-0.5" />
          <span>
            <strong className="text-[var(--text-primary)]">Windows Native Login · Standard User Only:</strong>{' '}
            The password is sent transiently to the simulated device agent and is{' '}
            <strong className="text-[var(--text-primary)]">never stored in the database or logs</strong>.
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Admission Number *</label>
            <Input
              value={admissionNumber}
              onChange={(e) => {
                setAdmissionNumber(e.target.value);
                if (fieldErrors.admissionNumber) setFieldErrors((f) => ({ ...f, admissionNumber: '' }));
              }}
              placeholder="e.g., ADM-2026-042"
              aria-invalid={Boolean(fieldErrors.admissionNumber)}
              className={invalidFieldClass(Boolean(fieldErrors.admissionNumber))}
            />
            <FieldError message={fieldErrors.admissionNumber} />
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Student Name *</label>
            <Input
              value={studentName}
              onChange={(e) => {
                setStudentName(e.target.value);
                if (fieldErrors.studentName) setFieldErrors((f) => ({ ...f, studentName: '' }));
              }}
              placeholder="e.g., Arun"
              aria-invalid={Boolean(fieldErrors.studentName)}
              className={invalidFieldClass(Boolean(fieldErrors.studentName))}
            />
            <FieldError message={fieldErrors.studentName} />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Class *</label>
            <Select className="w-full" value={className} onChange={(e) => setClassName(e.target.value)}>
              {CLASS_OPTIONS.map((cls) => (
                <option key={cls} value={cls}>Class {cls}</option>
              ))}
            </Select>
          </div>
          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Section *</label>
            <Select className="w-full" value={section} onChange={(e) => setSection(e.target.value)}>
              {SECTION_OPTIONS.map((sec) => (
                <option key={sec} value={sec}>Section {sec}</option>
              ))}
            </Select>
          </div>
          <div className="col-span-2">
            <label className="block mb-1 font-medium text-[var(--text-secondary)] flex items-center justify-between">
              <span>Username (Windows Local) *</span>
              <button
                type="button"
                className="text-[10px] text-[var(--accent)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                onClick={() => {
                  setUsernameTouched(false);
                  setUsername(suggestWindowsUsername(studentName, className, section));
                }}
              >
                <Sparkles className="h-2.5 w-2.5" /> Auto
              </button>
            </label>
            <Input
              value={username}
              onChange={(e) => {
                setUsernameTouched(true);
                setUsername(e.target.value);
                if (fieldErrors.username) setFieldErrors((f) => ({ ...f, username: '' }));
              }}
              placeholder="e.g., arun6a"
              maxLength={20}
              aria-invalid={Boolean(fieldErrors.username)}
              className={invalidFieldClass(Boolean(fieldErrors.username))}
            />
            <FieldError message={fieldErrors.username} />
            {username.trim() && (
              <div className="text-[10px] text-[var(--text-muted)] mt-1">
                Profile path: <span className="font-mono">{buildWindowsProfilePath(username)}</span>
              </div>
            )}
          </div>
        </div>

        <LivePasswordFields
          mode="student"
          username={username}
          password={password}
          confirmPassword={confirmPassword}
          onPasswordChange={(val) => {
            setPassword(val);
            if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
          }}
          onConfirmPasswordChange={(val) => {
            setConfirmPassword(val);
            if (fieldErrors.confirmPassword) setFieldErrors((f) => ({ ...f, confirmPassword: '' }));
          }}
          passwordError={fieldErrors.password}
          confirmError={fieldErrors.confirmPassword}
        />

        {/* Assigned Computer Dropdown — STRICTLY individual enrolled computers (NO "All Computers" option) */}
        <div>
          <label className="block mb-1 font-medium text-[var(--text-secondary)]">
            Assigned Computer * <span className="font-normal text-[var(--text-muted)]">(Fixed — exactly one PC)</span>
          </label>
          <Select
            className={`w-full ${invalidFieldClass(Boolean(fieldErrors.assignedComputerId))}`}
            value={assignedComputerId}
            onChange={(e) => {
              setAssignedComputerId(e.target.value);
              if (fieldErrors.assignedComputerId) setFieldErrors((f) => ({ ...f, assignedComputerId: '' }));
            }}
          >
            <option value="" disabled>Select an enrolled computer...</option>
            {enrolledComputers.map((pc) => {
              const count = countByPc.get(pc.id) ?? 0;
              return (
                <option key={pc.id} value={pc.id}>
                  {pc.hostname} — {count} assigned · {pc.status === 'offline' ? 'Offline (will queue)' : 'Online'}
                </option>
              );
            })}
          </Select>
          <FieldError message={fieldErrors.assignedComputerId} />
        </div>

        <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
          <div>
            <div className="font-medium text-[var(--text-primary)]">Require password change at next Windows login</div>
            <div className="text-[10px] text-[var(--text-muted)]">Sets Windows native password-change flag only (simulated)</div>
          </div>
          <Toggle checked={mustChange} onChange={setMustChange} label="Require password change at next login" />
        </div>
      </form>
    </Modal>
  );
}

export function ResetPasswordModal({
  student,
  onClose,
  onDone,
}: {
  student: StudentAccount | null;
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const { computers, resetStudentPassword } = useLabStore();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const resetStudentId = student?.id ?? null;
  useEffect(() => {
    setNewPassword('');
    setConfirmPassword('');
    setMustChange(true);
    setShow(false);
    setError('');
    setFieldErrors({});
  }, [resetStudentId]);

  void show;
  const pc = computers.find((c) => c.id === student?.assignedComputerId);

  const handleSubmit = () => {
    if (!student) return;
    setError('');
    const errs: Record<string, string> = {};
    const pwErr = validateStudentPasswordClient(newPassword, student.username);
    if (pwErr) errs.password = pwErr;
    if (!confirmPassword) errs.confirmPassword = 'Confirm password is required.';
    else if (newPassword !== confirmPassword) errs.confirmPassword = 'Passwords do not match.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please meet the password requirements before resetting.');
      return;
    }
    setFieldErrors({});
    const res = resetStudentPassword({
      studentId: student.id,
      newPassword,
      confirmPassword,
      mustChangePasswordAtNextLogon: mustChange,
    });
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNewPassword('');
    setConfirmPassword('');
    onDone?.(res.message);
    onClose();
  };

  return (
    <Modal
      open={!!student}
      onClose={() => {
        setNewPassword('');
        setConfirmPassword('');
        onClose();
      }}
      title={student ? `Reset Password · ${student.studentName}` : ''}
      description={
        student
          ? `Dispatches a transient password reset for local user "${student.username}" on ${pc?.hostname ?? student.assignedComputerId}.`
          : undefined
      }
      maxWidth="max-w-lg"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={handleSubmit}>
            <KeyRound className="h-4 w-4" /> Reset Password
          </Button>
        </>
      }
    >
      <div className="space-y-3.5 text-xs">
        <div className="flex items-start gap-2 rounded-[10px] border border-[#16a34a]/25 bg-[#16a34a]/10 p-3 text-[11px]">
          <Lock className="h-4 w-4 text-[#16a34a] shrink-0 mt-0.5" />
          <span>New password is never stored in the database, browser storage, or audit logs.</span>
        </div>

        <LivePasswordFields
          mode="student"
          username={student?.username ?? ''}
          passwordLabel="New Password *"
          confirmLabel="Confirm New Password *"
          password={newPassword}
          confirmPassword={confirmPassword}
          onPasswordChange={(val) => {
            setNewPassword(val);
            if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
          }}
          onConfirmPasswordChange={(val) => {
            setConfirmPassword(val);
            if (fieldErrors.confirmPassword) setFieldErrors((f) => ({ ...f, confirmPassword: '' }));
          }}
          passwordError={fieldErrors.password}
          confirmError={fieldErrors.confirmPassword}
        />

        <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]">
          <span className="text-[11px] text-[var(--text-secondary)]">Force change at next Windows login</span>
          <Toggle checked={mustChange} onChange={setMustChange} label="Force change at next login" />
        </div>
      </div>
    </Modal>
  );
}

export function ReassignComputerModal({
  student,
  onClose,
  onDone,
}: {
  student: StudentAccount | null;
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const { computers, students, reassignStudentComputer } = useLabStore();
  const [targetComputerId, setTargetComputerId] = useState('');
  const [confirmPreserve, setConfirmPreserve] = useState(false);
  const [disableOldAccount, setDisableOldAccount] = useState(true);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const availableTargets = useMemo(
    () => computers.filter((c) => c.enrollmentStatus === 'enrolled' && c.id !== student?.assignedComputerId),
    [computers, student],
  );

  const moveStudentId = student?.id ?? null;
  useEffect(() => {
    setTargetComputerId(availableTargets[0]?.id ?? '');
    setConfirmPreserve(false);
    setDisableOldAccount(true);
    setNewPassword('');
    setConfirmPassword('');
    setReason('');
    setError('');
    setFieldErrors({});
  }, [moveStudentId]);

  const currentPc = computers.find((c) => c.id === student?.assignedComputerId);
  const countByPc = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of students) map.set(s.assignedComputerId, (map.get(s.assignedComputerId) ?? 0) + 1);
    return map;
  }, [students]);

  const handleConfirmMove = () => {
    if (!student) return;
    setError('');
    const errs: Record<string, string> = {};
    if (!targetComputerId) errs.targetComputerId = 'Select a target computer.';
    const pwErr = validateStudentPasswordClient(newPassword, student.username);
    if (pwErr) errs.password = pwErr;
    if (!confirmPassword) errs.confirmPassword = 'Confirm password is required.';
    else if (newPassword !== confirmPassword) errs.confirmPassword = 'Passwords do not match.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setError('Please fix the highlighted fields above.');
      return;
    }
    setFieldErrors({});
    const res = reassignStudentComputer({
      studentId: student.id,
      targetComputerId,
      confirmPreserveOldProfile: confirmPreserve,
      disableOldAccount,
      newPassword,
      confirmPassword,
      reason,
    });
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNewPassword('');
    setConfirmPassword('');
    onDone?.(res.message);
    onClose();
  };

  return (
    <Modal
      open={!!student}
      onClose={() => {
        setNewPassword('');
        setConfirmPassword('');
        onClose();
      }}
      title={student ? `Change Assigned Computer · ${student.studentName}` : ''}
      description="Moves the student to a new single computer while preserving existing files on the old computer."
      maxWidth="max-w-lg"
      errorBanner={<FormErrorBanner message={error} />}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!confirmPreserve || !targetComputerId} onClick={handleConfirmMove}>
            <ArrowRightLeft className="h-4 w-4" /> Confirm &amp; Reassign
          </Button>
        </>
      }
    >
      {student && (
        <div className="space-y-4 text-xs">
          <div className="rounded-[12px] border border-[#f59e0b]/35 bg-[#f59e0b]/10 p-3.5 flex gap-2.5">
            <AlertTriangle className="h-4 w-4 text-[#d97706] dark:text-[#ffd60a] shrink-0 mt-0.5" />
            <div className="space-y-1 text-[11px]">
              <div className="font-semibold text-[var(--text-primary)]">
                Old Profile Preservation Guarantee
              </div>
              <div className="text-[var(--text-secondary)]">
                Moving <strong>{student.studentName}</strong> from <strong>{currentPc?.hostname}</strong> will{' '}
                <strong>NOT delete</strong> <span className="font-mono">{student.profilePath}</span> or any existing student files.
              </div>
            </div>
          </div>

          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">New Assigned Computer *</label>
            <Select
              className={`w-full ${invalidFieldClass(Boolean(fieldErrors.targetComputerId))}`}
              value={targetComputerId}
              onChange={(e) => setTargetComputerId(e.target.value)}
            >
              {availableTargets.map((pc) => (
                <option key={pc.id} value={pc.id}>
                  {pc.hostname} — {countByPc.get(pc.id) ?? 0} assigned · {pc.status === 'offline' ? 'Offline (will queue)' : 'Online'}
                </option>
              ))}
            </Select>
            <FieldError message={fieldErrors.targetComputerId} />
          </div>

          <LivePasswordFields
            mode="student"
            username={student.username}
            passwordLabel="Password for New PC *"
            confirmLabel="Confirm Password *"
            password={newPassword}
            confirmPassword={confirmPassword}
            onPasswordChange={(val) => {
              setNewPassword(val);
              if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: '' }));
            }}
            onConfirmPasswordChange={(val) => {
              setConfirmPassword(val);
              if (fieldErrors.confirmPassword) setFieldErrors((f) => ({ ...f, confirmPassword: '' }));
            }}
            passwordError={fieldErrors.password}
            confirmError={fieldErrors.confirmPassword}
          />
          <p className="text-[10px] text-[var(--text-muted)] -mt-2">
            Because Windows passwords are never stored in SMBM LAB MANAGER, a password is required transiently to create the new local account on the target computer.
          </p>

          <div>
            <label className="block mb-1 font-medium text-[var(--text-secondary)]">Reason (Optional)</label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Workstation maintenance or seating update"
            />
          </div>

          <div className="flex items-center justify-between rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
            <div>
              <div className="font-medium">Disable old local account on {currentPc?.hostname}</div>
              <div className="text-[10px] text-[var(--text-muted)]">Prevents old logins while keeping all files intact</div>
            </div>
            <Toggle checked={disableOldAccount} onChange={setDisableOldAccount} label="Disable old local account" />
          </div>

          <label className="flex items-start gap-2.5 rounded-[12px] border border-[var(--border-strong)] bg-[var(--card-elevated)]/60 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmPreserve}
              onChange={(e) => setConfirmPreserve(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer"
            />
            <span className="text-[11px] leading-relaxed text-[var(--text-primary)]">
              I confirm this reassignment and acknowledge that existing student files and the Windows profile on{' '}
              <strong>{currentPc?.hostname}</strong> will be preserved and NOT automatically deleted.
            </span>
          </label>
        </div>
      )}
    </Modal>
  );
}

export function ExcelImportModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported?: (summary: string) => void;
}) {
  const { computers, students, bulkImportStudents } = useLabStore();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [parseResult, setParseResult] = useState<ExcelParseResult | null>(null);
  const [parseError, setParseError] = useState('');
  const [loading, setLoading] = useState(false);

  const clearAndClose = () => {
    if (parseResult) {
      scrubImportPasswords(parseResult.rows);
    }
    setParseResult(null);
    setParseError('');
    onClose();
  };

  useEffect(() => {
    if (!open && parseResult) {
      scrubImportPasswords(parseResult.rows);
      setParseResult(null);
    }
  }, [open, parseResult]);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    setParseError('');
    try {
      const result = await parseAndValidateStudentExcel(file, computers, students);
      setParseResult(result);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to parse Excel file.');
      setParseResult(null);
    } finally {
      setLoading(false);
    }
  };

  const handleCommit = () => {
    if (!parseResult) return;
    const validRows = parseResult.rows.filter((r) => r.status === 'valid' && r.resolvedComputerId);
    const payload = validRows.map((r) => ({
      admissionNumber: r.admissionNumber,
      studentName: r.studentName,
      className: r.className,
      section: r.section,
      username: r.username,
      password: r.transientPassword,
      confirmPassword: r.transientPassword,
      assignedComputerId: r.resolvedComputerId!,
    }));

    const result = bulkImportStudents(payload, parseResult.fileName);

    // Immediately scrub transient passwords from both preview and temporary payload
    scrubImportPasswords(parseResult.rows);
    for (const item of payload) {
      item.password = '';
      item.confirmPassword = '';
    }

    onImported?.(result.summary);
    setParseResult(null);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={clearAndClose}
      title="Bulk Student Import (Excel)"
      description="Upload an .xlsx, .xls, or .csv roster. Every row must assign exactly one computer — 'All Computers' is automatically rejected."
      maxWidth="max-w-4xl"
      footer={
        <>
          <Button variant="secondary" onClick={clearAndClose}>Cancel</Button>
          {parseResult && (
            <Button variant="primary" disabled={parseResult.validCount === 0} onClick={handleCommit}>
              <CheckCircle2 className="h-4 w-4" />
              Import {parseResult.validCount} Valid Student{parseResult.validCount === 1 ? '' : 's'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="h-5 w-5 text-[#16a34a]" />
            <div>
              <div className="font-medium text-[var(--text-primary)]">Required Excel Columns</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Admission Number · Student Name · Class · Section · Username · Password · Assigned Computer
              </div>
            </div>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => downloadStudentExcelTemplate(computers.filter((c) => c.enrollmentStatus === 'enrolled').map((c) => c.hostname))}
          >
            <Download className="h-3.5 w-3.5" /> Download .xlsx Template
          </Button>
        </div>

        {/* Drop Zone */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFile(e.dataTransfer.files[0]);
          }}
          onClick={() => inputRef.current?.click()}
          className="flex flex-col items-center justify-center rounded-[14px] border-2 border-dashed border-[var(--border-strong)] bg-[var(--bg)] px-6 py-8 text-center cursor-pointer hover:border-[var(--accent)] transition-colors"
        >
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <UploadCloud className="h-7 w-7 text-[var(--accent)] mb-2" />
          <div className="font-medium text-[var(--text-primary)]">
            {loading ? 'Validating spreadsheet...' : 'Click to upload Excel file or drag and drop'}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] mt-1">
            Supports .xlsx, .xls, and .csv · Passwords are validated in memory and scrubbed immediately after import
          </div>
        </div>

        {parseError && (
          <div className="rounded-[10px] border border-[#ef4444]/30 bg-[#ef4444]/10 px-3 py-2 text-[#dc2626] dark:text-[#ff453a]">
            {parseError}
          </div>
        )}

        {parseResult && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium">
                Preview: <span className="text-[var(--text-secondary)]">{parseResult.fileName}</span>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone="online">{parseResult.validCount} Valid</Badge>
                {parseResult.errorCount > 0 && <Badge tone="danger">{parseResult.errorCount} Errors</Badge>}
              </div>
            </div>

            <div className="max-h-72 overflow-auto rounded-[12px] border border-[var(--border)]">
              <table className="w-full text-left text-[11px]">
                <thead className="sticky top-0 bg-[var(--bg)] border-b border-[var(--border)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-3 py-2 font-medium">Row</th>
                    <th className="px-3 py-2 font-medium">Admission</th>
                    <th className="px-3 py-2 font-medium">Student</th>
                    <th className="px-3 py-2 font-medium">Class</th>
                    <th className="px-3 py-2 font-medium">Username</th>
                    <th className="px-3 py-2 font-medium">Assigned PC</th>
                    <th className="px-3 py-2 font-medium">Password</th>
                    <th className="px-3 py-2 font-medium">Validation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {parseResult.rows.map((row) => (
                    <tr key={row.rowNumber} className={row.status === 'error' ? 'bg-[#ef4444]/5' : ''}>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">#{row.rowNumber}</td>
                      <td className="px-3 py-2 font-mono">{row.admissionNumber || '—'}</td>
                      <td className="px-3 py-2 font-medium">{row.studentName || '—'}</td>
                      <td className="px-3 py-2">{row.className ? formatClassSection(row.className, row.section) : '—'}</td>
                      <td className="px-3 py-2 font-mono">{row.username || '—'}</td>
                      <td className="px-3 py-2 font-semibold">{row.resolvedHostname ?? (row.rawAssignedComputer || '—')}</td>
                      <td className="px-3 py-2 text-[var(--text-muted)]">
                        {row.transientPassword ? '•••••• (scrubbed on save)' : 'Missing'}
                      </td>
                      <td className="px-3 py-2">
                        {row.status === 'valid' ? (
                          <div className="space-y-0.5">
                            <Badge tone="online">Ready</Badge>
                            {row.warnings.map((w) => (
                              <div key={w} className="text-[10px] text-[#d97706]">{w}</div>
                            ))}
                          </div>
                        ) : (
                          <div className="space-y-0.5 text-[#dc2626] dark:text-[#ff453a]">
                            {row.errors.map((err) => (
                              <div key={err}>• {err}</div>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function StudentProfileHistoryModal({
  student,
  onClose,
}: {
  student: StudentAccount | null;
  onClose: () => void;
}) {
  const { computers } = useLabStore();
  const currentPc = computers.find((c) => c.id === student?.assignedComputerId);

  return (
    <Modal
      open={!!student}
      onClose={onClose}
      title={student ? `${student.studentName} · Windows Profile Details` : ''}
      description="Separate local Windows user profile and preserved historical assignments."
      maxWidth="max-w-lg"
      footer={<Button variant="primary" onClick={onClose}>Close</Button>}
    >
      {student && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
            <div><div className="text-[var(--text-muted)]">Admission No.</div><div className="font-mono font-medium mt-0.5">{student.admissionNumber}</div></div>
            <div><div className="text-[var(--text-muted)]">Class &amp; Section</div><div className="font-medium mt-0.5">{formatClassSection(student.className, student.section)}</div></div>
            <div><div className="text-[var(--text-muted)]">Assigned Computer</div><div className="font-semibold mt-0.5">{currentPc?.hostname ?? student.assignedComputerId}</div></div>
            <div><div className="text-[var(--text-muted)]">Windows Username</div><div className="font-mono font-medium mt-0.5">{student.username}</div></div>
            <div><div className="text-[var(--text-muted)]">Profile Path</div><div className="font-mono text-[11px] mt-0.5">{student.profilePath}</div></div>
            <div><div className="text-[var(--text-muted)]">Password Storage</div><div className="font-medium text-[#16a34a] mt-0.5">Never Stored</div></div>
          </div>

          <div>
            <div className="flex items-center gap-1.5 font-semibold mb-2">
              <FolderArchive className="h-4 w-4 text-[var(--accent)]" />
              Preserved Old Profiles ({student.previousAssignments.length})
            </div>
            {student.previousAssignments.length === 0 ? (
              <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-4 text-center text-[var(--text-muted)]">
                This student has not been moved from another computer.
              </div>
            ) : (
              <div className="space-y-2">
                {student.previousAssignments.map((p) => (
                  <div key={p.id} className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{p.hostname} → {p.movedToHostname}</span>
                      <Badge tone="online">Files Preserved</Badge>
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-secondary)]">{p.profilePath}</div>
                    <div className="text-[10px] text-[var(--text-muted)]">
                      Moved {formatRelativeTime(p.movedAtIso)} · Old account {p.accountDisabledOnOldPc ? 'disabled (kept)' : 'kept'}
                      {p.reason ? ` · ${p.reason}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
