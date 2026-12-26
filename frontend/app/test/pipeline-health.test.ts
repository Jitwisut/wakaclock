import { expect, it } from 'vitest';
import {
  assessPipeline,
  pipelineTransitionKey,
  type PipelineStage,
} from '@/lib/wakaclock/pipeline-health';
const now = Date.UTC(2026, 9, 1);
const stage: PipelineStage = {
  adapter_id: 'codex',
  error_code: null,
  execution_surface: 'extension',
  failure_count: 0,
  last_observed_at: new Date(now).toISOString(),
  oldest_pending_at: null,
  pending: 0,
  stage: 'capture',
  status: 'observed',
  version: '1',
};
it.each([
  [300, 'pending'],
  [301, 'warning'],
  [1800, 'warning'],
  [1801, 'critical'],
] as const)('classifies backlog age %i seconds as %s', (age, state) => {
  const queue = {
    ...stage,
    pending: 1,
    oldest_pending_at: new Date(now - 1000 * age).toISOString(),
  };
  expect(assessPipeline([stage, queue], now)).toEqual({ stage: queue, state });
});
it('does not infer completeness from an empty queue without valid observations', () => {
  for (const fields of [
    { last_observed_at: null },
    { last_observed_at: new Date(now + 301000).toISOString() },
    { status: 'other' },
    { pending: null },
    { status: 'unresolved' },
  ])
    expect(assessPipeline([{ ...stage, ...fields }], now).state).toBe('unknown');
  expect(assessPipeline([stage], now).state).toBe('complete');
  expect(assessPipeline([{ ...stage, status: 'pending' }], now).state).toBe('pending');
  expect(pipelineTransitionKey(undefined)).toBe(pipelineTransitionKey([]));
  expect(pipelineTransitionKey([stage])).toBe(pipelineTransitionKey([{ ...stage, pending: 4 }]));
});
