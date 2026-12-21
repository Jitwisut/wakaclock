import { describe, expect, it } from 'vitest';

import {
  buildIslandMesh,
  packIsland,
  unpackIsland,
} from '@/components/marketing/time/editor/island-mesh';

describe('homepage island worker', () => {
  it.each([0.35, 0.6, 1])('preserves the model at detail %s across a buffer transfer', (detail) => {
    const source = buildIslandMesh('clocktower', 2, detail);
    const { data, transfer } = packIsland(source);
    function meshes(model: typeof source) {
      return [
        model.ground,
        model.place.body,
        model.place.glow,
        model.water,
        model.islets.body,
        model.islets.glow,
      ].filter((mesh) => mesh !== null);
    }
    const original = meshes(source);
    const snapshot = original.map((mesh) => {
      expect(mesh.index).toBeNull();
      return Object.entries(mesh.attributes).map(([name, attribute]) => ({
        name,
        size: attribute.itemSize,
        values: attribute.array.slice(),
      }));
    });
    const result = unpackIsland(structuredClone(data, { transfer }));
    expect(transfer.every((buffer) => buffer.byteLength === 0)).toBe(true);
    expect(result.plan).toEqual(source.plan);
    expect(result.place.anchors).toEqual(source.place.anchors);
    const restored = meshes(result);
    expect(restored).toHaveLength(original.length);
    restored.forEach((mesh, index) => {
      expect(mesh.boundingSphere?.equals(original[index].boundingSphere!)).toBe(true);
      for (const { name, size, values } of snapshot[index]) {
        const attribute = mesh.getAttribute(name);
        expect(attribute.itemSize).toBe(size);
        expect(attribute.array.every((value, i) => value === values[i])).toBe(true);
      }
    });
  });
});
