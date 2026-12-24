import * as maplibregl from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Hike } from './db';
import { boundsOf } from './geo';
import type { ShadeRequest } from './shade.worker';
import { fetchDem } from './viewshed/dem';
import { MAX_ZOOM, parseKey } from './viewshed/plan';

maplibregl.setWorkerUrl(workerUrl);

const IMAGERY =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const CREDITS = 'Imagery © Esri, Maxar, Earthstar Geographics · Terrain © Mapterhorn';

const shader = new Worker(new URL('./shade.worker.ts', import.meta.url), { type: 'module' });
const pending = new Map<number, { resolve: (b: ImageBitmap) => void; reject: (e: Error) => void }>();
let requestId = 0;
shader.onmessage = ({ data }) => {
  const p = pending.get(data.id);
  pending.delete(data.id);
  if (data.bitmap) p?.resolve(data.bitmap); else p?.reject(new Error(data.error));
};
const ask = (r: ShadeRequest) => shader.postMessage(r);

const tileFrom = (url: string) => parseKey(url.split('://')[1]);

maplibregl.addProtocol('dem', async ({ url }, abort) => ({
  data: await fetchDem(tileFrom(url), abort.signal),
}));
maplibregl.addProtocol('shade', ({ url }) =>
  new Promise((resolve, reject) => {
    const id = requestId++;
    pending.set(id, { resolve: (data) => resolve({ data }), reject });
    ask({ type: 'tile', id, tile: tileFrom(url) });
  }));

export interface MapState {
  hikes: Hike[];
  showShade: boolean;
  darkness: number;
}

const routeData = (hikes: Hike[]): FeatureCollection => ({
  type: 'FeatureCollection',
  features: hikes.map((h) => ({
    type: 'Feature',
    properties: { id: h.id },
    geometry: { type: 'MultiLineString', coordinates: h.segments },
  })),
});

export function buildStyle(state: MapState, lineScale = 1): StyleSpecification {
  return {
    version: 8,
    sources: {
      imagery: { type: 'raster', tiles: [IMAGERY], tileSize: 256, maxzoom: 17, attribution: CREDITS },
      terrain: { type: 'raster-dem', tiles: ['dem://{z}/{x}/{y}'], tileSize: 512, maxzoom: MAX_ZOOM, encoding: 'terrarium' },
      shade: { type: 'raster', tiles: ['shade://{z}/{x}/{y}'], tileSize: 512, maxzoom: MAX_ZOOM },
      routes: { type: 'geojson', data: routeData(state.hikes) },
    },
    terrain: { source: 'terrain', exaggeration: 1 },
    sky: {
      'sky-color': '#5d8fc4',
      'horizon-color': '#cfdce8',
      'fog-color': '#cfdce8',
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.95,
    },
    layers: [
      { id: 'base', type: 'background', paint: { 'background-color': '#0b0f17' } },
      { id: 'imagery', type: 'raster', source: 'imagery', paint: { 'raster-fade-duration': 0 } },
      {
        id: 'shade',
        type: 'raster',
        source: 'shade',
        layout: { visibility: state.showShade ? 'visible' : 'none' },
        paint: { 'raster-opacity': state.darkness, 'raster-fade-duration': 0 },
      },
      {
        id: 'routes-outline',
        type: 'line',
        source: 'routes',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#10131a', 'line-width': 5 * lineScale, 'line-opacity': 0.7 },
      },
      {
        id: 'routes',
        type: 'line',
        source: 'routes',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ffb000', 'line-width': 2.5 * lineScale },
      },
    ],
  };
}

export const cameraOf = (map: maplibregl.Map) => ({
  center: map.getCenter(),
  zoom: map.getZoom(),
  pitch: map.getPitch(),
  bearing: map.getBearing(),
});

export class RouteMap {
  map: maplibregl.Map;

  constructor(private container: HTMLElement, private state: MapState) {
    this.map = this.create({ center: [-121.8, 47.2], zoom: 7 });
  }

  private create(camera: maplibregl.CameraOptions): maplibregl.Map {
    const map = new maplibregl.Map({
      container: this.container,
      style: buildStyle(this.state),
      ...camera,
      maxPitch: 80,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({}), 'bottom-right');
    // Phones drop the graphics context under memory pressure, and MapLibre does not
    // recover terrain textures from that.
    map.once('webglcontextrestored', () => {
      const camera = cameraOf(map);
      setTimeout(() => {
        map.remove();
        this.map = this.create(camera);
      });
    });
    return map;
  }

  private whenReady(fn: () => void) {
    if (this.map.getSource('routes')) fn(); else this.map.once('style.load', fn);
  }

  get current() { return this.state; }

  update(state: MapState, band: number) {
    this.state = state;
    ask({ type: 'select', hikeIds: state.hikes.map((h) => h.id), band });
    this.whenReady(() => {
      (this.map.getSource('routes') as maplibregl.GeoJSONSource).setData(routeData(this.state.hikes));
      this.map.setLayoutProperty('shade', 'visibility', this.state.showShade ? 'visible' : 'none');
      this.map.setPaintProperty('shade', 'raster-opacity', this.state.darkness);
      this.map.refreshTiles('shade');
    });
  }

  setDarkness(darkness: number) {
    this.state = { ...this.state, darkness };
    this.whenReady(() => this.map.setPaintProperty('shade', 'raster-opacity', darkness));
  }

  frame(hikes: Hike[], padding: maplibregl.PaddingOptions, flat: boolean) {
    const b = boundsOf(hikes.map((h) => h.segments));
    if (!b) return;
    this.map.fitBounds(b, { padding, pitch: flat ? 0 : 60, bearing: 0, maxZoom: 13.5, duration: 1200 });
  }

  setFlat(flat: boolean) {
    this.map.easeTo({ pitch: flat ? 0 : 60, ...(flat ? { bearing: 0 } : {}), duration: 700 });
  }
}
