import { EARTH_RADIUS as R, lngFromMercX, type LngLat } from '../geo';
import { MAX_ZOOM, TILE } from './plan';
import { HAZE_STOPS_KM, MAX_RANGE_M } from './stops';
import { decodeHeight, rowLatitude, type Terrain } from './terrain';

export const EYE_HEIGHT_M = 2;
/** Light bends slightly towards the ground, which hides less than bare Earth curvature would. */
const REFRACTION = 0.13;
const DROP = (1 - REFRACTION) / (2 * R);

/** Rays per 90° face. */
const RAYS = 1024;
/** Sample i on a ray lies SPACING * i² metres out: 11 m apart at 1 km, 110 m at 100 km. */
const SPACING = 0.03;
/** Ground nearer than one terrain cell is interpolated, so it must not block a view. */
const FIRST = Math.ceil(Math.sqrt(13 / SPACING));
const STEPS = Math.ceil(Math.sqrt(MAX_RANGE_M / SPACING)) + 1;
const KNOT = 16;
const BLOCKED = 1e9;
const RAD = Math.PI / 180;

const stopSq = HAZE_STOPS_KM.map((km) => (km * 1000) ** 2);
/** Squared distance below which a cell already holding band b can still improve. */
const improveSq = Float64Array.from([
  stopSq[stopSq.length - 1], 0, ...stopSq.slice(0, -1),
]);

const stepM = new Float64Array(STEPS);
const stepT = new Float64Array(STEPS);
for (let i = 0; i < STEPS; i++) {
  stepM[i] = SPACING * i * i;
  const a = Math.floor(i / KNOT) * KNOT;
  const ma = SPACING * a * a, mb = SPACING * (a + KNOT) ** 2;
  stepT[i] = (stepM[i] - ma) / (mb - ma);
}

/**
 * Marks what one viewpoint can see.
 *
 * Positions are projected onto the viewpoint's tangent plane, where great circles are straight
 * lines. Each 90° face gets a fan of rays that record the steepest slope met so far; a cell is
 * visible when it rises above that slope. Slopes use distance along the face axis, so both
 * sides of the comparison share the same scale.
 */
export class Scanner {
  readonly bands: Uint8Array[];
  private readonly horizon = new Float32Array((RAYS + 1) * STEPS);
  private readonly sinLat: Float64Array[];
  private readonly cosLat: Float64Array[];
  private readonly sinD = new Float64Array(TILE);
  private readonly cosD = new Float64Array(TILE);

  constructor(private readonly terrain: Terrain) {
    this.bands = terrain.tiles.map(() => new Uint8Array(TILE * TILE));
    const lat = (f: (v: number) => number) =>
      terrain.tiles.map((t) => Float64Array.from({ length: TILE }, (_, r) => f(rowLatitude(t, r) * RAD)));
    this.sinLat = lat(Math.sin);
    this.cosLat = lat(Math.cos);
  }

  scan([lng, lat]: LngLat) {
    const ground = this.terrain.atLngLat(lng, lat);
    if (Number.isNaN(ground)) return;
    const eye = ground + EYE_HEIGHT_M;
    const faces = this.terrain.tiles.map((_, i) => this.facesOf(i, lng, lat));
    for (let face = 0; face < 4; face++) {
      this.castRays(face, lng, lat, eye);
      for (let i = 0; i < faces.length; i++) {
        if (faces[i] & (1 << face)) this.markTile(i, face, lng, lat, eye);
      }
    }
  }

  private castRays(face: number, lng: number, lat: number, eye: number) {
    const { terrain, horizon } = this;
    const sin0 = Math.sin(lat * RAD), cos0 = Math.cos(lat * RAD);
    const world = TILE * 2 ** MAX_ZOOM;
    const rise = terrain.maxHeight - eye;

    for (let r = 0; r <= RAYS; r++) {
      const s = (r * 2) / RAYS - 1;
      const stretch = 1 + s * s;
      const base = r * STEPS;
      const ux = face === 0 || face === 2 ? s : face === 1 ? 1 : -1;
      const uy = face === 0 ? 1 : face === 2 ? -1 : s;
      let steepest = -BLOCKED;
      let ax = 0, ay = 0, bx = 0, by = 0, knot = -1;
      let i = FIRST;
      horizon.fill(-BLOCKED, base, base + FIRST);
      for (; i < STEPS; i++) {
        const m = stepM[i];
        const k = (i / KNOT) | 0;
        if (k !== knot) {
          for (let e = 0; e < 2; e++) {
            if (e === 0 && k === knot + 1 && knot >= 0) { ax = bx; ay = by; continue; }
            const mk = (SPACING * ((k + e) * KNOT) ** 2) / R;
            const x = ux * mk, y = uy * mk;
            const c = Math.sqrt(1 - x * x - y * y);
            const sinP = c * sin0 + y * cos0;
            const px = (lng + Math.atan2(x, c * cos0 - y * sin0) / RAD + 180) / 360 * world;
            const py = (0.5 - Math.log((1 + sinP) / (1 - sinP)) / (4 * Math.PI)) * world;
            if (e === 0) { ax = px; ay = py; } else { bx = px; by = py; }
          }
          knot = k;
        }
        const t = stepT[i];
        const h = terrain.at(ax + (bx - ax) * t, ay + (by - ay) * t);
        const drop = DROP * m * m * stretch;
        if (h === h) {
          const slope = (h - eye - drop) / m;
          if (slope > steepest) steepest = slope;
        }
        horizon[base + i] = steepest;
        // Nothing further out is tall enough to show above this.
        if (steepest * m > rise - drop && rise > 0) { i++; break; }
      }
      horizon.fill(BLOCKED, base + i, base + STEPS);
    }
  }

  private markTile(index: number, face: number, lng: number, lat: number, eye: number) {
    const { terrain, horizon, sinD, cosD } = this;
    const tile = terrain.tiles[index];
    const heights = terrain.heights[index];
    const bands = this.bands[index];
    const sinLat = this.sinLat[index], cosLat = this.cosLat[index];
    const sin0 = Math.sin(lat * RAD), cos0 = Math.cos(lat * RAD);
    const n = 2 ** tile.z;
    for (let c = 0; c < TILE; c++) {
      const d = (lngFromMercX((tile.x + (c + 0.5) / TILE) / n) - lng) * RAD;
      sinD[c] = Math.sin(d);
      cosD[c] = Math.cos(d);
    }
    const vertical = face === 0 || face === 2;
    const sign = face < 2 ? 1 : -1;
    const half = RAYS / 2;

    for (let row = 0; row < TILE; row++) {
      const cosP = cosLat[row] * R;
      const yA = cos0 * sinLat[row] * R;
      const yB = sin0 * cosP;
      const cell = (2 * Math.PI * cosP) / (n * TILE);
      const slack = (cell * 0.75) / (2 * SPACING);
      const base = row * TILE;
      for (let c = 0; c < TILE; c++) {
        const x = cosP * sinD[c];
        const y = yA - yB * cosD[c];
        const m = (vertical ? y : x) * sign;
        const side = vertical ? x : y;
        if (m <= 0 || side > m || side < -m) continue;
        const d2 = x * x + y * y;
        const at = base + c;
        if (d2 >= improveSq[bands[at]]) continue;

        const i = Math.sqrt(m / SPACING);
        const before = (i - slack / i) | 0;
        if (before >= FIRST) {
          const u = (side / m + 1) * half;
          const j = u >= RAYS ? RAYS - 1 : u | 0;
          const f = u - j;
          const o = j * STEPS + before;
          const slope = horizon[o] * (1 - f) + horizon[o + STEPS] * f;
          if (decodeHeight(heights[at]) + 0.5 - eye - DROP * d2 < slope * m) continue;
        }
        let b = 0;
        while (d2 > stopSq[b]) b++;
        bands[at] = b + 1;
      }
    }
  }

  /** Bit per face (N, E, S, W) that a tile may touch, judged from points around its edge. */
  private facesOf(index: number, lng: number, lat: number): number {
    const t = this.terrain.tiles[index];
    const n = 2 ** t.z;
    const left = lngFromMercX(t.x / n), right = lngFromMercX((t.x + 1) / n);
    const sin0 = Math.sin(lat * RAD), cos0 = Math.cos(lat * RAD);
    const sinLat = this.sinLat[index], cosLat = this.cosLat[index];
    if (lng >= left && lng <= right) {
      const s = Math.sin(lat * RAD);
      if (s <= sinLat[0] + 0.001 && s >= sinLat[TILE - 1] - 0.001) return 15;
    }
    let mask = 0;
    let nearest = Infinity;
    const probe = (row: number, f: number) => {
      const d = (left + (right - left) * f - lng) * RAD;
      const x = cosLat[row] * Math.sin(d);
      const y = cos0 * sinLat[row] - sin0 * cosLat[row] * Math.cos(d);
      nearest = Math.min(nearest, x * x + y * y);
      const slop = 0.02 * Math.max(Math.abs(x), Math.abs(y));
      if (y > 0 && y >= Math.abs(x) - slop) mask |= 1;
      if (x > 0 && x >= Math.abs(y) - slop) mask |= 2;
      if (y < 0 && -y >= Math.abs(x) - slop) mask |= 4;
      if (x < 0 && -x >= Math.abs(y) - slop) mask |= 8;
    };
    for (let i = 0; i <= 16; i++) {
      const f = i / 16;
      const row = Math.round(f * (TILE - 1));
      probe(0, f); probe(TILE - 1, f); probe(row, 0); probe(row, 1);
    }
    return Math.sqrt(nearest) * R > MAX_RANGE_M * 1.02 ? 0 : mask;
  }
}
