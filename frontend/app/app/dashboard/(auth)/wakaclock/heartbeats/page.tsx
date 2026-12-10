import { RequireUser } from '@/components/wakaclock/require-user';

import { HeartbeatsWorkspace } from './components/heartbeats-workspace';

export default function HeartbeatsPage() {
  return (
    <RequireUser>
      <HeartbeatsWorkspace />
    </RequireUser>
  );
}
