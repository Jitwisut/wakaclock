import { expect, it } from 'vitest';

import { dayIn, isWorkSessionAgent, workSessionHref } from '@/lib/wakaclock/work-sessions';

const AUGUST_FIRST = 1_785_542_400; // 2026-08-01T00:00:00Z

it('reads the calendar day in the timezone the overview used', () => {
  expect(dayIn(AUGUST_FIRST, 'UTC')).toBe('2026-08-01');
  expect(dayIn(AUGUST_FIRST, 'America/Los_Angeles')).toBe('2026-07-31');
  expect(dayIn(AUGUST_FIRST + 20 * 3600, 'Asia/Bangkok')).toBe('2026-08-02');
});

it('opens an exact receipt, and otherwise the list filtered to the agent and day', () => {
  expect(
    workSessionHref({ agent: 'codex', at: AUGUST_FIRST, receiptId: 'abc', timezone: 'UTC' })
  ).toBe(
    '/dashboard/wakaclock/ai?start=2026-08-01&end=2026-08-01&timezone=UTC&session=abc#work-sessions'
  );
  expect(
    workSessionHref({ agent: 'codex', at: AUGUST_FIRST, receiptId: null, timezone: 'UTC' })
  ).toBe(
    '/dashboard/wakaclock/ai?start=2026-08-01&end=2026-08-01&timezone=UTC&agent=codex#work-sessions'
  );
  // The server rejects an agent it does not know, so the list opens unfiltered.
  expect(workSessionHref({ agent: 'mystery', at: AUGUST_FIRST, timezone: 'UTC' })).toBe(
    '/dashboard/wakaclock/ai?start=2026-08-01&end=2026-08-01&timezone=UTC#work-sessions'
  );
});

it('carries the overview timezone, so the list reads the same day', () => {
  expect(
    workSessionHref({ agent: 'codex', at: AUGUST_FIRST, timezone: 'America/Los_Angeles' })
  ).toBe(
    '/dashboard/wakaclock/ai?start=2026-07-31&end=2026-07-31&timezone=America%2FLos_Angeles&agent=codex#work-sessions'
  );
});

it('knows which agents the session list can filter by', () => {
  expect(isWorkSessionAgent('claude-code')).toBe(true);
  expect(isWorkSessionAgent('Claude Code')).toBe(false);
  expect(isWorkSessionAgent('')).toBe(false);
});
