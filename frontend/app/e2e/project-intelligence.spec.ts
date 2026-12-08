import { expect, test } from '@playwright/test';

const project = '413984f0-3038-42f2-a4b2-87c8929791ea';
const receipt = 'a'.repeat(64);
const evidence = 'b'.repeat(64);

test('owner annotations, canonical evidence and share preview work on desktop and mobile', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }));
    localStorage.setItem(
      'wakaclock-session',
      JSON.stringify({
        userId: 'pi-browser-fixture',
        username: 'Project fixture',
        token: `test.${payload}.test`,
      })
    );
  });
  const values = new Map<string, { revision: number; value: unknown }>();
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const envelope = (data: unknown) => ({
      data,
      meta: { generated_at: '2026-12-08T00:00:00Z', timezone: 'UTC', request_id: 'fixture' },
    });
    let data: unknown = envelope({ items: [] });
    if (path.endsWith('/capabilities')) {
      data = envelope({
        features: [{ key: 'work_session_receipts', available: true }],
        postgres_enabled: true,
      });
    } else if (path.endsWith('/projects/analytics')) {
      data = {
        items: [{ name: 'Fixture project', project_id: project, total_seconds: 5 }],
        totals: { total_seconds: 5 },
      };
    } else if (path.endsWith('/work-sessions')) {
      data = envelope({
        items: [
          {
            id: receipt,
            agent: 'codex',
            first_observed_at: 1796688000,
            last_observed_at: 1796688001,
            usage_events: 1,
            identity_status: 'scoped',
          },
        ],
        has_more: false,
        next_cursor: null,
      });
    } else if (path.endsWith('/evidence')) {
      data = envelope({
        operations: [
          { actor: 'ai_verified', event_id: 'c'.repeat(64), occurred_at: 1796688000, revision: 0 },
        ],
        has_more: false,
        next_cursor: null,
        date_basis: 'whole_native_session',
      });
    } else if (path.endsWith('/decisions')) {
      data = envelope({ decisions: [] });
    } else if (path.endsWith('/shares')) {
      data = envelope({ shares: [] });
    } else if (path.endsWith('/replay/' + receipt)) {
      data = envelope({
        citation: { receipt_id: receipt, evidence_revision: evidence },
        decisions: [],
        preview_id: 'fixture',
        annotation_features: { efficiency: true, story_notes: true },
        sharing_available: true,
        snapshot: { schema_version: 1, events: [{ category: 'verified_agent', day_offset: 0 }] },
      });
    } else if (path.includes('/annotations/')) {
      const kind = path.split('/').at(-1)!;
      let annotation = values.get(kind) ?? { revision: 0, value: null };
      if (request.method() === 'PUT') {
        const input = request.postDataJSON();
        expect(input.evidence_revision).toBe(evidence);
        expect(input.revision).toBe(annotation.revision);
        annotation = { revision: annotation.revision + 1, value: input.value };
        values.set(kind, annotation);
      } else if (request.method() === 'DELETE') {
        annotation = { revision: annotation.revision + 1, value: null };
        values.set(kind, annotation);
      }
      data = envelope(annotation);
    }
    await route.fulfill({ json: data });
  });

  await page.goto(`/dashboard/wakaclock/project-intelligence?project=${project}`);
  await expect(page.getByRole('heading', { name: 'Mission Control' })).toBeVisible();
  await page.getByLabel('Receipt for Why Did This Change? and AI Story Mode').selectOption(receipt);
  await expect(page.getByRole('list', { name: 'Observed operations' })).toContainText(
    'Verified agent operation'
  );
  const note = page.getByLabel('Your private story note');
  await note.fill('Fixture private story');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByRole('button', { name: 'Withdraw note' })).toBeEnabled();
  await expect(note).toHaveValue('Fixture private story');
  await page.getByRole('button', { name: 'Withdraw note' }).click();
  await expect(note).toHaveValue('');

  await page.getByLabel('Did a person redo part of the work?').selectOption('no');
  await page.getByRole('button', { name: 'Save assessment' }).click();
  await expect
    .poll(() => values.get('assessment')?.value)
    .toEqual({ intervened: null, reworked: false });
  await expect(page.getByRole('heading', { name: 'Shareable Replay preview' })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await note.focus();
  await page.keyboard.press('Tab');
  await expect(
    page.getByLabel('Did a person step in to complete or redirect this work?')
  ).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
});

for (const preset of ['cinema', 'retro-pixel']) {
  test(`City Code Map remains keyboard accessible without WebGL in ${preset}`, async ({
    page,
    baseURL,
  }) => {
    await page.context().addCookies([{ name: 'theme_preset', value: preset, url: baseURL! }]);
    await page.addInitScript(() => {
      const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }));
      localStorage.setItem(
        'wakaclock-session',
        JSON.stringify({
          userId: 'pi-city-fixture',
          username: 'City fixture',
          token: `test.${payload}.test`,
        })
      );
      const original = HTMLCanvasElement.prototype.getContext;
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: function (this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
          if (kind.includes('webgl')) return null;
          return Reflect.apply(original, this, [kind, ...args]);
        },
      });
    });
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      let json: unknown = { data: [] };
      if (path.endsWith('/capabilities'))
        json = {
          data: {
            features: [
              { key: 'time_machine', available: true },
              { key: 'work_session_receipts', available: true },
            ],
            postgres_enabled: false,
          },
        };
      if (path.endsWith('/projects/analytics')) {
        json = { items: [{ name: 'Fixture project', project_id: project, total_seconds: 5 }] };
      }
      if (path.endsWith('/dashboard/city')) {
        json = {
          project_id: project,
          schema_version: 1,
          timezone: 'UTC',
          generated_at: '2026-12-08T00:00:00Z',
          days: ['2026-12-08'],
          coverage: {
            files_ignored: 0,
            files_included: 1,
            files_outside_root: 0,
            files_without_lines: 0,
          },
          modules: [
            {
              area: 'src',
              language: 'TypeScript',
              path: 'src/module',
              series: [{ day: 0, lines: 4, files: 1, dependencies: 0 }],
              top_files: [{ path: 'src/module/a.ts', lines: 4, dependencies: 0 }],
            },
          ],
        };
      }
      await route.fulfill({ json });
    });
    await page.goto('/dashboard/wakaclock/time-machine');
    await expect(page.locator('body')).toHaveAttribute('data-theme-preset', preset);
    await page.getByRole('button', { name: 'City', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Modules', exact: true })).toBeVisible();
    const link = page.getByRole('link', { name: 'Open Code Map in VS Code' });
    await expect(link).toHaveAttribute(
      'href',
      'vscode://atoaxis.atoaxis-vscode/project-intelligence/city/code-map'
    );
    await link.focus();
    await expect(link).toBeFocused();
  });
}
