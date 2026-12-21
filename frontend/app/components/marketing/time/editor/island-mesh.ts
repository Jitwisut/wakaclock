import { BufferAttribute, BufferGeometry, Sphere } from 'three';

import { buildPlace } from './buildings';
import { buildIsland, buildIslandWater, islandPlan } from './island';
import { buildIslets } from './islets';

export function buildIslandMesh(id: string, stop: number, detail: number) {
  const seed = stop * 31 + 7;
  const plan = islandPlan(seed);
  return {
    ground: buildIsland(seed, detail),
    islets: buildIslets(seed, detail),
    place: buildPlace(id, plan, seed, detail),
    plan,
    water: buildIslandWater(seed),
  };
}

// The model kit emits non-indexed triangles with three floats per attribute.
// Transfer their backing buffers directly, including bounds for first-frame culling.
function pack(mesh: BufferGeometry) {
  mesh.computeBoundingSphere();
  const { center, radius } = mesh.boundingSphere!;
  return {
    center: center.toArray(),
    radius,
    attributes: Object.entries(mesh.attributes).map(([name, attribute]) => ({
      name,
      array: attribute.array,
    })),
  };
}

export function packIsland({
  ground,
  islets,
  place,
  plan,
  water,
}: ReturnType<typeof buildIslandMesh>) {
  const meshes = [ground, place.body, place.glow, water].map(pack);
  const satellites = {
    body: islets.body && pack(islets.body),
    glow: islets.glow && pack(islets.glow),
  };
  const transfer = [...meshes, satellites.body, satellites.glow].flatMap((mesh) =>
    mesh ? mesh.attributes.map((a) => a.array.buffer as ArrayBuffer) : []
  );
  return { data: { meshes, satellites, plan, anchors: place.anchors }, transfer };
}

export type IslandData = ReturnType<typeof packIsland>['data'];

function unpack({ attributes, center, radius }: ReturnType<typeof pack>) {
  const geometry = new BufferGeometry();
  for (const { name, array } of attributes) {
    geometry.setAttribute(name, new BufferAttribute(array, 3));
  }
  geometry.boundingSphere = new Sphere();
  geometry.boundingSphere.center.fromArray(center);
  geometry.boundingSphere.radius = radius;
  return geometry;
}

export function unpackIsland({ meshes, satellites, plan, anchors }: IslandData) {
  const [ground, body, glow, water] = meshes.map(unpack);
  const islets = {
    body: satellites.body && unpack(satellites.body),
    glow: satellites.glow && unpack(satellites.glow),
  };
  return { ground, islets, place: { anchors, body, glow }, plan, water };
}
