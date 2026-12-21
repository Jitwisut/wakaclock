import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import {
  MyOrganizationInvites,
  OrganizationInvitesPanel,
} from '@/app/dashboard/(auth)/wakaclock/teams/components/organization-invites';
import { TeamOnboardingPanel } from '@/app/dashboard/(auth)/wakaclock/teams/components/team-onboarding-panel';
import { TeamOrganizationRecoveryPanel } from '@/app/dashboard/(auth)/wakaclock/teams/components/team-organization-recovery-panel';

const api = vi.hoisted(() => ({
  consent: vi.fn(),
  health: vi.fn(),
  github: vi.fn(),
  inspect: vi.fn(),
  confirm: vi.fn(),
  mine: vi.fn(),
  list: vi.fn(),
}));
vi.mock('@/lib/wakaclock/team-organization-endpoints', () => ({
  inspectOrganizationBirth: api.inspect,
  confirmOrganizationBirth: api.confirm,
}));
vi.mock('@/lib/wakaclock/endpoints-v2', () => ({
  listMyOrganizationInvites: api.mine,
  acceptOrganizationInvite: vi.fn(),
  declineOrganizationInvite: vi.fn(),
  listOrganizationInvites: api.list,
}));
vi.mock('@/lib/wakaclock/user-store', () => ({
  useWakaclockUserStore: (select: (s: { userId: string }) => unknown) => select({ userId: 'test' }),
}));

it('keeps the incoming count separate from pending invites and labels each field', async () => {
  api.mine.mockResolvedValue([
    { id: '1', organization_name: 'North', role: 'admin' },
    { id: '2', organization_name: 'West', role: 'member' },
  ]);
  api.list.mockResolvedValue([]);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MyOrganizationInvites />
      <OrganizationInvitesPanel organizationId="org" />
    </QueryClientProvider>
  );
  expect(await screen.findByText('Invitations')).toHaveTextContent('2');
  expect(screen.getByRole('button', { name: 'Accept the invite to North' })).toBeEnabled();
  expect(await screen.findByText('Organization role')).toBeVisible();
  expect(screen.getByText('Seat type')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send invite' })).toBeDisabled();
});

it('opens recovery only on request and clears consent when closed', async () => {
  api.inspect.mockResolvedValue({
    disposition: 'confirmation_required',
    can_confirm: true,
    observation: 'test',
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TeamOrganizationRecoveryPanel organizationId="org" userId="owner" sessionToken="mock" />
    </QueryClientProvider>
  );
  const toggle = screen.getByRole('button', { name: /Verify organization/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(api.inspect).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByRole('checkbox'));
  expect(screen.getByText('Confirm existing creation')).toBeEnabled();
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(await screen.findByRole('checkbox')).not.toBeChecked();
  expect(api.confirm).not.toHaveBeenCalled();
});

vi.mock('@/lib/wakaclock/team-endpoints', () => ({
  getTeamConsent: api.consent,
  getTeamMeasurementHealth: api.health,
}));
vi.mock('@/lib/wakaclock/github-endpoints', () => ({ getGithubConnection: api.github }));

it('keeps private choices and limits onboarding shortcuts to navigation', async () => {
  api.consent.mockResolvedValue({ share_aggregate: false, share_individual: false });
  api.health.mockResolvedValue({
    own: { capture: { status: 'unconfirmed' }, delivery: { status: 'observed' } },
    restore: { status: 'pending' },
  });
  api.github.mockResolvedValue({
    identity: null,
    can_manage: false,
    health: { status: 'pending' },
  });
  const navigate = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TeamOnboardingPanel organizationId="org" onNavigate={navigate} />
    </QueryClientProvider>
  );
  expect(await screen.findAllByRole('listitem')).toHaveLength(6);
  expect(screen.getByText(/private by choice/)).toBeVisible();
  expect(screen.getByText(/Ask an administrator/)).toBeVisible();
  expect(screen.getByText(/Missing data is not zero/)).toBeVisible();
  for (const name of ['People', 'Integrations', 'Insights']) {
    fireEvent.click(screen.getByRole('button', { name }));
    expect(navigate).toHaveBeenLastCalledWith(name.toLowerCase());
  }
  expect(api.consent).toHaveBeenCalledTimes(1);
});
