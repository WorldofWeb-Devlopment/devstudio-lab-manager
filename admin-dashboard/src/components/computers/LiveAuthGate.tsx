import React from 'react';
import { Lock } from 'lucide-react';
import { Card } from '@/components/ui/primitives';

/**
 * Fallback inline card for unauthenticated state (primary full-screen login
 * is rendered directly by AppShell -> LoginPage).
 */
export function LiveAuthGate() {
  return (
    <Card className="max-w-md mx-auto p-6 text-center space-y-2">
      <Lock className="h-6 w-6 mx-auto text-[var(--accent)]" />
      <h2 className="text-sm font-semibold">Authentication Required</h2>
      <p className="text-xs text-[var(--text-secondary)]">
        Sign in using your administrator account to access Live Mode.
      </p>
    </Card>
  );
}
