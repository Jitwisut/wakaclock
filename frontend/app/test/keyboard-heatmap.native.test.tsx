import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  KeyboardHeatmap,
  DailyHeatmap,
  InputSummary,
} from '@/app/dashboard/(auth)/wakaclock/keystrokes/components/keyboard-heatmap';
import type { KeystrokeDailyItem, KeystrokeStatsData } from '@/lib/wakaclock/types';

const button = (name: string) => screen.getByRole('button', { name });
it('limits physical input to the focused practice surface, ignores repeats, and pauses on exit', async () => {
  const user = userEvent.setup();
  render(
    <>
      <KeyboardHeatmap />
      <input aria-label="Outside" />
    </>
  );
  const surface = screen.getByRole('group', { name: 'Practice keyboard' });
  fireEvent.keyDown(surface, { code: 'KeyA' });
  expect(button('A, 0 presses')).toBeDisabled();
  await user.click(button('Start'));
  expect(surface).toHaveFocus();
  fireEvent.keyDown(surface, { code: 'KeyA', key: 'a' });
  fireEvent.keyDown(surface, { code: 'KeyA', repeat: true });
  fireEvent.keyDown(surface, { code: 'KeyA', metaKey: true });
  fireEvent.keyDown(surface, { code: 'KeyA', isComposing: true });
  fireEvent.keyDown(document, { code: 'KeyA' });
  expect(button('A, 1 press')).toHaveAttribute('data-heat', '5');
  await user.click(screen.getByRole('textbox'));
  await user.keyboard('aaa');
  expect(button('A, 1 press')).toBeDisabled();
  await user.click(button('Resume'));
  await user.keyboard('{Escape}');
  expect(button('Resume')).toHaveFocus();
  await user.click(button('Resume'));
  fireEvent.blur(window);
  expect(button('A, 1 press')).toBeDisabled();
});
it('counts taps and physical presses together, scales by the most used key, and clears them', async () => {
  const user = userEvent.setup();
  render(<KeyboardHeatmap />);
  await user.click(button('Start'));
  await user.click(button('Space, 0 presses'));
  await user.keyboard('aa');
  expect(button('Space, 1 press')).toHaveAttribute('data-heat', '3');
  expect(screen.getByText(/Live · 3 presses/)).toBeVisible();
  await user.click(button('Reset'));
  expect(button('Space, 0 presses')).toBeDisabled();
  expect(button('A, 0 presses')).toHaveAttribute('data-heat', '0');
  expect(button('Start')).toBeVisible();
});
it('does not carry practice counts across mounts or retain unrecognized input', async () => {
  const user = userEvent.setup();
  const view = render(<KeyboardHeatmap />);
  await user.click(button('Start'));
  fireEvent.keyDown(screen.getByRole('group'), { code: 'Unidentified', key: 'private' });
  await user.keyboard('a');
  expect(screen.getByText(/Live · 1 press/)).toBeVisible();
  view.unmount();
  render(<KeyboardHeatmap />);
  expect(button('A, 0 presses')).toBeDisabled();
});
it('renders only reported days, including a measured zero', async () => {
  const days = [
    { date: '2026-12-10', keystrokes: 0 },
    { date: '2026-12-12', keystrokes: 600 },
  ] as KeystrokeDailyItem[];
  const view = render(<DailyHeatmap days={days} />);
  expect(screen.getAllByRole('button')).toHaveLength(2);
  expect(button('2026-12-12, 600 keystrokes')).toHaveAttribute('aria-pressed', 'true');
  const zero = button('2026-12-10, 0 keystrokes');
  expect(zero).toHaveAttribute('data-heat', '0');
  await userEvent.click(zero);
  expect(screen.getByText('2026-12-10 · 0 keystrokes')).toBeVisible();
  view.rerender(<DailyHeatmap days={[]} />);
  expect(screen.queryByRole('button')).toBeNull();
});
it('scales counts independently from character volume', async () => {
  const stats = {
    total_copy_actions: 2,
    total_paste_actions: 4,
    total_pasted_chars: 200,
    total_copied_chars: 400,
    total_pasted_lines: 2,
    total_keystrokes: 10,
    total_paste_same_file_actions: 0,
    total_paste_same_workspace_actions: 0,
    total_paste_external_or_unknown_actions: 4,
    days_with_activity: 1,
    clipboard_coverage: { percent: 100 },
  } as KeystrokeStatsData;
  const view = render(<InputSummary stats={stats} />);
  const bars = (label: string) =>
    screen.getByText(label).parentElement?.nextElementSibling?.firstElementChild;
  expect(bars('Copy actions')).toHaveStyle({ width: '50%' });
  expect(bars('Copied characters')).toHaveStyle({ width: '100%' });
  await userEvent.click(screen.getByRole('switch'));
  expect(screen.getByRole('switch')).toBeChecked();
  view.rerender(
    <InputSummary
      stats={{ ...stats, clipboard_coverage: { ...stats.clipboard_coverage, percent: 0 } }}
    />
  );
  expect(screen.getByText('Copy actions').nextElementSibling).toHaveTextContent('Unavailable');
  expect(bars('Copy actions')).toBeUndefined();
});
