import { keyOf, TILE, type TileId } from './plan';

const TOP_ZOOM = 2;

export interface Node { tile: TileId; leaf: boolean; bands: Uint8Array }

/**
 * Adds half-resolution parents up to the overview zoom. A parent cell counts as visible at a
 * distance when at least two of its four children are, so zooming out keeps the same picture.
 */
export function buildPyramid(leaves: Node[]): Node[] {
  const out = leaves.filter((n) => n.bands.some((b) => b !== 0));
  const byZoom = new Map<number, Node[]>();
  for (const n of out) byZoom.set(n.tile.z, [...(byZoom.get(n.tile.z) ?? []), n]);
  for (let z = Math.max(0, ...byZoom.keys()); z > TOP_ZOOM; z--) {
    const parents = new Map<string, Node>();
    for (const child of byZoom.get(z) ?? []) {
      const tile = { z: z - 1, x: child.tile.x >> 1, y: child.tile.y >> 1 };
      const key = keyOf(tile);
      let parent = parents.get(key);
      if (!parent) parents.set(key, (parent = { tile, leaf: false, bands: new Uint8Array(TILE * TILE) }));
      shrinkInto(parent.bands, child.bands, child.tile.x & 1, child.tile.y & 1);
    }
    const made = [...parents.values()];
    out.push(...made);
    byZoom.set(z - 1, [...(byZoom.get(z - 1) ?? []), ...made]);
  }
  return out;
}

function shrinkInto(parent: Uint8Array, child: Uint8Array, qx: number, qy: number) {
  const half = TILE / 2;
  for (let y = 0; y < half; y++) {
    for (let x = 0; x < half; x++) {
      const o = y * 2 * TILE + x * 2;
      let first = 255, second = 255;
      for (let k = 0; k < 4; k++) {
        const b = child[o + (k & 1) + (k >> 1) * TILE] || 255;
        if (b < first) { second = first; first = b; } else if (b < second) second = b;
      }
      parent[(y + qy * half) * TILE + x + qx * half] = second === 255 ? 0 : second;
    }
  }
}
