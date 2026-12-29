import React from 'react';
import { cn } from '@/lib/utils';

/**
 * Clean vector crest emblem for DNU SMBM National Public School.
 * Self-contained inline SVG (zero external network fetches, offline-safe).
 */
export function SchoolLogo({ size = 56, className }: { size?: number; className?: string }) {
  return (
    <img
      src="/school-logo.png"
      alt="DNU S.M.B.M.N.P. National Public School Logo"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={cn(
        'inline-block rounded-full object-contain shrink-0 drop-shadow-[0_4px_12px_rgba(15,23,42,0.16)] bg-white',
        className,
      )}
    />
  );
}
