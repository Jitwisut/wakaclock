import ReactThreeTestRenderer from '@react-three/test-renderer';
import { Mesh, Points, RepeatWrapping } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  Desk,
  Lamp,
  Monitor,
  RingClock,
  RoomGlow,
  RoomLight,
  demoMinute,
} from '@/components/marketing/time/editor/desk';
import { Figures, StoryProjector, figureHeads } from '@/components/marketing/time/editor/figures';
import { RouteHearts } from '@/components/marketing/time/editor/hearts';
import { ScenePicker, clickIsForScene } from '@/components/marketing/time/editor/pick';
import { endDay, resetDay } from '@/components/marketing/time/editor/play';
import {
  CodeFile,
  Cursors,
  EditorDirector,
  Landmarks,
} from '@/components/marketing/time/editor/scene';
import { Dust, Heartbeats } from '@/components/marketing/time/scene/heartbeats';
import { TimeRig } from '@/components/marketing/time/scene/time-rig';
import { generateDemoDays } from '@/components/marketing/time/time-data';
import { resetTimeUi, setTimeUi, timeMotion } from '@/components/marketing/time/time-store';
import { PlaceEffects } from '@/components/marketing/time/voyage/place-fx';
import { Dolphins, Gulls, Route, Whale } from '@/components/marketing/time/voyage/sea-life';
import { resetVoyage, voyage } from '@/components/marketing/time/voyage/state';
import { deckTexture, hullTexture, sailTexture } from '@/components/marketing/time/voyage/textures';
import { TOUR } from '@/components/marketing/time/voyage/world-places';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetTimeUi();
  resetVoyage();
  resetDay();
});

it('keeps the desk clock, figures and islands in sync through a tour and restart', async () => {
  timeMotion.world = true;
  const renderer = await ReactThreeTestRenderer.create(
    <>
      <EditorDirector />
      <ScenePicker />
      <RoomLight stops={TOUR.length} />
      <Desk />
      <Lamp shadows sharp />
      <Monitor />
      <RingClock stops={TOUR.length} />
      <RoomGlow />
      <CodeFile />
      <Cursors />
      <Figures />
      <RouteHearts />
      <StoryProjector />
      <Landmarks islands={TOUR.map(() => null)} detail={0.6} particles={12} />
    </>
  );
  try {
    for (const tour of [0, 0.5, 1, 3, TOUR.length]) {
      const place = TOUR[tour - 1] ?? '';
      Object.assign(timeMotion, { tour, place, at: place, chart: !tour, visited: place });
      await renderer.advanceFrames(3, 0.05);
      expect(timeMotion.hand).toBe(demoMinute(tour, TOUR.length));
      expect(voyage.reached).toBe(tour);
      if (place) expect(voyage.fxPlace).toBe(place);
      expect(figureHeads.dev.distanceTo(figureHeads.bot)).toBeGreaterThan(0);
    }
    expect(renderer.scene.findAll((node) => node.instance instanceof Mesh).length).toBeGreaterThan(
      100
    );
    resetDay();
    await renderer.advanceFrames(1, 0.05);
    expect(voyage.reached).toBe(0);
  } finally {
    await renderer.unmount();
  }
});

it('updates particle positions and camera motion as the story advances', async () => {
  const renderer = await ReactThreeTestRenderer.create(
    <>
      <TimeRig parallax />
      <Heartbeats slices={generateDemoDays(2)} count={20} />
      <Dust count={10} days={2} interactive />
      <Route />
      <Dolphins />
      <Whale />
      <Gulls />
      <PlaceEffects particles={10} />
    </>
  );
  try {
    await renderer.advanceFrames(2, 0.05);
    const points = renderer.scene.findAll((node) => node.instance instanceof Points)[0]
      .instance as Points;
    const positions = points.geometry.getAttribute('position');
    const before = Array.from(positions.array);
    timeMotion.target = 2;
    voyage.time = 5;
    voyage.fxPlace = 'lighthouse';
    voyage.fxOn = 1;
    await renderer.advanceFrames(10, 0.05);
    expect(timeMotion.current).toBeGreaterThan(0);
    expect(Array.from(positions.array)).not.toEqual(before);
    expect(Array.from(positions.array).every(Number.isFinite)).toBe(true);
  } finally {
    await renderer.unmount();
  }
});

it('keeps text and controls out of the scene picker', () => {
  for (const tag of ['button', 'p', 'a', 'input'])
    expect(clickIsForScene(document.createElement(tag))).toBe(false);
  expect(clickIsForScene(document.createElement('canvas'))).toBe(true);
});

it('paints the three ship surfaces and tiles the hull along its length', () => {
  let painted = 0;
  const context = {
    fillRect: () => {
      painted++;
    },
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D
  );
  const hull = hullTexture();
  expect(hull.wrapS).toBe(RepeatWrapping);
  for (const create of [() => hull, deckTexture, sailTexture]) {
    const texture = create();
    expect(painted).toBeGreaterThan(0);
    painted = 0;
    texture.dispose();
  }
});

it('projects both speakers while switching between portrait tour, chart and daylight views', async () => {
  const context = {
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D
  );
  const host = document.createElement('div');
  host.innerHTML =
    '<div class="tx-story-bubble"></div><div class="tx-world-card"></div><div class="tx-world-compass"></div>';
  document.body.append(host);
  const bubble = host.querySelector<HTMLElement>('.tx-story-bubble')!;
  setTimeUi({ sceneStatus: 'ready' });
  const renderer = await ReactThreeTestRenderer.create(
    <>
      <color attach="background" args={['white']} />
      <fog attach="fog" args={['white', 1, 100]} />
      <TimeRig parallax={false} />
      <RoomLight stops={TOUR.length} />
      <Desk />
      <Monitor />
      <Figures />
      <StoryProjector />
      <Whale />
      <Dolphins />
      <Gulls />
    </>,
    { width: 390, height: 844 }
  );
  try {
    expect(context.fillRect).toHaveBeenCalled();
    for (const [i, place] of TOUR.entries()) {
      bubble.dataset.speaker = i % 2 ? 'bot' : 'dev';
      Object.assign(timeMotion, {
        world: true,
        tour: i + 1,
        tourTarget: i + 1,
        at: place,
        place,
        chart: i === 0,
      });
      voyage.time = i * 26 + (i % 3) * 3;
      await renderer.advanceFrames(2, 0.05);
      for (const variable of ['--sx', '--sy', '--tail'])
        expect(bubble.style.getPropertyValue(variable)).toMatch(/^-?[\d.]+px$/);
      if (!i)
        for (const element of Array.from(host.children).slice(1))
          vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 0, 150, 100));
    }
    endDay();
    Object.assign(timeMotion, { world: false, dayCurrent: 0.8, dayTarget: 1 });
    await renderer.advanceFrames(2, 0.05);
    expect(timeMotion.dayCurrent).toBeGreaterThan(0.8);
  } finally {
    await renderer.unmount();
    host.remove();
  }
});
