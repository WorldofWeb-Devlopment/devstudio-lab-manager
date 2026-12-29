import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  FolderUp,
  FolderDown,
  Upload,
  Download,
  Trash2,
  RefreshCw,
  CheckCircle2,
  Clock,
  WifiOff,
  AlertTriangle,
  HardDrive,
  Search,
  Send,
  X,
  Lock,
  Archive,
} from 'lucide-react';
import { liveApi, type FilesOverviewResponse } from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { Badge, Button, Card, Input, Select } from '@/components/ui/primitives';
import { FormErrorBanner } from '@/components/ui/FormFeedback';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function FileSharePage() {
  const { adminUser } = useLiveStore();
  const isSuper = adminUser?.role === 'SUPER_ADMIN';
  const perms = new Set(adminUser?.permissions ?? []);
  const canShare = isSuper || perms.has('classroom.file_share');
  const canCollect = isSuper || perms.has('classroom.collect_work');

  const [tab, setTab] = useState<'send' | 'collect'>(canShare ? 'send' : 'collect');
  const [data, setData] = useState<FilesOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Filters for collected submissions
  const [filterDate, setFilterDate] = useState('');
  const [filterClass, setFilterClass] = useState('');
  const [filterQ, setFilterQ] = useState('');

  // Upload modal
  const [showUpload, setShowUpload] = useState(false);
  const [selFile, setSelFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [targetFolder, setTargetFolder] = useState<'desktop' | 'documents'>('desktop');
  const [extractZip, setExtractZip] = useState(true);
  const [autoOpen, setAutoOpen] = useState(false);
  const [scope, setScope] = useState<'all' | 'selected'>('all');
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Collect work request modal
  const [showCollectReq, setShowCollectReq] = useState(false);
  const [reqClass, setReqClass] = useState('7A');
  const [reqPeriod, setReqPeriod] = useState('');
  const [reqInstructions, setReqInstructions] = useState('Please submit your completed lab file.');
  const [reqError, setReqError] = useState<string | null>(null);
  const [sendingReq, setSendingReq] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await liveApi.filesOverview({
        date: filterDate || undefined,
        classSection: filterClass || undefined,
        q: filterQ || undefined,
      });
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load shared files.');
    } finally {
      setLoading(false);
    }
  }, [filterDate, filterClass, filterQ]);

  useEffect(() => {
    if (!canShare && !canCollect) return;
    void load();
    const t = setInterval(() => void load(), 6000);
    return () => clearInterval(t);
  }, [canShare, canCollect, load]);

  if (!canShare && !canCollect) {
    return (
      <div className="max-w-xl mx-auto mt-16">
        <Card className="p-8 text-center space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef2f2] text-[#dc2626]">
            <Lock className="h-6 w-6" />
          </div>
          <h2 className="text-lg font-semibold">File Share Restricted</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Ask a Super Admin to grant File & Folder Share or Collect Student Work permission.
          </p>
        </Card>
      </div>
    );
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    setUploadError(null);
    if (!selFile) return setUploadError('Select an image, PDF, document, or .zip folder.');
    if (scope === 'selected' && targetIds.length === 0) return setUploadError('Select at least one student computer.');

    setUploading(true);
    setUploadProgress(0);
    try {
      const res = await liveApi.shareFileStream(selFile, {
        title: title.trim() || selFile.name,
        notes: notes.trim(),
        extractZip: selFile.name.toLowerCase().endsWith('.zip') && extractZip,
        autoOpen,
        targetFolder,
        computerIds: scope === 'selected' ? targetIds : undefined,
        onProgress: setUploadProgress,
      });
      setShowUpload(false);
      setSelFile(null);
      setTitle('');
      setNotes('');
      setTargetIds([]);
      setUploadProgress(0);
      setToast(`Shared "${selFile.name}" to ${res.queuedCount} computer(s) (${res.offlineWaitingCount} offline/waiting).`);
      await load();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleCollectRequest(e: React.FormEvent) {
    e.preventDefault();
    setReqError(null);
    if (!reqClass.trim()) return setReqError('Enter a Class / Section (e.g., 7A).');
    setSendingReq(true);
    try {
      const res = await liveApi.requestStudentWork({
        classSection: reqClass.trim().toUpperCase(),
        periodLabel: reqPeriod.trim() || undefined,
        instructions: reqInstructions.trim(),
      });
      setShowCollectReq(false);
      setToast(`Sent "Submit Work" popup request for Class ${res.classSection} to ${res.count} computer(s).`);
    } catch (err) {
      setReqError(err instanceof Error ? err.message : 'Failed to send request.');
    } finally {
      setSendingReq(false);
    }
  }

  const sharedFiles = data?.sharedFiles ?? [];
  const submissions = data?.submissions ?? [];
  const computers = data?.computers ?? [];
  const storage = data?.storage;

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight flex items-center gap-2.5">
            <FolderUp className="h-6 w-6 text-[var(--accent)]" />
            File & Folder Share
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Send images, PDFs & folders straight to student Desktops — and collect student work organized by Class, Date & Name.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {storage && (
            <div className="inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
              <HardDrive className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{formatBytes(storage.totalBytes)} used</span>
            </div>
          )}
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
          {canShare && tab === 'send' && (
            <Button variant="primary" size="sm" onClick={() => { setUploadError(null); setShowUpload(true); }}>
              <Upload className="h-4 w-4 mr-1.5" /> Send File / Folder
            </Button>
          )}
          {canCollect && tab === 'collect' && (
            <Button variant="primary" size="sm" onClick={() => { setReqError(null); setShowCollectReq(true); }}>
              <Send className="h-4 w-4 mr-1.5" /> Request Submissions
            </Button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="inline-flex rounded-[12px] border border-[var(--border)] bg-[var(--card)] p-1">
        {canShare && (
          <button
            type="button"
            onClick={() => setTab('send')}
            className={`flex items-center gap-2 rounded-[9px] px-4 py-2 text-xs font-semibold transition-all cursor-pointer ${
              tab === 'send' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FolderUp className="h-3.5 w-3.5" />
            Send to Students ({sharedFiles.length})
          </button>
        )}
        {canCollect && (
          <button
            type="button"
            onClick={() => setTab('collect')}
            className={`flex items-center gap-2 rounded-[9px] px-4 py-2 text-xs font-semibold transition-all cursor-pointer ${
              tab === 'collect' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FolderDown className="h-3.5 w-3.5" />
            Collected Student Work ({submissions.length})
          </button>
        )}
      </div>

      {toast && (
        <Card className="p-3.5 border-[#bbf7d0] bg-[#f0fdf4] text-[#166534] text-xs font-medium flex items-center justify-between">
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4" />{toast}</span>
          <button onClick={() => setToast(null)}><X className="h-3.5 w-3.5" /></button>
        </Card>
      )}
      {error && <FormErrorBanner message={error} />}

      {/* Tab 1: Teacher -> Students */}
      {tab === 'send' && (
        loading && sharedFiles.length === 0 ? (
          <Card className="p-10 text-center text-sm text-[var(--text-muted)]">Loading shared files...</Card>
        ) : sharedFiles.length === 0 ? (
          <Card className="p-12 text-center space-y-3">
            <FolderUp className="h-9 w-9 mx-auto text-[var(--text-muted)]" />
            <div className="text-sm font-semibold">No files shared yet</div>
            <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
              Upload any image, PDF, presentation, code file, or `.zip` folder (up to {storage?.maxFileSizeMb ?? 500} MB) to push it straight to student Desktops.
            </p>
            <Button variant="primary" size="sm" onClick={() => setShowUpload(true)}>
              <Upload className="h-4 w-4 mr-1.5" /> Share First File
            </Button>
          </Card>
        ) : (
          <div className="space-y-3.5">
            {sharedFiles.map((f) => (
              <Card key={f.id} className="p-4 space-y-3">
                <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold">{f.title}</h3>
                      <Badge tone="neutral">{formatBytes(f.sizeBytes)}</Badge>
                      <Badge tone="accent">{f.targetFolder === 'documents' ? 'Documents\\Lab Files' : 'Desktop\\Lab Files'}</Badge>
                      {f.extractZip && <Badge tone="violet">Auto-Extract ZIP</Badge>}
                      {f.autoOpen && <Badge tone="online">Auto-Open</Badge>}
                    </div>
                    <div className="text-xs text-[var(--text-muted)]">
                      {f.fileName} · Sent by {f.uploadedBy} · {new Date(f.createdAtIso).toLocaleString()}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-[#dc2626] hover:bg-[#fef2f2]"
                    title="Delete shared file"
                    onClick={async () => {
                      await liveApi.deleteSharedFile(f.id);
                      setToast(`Removed "${f.fileName}".`);
                      await load();
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                <div className="flex flex-wrap gap-3 text-xs font-medium">
                  <span className="flex items-center gap-1 text-[#16a34a]"><CheckCircle2 className="h-3.5 w-3.5" /> {f.counts.delivered} Delivered</span>
                  <span className="flex items-center gap-1 text-[#d97706]"><Clock className="h-3.5 w-3.5" /> {f.counts.pending} Pending</span>
                  <span className="flex items-center gap-1 text-[var(--text-muted)]"><WifiOff className="h-3.5 w-3.5" /> {f.counts.offlineWaiting} Offline / Waiting</span>
                  <span className="flex items-center gap-1 text-[#dc2626]"><AlertTriangle className="h-3.5 w-3.5" /> {f.counts.failed} Failed</span>
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {/* Tab 2: Collected Student Work */}
      {tab === 'collect' && (
        <div className="space-y-4">
          <Card className="p-3.5 flex flex-col md:flex-row md:items-center gap-3">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input value={filterQ} onChange={(e) => setFilterQ(e.target.value)} placeholder="Search student name, file, class or PC..." className="pl-9" />
            </div>
            <Select value={filterDate} onChange={(e) => setFilterDate(e.target.value)} className="w-full md:w-40">
              <option value="">All Dates</option>
              {(data?.filters.dates ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
            <Select value={filterClass} onChange={(e) => setFilterClass(e.target.value)} className="w-full md:w-36">
              <option value="">All Classes</option>
              {(data?.filters.classes ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
            {submissions.length > 0 && (
              <a
                href={liveApi.downloadSubmissionsZipUrl({ date: filterDate || undefined, classSection: filterClass || undefined })}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-[10px] bg-[var(--accent)] text-white text-xs font-semibold hover:opacity-90 shrink-0"
              >
                <Archive className="h-3.5 w-3.5" /> Download ZIP
              </a>
            )}
            {submissions.length > 0 && (
              <Button
                variant="danger"
                size="sm"
                onClick={async () => {
                  const res = await liveApi.clearSubmissions({ date: filterDate || undefined, olderThanDays: filterDate ? undefined : 0 });
                  setToast(`Cleared ${res.deletedCount} submission(s).`);
                  await load();
                }}
              >
                <Trash2 className="h-3.5 w-3.5" /> Clear
              </Button>
            )}
          </Card>

          <Card className="overflow-hidden">
            {submissions.length === 0 ? (
              <div className="p-12 text-center space-y-2">
                <FolderDown className="h-8 w-8 mx-auto text-[var(--text-muted)]" />
                <div className="text-sm font-semibold">No student submissions yet</div>
                <p className="text-xs text-[var(--text-muted)]">
                  Click <strong>Request Submissions</strong> to pop up the zero-password Submit Work dialog on student PCs — or students can click <strong>Submit Work</strong> in the tray anytime.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[var(--card-elevated)] text-[var(--text-muted)] text-[11px] uppercase border-b border-[var(--border)]">
                    <tr>
                      <th className="px-3 py-2.5 text-left">Student</th>
                      <th className="px-3 py-2.5 text-left">Class</th>
                      <th className="px-3 py-2.5 text-left">Computer</th>
                      <th className="px-3 py-2.5 text-left">File</th>
                      <th className="px-3 py-2.5 text-left">Size</th>
                      <th className="px-3 py-2.5 text-left">Submitted</th>
                      <th className="px-3 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {submissions.map((s) => (
                      <tr key={s.id} className="hover:bg-[var(--card-elevated)]/60">
                        <td className="px-3 py-2.5 font-semibold">{s.studentName}</td>
                        <td className="px-3 py-2.5"><Badge tone="accent">{s.classSection}</Badge></td>
                        <td className="px-3 py-2.5 text-[var(--text-secondary)]">{s.hostname}</td>
                        <td className="px-3 py-2.5 font-medium">{s.fileName}</td>
                        <td className="px-3 py-2.5 tabular-nums text-[var(--text-muted)]">{formatBytes(s.sizeBytes)}</td>
                        <td className="px-3 py-2.5 tabular-nums text-[var(--text-muted)]">{s.submissionDate} · {new Date(s.submittedAtIso).toLocaleTimeString()}</td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <a
                            href={liveApi.downloadSubmissionUrl(s.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[var(--accent)] hover:bg-[var(--accent-soft)] font-medium mr-1"
                          >
                            <Download className="h-3.5 w-3.5" /> Download
                          </a>
                          <button
                            type="button"
                            onClick={async () => {
                              await liveApi.deleteSubmission(s.id);
                              await load();
                            }}
                            className="inline-flex items-center p-1 rounded-lg text-[#dc2626] hover:bg-[#fef2f2] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Upload Shared File Modal */}
      <AnimatePresence>
        {showUpload && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.form onSubmit={handleUpload} initial={{ scale: 0.96 }} animate={{ scale: 1 }} exit={{ scale: 0.96 }} className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold">Send File / Image / Folder to Students</h2>
                <button type="button" onClick={() => setShowUpload(false)}><X className="h-4 w-4" /></button>
              </div>
              <div className="p-5 overflow-y-auto space-y-3.5 text-xs">
                <div className="space-y-1">
                  <label className="font-medium">Choose File or Folder (.zip) *</label>
                  <input
                    type="file"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setSelFile(f);
                      if (f && !title) setTitle(f.name);
                    }}
                    className="w-full text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-[var(--accent-soft)] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-[var(--accent)]"
                  />
                  {selFile && <div className="text-[11px] text-[var(--text-muted)]">{selFile.name} ({formatBytes(selFile.size)}) · Max {storage?.maxFileSizeMb ?? 500} MB</div>}
                </div>

                <div className="space-y-1">
                  <label className="font-medium">Display Title</label>
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g., Class 7 HTML Lab Worksheet" />
                </div>

                <div className="space-y-1">
                  <label className="font-medium">Save Location on Student PC</label>
                  <Select value={targetFolder} onChange={(e) => setTargetFolder(e.target.value as 'desktop' | 'documents')}>
                    <option value="desktop">Desktop \ Lab Files</option>
                    <option value="documents">Documents \ Lab Files</option>
                  </Select>
                </div>

                <div className="space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={extractZip} onChange={(e) => setExtractZip(e.target.checked)} className="accent-[var(--accent)]" />
                    <span>Auto-extract `.zip` folder inside Lab Files</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={autoOpen} onChange={(e) => setAutoOpen(e.target.checked)} className="accent-[var(--accent)]" />
                    <span>Auto-open image / PDF / document on student screen</span>
                  </label>
                </div>

                <div className="flex gap-2">
                  <Button type="button" size="sm" variant={scope === 'all' ? 'primary' : 'secondary'} onClick={() => setScope('all')}>
                    All Enrolled PCs ({computers.length})
                  </Button>
                  <Button type="button" size="sm" variant={scope === 'selected' ? 'primary' : 'secondary'} onClick={() => setScope('selected')}>
                    Select PCs
                  </Button>
                </div>

                {scope === 'selected' && (
                  <div className="max-h-36 overflow-y-auto border border-[var(--border)] rounded-[12px] divide-y divide-[var(--border)]">
                    {computers.map((c) => (
                      <label key={c.id} className="flex items-center justify-between px-3 py-2 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={targetIds.includes(c.id)}
                            onChange={(e) => {
                              if (e.target.checked) setTargetIds((p) => [...p, c.id]);
                              else setTargetIds((p) => p.filter((id) => id !== c.id));
                            }}
                            className="accent-[var(--accent)]"
                          />
                          <span className="font-medium">{c.hostname}</span>
                        </span>
                        <Badge tone={c.onlineStatus === 'online' ? 'online' : 'offline'}>{c.onlineStatus}</Badge>
                      </label>
                    ))}
                  </div>
                )}

                {uploading && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]"><span>Uploading over LAN…</span><span className="tabular-nums">{uploadProgress}%</span></div>
                    <div className="h-2 rounded-full bg-[var(--card-elevated)] overflow-hidden">
                      <div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${uploadProgress}%` }} />
                    </div>
                  </div>
                )}
              </div>
              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] space-y-2">
                <FormErrorBanner message={uploadError} />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={() => setShowUpload(false)}>Cancel</Button>
                  <Button type="submit" variant="primary" size="sm" disabled={uploading}>
                    {uploading ? `Sending ${uploadProgress}%…` : 'Send Now'}
                  </Button>
                </div>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Request Submissions Modal */}
      <AnimatePresence>
        {showCollectReq && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.form onSubmit={handleCollectRequest} initial={{ scale: 0.96 }} animate={{ scale: 1 }} exit={{ scale: 0.96 }} className="w-full max-w-md rounded-[20px] border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
                <h2 className="text-base font-semibold">Request Student Submissions</h2>
                <button type="button" onClick={() => setShowCollectReq(false)}><X className="h-4 w-4" /></button>
              </div>
              <div className="p-5 space-y-3 text-xs">
                <p className="text-[var(--text-secondary)]">
                  Pops up the <strong>Submit My Lab Work</strong> dialog (Name + Class, no password) on all online student PCs.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-medium">Class & Section *</label>
                    <Input value={reqClass} onChange={(e) => setReqClass(e.target.value)} placeholder="7A" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-medium">Period (Optional)</label>
                    <Input value={reqPeriod} onChange={(e) => setReqPeriod(e.target.value)} placeholder="Period 2" />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="font-medium">Message to Students</label>
                  <Input value={reqInstructions} onChange={(e) => setReqInstructions(e.target.value)} />
                </div>
                <FormErrorBanner message={reqError} />
              </div>
              <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--card-elevated)] flex justify-end gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setShowCollectReq(false)}>Cancel</Button>
                <Button type="submit" variant="primary" size="sm" disabled={sendingReq}>
                  {sendingReq ? 'Sending…' : 'Prompt All PCs'}
                </Button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
