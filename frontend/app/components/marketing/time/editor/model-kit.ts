import {
  type BufferGeometry,
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  LatheGeometry,
  SphereGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * The model maker's kit for the floating islands (owner 2026-11-27: bigger, richer islands
 * with buildings, cliffs, roots and water; then "sharper and smoother"; 2026-12-01: "tidier,
 * keep it sharp, beautiful, not faceted"). Every piece is a small three.js primitive with one
 * colour per vertex, so a whole island or building merges into a single mesh: one draw call
 * however detailed it gets. Round things carry enough segments that their outline reads as a
 * curve, natural shapes are smooth-shaded, rock is creased (smooth faces, crisp ledges) and
 * buildings have softly rounded corners, like a well finished resin model; only roofs keep
 * flat facets.
 */

/**
 * How a piece is lit: `flat` shows every facet (roofs), `smooth` blends the facets into one
 * curved surface (trees, stones, posts), `crease` blends them except where two faces meet at
 * a sharp angle (rock with ledges), `keep` uses the normals the shape came with (rounded
 * boxes, which carry their own bevels).
 */
export type Shading = 'crease' | 'flat' | 'keep' | 'smooth';

/** Faces meeting at more than this stay a crisp edge under `crease` shading. */
const CREASE = (35 * Math.PI) / 180;

/* ---------- how finely to build ---------- */

let fineness = 1;

/**
 * Builds with `build` at a level of geometric detail: the quality tier's island detail
 * (1 full, 0.6 low, 0.35 compact). Every round piece built inside takes its segment count
 * from it, so smaller devices keep about the cost they had before the smoothing pass.
 */
export function atFineness<T>(level: number, build: () => T): T {
  const before = fineness;
  fineness = Math.min(1, Math.max(0.2, level));
  try {
    return build();
  } finally {
    fineness = before;
  }
}

/**
 * How many segments go round a circle of `radius` (m): edges of about 0.2 m at full detail
 * (a curve, not a polygon, at the closest the camera comes), at most `most` (fewer on
 * smaller tiers) and never fewer than `least`, the count it had before.
 */
export function around(radius: number, least: number, most = 64) {
  const wanted = Math.ceil((Math.PI * 2 * radius * fineness) / 0.2);
  return Math.max(least, Math.min(Math.round(most * fineness), wanted));
}

/** Rows to give a span of `length` (m), at about `spacing` m apart at full detail. */
export function rows(length: number, spacing: number, least = 1) {
  return Math.max(least, Math.round((length / spacing) * fineness));
}

/** One colour per vertex, no uvs, normals for `shading`: ready to merge with other parts. */
export function finish(
  geometry: BufferGeometry,
  colour: (y: number) => Color,
  shading: Shading = 'flat'
) {
  let shaped = geometry;
  if (shading === 'smooth') {
    // Weld coincident corners, then average the normals there: one curved surface.
    shaped.deleteAttribute('normal');
    shaped.deleteAttribute('uv');
    shaped = mergeVertices(shaped, 1e-4);
    shaped.computeVertexNormals();
    if (shaped !== geometry) geometry.dispose();
  } else if (shading === 'crease') {
    shaped.deleteAttribute('uv');
    shaped = toCreasedNormals(shaped, CREASE);
    if (shaped !== geometry) geometry.dispose();
  }
  const flat = shaped.index ? shaped.toNonIndexed() : shaped;
  if (flat !== shaped) shaped.dispose();
  flat.deleteAttribute('uv');
  const position = flat.getAttribute('position');
  const colours = new Float32Array(position.count * 3);
  for (let index = 0; index < position.count; index += 1) {
    const tint = colour(position.getY(index));
    colours.set([tint.r, tint.g, tint.b], index * 3);
  }
  flat.setAttribute('color', new Float32BufferAttribute(colours, 3));
  if (shading === 'flat') flat.computeVertexNormals();
  return flat;
}

/** Creased normals for a geometry that already carries its own colour per vertex. */
export function creased(geometry: BufferGeometry) {
  geometry.deleteAttribute('normal');
  const shaped = toCreasedNormals(geometry, CREASE);
  if (shaped !== geometry) geometry.dispose();
  return shaped;
}

export const solid = (hex: string) => {
  const colour = new Color(hex);
  return () => colour;
};

/* ---------- smooth noise ---------- */

/** A repeatable value in [-1, 1] for one integer lattice point. */
function lattice(x: number, y: number, z: number, seed: number) {
  let h =
    Math.imul(x, 374_761_393) ^
    Math.imul(y, 668_265_263) ^
    Math.imul(z, 1_440_662_683) ^
    Math.imul(seed, 2_246_822_519);
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177);
  h ^= h >>> 16;
  return ((h >>> 0) / 4_294_967_295) * 2 - 1;
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Smooth value noise in [-1, 1]: neighbouring points get neighbouring values, so a surface
 * displaced by it bends into rounded forms instead of crumpling into shards. Points that
 * share a position (a seam) always get the same value.
 */
export function noise3(x: number, y: number, z: number, seed: number) {
  const s = Math.trunc(Math.round(seed * 97));
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);
  const corner = (dx: number, dy: number, dz: number) => lattice(ix + dx, iy + dy, iz + dz, s);
  return mix(
    mix(mix(corner(0, 0, 0), corner(1, 0, 0), fx), mix(corner(0, 1, 0), corner(1, 1, 0), fx), fy),
    mix(mix(corner(0, 0, 1), corner(1, 0, 1), fx), mix(corner(0, 1, 1), corner(1, 1, 1), fx), fy),
    fz
  );
}

/** Two octaves of `noise3`: broad forms with a little finer detail on them, in [-1, 1]. */
export function fbm3(x: number, y: number, z: number, seed: number) {
  return (noise3(x, y, z, seed) + 0.45 * noise3(x * 2.03, y * 2.03, z * 2.03, seed + 7)) / 1.45;
}

/* ---------- pieces ---------- */

type Vec3 = readonly [number, number, number];

/** A box centred on `at`, its edges softly rounded (a thin slab gets a thinner bevel). */
export function box(size: Vec3, at: Vec3, hex: string, turn = 0) {
  const bevel = Math.min(0.12, Math.min(...size) * 0.3);
  const geometry = new RoundedBoxGeometry(size[0], size[1], size[2], 2, bevel);
  if (turn) geometry.rotateY(turn);
  geometry.translate(at[0], at[1], at[2]);
  return finish(geometry, solid(hex), 'keep');
}

/** An upright cylinder (or frustum) standing on `at`: smooth, round sides and crisp rims. */
export function post(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  at: Vec3,
  hex: string,
  sides = 8
) {
  const geometry = new CylinderGeometry(
    radiusTop,
    radiusBottom,
    height,
    around(Math.max(radiusTop, radiusBottom), Math.max(sides, 14)),
    1
  );
  geometry.translate(at[0], at[1] + height / 2, at[2]);
  return finish(geometry, solid(hex), 'keep');
}

/** A cone standing on `at`: a roof or a spire (crisp facets), or a pine's tier (`smooth`). */
export function cone(
  radius: number,
  height: number,
  at: Vec3,
  hex: string,
  sides = 8,
  turn = 0,
  shading: Shading = 'flat'
) {
  const geometry = new ConeGeometry(
    radius,
    height,
    shading === 'smooth' ? around(radius, Math.max(sides, 16)) : sides,
    1
  );
  if (turn) geometry.rotateY(turn);
  geometry.translate(at[0], at[1] + height / 2, at[2]);
  // A smooth cone already carries round normals on its side and a flat base: keep them.
  return finish(geometry, solid(hex), shading === 'smooth' ? 'keep' : shading);
}

/** A dome (half sphere) sitting on `at`. */
export function dome(radius: number, at: Vec3, hex: string, squash = 1) {
  const sides = around(radius, 24);
  const geometry = new SphereGeometry(
    radius,
    sides,
    Math.max(10, Math.ceil(sides / 4)),
    0,
    Math.PI * 2,
    0,
    Math.PI / 2
  );
  geometry.scale(1, squash, 1);
  geometry.translate(at[0], at[1], at[2]);
  return finish(geometry, solid(hex), 'keep');
}

/** Unit spheres by subdivision level, welded once (welding is the slow part of a lump). */
const spheres = new Map<number, BufferGeometry>();

function unitSphere(level: number) {
  let sphere = spheres.get(level);
  if (!sphere) {
    const raw = new IcosahedronGeometry(1, level);
    raw.deleteAttribute('normal');
    raw.deleteAttribute('uv');
    sphere = mergeVertices(raw, 1e-4);
    raw.dispose();
    spheres.set(level, sphere);
  }
  return sphere;
}

/**
 * A rounded lump (canopy, bush, stone, hull) centred on `at`, smooth all over. Bigger lumps
 * get more subdivisions so the outline stays round; `stretch` is how much it will be scaled
 * afterwards (a hull stretched four times long needs four times the detail along it).
 * `natural` lumps big enough to see are gently bumped, so a canopy reads as foliage and a
 * stone as stone, not as a perfect ball; made things (a hull, a lamp) stay smooth.
 */
export function lump(
  radius: number,
  at: Vec3,
  hex: string,
  squash = 1,
  stretch = 1,
  natural = true
) {
  const reach = radius * Math.max(1, squash, stretch);
  const level = Math.min(7, Math.max(2, Math.round(reach * 4.2 * fineness)));
  const geometry = unitSphere(level).clone();
  geometry.scale(radius, radius, radius);
  if (natural && radius >= 0.3) {
    const position = geometry.getAttribute('position');
    const scale = 1.4 / radius;
    const seed = Math.round((at[0] * 13 + at[2] * 7) * 10) % 1000;
    for (let index = 0; index < position.count; index += 1) {
      const x = position.getX(index);
      const y = position.getY(index);
      const z = position.getZ(index);
      const bump = 1 + 0.07 * noise3(x * scale, y * scale, z * scale, seed);
      position.setXYZ(index, x * bump, y * bump, z * bump);
    }
  }
  geometry.scale(1, squash, 1);
  geometry.translate(at[0], at[1], at[2]);
  geometry.computeVertexNormals();
  return finish(geometry, solid(hex), 'keep');
}

/** A thin rod from `from` to `to`: a mast, a pole, a chain link. */
export function rod(from: Vec3, to: Vec3, radius: number, hex: string, tip = radius, sides = 5) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const length = Math.hypot(dx, dy, dz);
  const geometry = new CylinderGeometry(tip, radius, length, around(radius, Math.max(sides, 8)), 1);
  // Cylinders stand on y: tip toward +y. Point +y along from→to.
  geometry.translate(0, length / 2, 0);
  const yaw = Math.atan2(dx, dz);
  const pitch = Math.acos(Math.max(-1, Math.min(1, dy / (length || 1))));
  geometry.rotateX(pitch);
  geometry.rotateY(yaw);
  geometry.translate(from[0], from[1], from[2]);
  return finish(geometry, solid(hex), 'keep');
}

/**
 * A root or a vine: a smooth tube along a curve through `points`, tapering from `radius` at
 * the first point to `tip` at the last. No kinks where a straight rod would have bent.
 */
export function strand(points: readonly Vec3[], radius: number, hex: string, tip = 0.02) {
  const curve = new CatmullRomCurve3(points.map(([x, y, z]) => new Vector3(x, y, z)));
  const length = curve.getLength();
  const segments = rows(length, 0.35, 4);
  const sides = around(radius, 5, 8);
  const geometry = new TubeGeometry(curve, segments, radius, sides, false);
  const position = geometry.getAttribute('position');
  const centre = new Vector3();
  for (let ring = 0; ring <= segments; ring += 1) {
    const t = ring / segments;
    curve.getPointAt(t, centre);
    const taper = (radius + (tip - radius) * t) / radius;
    for (let side = 0; side <= sides; side += 1) {
      const index = ring * (sides + 1) + side;
      position.setXYZ(
        index,
        centre.x + (position.getX(index) - centre.x) * taper,
        centre.y + (position.getY(index) - centre.y) * taper,
        centre.z + (position.getZ(index) - centre.z) * taper
      );
    }
  }
  return finish(geometry, solid(hex), 'keep');
}

/**
 * A drip of rock hanging from a ledge: a rounded root at `top` narrowing to a point
 * `length` below, bent a little to one side so a row of them never looks stamped.
 */
export function drip(top: Vec3, length: number, radius: number, hex: string, bend = 0) {
  const profile = [
    [0, 0.25],
    [0.92, 0.1],
    [1, -0.12],
    [0.82, -0.38],
    [0.5, -0.66],
    [0.22, -0.88],
    [0.02, -1],
  ].map(([r, y]) => new Vector2((r as number) * radius, (y as number) * length));
  const geometry = new LatheGeometry(profile, around(radius, 10, 24));
  const position = geometry.getAttribute('position');
  for (let index = 0; index < position.count; index += 1) {
    const down = Math.max(0, -position.getY(index) / length);
    position.setX(index, position.getX(index) + bend * down * down);
  }
  geometry.translate(top[0], top[1], top[2]);
  return finish(geometry, solid(hex), 'keep');
}
