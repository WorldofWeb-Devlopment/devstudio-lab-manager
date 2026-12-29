import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Layers,
  Lock,
  Monitor,
  Package,
  Plus,
  Server,
  ShieldCheck,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { apiUrl } from '@/lib/liveApi';
import { useLiveStore } from '@/store/useLiveStore';
import { formatRelativeTime } from '@/lib/utils';
import { FieldError, FormErrorBanner, invalidFieldClass } from '@/components/ui/FormFeedback';
import { Badge, Button, Input, Modal, Select } from '@/components/ui/primitives';

const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/;

const DEFAULT_GROUPS = ['Row A · Front', 'Row B · Center', 'Row C · Rear', 'Row D · Pod', 'Enrolled Lab', 'Unassigned'];

export function AddComputerModal({
  open,
  onClose,
  initialTab = 'manual',
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  initialTab?: 'manual' | 'enroll' | 'bulk';
  onNotify?: (message: string, kind?: 'success' | 'error') => void;
}) {
  const {
    serverStatus,
    health,
    overview,
    installer,
    codes,
    batches,
    setupExeAvailable,
    requests,
    registerManualComputer,
    createEnrollmentCode,
    revokeEnrollmentCode,
    createEnrollmentBatch,
    cancelEnrollmentBatch,
    downloadBatchPackage,
    approveRequest,
    rejectRequest,
    adminUser,
    hasPermission,
  } = useLiveStore();

  const isSuper = adminUser?.role === 'SUPER_ADMIN';
  const canAdd = isSuper || hasPermission('computers.add');
  const canBulk = isSuper || hasPermission('computers.bulk_enroll');

  const [tab, setTab] = useState<'manual' | 'enroll' | 'bulk'>(initialTab);
  // Manual registration
  const [hostname, setHostname] = useState('');
  const [ipAddress, setIpAddress] = useState('');
  const [groupId, setGroupId] = useState(DEFAULT_GROUPS[0]);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState('');
  const [manualFields, setManualFields] = useState<Record<string, string>>({});

  // Windows Client Enrollment (single-device)
  const [codeLabel, setCodeLabel] = useState('Student PC Pilot');
  const [ttlMinutes, setTtlMinutes] = useState(60);
  const [oneTimeCode, setOneTimeCode] = useState('');
  const [enrollBusy, setEnrollBusy] = useState(false);
  const [enrollError, setEnrollError] = useState('');
  const [enrollFields, setEnrollFields] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Bulk Enrollment (36 PCs default, 2h expiration default)
  const [batchName, setBatchName] = useState('School Lab Batch — 36 PCs');
  const [maxComputers, setMaxComputers] = useState(36);
  const [batchTtlMinutes, setBatchTtlMinutes] = useState(120);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState('');
  const [batchFields, setBatchFields] = useState<Record<string, string>>({});
  const [latestBatchId, setLatestBatchId] = useState<string | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open && !wasOpen) {
      const allowedInitial =
        initialTab === 'bulk' && canBulk
          ? 'bulk'
          : initialTab === 'enroll' && canAdd
            ? 'enroll'
            : canAdd
              ? 'manual'
              : 'bulk';
      setTab(allowedInitial);
      setManualError('');
      setManualFields({});
      setEnrollError('');
      setEnrollFields({});
      setBatchError('');
      setBatchFields({});
      setLatestBatchId(null);
    } else if (!open && wasOpen) {
      setOneTimeCode('');
      setLatestBatchId(null);
    }
  }, [open, initialTab]);

  const serverUrl = overview?.server?.serverUrl ?? health?.serverUrl ?? '';
  const certPin = overview?.server?.certFingerprintSha256 ?? health?.certFingerprintSha256 ?? '';
  const tlsEnabled = overview?.server?.tlsEnabled ?? health?.tlsEnabled ?? false;
  const pendingRequests = requests.filter((r) => r.status === 'pending');

  const copyText = (value: string, key: string) => {
    if (!value) return;
    navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000);
  };

  const handleManualSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setManualError('');
    const errs: Record<string, string> = {};
    if (!hostname.trim()) errs.hostname = 'Computer name is required.';
    else if (!HOST_RE.test(hostname.trim())) errs.hostname = 'Use letters, numbers, ., _, or - (no spaces).';
    if (!ipAddress.trim()) errs.ipAddress = 'IPv4 address is required.';
    else if (!IPV4_RE.test(ipAddress.trim())) errs.ipAddress = 'Enter a valid IPv4 address (e.g., 192.168.0.101).';
    if (Object.keys(errs).length > 0) {
      setManualFields(errs);
      setManualError('Please fix the highlighted fields above before registering.');
      return;
    }

    setManualFields({});
    setManualBusy(true);
    try {
      const pc = await registerManualComputer({ hostname: hostname.trim(), ipAddress: ipAddress.trim(), groupId });
      setHostname('');
      setIpAddress('');
      onNotify?.(`Manually registered ${pc.hostname} (${pc.ipAddress}).`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration failed.';
      setManualError(msg);
      if (/ip/i.test(msg)) setManualFields({ ipAddress: msg });
      else if (/computer|hostname|already/i.test(msg)) setManualFields({ hostname: msg });
    } finally {
      setManualBusy(false);
    }
  };

  const handleGenerateCode = async () => {
    setEnrollError('');
    if (!codeLabel.trim()) {
      setEnrollFields({ label: 'Label is required.' });
      setEnrollError('Enter a label for the single-use enrollment code.');
      return;
    }
    setEnrollFields({});
    setEnrollBusy(true);
    try {
      const res = await createEnrollmentCode({ label: codeLabel.trim(), ttlMinutes });
      setOneTimeCode(res.oneTimeCode);
      onNotify?.(`Generated single-use enrollment code (${res.code.codePreview}).`);
    } catch (err) {
      setEnrollError(err instanceof Error ? err.message : 'Failed to generate enrollment code.');
    } finally {
      setEnrollBusy(false);
    }
  };

  const handleGenerateBatch = async () => {
    setBatchError('');
    const errs: Record<string, string> = {};
    if (!batchName.trim()) errs.batchName = 'Batch name is required.';
    if (!Number.isFinite(maxComputers) || maxComputers < 1 || maxComputers > 200) {
      errs.maxComputers = 'Enter a value between 1 and 200.';
    }
    if (Object.keys(errs).length > 0) {
      setBatchFields(errs);
      setBatchError('Please fix the highlighted bulk enrollment fields above.');
      return;
    }
    setBatchFields({});
    setBatchBusy(true);
    try {
      const b = await createEnrollmentBatch({
        label: batchName.trim(),
        maxComputers,
        ttlMinutes: batchTtlMinutes,
      });
      setLatestBatchId(b.id);
      onNotify?.(`Created bulk batch "${b.label}" (max ${b.maxComputers} PCs).`, 'success');
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : 'Failed to create batch.');
    } finally {
      setBatchBusy(false);
    }
  };

  const activeError = tab === 'manual' ? manualError : tab === 'enroll' ? enrollError : batchError;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Computer"
      description="Register a computer manually or enroll an authorized Windows 11 workstation over encrypted LAN."
      maxWidth="max-w-2xl"
      errorBanner={<FormErrorBanner message={activeError} />}
      footer={
        tab === 'manual' ? (
          <>
            <Button variant="secondary" disabled={manualBusy} onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={manualBusy} onClick={() => void handleManualSubmit()}>
              <Plus className="h-3.5 w-3.5" /> {manualBusy ? 'Saving...' : 'Register Computer'}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        )
      }
    >
      <div className="space-y-4 text-xs">
        {/* Apple-style segmented switcher (shows ONLY authorized tabs) */}
        <div
          className={`grid rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-1 gap-1 ${
            canAdd && canBulk ? 'grid-cols-3' : canAdd ? 'grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {canAdd && (
            <>
              <button
                type="button"
                onClick={() => setTab('manual')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-[9px] px-2.5 py-2 text-xs font-medium transition-all cursor-pointer ${
                  tab === 'manual'
                    ? 'bg-[var(--card)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                Manual
              </button>
              <button
                type="button"
                onClick={() => setTab('enroll')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-[9px] px-2.5 py-2 text-xs font-medium transition-all cursor-pointer ${
                  tab === 'enroll'
                    ? 'bg-[var(--card)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Single Client
                {pendingRequests.length > 0 && (
                  <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[10px] font-semibold text-white">
                    {pendingRequests.length}
                  </span>
                )}
              </button>
            </>
          )}
          {canBulk && (
            <button
              type="button"
              onClick={() => setTab('bulk')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-[9px] px-2.5 py-2 text-xs font-medium transition-all cursor-pointer ${
                tab === 'bulk'
                  ? 'bg-[var(--card)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Bulk Enrollment
            </button>
          )}
        </div>

        {/* Option 1: Manual Computer Registration */}
        {tab === 'manual' && (
          <form onSubmit={handleManualSubmit} className="space-y-3.5 rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-4" noValidate>
            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Computer Name *</label>
              <Input
                value={hostname}
                onChange={(e) => {
                  setHostname(e.target.value);
                  if (manualFields.hostname) setManualFields((f) => ({ ...f, hostname: '' }));
                }}
                placeholder="e.g., PC-01"
                aria-invalid={Boolean(manualFields.hostname)}
                className={invalidFieldClass(Boolean(manualFields.hostname))}
              />
              <FieldError message={manualFields.hostname} />
            </div>

            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">IP Address (IPv4) *</label>
              <Input
                value={ipAddress}
                onChange={(e) => {
                  setIpAddress(e.target.value);
                  if (manualFields.ipAddress) setManualFields((f) => ({ ...f, ipAddress: '' }));
                }}
                placeholder="e.g., 192.168.0.101"
                aria-invalid={Boolean(manualFields.ipAddress)}
                className={invalidFieldClass(Boolean(manualFields.ipAddress))}
              />
              <FieldError message={manualFields.ipAddress} />
            </div>

            <div>
              <label className="block mb-1 font-medium text-[var(--text-secondary)]">Assigned Group *</label>
              <Select className="w-full" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                {DEFAULT_GROUPS.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </Select>
            </div>

            <div className="pt-2 border-t border-[var(--border)] text-[11px] text-[var(--text-muted)]">
              Manual entries stay Offline until a Windows client enrolls with matching hostname.
            </div>
          </form>
        )}

        {/* Option 2: Windows Client Enrollment */}
        {tab === 'enroll' && (
          <div className="space-y-4">
            {/* Actual LAN Server Address & Status */}
            <div className="rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold flex items-center gap-1.5">
                  <Server className="h-4 w-4 text-[var(--accent)]" /> Admin Server (LAN)
                </div>
                <Badge tone={serverStatus === 'connected' ? 'online' : 'danger'}>
                  {serverStatus === 'connected' ? (
                    <><Wifi className="h-3 w-3" /> Connected {tlsEnabled ? '· HTTPS' : '· HTTP'}</>
                  ) : (
                    <><WifiOff className="h-3 w-3" /> Unreachable</>
                  )}
                </Badge>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={serverUrl || 'Start backend server to detect LAN address'}
                    className="font-mono text-[11px]"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!serverUrl}
                    onClick={() => copyText(serverUrl, 'url')}
                  >
                    {copiedKey === 'url' ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedKey === 'url' ? 'Copied' : 'Copy'}
                  </Button>
                </div>

                {certPin && (
                  <div className="flex items-center gap-2">
                    <Input
                      readOnly
                      value={certPin}
                      className="font-mono text-[10px]"
                      aria-label="Server Certificate SHA-256 Fingerprint"
                    />
                    <Button size="sm" variant="secondary" onClick={() => copyText(certPin, 'pin')}>
                      {copiedKey === 'pin' ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedKey === 'pin' ? 'Copied' : 'Pin'}
                    </Button>
                  </div>
                )}
              </div>

              {/* Client Executable Download (ONLY enabled when a real working exe exists) */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {installer.available ? (
                    <span>
                      <strong className="text-[var(--text-primary)]">{installer.fileName}</strong> ready ·{' '}
                      <span className="tabular-nums">{(installer.sizeBytes / 1024).toFixed(1)} KB</span>
                      {installer.sha256 && (
                        <span className="block font-mono text-[10px] text-[var(--text-muted)]">
                          SHA-256: {installer.sha256.slice(0, 24)}…
                        </span>
                      )}
                    </span>
                  ) : (
                    <span>
                      <strong>SMBM-Lab-Client.exe</strong> is not built on this server yet. Run{' '}
                      <span className="font-mono">windows-client/build-client.ps1</span>.
                    </span>
                  )}
                </div>
                {installer.available ? (
                  <a
                    href={apiUrl('/api/client-installer/download')}
                    download="SMBM-Lab-Client.exe"
                    className="inline-flex h-8 items-center gap-1.5 rounded-[10px] bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] shadow-sm"
                  >
                    <Download className="h-3.5 w-3.5" /> Download Client
                  </a>
                ) : (
                  <Button size="sm" variant="secondary" disabled>
                    <Download className="h-3.5 w-3.5" /> Unavailable
                  </Button>
                )}
              </div>
            </div>

            {/* Unique, Expiring, Single-Use Enrollment Code Generator */}
            <div className="rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="font-semibold flex items-center gap-1.5">
                  <KeyRound className="h-4 w-4 text-[var(--accent)]" /> Single-Use Enrollment Code
                </div>
                <Badge tone="neutral">Expires &amp; Single-Use</Badge>
              </div>

              <div className="flex flex-wrap gap-2">
                <div className="flex-1 min-w-[180px]">
                  <Input
                    value={codeLabel}
                    onChange={(e) => {
                      setCodeLabel(e.target.value);
                      if (enrollFields.label) setEnrollFields({});
                    }}
                    placeholder="Label (e.g., Pilot PC-01)"
                    aria-invalid={Boolean(enrollFields.label)}
                    className={invalidFieldClass(Boolean(enrollFields.label))}
                  />
                  <FieldError message={enrollFields.label} />
                </div>
                <Select value={ttlMinutes} onChange={(e) => setTtlMinutes(Number(e.target.value))}>
                  <option value={15}>15 min</option>
                  <option value={60}>1 hour</option>
                  <option value={240}>4 hours</option>
                  <option value={1440}>24 hours</option>
                </Select>
                <Button size="sm" variant="primary" disabled={enrollBusy || serverStatus !== 'connected'} onClick={() => void handleGenerateCode()}>
                  <Plus className="h-3.5 w-3.5" /> Generate Code
                </Button>
              </div>

              {oneTimeCode && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#16a34a]/30 bg-[#16a34a]/10 px-3 py-2.5">
                  <div>
                    <div className="text-[10px] text-[#15803d] dark:text-[#30d158] font-medium">
                      Shown once — enter this code in SMBM-Lab-Client.exe
                    </div>
                    <div className="font-mono text-sm font-bold tracking-wider text-[#15803d] dark:text-[#30d158]">
                      {oneTimeCode}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => copyText(oneTimeCode, 'code')}>
                    {copiedKey === 'code' ? <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedKey === 'code' ? 'Copied' : 'Copy Code'}
                  </Button>
                </div>
              )}

              {codes.length > 0 && (
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {codes.slice(0, 6).map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="font-medium">{c.label}</span>{' '}
                        <span className="font-mono text-[var(--text-muted)]">{c.codePreview}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Badge
                          tone={
                            c.status === 'active'
                              ? 'online'
                              : c.status === 'used'
                                ? 'neutral'
                                : 'danger'
                          }
                        >
                          {c.status}
                        </Badge>
                        {c.status === 'active' && (
                          <Button size="sm" variant="ghost" onClick={() => revokeEnrollmentCode(c.id)}>
                            Revoke
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Incoming Pending Approval Requests */}
            <div className="space-y-2">
              <div className="font-semibold flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-[var(--accent)]" />
                Incoming Approval Queue ({pendingRequests.length})
              </div>
              {pendingRequests.length === 0 ? (
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-4 text-center text-[var(--text-muted)]">
                  No incoming client requests yet. Run <span className="font-mono">SMBM-Lab-Client.exe</span> on an authorized PC with the server URL, cert pin, and a single-use code above.
                </div>
              ) : (
                <div className="space-y-2">
                  {pendingRequests.map((req) => (
                    <div
                      key={req.id}
                      className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-3 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="font-semibold">{req.hostname} <span className="font-normal text-[var(--text-muted)]">· {req.ipAddress}</span></div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {req.windowsVersion} · Requested {formatRelativeTime(req.requestedAtIso)}
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        <Button size="sm" variant="success" onClick={() => approveRequest(req.id).then(() => onNotify?.(`Approved ${req.hostname}.`))}>
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => rejectRequest(req.id).then(() => onNotify?.(`Rejected ${req.hostname}.`))}>
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Option 3: Bulk Enrollment (36 PCs preconfigured deployment package) */}
        {tab === 'bulk' && (
          <div className="space-y-4">
            <div className="rounded-[14px] border border-[var(--border)] bg-[var(--bg)] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold flex items-center gap-1.5">
                  <Package className="h-4 w-4 text-[var(--accent)]" /> Create Bulk Deployment Package
                </div>
                <Badge tone={setupExeAvailable ? 'online' : 'warning'}>
                  {setupExeAvailable ? 'Installer Ready' : 'Build Setup First'}
                </Badge>
              </div>

              <div>
                <label className="block mb-1 font-medium text-[var(--text-secondary)]">Batch Name *</label>
                <Input
                  value={batchName}
                  onChange={(e) => {
                    setBatchName(e.target.value);
                    if (batchFields.batchName) setBatchFields((f) => ({ ...f, batchName: '' }));
                  }}
                  placeholder="School Lab Batch — 36 PCs"
                  aria-invalid={Boolean(batchFields.batchName)}
                  className={invalidFieldClass(Boolean(batchFields.batchName))}
                />
                <FieldError message={batchFields.batchName} />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 font-medium text-[var(--text-secondary)]">Maximum Computers *</label>
                  <Input
                    type="number"
                    min={1}
                    max={200}
                    value={maxComputers}
                    onChange={(e) => {
                      setMaxComputers(Number(e.target.value));
                      if (batchFields.maxComputers) setBatchFields((f) => ({ ...f, maxComputers: '' }));
                    }}
                    aria-invalid={Boolean(batchFields.maxComputers)}
                    className={invalidFieldClass(Boolean(batchFields.maxComputers))}
                  />
                  <FieldError message={batchFields.maxComputers} />
                </div>
                <div>
                  <label className="block mb-1 font-medium text-[var(--text-secondary)]">Expiration</label>
                  <Select
                    className="w-full"
                    value={batchTtlMinutes}
                    onChange={(e) => setBatchTtlMinutes(Number(e.target.value))}
                  >
                    <option value={30}>30 minutes</option>
                    <option value={60}>1 hour</option>
                    <option value={120}>2 hours</option>
                    <option value={240}>4 hours</option>
                    <option value={480}>8 hours</option>
                    <option value={1440}>24 hours</option>
                  </Select>
                </div>
              </div>

              <div className="space-y-2 pt-1">
                <div>
                  <label className="block mb-1 text-[10px] font-medium text-[var(--text-muted)]">Server URL (Automatically Detected)</label>
                  <Input readOnly value={serverUrl || 'Unavailable'} className="font-mono text-[11px]" />
                </div>
                <div>
                  <label className="block mb-1 text-[10px] font-medium text-[var(--text-muted)]">Certificate SHA-256 Pin (Automatically Detected)</label>
                  <Input readOnly value={certPin || 'Unavailable'} className="font-mono text-[10px]" />
                </div>
              </div>

              <div className="text-[11px] text-[var(--text-secondary)] rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 py-2">
                Generates a ZIP with <span className="font-mono">SMBM-Lab-Setup.exe</span> + <span className="font-mono">deployment-config.json</span>. Student PCs run a 3-step wizard (<strong>Welcome → Install → Finish</strong>) with zero manual IP/pin entry. Every computer still requires administrator approval.
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                {latestBatchId && (
                  <Button
                    size="sm"
                    variant="success"
                    onClick={() => {
                      void downloadBatchPackage(latestBatchId)
                        .then(() => onNotify?.('Downloaded bulk deployment package ZIP.', 'success'))
                        .catch((err) => setBatchError(err instanceof Error ? err.message : 'Download failed.'));
                    }}
                  >
                    <Download className="h-3.5 w-3.5" /> Download Package (.zip)
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="primary"
                  disabled={batchBusy || serverStatus !== 'connected'}
                  onClick={() => void handleGenerateBatch()}
                >
                  <Package className="h-3.5 w-3.5" /> {batchBusy ? 'Generating...' : 'Generate Deployment Package'}
                </Button>
              </div>
            </div>

            {/* Active / Historical Batches */}
            <div className="space-y-2">
              <div className="font-semibold">Enrollment Batches ({batches.length})</div>
              {batches.length === 0 ? (
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-4 text-center text-[var(--text-muted)]">
                  No bulk enrollment batches created yet.
                </div>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {batches.map((b) => (
                    <div
                      key={b.id}
                      className="rounded-[12px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold truncate">{b.label}</div>
                        <div className="text-[10px] text-[var(--text-muted)] font-mono">
                          {b.usedCount}/{b.maxComputers} used · {b.tokenPreview} · Expires {formatRelativeTime(b.expiresAtIso)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Badge
                          tone={
                            b.status === 'active'
                              ? 'online'
                              : b.status === 'exhausted'
                                ? 'accent'
                                : 'danger'
                          }
                        >
                          {b.status}
                        </Badge>
                        {b.packageAvailable && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              void downloadBatchPackage(b.id)
                                .then(() => onNotify?.(`Downloaded package for "${b.label}".`, 'success'))
                                .catch((err) => onNotify?.(err instanceof Error ? err.message : 'Download failed.', 'error'));
                            }}
                          >
                            <Download className="h-3 w-3" /> ZIP
                          </Button>
                        )}
                        {b.status === 'active' && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => {
                              void cancelEnrollmentBatch(b.id)
                                .then(() => onNotify?.(`Cancelled batch "${b.label}".`, 'success'))
                                .catch((err) => onNotify?.(err instanceof Error ? err.message : 'Cancel failed.', 'error'));
                            }}
                          >
                            Cancel
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
