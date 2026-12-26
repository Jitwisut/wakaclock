import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  BillingHeading,
  TeamMix,
  TeamSurface,
  TrialSeats,
} from '@/app/dashboard/(auth)/wakaclock/teams/components/team-visuals';

const preset = vi.hoisted(() => vi.fn(() => 'cinema'));
vi.mock('@/components/active-theme', () => ({ useActivePreset: preset }));

function metrics(items: (number | null)[]) {
  return (
    <TeamSurface>
      <TeamMix
        title="Metrics"
        items={items}
        group={(v) => (v === null ? 'missing' : 'reported')}
        labels={{ reported: 'With value', missing: 'Unavailable' }}
      />
    </TeamSurface>
  );
}
it('keeps zero distinct from missing, clears stale counts when data disappears', () => {
  const view = render(metrics([0, null, 1]));
  expect(screen.getByText('With value').nextElementSibling).toHaveTextContent('2');
  expect(screen.getByText('Unavailable').nextElementSibling).toHaveTextContent('1');
  view.rerender(metrics([]));
  expect(screen.queryByRole('figure')).toBeNull();
});
it('distinguishes preview, saved capacity and excess seats', () => {
  const seats = (used: number, capacity: number | null, preview: boolean) => (
    <TeamSurface>
      <TrialSeats used={used} capacity={capacity} preview={preview} />
    </TeamSurface>
  );
  const view = render(seats(4, 10, true));
  expect(screen.getByText(/preview only/)).toBeInTheDocument();
  expect(screen.getByText('Unassigned').nextElementSibling).toHaveTextContent('6');
  view.rerender(seats(13, 10, false));
  expect(screen.getByText('Over capacity').nextElementSibling).toHaveTextContent('3');
  expect(screen.queryByText(/preview only/)).toBeNull();
  view.rerender(seats(3, null, false));
  expect(screen.queryByRole('figure')).toBeNull();
});
it('leaves Classic panels without extra charts', () => {
  preset.mockReturnValueOnce('classic');
  render(metrics([0, 1]));
  expect(screen.queryByRole('figure')).toBeNull();
});
it('labels the two billing contexts and collects unexpected categories under Other', () => {
  render(
    <TeamSurface>
      <BillingHeading trial />
      <BillingHeading />
      <TeamMix
        title="Counts"
        items={['unknown']}
        group={(item) => item}
        labels={{ known: 'Known' }}
      />
    </TeamSurface>
  );
  expect(screen.getByText('Trial & seats')).toBeVisible();
  expect(screen.getByText('Billing account')).toBeVisible();
  expect(screen.getByText('Other').nextElementSibling).toHaveTextContent('1');
});
