import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { endDay, resetDay } from '@/components/marketing/time/editor/play';
import { StoryOverlay } from '@/components/marketing/time/editor/story-overlay';

afterEach(() => {
  act(() => resetDay());
  Reflect.deleteProperty(navigator, 'clipboard');
});

it('ends on a way to join, a score to share and a new day, in the page language', async () => {
  const writeText = vi.fn((_text: string) => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const restart = vi.fn();
  render(<StoryOverlay line={-1} locale="th" onRestart={restart} />);
  expect(screen.queryByRole('link')).toBeNull();

  act(() => endDay());
  const join = screen.getByRole('link');
  expect(join).toHaveAttribute('href', '/th/join');
  expect(join).toHaveFocus();

  const [share, again] = screen.getAllByRole('button');
  const label = share.textContent;
  await act(async () => fireEvent.click(share));
  expect(writeText.mock.calls[0][0]).toContain('0 จาก 30');
  expect(share.textContent).not.toBe(label);
  fireEvent.click(again);
  expect(restart).toHaveBeenCalledTimes(1);
});
