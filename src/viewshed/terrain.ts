import { latFromMercY, mercX, mercY } from '../geo';
import { MAX_ZOOM, TILE, type TileId } from './plan';

const OFFSET = 500;
const SCALE = 5;

/** Heights are stored in 20 cm steps to halve the memory of a float grid. */
export const encodeHeight = (h: number) =>
  Math.max(0, Math.min(65535, Math.round((h + OFFSET) * SCALE)));
export const decodeHeight = (v: number) => v / SCALE - OFFSET;

/** Elevation lookup across the mixed-resolution tiles of one plan. */
export class Terrain {
  readonly maxHeight: number;
  private readonly grid: Int16Array;
  private readonly gx: number;
  private readonly gy: number;
  private readonly gw: number;
  private readonly gh: number;

  constructor(readonly tiles: TileId[], readonly heights: Uint16Array[]) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const t of tiles) {
      const s = MAX_ZOOM - t.z;
      x0 = Math.min(x0, t.x << s);
      y0 = Math.min(y0, t.y << s);
      x1 = Math.max(x1, (t.x + 1) << s);
      y1 = Math.max(y1, (t.y + 1) << s);
    }
    this.gx = x0;
    this.gy = y0;
    this.gw = x1 - x0;
    this.gh = y1 - y0;
    this.grid = new Int16Array(this.gw * this.gh).fill(-1);
    tiles.forEach((t, i) => {
      const s = MAX_ZOOM - t.z;
      for (let y = 0; y < 1 << s; y++) {
        const row = ((t.y << s) + y - y0) * this.gw + (t.x << s) - x0;
        this.grid.fill(i, row, row + (1 << s));
      }
    });
    let max = 0;
    for (const h of heights) for (let i = 0; i < h.length; i++) if (h[i] > max) max = h[i];
    this.maxHeight = decodeHeight(max);
  }

  /** Height at a position in MAX_ZOOM pixels, or NaN outside the plan. */
  at(px: number, py: number): number {
    const cx = Math.floor(px / TILE) - this.gx;
    const cy = Math.floor(py / TILE) - this.gy;
    if (cx < 0 || cy < 0 || cx >= this.gw || cy >= this.gh) return NaN;
    const i = this.grid[cy * this.gw + cx];
    if (i < 0) return NaN;
    const t = this.tiles[i];
    const h = this.heights[i];
    const inv = 1 / (1 << (MAX_ZOOM - t.z));
    let fx = px * inv - t.x * TILE - 0.5;
    let fy = py * inv - t.y * TILE - 0.5;
    if (fx < 0) fx = 0; else if (fx > TILE - 1.001) fx = TILE - 1.001;
    if (fy < 0) fy = 0; else if (fy > TILE - 1.001) fy = TILE - 1.001;
    const ix = fx | 0, iy = fy | 0;
    const ax = fx - ix, ay = fy - iy;
    const o = iy * TILE + ix;
    const top = h[o] + (h[o + 1] - h[o]) * ax;
    const bottom = h[o + TILE] + (h[o + TILE + 1] - h[o + TILE]) * ax;
    return (top + (bottom - top) * ay) / SCALE - OFFSET;
  }

  atLngLat(lng: number, lat: number): number {
    const n = TILE * 2 ** MAX_ZOOM;
    return this.at(mercX(lng) * n, mercY(lat) * n);
  }
}

export const rowLatitude = (t: TileId, row: number) =>
  latFromMercY((t.y + (row + 0.5) / TILE) / 2 ** t.z);
