import { TILE, wrapX, type TileId } from './plan';
import { encodeHeight } from './terrain';

const primary = (t: TileId) => `https://tiles.mapterhorn.com/${t.z}/${t.x}/${t.y}.webp`;
const backup = (t: TileId) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${t.z}/${t.x}/${t.y}.png`;

async function get(url: string, signal?: AbortSignal): Promise<ImageBitmap | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { signal });
      if (res.ok) {
        return await createImageBitmap(await res.blob(), {
          colorSpaceConversion: 'none',
          premultiplyAlpha: 'none',
        });
      }
      if (res.status < 500 && res.status !== 429) return null;
      if (attempt === 2) return null;
    } catch (e) {
      if (signal?.aborted || attempt === 2) throw e;
    }
    await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
  }
}

/** Terrarium-encoded elevation tile, 512 px. Falls back to AWS terrain tiles where the main source has a gap. */
export async function fetchDem(tile: TileId, signal?: AbortSignal): Promise<ImageBitmap> {
  const t = wrapX(tile);
  const main = await get(primary(t), signal).catch((e) => {
    if (signal?.aborted) throw e;
    return null;
  });
  if (main && main.width === TILE) return main;

  const canvas = new OffscreenCanvas(TILE, TILE);
  const ctx = canvas.getContext('2d')!;
  // Terrarium code for sea level, for parts neither source covers.
  ctx.fillStyle = 'rgb(128,0,0)';
  ctx.fillRect(0, 0, TILE, TILE);
  const parts = await Promise.all([0, 1, 2, 3].map((i) =>
    get(backup({ z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) }), signal)));
  parts.forEach((p, i) => p && ctx.drawImage(p, (i & 1) * 256, (i >> 1) * 256));
  return canvas.transferToImageBitmap();
}

export function decodeDem(bitmap: ImageBitmap): Uint16Array {
  const ctx = new OffscreenCanvas(TILE, TILE).getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, TILE, TILE);
  const out = new Uint16Array(TILE * TILE);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = encodeHeight(data[p] * 256 + data[p + 1] + data[p + 2] / 256 - 32768);
  }
  return out;
}
