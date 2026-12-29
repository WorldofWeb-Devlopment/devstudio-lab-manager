import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FolderArchive,
  KeyRound,
  Lock,
  Power,
  Search,
  UserPlus,
} from 'lucide-react';
import {
  CLASS_OPTIONS,
  SECTION_OPTIONS,
  formatClassSection,
  type StudentAccount,
} from '@shared/index';
import { useLabStore } from '@/store/useLabStore';
import { downloadStudentExcelTemplate } from '@/lib/excelImport';
import { downloadTextFile, toCsv } from '@/lib/utils';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  PageHeader,
  Select,
} from '@/components/ui/primitives';
import { useLiveStore } from '@/store/useLiveStore';
import { LiveStudentsView } from '@/components/students/LiveStudentsView';
import {
  AddStudentModal,
  ExcelImportModal,
  ReassignComputerModal,
  ResetPasswordModal,
  StudentProfileHistoryModal,
} from '@/components/students/StudentModals';

function DemoStudentsView() {
  const { computers, students, preservedProfiles, setStudentAccountStatus } = useLabStore();

  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('all');
  const [sectionFilter, setSectionFilter] = useState('all');
  const [computerFilter, setComputerFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [addOpen, setAddOpen] = useState(false);
  const [excelOpen, setExcelOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<StudentAccount | null>(null);
  const [moveTarget, setMoveTarget] = useState<StudentAccount | null>(null);
  const [historyTarget, setHistoryTarget] = useState<StudentAccount | null>(null);
  const [toggleTarget, setToggleTarget] = useState<StudentAccount | null>(null);
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  };

  const computerMap = useMemo(() => {
    const map = new Map(computers.map((c) => [c.id, c]));
    return map;
  }, [computers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      const pc = computerMap.get(s.assignedComputerId);
      const matchesQ =
        !q ||
        s.admissionNumber.toLowerCase().includes(q) ||
        s.studentName.toLowerCase().includes(q) ||
        s.username.toLowerCase().includes(q) ||
        (pc?.hostname.toLowerCase().includes(q) ?? false);
      const matchesC = classFilter === 'all' || s.className === classFilter;
      const matchesS = sectionFilter === 'all' || s.section === sectionFilter;
      const matchesPc = computerFilter === 'all' || s.assignedComputerId === computerFilter;
      const matchesStatus = statusFilter === 'all' || s.accountStatus === statusFilter;
      return matchesQ && matchesC && matchesS && matchesPc && matchesStatus;
    });
  }, [students, search, classFilter, sectionFilter, computerFilter, statusFilter, computerMap]);

  const activeCount = students.filter((s) => s.accountStatus === 'active').length;
  const disabledCount = students.filter((s) => s.accountStatus === 'disabled').length;
  const queuedCount = students.filter((s) => s.provisioningStatus === 'offline_queued').length;

  const exportCsv = () => {
    const csv = toCsv(
      ['Admission Number', 'Student Name', 'Class', 'Section', 'Username', 'Assigned Computer', 'Account Type', 'Status', 'Profile Path', 'Password Stored'],
      filtered.map((s) => [
        s.admissionNumber,
        s.studentName,
        s.className,
        s.section,
        s.username,
        computerMap.get(s.assignedComputerId)?.hostname ?? s.assignedComputerId,
        'Standard Local User',
        s.accountStatus,
        s.profilePath,
        'NO (Never Stored)',
      ]),
    );
    downloadTextFile('smbm-students-roster.csv', csv, 'text/csv;charset=utf-8');
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Students"
        description="Fixed Computer Assignment model · Each student uses a separate standard Windows local account and signs in via Windows native login."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => downloadStudentExcelTemplate(computers.filter((c) => c.enrollmentStatus === 'enrolled').map((c) => c.hostname))}
            >
              <Download className="h-3.5 w-3.5" /> Template
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setExcelOpen(true)}>
              <FileSpreadsheet className="h-3.5 w-3.5" /> Import Excel
            </Button>
            <Button variant="secondary" size="sm" onClick={exportCsv}>
              <Download className="h-3.5 w-3.5" /> Export
            </Button>
            <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
              <UserPlus className="h-3.5 w-3.5" /> Add Student
            </Button>
          </>
        }
      />

      {toast && (
        <div className="rounded-[12px] border border-[#16a34a]/30 bg-[#16a34a]/10 px-4 py-2.5 text-xs font-medium text-[#15803d] dark:text-[#30d158] flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4" /> {toast}
        </div>
      )}

      {/* Privacy & Architecture Callout */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--card)] px-4 py-3 text-xs shadow-sm">
        <div className="flex items-center gap-2.5">
          <Lock className="h-4 w-4 text-[#16a34a] shrink-0" />
          <span className="text-[var(--text-secondary)]">
            <strong className="text-[var(--text-primary)]">Zero Password Storage · No All-Computers Assignment:</strong>{' '}
            Windows passwords are never stored in the database or logs. Old profiles are always preserved when reassigning a student.
          </span>
        </div>
        <Badge tone="online">Windows Native Login</Badge>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Total Students</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{students.length}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{filtered.length} shown</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Active Local Accounts</div>
          <div className="text-2xl font-semibold tabular-nums mt-1 text-[#16a34a] dark:text-[#30d158]">{activeCount}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{disabledCount} disabled</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Offline Queued</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{queuedCount}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">Awaiting PC reconnect</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)]">Preserved Old Profiles</div>
          <div className="text-2xl font-semibold tabular-nums mt-1">{preservedProfiles.length}</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">Never auto-deleted</div>
        </Card>
      </div>

      {/* Filters */}
      <Card className="p-3.5 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search admission no., student name, username, or PC..."
            className="pl-8"
          />
        </div>
        <Select aria-label="Filter by class" value={classFilter} onChange={(e) => setClassFilter(e.target.value)}>
          <option value="all">All Classes</option>
          {CLASS_OPTIONS.map((cls) => (
            <option key={cls} value={cls}>Class {cls}</option>
          ))}
        </Select>
        <Select aria-label="Filter by section" value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)}>
          <option value="all">All Sections</option>
          {SECTION_OPTIONS.map((sec) => (
            <option key={sec} value={sec}>Section {sec}</option>
          ))}
        </Select>
        <Select aria-label="Filter by computer" value={computerFilter} onChange={(e) => setComputerFilter(e.target.value)}>
          <option value="all">Filter: Any PC</option>
          {computers.map((pc) => (
            <option key={pc.id} value={pc.id}>{pc.hostname}</option>
          ))}
        </Select>
        <Select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="disabled">Disabled</option>
        </Select>
      </Card>

      {/* Student Accounts Table */}
      <Card className="p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--bg)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Admission No.</th>
                <th className="px-4 py-3 font-medium">Student</th>
                <th className="px-4 py-3 font-medium">Class &amp; Sec</th>
                <th className="px-4 py-3 font-medium">Local Username</th>
                <th className="px-4 py-3 font-medium">Assigned Computer</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Sync</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    No student accounts match the current filters.
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const pc = computerMap.get(s.assignedComputerId);
                  return (
                    <tr key={s.id} className="hover:bg-[var(--card-elevated)]/55 transition-colors">
                      <td className="px-4 py-3 font-mono text-[11px]">{s.admissionNumber}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[var(--text-primary)]">{s.studentName}</div>
                        <div className="text-[10px] font-mono text-[var(--text-muted)]">{s.profilePath}</div>
                      </td>
                      <td className="px-4 py-3 font-medium">{formatClassSection(s.className, s.section)}</td>
                      <td className="px-4 py-3">
                        <span className="font-mono">{s.username}</span>
                        <div className="text-[10px] text-[var(--text-muted)]">Standard local</div>
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone="accent" className="font-semibold tabular-nums">
                          {pc?.hostname ?? s.assignedComputerId}
                        </Badge>
                        {s.previousAssignments.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setHistoryTarget(s)}
                            className="ml-1.5 inline-flex items-center gap-0.5 text-[10px] text-[#d97706] hover:underline cursor-pointer"
                            title="View preserved old profiles"
                          >
                            <FolderArchive className="h-3 w-3" /> {s.previousAssignments.length}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={s.accountStatus === 'active' ? 'online' : 'offline'}>
                          {s.accountStatus === 'active' ? 'Active' : 'Disabled'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          tone={
                            s.provisioningStatus === 'provisioned'
                              ? 'online'
                              : s.provisioningStatus === 'offline_queued'
                                ? 'warning'
                                : 'neutral'
                          }
                        >
                          {s.provisioningStatus === 'offline_queued' ? 'Queued' : s.provisioningStatus}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setHistoryTarget(s)} title="View profile details">
                            <FolderArchive className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setResetTarget(s)} title="Reset password">
                            <KeyRound className="h-3.5 w-3.5" /> Reset
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setToggleTarget(s)} title={s.accountStatus === 'active' ? 'Disable account' : 'Enable account'}>
                            <Power className="h-3.5 w-3.5" />
                            {s.accountStatus === 'active' ? 'Disable' : 'Enable'}
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => setMoveTarget(s)}>
                            <ArrowRightLeft className="h-3.5 w-3.5" /> Move PC
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Modals */}
      <AddStudentModal open={addOpen} onClose={() => setAddOpen(false)} onCreated={showToast} />
      <ExcelImportModal open={excelOpen} onClose={() => setExcelOpen(false)} onImported={showToast} />
      <ResetPasswordModal student={resetTarget} onClose={() => setResetTarget(null)} onDone={showToast} />
      <ReassignComputerModal student={moveTarget} onClose={() => setMoveTarget(null)} onDone={showToast} />
      <StudentProfileHistoryModal student={historyTarget} onClose={() => setHistoryTarget(null)} />

      <ConfirmDialog
        open={!!toggleTarget}
        title={
          toggleTarget?.accountStatus === 'active'
            ? `Disable account for ${toggleTarget.studentName}?`
            : `Enable account for ${toggleTarget?.studentName}?`
        }
        description="Student files and separate Windows user profile remain completely preserved."
        confirmLabel={toggleTarget?.accountStatus === 'active' ? 'Disable Account' : 'Enable Account'}
        danger={toggleTarget?.accountStatus === 'active'}
        onConfirm={() => {
          if (!toggleTarget) return;
          const res = setStudentAccountStatus(
            toggleTarget.id,
            toggleTarget.accountStatus === 'active' ? 'disabled' : 'active',
          );
          showToast(res.message);
        }}
        onCancel={() => setToggleTarget(null)}
      />
    </div>
  );
}

export function StudentsPage() {
  const appMode = useLiveStore((s) => s.appMode);
  return appMode === 'live' ? <LiveStudentsView /> : <DemoStudentsView />;
}
