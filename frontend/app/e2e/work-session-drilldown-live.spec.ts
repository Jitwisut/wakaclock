import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { type APIRequestContext, expect, type Page, test } from '@playwright/test';

import type { AgentUniverseResponse, ReplayResponse } from '../lib/wakaclock/analytics';

const origin = 'http://127.0.0.1:18080';
const sessionId = () => `ws1_${createHash('sha256').update(randomUUID()).digest('hex')}`;

// Run with playwright.drilldown.config.ts, which drives the installed Chrome like the lab's
// receipt checks. Every day and hour below is read in UTC.
test.use({ timezoneId: 'UTC' });

// Synthetic integration evidence on a throwaway lab account; it never counts as a native session.
// Needs the lab API with ATOAXIS_TIME_MACHINE_ENABLED and ATOAXIS_AGENT_UNIVERSE_ENABLED on.
test('Time Machine and Agent Universe open an exact receipt or the filtered list, and Back restores the page', async ({
  page,
  request,
}) => {
  test.skip(process.env.ATOAXIS_RECEIPT_LIVE_TEST !== '1', 'Requires isolated local lab');
  test.setTimeout(120_000);
  // A new account of its own, in trial so it may send heartbeats, with nothing else on its sky.
  const registered = await request.post(`${origin}/api/v1/auth/register`, {
    data: {
      username: `drilldown-${randomBytes(6).toString('hex')}`,
      password: randomBytes(24).toString('base64url'),
    },
  });
  expect(registered.ok()).toBe(true);
  const account = (await registered.json()).data as {
    token: string;
    user_id: string;
    username: string;
  };
  const read = { Authorization: `Bearer ${account.token}` };
  const issued = await request.post(`${origin}/api/v1/users/current/api_key`, { headers: read });
  expect(issued.ok()).toBe(true);
  const ingest = { Authorization: `Bearer ${(await issued.json()).data.api_key}` };

  const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const t0 = Date.parse(`${date}T10:00:00Z`) / 1000;

  const exact = sessionId();
  const shared = sessionId();
  const collector = randomUUID();
  const seeded: Array<[string, string]> = [
    [exact, collector],
    // Two collectors on one native id are two receipts, so no exact link.
    [shared, collector],
    [shared, randomUUID()],
  ];
  const exactReceipt = createHash('sha256')
    .update(`${account.user_id}:5:codex:${collector}:${exact}`)
    .digest('hex');
  for (const [session, from] of seeded) {
    for (const offset of [0, 600]) {
      const delivered = await request.post(`${origin}/api/v1/ai/usage`, {
        headers: ingest,
        data: [
          {
            usage_event_id: randomUUID(),
            ai_session_id: session,
            collector_id: from,
            occurred_at: new Date((t0 + offset) * 1000).toISOString(),
            agent: 'codex',
            provider: 'openai',
            model: 'drilldown-integration-fixture',
            prompt_count: 1,
            prompt_character_count: null,
            input_tokens: 10,
            output_tokens: null,
            cache_read_tokens: null,
            cache_write_tokens: null,
            token_source: 'transcript',
          },
        ],
      });
      expect(delivered.status()).toBe(200);
    }
  }
  for (let offset = 0; offset <= 600; offset += 60) {
    const delivered = await request.post(`${origin}/api/v1/users/current/heartbeats`, {
      headers: ingest,
      data: {
        entity: 'drilldown-fixture.rs',
        entity_type: 'file',
        heartbeat_id: randomUUID(),
        language: 'Rust',
        project: 'drilldown-fixture',
        time: t0 + offset,
      },
    });
    expect(delivered.status()).toBe(200);
  }

  // The server links only the session with exactly one receipt, through real ingest.
  const replay = await waitFor(request, read, `/api/v1/dashboard/replay`, date, (body) => {
    const data = body as ReplayResponse;
    return data.segments.length > 0 && data.ai_sessions.length >= 2 ? data : null;
  });
  expect(replay.ai_sessions.filter((band) => band.receipt_id === exactReceipt)).toHaveLength(1);
  expect(replay.ai_sessions.filter((band) => band.receipt_id)).toHaveLength(1);
  expect(JSON.stringify(replay)).not.toContain(exact);
  expect(JSON.stringify(replay)).not.toContain(shared);
  const universe = await waitFor(request, read, '/api/v2/me/agents/universe', date, (body) => {
    const data = (body as { data: AgentUniverseResponse }).data;
    return data.sessions && data.sessions.length >= 2 ? data : null;
  });
  expect(universe.sessions?.filter((item) => item.receipt_id === exactReceipt)).toHaveLength(1);
  expect(JSON.stringify(universe)).not.toContain(exact);

  await page.addInitScript(
    (auth) => localStorage.setItem('wakaclock-session', JSON.stringify(auth)),
    { userId: account.user_id, username: account.username, token: account.token }
  );

  // Time Machine: an exact receipt opens its drawer.
  const machine = `/dashboard/wakaclock/time-machine?start=${date}&end=${date}&timezone=UTC&view=timeline`;
  await page.goto(machine);
  await page.getByRole('slider', { name: 'Replay position' }).fill('300');
  await page.getByRole('link', { name: 'codex', exact: true }).click();
  await expect(page).toHaveURL(
    `/dashboard/wakaclock/ai?start=${date}&end=${date}&timezone=UTC&session=${exactReceipt}#work-sessions`
  );
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goBack();
  await expectMachine(page, machine, date);

  // Time Machine: an ambiguous session opens the list for the agent and day instead.
  await page.getByRole('link', { name: 'codex (find session)' }).click();
  await expect(page).toHaveURL(
    `/dashboard/wakaclock/ai?start=${date}&end=${date}&timezone=UTC&agent=codex#work-sessions`
  );
  await expect(page.getByLabel('Agent')).toHaveValue('codex');
  await expect(page.getByRole('button', { name: /codex.*received usage events/ })).toHaveCount(3);
  // A filter changed on the list replaces its entry, so Back still returns to Time Machine.
  await page.getByLabel('Agent').selectOption('');
  await expect(page).not.toHaveURL(/agent=codex/);
  await page.goBack();
  await expectMachine(page, machine, date);

  // Agent Universe: the selected agent's sessions link the same way.
  const agents = `/dashboard/wakaclock/agents?start=${date}&end=${date}`;
  await page.goto(agents);
  await page.getByRole('table').getByRole('button', { name: 'codex' }).click();
  await expect(page.getByRole('link', { name: 'codex (find session)' })).toBeVisible();
  await page.getByRole('link', { name: 'codex', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`session=${exactReceipt}#work-sessions$`));
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(agents);
  await expect(page.getByRole('table').getByRole('button', { name: 'codex' })).toBeVisible();
});

/** Back lands on the same range and view; the playhead starts over, by design. */
async function expectMachine(page: Page, url: string, date: string) {
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('button', { name: 'Timeline', pressed: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('start')).toBe(date);
  await page.getByRole('slider', { name: 'Replay position' }).fill('300');
  await expect(page.getByRole('link', { name: 'codex', exact: true })).toBeVisible();
}

async function waitFor<T>(
  request: APIRequestContext,
  headers: Record<string, string>,
  route: string,
  date: string,
  ready: (body: unknown) => null | T
): Promise<T> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await request.get(`${origin}${route}`, {
      headers,
      params: { start: date, end: date, timezone: 'UTC' },
    });
    expect(response.status()).toBe(200);
    const found = ready(await response.json());
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${route} never showed the seeded sessions`);
}
