import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { CaptureHealth } from '@/app/dashboard/(auth)/wakaclock/sync/components/capture-health';
import type { DeliveryStatusResponse } from '@/lib/wakaclock/measurement-types';

const time = '2026-12-26T01:00:00Z';
const device: DeliveryStatusResponse['devices'][number] = {
  age_seconds: 0,
  captured_at: time,
  received_at: time,
  device_id: 'fixture',
  queue_id: 'opaque',
  sequence: 1,
  status: 'fresh',
  pending: 0,
  dead_letter: 0,
  last_successful_delivery_at: time,
  oldest_pending_at: null,
  retry: 0,
};
it('keeps missing evidence separate from a drained queue', () => {
  render(<CaptureHealth device={{ ...device, status: 'stale' }} />);
  expect(screen.getAllByText('Unknown')).toHaveLength(3);
  expect(screen.getByText('0')).toBeVisible();
  expect(screen.getByText(/Last known/)).toBeVisible();
  expect(screen.getByText(/open VS Code to check for unread files/)).toBeVisible();
});
it('shows retry timing at the snapshot and the last network failure', () => {
  render(
    <CaptureHealth
      device={{
        ...device,
        pending: 9,
        oldest_pending_at: '2026-12-26T00:52:00Z',
        details: {
          eligible: 0,
          leased: 0,
          next_retry_at: time,
          oldest_event_at: null,
          accepted_total: 0,
          backlog_error: {
            kind: 'network',
            failed_at: time,
            http_status: null,
            message_code: 'offline',
          },
        },
      }}
    />
  );
  expect(screen.getByText(/Cannot reach the server.*8 min/)).toBeVisible();
  expect(screen.getByText(/Next retry eligible/)).toBeVisible();
});
it('does not equate an ingress acknowledgement with canonical evidence', () => {
  render(
    <CaptureHealth
      device={{
        ...device,
        capture: {
          enabled: true,
          schema_version: 1,
          status: 'fresh',
          captured_at: time,
          last_scan_success_at: time,
          pending: 0,
          parser_errors: 0,
          pipeline: [
            {
              adapter_id: 'all',
              execution_surface: 'unknown',
              stage: 'server_delivery',
              status: 'unresolved',
              failure_count: 1,
              last_observed_at: time,
              oldest_pending_at: time,
              pending: 2,
              error_code: null,
              version: 'fixture',
            },
          ],
        },
      }}
    />
  );
  expect(screen.getByText(/Conflicting server/)).toBeVisible();
  expect(screen.getByText(/Waiting to confirm/)).toBeVisible();
});
it.each([
  [429, 'Server requested a delay'],
  [403, 'Permission required'],
  [500, 'Delivery interrupted'],
] as const)('reports HTTP %i separately from capture failures', (http_status, reason) => {
  render(
    <CaptureHealth
      device={{
        ...device,
        pending: 1,
        oldest_pending_at: http_status === 500 ? 'invalid' : time,
        details: {
          eligible: 0,
          leased: 0,
          next_retry_at: null,
          oldest_event_at: null,
          accepted_total: 0,
          backlog_error: {
            kind: 'unrecognized',
            failed_at: time,
            http_status,
            message_code: 'fixture',
          },
        },
        capture: {
          enabled: false,
          status: 'paused_by_user',
          last_scan_success_at: null,
          pending: 0,
          parser_errors: 2,
          schema_version: 1,
          captured_at: time,
          producer_spool: {
            accepted: 0,
            paused_excluded: 0,
            status: 'unavailable',
            pending: null,
            last_scan_success_at: null,
            failure_count: 3,
          },
          pipeline: [
            {
              adapter_id: 'all',
              execution_surface: 'unknown',
              stage: 'server_delivery',
              status: 'unavailable',
              failure_count: 0,
              last_observed_at: null,
              oldest_pending_at: null,
              pending: null,
              error_code: null,
              version: 'test',
            },
          ],
        },
      }}
    />
  );
  for (const message of [
    reason,
    'Capture paused',
    'Capture disabled',
    'Hook file errors · 3',
    'Parser errors · 2',
    'Server verification unavailable',
  ])
    expect(screen.getByText(new RegExp(message))).toBeVisible();
  expect(screen.queryByText(/<1 min/) !== null).toBe(http_status !== 500);
});
