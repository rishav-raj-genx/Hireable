'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { AuthCanvas } from '@/components/auth/AuthCanvas';
import { getAuthRedirectErrorMessage } from '@/lib/auth-errors';
import { safeInternalPath } from '@/lib/auth-routing';

function AuthPageContent() {
  const searchParams = useSearchParams();
  const modeParam = searchParams.get('mode');
  const redirectTo =
    safeInternalPath(searchParams.get('redirectTo'))
    ?? safeInternalPath(searchParams.get('redirect'));
  const authError = getAuthRedirectErrorMessage(searchParams.get('error'));
  const initialMode = modeParam === 'signup' ? 'signup' : 'login';

  return (
    <AuthCanvas
      initialMode={initialMode}
      redirectTo={redirectTo}
      authError={authError}
    />
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#1a1310]" />}>
      <AuthPageContent />
    </Suspense>
  );
}
