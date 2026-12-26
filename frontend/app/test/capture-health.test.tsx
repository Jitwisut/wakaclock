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
