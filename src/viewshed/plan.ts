import { distance, latFromMercY, lngFromMercX, mercX, mercY, type LngLat } from '../geo';
import { MAX_RANGE_M } from './stops';

export const TILE = 512;
export const MIN_LEAF_ZOOM = 8;
export const MAX_ZOOM = 12;

const VIEWPOINT_SPACING_M = 150;
const MAX_VIEWPOINTS = 160;

export const viewpointCount = (lengthM: number) =>
  Math.max(2, Math.min(MAX_VIEWPOINTS, Math.ceil(lengthM / VIEWPOINT_SPACING_M)));

export interface TileId { z: number; x: number; y: number }
export const keyOf = (t: TileId) => `${t.z}/${t.x}/${t.y}`;
export const parseKey = (k: string): TileId => {
  const [z, x, y] = k.split('/').map(Number);
  return { z, x, y };
};
export const wrapX = (t: TileId): TileId => {
  const n = 2 ** t.z;
  return { ...t, x: ((t.x % n) + n) % n };
};

/** A tile at zoom z is split when the route passes closer than this, in metres. */
const SPLIT_WITHIN: Record<number, number> = { 8: 160_000, 9: 80_000, 10: 25_000, 11: 8_000 };

/**
 * Covers everything within sight range with tiles that get coarser with distance.
 * `x` may fall outside the normal range next to the antimeridian.
 */
export function planTiles(route: LngLat[], maxTiles: number): TileId[] {
  let scale = 1;
  for (;;) {
    const tiles = cover(route, scale);
    if (tiles.length <= maxTiles || scale < 0.05) return tiles;
    scale *= 0.8;
  }
}

function cover(route: LngLat[], scale: number): TileId[] {
  const out: TileId[] = [];
  const n = 2 ** MIN_LEAF_ZOOM;
  const seen = new Set<string>();
  const visit = (t: TileId) => {
    const d = distanceToTile(route, t);
    if (d > MAX_RANGE_M) return;
    if (t.z < MAX_ZOOM && d < SPLIT_WITHIN[t.z] * scale) {
      for (let i = 0; i < 4; i++) visit({ z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) });
    } else out.push(t);
  };
  for (const [lng, lat] of route) {
    const tileM = (40_075_017 * Math.cos((Math.min(84, Math.abs(lat) + 3) * Math.PI) / 180)) / n;
    const reach = Math.ceil(MAX_RANGE_M / tileM);
    const cx = Math.floor(mercX(lng) * n);
    const cy = Math.floor(mercY(lat) * n);
    for (let y = Math.max(0, cy - reach); y <= Math.min(n - 1, cy + reach); y++) {
      for (let x = cx - reach; x <= cx + reach; x++) {
        const k = `${x}/${y}`;
        if (seen.has(k)) continue;
        seen.add(k);
        visit({ z: MIN_LEAF_ZOOM, x, y });
      }
    }
  }
  return out;
}

function distanceToTile(route: LngLat[], t: TileId): number {
  const n = 2 ** t.z;
  const w = lngFromMercX(t.x / n), e = lngFromMercX((t.x + 1) / n);
  const north = latFromMercY(t.y / n), south = latFromMercY((t.y + 1) / n);
  let best = Infinity;
  for (const p of route) {
    const near: LngLat = [Math.min(e, Math.max(w, p[0])), Math.min(north, Math.max(south, p[1]))];
    best = Math.min(best, distance(p, near));
    if (best === 0) break;
  }
  return best;
}

/** Evenly spaced points along the track, dense enough to stand in for it. */
export function resample(segments: LngLat[][], spacing: number): LngLat[] {
  const out: LngLat[] = [];
  for (const seg of segments) {
    out.push(seg[0]);
    let carried = 0;
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1], b = seg[i];
      const d = distance(a, b);
      let at = spacing - carried;
      while (at < d) {
        const t = at / d;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        at += spacing;
      }
      carried = (carried + d) % spacing;
    }
    out.push(seg[seg.length - 1]);
  }
  return out;
}

/** Splits the track into stretches and keeps the highest point of each: the best lookout nearby. */
export function pickViewpoints(
  points: LngLat[],
  elevation: (p: LngLat) => number,
  count: number,
): LngLat[] {
  if (points.length <= count) return points;
  const picked = new Set<number>([0, points.length - 1]);
  for (let b = 0; b < count - 2; b++) {
    const from = Math.floor((b * points.length) / (count - 2));
    const to = Math.floor(((b + 1) * points.length) / (count - 2));
    let best = from, bestH = -Infinity;
    for (let i = from; i < to; i++) {
      const h = elevation(points[i]);
      if (h > bestH) { bestH = h; best = i; }
    }
    picked.add(best);
  }
  // Highest first: they reveal the most, which lets later viewpoints skip finished cells.
  return [...picked].map((i) => points[i]).sort((a, b) => elevation(b) - elevation(a));
}
