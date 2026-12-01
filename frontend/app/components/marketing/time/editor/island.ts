import {
  BufferGeometry,
  CircleGeometry,
  Color,
  Float32BufferAttribute,
  PlaneGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { seededRandom } from '../time-data';

import { ISLAND_TOP } from './file-plan';
import {
  around,
  atFineness,
  cone,
  creased,
  drip,
  fbm3,
  finish,
  lump,
  noise3,
  post,
  rows,
  solid,
  strand,
} from './model-kit';

/**
 * The floating island every landmark stands on. First built 2026-11-15 as a grassy cap over a
 * tapering rock; rebuilt 2026-11-27 (owner: bigger, far more detailed, like a sky island) —
 * 40% wider, with a cliff of stacked strata and hanging rock, roots and vines trailing from
 * the rim, a mix of trees, and a pond whose stream runs off the edge as a waterfall (the
 * falling water itself is drawn in sky.tsx). Resculpted 2026-12-01 (owner: "tidier, sharp,
 * beautiful, not faceted"): the turf, earth and strata are one continuous surface with a
 * rounded turf lip, crisp ledges between the strata and smoothly eroded faces, the hanging
 * rock is rounded drips and the roots and vines are curved strands. Still one mesh with
 * vertex colours per island, in the site's muted dusk tones: nothing here glows.
 */

/** Radius of the island's grassy top (1.4 × the first build's 12.5). */
export const ISLAND_RADIUS = 17.5;
/** How far down the island's rock reaches below its grass (m): earth, then four strata. */
export const ISLAND_DEPTH = 3.5 + 3 + 3 + 2.8 + 2.6;

const GRASS = '#55705a';
const GRASS_EDGE = '#456049';
const EARTH = '#73573f';
const EARTH_DEEP = '#5f4935';
const STRATA = ['#6f6c70', '#5d6170', '#4e5363', '#3c4150'] as const;
const STONE = '#6a7080';
const MOSS = '#5c6e52';
const TRUNK = '#4a3628';
const ROOT = '#5b4632';
const VINE = '#3f5a43';
const LEAVES = ['#35513f', '#3f5d48', '#2f4838', '#4a6347'] as const;
/** One muted autumn tree here and there, so the greens are not all one note. */
const AUTUMN = '#86683f';
const WATER = '#4f7d86';

/** A smooth, repeatable wobble around the rim: the same angle always bends the same way. */
export function rimWobble(angle: number, phase: number) {
  return (
    0.5 * Math.sin(angle * 3 + phase) +
    0.3 * Math.sin(angle * 5 + phase * 1.7) +
    0.2 * Math.sin(angle * 9 + phase * 0.6)
  );
}

/* ---------- the rock ---------- */

/**
 * The island's outline from the edge of its flat top down to the tip, for an island of
 * ISLAND_RADIUS × ISLAND_DEPTH: [radius, depth below the grass, bulge] (m). The bulge rounds
 * the face that ends at that knot outward, so each stratum is a convex, weathered band.
 * Each band below the first starts on a shelf that steps out from under the band above:
 * the shelf faces up and catches the lamp, its nose is rounded and the corner tucked under
 * the band above stays crisp (creased shading), so the strata read even in the evening.
 */
type Knot = readonly [radius: number, depth: number, bulge?: number];

/** How far the turf's rounded lip curls down to the rim (m). */
export const LIP = 0.45;

/** The rim's distance from the middle at `angle`: where water leaves the island. */
export function rimRadius(angle: number, phase: number) {
  return ISLAND_RADIUS * (1 + 0.08 * rimWobble(angle, phase));
}

/** A quarter circle of `radius` from (r − radius, d) round to (r, d + radius), 3 steps. */
function nose(r: number, d: number, radius: number): Knot[] {
  return Array.from({ length: 4 }, (_, step): Knot => {
    const angle = (step / 3) * (Math.PI / 2);
    return [r - radius + radius * Math.sin(angle), d + radius - radius * Math.cos(angle)];
  });
}

/** One stratum below the first: tuck under the band above, shelf, nose, weathered face. */
function band(tuck: Knot, top: number, depth: number, bottom: Knot, bulge: number): Knot[] {
  return [tuck, ...nose(top, depth, 0.2), [bottom[0], bottom[1], bulge]];
}

const OUTLINE: readonly Knot[] = [
  // The turf's rounded lip: a quarter circle from the flat top to the rim.
  ...Array.from({ length: 5 }, (_, step): Knot => {
    const angle = (step / 4) * (Math.PI / 2);
    return [ISLAND_RADIUS - LIP + LIP * Math.sin(angle), LIP - LIP * Math.cos(angle)];
  }),
  [ISLAND_RADIUS - 0.12, 1.2],
  // Tucked in under the turf, then the band of earth.
  [ISLAND_RADIUS - 0.7, 1.42],
  [ISLAND_RADIUS - 1.05, 2.4, 0.12],
  [ISLAND_RADIUS - 1.55, 3.25],
  // The first stratum, tucked a little under the earth.
  [ISLAND_RADIUS - 1.95, 3.4],
  [ISLAND_RADIUS - 2, 3.6],
  [12.6, 6.3, 0.6],
  // Three more, each on a shelf stepping out from under the one above.
  ...band([12.3, 6.42], 13.1, 6.45, [8.6, 9.3], 0.55),
  ...band([8.3, 9.42], 9.05, 9.45, [4.3, 12.05], 0.45),
  ...band([4, 12.17], 4.65, 12.2, [0, ISLAND_DEPTH], 1),
];

/** Each stratum's depths (m), top to bottom: light on its shelf, darkest where it tucks in. */
const BANDS = [
  [3.4, 6.42],
  [6.42, 9.42],
  [9.42, 12.17],
  [12.17, ISLAND_DEPTH],
] as const;
/** Where drips of rock hang free (m): under the lowest strata, clear of every shelf. */
const DRIPS = [
  { depth: 11.2, colour: STRATA[2] },
  { depth: 12.9, colour: STRATA[3] },
  { depth: 13.9, colour: STRATA[3] },
] as const;
/** The warm stone a shelf's lit edge leans toward. */
const SHELF_LIGHT = new Color('#a3998c');

const smoothstep = (from: number, to: number, value: number) => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** The outline's radius at `depth` (both for the full-size island). */
function outlineAt(depth: number) {
  for (let index = 1; index < OUTLINE.length; index += 1) {
    const [r1, d1, bulge = 0] = OUTLINE[index] as Knot;
    const [r0, d0] = OUTLINE[index - 1] as Knot;
    if (depth <= d1 || index === OUTLINE.length - 1) {
      const t = d1 > d0 ? Math.min(1, Math.max(0, (depth - d0) / (d1 - d0))) : 1;
      return r0 + (r1 - r0) * t + bulge * Math.sin(Math.PI * t);
    }
  }
  return 0;
}

/**
 * The depths of the rock's rings (on the full-size outline), top to just above the tip,
 * about 0.55 m apart on a rock scaled by `sr` across and `sd` down.
 */
function ringDepths(sr: number, sd: number) {
  const depths = [0];
  for (let index = 1; index < OUTLINE.length; index += 1) {
    const [r1, d1, bulge = 0] = OUTLINE[index] as Knot;
    const [r0, d0] = OUTLINE[index - 1] as Knot;
    const steps = rows(Math.hypot((r1 - r0) * sr, (d1 - d0) * sd) + bulge * sr, 0.55);
    const last = index === OUTLINE.length - 1 ? steps - 1 : steps;
    for (let step = 1; step <= last; step += 1) depths.push(d0 + ((d1 - d0) * step) / steps);
  }
  return depths;
}

export interface RockOptions {
  /** How far the rock reaches below its top (m). */
  depth: number;
  /** How far the lower strata lean to one side (−0.15 … 0.15). */
  lean: number;
  phase: number;
  /** Radius of the flat top (m). */
  radius: number;
  seed: number;
  /** Height of the flat top (m). */
  top: number;
}

export interface Rock {
  /**
   * A point on the rock's surface at `angle` round +y and `depth` below its top (m), drawn
   * `inset` metres in from the surface: where a root or a drip is fixed to it.
   */
  at: (angle: number, depth: number, inset?: number) => [number, number, number];
  geometry: BufferGeometry;
}

/**
 * A floating rock with a flat grassy top: the island's ground, or (scaled down) an islet's.
 * One surface from the middle of the top round the turf's lip and down the strata to the tip,
 * shaped by smooth noise (no shards) and creased only where faces truly meet at an angle.
 */
export function floatingRock(options: RockOptions): Rock {
  const { depth, lean, phase, radius, seed, top } = options;
  const sr = radius / ISLAND_RADIUS;
  const sd = depth / ISLAND_DEPTH;
  // An islet a few metres across needs far fewer columns than a whole island.
  const columns = around(radius, 24, radius > 8 ? 160 : 40);

  /** Displaced surface point for the full-size outline's `d` at `angle`, `inset` m in. */
  const point = (angle: number, d: number, inset = 0): [number, number, number] => {
    const base = outlineAt(d);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const wobble =
      (0.08 + 0.1 * smoothstep(1.3, 9, d)) * rimWobble(angle, phase + Math.max(0, d - 1.3) * 0.16);
    let r = base * (1 + wobble);
    const amount = (0.2 + 0.6 * smoothstep(3, 4.6, d)) * smoothstep(1.3, 1.6, d);
    if (amount > 0) {
      r +=
        amount * Math.min(1, base / 3) * fbm3((cos * base) / 4.2, d / 9, (sin * base) / 4.2, seed);
    }
    // Each stratum swells and thins on its own round the island, so its shelf is wide in one
    // place, gone in another: weathered rock, not a stack of plates.
    const stratum = BANDS.findIndex(([from, to]) => d >= from && d <= to + 1e-6);
    if (stratum >= 0) {
      const swell = noise3(cos * 2.2, stratum * 5.3, sin * 2.2, seed + 13);
      r += 0.55 * swell * Math.min(1, base / 3);
    }
    r = Math.max(0, r - inset / sr);
    const leanX = lean * 1.6 * Math.min(4, Math.max(0, (d - 3.5) / 2.85));
    return [(cos * r + leanX) * sr, top - d * sd, sin * r * sr];
  };

  const colourAt = (x: number, d: number, z: number, out: Color) => {
    const grain = 1 + 0.07 * noise3(x / 1.8 / sr, d / 1.8, z / 1.8 / sr, seed + 9);
    if (d < 0.3) out.set(GRASS);
    else if (d < 1.35) out.set(GRASS_EDGE);
    else if (d < BANDS[0][0]) {
      out.set(EARTH).lerp(new Color(EARTH_DEEP), smoothstep(1.4, 3.4, d));
    } else {
      let tier = 0;
      while (tier < BANDS.length - 1 && d > (BANDS[tier]?.[1] ?? 0)) tier += 1;
      const [from, to] = BANDS[tier] as readonly [number, number];
      const t = (d - from) / (to - from);
      // Lit stone on the shelf and its nose, the band's own colour down its face, then
      // darker where it curls in under itself.
      out.set(STRATA[tier] as string);
      out.lerp(SHELF_LIGHT, 0.38 * (1 - smoothstep(0, 0.14, t)));
      out.multiplyScalar(1 - 0.3 * smoothstep(0.55, 1, t));
    }
    return out.multiplyScalar(grain);
  };

  const depths = ringDepths(sr, sd);
  const count = 2 + depths.length * columns;
  const positions = new Float32Array(count * 3);
  const colours = new Float32Array(count * 3);
  const tint = new Color();
  const put = (index: number, at: [number, number, number], d: number) => {
    positions.set(at, index * 3);
    colourAt(at[0], d, at[2], tint);
    colours.set([tint.r, tint.g, tint.b], index * 3);
  };
  put(0, [0, top, 0], 0);
  for (const [ring, d] of depths.entries()) {
    for (let column = 0; column < columns; column += 1) {
      put(1 + ring * columns + column, point((column / columns) * Math.PI * 2, d), d);
    }
  }
  const tip = count - 1;
  put(tip, point(0, ISLAND_DEPTH), ISLAND_DEPTH);

  const index: number[] = [];
  const at = (ring: number, column: number) => 1 + ring * columns + (column % columns);
  for (let column = 0; column < columns; column += 1) {
    index.push(0, at(0, column + 1), at(0, column));
    for (let ring = 0; ring < depths.length - 1; ring += 1) {
      const a = at(ring, column);
      const b = at(ring, column + 1);
      const c = at(ring + 1, column);
      const d = at(ring + 1, column + 1);
      index.push(a, b, c, b, d, c);
    }
    const last = depths.length - 1;
    index.push(at(last, column), at(last, column + 1), tip);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colours, 3));
  geometry.setIndex(index);
  return {
    at: (angle, d, inset = 0) => point(angle, d / sd, inset),
    geometry: creased(geometry),
  };
}

/** A point on the island's top at `angle` (radians round +y, from +x toward +z) and `radius`. */
function onTop(angle: number, radius: number, lift = 0): [number, number, number] {
  return [Math.cos(angle) * radius, ISLAND_TOP + lift, Math.sin(angle) * radius];
}

/** Smallest angle between two directions. */
function apart(a: number, b: number) {
  const d = Math.abs(a - b) % (Math.PI * 2);
  return Math.min(d, Math.PI * 2 - d);
}

export interface Slot {
  /** Around the island (radians, from +x toward +z: +z faces the arriving camera). */
  angle: number;
  radius: number;
}

/**
 * Where things go on one place's island. The camera arrives from +z (and a little +x); the
 * file lies toward +x. So the waterfall spills off the front-left, toward the camera and away
 * from the code; the place's own building stands to the chart's left as the camera sees it,
 * a little back, so the chart never hides it; cottages fill the back. The chart keeps the
 * middle.
 */
export interface IslandPlan {
  cottages: readonly Slot[];
  landmark: Slot;
  phase: number;
  /** The pond's centre on the grass, and the waterfall's lip on the rim. */
  pond: Slot;
  waterfall: Slot;
}

export function islandPlan(seed: number): IslandPlan {
  const random = seededRandom(seed * 7 + 1);
  const fall = 1.75 + random() * 0.5;
  // Left of the chart as the camera arrives (it looks in from about 1.2 rad), a little back.
  const back = 2.95 + random() * 0.3;
  return {
    phase: random() * 6.28,
    waterfall: { angle: fall, radius: ISLAND_RADIUS },
    pond: { angle: fall, radius: 13.4 },
    landmark: { angle: back, radius: 12.8 },
    cottages: [
      { angle: back + 0.95 + random() * 0.2, radius: 14.3 },
      { angle: back + 1.55 + random() * 0.2, radius: 13.6 },
      { angle: back + 2.3 + random() * 0.2, radius: 14.4 },
    ],
  };
}

/** Is `angle` clear of the plan's buildings and water (for trees and stones)? */
function clearOf(plan: IslandPlan, angle: number, radius: number) {
  if (apart(angle, plan.waterfall.angle) < 0.36) return false;
  if (apart(angle, plan.landmark.angle) < 0.42 && radius > 10.5) return false;
  return plan.cottages.every((slot) => apart(angle, slot.angle) > 0.28 || radius < 11);
}

/** One tree in one of four shapes, standing on `at`. */
function tree(parts: BufferGeometry[], at: [number, number, number], size: number, kind: number) {
  const [x, y, z] = at;
  const leaves = LEAVES[kind % LEAVES.length] as string;
  if (kind % 4 === 0) {
    // A pine: three tiers.
    parts.push(post(0.2 * size, 0.3 * size, 1.4 * size, at, TRUNK, 6));
    for (let tier = 0; tier < 3; tier += 1) {
      parts.push(
        cone(
          (1.5 - tier * 0.38) * size,
          1.5 * size,
          [x, y + (0.9 + tier * 0.75) * size, z],
          leaves,
          7,
          0,
          'smooth'
        )
      );
    }
  } else if (kind % 4 === 1) {
    // A broad tree: two or three canopy lumps.
    parts.push(post(0.18 * size, 0.28 * size, 1.9 * size, at, TRUNK, 6));
    parts.push(lump(1.25 * size, [x, y + 2.4 * size, z], leaves, 0.85));
    parts.push(lump(0.95 * size, [x + 0.7 * size, y + 2 * size, z + 0.3 * size], leaves, 0.9));
    parts.push(lump(0.8 * size, [x - 0.6 * size, y + 2.1 * size, z - 0.4 * size], leaves, 0.9));
  } else if (kind % 4 === 2) {
    // A cypress: one tall slim lump.
    parts.push(post(0.12 * size, 0.18 * size, 0.6 * size, at, TRUNK, 5));
    parts.push(lump(0.7 * size, [x, y + 2 * size, z], leaves, 2.4));
  } else {
    // A round autumn tree.
    parts.push(post(0.18 * size, 0.26 * size, 1.6 * size, at, TRUNK, 6));
    parts.push(lump(1.15 * size, [x, y + 2.2 * size, z], AUTUMN, 0.95));
  }
}

type Random = () => number;

/**
 * Rounded drips of rock hanging from the lower strata, where they fall clear of every shelf:
 * a fringe of them round the island's underside. (Draws from `random` in the same order the
 * old hanging spikes did, so the trees and stones drawn after keep their places.)
 */
function addDrips(parts: BufferGeometry[], random: Random, rock: Rock, detail: number) {
  const drops = Math.round(4 + 5 * detail);
  for (const site of DRIPS) {
    // Nearer the tip, where the rock is narrow, the drips are smaller.
    const scale = Math.min(1, outlineAt(site.depth) / 5.5);
    for (let drop = 0; drop < drops; drop += 1) {
      const angle = random() * Math.PI * 2;
      const bend = (random() - 0.5) * 0.6 * scale;
      const length = (1.2 + random() * 1.8) * (0.45 + 0.55 * scale);
      const radius = (0.3 + random() * 0.25) * (0.5 + 0.5 * scale);
      const top = rock.at(angle, site.depth, radius * 0.7);
      parts.push(drip(top, length, radius, site.colour, bend));
    }
  }
}

/**
 * Roots and vines trailing from the band of earth under the rim (none where the waterfall
 * spills): curved strands that bow out from the rock and hang. Vines end in a leafy tuft.
 */
function addTrails(
  parts: BufferGeometry[],
  random: Random,
  rock: Rock,
  plan: IslandPlan,
  detail: number
) {
  const trails = Math.round(8 + 14 * detail);
  for (let index = 0; index < trails; index += 1) {
    const angle = random() * Math.PI * 2;
    if (apart(angle, plan.waterfall.angle) < 0.25) continue;
    const inset = 0.1 + random() * 0.3;
    const depth = 2.2 + random() * 1.2;
    const isVine = index % 3 !== 0;
    const length = isVine ? 3 + random() * 5 : 2 + random() * 3;
    const out = 0.3 + random() * 0.5;
    const driftX = (random() - 0.5) * 0.8;
    const driftZ = (random() - 0.5) * 0.8;
    const [x, y, z] = rock.at(angle, depth, inset);
    const ox = Math.cos(angle);
    const oz = Math.sin(angle);
    const points: [number, number, number][] = [
      [x, y, z],
      [x + ox * (inset + out * 0.6), y - length * 0.12, z + oz * (inset + out * 0.6)],
      [
        x + ox * (inset + out) + driftX * 0.4,
        y - length * 0.5,
        z + oz * (inset + out) + driftZ * 0.4,
      ],
      [x + ox * (inset + out * 0.9) + driftX, y - length, z + oz * (inset + out * 0.9) + driftZ],
    ];
    const thick = isVine ? 0.08 : 0.16;
    parts.push(strand(points, thick, isVine ? VINE : ROOT, isVine ? 0.03 : 0.02));
    if (isVine && detail > 0.5) {
      parts.push(lump(0.28, points[3] as [number, number, number], VINE, 1.4));
    }
  }
}

/** Stones, boulders and trees on the grass, clear of the chart, the buildings and the water. */
function addDressing(parts: BufferGeometry[], random: Random, plan: IslandPlan, detail: number) {
  const R = ISLAND_RADIUS;
  // Stones and mossy boulders on the grass, clear of the chart in the middle.
  const stones = Math.round(4 + 6 * detail);
  for (let index = 0; index < stones; index += 1) {
    const angle = random() * Math.PI * 2;
    const reach = 11.5 + random() * (R - 13);
    if (!clearOf(plan, angle, reach)) continue;
    const size = 0.4 + random() * 0.8;
    const at = onTop(angle, reach, size * 0.2);
    parts.push(lump(size, at, index % 3 === 0 ? MOSS : STONE, 0.6));
  }

  // Trees: a ring of mixed woodland round the chart, thickest at the back (−z), only low
  // bushes at the front so the chart stays in view.
  const trees = Math.round(8 + 16 * detail);
  for (let index = 0; index < trees; index += 1) {
    const angle = random() * Math.PI * 2;
    const reach = 11.6 + random() * (R - 12.8);
    if (!clearOf(plan, angle, reach)) continue;
    const front = Math.sin(angle) > 0.35;
    const at = onTop(angle, reach);
    if (front) {
      parts.push(
        lump(0.7 + random() * 0.6, [at[0], at[1] + 0.45, at[2]], LEAVES[index % 4] as string, 0.75)
      );
    } else {
      tree(parts, at, 0.9 + random() * 0.9, Math.floor(random() * 4));
    }
  }
}

/** The pond's bank and the stones round it: the water (buildIslandWater) sits on them. */
function addPond(parts: BufferGeometry[], plan: IslandPlan) {
  const { phase } = plan;
  const pondAt = onTop(plan.pond.angle, plan.pond.radius);
  parts.push(post(2.7, 2.9, 0.3, [pondAt[0], ISLAND_TOP - 0.1, pondAt[2]], STONE, 14));
  for (let index = 0; index < 5; index += 1) {
    const angle = (index / 5) * Math.PI * 2 + phase;
    parts.push(
      lump(
        0.45,
        [pondAt[0] + Math.cos(angle) * 2.8, ISLAND_TOP + 0.25, pondAt[2] + Math.sin(angle) * 2.8],
        STONE,
        0.6
      )
    );
  }
}

/**
 * The whole island for one place, as a single geometry. `seed` varies its shape and dressing;
 * `detail` (0–1, the quality tier) thins the roots, vines and trees and coarsens the curves
 * on smaller devices.
 */
export function buildIsland(seed: number, detail = 1): BufferGeometry {
  return atFineness(detail, () => {
    const random = seededRandom(seed);
    const plan = islandPlan(seed);
    const lean = (random() - 0.5) * 0.3;
    const rock = floatingRock({
      depth: ISLAND_DEPTH,
      lean,
      phase: plan.phase,
      radius: ISLAND_RADIUS,
      seed,
      top: ISLAND_TOP,
    });
    const parts: BufferGeometry[] = [rock.geometry];
    addDrips(parts, random, rock, detail);
    addTrails(parts, random, rock, plan, detail);
    addDressing(parts, random, plan, detail);
    addPond(parts, plan);

    const merged = mergeGeometries(parts, false);
    for (const part of parts) part.dispose();
    return merged as BufferGeometry;
  });
}

/**
 * The island's still water: the pond and the stream from it to the rim, as one flat
 * geometry just above the grass (drawn with a glossy material of its own).
 */
export function buildIslandWater(seed: number): BufferGeometry {
  const plan = islandPlan(seed);
  const pond = new CircleGeometry(2.45, 48);
  pond.rotateX(-Math.PI / 2);
  const [px, , pz] = onTop(plan.pond.angle, plan.pond.radius);
  pond.translate(px, ISLAND_TOP + 0.22, pz);
  // The stream: from the pond's edge out to the rim, curling down over the turf's lip.
  const length = ISLAND_RADIUS + 0.3 - plan.pond.radius;
  const stream = new PlaneGeometry(1.3, length, 1, 12);
  stream.rotateX(-Math.PI / 2);
  stream.translate(0, 0, length / 2);
  stream.rotateY(Math.PI / 2 - plan.pond.angle);
  stream.translate(px, ISLAND_TOP + 0.21, pz);
  const scale = rimRadius(plan.waterfall.angle, plan.phase) / ISLAND_RADIUS;
  const position = stream.getAttribute('position');
  for (let index = 0; index < position.count; index += 1) {
    const reach = Math.hypot(position.getX(index), position.getZ(index)) / scale;
    const over = Math.min(LIP, Math.max(0, reach - (ISLAND_RADIUS - LIP)));
    const drop = LIP - Math.sqrt(LIP * LIP - over * over);
    position.setY(index, position.getY(index) - drop);
  }
  const parts = [pond, stream].map((part) => finish(part, solid(WATER)));
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged as BufferGeometry;
}
