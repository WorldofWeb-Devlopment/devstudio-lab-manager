import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { X, AlertTriangle, CheckCircle2, XCircle, MinusCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { BulkActionResult, ComputerStatus, PolicyEnforcementStatus } from '@shared/index';

/* --- Button --- */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[10px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none',
  {
    variants: {
      variant: {
        primary: 'bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] shadow-sm',
        secondary:
          'bg-[var(--card-elevated)] text-[var(--text-primary)] border border-[var(--border)] hover:border-[var(--border-strong)]',
        ghost: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--card-elevated)]',
        danger: 'bg-[#ef4444]/15 text-[#ef4444] border border-[#ef4444]/30 hover:bg-[#ef4444] hover:text-white',
        success: 'bg-[#22c55e]/15 text-[#22c55e] border border-[#22c55e]/30 hover:bg-[#22c55e] hover:text-white',
        warning: 'bg-[#f59e0b]/15 text-[#f59e0b] border border-[#f59e0b]/30 hover:bg-[#f59e0b] hover:text-black',
      },
      size: {
        sm: 'h-8 px-3 text-xs',
        md: 'h-9 px-3.5 text-sm',
        lg: 'h-10 px-4 text-sm',
        icon: 'h-9 w-9 p-0',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  ),
);
Button.displayName = 'Button';

/* --- Badge --- */
const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap border',
  {
    variants: {
      tone: {
        neutral: 'bg-[var(--card-elevated)] text-[var(--text-secondary)] border-[var(--border)]',
        accent: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25',
        violet: 'bg-[#8b5cf6]/12 text-[#a78bfa] border-[#8b5cf6]/25',
        online: 'bg-[#22c55e]/12 text-[#22c55e] border-[#22c55e]/25',
        offline: 'bg-[#71717a]/15 text-[#a1a1aa] border-[#71717a]/25',
        warning: 'bg-[#f59e0b]/12 text-[#f59e0b] border-[#f59e0b]/25',
        danger: 'bg-[#ef4444]/12 text-[#ef4444] border-[#ef4444]/25',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export function Badge({
  children,
  tone,
  className,
}: {
  children: React.ReactNode;
  tone?: VariantProps<typeof badgeVariants>['tone'];
  className?: string;
}) {
  return <span className={cn(badgeVariants({ tone }), className)}>{children}</span>;
}

export function StatusDot({ status }: { status: ComputerStatus }) {
  const colorMap: Record<ComputerStatus, string> = {
    online: 'bg-[#22c55e]',
    offline: 'bg-[#71717a]',
    locked: 'bg-[#8b5cf6]',
    warning: 'bg-[#f59e0b]',
    maintenance: 'bg-[#0ea5e9]',
  };
  return <span className={cn('inline-block h-2 w-2 rounded-full shrink-0', colorMap[status])} />;
}

export function PolicyStatusBadge({ status }: { status: PolicyEnforcementStatus }) {
  const map: Record<PolicyEnforcementStatus, { tone: VariantProps<typeof badgeVariants>['tone']; label: string }> = {
    applied: { tone: 'online', label: 'Applied' },
    requested: { tone: 'accent', label: 'Requested' },
    pending: { tone: 'warning', label: 'Pending' },
    failed: { tone: 'danger', label: 'Failed' },
    unsupported: { tone: 'violet', label: 'Unsupported' },
    expired: { tone: 'offline', label: 'Expired' },
  };
  return <Badge tone={map[status].tone}>{map[status].label}</Badge>;
}

/* --- Card --- */
export function Card({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cn('lab-card p-5', className)}>{children}</div>;
}

/* --- Input & Select --- */
export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        'h-9 w-full rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none',
        props.className,
      )}
    />
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={cn(
        'h-9 rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none cursor-pointer',
        props.className,
      )}
    />
  );
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={cn(
        'w-full rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[#6366f1] focus:outline-none resize-none',
        props.className,
      )}
    />
  );
}

/* --- Page Header --- */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">{title}</h1>
        <p className="text-sm text-[var(--text-secondary)] mt-0.5">{description}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* --- Modal --- */
export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  errorBanner,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  errorBanner?: React.ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div className={cn('w-full lab-card shadow-2xl border-[var(--border-strong)] p-6 max-h-[90vh] flex flex-col', maxWidth)}>
        <div className="flex items-start justify-between gap-4 mb-4 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
            {description && <p className="text-xs text-[var(--text-secondary)] mt-1">{description}</p>}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close modal">
            <X className="h-4 w-4" />
          </Button>
        </div>
        {children && <div className="mb-4 overflow-y-auto pr-1 flex-1">{children}</div>}
        {(errorBanner || footer) && (
          <div className="pt-3 border-t border-[var(--border)] shrink-0 space-y-2.5">
            {errorBanner}
            {footer && <div className="flex items-center justify-end gap-2">{footer}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

/* --- Confirm Dialog for Disruptive Actions --- */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  danger = true,
  onConfirm,
  onCancel,
  extraNote,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  extraNote?: string;
}) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onCancel();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {extraNote && (
        <div className="flex gap-2.5 rounded-[10px] border border-[#f59e0b]/30 bg-[#f59e0b]/10 p-3 text-xs text-[var(--text-primary)]">
          <AlertTriangle className="h-4 w-4 text-[#f59e0b] shrink-0 mt-0.5" />
          <span>{extraNote}</span>
        </div>
      )}
    </Modal>
  );
}

/* --- Bulk Action Result Modal --- */
export function BulkResultModal({
  result,
  onClose,
}: {
  result: BulkActionResult | null;
  onClose: () => void;
}) {
  if (!result) return null;
  const ok = result.results.filter((r) => r.status === 'success').length;
  const fail = result.results.filter((r) => r.status === 'failed').length;
  const skip = result.results.filter((r) => r.status === 'skipped').length;

  return (
    <Modal
      open={!!result}
      onClose={onClose}
      title={result.actionTitle}
      description={`${ok} succeeded · ${fail} failed · ${skip} skipped${result.isSimulated ? ' · Simulated in DEMO MODE' : ''}`}
      maxWidth="max-w-xl"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="max-h-72 overflow-y-auto rounded-[10px] border border-[var(--border)] divide-y divide-[var(--border)]">
        {result.results.map((r) => (
          <div key={r.computerId} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
            <div className="flex items-center gap-2 font-medium text-[var(--text-primary)] tabular-nums">
              {r.status === 'success' && <CheckCircle2 className="h-3.5 w-3.5 text-[#22c55e]" />}
              {r.status === 'failed' && <XCircle className="h-3.5 w-3.5 text-[#ef4444]" />}
              {r.status === 'skipped' && <MinusCircle className="h-3.5 w-3.5 text-[#71717a]" />}
              {r.hostname}
            </div>
            <span className="text-[var(--text-secondary)] text-right">{r.message}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/* --- Toggle Switch --- */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
        checked ? 'bg-[var(--accent)] border-[var(--accent)]' : 'bg-[var(--card-elevated)] border-[var(--border-strong)]',
      )}
    >
      <span
        className={cn(
          'inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform',
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]',
        )}
      />
    </button>
  );
}
