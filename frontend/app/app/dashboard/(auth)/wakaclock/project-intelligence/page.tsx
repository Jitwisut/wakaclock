import { Suspense } from 'react';

import { WakaclockPageHeader } from '@/components/wakaclock/page-header';
import { RequireUser } from '@/components/wakaclock/require-user';

import { MissionControl } from './mission-control';

export default function ProjectIntelligencePage() {
  return (
    <div className="flex flex-col gap-4">
      <WakaclockPageHeader title="Mission Control" />
      <RequireUser>
        <Suspense fallback={<p role="status">Loading Project Intelligence…</p>}>
          <MissionControl />
        </Suspense>
      </RequireUser>
    </div>
  );
}
