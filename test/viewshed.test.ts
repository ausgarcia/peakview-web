import { describe, expect, it } from 'vitest';
import { EARTH_RADIUS, distance, latFromMercY, lngFromMercX, type LngLat } from '../src/geo';
import { buildPyramid } from '../src/viewshed/pyramid';
import { MAX_ZOOM, planTiles, resample, TILE } from '../src/viewshed/plan';
import { Scanner } from '../src/viewshed/scan';
import { HAZE_STOPS_KM } from '../src/viewshed/stops';
import { encodeHeight, Terrain } from '../src/viewshed/terrain';

const HOME: LngLat = [-121.5, 47.4];

function world(height: (p: LngLat) => number) {
  const tiles = planTiles([HOME], 400);
  const heights = tiles.map((t) => {
    const n = 2 ** t.z;
    const out = new Uint16Array(TILE * TILE);
    for (let r = 0; r < TILE; r++) {
      const lat = latFromMercY((t.y + (r + 0.5) / TILE) / n);
      for (let c = 0; c < TILE; c++) {
        out[r * TILE + c] = encodeHeight(height([lngFromMercX((t.x + (c + 0.5) / TILE) / n), lat]));
      }
    }
    return out;
  });
  return new Terrain(tiles, heights);
}

function* cells(t: Terrain, bands: Uint8Array[], stride: number) {
  for (const [i, tile] of t.tiles.entries()) {
    const n = 2 ** tile.z;
    for (let o = 0; o < TILE * TILE; o += stride) {
      const c = o % TILE, r = (o / TILE) | 0;
      const p: LngLat = [
        lngFromMercX((tile.x + (c + 0.5) / TILE) / n),
        latFromMercY((tile.y + (r + 0.5) / TILE) / n),
      ];
      yield { p, d: distance(HOME, p), band: bands[i][o] };
    }
  }
}

describe('viewshed', () => {
  it('sees flat ground only as far as the curvature horizon', () => {
    const t = world(() => 0);
    const s = new Scanner(t);
    s.scan(HOME);
    const horizon = Math.sqrt((2 * EARTH_RADIUS * 2) / 0.87);
    for (const { d, band } of cells(t, s.bands, 97)) {
      if (d < horizon * 0.8) expect(band).toBe(HAZE_STOPS_KM.findIndex((k) => k * 1000 >= d) + 1);
      if (d > horizon * 2.2) expect(band).toBe(0);
    }
  });

  it('hides ground behind a ring wall and shows taller peaks beyond it', () => {
    const t = world((p) => {
      const d = distance(HOME, p);
      if (d > 5_000 && d < 5_400) return 500;
      if (d > 40_000 && d < 42_000) return (d - 40_000) * 3;
      return 0;
    });
    const s = new Scanner(t);
    s.scan(HOME);
    let peaks = 0, seenPeaks = 0;
    for (const { d, band } of cells(t, s.bands, 97)) {
      if (d > 5_600 && d < 41_100) expect(band).toBe(0);
      if (d > 43_000) expect(band).toBe(0);
      if (d > 41_600 && d < 41_900) { peaks++; if (band) seenPeaks++; }
    }
    expect(peaks).toBeGreaterThan(10);
    expect(seenPeaks / peaks).toBeGreaterThan(0.95);
  });

  it('keeps the majority when zooming out', () => {
    const bands = new Uint8Array(TILE * TILE);
    bands[0] = 3; bands[1] = 7;
    bands[2] = 4;
    const parent = buildPyramid([{ tile: { z: MAX_ZOOM, x: 0, y: 0 }, leaf: true, bands }])
      .find((n) => n.tile.z === MAX_ZOOM - 1)!;
    expect(parent.bands[0]).toBe(7);
    expect(parent.bands[1]).toBe(0);
  });

  it('covers every zoom up to the whole world', () => {
    const bands = new Uint8Array(TILE * TILE).fill(3);
    const zooms = buildPyramid([{ tile: { z: 8, x: 40, y: 90 }, leaf: true, bands }]).map((n) => n.tile.z);
    expect(zooms).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
  });

  it('resamples at an even spacing', () => {
    const pts = resample([[[0, 0], [0, 0.01], [0, 0.03]]], 100);
    for (let i = 1; i < pts.length - 1; i++) expect(distance(pts[i - 1], pts[i])).toBeCloseTo(100, 0);
  });
});
