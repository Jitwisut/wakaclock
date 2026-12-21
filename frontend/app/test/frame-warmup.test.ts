import { describe, expect, it, vi } from 'vitest';

import { createFrameWarmup } from '@/components/marketing/time/scene/frame-warmup';

function gpu() {
  const sync = {};
  return {
    SYNC_GPU_COMMANDS_COMPLETE: 1,
    TIMEOUT_EXPIRED: 2,
    fenceSync: vi.fn(() => sync),
    clientWaitSync: vi.fn(() => 2),
    deleteSync: vi.fn(),
  };
}

describe('homepage first frame', () => {
  it('polls without blocking, then restarts the smooth run after a hitch', () => {
    const gl = gpu();
    const warmup = createFrameWarmup();
    const frame = (now: number) => warmup.advance(gl as unknown as WebGL2RenderingContext, now);
    for (let t = 0; t <= 160; t += 16) expect(frame(t)).toBe(false);
    expect(gl.clientWaitSync).toHaveBeenCalledWith(gl.fenceSync.mock.results[0].value, 0, 0);
    gl.clientWaitSync.mockReturnValue(3);
    for (const t of [176, 192, 208, 224, 320, 336, 352, 368, 384]) expect(frame(t)).toBe(false);
    expect(frame(400)).toBe(true);
    warmup.dispose();
    expect(gl.deleteSync).toHaveBeenCalledTimes(1);
  });

  it('releases a pending fence on unmount or timeout', () => {
    for (const timeout of [true, false]) {
      const gl = gpu();
      const warmup = createFrameWarmup();
      const context = gl as unknown as WebGL2RenderingContext;
      expect(warmup.advance(context, 0)).toBe(false);
      if (timeout) expect(warmup.advance(context, 800)).toBe(true);
      warmup.dispose();
      expect(gl.deleteSync).toHaveBeenCalledTimes(1);
    }
  });

  it('can reveal without sync support on a slower display', () => {
    const warmup = createFrameWarmup();
    const context = {} as WebGLRenderingContext;
    expect(warmup.advance(context, 0)).toBe(false);
    expect(warmup.advance(context, 33)).toBe(false);
    expect(warmup.advance(context, 800)).toBe(true);
  });
});
