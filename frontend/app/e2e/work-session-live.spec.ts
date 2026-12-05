import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import type { OperationEvidencePage } from '../lib/wakaclock/measurement-types';
import type { WorkSessionReceipt } from '../lib/wakaclock/work-sessions';

interface LabAccount {
  api_key: string;
  token: string;
  user_id: string;
  username: string;
}

// Synthetic integration evidence only; never counts as a native or daily session.
test('production receipt with real API, replay, owner isolation, outcome and export', async ({
  page,
  request,
}) => {
  test.skip(process.env.ATOAXIS_RECEIPT_LIVE_TEST !== '1', 'Requires isolated local lab');
  const root = fileURLToPath(new URL('../../../.local/receipt-validation', import.meta.url));
  const account = JSON.parse(
    readFileSync(path.join(root, 'campaign-account.json'), 'utf8')
  ) as LabAccount;
  const other = JSON.parse(
    readFileSync(path.join(root, 'daily-account.json'), 'utf8')
  ) as LabAccount;
  const origin = 'http://127.0.0.1:18080';
  const headers = { Authorization: `Bearer ${account.api_key}` };
  const collector = randomUUID();
  const session = `ws1_${createHash('sha256').update(randomUUID()).digest('hex')}`;
  const id = createHash('sha256')
    .update(`${account.user_id}:5:codex:${collector}:${session}`)
    .digest('hex');
  const usage = {
    usage_event_id: randomUUID(),
    ai_session_id: session,
    collector_id: collector,
    occurred_at: new Date().toISOString(),
    agent: 'codex',
    provider: 'openai',
    model: 'receipt-integration-fixture',
    prompt_count: 1,
    prompt_character_count: null,
    input_tokens: 0,
    output_tokens: null,
    cache_read_tokens: null,
    cache_write_tokens: null,
    token_source: 'transcript',
  };
  for (let i = 0; i < 2; i++) {
    const delivered = await request.post(`${origin}/api/v1/ai/usage`, {
      headers,
      data: [usage],
    });
    expect(delivered.status()).toBe(200);
  }
  const detailUrl = `${origin}/api/v2/me/work-sessions/${id}`;
  const read = async () => {
    const response = await request.get(detailUrl, { headers });
    expect(response.status()).toBe(200);
    return (await response.json()).data as WorkSessionReceipt;
  };
  const receipt = await read();
  expect(receipt.usage_events).toBe(1);
  expect(receipt.usage.input_tokens.value).toBe(0);
  expect(receipt.usage.output_tokens.value).toBeNull();
  expect(receipt.time.agent_execution_seconds).toBeNull();
  expect(receipt.evidence_count).toBe(0);
  const forbidden = await request.get(detailUrl, {
    headers: { Authorization: `Bearer ${other.api_key}` },
  });
  expect(forbidden.status()).toBe(404);

  await page.addInitScript(
    (auth) => {
      localStorage.setItem('wakaclock-session', JSON.stringify(auth));
    },
    { userId: account.user_id, username: account.username, token: account.token }
  );
  await page.goto(`/dashboard/wakaclock/ai?session=${id}`);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('codex · experimental')).toBeVisible();
  await expect(dialog.getByText('No exact session operations are available.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Replay session' }).click();
  await expect(
    dialog.getByText('No recorded operations are available to replay for this session.')
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Close replay' }).click();
  const outcome = dialog.getByLabel('Your outcome');
  await outcome.selectOption('completed');
  await expect.poll(async () => (await read()).outcome?.value).toBe('completed');
  await expect(outcome).toBeEnabled();
  const annotated = await read();
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download metadata receipt' }).click();
  const stream = await (await downloaded).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString();
  const exported = JSON.parse(text) as WorkSessionReceipt;
  expect(exported.id).toBe(id);
  expect(exported.revision_fingerprint).toBe(annotated.revision_fingerprint);
  expect(exported.usage).toEqual(receipt.usage);
  expect(exported.outcome?.value).toBe('completed');
  for (const secret of [account.api_key, account.token, session, collector, '/Users/']) {
    expect(text.includes(secret)).toBe(false);
  }
  await outcome.selectOption('');
  await expect.poll(async () => (await read()).outcome?.value ?? null).toBeNull();
  await expect(outcome).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});

test('replays Codex and Claude Code evidence across pages on desktop and mobile', async ({
  page,
  request,
}) => {
  test.skip(process.env.ATOAXIS_RECEIPT_LIVE_TEST !== '1', 'Requires isolated local lab');
  const origin = 'http://127.0.0.1:18080';
  // Seed through the public API with a fresh local trial, regardless of the lab account's age.
  const registration = await request.post(`${origin}/api/v1/auth/register`, {
    data: { username: `replay-${randomUUID().slice(0, 12)}`, password: randomUUID() },
  });
  expect(registration.ok()).toBe(true);
  const account = (await registration.json()).data as Omit<LabAccount, 'api_key'>;
  const key = await request.post(`${origin}/api/v1/users/current/api_key`, {
    headers: { Authorization: `Bearer ${account.token}` },
  });
  expect(key.ok()).toBe(true);
  const headers = { Authorization: `Bearer ${(await key.json()).data.api_key}` };
  await page.addInitScript(
    (auth) => localStorage.setItem('wakaclock-session', JSON.stringify(auth)),
    { userId: account.user_id, username: account.username, token: account.token }
  );
  for (const { agent, provider, preset, viewport } of [
    {
      agent: 'codex',
      provider: 'openai',
      preset: 'cinema',
      viewport: { width: 1440, height: 900 },
    },
    {
      agent: 'claude-code',
      provider: 'anthropic',
      preset: 'retro-pixel',
      viewport: { width: 390, height: 844 },
    },
  ]) {
    const collector = randomUUID();
    const session = `ws1_${createHash('sha256').update(randomUUID()).digest('hex')}`;
    const id = createHash('sha256')
      .update(`${account.user_id}:${agent.length}:${agent}:${collector}:${session}`)
      .digest('hex');
    const at = Date.now() / 1000;
    const usage = await request.post(`${origin}/api/v1/ai/usage`, {
      headers,
      data: [
        {
          usage_event_id: randomUUID(),
          ai_session_id: session,
          collector_id: collector,
          occurred_at: new Date(at * 1000).toISOString(),
          agent,
          provider,
          model: 'receipt-pagination-fixture',
          prompt_count: 1,
          input_tokens: 0,
          token_source: 'transcript',
        },
      ],
    });
    expect(usage.status()).toBe(200);
    // The last two operations have equal timestamps and span the page boundary.
    const sharedIdentity = randomUUID();
    for (let index = 0; index < 26; index++) {
      const event = randomUUID();
      const offset = index === 0 ? 3 : 2;
      const identity =
        index === 25
          ? { ai_change_id: sharedIdentity }
          : {
              ai_event_id: index === 24 ? sharedIdentity : event,
            };
      const delivered = await request.post(`${origin}/api/v1/users/current/heartbeats`, {
        headers,
        data: {
          entity: index >= 24 ? 'receipt-pagination-boundary.rs' : `receipt-pagination-${index}.rs`,
          entity_type: 'file',
          time: at - offset + Number(index >= 24),
          heartbeat_id: event,
          ...identity,
          session_id: session,
          machine: collector,
          is_write: true,
          is_ai_generated: true,
          actor_type: 'ai_verified',
          actor_confidence: 1,
          ai_agent: agent,
          ai_provider: provider,
          identity_status: 'confirmed',
          identity_source: 'agent_hook',
          ai_source: 'agent_hook',
          ai_confidence: 'verified',
          ai_lines_added: index + 1,
          ai_lines_deleted: 0,
        },
      });
      expect(delivered.status()).toBe(200);
    }
    const readReceipt = async () => {
      const response = await request.get(`${origin}/api/v2/me/work-sessions/${id}`, { headers });
      expect(response.status()).toBe(200);
      return (await response.json()).data as WorkSessionReceipt;
    };
    const beforeReplay = await readReceipt();
    const evidenceUrl = `${origin}/api/v2/me/work-sessions/${id}/evidence`;
    expect(
      (await request.get(`${evidenceUrl}?order=asc&revision=outdated`, { headers })).status()
    ).toBe(409);
    const complete = await request.get(`${evidenceUrl}?order=asc&limit=26`, { headers });
    expect(complete.status()).toBe(200);
    const { operations } = (await complete.json()).data as OperationEvidencePage;
    expect(new Set(operations.map((operation) => operation.event_id)).size).toBe(26);
    expect(operations[24].repair_reference).toBe(operations[25].repair_reference);
    const newestPage = await request.get(`${evidenceUrl}?limit=1`, {
      headers,
    });
    expect(newestPage.status()).toBe(200);
    const newest = (await newestPage.json()).data as OperationEvidencePage;
    expect(newest.next_cursor).toBeTruthy();
    const nextNewestPage = await request.get(
      `${evidenceUrl}?limit=1&cursor=${encodeURIComponent(newest.next_cursor ?? '')}`,
      { headers }
    );
    expect(nextNewestPage.status()).toBe(200);
    const nextNewest = (await nextNewestPage.json()).data as OperationEvidencePage;
    expect(nextNewest.operations).toHaveLength(1);
    expect(nextNewest.operations[0].repair_reference).toBe(newest.operations[0].repair_reference);
    expect(nextNewest.operations[0].event_id).not.toBe(newest.operations[0].event_id);
    await page.setViewportSize(viewport);
    await page
      .context()
      .addCookies([{ name: 'theme_preset', value: preset, url: 'http://127.0.0.1:13000' }]);
    await page.goto(`/dashboard/wakaclock/ai?session=${id}`);
    await expect(page.locator('body')).toHaveAttribute('data-theme-preset', preset);
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Replay session' }).press('Enter');
    const replay = dialog.getByRole('region', { name: 'Session replay' });
    await expect(replay.getByRole('heading', { name: 'Event 1' })).toBeVisible();
    await expect(replay.getByText('+1 / −0', { exact: true })).toBeVisible();
    await replay.getByRole('button', { name: 'Play', exact: true }).press('Enter');
    await expect(replay.getByRole('heading', { name: 'Event 2' })).toBeVisible();
    await replay.getByRole('button', { name: 'Pause', exact: true }).press('Enter');
    await replay.getByRole('button', { name: /^Event 25 / }).click();
    await replay.getByRole('button', { name: 'Play', exact: true }).press('Enter');
    await expect(replay.getByRole('heading', { name: 'Event 26' })).toBeVisible();
    await expect(replay.getByRole('listitem')).toHaveCount(26);
    const replayLast = await replay.getByText(/^\+(25|26) \/ −0$/).textContent();
    await replay.getByRole('button', { name: 'Previous' }).press('Enter');
    await expect(replay.getByRole('heading', { name: 'Event 25' })).toBeVisible();
    await expect(
      replay.getByText(replayLast === '+25 / −0' ? '+26 / −0' : '+25 / −0')
    ).toBeVisible();
    const outcome = dialog.getByLabel('Your outcome');
    await outcome.selectOption('completed');
    await expect(outcome).toBeEnabled();
    await expect(replay.getByRole('heading', { name: 'Event 25' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close replay' }).click();
    const afterReplay = await readReceipt();
    expect(afterReplay.time).toEqual(beforeReplay.time);
    expect(afterReplay.revision_fingerprint).not.toBe(beforeReplay.revision_fingerprint);
    expect(afterReplay.evidence_revision).toBe(beforeReplay.evidence_revision);
    const evidence = page.getByRole('region', { name: 'Operation evidence' });
    await expect(evidence.getByRole('listitem')).toHaveCount(25);
    await evidence.getByRole('button', { name: 'More evidence' }).click();
    await expect(evidence.getByRole('listitem')).toHaveCount(26);
    await expect(evidence.getByRole('button', { name: 'More evidence' })).toHaveCount(0);
    const rows = await evidence.getByRole('listitem').allTextContents();
    expect(new Set(rows).size).toBe(26);
    await page
      .getByRole('dialog')
      .getByRole('link', { name: 'Open Trust Center and correction history' })
      .click();
    await expect(page).toHaveURL(/analytics\/trust/);
  }
});
