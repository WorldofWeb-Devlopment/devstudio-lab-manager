import crypto from 'node:crypto';

/**
 * SMBM LAB MANAGER — Simulated Provisioning Engine (NO LIVE OS MODIFICATIONS)
 *
 * Implements the Fixed Computer Assignment model using simulated Windows Local Accounts.
 * - No Active Directory or Windows Server
 * - No live PowerShell / net user / OS modification calls
 * - Authenticated & admin-approved device enrollment required before provisioning
 * - Windows passwords are validated transiently and NEVER stored in DB state or logs
 * - Changing assigned computers requires explicit confirmation and preserves old profiles
 */

const FORBIDDEN_ALL_COMPUTERS = new Set([
  'all',
  'all computers',
  'all_computers',
  'all-computers',
  'every',
  'any',
  '*',
  'entire lab',
  'broadcast',
]);

const RESERVED_WINDOWS_USERNAMES = new Set([
  'administrator',
  'guest',
  'defaultaccount',
  'wdagutilityaccount',
  'system',
  'local service',
  'network service',
  'public',
  'all users',
  'default',
  'default user',
  'admin',
  'root',
]);

export function validateWindowsUsername(username) {
  const u = String(username ?? '').trim();
  if (!u) return { valid: false, error: 'Username is required.' };
  if (u.length > 20) return { valid: false, error: 'Username must be <= 20 characters.' };
  if (/[\\/"[\]:;|=,+*?<>@\s]/.test(u)) return { valid: false, error: 'Username contains forbidden characters.' };
  if (u.endsWith('.')) return { valid: false, error: 'Username cannot end with a period.' };
  if (RESERVED_WINDOWS_USERNAMES.has(u.toLowerCase())) {
    return { valid: false, error: `"${u}" is a reserved Windows username.` };
  }
  return { valid: true };
}

export function validateWindowsPassword(password, username) {
  const p = String(password ?? '');
  if (p.length < 6) return { valid: false, error: 'Password must be at least 6 characters.' };
  if (!/[a-zA-Z]/.test(p) || !/[0-9]/.test(p)) {
    return { valid: false, error: 'Password must include a letter and a number.' };
  }
  if (username && p.toLowerCase() === String(username).trim().toLowerCase()) {
    return { valid: false, error: 'Password must not match username.' };
  }
  return { valid: true };
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

export class SimulatedLabManagerEngine {
  constructor() {
    this.simulationMode = true;
    this.activeDirectoryEnabled = false;
    this.windowsServerRequired = false;
    this.liveOsModified = false;

    this.enrollmentTokens = new Map(); // id -> { id, label, hash, maxUses, usedCount, expiresAt, status }
    this.enrollmentRequests = new Map(); // id -> request
    this.devices = new Map(); // id -> simulated device with localProfiles Map (metadata only — NO passwords)
    this.students = new Map(); // id -> StudentAccount (NO passwords)
    this.preservedProfiles = []; // Never auto-deleted
    this.auditLogs = []; // Sanitized — NO passwords
  }

  issueEnrollmentToken({ label, maxUses = 5, ttlHours = 24 }) {
    const id = `tok-${crypto.randomBytes(4).toString('hex')}`;
    const rawToken = `SMBM-ENR-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    this.enrollmentTokens.set(id, {
      id,
      label,
      tokenHash: hashToken(rawToken),
      tokenPreview: `SMBM-ENR-••••-${rawToken.slice(-4)}`,
      maxUses,
      usedCount: 0,
      expiresAt: Date.now() + ttlHours * 3600_000,
      status: 'active',
    });
    this.#log('ENROLLMENT_TOKEN_CREATED', { tokenId: id, label, rawTokenStored: false });
    return { tokenId: id, oneTimeRawToken: rawToken };
  }

  requestDeviceEnrollment({ hostname, enrollmentToken, osEdition = 'Windows 11 Pro' }) {
    const hash = hashToken(enrollmentToken ?? '');
    const token = Array.from(this.enrollmentTokens.values()).find(
      (t) => t.tokenHash === hash && t.status === 'active' && t.usedCount < t.maxUses && t.expiresAt > Date.now(),
    );
    if (!token) {
      throw new Error('Unauthorized enrollment token.');
    }
    const cleanHost = String(hostname ?? '').trim().toUpperCase();
    if (!cleanHost) throw new Error('Hostname is required.');
    token.usedCount += 1;

    const reqId = `enr-${crypto.randomBytes(4).toString('hex')}`;
    const req = {
      id: reqId,
      hostname: cleanHost,
      deviceUuid: `sim-uuid-${crypto.randomBytes(4).toString('hex')}`,
      publicKeyFingerprint: crypto.randomBytes(8).toString('hex').toUpperCase(),
      osEdition,
      status: 'pending',
      requestedAtIso: new Date().toISOString(),
    };
    this.enrollmentRequests.set(reqId, req);
    this.#log('ENROLLMENT_REQUESTED', { requestId: reqId, hostname: cleanHost, fingerprint: req.publicKeyFingerprint });
    return { ...req };
  }

  approveEnrollment(requestId, approvedBy = 'Super Admin') {
    const req = this.enrollmentRequests.get(requestId);
    if (!req || req.status !== 'pending') throw new Error('Enrollment request is not pending.');
    req.status = 'approved';
    req.approvedBy = approvedBy;
    const id = req.hostname.toLowerCase();
    const device = {
      id,
      hostname: req.hostname,
      deviceUuid: req.deviceUuid,
      publicKeyFingerprint: req.publicKeyFingerprint,
      osEdition: req.osEdition,
      enrollmentStatus: 'enrolled',
      authVerified: true,
      isSimulated: true,
      online: true,
      localAccounts: new Map(), // username.toLowerCase() -> { username, accountType, enabled, profilePath, preserved }
    };
    this.devices.set(id, device);
    this.#log('ENROLLMENT_APPROVED', { deviceId: id, hostname: req.hostname, approvedBy });
    return { id: device.id, hostname: device.hostname, enrollmentStatus: device.enrollmentStatus };
  }

  revokeDevice(deviceId) {
    const device = this.devices.get(deviceId);
    if (!device) throw new Error('Device not found.');
    device.enrollmentStatus = 'revoked';
    device.authVerified = false;
    this.#log('ENROLLMENT_REVOKED', { deviceId, hostname: device.hostname, existingProfilesPreserved: true });
    return { id: device.id, enrollmentStatus: 'revoked' };
  }

  #resolveSingleAuthorizedDevice(rawValue) {
    const normalized = String(rawValue ?? '').trim().toLowerCase();
    if (!normalized) throw new Error('Assigned computer is required.');
    if (FORBIDDEN_ALL_COMPUTERS.has(normalized)) {
      throw new Error('"All Computers" assignment is forbidden. Assign exactly one computer.');
    }
    const device = Array.from(this.devices.values()).find(
      (d) => d.id.toLowerCase() === normalized || d.hostname.toLowerCase() === normalized,
    );
    if (!device) throw new Error(`Computer "${rawValue}" not found.`);
    if (device.enrollmentStatus !== 'enrolled' || !device.authVerified) {
      throw new Error(`Computer ${device.hostname} is not authorized (${device.enrollmentStatus}).`);
    }
    return device;
  }

  createStudentAccount(input) {
    const {
      admissionNumber,
      studentName,
      className,
      section,
      username,
      password,
      confirmPassword,
      assignedComputer,
    } = input;

    const adm = String(admissionNumber ?? '').trim();
    const name = String(studentName ?? '').trim();
    const cls = String(className ?? '').trim();
    const sec = String(section ?? '').trim().toUpperCase();
    const user = String(username ?? '').trim();

    if (!adm || !name || !cls || !sec) {
      throw new Error('Admission Number, Student Name, Class, and Section are required.');
    }
    if (Array.from(this.students.values()).some((s) => s.admissionNumber.toLowerCase() === adm.toLowerCase())) {
      throw new Error(`Admission Number "${adm}" already exists.`);
    }

    const device = this.#resolveSingleAuthorizedDevice(assignedComputer);

    const userCheck = validateWindowsUsername(user);
    if (!userCheck.valid) throw new Error(userCheck.error);
    if (device.localAccounts.has(user.toLowerCase())) {
      throw new Error(`Local username "${user}" already exists on ${device.hostname}.`);
    }

    const passCheck = validateWindowsPassword(password, user);
    if (!passCheck.valid) throw new Error(passCheck.error);
    if (password !== confirmPassword) {
      throw new Error('Password and Confirm Password do not match.');
    }

    // Transiently dispatch to simulated Windows agent — DO NOT store password anywhere
    const profilePath = `C:\\Users\\${user}`;
    device.localAccounts.set(user.toLowerCase(), {
      username: user,
      accountType: 'standard_local',
      windowsNativeLogin: true,
      enabled: true,
      profilePath,
      filesPreserved: true,
      passwordStored: false,
      simulated: true,
    });

    const id = `stu-${crypto.randomBytes(4).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const record = {
      id,
      admissionNumber: adm,
      studentName: name,
      className: cls,
      section: sec,
      username: user,
      assignedComputerId: device.id,
      assignedHostname: device.hostname,
      accountType: 'standard_local',
      windowsNativeLogin: true,
      accountStatus: 'active',
      profilePath,
      passwordNeverStored: true,
      previousAssignments: [],
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.students.set(id, record);

    this.#log('STUDENT_ACCOUNT_CREATED', {
      studentId: id,
      admissionNumber: adm,
      hostname: device.hostname,
      username: user,
      accountType: 'standard_local',
      passwordStored: false,
      liveOsModified: false,
    });

    return structuredClone(record);
  }

  resetStudentPassword({ studentId, newPassword, confirmPassword }) {
    const student = this.students.get(studentId);
    if (!student) throw new Error('Student not found.');
    const device = this.#resolveSingleAuthorizedDevice(student.assignedComputerId);
    const passCheck = validateWindowsPassword(newPassword, student.username);
    if (!passCheck.valid) throw new Error(passCheck.error);
    if (newPassword !== confirmPassword) throw new Error('Passwords do not match.');

    const nowIso = new Date().toISOString();
    student.lastPasswordResetAtIso = nowIso;
    student.updatedAtIso = nowIso;

    this.#log('PASSWORD_RESET', {
      studentId,
      admissionNumber: student.admissionNumber,
      hostname: device.hostname,
      username: student.username,
      passwordStored: false,
      credentialsRedacted: true,
      liveOsModified: false,
    });
    return { ok: true, passwordStored: false, hostname: device.hostname };
  }

  setAccountEnabled(studentId, enabled) {
    const student = this.students.get(studentId);
    if (!student) throw new Error('Student not found.');
    const device = this.#resolveSingleAuthorizedDevice(student.assignedComputerId);
    const local = device.localAccounts.get(student.username.toLowerCase());
    if (local) local.enabled = Boolean(enabled);
    student.accountStatus = enabled ? 'active' : 'disabled';
    student.updatedAtIso = new Date().toISOString();
    this.#log(enabled ? 'ACCOUNT_ENABLED' : 'ACCOUNT_DISABLED', {
      studentId,
      hostname: device.hostname,
      username: student.username,
      filesPreserved: true,
      liveOsModified: false,
    });
    return structuredClone(student);
  }

  reassignStudentComputer({
    studentId,
    targetComputer,
    confirmPreserveOldProfile,
    disableOldAccount = true,
    newPassword,
    confirmPassword,
    reason = 'Administrative reassignment',
  }) {
    const student = this.students.get(studentId);
    if (!student) throw new Error('Student not found.');
    if (confirmPreserveOldProfile !== true) {
      throw new Error('Confirmation required: old Windows profile must be preserved.');
    }

    const targetDevice = this.#resolveSingleAuthorizedDevice(targetComputer);
    if (targetDevice.id === student.assignedComputerId) {
      throw new Error('Target computer must be different from current assigned computer.');
    }
    if (targetDevice.localAccounts.has(student.username.toLowerCase())) {
      throw new Error(`Username "${student.username}" already exists on ${targetDevice.hostname}.`);
    }

    const passCheck = validateWindowsPassword(newPassword, student.username);
    if (!passCheck.valid) throw new Error(passCheck.error);
    if (newPassword !== confirmPassword) throw new Error('Passwords do not match.');

    // Preserve old profile — NEVER delete from oldDevice.localAccounts!
    const oldDevice = this.devices.get(student.assignedComputerId);
    if (oldDevice) {
      const oldLocal = oldDevice.localAccounts.get(student.username.toLowerCase());
      if (oldLocal) {
        if (disableOldAccount) oldLocal.enabled = false;
        oldLocal.preserved = true;
        oldLocal.filesPreserved = true;
      }
    }

    const nowIso = new Date().toISOString();
    const preserved = {
      studentId: student.id,
      admissionNumber: student.admissionNumber,
      username: student.username,
      fromComputerId: student.assignedComputerId,
      fromHostname: student.assignedHostname,
      toComputerId: targetDevice.id,
      toHostname: targetDevice.hostname,
      profilePath: student.profilePath,
      preserved: true,
      oldAccountDisabled: Boolean(disableOldAccount),
      movedAtIso: nowIso,
      reason,
    };
    this.preservedProfiles.push(preserved);

    // Create new standard local account on target PC (transient password NOT stored)
    targetDevice.localAccounts.set(student.username.toLowerCase(), {
      username: student.username,
      accountType: 'standard_local',
      windowsNativeLogin: true,
      enabled: true,
      profilePath: `C:\\Users\\${student.username}`,
      filesPreserved: true,
      passwordStored: false,
      simulated: true,
    });

    student.assignedComputerId = targetDevice.id;
    student.assignedHostname = targetDevice.hostname;
    student.accountStatus = 'active';
    student.previousAssignments.unshift(preserved);
    student.updatedAtIso = nowIso;

    this.#log('COMPUTER_REASSIGNED', {
      studentId: student.id,
      fromHostname: preserved.fromHostname,
      toHostname: targetDevice.hostname,
      oldProfilePreserved: true,
      passwordStored: false,
      liveOsModified: false,
    });

    return { student: structuredClone(student), preserved: structuredClone(preserved) };
  }

  getAssignedStudentsForComputer(computerRef) {
    const normalized = String(computerRef ?? '').trim().toLowerCase();
    return Array.from(this.students.values())
      .filter((s) => s.assignedComputerId === normalized || s.assignedHostname.toLowerCase() === normalized)
      .map((s) => structuredClone(s));
  }

  filterStudents({ className, section }) {
    return Array.from(this.students.values())
      .filter((s) => {
        const mC = !className || s.className.toLowerCase() === String(className).toLowerCase();
        const mS = !section || s.section.toUpperCase() === String(section).toUpperCase();
        return mC && mS;
      })
      .map((s) => structuredClone(s));
  }

  snapshotWithoutSecrets() {
    return {
      simulationMode: this.simulationMode,
      activeDirectoryEnabled: this.activeDirectoryEnabled,
      liveOsModified: this.liveOsModified,
      devices: Array.from(this.devices.values()).map((d) => ({
        ...d,
        localAccounts: Array.from(d.localAccounts.values()),
      })),
      students: Array.from(this.students.values()),
      preservedProfiles: this.preservedProfiles,
      auditLogs: this.auditLogs,
    };
  }

  #log(action, details) {
    this.auditLogs.unshift({
      id: `log-${crypto.randomBytes(4).toString('hex')}`,
      action,
      timestampIso: new Date().toISOString(),
      details,
    });
  }
}
