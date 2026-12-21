import { buildIslandMesh, packIsland } from './island-mesh';

globalThis.addEventListener(
  'message',
  ({ data }: MessageEvent<{ detail: number; ids: string[] }>) => {
    data.ids.forEach((id, index) => {
      const { data: island, transfer } = packIsland(buildIslandMesh(id, index + 1, data.detail));
      globalThis.postMessage(island, { transfer });
    });
  }
);
