export type LngLat = [number, number];

export const EARTH_RADIUS = 6371008.8;
const RAD = Math.PI / 180;

export const mercX = (lng: number) => (lng + 180) / 360;
export const mercY = (lat: number) => {
  const s = Math.sin(lat * RAD);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
export const lngFromMercX = (x: number) => x * 360 - 180;
export const latFromMercY = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD;

export function distance(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLng = (b[0] - a[0]) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function trackLength(segments: LngLat[][]): number {
  let total = 0;
  for (const seg of segments) {
    for (let i = 1; i < seg.length; i++) total += distance(seg[i - 1], seg[i]);
  }
  return total;
}

export type Bounds = [number, number, number, number];

export function boundsOf(segmentSets: LngLat[][][]): Bounds | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const segs of segmentSets) for (const seg of segs) for (const [lng, lat] of seg) {
    if (lng < w) w = lng;
    if (lng > e) e = lng;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return w === Infinity ? null : [w, s, e, n];
}
