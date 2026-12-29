import test from 'node:test';
import assert from 'node:assert/strict';
import { SimulatedLabManagerEngine } from '../backend/src/simulatedProvisioningEngine.mjs';

function setupEngine() {
  const engine = new SimulatedLabManagerEngine();
  const { oneTimeRawToken } = engine.issueEnrollmentToken({ label: 'Lab Test Batch', maxUses: 5 });
  const r1 = engine.requestDeviceEnrollment({ hostname: 'PC-01', enrollmentToken: oneTimeRawToken });
  const r2 = engine.requestDeviceEnrollment({ hostname: 'PC-02', enrollmentToken: oneTimeRawToken });
  engine.approveEnrollment(r1.id);
  engine.approveEnrollment(r2.id);
  return { engine, oneTimeRawToken };
}

test('Fixed assignment model rejects All Computers and enforces authenticated enrollment', () => {
  const { engine } = setupEngine();

  assert.equal(engine.activeDirectoryEnabled, false);
  assert.equal(engine.windowsServerRequired, false);
  assert.equal(engine.simulationMode, true);
  assert.equal(engine.liveOsModified, false);

  assert.throws(
    () => engine.requestDeviceEnrollment({ hostname: 'PC-99', enrollmentToken: 'INVALID-TOKEN' }),
    /Unauthorized/,
  );

  for (const forbidden of ['All Computers', 'all', 'ALL_COMPUTERS', '*']) {
    assert.throws(
      () =>
        engine.createStudentAccount({
          admissionNumber: 'ADM-BAD-1',
          studentName: 'Test',
          className: '6',
          section: 'A',
          username: 'test6a',
          password: 'Password1',
          confirmPassword: 'Password1',
          assignedComputer: forbidden,
        }),
      /All Computers/i,
    );
  }
});

test('Multiple students from different classes share PC-01 with separate Windows local profiles', () => {
  const { engine } = setupEngine();

  engine.createStudentAccount({
    admissionNumber: 'ADM-2026-001',
    studentName: 'Arun',
    className: '6',
    section: 'A',
    username: 'arun6a',
    password: 'SecretPass1',
    confirmPassword: 'SecretPass1',
    assignedComputer: 'PC-01',
  });
  engine.createStudentAccount({
    admissionNumber: 'ADM-2026-002',
    studentName: 'Ravi',
    className: '7',
    section: 'A',
    username: 'ravi7a',
    password: 'SecretPass2',
    confirmPassword: 'SecretPass2',
    assignedComputer: 'PC-01',
  });
  engine.createStudentAccount({
    admissionNumber: 'ADM-2026-003',
    studentName: 'Priya',
    className: '8',
    section: 'A',
    username: 'priya8a',
    password: 'SecretPass3',
    confirmPassword: 'SecretPass3',
    assignedComputer: 'PC-01',
  });

  const pc1Students = engine.getAssignedStudentsForComputer('PC-01');
  assert.equal(pc1Students.length, 3);
  assert.deepEqual(
    pc1Students.map((s) => s.profilePath),
    ['C:\\Users\\arun6a', 'C:\\Users\\ravi7a', 'C:\\Users\\priya8a'],
  );
  assert.ok(pc1Students.every((s) => s.accountType === 'standard_local' && s.windowsNativeLogin === true));

  // Duplicate username on the same computer is rejected
  assert.throws(
    () =>
      engine.createStudentAccount({
        admissionNumber: 'ADM-2026-999',
        studentName: 'Duplicate',
        className: '9',
        section: 'A',
        username: 'arun6a',
        password: 'SecretPass9',
        confirmPassword: 'SecretPass9',
        assignedComputer: 'PC-01',
      }),
    /already exists/,
  );

  // Filter by class and section works
  const class7A = engine.filterStudents({ className: '7', section: 'A' });
  assert.equal(class7A.length, 1);
  assert.equal(class7A[0].studentName, 'Ravi');
});

test('Windows passwords are NEVER stored in database snapshot or audit logs', () => {
  const { engine } = setupEngine();
  const s1 = engine.createStudentAccount({
    admissionNumber: 'ADM-SEC-01',
    studentName: 'Meera',
    className: '8',
    section: 'B',
    username: 'meera8b',
    password: 'NeverStoreThisPassword99!',
    confirmPassword: 'NeverStoreThisPassword99!',
    assignedComputer: 'PC-01',
  });

  engine.resetStudentPassword({
    studentId: s1.id,
    newPassword: 'AnotherSecretPassword88!',
    confirmPassword: 'AnotherSecretPassword88!',
  });

  const serialized = JSON.stringify(engine.snapshotWithoutSecrets());
  assert.equal(serialized.includes('NeverStoreThisPassword99!'), false);
  assert.equal(serialized.includes('AnotherSecretPassword88!'), false);
  assert.equal(serialized.includes('passwordStored":false'), true);
});

test('Enable/disable account and reassignment preserve old profiles and require confirmation', () => {
  const { engine } = setupEngine();
  const s = engine.createStudentAccount({
    admissionNumber: 'ADM-MOVE-01',
    studentName: 'Kavya',
    className: '8',
    section: 'B',
    username: 'kavya8b',
    password: 'MovePass1',
    confirmPassword: 'MovePass1',
    assignedComputer: 'PC-01',
  });

  const disabled = engine.setAccountEnabled(s.id, false);
  assert.equal(disabled.accountStatus, 'disabled');
  const reEnabled = engine.setAccountEnabled(s.id, true);
  assert.equal(reEnabled.accountStatus, 'active');

  // Reassignment without confirmation MUST fail
  assert.throws(
    () =>
      engine.reassignStudentComputer({
        studentId: s.id,
        targetComputer: 'PC-02',
        confirmPreserveOldProfile: false,
        newPassword: 'NewPcPass1',
        confirmPassword: 'NewPcPass1',
      }),
    /Confirmation required/,
  );

  // Reassignment with confirmation preserves old profile on PC-01
  const moved = engine.reassignStudentComputer({
    studentId: s.id,
    targetComputer: 'PC-02',
    confirmPreserveOldProfile: true,
    disableOldAccount: true,
    newPassword: 'NewPcPass1',
    confirmPassword: 'NewPcPass1',
    reason: 'Monitor repair',
  });

  assert.equal(moved.student.assignedHostname, 'PC-02');
  assert.equal(moved.preserved.fromHostname, 'PC-01');
  assert.equal(moved.preserved.preserved, true);

  // Verify PC-01 STILL retains the local profile (never deleted)
  const pc1 = engine.devices.get('pc-01');
  assert.equal(pc1.localAccounts.has('kavya8b'), true);
  assert.equal(pc1.localAccounts.get('kavya8b').preserved, true);
  assert.equal(pc1.localAccounts.get('kavya8b').enabled, false);

  // Revoking PC-02 blocks future provisioning commands on it
  engine.revokeDevice('pc-02');
  assert.throws(
    () =>
      engine.resetStudentPassword({
        studentId: s.id,
        newPassword: 'BlockedReset1',
        confirmPassword: 'BlockedReset1',
      }),
    /not authorized/,
  );
});
