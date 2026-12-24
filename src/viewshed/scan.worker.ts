import type { LngLat } from '../geo';
import type { TileId } from './plan';
import { Scanner } from './scan';
import { Terrain } from './terrain';

export interface ScanJob { tiles: TileId[]; heights: Uint16Array[]; viewpoints: LngLat[] }

const post = self.postMessage.bind(self) as (message: unknown, transfer?: Transferable[]) => void;

self.onmessage = ({ data }: MessageEvent<ScanJob>) => {
  const scanner = new Scanner(new Terrain(data.tiles, data.heights));
  for (const p of data.viewpoints) {
    scanner.scan(p);
    post({ scanned: 1 });
  }
  post({ bands: scanner.bands }, scanner.bands.map((b) => b.buffer));
};
