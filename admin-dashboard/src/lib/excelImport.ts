import * as XLSX from 'xlsx';
import {
  isUsernameTakenOnComputer,
  normalizeClassLabel,
  validateSingleComputerAssignment,
  validateWindowsPassword,
  validateWindowsUsername,
  type Computer,
  type StudentAccount,
} from '@shared/index';

export interface ParsedStudentImportRow {
  rowNumber: number;
  admissionNumber: string;
  studentName: string;
  className: string;
  section: string;
  username: string;
  /**
   * Transient password held ONLY in-memory during import preview.
   * Immediately wiped by scrubImportPasswords() after commit or modal close.
   */
  transientPassword: string;
  rawAssignedComputer: string;
  resolvedComputerId?: string;
  resolvedHostname?: string;
  status: 'valid' | 'error';
  errors: string[];
  warnings: string[];
}

export interface ExcelParseResult {
  fileName: string;
  totalRows: number;
  validCount: number;
  errorCount: number;
  rows: ParsedStudentImportRow[];
}

const TEMPLATE_HEADERS = [
  'Admission Number',
  'Student Name',
  'Class',
  'Section',
  'Username',
  'Password',
  'Assigned Computer',
];

/**
 * Generates and downloads a real Excel (.xlsx) template for bulk student import.
 * Demonstrates the Fixed Computer Assignment model (multiple classes sharing PC-01).
 */
export function downloadStudentExcelTemplate(availableHostnames: string[] = ['PC-01', 'PC-02', 'PC-03']) {
  const pc1 = availableHostnames[0] ?? 'PC-01';
  const pc2 = availableHostnames[1] ?? 'PC-02';
  const sampleRows = [
    ['ADM-2026-101', 'Kiran', '6', 'A', 'kiran6a', 'Lab@2026', pc1],
    ['ADM-2026-102', 'Sanjay', '7', 'A', 'sanjay7a', 'Lab@2026', pc1],
    ['ADM-2026-103', 'Anjali', '8', 'A', 'anjali8a', 'Lab@2026', pc1],
    ['ADM-2026-104', 'Rahul', '9', 'B', 'rahul9b', 'Lab@2026', pc2],
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADERS, ...sampleRows]);
  ws['!cols'] = [
    { wch: 18 },
    { wch: 20 },
    { wch: 10 },
    { wch: 10 },
    { wch: 18 },
    { wch: 16 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Students');

  const notes = [
    ['SMBM LAB MANAGER — Bulk Import Instructions'],
    [''],
    ['1. Each student must be assigned to EXACTLY ONE enrolled computer (e.g., PC-01).'],
    ['2. "All Computers" is NOT allowed and will be rejected during validation.'],
    ['3. Multiple students from different classes can share the same computer using separate Windows local accounts.'],
    ['4. Passwords are used transiently to create the Windows local account and are NEVER stored in the database or logs.'],
    ['5. Remove or replace the sample rows before importing your class roster.'],
  ];
  const noteSheet = XLSX.utils.aoa_to_sheet(notes);
  noteSheet['!cols'] = [{ wch: 92 }];
  XLSX.utils.book_append_sheet(wb, noteSheet, 'Instructions');

  XLSX.writeFile(wb, 'SMBM-Student-Import-Template.xlsx');
}

function getColumnValue(raw: Record<string, unknown>, candidates: string[]): string {
  const keys = Object.keys(raw);
  for (const candidate of candidates) {
    const exact = keys.find((k) => k.trim().toLowerCase() === candidate.toLowerCase());
    if (exact) return String(raw[exact] ?? '').trim();
  }
  for (const candidate of candidates) {
    const fuzzy = keys.find((k) =>
      k.trim().toLowerCase().replace(/[^a-z0-9]/g, '') === candidate.toLowerCase().replace(/[^a-z0-9]/g, ''),
    );
    if (fuzzy) return String(raw[fuzzy] ?? '').trim();
  }
  return '';
}

export async function parseAndValidateStudentExcel(
  file: File,
  computers: Computer[],
  existingStudents: StudentAccount[],
): Promise<ExcelParseResult> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('The uploaded workbook contains no worksheets.');
  }
  const sheet = workbook.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  const seenAdmissions = new Set<string>();
  const seenUsernamesPerPc = new Set<string>();
  const existingAdmissions = new Set(existingStudents.map((s) => s.admissionNumber.toLowerCase()));

  const rows: ParsedStudentImportRow[] = [];

  rawRows.forEach((raw, index) => {
    const admissionNumber = getColumnValue(raw, ['Admission Number', 'AdmissionNo', 'AdmNo', 'Admission']);
    const studentName = getColumnValue(raw, ['Student Name', 'Name', 'Full Name', 'Student']);
    const rawClass = getColumnValue(raw, ['Class', 'Grade', 'Std']);
    const rawSection = getColumnValue(raw, ['Section', 'Sec']);
    const username = getColumnValue(raw, ['Username', 'Windows Username', 'Local Username', 'User']);
    const transientPassword = getColumnValue(raw, ['Password', 'Initial Password', 'Windows Password']);
    const rawAssignedComputer = getColumnValue(raw, ['Assigned Computer', 'Computer', 'PC', 'Hostname', 'Assigned PC']);

    // Skip completely empty trailing rows
    if (!admissionNumber && !studentName && !rawClass && !username && !rawAssignedComputer) {
      return;
    }

    const className = normalizeClassLabel(rawClass);
    const section = rawSection.toUpperCase();
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!admissionNumber) {
      errors.push('Admission Number is required.');
    } else if (existingAdmissions.has(admissionNumber.toLowerCase())) {
      errors.push(`Admission Number "${admissionNumber}" already exists.`);
    } else if (seenAdmissions.has(admissionNumber.toLowerCase())) {
      errors.push(`Duplicate Admission Number "${admissionNumber}" in this file.`);
    } else {
      seenAdmissions.add(admissionNumber.toLowerCase());
    }

    if (!studentName) errors.push('Student Name is required.');
    if (!className) errors.push('Class is required.');
    if (!section) errors.push('Section is required.');

    const userCheck = validateWindowsUsername(username);
    if (!userCheck.valid && userCheck.error) {
      errors.push(userCheck.error);
    }

    const passCheck = validateWindowsPassword(transientPassword, username);
    if (!passCheck.valid && passCheck.error) {
      errors.push(passCheck.error);
    }

    const pcCheck = validateSingleComputerAssignment(rawAssignedComputer, computers);
    let resolvedComputerId: string | undefined;
    let resolvedHostname: string | undefined;
    if (!pcCheck.valid || !pcCheck.computer) {
      errors.push(pcCheck.error ?? 'Invalid assigned computer.');
    } else {
      resolvedComputerId = pcCheck.computer.id;
      resolvedHostname = pcCheck.computer.hostname;

      const pcObj = computers.find((c) => c.id === resolvedComputerId);
      if (pcObj && pcObj.status === 'offline') {
        warnings.push(`${pcObj.hostname} is offline; account will be queued until reconnect.`);
      }

      if (username && userCheck.valid) {
        const pairKey = `${resolvedComputerId}::${username.toLowerCase()}`;
        if (isUsernameTakenOnComputer(username, resolvedComputerId, existingStudents)) {
          errors.push(`Username "${username}" already exists on ${resolvedHostname}.`);
        } else if (seenUsernamesPerPc.has(pairKey)) {
          errors.push(`Duplicate username "${username}" for ${resolvedHostname} in this file.`);
        } else {
          seenUsernamesPerPc.add(pairKey);
        }
      }
    }

    rows.push({
      rowNumber: index + 2,
      admissionNumber,
      studentName,
      className,
      section,
      username,
      transientPassword,
      rawAssignedComputer,
      resolvedComputerId,
      resolvedHostname,
      status: errors.length === 0 ? 'valid' : 'error',
      errors,
      warnings,
    });
  });

  const validCount = rows.filter((r) => r.status === 'valid').length;
  return {
    fileName: file.name,
    totalRows: rows.length,
    validCount,
    errorCount: rows.length - validCount,
    rows,
  };
}

/**
 * Overwrites transient password strings so plaintext credentials do not linger in memory.
 */
export function scrubImportPasswords(rows: ParsedStudentImportRow[]) {
  for (const row of rows) {
    row.transientPassword = '';
  }
}
