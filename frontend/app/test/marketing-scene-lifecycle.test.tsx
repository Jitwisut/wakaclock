import { useFrame, type RootState } from '@react-three/fiber';
import ReactThreeTestRenderer from '@react-three/test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  Desk,
  Lamp,
  Monitor,
  RingClock,
  RoomGlow,
  RoomLight,
} from '@/components/marketing/time/editor/desk';
import { Figures } from '@/components/marketing/time/editor/figures';
import { RouteHearts } from '@/components/marketing/time/editor/hearts';
import { ScenePicker, registerPick } from '@/components/marketing/time/editor/pick';
import { resetDay } from '@/components/marketing/time/editor/play';
import { CodeFile, Cursors, Landmarks } from '@/components/marketing/time/editor/scene';
import { IntelligenceCore } from '@/components/marketing/time/scene/core';
import { Galaxy } from '@/components/marketing/time/scene/galaxy';
import { Dust, Heartbeats } from '@/components/marketing/time/scene/heartbeats';
import { TimeTunnel } from '@/components/marketing/time/scene/tunnel';
import { generateDemoDays } from '@/components/marketing/time/time-data';
import { resetTimeUi, timeMotion } from '@/components/marketing/time/time-store';
import { AiWind, Spray, VoyageLights } from '@/components/marketing/time/voyage/director';
import { Ocean, SkyDome } from '@/components/marketing/time/voyage/environment';
import { Islands } from '@/components/marketing/time/voyage/islands';
import { ChipLog, Helm, Lanterns } from '@/components/marketing/time/voyage/log-props';
import { PlaceEffects } from '@/components/marketing/time/voyage/place-fx';
import { Dolphins, Gulls, Route, Whale } from '@/components/marketing/time/voyage/sea-life';
import { Ship } from '@/components/marketing/time/voyage/ship';
import { resetVoyage } from '@/components/marketing/time/voyage/state';
import { Wake } from '@/components/marketing/time/voyage/wake';
import { TOUR } from '@/components/marketing/time/voyage/world-places';
const slices = generateDemoDays(2);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetDay();
  resetTimeUi();
  resetVoyage();
});

const scenes = [
  [
    'editor',
    <>
      <RoomLight stops={TOUR.length} />
      <Lamp shadows={false} sharp={false} />
      <Desk />
      <Monitor />
      <RingClock stops={TOUR.length} />
      <RoomGlow />
      <CodeFile />
      <Cursors />
      <Figures />
      <RouteHearts />
      <Landmarks islands={TOUR.map(() => null)} detail={1} particles={8} />
    </>,
  ],
  [
    'timeline',
    <>
      <IntelligenceCore debris={20} shell />
      <TimeTunnel days={2} maxPulses={20} slices={slices} />
      <Galaxy slices={slices} maxNodes={20} />
      <Dust count={10} days={2} interactive={false} />
      <Heartbeats count={10} slices={slices} />
    </>,
  ],
  [
    'voyage',
    <>
      <VoyageLights shadows={false} />
      <SkyDome />
      <Ocean segments={8} />
      <Wake />
      <ChipLog slices={slices} />
      <Ship>
        <Helm slices={slices} />
        <Lanterns />
      </Ship>
      <Islands slices={slices} />
      <Spray count={8} />
      <AiWind count={8} />
      <Route />
      <Dolphins />
      <Whale />
      <Gulls />
      <PlaceEffects particles={10} />
    </>,
  ],
] as const;
it.each(scenes)(
  'releases %s subscriptions and tolerates an already queued frame after navigation',
  async (name, scene) => {
    let root!: RootState;
    function Probe() {
      useFrame((state) => {
        root = state;
      });
      return null;
    }
    timeMotion.world = name !== 'timeline';
    const renderer = await ReactThreeTestRenderer.create(
      <>
        <Probe />
        {scene}
      </>
    );
    try {
      for (const progress of [0, 1.5, 3, 5]) {
        timeMotion.current = progress;
        await renderer.advanceFrames(1, 0.05);
      }
      // Take the same snapshot a render loop takes before dispatching a frame.
      const pending = root.internal.subscribers.map(({ ref }) => ref.current);
      expect(pending.length).toBeGreaterThan(1);
      await renderer.update(<Probe />);
      expect(root.internal.subscribers).toHaveLength(1);
      expect(root.scene.children).toHaveLength(0);
      for (const frame of pending) frame(root, 0.016);
      expect(root.scene.children).toHaveLength(0);
    } finally {
      await renderer.unmount();
    }
    expect(root.internal.subscribers).toHaveLength(0);
  }
);

it('picks the nearest object only inside a measurable canvas and releases pointer listeners', async () => {
  let root!: RootState;
  function Target() {
    useFrame((state) => {
      root = state;
    });
    return (
      <mesh>
        <boxGeometry />
        <meshBasicMaterial />
      </mesh>
    );
  }
  const renderer = await ReactThreeTestRenderer.create(
    <>
      <Target />
      <ScenePicker />
    </>
  );
  await renderer.advanceFrames(1, 0.05);
  const tap = vi.fn();
  const release = registerPick(root.scene.children[0], tap);
  const bounds = vi.spyOn(root.gl.domElement, 'getBoundingClientRect');
  const send = (type: string, x = 100, target: HTMLElement = document.body) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 100 }));
  let tick!: FrameRequestCallback;
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      tick = callback;
      return 1;
    })
  );
  try {
    for (const size of [
      [0, 200],
      [200, 0],
    ]) {
      bounds.mockReturnValue(new DOMRect(0, 0, ...size));
      send('click');
    }
    expect(tap).not.toHaveBeenCalled();
    bounds.mockReturnValue(new DOMRect(0, 0, 200, 200));
    root.camera.updateMatrixWorld();
    send('click');
    expect(tap).toHaveBeenCalledOnce();
    send('pointermove');
    send('pointermove');
    tick(1);
    expect(document.documentElement.style.cursor).toBe('pointer');
    release();
    send('click');
    send('pointermove');
    tick(2);
    expect(document.documentElement.style.cursor).toBe('');
  } finally {
    release();
    await renderer.unmount();
  }
  bounds.mockClear();
  send('click');
  expect(bounds).not.toHaveBeenCalled();
});
