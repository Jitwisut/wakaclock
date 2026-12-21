import type { WebGLRenderer } from 'three';

type Context = ReturnType<WebGLRenderer['getContext']>;

const MAX_WAIT_MS = 750;
const SMOOTH_FRAME_MS = 22;
const SMOOTH_FRAMES = 5;

/** Poll on subsequent frames. Never block the JS thread waiting for WebGL. */
export function frameFence(context: Context) {
  if (!('fenceSync' in context)) return null;
  const sync = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) return null;
  const deadline = performance.now() + MAX_WAIT_MS;
  return {
    pending: () =>
      performance.now() < deadline &&
      context.clientWaitSync(sync, 0, 0) === context.TIMEOUT_EXPIRED,
    dispose: () => context.deleteSync(sync),
  };
}

/** A busy GPU can stall several frames after the first draw. Keep the camera at
 * its opening pose until a short run of smooth frames, with a bound for slow displays. */
export function createFrameWarmup() {
  let fence: ReturnType<typeof frameFence> = null;
  let started: number | undefined;
  let last = 0;
  let smooth = 0;
  function dispose() {
    fence?.dispose();
    fence = null;
  }
  return {
    dispose,
    advance(context: Context, now: number) {
      if (started === undefined) {
        started = now;
        last = now;
        fence = frameFence(context);
        return false;
      }
      const gap = now - last;
      last = now;
      if (now - started >= MAX_WAIT_MS) {
        dispose();
        return true;
      }
      if (fence?.pending()) return false;
      dispose();
      smooth = gap <= SMOOTH_FRAME_MS ? smooth + 1 : 0;
      return smooth >= SMOOTH_FRAMES;
    },
  };
}
