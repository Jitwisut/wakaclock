import { act } from '@react-three/fiber';
import ReactThreeTestRenderer from '@react-three/test-renderer';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import TimeCanvas, { dprFloor } from '@/components/marketing/time/scene/time-canvas';
import { QUALITY_TIERS } from '@/components/marketing/time/time-quality';
import { getTimeUi, resetTimeUi } from '@/components/marketing/time/time-store';
import { resetVoyage, voyage } from '@/components/marketing/time/voyage/state';
import { TOUR } from '@/components/marketing/time/voyage/world-places';

// The test renderer already owns a Fiber root. Keep the real scene and its frame
// subscribers, replacing only the browser Canvas and GPU-dependent operations.
const gpu = vi.hoisted(() => ({ render: vi.fn(), compileAsync: vi.fn() }));
vi.mock('@react-three/fiber', async (original) => {
  const fiber = await original<typeof import('@react-three/fiber')>();
  function Canvas({ children }: { children: ReactNode }) {
    const gl = fiber.useThree((state) => state.gl);
    Object.assign(gl, gpu);
    return children;
  }
  return { ...fiber, Canvas };
});
vi.mock('@react-three/drei', () => ({ PerformanceMonitor: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetTimeUi();
  resetVoyage();
});

it('preserves the sharpness floor only on dense displays with a full DPR budget', () => {
  expect(dprFloor(2, 2)).toBe(1.5);
  expect(dprFloor(1.5, 2)).toBe(1);
  expect(dprFloor(2, 1)).toBe(1);
});

it('builds locally after a worker error and displays the scene even if shader warmup rejects', async () => {
  const terminate = vi.fn();
  class FailedWorker extends EventTarget {
    terminate = terminate;
    postMessage() {
      this.dispatchEvent(new Event('error'));
    }
  }
  vi.stubGlobal('Worker', FailedWorker);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  gpu.compileAsync.mockRejectedValue(new Error('compile unavailable'));
  const renderer = await ReactThreeTestRenderer.create(
    <TimeCanvas mode="always" quality={QUALITY_TIERS.low} />
  );
  try {
    expect(terminate).toHaveBeenCalled();
    for (let step = 0; step < TOUR.length + 4; step++) {
      await act(async () => {
        await renderer.advanceFrames(1, 0.016);
      });
      expect(gpu.render).not.toHaveBeenCalled();
    }
    for (let step = 0; step < 60 && !voyage.shown; step++) {
      await act(async () => {
        await renderer.advanceFrames(1, 0.016);
      });
    }
    expect(gpu.compileAsync).toHaveBeenCalledOnce();
    expect(gpu.render).toHaveBeenCalled();
    expect(getTimeUi().sceneStatus).toBe('ready');
    expect(voyage.shown).toBe(true);
  } finally {
    await renderer.unmount();
  }
});
