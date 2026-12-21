import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { EventTimeline, Meter, TimeChart } from '@/components/wakaclock/work-session-visuals';
import { receiptFixture } from './fixtures/work-session';

it('shows zero usage as an empty track and omits unreported values', () => {
  const { container, rerender } = render(<Meter value={0} peak={0} />);
  expect(container.querySelector('span span')).toHaveStyle({ width: '0%' });
  rerender(<Meter peak={12} value={3} />);
  expect(container.querySelector('span span')).toHaveStyle({ width: '25%' });
  rerender(<Meter peak={12} value={null} />);
  expect(container).toBeEmptyDOMElement();
});

it('uses the reported combined time without adding overlapping intervals', () => {
  const { container, rerender } = render(
    <TimeChart
      time={{
        ...receiptFixture.time,
        agent_execution_seconds: 10,
        overlap_seconds: 5,
        combined_observed_seconds: 20,
      }}
    />
  );
  expect(screen.getByText('20.0 seconds')).toBeVisible();
  expect(
    Array.from(container.querySelectorAll<HTMLElement>('dd span span'), (el) => el.style.width)
  ).toEqual(['75%', '50%', '25%', '100%']);
  rerender(<TimeChart time={receiptFixture.time} />);
  expect(screen.getAllByText('Not available')).toHaveLength(3);
  expect(container.querySelectorAll('dd span span')).toHaveLength(1);
});

it('groups large charts but allows every loaded operation to be selected', () => {
  const events = Array.from({ length: 201 }, (_, i) => ({
    event_id: String(i),
    lines_added: i < 4 ? null : i,
    lines_deleted: null,
  }));
  const seek = vi.fn();
  const { container, rerender } = render(
    <EventTimeline index={0} events={events} more seek={seek} />
  );
  const slider = screen.getByRole('slider', { name: 'Seek loaded events' });
  expect(container.querySelectorAll('i').length).toBeLessThanOrEqual(64);
  expect(container.querySelectorAll('[data-missing=true]')).toHaveLength(1);
  expect(slider).toHaveAttribute('max', '201');
  fireEvent.change(slider, { target: { value: '174' } });
  expect(seek).toHaveBeenCalledWith(173);
  rerender(<EventTimeline index={0} events={events.slice(0, 1)} more={false} seek={seek} />);
  expect(slider).toBeDisabled();
  expect(screen.queryByText('More available')).toBeNull();
});
