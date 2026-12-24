import { Suspense } from 'react';

import { AUTH_COPY, authLocale } from '@/components/auth/auth-copy';
import { AuthScreen } from '@/components/auth/auth-screen';

import type { Metadata } from 'next';

interface AccountPageProps {
  searchParams: Promise<{ lang?: string }>;
}

export async function generateMetadata({ searchParams }: AccountPageProps): Promise<Metadata> {
  const { lang } = await searchParams;
  return {
    title: AUTH_COPY[authLocale(lang)].register.metadataTitle,
    robots: { index: false, follow: false, nocache: true },
  };
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <AuthScreen mode="register" />
    </Suspense>
  );
}
