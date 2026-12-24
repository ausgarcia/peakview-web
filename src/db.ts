import type { LngLat } from './geo';

export interface Hike {
  id: string;
  name: string;
  date: number | null;
  activity: string | null;
  segments: LngLat[][];
  lengthM: number;
  addedAt: number;
}

export interface ViewshedIndex {
  hikeId: string;
  version: number;
  /** Tile keys holding visible cells. Leaves also answer for every finer tile inside them. */
  leaves: string[];
  parents: string[];
}

/** Raise when the calculation changes so that saved results are redone. */
export const VIEWSHED_VERSION = 2;

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('peakview', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('hikes', { keyPath: 'id' });
      req.result.createObjectStore('viewsheds', { keyPath: 'hikeId' });
      req.result.createObjectStore('tiles');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

function wait<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Storage failed'));
  });
}

export async function loadHikes(): Promise<Hike[]> {
  return wait((await open()).transaction('hikes').objectStore('hikes').getAll());
}

export async function saveHikes(hikes: Hike[]) {
  const tx = (await open()).transaction('hikes', 'readwrite');
  for (const h of hikes) tx.objectStore('hikes').put(h);
  await done(tx);
}

const tilesOf = (hikeId: string) => IDBKeyRange.bound([hikeId], [hikeId, []]);

export async function deleteHike(id: string) {
  const tx = (await open()).transaction(['hikes', 'viewsheds', 'tiles'], 'readwrite');
  tx.objectStore('hikes').delete(id);
  tx.objectStore('viewsheds').delete(id);
  tx.objectStore('tiles').delete(tilesOf(id));
  await done(tx);
}

export async function loadIndexes(): Promise<ViewshedIndex[]> {
  const all: ViewshedIndex[] = await wait((await open()).transaction('viewsheds').objectStore('viewsheds').getAll());
  return all.filter((v) => v.version === VIEWSHED_VERSION);
}

export async function saveViewshed(index: ViewshedIndex, tiles: Map<string, Uint8Array>) {
  const tx = (await open()).transaction(['hikes', 'viewsheds', 'tiles'], 'readwrite');
  const store = tx.objectStore('tiles');
  // The hike may have been deleted while it was being calculated.
  if (await wait(tx.objectStore('hikes').getKey(index.hikeId))) {
    store.delete(tilesOf(index.hikeId));
    for (const [key, data] of tiles) store.put(data, [index.hikeId, key]);
    tx.objectStore('viewsheds').put(index);
  }
  await done(tx);
}

export async function loadTiles(hikeIds: string[], key: string): Promise<Uint8Array[]> {
  const store = (await open()).transaction('tiles').objectStore('tiles');
  const found = await Promise.all(hikeIds.map((id) => wait<Uint8Array | undefined>(store.get([id, key]))));
  return found.filter((d): d is Uint8Array => !!d);
}
