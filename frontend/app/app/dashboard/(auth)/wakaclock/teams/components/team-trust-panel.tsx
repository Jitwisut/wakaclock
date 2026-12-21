'use client';
import * as React from 'react';

import { useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';

import { QueryState } from '@/components/wakaclock/query-state';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { getTeamMeasurementHealth } from '@/lib/wakaclock/team-endpoints';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import { TeamReadinessPanel } from './team-readiness-panel';
import { SetupTitle, useCinemaSetup } from './team-setup-visuals';
import styles from './team-setup.module.css';

export function TeamTrustPanel({ organizationId }: { organizationId: string }) {
  const cinema = useCinemaSetup();
  const userId = useWakaclockUserStore((s) => s.userId) ?? '';
  const query = useQuery({
    queryKey: wakaclockKeys.teamHealth(userId, organizationId),
    queryFn: () => getTeamMeasurementHealth(organizationId),
    enabled: Boolean(userId),
    refetchInterval: 30_000,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const data = query.isError || query.isFetching ? undefined : query.data;
  React.useEffect(() => {
    if (!data && !query.isError) return;
    const key = `team-trust:${userId}:${organizationId}`;
    const state = data
      ? JSON.stringify([
          data.own.capture.status,
          data.own.capture.reason,
          data.own.delivery.status,
          data.own.delivery.reason,
          data.restore.status,
          data.team.usage_admission?.status ?? 'unconfirmed',
          data.team.usage_admission?.reason ?? 'admission_details_unavailable',
        ])
      : 'unavailable';
    const previous = sessionStorage.getItem(key);
    if (previous !== null && previous !== state) {
      toast('Team data health changed. Review Trust for details.');
    }
    sessionStorage.setItem(key, state);
  }, [data, query.isError, userId, organizationId]);
  return (
    <section aria-label="Team Trust" className={cinema ? styles.trust : 'rounded-md border p-3'}>
      {cinema ? (
        <h4>
          <SetupTitle icon={ShieldCheck} title="Trust · data readiness" />
        </h4>
      ) : (
        <p className="font-medium">Trust · data readiness</p>
      )}
      <QueryState error={query.error} isLoading={query.isLoading}>
        {data && (
          <div className={cinema ? styles.health : 'mt-2 space-y-1'}>
            {cinema && <h5>Your activity</h5>}
            <p data-health={cinema ? data.own.capture.status : undefined}>
              Your capture: {data.own.capture.status} · {data.own.capture.reason}
            </p>
            <p data-health={cinema ? data.own.delivery.status : undefined}>
              Your delivery: {data.own.delivery.status} · {data.own.delivery.reason}
            </p>
            {cinema && <h5>Organization</h5>}
            <p className={cinema ? styles.privacy : undefined}>
              Team capture and delivery: withheld until group privacy checks are certified.
            </p>
            <p data-health={cinema ? data.team.integration.status : undefined}>
              GitHub sync: {data.team.integration.status} · {data.team.integration.reason}
            </p>
            <p data-health={cinema ? data.team.retention.status : undefined}>
              Retention: {data.team.retention.status} ·{' '}
              {data.team.retention.updated_at ?? 'evidence unavailable'}
            </p>
            <p
              data-health={
                cinema ? (data.team.usage_admission?.status ?? 'unconfirmed') : undefined
              }
            >
              Team usage processing: {data.team.usage_admission?.status ?? 'unconfirmed'} ·{' '}
              {data.team.usage_admission?.reason ?? 'admission_details_unavailable'}
            </p>
            <p data-health={cinema ? data.restore.status : undefined}>
              Restore protection: {data.restore.status}
            </p>
            <p className="text-muted-foreground">
              A completed scan does not confirm complete capture or provider coverage.
            </p>
            <p className="text-muted-foreground">
              An empty queue does not confirm complete capture. Checked {data.checked_at}.
            </p>
          </div>
        )}
      </QueryState>
      <TeamReadinessPanel organizationId={organizationId} />
    </section>
  );
}
