'use client';

import { useEffect, useRef, useState } from 'react';

import { PerformanceMonitor } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { EffectComposer, N8AO, TiltShift2, ToneMapping } from '@react-three/postprocessing';
import { type EffectComposer as Composer, ToneMappingMode } from 'postprocessing';
import { PCFShadowMap, WebGLRenderer } from 'three';

import { Desk, Lamp, Monitor, RingClock, RoomGlow, RoomLight } from '../editor/desk';
import { Figures, StoryProjector } from '../editor/figures';
import { RouteHearts } from '../editor/hearts';
import { ScenePicker } from '../editor/pick';
import { CodeFile, Cursors, EditorDirector, Landmarks } from '../editor/scene';
import { setTimeUi, timeMotion } from '../time-store';
import { HotspotProjector } from '../voyage/hotspot-projector';
import { voyage } from '../voyage/state';
import { TOUR } from '../voyage/world-places';

import { createFrameWarmup, frameFence } from './frame-warmup';
import { TimeRig } from './time-rig';

import type { IslandData } from '../editor/island-mesh';
import type { TimeSceneQuality } from '../time-quality';
import type { GLProps } from '@react-three/fiber';
import type { InstancedMesh, Mesh, Object3D } from 'three';

// Give the browser a paint between mounting React, creating the WebGL context
// and sizing its drawing buffer. Fiber still applies the same sRGB / ACES defaults.
const createRenderer: GLProps = async (defaults) => {
  await new Promise(requestAnimationFrame);
  const renderer = new WebGLRenderer({
    ...defaults,
    canvas: defaults.canvas as HTMLCanvasElement,
    alpha: false,
    stencil: false,
  });
  await new Promise(requestAnimationFrame);
  return renderer;
};

// Three computes bounds lazily when sorting the first draw, even for instances
// with frustum culling disabled. Spread those scans across the mounting frames.
function prepareBounds(scene: Object3D) {
  const deadline = performance.now() + 3;
  let complete = true;
  scene.traverseVisible((object) => {
    const mesh = object as Mesh;
    if (!complete || !mesh.geometry) return;
    const target =
      'boundingSphere' in mesh && 'computeBoundingSphere' in mesh
        ? (mesh as InstancedMesh)
        : mesh.geometry;
    if (target.boundingSphere !== null) return;
    target.computeBoundingSphere();
    if (performance.now() >= deadline) complete = false;
  });
  return complete;
}

/** Seconds of motion the scene's clock starts with, so every cycle opens mid-flight. */
const WARM_START_SECONDS = 3600;

function useIslandQueue(detail: number) {
  const queue = useRef<(IslandData | null)[]>([]);
  useEffect(() => {
    const items: (IslandData | null)[] = [];
    queue.current = items;
    let worker: undefined | Worker;
    let timeout: number;
    const stop = () => {
      window.clearTimeout(timeout);
      worker?.terminate();
    };
    const fallback = () => {
      stop();
      // Build only missing islands locally, still at most one per frame.
      while (items.length < TOUR.length) items.push(null);
    };
    try {
      worker = new Worker(new URL('../editor/island.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.addEventListener('message', ({ data }: MessageEvent<IslandData>) => {
        items.push(data);
        if (items.length === TOUR.length) stop();
      });
      worker.addEventListener('error', fallback);
      worker.addEventListener('messageerror', fallback);
      timeout = window.setTimeout(fallback, 4000);
      worker.postMessage({ ids: TOUR, detail });
    } catch {
      fallback();
    }
    return stop;
  }, [detail]);
  return queue;
}

const nextStage = { context: 'desk', desk: 'file', file: 'figures', figures: 'props' } as const;

function useStagedScene(post: boolean, detail: number) {
  const queue = useIslandQueue(detail);
  const [islands, setIslands] = useState<(IslandData | null)[]>([]);
  const [stage, setStage] = useState<'props' | keyof typeof nextStage>('context');
  const warmed = useRef(0);
  /** All shaders compiled: drawing may begin (state, so the effect pass can switch on). */
  const [ready, setReady] = useState(false);
  const composer = useRef<Composer>(null);
  const compiled = useRef(false);
  const compiling = useRef(false);
  const shown = useRef(false);
  const [warmup] = useState(createFrameWarmup);
  const shadowFence = useRef<ReturnType<typeof frameFence>>(null);
  useEffect(
    () => () => {
      warmup.dispose();
      shadowFence.current?.dispose();
      shadowFence.current = null;
    },
    [warmup]
  );

  function withSceneTarget(gl: WebGLRenderer, run: () => void) {
    const previous = gl.getRenderTarget();
    try {
      if (composer.current) gl.setRenderTarget(composer.current.inputBuffer);
      run();
    } finally {
      gl.setRenderTarget(previous);
    }
  }

  function warmPrograms(programs: { getUniforms(): unknown }[]) {
    const deadline = performance.now() + 5;
    while (warmed.current < programs.length) {
      programs[warmed.current++].getUniforms();
      if (performance.now() >= deadline) return false;
    }
    return true;
  }

  // Run after the composer (priority 1), so the fence includes every lens pass.
  useFrame(({ clock, gl }) => {
    if (!ready || shown.current || !warmup.advance(gl.getContext(), performance.now())) return;
    shown.current = true;
    clock.elapsedTime += WARM_START_SECONDS;
    setTimeUi({ sceneStatus: 'ready' });
    voyage.shown = true;
  }, 2);

  useFrame(({ camera, gl, scene }) => {
    if (ready) {
      if (!post) gl.render(scene, camera);
      return;
    }
    if (stage !== 'props') {
      setStage(nextStage[stage]);
      return;
    }
    // Consume at most one result per committed frame, even if the worker got ahead.
    if (islands.length < TOUR.length) {
      prepareBounds(scene);
      if (queue.current.length > islands.length) {
        setIslands(queue.current.slice(0, islands.length + 1));
      }
      return;
    }

    if (shadowFence.current) {
      if (!shadowFence.current.pending()) {
        shadowFence.current.dispose();
        shadowFence.current = null;
        setReady(true);
      }
      return;
    }
    if (compiled.current) {
      // Three defers uniform/attribute discovery to first use. Do those GPU queries
      // before submitting draws, in small batches so the intro can keep painting.
      if (!warmPrograms(gl.info?.programs ?? [])) return;
      // Upload meshes and draw the shadow map separately from the lens's first pass.
      if (composer.current) {
        withSceneTarget(gl, () => gl.render(scene, camera));
        shadowFence.current = frameFence(gl.getContext());
      }
      if (!shadowFence.current) setReady(true);
      return;
    }
    if (compiling.current) return;
    if (!prepareBounds(scene)) return;
    compiling.current = true;
    const finish = () => {
      compiled.current = true;
    };
    // Older three builds and test renderers have no async compile: fall back to drawing.
    const compile = (gl as { compileAsync?: (scene: unknown, camera: unknown) => Promise<unknown> })
      .compileAsync;
    if (!compile) return finish();
    // The lens draws into a linear render target. Compiling for the screen instead
    // produces different shaders and forces another compile during the first draw.
    withSceneTarget(gl, () => {
      void compile.call(gl, scene, camera).then(finish, finish);
    });
  }, 1);
  return { composer, islands, ready, stage };
}

/**
 * The miniature's lens (owner decision 2026-11-15, full tier only): soft ambient occlusion
 * where parts meet, a gentle tilt-shift that softens only the very edges of the frame (the
 * band with the islands and the figurines stays sharp — uv y 0.55 with a wide taper; moved up
 * and softened 2026-11-27 when the owner asked for sharper islands), and the tone mapping the renderer gives up to the pass.
 * The scene and shadow map warm up before the first lens pass. The camera starts moving
 * only once the complete frame has reached the GPU and frame pacing has settled.
 */
function MiniatureLens({ on, composer }: { composer: React.Ref<Composer>; on: boolean }) {
  return (
    <EffectComposer enabled={on} enableNormalPass={false} multisampling={4} ref={composer}>
      <N8AO
        aoRadius={2.6}
        color="#120c08"
        distanceFalloff={1.2}
        halfRes
        intensity={2.4}
        quality="medium"
      />
      <TiltShift2 blur={0.035} end={[1, 0.55]} start={[0, 0.55]} taper={0.95} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
    </EffectComposer>
  );
}

/**
 * In on-demand mode, asks for a frame whenever something could change the picture: a
 * scroll, the pointer, a resize, or an animation that has not come to rest yet.
 */
function Invalidator() {
  const { invalidate } = useThree();
  useFrame(() => {
    const m = timeMotion;
    const settling =
      Math.abs(m.target - m.current) > 1e-4 ||
      Math.abs(m.dayTarget - m.dayCurrent) > 1e-4 ||
      m.warp > 1e-3 ||
      Math.abs(m.handSpeed) > 0.5 ||
      (m.collapse > 0 && m.collapse < 1) ||
      m.wake < 1;
    if (settling) invalidate();
  });
  useEffect(() => {
    const wake = () => invalidate();
    for (const type of ['scroll', 'pointermove', 'resize'] as const) {
      window.addEventListener(type, wake, { passive: true });
    }
    return () => {
      for (const type of ['scroll', 'pointermove', 'resize'] as const) {
        window.removeEventListener(type, wake);
      }
    };
  }, [invalidate]);
  return null;
}

function Scene({ quality }: { quality: TimeSceneQuality }) {
  const post = quality.bloom;
  const { composer, islands, ready, stage } = useStagedScene(post, quality.islandDetail);
  return (
    <>
      <TimeRig parallax={quality.parallax} />
      <EditorDirector />
      <Invalidator />
      <RoomLight stops={TOUR.length} />
      <ScenePicker />
      {stage !== 'context' ? (
        <>
          <Lamp shadows={quality.shadows} sharp={quality.bloom} />
          <RoomGlow />
          <Desk />
        </>
      ) : null}
      {stage !== 'context' && stage !== 'desk' ? <CodeFile /> : null}
      {stage === 'figures' || stage === 'props' ? (
        <>
          <Cursors />
          <Figures />
          <RouteHearts />
        </>
      ) : null}
      {islands.length > 0 ? (
        <Landmarks
          detail={quality.islandDetail}
          islands={islands}
          particles={quality.fxParticles}
        />
      ) : null}
      {stage === 'props' ? (
        <>
          <RingClock stops={TOUR.length} />
          <Monitor />
        </>
      ) : null}
      <HotspotProjector />
      <StoryProjector />
      {post && stage !== 'context' ? <MiniatureLens composer={composer} on={ready} /> : null}
    </>
  );
}

/**
 * The lowest pixel ratio the performance monitor may drop to. On a high-density screen the
 * full tier never goes below 1.5: at 1 or 1.25 the token bars' edges and the glyphs went
 * visibly soft (owner asked for a sharper scene, 2026-11-15).
 */
export function dprFloor(maxDpr: number, deviceRatio = globalThis.devicePixelRatio ?? 1) {
  if (maxDpr < 2 || deviceRatio < 2) return 1;
  return 1.5;
}

/**
 * The editor world (owner decision 2026-11-15): one enormous source file seen as a landscape,
 * travelled with the cursor. Loaded with `next/dynamic` after first paint, so none of
 * three.js is on the critical path. No text is drawn anywhere in the scene.
 */
export default function TimeCanvas({
  mode,
  quality,
}: {
  mode: 'always' | 'demand';
  quality: TimeSceneQuality;
}) {
  const [factor, setFactor] = useState(1);
  const dpr = Math.max(dprFloor(quality.maxDpr), 1 + factor * (quality.maxDpr - 1));

  return (
    <Canvas
      camera={{ fov: 38, near: 0.1, far: 4000, position: [26, 7, 34] }}
      dpr={dpr}
      frameloop={mode}
      gl={createRenderer}
      // Three replaces the removed PCFSoft mode with PCF at draw time. Match it
      // during compileAsync too, or all shadow receivers compile twice.
      shadows={quality.shadows ? { type: PCFShadowMap } : false}
    >
      {/* Lowers the resolution only if the device cannot hold the frame rate, in a few
          coarse steps: every change reallocates the drawing buffer, which is itself a hitch. */}
      <PerformanceMonitor
        bounds={() => [40, 58]}
        factor={1}
        flipflops={2}
        onChange={({ factor: next }) => setFactor(Math.round(next * 4) / 4)}
        onFallback={() => setFactor(0.5)}
      />
      <Scene quality={quality} />
    </Canvas>
  );
}
