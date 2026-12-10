import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { RequireUser } from '@/components/wakaclock/require-user';

import { HeartbeatsWorkspace } from '../../../heartbeats/components/heartbeats-workspace';

export default async function ProjectHeartbeatsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  return (
    <RequireUser>
      <div className="flex flex-col gap-4">
        <Button asChild className="w-fit" size="sm" variant="ghost">
          <Link href={`/dashboard/wakaclock/projects/${encodeURIComponent(projectId)}`}>
            ← Project analytics
          </Link>
        </Button>
        <HeartbeatsWorkspace key={projectId} projectId={projectId} />
      </div>
    </RequireUser>
  );
}
