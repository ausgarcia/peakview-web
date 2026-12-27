import './style.css';
import { deleteHike, loadHikes, loadIndexes, saveHikes, type Hike } from './db';
import { expectedSeconds, humanTime, learnSpeed } from './estimate';
import { trackLength } from './geo';
import { RouteMap } from './map';
import { onFilesOpened, saveImage } from './native';
import { importFile, type ParsedRoute } from './parse';
import type { EngineReply, EngineRequest } from './viewshed/engine.worker';
import { HAZE_STOPS_KM } from './viewshed/stops';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const phone = matchMedia('(max-width: 760px)');
const handheld = matchMedia('(pointer: coarse)').matches;

interface Settings { band: number; darkness: number; units: 'mi' | 'km'; hidden: string[]; speed: number | null }
const settings: Settings = {
  band: HAZE_STOPS_KM.indexOf(80) + 1,
  darkness: 70,
  units: /^(en-(US|GB)|en)$/.test(navigator.language) ? 'mi' : 'km',
  hidden: [],
  speed: null,
  ...JSON.parse(localStorage.getItem('settings') ?? '{}'),
};
const persist = () => {
  settings.hidden = hikes.filter((h) => !selected.has(h.id)).map((h) => h.id);
  localStorage.setItem('settings', JSON.stringify(settings));
};

let hikes: Hike[] = [];
let selected = new Set<string>();
const ready = new Set<string>();
const failed = new Map<string, string>();
let view: RouteMap;

// ---------- Formatting ----------

const inUnits = (km: number) => (settings.units === 'mi' ? km / 1.609344 : km);
const length = (m: number) => `${inUnits(m / 1000).toFixed(1)} ${settings.units}`;
const sight = (km: number) => {
  const v = inUnits(km);
  return `${v < 10 ? +v.toFixed(1) : Math.round(v)} ${settings.units}`;
};
const hazeName = (km: number) =>
  km <= 5 ? 'Thick smoke' : km <= 15 ? 'Heavy haze' : km <= 40 ? 'Hazy' : km <= 80 ? 'Light haze' : km <= 160 ? 'Clear' : 'Crystal clear';
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

// ---------- Library ----------

function idFor(r: ParsedRoute): string {
  let h = 0x811c9dc5;
  const text = `${r.date}|${r.segments.map((s) => s.join()).join('|')}`;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(36)}-${r.segments.flat().length.toString(36)}`;
}

const sortHikes = () => hikes.sort((a, b) => (b.date ?? b.addedAt) - (a.date ?? a.addedAt));
const shown = () => hikes.filter((h) => selected.has(h.id));

let imports: Promise<void> = Promise.resolve();

/** One import at a time, so each one sees the hikes the previous one saved. */
function addFiles(files: File[], ask = true): Promise<void> {
  const run = () => importFiles(files, ask);
  return (imports = imports.then(run, run));
}

async function importFiles(files: File[], ask: boolean) {
  if (!files.length) return;
  const added: Hike[] = [];
  const found = new Set<string>();
  let withoutGps = 0, repeats = 0;
  const problems: { name: string; reason: string }[] = [];
  // Computed from the tracks, so hikes saved with an older id format still count.
  const known = new Map(hikes.map((h) => [idFor(h), h.id]));
  for (const file of files) {
    busy(`Reading ${file.name}`);
    try {
      const result = await importFile(file, file.name, (n, total) => busy(`Reading route ${n} of ${total}`));
      withoutGps += result.withoutGps;
      problems.push(...result.failed);
      for (const r of result.routes) {
        const id = idFor(r);
        const saved = known.get(id);
        found.add(saved ?? id);
        if (saved) { repeats++; continue; }
        known.set(id, id);
        added.push({ ...r, id, lengthM: trackLength(r.segments), addedAt: Date.now() });
      }
    } catch (e) {
      problems.push({ name: file.name, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  busy(null);
  // Hidden hikes that never finished are shown again, so they get calculated too.
  const resumed = hikes.filter((h) => found.has(h.id) && !selected.has(h.id) && !ready.has(h.id) && !failed.has(h.id));
  const seconds = expectedSeconds([...added, ...resumed].map((h) => h.lengthM), handheld, settings.speed ?? 1);
  if (ask && added.length && !(await review(files, added, seconds, { repeats, withoutGps, unread: problems.length }))) return;
  for (const id of found) selected.add(id);
  try {
    if (added.length) {
      await saveHikes(added);
      hikes.push(...added);
      sortHikes();
      navigator.storage?.persist?.();
    }
  } catch {
    for (const h of added) selected.delete(h.id);
    toast('There is not enough storage on this device to save these hikes.');
    return;
  }
  const notes = [
    added.length ? `Added ${plural(added.length, 'hike')}.` : '',
    repeats ? `${plural(repeats, 'hike')} already in your library.` : '',
    withoutGps ? `Skipped ${plural(withoutGps, 'file')} without GPS.` : '',
    problems.length === 1 ? `Could not read ${problems[0].name}: ${problems[0].reason}.` : '',
    problems.length > 1 ? `Could not read ${plural(problems.length, 'file')}.` : '',
  ].filter(Boolean);
  toast(notes.join(' ') || 'No route found in that file.');
  changed();
  if (added.length) frame(added);
}

/** Shows what is about to be added and how long it will take. Resolves to false when cancelled. */
function review(
  files: File[],
  added: Hike[],
  seconds: number,
  skipped: { repeats: number; withoutGps: number; unread: number },
): Promise<boolean> {
  const dates = added.flatMap((h) => h.date ?? []).sort((a, b) => a - b);
  const first = dates.length ? day(dates[0]) : '', last = dates.length ? day(dates[dates.length - 1]) : '';
  const facts: [string, string | false][] = [
    ['File', files.length === 1 ? files[0].name : `${files.length.toLocaleString()} files`],
    ['New hikes', added.length.toLocaleString()],
    [added.length === 1 ? 'Distance' : 'Total distance', length(added.reduce((sum, h) => sum + h.lengthM, 0))],
    [first === last ? 'Date' : 'Dates', first === last ? first : `${first} to ${last}`],
    ['Already added', skipped.repeats > 0 && skipped.repeats.toLocaleString()],
    ['Without GPS', skipped.withoutGps > 0 && plural(skipped.withoutGps, 'file')],
    ['Could not be read', skipped.unread > 0 && plural(skipped.unread, 'file')],
    ['Time to calculate', humanTime(seconds)],
  ];
  $('review-title').textContent = added.length === 1 ? `Add ${added[0].name}?` : `Add ${plural(added.length, 'hike')}?`;
  $('review-facts').replaceChildren(...facts.filter(([, value]) => value).flatMap(([label, value]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value as string;
    return [dt, dd];
  }));
  $('review-note').textContent = [
    settings.speed === null && 'This is a rough guess until this device has finished its first hike.',
    'Keep PeakView open while it calculates. You can pause and finish later.',
  ].filter(Boolean).join(' ');

  const dialog = $<HTMLDialogElement>('review');
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'add'), { once: true });
  });
}

async function remove(h: Hike) {
  hikes = hikes.filter((x) => x !== h);
  selected.delete(h.id);
  ready.delete(h.id);
  if (running?.hike.id === h.id) stopRun();
  changed();
  await deleteHike(h.id);
}

const filtered = () => {
  const words = $<HTMLInputElement>('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  return hikes.filter((h) => {
    const text = `${h.name} ${h.activity ?? ''} ${h.date ? `${day(h.date)} ${new Date(h.date).getFullYear()}` : ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
};

function renderList() {
  const list = filtered();
  const narrowed = list.length !== hikes.length;
  $('empty').hidden = hikes.length > 0;
  $('controls').hidden = $('library').hidden = hikes.length === 0;
  $('count').textContent = `${shown().length} of ${plural(hikes.length, 'hike')} shown`;
  $('all').textContent = narrowed ? 'Only these' : 'All time';
  $('hikes').replaceChildren(...list.map((h) => {
    const li = document.createElement('li');
    const tick = document.createElement('label');
    tick.className = 'tick';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = selected.has(h.id);
    box.setAttribute('aria-label', `Show ${h.name}`);
    box.onchange = () => {
      if (box.checked) selected.add(h.id); else selected.delete(h.id);
      changed();
    };
    tick.append(box);

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'open';
    open.title = 'Show only this hike';
    const name = document.createElement('span');
    name.textContent = h.name;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = [
      h.date && day(h.date), length(h.lengthM), h.activity,
      failed.has(h.id) ? 'Failed' : selected.has(h.id) && !ready.has(h.id) && 'Waiting',
    ].filter(Boolean).join(' · ');
    open.append(name, meta);
    open.onclick = () => {
      selected = new Set([h.id]);
      changed();
      frame([h]);
    };

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'remove';
    del.textContent = '×';
    del.setAttribute('aria-label', `Delete ${h.name}`);
    del.onclick = () => { if (confirm(`Delete "${h.name}" from PeakView?`)) remove(h); };
    li.append(tick, open, del);
    return li;
  }));
}

function changed() {
  persist();
  renderList();
  refreshMap();
  pump();
}

function refreshMap() {
  const list = shown();
  view.update(
    { hikes: list, showShade: list.some((h) => ready.has(h.id)), darkness: settings.darkness / 100 },
    settings.band,
  );
  $<HTMLButtonElement>('save').disabled = $<HTMLButtonElement>('fit').disabled = list.length === 0;
}

// ---------- Calculation queue ----------

let running: { hike: Hike; worker: Worker } | null = null;
let paused = false;
let wake: { release(): Promise<void> } | null = null;

const waiting = () => shown().filter((h) => !ready.has(h.id) && !failed.has(h.id));

function stopRun() {
  running?.worker.terminate();
  running = null;
}

function pump() {
  if (running && !selected.has(running.hike.id)) stopRun();
  const queue = waiting();
  $('progress').hidden = queue.length === 0;
  if (!queue.length || paused) { wake?.release(); wake = null; }
  if (!queue.length) return;
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  if (paused) {
    $('progress-text').textContent = `Paused. ${plural(queue.length, 'hike')} left`;
    return;
  }
  if (running) return;
  keepAwake();
  const hike = queue[0];
  const worker = new Worker(new URL('./viewshed/engine.worker.ts', import.meta.url), { type: 'module' });
  const run = (running = { hike, worker });
  const started = performance.now();
  let slept = document.hidden;
  const onHide = () => { slept = true; };
  document.addEventListener('visibilitychange', onHide, { once: true });
  const finish = (error?: string) => {
    if (running !== run) return;
    stopRun();
    document.removeEventListener('visibilitychange', onHide);
    // Phones suspend the page in the background, which would make the device look slow.
    if (!error && !slept) {
      const expected = expectedSeconds([hike.lengthM], handheld);
      settings.speed = learnSpeed(settings.speed, (performance.now() - started) / 1000 / expected);
      persist();
    }
    if (error) {
      failed.set(hike.id, error);
      toast(`Could not work out the view from ${hike.name}: ${error}`, 'Try again', () => {
        failed.clear();
        changed();
      });
    } else ready.add(hike.id);
    renderList();
    refreshMap();
    pump();
  };
  progress(hike, queue.length, 'terrain', 0);
  worker.onerror = (e) => finish(e.message || 'the calculation stopped');
  worker.onmessage = ({ data }: MessageEvent<EngineReply>) => {
    if ('stage' in data) { if (running === run) progress(hike, waiting().length, data.stage, data.fraction); }
    else finish('error' in data ? data.error : undefined);
  };
  const cores = navigator.hardwareConcurrency || 4;
  const request: EngineRequest = {
    hike,
    maxTiles: handheld ? 130 : 260,
    workers: Math.max(1, Math.min(handheld ? 3 : 6, cores - 1)),
  };
  worker.postMessage(request);
}

function progress(h: Hike, left: number, stage: 'terrain' | 'scan', fraction: number) {
  const what = stage === 'terrain' ? 'Loading terrain for' : 'Finding the view from';
  $('progress-text').textContent = `${what} ${h.name}${left > 1 ? ` (${left} left)` : ''}`;
  $<HTMLProgressElement>('progress-bar').value = stage === 'terrain' ? fraction * 0.35 : 0.35 + fraction * 0.65;
}

async function keepAwake() {
  if (wake || !('wakeLock' in navigator)) return;
  try {
    const lock = await (navigator as any).wakeLock.request('screen');
    if (wake || !running) { lock.release(); return; }
    wake = lock;
    lock.addEventListener('release', () => { if (wake === lock) wake = null; });
  } catch { /* Denied on low battery; the calculation still runs. */ }
}

// ---------- Messages ----------

let toastTimer = 0;
function toast(text: string, action?: string, run?: () => void) {
  const el = $('toast');
  el.replaceChildren(text);
  if (action && run) {
    const b = document.createElement('button');
    b.className = 'quiet';
    b.textContent = action;
    b.onclick = () => { el.hidden = true; run(); };
    el.append(b);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), action ? 12_000 : 6_000);
}

function busy(text: string | null) {
  $('busy').hidden = text === null;
  $('busy').querySelector('p')!.textContent = text ?? '';
}

// ---------- Controls ----------

let flat = false;

function frame(list: Hike[]) {
  const sheet = phone.matches ? $('panel').offsetHeight : 0;
  view.frame(list, { top: 90, left: 50, right: 60, bottom: sheet + 50 }, flat);
}

function showControls() {
  const km = HAZE_STOPS_KM[settings.band - 1];
  $<HTMLInputElement>('haze').value = String(settings.band);
  $('haze-value').textContent = `${hazeName(km)}, see up to ${sight(km)}`;
  $<HTMLInputElement>('dark').value = String(settings.darkness);
  $('dark-value').textContent = `${settings.darkness}%`;
  $<HTMLSelectElement>('units').value = settings.units;
}

function bind() {
  $<HTMLInputElement>('haze').max = String(HAZE_STOPS_KM.length);
  const input = $<HTMLInputElement>('file');
  $('add').onclick = () => input.click();
  input.onchange = () => { addFiles([...input.files!]); input.value = ''; };
  $('sample').onclick = async () => {
    const res = await fetch('./sample.gpx');
    addFiles([new File([await res.blob()], 'sample.gpx')], false);
  };
  $<HTMLInputElement>('haze').oninput = (e) => {
    settings.band = +(e.target as HTMLInputElement).value;
    showControls();
    persist();
    refreshMap();
  };
  $<HTMLInputElement>('dark').oninput = (e) => {
    settings.darkness = +(e.target as HTMLInputElement).value;
    showControls();
    persist();
    view.setDarkness(settings.darkness / 100);
  };
  $<HTMLSelectElement>('units').onchange = (e) => {
    settings.units = (e.target as HTMLSelectElement).value as Settings['units'];
    persist();
    showControls();
    renderList();
  };
  $('search').oninput = renderList;
  $('all').onclick = () => {
    selected = new Set(filtered().map((h) => h.id));
    changed();
    frame(shown());
  };
  $('none').onclick = () => { selected.clear(); changed(); };
  $('pause').onclick = () => {
    paused = !paused;
    if (paused) stopRun();
    pump();
  };
  $('fit').onclick = () => frame(shown());
  $('flat').onclick = () => {
    flat = !flat;
    $('flat').setAttribute('aria-pressed', String(flat));
    view.setFlat(flat);
  };
  $('save').onclick = exportImage;
  $('collapse').onclick = () => {
    const collapsed = $('panel').classList.toggle('collapsed');
    $('collapse').setAttribute('aria-expanded', String(!collapsed));
    $('collapse').setAttribute('aria-label', collapsed ? 'Expand panel' : 'Collapse panel');
  };
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--sheet', `${$('panel').offsetHeight}px`);
  }).observe($('panel'));

  window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('dropping');
    addFiles([...(e.dataTransfer?.files ?? [])]);
  });
}

async function exportImage() {
  const list = shown();
  const km = HAZE_STOPS_KM[settings.band - 1];
  const total = list.reduce((sum, h) => sum + h.lengthM, 0);
  const title = list.length === 1 ? list[0].name
    : list.length === hikes.length ? `Everything I've seen from ${plural(list.length, 'hike')}`
    : `The view from ${plural(list.length, 'hike')}`;
  const left = waiting().length;
  busy(left ? `Creating your image without ${plural(left, 'unfinished hike')}` : 'Creating your image');
  try {
    const blob = await renderImage(handheld ? 3072 : 4096, title, `${length(total)} · Visibility ${sight(km)}`);
    const name = `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase()}.png`;
    const saved = await saveImage(blob, name);
    toast(saved.message, saved.share && 'Share', () => saved.share?.().catch(() => {}));
  } catch (e) {
    toast(`Could not create the image: ${e instanceof Error ? e.message : e}`);
  } finally {
    busy(null);
  }
}

async function renderImage(size: number, title: string, detail: string) {
  const { renderImage } = await import('./export');
  return renderImage(view, size, { title, detail });
}

async function start() {
  bind();
  showControls();
  view = new RouteMap($('map'), { hikes: [], showShade: false, darkness: settings.darkness / 100 });
  if (import.meta.env.DEV) Object.assign(window, { view });
  hikes = await loadHikes();
  sortHikes();
  for (const v of await loadIndexes()) ready.add(v.hikeId);
  const hidden = new Set(settings.hidden);
  selected = new Set(hikes.filter((h) => !hidden.has(h.id)).map((h) => h.id));
  changed();
  if (shown().length) frame(shown());
  await onFilesOpened(addFiles, toast);
}

start().catch((e) => toast(`PeakView could not start: ${e.message ?? e}`));
