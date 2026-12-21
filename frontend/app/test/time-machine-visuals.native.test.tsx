import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TimeMachinePlayer } from '@/components/wakaclock/analytics/time-machine.native';
import type { ReplayResponse, ReplaySegment } from '@/lib/wakaclock/analytics';

const START = 1_785_542_400; // 2026-08-01T00:00:00Z

function segment(start: number, end: number, overrides: Partial<ReplaySegment> = {}) {
  return {
    actor_type: 'human',
    branch: 'main',
    category: 'coding',
    end: START + end,
    language: 'Rust',
    project: 'AtoAxis',
    project_id: 'project-a',
    source: 'editor',
    start: START + start,
    ...overrides,
  } satisfies ReplaySegment;
}

const segments = [
  segment(0, 600),
  segment(3000, 3400, { actor_type: 'ai_verified', source: 'ai' }),
];
function replay(overrides: Partial<ReplayResponse> = {}): ReplayResponse {
  return {
    ai_sessions: [{ agent: 'claude-code', end: START + 3400, model: null, start: START + 3000 }],
    ai_sessions_status: 'available',
    applied_filters: {
      category: null,
      editor: null,
      language: null,
      operating_system: null,
      project_id: null,
      source: null,
    },
    filter_options: {
      categories: [],
      editors: [],
      languages: [{ key: 'Rust', name: 'Rust', total_seconds: 1000 }],
      operating_systems: [],
      projects: [],
    },
    generated_at: '2026-08-02T00:00:00Z',
    range: { days_included: 1, end: '2026-08-01', start: '2026-08-01', timezone: 'UTC' },
    schema_version: 1,
    segments,
    summary: {
      ai_seconds: 400,
      human_seconds: 600,
      other_seconds: 0,
      total_seconds: 1000,
    },
    ...overrides,
  };
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const worked = () => screen.getByText('Worked time', { selector: 'dt' }).nextElementSibling;

it('pauses on transport jumps and preserves the worked total at either boundary', () => {
  render(<TimeMachinePlayer data={replay()} />);
  const slider = screen.getByRole('slider');
  expect(slider).toHaveAttribute('max', '1000');
  const initial = worked()?.textContent;
  click('Jump to start');
  expect(worked()).toHaveTextContent('0s');
  click('4x');
  click('Play');
  expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  click('Jump to end');
  expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  expect(slider).toHaveValue('1000');
  expect(worked()?.textContent).toBe(initial);
  expect(screen.getByRole('button', { name: '4x' })).toHaveAttribute('aria-pressed', 'true');
});

it('keeps the activity strip while scrubbing across skipped time', () => {
  const { container } = render(<TimeMachinePlayer data={replay()} />);
  const columns = () => container.querySelectorAll('[aria-hidden="true"] > span[data-actor]');
  const strip = columns();
  expect(strip).toHaveLength(120);
  const slider = screen.getByRole('slider');
  fireEvent.change(slider, { target: { value: '540' } });
  expect(screen.queryByText(/AI session:/)).toBeNull();
  fireEvent.change(slider, { target: { value: '720' } });
  expect(slider.getAttribute('aria-valuetext')).toContain('00:52');
  expect(worked()).toHaveTextContent('12m');
  expect(screen.getByText(/AI session:/)).toHaveTextContent('claude-code');
  expect(columns()[0]).toBe(strip[0]);
});
