import { deflateSync } from 'fflate';
import { saveViewshed, VIEWSHED_VERSION, type Hike, type ViewshedIndex } from '../db';
import { decodeDem, fetchDem } from './dem';
import { keyOf, pickViewpoints, planTiles, resample, wrapX } from './plan';
import { buildPyramid } from './pyramid';
import type { ScanJob } from './scan.worker';
import { Terrain } from './terrain';

const VIEWPOINT_SPACING_M = 150;
const MAX_VIEWPOINTS = 160;

export interface EngineRequest { hike: Hike; maxTiles: number; workers: number }
export type EngineReply =
  | { stage: 'terrain' | 'scan'; fraction: number }
  | { done: ViewshedIndex }
  | { error: string };

const reply = (r: EngineReply) => self.postMessage(r);

self.onmessage = async ({ data }: MessageEvent<EngineRequest>) => {
  try {
    reply({ done: await run(data) });
  } catch (e) {
    reply({ error: e instanceof Error ? e.message : String(e) });
  }
};

async function run({ hike, maxTiles, workers }: EngineRequest): Promise<ViewshedIndex> {
  const fine = resample(hike.segments, 25);
  const coarse = fine.filter((_, i) => i % Math.ceil(fine.length / 300) === 0);
  const tiles = planTiles(coarse, maxTiles);

  const heights = new Array<Uint16Array>(tiles.length);
  let next = 0, loaded = 0;
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (next < tiles.length) {
      const i = next++;
      const bitmap = await fetchDem(tiles[i]);
      heights[i] = decodeDem(bitmap);
      bitmap.close();
      reply({ stage: 'terrain', fraction: ++loaded / tiles.length });
    }
  }));

  const terrain = new Terrain(tiles, heights);
  const count = Math.max(2, Math.min(MAX_VIEWPOINTS, Math.ceil(hike.lengthM / VIEWPOINT_SPACING_M)));
  const viewpoints = pickViewpoints(fine, (p) => terrain.atLngLat(...p), count);

  let scanned = 0;
  const team = Math.min(workers, viewpoints.length);
  const results = await Promise.all(Array.from({ length: team }, (_, w) =>
    new Promise<Uint8Array[]>((resolve, reject) => {
      const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'Ran out of memory')); };
      worker.onmessage = ({ data }) => {
        if (data.bands) { worker.terminate(); resolve(data.bands); }
        else reply({ stage: 'scan', fraction: ++scanned / viewpoints.length });
      };
      const job: ScanJob = { tiles, heights, viewpoints: viewpoints.filter((_, i) => i % team === w) };
      worker.postMessage(job);
    })));

  const merged = results[0];
  for (const other of results.slice(1)) merged.forEach((bands, i) => mergeBands(bands, other[i]));

  const nodes = buildPyramid(tiles.map((tile, i) => ({ tile: wrapX(tile), leaf: true, bands: merged[i] })));
  const index: ViewshedIndex = { hikeId: hike.id, version: VIEWSHED_VERSION, leaves: [], parents: [] };
  const packed = new Map<string, Uint8Array>();
  for (const n of nodes) {
    const key = keyOf(n.tile);
    (n.leaf ? index.leaves : index.parents).push(key);
    packed.set(key, deflateSync(n.bands, { level: 4 }));
  }
  await saveViewshed(index, packed);
  return index;
}

function mergeBands(into: Uint8Array, from: Uint8Array) {
  for (let i = 0; i < into.length; i++) {
    const b = from[i];
    if (b && (!into[i] || b < into[i])) into[i] = b;
  }
}
