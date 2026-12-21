import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, it, vi, expect } from 'vitest';
import { Notifications } from '@/components/layout/header/notifications';
import { Search } from '@/components/layout/header/search';
import { UserMenu } from '@/components/layout/header/user-menu';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';

const state = vi.hoisted(() => ({
  userId: 'a',
  username: 'Alice',
  teams: true,
  invites: vi.fn(),
  push: vi.fn(),
}));
vi.mock('@/lib/wakaclock/user-store', () => ({
  useWakaclockUserStore: (pick: (s: typeof state) => unknown) => pick(state),
}));
vi.mock('@/hooks/use-capabilities', () => ({
  useCapabilities: () => ({ postgresEnabled: state.teams }),
}));
vi.mock('@/lib/wakaclock/endpoints-v2', () => ({ listMyOrganizationInvites: state.invites }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: state.push }) }));
beforeEach(() => {
  state.invites.mockReset().mockResolvedValue([]);
  state.push.mockReset();
  state.teams = true;
  state.userId = 'a';
});
function mount(ui: React.ReactNode, id = 'a') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(wakaclockKeys.currentUser('a'), {
    data: { id, username: 'Alice', email: 'alice@example.test', subscription_status: 'active' },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
it('uses the current identity and signs out through the existing handler', async () => {
  const logout = vi.fn();
  mount(<UserMenu onLogout={logout} />);
  await userEvent.click(screen.getByTestId('header-user-menu-trigger'));
  expect(screen.getByText('alice@example.test')).toBeVisible();
  expect(screen.getByTestId('header-user-menu-account')).toHaveAttribute(
    'href',
    '/dashboard/wakaclock/settings'
  );
  await userEvent.click(screen.getByText('Log out'));
  expect(logout).toHaveBeenCalledOnce();
});
it('never displays a mismatched account or an unsupported team link', async () => {
  state.teams = false;
  mount(<UserMenu />, 'another');
  await userEvent.click(screen.getByTestId('header-user-menu-trigger'));
  expect(screen.queryByText('alice@example.test')).toBeNull();
  expect(screen.queryByText('Team billing')).toBeNull();
});
it('loads pending invitations on demand and routes review to Teams', async () => {
  state.invites.mockResolvedValue([{ id: 'one', organization_name: 'Studio', role: 'member' }]);
  mount(<Notifications />);
  expect(state.invites).not.toHaveBeenCalled();
  await userEvent.click(screen.getByTestId('header-notifications-trigger'));
  expect(await screen.findByText('Studio')).toBeVisible();
  expect(screen.getByTestId('header-notifications-view-all')).toHaveAttribute(
    'href',
    '/dashboard/wakaclock/teams?section=people'
  );
  expect(state.invites).toHaveBeenCalledOnce();
});
it('distinguishes unavailable from empty and can retry', async () => {
  state.invites.mockRejectedValueOnce(new Error('offline'));
  mount(<Notifications />);
  await userEvent.click(screen.getByTestId('header-notifications-trigger'));
  await userEvent.click(await screen.findByText('Retry invitations'));
  expect(await screen.findByText('No pending notifications')).toBeVisible();
});
it('does not query invitations without Teams', async () => {
  state.teams = false;
  mount(<Notifications />);
  await userEvent.click(screen.getByTestId('header-notifications-trigger'));
  expect(screen.getByText('No pending notifications')).toBeVisible();
  expect(state.invites).not.toHaveBeenCalled();
});
it('finds a real nested route and filters unsupported entries', async () => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  state.teams = false;
  mount(<Search />);
  fireEvent.keyDown(document, { ctrlKey: true, key: 'k' });
  const input = await screen.findByTestId('header-search-command-input');
  expect(screen.queryByText('Billing')).toBeNull();
  await userEvent.type(input, 'heatmap');
  await userEvent.keyboard('{Enter}');
  await waitFor(() =>
    expect(state.push).toHaveBeenCalledWith('/dashboard/wakaclock/analytics/heatmap')
  );
});
