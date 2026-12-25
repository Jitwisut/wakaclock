import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { ProjectMergesPanel } from '@/app/dashboard/(auth)/wakaclock/settings/components/project-merges-panel';
import { ProjectRulesPanel } from '@/app/dashboard/(auth)/wakaclock/settings/components/project-rules-panel';

const api = vi.hoisted(() => ({
  getProjectRules: vi.fn(),
  getProjectMerges: vi.fn(),
  upsertProjectRule: vi.fn(),
  upsertProjectMerge: vi.fn(),
  deleteProjectRule: vi.fn(),
  deleteProjectMerge: vi.fn(),
}));
const state = vi.hoisted(() => ({
  preset: 'cinema',
  userId: 'owner',
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/lib/wakaclock/endpoints', () => api);
vi.mock('@/components/active-theme', () => ({ useActivePreset: () => state.preset }));
vi.mock('@/lib/wakaclock/user-store', () => ({
  useWakaclockUserStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock('sonner', () => ({ toast: state }));

beforeEach(() => {
  vi.resetAllMocks();
  state.userId = 'owner';
  state.preset = 'cinema';
  api.getProjectRules.mockResolvedValue({
    data: [
      {
        updated_at: 1700000000,
        rule_id: 'rule-id',
        project_name: 'web',
        pattern: '^web',
        priority: 2,
        is_active: true,
      },
      {
        updated_at: 1700000000,
        rule_id: 'old',
        project_name: 'legacy',
        pattern: 'old',
        priority: 1,
        is_active: false,
      },
    ],
  });
  api.getProjectMerges.mockResolvedValue({
    data: [
      {
        updated_at: 1700000000,
        merge_id: 'merge-id',
        source_project: 'old',
        target_project: 'web',
      },
    ],
  });
});
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectMergesPanel />
      <ProjectRulesPanel />
    </QueryClientProvider>
  );
}
function change(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}
async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }));
}

it('skips both reads before an account is selected', () => {
  state.userId = '';
  mount();
  expect(api.getProjectRules).not.toHaveBeenCalled();
  expect(api.getProjectMerges).not.toHaveBeenCalled();
});

for (const preset of ['cinema', 'classic']) {
  it('validates new rules and keeps edits scoped to the original rule in ' + preset, async () => {
    state.preset = preset;
    mount();
    expect(await screen.findByText('1 of 2 rules active')).toBeInTheDocument();
    await click('New rule');
    const form = within(screen.getByRole('dialog'));
    const [pattern, project] = form.getAllByRole('textbox');
    change(project, 'api');
    change(pattern, '[');
    expect(form.getByText(/Not a valid regular expression/)).toBeInTheDocument();
    expect(form.getByRole('button', { name: 'Save' })).toBeDisabled();
    change(pattern, '^api');
    change(form.getByRole('spinbutton'), '9');
    fireEvent.click(form.getByRole('switch'));
    await click('Save');
    await waitFor(() => expect(state.success).toHaveBeenCalledWith('Rule created'));
    expect(api.upsertProjectRule).toHaveBeenCalledWith(expect.any(String), {
      user_id: 'owner',
      project_name: 'api',
      pattern: '^api',
      priority: 9,
      is_active: false,
    });
    await click('Edit rule for web');
    api.upsertProjectRule.mockRejectedValueOnce(new Error('rule conflict'));
    await click('Save');
    await waitFor(() => expect(state.error).toHaveBeenCalledWith('rule conflict'));
    await click('Save');
    await waitFor(() => expect(state.success).toHaveBeenCalledWith('Rule updated'));
    expect(api.upsertProjectRule).toHaveBeenLastCalledWith(
      'rule-id',
      expect.objectContaining({ project_name: 'web' })
    );
  });

  it('requires a destination and retries failed merge edits in ' + preset, async () => {
    state.preset = preset;
    mount();
    await click('New merge');
    const form = within(screen.getByRole('dialog'));
    const [src, dst] = form.getAllByRole('textbox');
    change(src, 'client');
    expect(form.getByRole('button', { name: 'Save' })).toBeDisabled();
    change(dst, 'web');
    await click('Save');
    await waitFor(() => expect(state.success).toHaveBeenCalledWith('Merge created'));
    expect(api.upsertProjectMerge).toHaveBeenCalledWith(expect.any(String), {
      user_id: 'owner',
      source_project: 'client',
      target_project: 'web',
    });
    await click('Edit merge of old');
    api.upsertProjectMerge.mockRejectedValueOnce(new Error('merge conflict'));
    await click('Save');
    await waitFor(() => expect(state.error).toHaveBeenCalledWith('merge conflict'));
    await click('Save');
    await waitFor(() => expect(state.success).toHaveBeenCalledWith('Merge updated'));
    expect(api.upsertProjectMerge).toHaveBeenLastCalledWith(
      'merge-id',
      expect.objectContaining({ source_project: 'old' })
    );
  });
}
it.each([
  ['Delete merge of old', api.deleteProjectMerge, 'merge-id', 'Merge deleted'],
  ['Delete rule for web', api.deleteProjectRule, 'rule-id', 'Rule deleted'],
] as const)('requires explicit confirmation for %s', async (label, remove, id, message) => {
  mount();
  await click(label);
  await click('Cancel');
  expect(remove).not.toHaveBeenCalled();
  remove.mockRejectedValueOnce(new Error('denied'));
  await click(label);
  await click('Delete');
  await waitFor(() => expect(state.error).toHaveBeenCalledWith('denied'));
  await click(label);
  await click('Delete');
  await waitFor(() => expect(state.success).toHaveBeenCalledWith(message));
  expect(remove).toHaveBeenCalledWith(id, 'owner');
});
