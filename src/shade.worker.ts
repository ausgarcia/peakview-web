import { inflateSync } from 'fflate';
import { loadIndexes, loadTiles } from './db';
import { keyOf, MIN_LEAF_ZOOM, TILE, type TileId } from './viewshed/plan';

export type ShadeRequest =
  | { type: 'select'; hikeIds: string[]; band: number }
  | { type: 'tile'; id: number; tile: TileId };

const MAX_CACHED = 160;

/** Which selected hikes have data for a tile. */
let leaves = new Map<string, string[]>();
let parents = new Map<string, string[]>();
let band = 1;
let ready: Promise<void> = Promise.resolve();
/** Bands combined over the selection; survives haze changes. */
let cache = new Map<string, Promise<Uint8Array>>();

self.onmessage = async ({ data }: MessageEvent<ShadeRequest>) => {
  if (data.type === 'select') {
    band = data.band;
    if (data.hikeIds.join() !== selected || data.hikeIds.some((id) => !known.has(id))) {
      ready = select(data.hikeIds);
    }
    return;
  }
  try {
    await ready;
    const bitmap = await render(data.tile);
    (self as unknown as Worker).postMessage({ id: data.id, bitmap }, [bitmap]);
  } catch (e) {
    self.postMessage({ id: data.id, error: String(e) });
  }
};

let selected = '';
let known = new Set<string>();

async function select(hikeIds: string[]) {
  selected = hikeIds.join();
  const wanted = new Set(hikeIds);
  const nextLeaves = new Map<string, string[]>();
  const nextParents = new Map<string, string[]>();
  const nextKnown = new Set<string>();
  const add = (map: Map<string, string[]>, key: string, id: string) => {
    const list = map.get(key);
    if (list) list.push(id); else map.set(key, [id]);
  };
  for (const index of await loadIndexes()) {
    if (!wanted.has(index.hikeId)) continue;
    nextKnown.add(index.hikeId);
    for (const k of index.leaves) add(nextLeaves, k, index.hikeId);
    for (const k of index.parents) add(nextParents, k, index.hikeId);
  }
  leaves = nextLeaves;
  parents = nextParents;
  known = nextKnown;
  cache = new Map();
}

async function combined(key: string, hikeIds: string[], leavesOnly = false): Promise<Uint8Array> {
  const cacheKey = leavesOnly ? `${key}+` : key;
  const hit = cache.get(cacheKey);
  if (hit) {
    cache.delete(cacheKey);
    cache.set(cacheKey, hit);
    return hit;
  }
  const made = (async () => {
    const out = new Uint8Array(TILE * TILE);
    const scratch = new Uint8Array(TILE * TILE);
    for (let i = 0; i < hikeIds.length; i += 32) {
      for (const packed of await loadTiles(hikeIds.slice(i, i + 32), key)) {
        inflateSync(packed, { out: scratch });
        for (let p = 0; p < out.length; p++) {
          const b = scratch[p];
          if (b && (!out[p] || b < out[p])) out[p] = b;
        }
      }
    }
    return out;
  })();
  cache.set(cacheKey, made);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  return made;
}

const SHADE = 'rgb(6,9,16)';

async function render(tile: TileId): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(TILE, TILE);
  const ctx = canvas.getContext('2d')!;
  const own = keyOf(tile);
  const here = [...(leaves.get(own) ?? []), ...(parents.get(own) ?? [])];
  if (here.length) ctx.drawImage(visible(await combined(own, here)), 0, 0);

  // Hikes further away only have coarser tiles for this spot.
  for (let up = 1; tile.z - up >= MIN_LEAF_ZOOM; up++) {
    const key = keyOf({ z: tile.z - up, x: tile.x >> up, y: tile.y >> up });
    const ids = leaves.get(key);
    if (!ids) continue;
    const size = TILE >> up;
    const mask = 2 ** up - 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      visible(await combined(key, ids, true)),
      (tile.x & mask) * size, (tile.y & mask) * size, size, size, 0, 0, TILE, TILE,
    );
  }
  // Darken everything that was not drawn as visible.
  ctx.globalCompositeOperation = 'source-out';
  ctx.fillStyle = SHADE;
  ctx.fillRect(0, 0, TILE, TILE);
  return canvas.transferToImageBitmap();
}

function visible(bands: Uint8Array): OffscreenCanvas {
  const canvas = new OffscreenCanvas(TILE, TILE);
  const image = new ImageData(TILE, TILE);
  const px = new Uint32Array(image.data.buffer);
  for (let i = 0; i < px.length; i++) if (bands[i] && bands[i] <= band) px[i] = 0xffffffff;
  canvas.getContext('2d')!.putImageData(image, 0, 0);
  return canvas;
}
