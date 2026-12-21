import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ImportResult,
  MergePath,
  RangeResult,
  Split,
} from '@/app/dashboard/(auth)/wakaclock/settings/components/settings-visuals';
import type { ReprocessResponse } from '@/lib/wakaclock/types';

const data = {
  start: '2026-12-01',
  end: '2026-12-07',
  user_id: 'one',
  audit_id: 'test',
  project_ids_written: 0,
  data_version: null,
  dry_run: true,
  reprocessed_heartbeats: 0,
  resolved_heartbeats: 5,
  unresolved_heartbeats: 2,
};
const props = { start: data.start, end: data.end, userId: 'one', preview: true };
const response: ReprocessResponse = { status: 'ok', data };
it('keeps preview counts scoped to the chosen dates, account and operation', () => {
  const view = render(<RangeResult {...props} result={response} />);
  expect(screen.getByText('Resolved').parentElement).toHaveTextContent('5');
  expect(screen.getByText('Unresolved').parentElement).toHaveTextContent('2');
  view.rerender(<RangeResult {...props} result={response} end="2026-12-09" />);
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(<RangeResult {...props} result={response} userId="other" />);
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(<RangeResult {...props} result={response} preview={false} />);
  expect(screen.getByText('Result unconfirmed')).toBeVisible();
  view.rerender(<RangeResult {...props} result={{ ...response, status: 'accepted' }} />);
  expect(screen.getByText(/Results pending/)).toBeVisible();
  view.rerender(
    <RangeResult
      {...props}
      preview={false}
      result={{ ...response, data: { ...data, dry_run: false, reprocessed_heartbeats: 7 } }}
    />
  );
  expect(screen.getByText('Reprocessed · 7 heartbeats')).toBeVisible();
});
it('does not infer counts from missing values or treat skipped records as imported', () => {
  const result = {
    status: 'ok',
    data: { user_id: 'one', import_id: 'id', imported_heartbeats: 0, skipped_heartbeats: 8 },
  };
  const view = render(<ImportResult result={result} userId="one" />);
  expect(screen.getByText('Imported').parentElement).toHaveTextContent('0');
  expect(screen.getByText('Skipped').parentElement).toHaveTextContent('8');
  view.rerender(<ImportResult result={result} userId="another" />);
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(<Split first={NaN} second={2} labels={['A', 'B']} title="Test" />);
  expect(screen.getByText('Counts unavailable')).toBeVisible();
});
it('counts distinct endpoints, not merge rows', () => {
  render(
    <MergePath
      merges={['web', 'app'].map((source) => ({
        merge_id: source,
        user_id: 'one',
        source_project: source,
        target_project: 'studio',
        created_at: 0,
        updated_at: 0,
      }))}
    />
  );
  expect(screen.getByText('Sources').parentElement).toHaveTextContent('2');
  expect(screen.getByText('Targets').parentElement).toHaveTextContent('1');
});
