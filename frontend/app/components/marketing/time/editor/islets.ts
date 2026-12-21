import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { seededRandom } from '../time-data';

import { GUTTER_RIGHT, ISLAND_TOP, LANDMARK_X } from './file-plan';
import { floatingRock, ISLAND_RADIUS } from './island';
import { atFineness, cone, lump, post, rod } from './model-kit';

import type { BufferGeometry } from 'three';

/** The island's turn in the world (see Landmarks): its +x points this far from the file. */
const ISLAND_TURN = 0.5;

/** Whether a direction on the island points into the file (world +x): clouds keep off it. */
export function overFile(angle: number) {
  return Math.cos(angle - ISLAND_TURN) > 0.35;
}

/** Whether a point on the island (local x, z) lies over the file or its line numbers. */
export function overCode(x: number, z: number) {
  const worldX = LANDMARK_X + x * Math.cos(ISLAND_TURN) + z * Math.sin(ISLAND_TURN);
  return worldX > GUTTER_RIGHT - 4;
}

export interface Islet {
  at: [number, number, number];
  hut: boolean;
  lantern: boolean;
  size: number;
}

export function isletPlan(seed: number, detail: number): Islet[] {
  const random = seededRandom(seed * 11 + 5);
  const count = Math.round(1 + 3 * detail);
  const islets: Islet[] = [];
  for (let index = 0; index < count * 3 && islets.length < count; index += 1) {
    const angle = Math.PI * (0.7 + random() * 1.6);
    if (overFile(angle)) continue;
    const reach = ISLAND_RADIUS + 5 + random() * 7;
    if (overCode(Math.cos(angle) * (reach + 3), Math.sin(angle) * (reach + 3))) continue;
    islets.push({
      at: [Math.cos(angle) * reach, ISLAND_TOP + 1 + random() * 9, Math.sin(angle) * reach],
      size: 1.4 + random() * 1.6,
      hut: random() > 0.55,
      lantern: random() > 0.25,
    });
  }
  return islets;
}

/** One small floating rock: a grassy cap, a rock cone, a tree or a hut, maybe a lantern. */
function buildIslet(islet: Islet, seed: number) {
  const random = seededRandom(seed);
  const body: BufferGeometry[] = [];
  const glow: BufferGeometry[] = [];
  const s = islet.size;
  // The same sculpted rock as the islands', in miniature: turf lip, strata, a rounded tip.
  body.push(
    floatingRock({
      depth: 2.65 * s,
      lean: 0,
      phase: (seed * 0.37) % (Math.PI * 2),
      radius: s,
      seed,
      top: 0,
    }).geometry
  );
  if (islet.hut) {
    body.push(post(0.45 * s, 0.5 * s, 0.6 * s, [0, 0, 0], '#cdbf9f', 6));
    body.push(cone(0.65 * s, 0.6 * s, [0, 0.6 * s, 0], '#8a4f3c', 6));
  } else {
    body.push(post(0.08 * s, 0.12 * s, 0.6 * s, [0.2, 0, 0], '#4a3628', 5));
    body.push(lump(0.5 * s, [0.2, 0.9 * s, 0], '#3f5d48', 1.1));
  }
  if (islet.lantern) {
    const length = 2 + random() * 2.5;
    const bottom = -0.45 * s - 2.2 * s * 0.6;
    // A chain of links, then the lantern.
    for (let link = 0; link < 4; link += 1) {
      const y0 = bottom - (link / 4) * length;
      const y1 = bottom - ((link + 1) / 4) * length + 0.05;
      body.push(rod([0, y0, 0], [0, y1, 0], 0.04, '#4b4540'));
    }
    const y = bottom - length;
    body.push(cone(0.28, 0.25, [0, y - 0.05, 0], '#4b4540', 6));
    glow.push(post(0.2, 0.22, 0.42, [0, y - 0.5, 0], '#f2c27a', 6));
  }
  for (const part of [...body, ...glow]) part.translate(...islet.at);
  return { body, glow };
}

export function buildIslets(seed: number, detail: number) {
  const islets = isletPlan(seed, detail);
  const body: BufferGeometry[] = [];
  const lights: BufferGeometry[] = [];
  atFineness(detail, () => {
    for (const [index, islet] of islets.entries()) {
      const built = buildIslet(islet, seed * 31 + index);
      body.push(...built.body);
      lights.push(...built.glow);
    }
  });
  const merge = (parts: BufferGeometry[]) => {
    if (parts.length === 0) return null;
    const merged = mergeGeometries(parts, false) as BufferGeometry;
    for (const part of parts) part.dispose();
    return merged;
  };
  return { body: merge(body), glow: merge(lights) };
}
