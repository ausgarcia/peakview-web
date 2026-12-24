import { Encoder, Profile } from '@garmin/fitsdk';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importFile, type ParsedRoute } from '../src/parse';

const LINE = [[-121.75, 47.48], [-121.74, 47.49], [-121.73, 47.5]];

const gpx = `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Ridge</name><type>hiking</type>
<trkseg>${LINE.map(([x, y]) => `<trkpt lat="${y}" lon="${x}"><time>2024-07-04T15:00:00Z</time></trkpt>`).join('')}</trkseg></trk></gpx>`;
const gpxRoute = `<gpx><rte><name>Plan</name>${LINE.map(([x, y]) => `<rtept lat="${y}" lon="${x}"/>`).join('')}</rte></gpx>`;
const tcx = `<?xml version="1.0"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Id>x</Id><Lap><Track>
${LINE.map(([x, y]) => `<Trackpoint><Time>2024-07-04T15:00:00Z</Time><Position><LatitudeDegrees>${y}</LatitudeDegrees><LongitudeDegrees>${x}</LongitudeDegrees></Position></Trackpoint>`).join('')}
</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Summit</name><Point><coordinates>1,2</coordinates></Point></Placemark>
<Placemark><name>Loop</name><LineString><coordinates>${LINE.map((p) => `${p.join(',')},100`).join('\n')}</coordinates></LineString></Placemark></Document></kml>`;
const gxTrack = `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Placemark><name>Watch</name><gx:Track>
${LINE.map((p) => `<when>2024-07-04T15:00:00Z</when><gx:coord>${p.join(' ')} 100</gx:coord>`).join('')}</gx:Track></Placemark></kml>`;
const geojson = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Geo' }, geometry: { type: 'LineString', coordinates: LINE } }] });

function fit(gps = true) {
  const e = new Encoder();
  const semi = (d: number) => Math.round(d * (2 ** 31 / 180));
  const at = new Date('2024-07-04T15:00:00Z');
  e.onMesg(Profile.MesgNum.FILE_ID, { type: 'activity', manufacturer: 'garmin', product: 1, timeCreated: at, serialNumber: 1 } as any);
  for (const [x, y] of LINE) {
    e.onMesg(Profile.MesgNum.RECORD, { timestamp: at, heartRate: 120, ...(gps ? { positionLat: semi(y), positionLong: semi(x) } : {}) } as any);
  }
  e.onMesg(Profile.MesgNum.SESSION, { timestamp: at, startTime: at, sport: 'hiking' } as any);
  return e.close();
}

const read = (data: Uint8Array | string, name: string) =>
  importFile(new Blob([data as BlobPart]), name);

function expectLine(r: ParsedRoute) {
  const pts = r.segments.flat();
  expect(pts).toHaveLength(3);
  pts.forEach((p, i) => {
    expect(p[0]).toBeCloseTo(LINE[i][0], 5);
    expect(p[1]).toBeCloseTo(LINE[i][1], 5);
  });
}

describe('route files', () => {
  it.each([
    ['a.gpx', gpx, 'Ridge'],
    ['plan.gpx', gpxRoute, 'Plan'],
    ['ride_1.tcx', tcx, 'ride 1'],
    ['ride.tcx', `          ${tcx}`, 'ride'],
    ['a.kml', kml, 'Loop'],
    ['b.kml', gxTrack, 'Watch'],
    ['a.geojson', geojson, 'Geo'],
    ['walk.fit', fit(), 'walk'],
    ['walk.fit.gz', gzipSync(fit()), 'walk'],
    ['content-1234', gzipSync(strToU8(gpx)), 'Ridge'],
    ['a.kmz', zipSync({ 'doc.kml': strToU8(kml) }), 'Loop'],
  ])('reads %s', async (name, data, title) => {
    const { routes, failed } = await read(data, name);
    expect(failed).toEqual([]);
    expect(routes).toHaveLength(1);
    expect(routes[0].name).toBe(title);
    expectLine(routes[0]);
  });

  it('keeps the date and activity type', async () => {
    for (const [d, n] of [[gpx, 'a.gpx'], [fit(), 'a.fit']] as const) {
      const [r] = (await read(d, n)).routes;
      expect(r.date).toBe(Date.parse('2024-07-04T15:00:00Z'));
      expect(r.activity).toBe('Hiking');
    }
  });

  it('reads a whole Strava export', async () => {
    const csv = 'Activity ID,Activity Date,Activity Name,Activity Type,Filename\n' +
      '1,"Jul 4, 2024, 3:00:00 PM","Si, the ""big"" one",Hike,activities/1.fit.gz\n' +
      '2,"Jul 5, 2024, 3:00:00 PM",Zwift,Virtual Ride,activities/2.gpx\n' +
      '3,"Jul 6, 2024, 3:00:00 PM",Gym,Workout,activities/3.fit.gz\n';
    const zip = zipSync({
      'activities.csv': strToU8(csv),
      'activities/1.fit.gz': gzipSync(fit()),
      'activities/2.gpx': strToU8(gpx),
      'activities/3.fit.gz': gzipSync(fit(false)),
      'activities/4.gpx': strToU8('<gpx><trk>'),
      'media/photo.jpg': new Uint8Array(5000),
    });
    const { routes, withoutGps, failed } = await read(zip, 'export.zip');
    expect(routes.map((r) => [r.name, r.activity])).toEqual([['Si, the "big" one', 'Hike']]);
    expect(withoutGps).toBe(2);
    expect(failed.map((f) => f.name)).toEqual(['activities/4.gpx']);
  });

  it('explains files it cannot read', async () => {
    expect((await read('hello', 'notes.txt')).failed[0].reason).toMatch(/Not a route file/);
    expect((await read(zipSync({ 'a.txt': strToU8('x') }), 'a.zip')).failed[0].reason).toMatch(/No route files/);
  });

  it('reads a Garmin export with zips inside the zip', async () => {
    const inner = zipSync({ 'me@mail.com_123.fit': fit(), 'me@mail.com_124.fit': fit(false) });
    for (const level of [0, 6] as const) {
      const zip = zipSync({
        'DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip': [inner, { level }],
        'DI_CONNECT/broken.zip': strToU8('not a zip'),
      });
      const { routes, withoutGps, failed } = await read(zip, 'garmin.zip');
      expect(routes.map((r) => r.name)).toEqual(['123']);
      expect(withoutGps).toBe(1);
      expect(failed.map((f) => f.name)).toEqual(['DI_CONNECT/broken.zip']);
    }
  });

  it('refuses files that claim to unpack to an enormous size', async () => {
    const gz = gzipSync(strToU8(gpx));
    new DataView(gz.buffer, gz.byteOffset).setUint32(gz.length - 4, 0xfffffff0, true);
    expect((await read(gz, 'a.gpx.gz')).failed[0].reason).toMatch(/too large/);

    const zip = zipSync({ 'a.gpx': strToU8(gpx) });
    const v = new DataView(zip.buffer, zip.byteOffset);
    const dir = v.getUint32(zip.length - 6, true);
    v.setUint32(dir + 24, 0xfffffff0, true);
    expect((await read(zip, 'a.zip')).failed[0].reason).toMatch(/too large/);

    const outer = zipSync({ 'b.zip': zip });
    const o = new DataView(outer.buffer, outer.byteOffset);
    const outerDir = o.getUint32(outer.length - 6, true);
    // ZIP64 sizes are the only way to claim more than 4 GB, so swap in an extra field.
    const extra = new Uint8Array(12);
    new DataView(extra.buffer).setUint16(0, 1, true);
    new DataView(extra.buffer).setUint16(2, 8, true);
    new DataView(extra.buffer).setBigUint64(4, 2n ** 40n, true);
    const at = outerDir + 46 + 'b.zip'.length;
    const big = new Uint8Array(outer.length + 12);
    big.set(outer.subarray(0, at)); big.set(extra, at); big.set(outer.subarray(at), at + 12);
    const b = new DataView(big.buffer);
    b.setUint32(outerDir + 24, 0xffffffff, true);
    b.setUint16(outerDir + 30, 12, true);
    b.setUint32(big.length - 10, o.getUint32(outer.length - 10, true) + 12, true);
    expect((await read(big, 'b.zip')).failed[0]).toEqual({ name: 'b.zip', reason: 'The file is too large' });
  });

  it('keeps a track across the antimeridian continuous', async () => {
    const line = [[179.99, -16.8], [179.999, -16.8], [-179.99, -16.8], [-179.98, -16.8]];
    const { routes } = await read(JSON.stringify({ type: 'LineString', coordinates: line }), 'fiji.geojson');
    expect(routes[0].segments[0].map((p) => p[0])).toEqual([179.99, 179.999, 180.01, 180.02]);
  });

  it('reads the bundled sample', async () => {
    const { routes } = await read(readFileSync('public/sample.gpx'), 'sample.gpx');
    expect(routes[0].segments.flat().length).toBeGreaterThan(200);
  });
});
