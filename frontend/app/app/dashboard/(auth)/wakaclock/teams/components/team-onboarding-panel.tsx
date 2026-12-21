'use client';
import { useIsMutating, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, ListChecks } from 'lucide-react';

import { QueryState } from '@/components/wakaclock/query-state';
import { getGithubConnection } from '@/lib/wakaclock/github-endpoints';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { getTeamConsent, getTeamMeasurementHealth } from '@/lib/wakaclock/team-endpoints';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import { teamSection, type TeamSectionId } from './team-sections';
import { SetupTitle, useCinemaSetup } from './team-setup-visuals';
import styles from './team-setup.module.css';

function Shortcut({
  onNavigate,
  section,
}: {
  onNavigate?: (section: TeamSectionId) => void;
  section: TeamSectionId;
}) {
  if (!onNavigate) return null;
  return (
    <button onClick={() => onNavigate(section)} type="button">
      {teamSection(section).label} <ArrowUpRight aria-hidden size={15} />
    </button>
  );
}

function SetupSteps({
  consent,
  health,
  github,
  onNavigate,
}: {
  consent: Awaited<ReturnType<typeof getTeamConsent>>;
  github: Awaited<ReturnType<typeof getGithubConnection>>;
  health: Awaited<ReturnType<typeof getTeamMeasurementHealth>>;
  onNavigate?: (section: TeamSectionId) => void;
}) {
  return (
    <ol className={styles.steps}>
      <li>
        <strong>Your sharing</strong>
        <p>
          Aggregate: {consent.share_aggregate ? 'opt-in active' : 'private by choice'}. Individual
          details: {consent.share_individual ? 'opt-in active' : 'private'}.
        </p>
        <p>Review the sharing preview before opting in.</p>
        <Shortcut onNavigate={onNavigate} section="people" />
      </li>
      <li>
        <strong>Client evidence</strong>
        <p>
          Client status: capture {health.own.capture.status}; delivery {health.own.delivery.status}
        </p>
        <p>An empty queue does not verify complete capture.</p>
      </li>
      <li>
        <strong>GitHub identity</strong>
        <p>
          {github.identity ? 'Account connected.' : 'Connect your GitHub account.'}{' '}
          {github.can_manage
            ? 'Select only approved repositories.'
            : 'Ask an administrator to configure selected repositories.'}
        </p>
        <Shortcut onNavigate={onNavigate} section="integrations" />
      </li>
      <li>
        <strong>Repository sync</strong>
        <p>Sync: {github.health.status}</p>
        <p>When evidence is available, review unresolved sessions and confirm links you own.</p>
      </li>
      <li>
        <strong>Weekly reports</strong>
        <p>
          Choose a completed week. Small groups or unsafe views are withheld. Missing data is not
          zero. Copilot uses UTC separately.
        </p>
        <Shortcut onNavigate={onNavigate} section="insights" />
      </li>
      <li>
        <strong>Trust</strong>
        <p>Restore protection: {health.restore.status}</p>
        <p>
          Review missing permissions, stale evidence or pending delivery in Trust and Integrations.
        </p>
      </li>
    </ol>
  );
}

export function TeamOnboardingPanel({
  organizationId,
  onNavigate,
}: {
  onNavigate?: (section: TeamSectionId) => void;
  organizationId: string;
}) {
  const cinema = useCinemaSetup();
  const user = useWakaclockUserStore((s) => s.userId) ?? '';
  const sharing = useIsMutating({ mutationKey: ['team-sharing', user, organizationId] });
  const consent = useQuery({
    queryKey: wakaclockKeys.teamConsent(user, organizationId),
    queryFn: () => getTeamConsent(organizationId),
    enabled: Boolean(user),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30_000,
    retry: false,
  });
  const health = useQuery({
    queryKey: wakaclockKeys.teamHealth(user, organizationId),
    queryFn: () => getTeamMeasurementHealth(organizationId),
    enabled: Boolean(user),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30_000,
    retry: false,
  });
  const github = useQuery({
    queryKey: wakaclockKeys.teamGithub(user, organizationId),
    queryFn: () => getGithubConnection(organizationId),
    enabled: Boolean(user),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30_000,
    retry: false,
  });
  const available =
    !sharing &&
    !consent.isError &&
    !consent.isFetching &&
    !health.isError &&
    !health.isFetching &&
    !github.isError &&
    !github.isFetching;
  return (
    <section
      aria-label="Team onboarding"
      className={cinema ? styles.setup : 'space-y-2 rounded border p-3'}
    >
      {cinema ? (
        <>
          <h4>
            <SetupTitle icon={ListChecks} title="Set up your Team data" />
          </h4>
          <p>
            Invite members in People, then install the approved internal client. Each member
            controls their own sharing.
          </p>
        </>
      ) : (
        <>
          <h4>Set up your Team data</h4>
          <p>
            Create teams and invite members below, then install the approved internal client
            package. Each member controls their own sharing.
          </p>
        </>
      )}
      <QueryState
        error={consent.error ?? health.error ?? github.error}
        isLoading={consent.isLoading || health.isLoading || github.isLoading}
      >
        {available &&
          consent.data &&
          health.data &&
          github.data &&
          (cinema ? (
            <SetupSteps
              consent={consent.data}
              github={github.data}
              health={health.data}
              onNavigate={onNavigate}
            />
          ) : (
            <ol className="list-inside list-decimal space-y-1">
              <li>
                Your sharing:{' '}
                {consent.data.share_aggregate ? 'aggregate opt-in active' : 'private by choice'}.
                Individual details: {consent.data.share_individual ? 'opt-in active' : 'private'}.
                Review the sharing preview before opting in.
              </li>
              <li>
                Client evidence: capture {health.data.own.capture.status}; delivery{' '}
                {health.data.own.delivery.status}. An empty queue does not verify complete capture.
              </li>
              <li>
                GitHub identity:{' '}
                {github.data.identity ? 'connected' : 'connect your account in GitHub below'}.{' '}
                {github.data.can_manage
                  ? 'Select only approved repositories in GitHub settings below.'
                  : 'Ask an administrator to configure selected repositories.'}
              </li>
              <li>
                Sync: {github.data.health.status}. When repository evidence is available, review
                unresolved sessions and confirm links you own.
              </li>
              <li>
                Reports: choose a completed week below. Small groups or unsafe views are withheld;
                no data is not zero. Copilot uses UTC separately.
              </li>
              <li>
                Trust: restore protection {health.data.restore.status}. Resolve missing permissions,
                stale evidence or pending delivery in Trust and GitHub settings.
              </li>
            </ol>
          ))}
      </QueryState>
    </section>
  );
}
