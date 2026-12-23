import { gunzipSync } from 'fflate';
import { distance, trackLength, type LngLat } from './geo';
import { MAX_ROUTE_BYTES, openZip } from './zip';

export interface ParsedRoute {
  name: string;
  /** Milliseconds since the epoch, when the file records it. */
  date: number | null;
  activity: string | null;
  segments: LngLat[][];
}

export interface ImportResult {
  routes: ParsedRoute[];
  /** Files that held no GPS track, such as indoor workouts. */
  withoutGps: number;
  failed: { name: string; reason: string }[];
}

const MIN_POINT_SPACING_M = 4;
/** Recordings that pause and resume further away than this did not travel in between. */
const MAX_GAP_M = 2_000;

export async function importFile(
  file: Blob,
  fileName: string,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<ImportResult> {
  const result: ImportResult = { routes: [], withoutGps: 0, failed: [] };
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());

  if (!isZip(head)) {
    collect(result, fileName, await attempt(fileName, async () =>
      parseRoute(new Uint8Array(await file.arrayBuffer()), fileName)));
    return finish(result);
  }

  const entries = await openZip(file);
  // Garmin's data export keeps its activities in zips inside the main zip.
  for (const inner of entries.filter((e) => /\.zip$/i.test(e.name))) {
    try {
      entries.push(...(await openZip(await inner.blob())));
    } catch (e) {
      result.failed.push({ name: inner.name, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  const isRoute = (n: string) =>
    /\.(gpx|tcx|fit|kml|kmz|geojson)(\.gz)?$/i.test(n) && !/(^|\/)(\.|__MACOSX)/.test(n);
  const csv = entries.find((e) => /(^|\/)activities\.csv$/i.test(e.name));
  const strava = csv ? stravaIndex(new TextDecoder().decode(await csv.read())) : new Map();
  const routes = entries.filter((e) => isRoute(e.name));

  for (const [i, entry] of routes.entries()) {
    const info = strava.get(baseName(entry.name));
    if (!/virtual/i.test(info?.activity ?? '')) {
      const parsed = await attempt(entry.name, async () => parseRoute(await entry.read(), entry.name));
      if (Array.isArray(parsed)) {
        for (const route of parsed) {
          route.name = info?.name || route.name;
          route.activity = info?.activity || route.activity;
          route.date ??= info?.date ?? null;
        }
      }
      collect(result, entry.name, parsed);
    } else {
      result.withoutGps++;
    }
    onProgress(i + 1, routes.length);
    if (i % 5 === 0) await new Promise((r) => setTimeout(r));
  }
  return finish(result, routes.length === 0 ? fileName : undefined);
}

function finish(result: ImportResult, emptyZip?: string): ImportResult {
  if (emptyZip) result.failed.push({ name: emptyZip, reason: 'No route files inside this zip' });
  return result;
}

function collect(result: ImportResult, name: string, parsed: ParsedRoute[] | Error) {
  if (parsed instanceof Error) result.failed.push({ name, reason: parsed.message });
  else if (parsed.length === 0) result.withoutGps++;
  else result.routes.push(...parsed);
}

async function attempt(_name: string, fn: () => Promise<ParsedRoute[]>): Promise<ParsedRoute[] | Error> {
  try {
    return await fn();
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

/** Formats are recognised by content, because Android often hides the real file name. */
export async function parseRoute(bytes: Uint8Array, fileName: string): Promise<ParsedRoute[]> {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true);
    if (size > MAX_ROUTE_BYTES) throw new Error('The file is too large');
    return parseRoute(gunzipSync(bytes), fileName.replace(/\.gz$/i, ''));
  }
  if (isZip(bytes)) {
    const entries = await openZip(new Blob([bytes as BlobPart]));
    const kmls = entries.filter((e) => /\.kml$/i.test(e.name));
    const out: ParsedRoute[] = [];
    for (const e of kmls) out.push(...(await parseRoute(await e.read(), fileName)));
    return out;
  }
  const fallback = titleFrom(fileName);
  if (String.fromCharCode(...bytes.slice(8, 12)) === '.FIT') return clean(await parseFit(bytes), fallback);

  const text = decodeText(bytes).trimStart();
  if (text.startsWith('{') || text.startsWith('[')) return clean(parseGeoJson(text), fallback);
  if (text.startsWith('<')) return clean(parseXml(text), fallback);
  throw new Error('Not a route file this app can read');
}

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder().decode(bytes);
}

type RawRoute = Omit<ParsedRoute, 'name'> & { name: string | null };

function parseXml(text: string): RawRoute[] {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('The file is damaged or incomplete');
  switch (doc.documentElement.localName.toLowerCase()) {
    case 'gpx': return parseGpx(doc);
    case 'trainingcenterdatabase': return parseTcx(doc);
    case 'kml': return parseKml(doc);
    default: throw new Error('Not a route file this app can read');
  }
}

const all = (el: Element | Document, name: string) => [...el.getElementsByTagNameNS('*', name)];
const childText = (el: Element, name: string) =>
  [...el.children].find((c) => c.localName === name)?.textContent?.trim() || null;
const toTime = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : null;
};

function parseGpx(doc: Document): RawRoute[] {
  const meta = all(doc, 'metadata')[0];
  const point = (p: Element): LngLat => [
    parseFloat(p.getAttribute('lon') ?? ''),
    parseFloat(p.getAttribute('lat') ?? ''),
  ];
  const route = (el: Element, groups: Element[][]): RawRoute => ({
    name: childText(el, 'name') ?? (meta ? childText(meta, 'name') : null),
    date: toTime(groups.flat()[0] && childText(groups.flat()[0], 'time')) ?? toTime(meta && childText(meta, 'time')),
    activity: childText(el, 'type'),
    segments: groups.map((g) => g.map(point)),
  });
  const tracks = all(doc, 'trk').map((t) => route(t, all(t, 'trkseg').map((s) => all(s, 'trkpt'))));
  // Planned routes repeat the recorded track in some exports, so they only count on their own.
  return tracks.some((t) => t.segments.flat().length)
    ? tracks
    : all(doc, 'rte').map((r) => route(r, [all(r, 'rtept')]));
}

function parseTcx(doc: Document): RawRoute[] {
  return [...all(doc, 'Activity'), ...all(doc, 'Course')].map((a) => ({
    name: childText(a, 'Notes') ?? childText(a, 'Name'),
    date: toTime(all(a, 'Time')[0]?.textContent),
    activity: a.getAttribute('Sport'),
    segments: all(a, 'Track').map((t) =>
      all(t, 'Position').map((p): LngLat => [
        parseFloat(childText(p, 'LongitudeDegrees') ?? ''),
        parseFloat(childText(p, 'LatitudeDegrees') ?? ''),
      ]),
    ),
  }));
}

function parseKml(doc: Document): RawRoute[] {
  const segments: LngLat[][] = [];
  let name: string | null = null;
  for (const mark of all(doc, 'Placemark')) {
    const found = [
      ...all(mark, 'LineString').map((l) =>
        (all(l, 'coordinates')[0]?.textContent ?? '').trim().split(/\s+/).map((c): LngLat => {
          const [lng, lat] = c.split(',').map(parseFloat);
          return [lng, lat];
        }),
      ),
      ...all(mark, 'Track').map((t) =>
        all(t, 'coord').map((c): LngLat => {
          const [lng, lat] = (c.textContent ?? '').trim().split(/\s+/).map(parseFloat);
          return [lng, lat];
        }),
      ),
    ];
    if (found.length) name ??= childText(mark, 'name');
    segments.push(...found);
  }
  return [{ name, date: toTime(all(doc, 'when')[0]?.textContent), activity: null, segments }];
}

function parseGeoJson(text: string): RawRoute[] {
  const segments: LngLat[][] = [];
  let name: string | null = null;
  let date: number | null = null;
  const visit = (node: any, props: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FeatureCollection') node.features?.forEach((f: any) => visit(f, {}));
    else if (node.type === 'Feature') visit(node.geometry, node.properties ?? {});
    else if (node.type === 'GeometryCollection') node.geometries?.forEach((g: any) => visit(g, props));
    else if (node.type === 'LineString' || node.type === 'MultiLineString') {
      name ??= typeof (props.name ?? props.title) === 'string' ? (props.name ?? props.title) : null;
      date ??= toTime(typeof props.time === 'string' ? props.time : null);
      const lines = node.type === 'LineString' ? [node.coordinates] : node.coordinates;
      for (const l of lines) segments.push(l.map((c: number[]): LngLat => [c[0], c[1]]));
    }
  };
  visit(JSON.parse(text), {});
  return [{ name, date, activity: null, segments }];
}

async function parseFit(bytes: Uint8Array): Promise<RawRoute[]> {
  const { Decoder, Stream } = await import('@garmin/fitsdk');
  const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
  const { messages } = decoder.read({ mergeHeartRates: false }) as { messages: any };
  const toDeg = 180 / 2 ** 31;
  const records = messages.recordMesgs ?? [];
  const points = records
    .filter((r: any) => r.positionLat != null && r.positionLong != null)
    .map((r: any): LngLat => [r.positionLong * toDeg, r.positionLat * toDeg]);
  const session = messages.sessionMesgs?.[0];
  const sport = session?.sport ?? messages.sportMesgs?.[0]?.sport;
  const started = session?.startTime ?? records[0]?.timestamp;
  return [{
    name: messages.courseMesgs?.[0]?.name ?? null,
    date: started instanceof Date ? started.getTime() : null,
    activity: typeof sport === 'string' ? sport : null,
    segments: [points],
  }];
}

function clean(routes: RawRoute[], fallbackName: string): ParsedRoute[] {
  const out: ParsedRoute[] = [];
  for (const r of routes) {
    const segments: LngLat[][] = [];
    let lng: number | null = null;
    for (const seg of r.segments) {
      let current: LngLat[] = [];
      for (const p of seg) {
        const valid = Math.abs(p[1]) < 85 && Math.abs(p[0]) <= 180 && (p[0] !== 0 || p[1] !== 0);
        if (!valid) continue;
        // Keeps a track that crosses the antimeridian continuous, so it can run past ±180.
        lng = lng === null ? p[0] : p[0] + 360 * Math.round((lng - p[0]) / 360);
        const last = current[current.length - 1];
        const gap = last ? distance(last, p) : Infinity;
        if (last && gap < MIN_POINT_SPACING_M) continue;
        // Planned lines legitimately have long straight legs, so only dense recordings are split.
        if (last && gap > MAX_GAP_M && seg.length > 200) {
          segments.push(current);
          current = [];
        }
        current.push([+lng.toFixed(6), +p[1].toFixed(6)]);
      }
      if (current.length) segments.push(current);
    }
    const kept = segments.filter((s) => s.length > 1);
    if (trackLength(kept) < 20) continue;
    out.push({
      name: r.name || fallbackName,
      date: r.date,
      activity: r.activity && r.activity !== 'generic' ? humanise(r.activity) : null,
      segments: kept,
    });
  }
  return out;
}

const humanise = (s: string) => {
  const spaced = s.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
const baseName = (path: string) => path.split('/').pop()!.toLowerCase();
const titleFrom = (file: string) =>
  // Garmin's export puts the account's email address in front of each file name.
  file.split('/').pop()!.replace(/^[^\s@]+@[^\s@]+?_(?=\d)/, '').replace(/(\.(gpx|tcx|fit|kml|kmz|geojson|json|zip))?(\.gz)?$/i, '').replace(/[_]+/g, ' ').trim() ||
  'Route';

/** Strava's bulk export keeps activity titles in activities.csv rather than in the route files. */
export function stravaIndex(csv: string) {
  const [header, ...rows] = parseCsv(csv);
  const col = (n: string) => header.findIndex((h) => h.trim().toLowerCase() === n);
  const [name, type, date, file] = ['activity name', 'activity type', 'activity date', 'filename'].map(col);
  const index = new Map<string, { name: string; activity: string; date: number | null }>();
  if (file < 0) return index;
  for (const row of rows) {
    if (!row[file]) continue;
    index.set(baseName(row[file]), {
      name: row[name]?.trim() ?? '',
      activity: row[type]?.trim() ?? '',
      date: toTime(row[date] && `${row[date]} UTC`),
    });
  }
  return index;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.length ? rows : [[]];
}
