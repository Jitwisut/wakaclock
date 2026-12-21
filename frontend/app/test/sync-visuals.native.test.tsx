import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import {
  QueueOverview,
  QueueBar,
} from '@/app/dashboard/(auth)/wakaclock/sync/components/sync-visuals';
import type { DeliveryStatusResponse } from '@/lib/wakaclock/measurement-types';

function queue(
  pending: null | number,
  failed: null | number = 0
): DeliveryStatusResponse['devices'][number] {
  return {
    device_id: 'sample',
    queue_id: 'q',
    age_seconds: 0,
    sequence: 1,
    status: 'fresh',
    received_at: '2026-10-18T09:51:01Z',
    captured_at: '2026-10-18T09:51:01Z',
    pending,
    dead_letter: failed,
    retry: null,
    oldest_pending_at: null,
    last_successful_delivery_at: null,
  };
}

it('counts queue reports, keeping missing sizes separate from empty queues', () => {
  const view = render(
    <QueueOverview devices={[queue(0, 3), queue(120), queue(10), queue(null)]} />
  );
  expect(screen.getByText('None waiting').nextElementSibling).toHaveTextContent('1');
  expect(screen.getByText('With backlog').nextElementSibling).toHaveTextContent('2');
  expect(screen.getByText('Size unknown').nextElementSibling).toHaveTextContent('1');
  expect(
    Array.from(view.container.querySelectorAll('circle'), (c) => c.getAttribute('stroke-dasharray'))
  ).toEqual(['1 4', '2 4', '1 4']);
  view.rerender(<QueueOverview devices={[queue(0)]} />);
  expect(view.container.querySelector('circle')).toHaveAttribute('stroke-dasharray', '1 1');
  view.rerender(<QueueOverview devices={[]} />);
  expect(view.container).toBeEmptyDOMElement();
});
it('scales waiting events against the peak independently of failed sends', () => {
  const view = render(<QueueBar device={queue(30, 7)} peak={120} />);
  expect(view.container.querySelector('span > span')).toHaveStyle({ width: '25%' });
  expect(screen.getByText('7 failed to send')).toBeVisible();
  view.rerender(<QueueBar device={queue(0)} peak={0} />);
  expect(view.container.querySelector('span > span')).toHaveStyle({ width: '0%' });
  expect(screen.queryByText(/failed to send/)).toBeNull();
  view.rerender(<QueueBar device={queue(null, null)} peak={120} />);
  expect(view.container.querySelector('span > span')).toBeNull();
  expect(screen.getByText('Failure count unknown')).toBeVisible();
});
