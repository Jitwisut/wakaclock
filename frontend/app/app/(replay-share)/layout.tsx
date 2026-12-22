import '@/app/globals.css';

import type { ReactNode } from 'react';

import type { Metadata } from 'next';

export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { follow: false, index: false },
  title: 'Shared replay · AtoAxis',
};

export default function ReplayShareLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-background text-foreground antialiased">{children}</body>
    </html>
  );
}
