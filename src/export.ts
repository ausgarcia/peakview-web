import * as maplibregl from 'maplibre-gl';
import { buildStyle, cameraOf, CREDITS, type RouteMap } from './map';

export interface Caption { title: string; detail: string }

const SIZES = [4096, 3072, 2048, 1536];

class OutOfMemory extends Error {}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Redraws the current view at a larger size, which loads sharper imagery instead of
 * enlarging what is on screen. Steps down in size when the graphics memory runs out.
 */
export async function renderImage(view: RouteMap, longSide: number, caption: Caption): Promise<Blob> {
  const box = view.map.getContainer().getBoundingClientRect();
  const camera = cameraOf(view.map);
  for (const size of SIZES.filter((s) => s <= longSide)) {
    try {
      return await renderAt(view, camera, box, size, caption);
    } catch (e) {
      if (!(e instanceof OutOfMemory)) throw e;
      await pause(1500);
    }
  }
  throw new Error('This device does not have enough graphics memory');
}

async function renderAt(
  view: RouteMap,
  camera: ReturnType<typeof cameraOf>,
  box: DOMRect,
  longSide: number,
  caption: Caption,
): Promise<Blob> {
  const scale = longSide / Math.max(box.width, box.height);
  const width = Math.round(box.width * scale), height = Math.round(box.height * scale);
  const scaled = { ...camera, zoom: camera.zoom + Math.log2(scale) };

  const holder = document.createElement('div');
  holder.style.cssText = `position:fixed;left:-99999px;top:0;width:${width}px;height:${height}px`;
  document.body.append(holder);
  const big = new maplibregl.Map({
    container: holder,
    style: buildStyle(view.current, scale),
    ...scaled,
    maxPitch: 80,
    pixelRatio: 1,
    maxCanvasSize: [longSide, longSide],
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true, antialias: false },
  });
  const glCanvas = big.getCanvas();
  const gl = (glCanvas.getContext('webgl2') ?? glCanvas.getContext('webgl')) as WebGLRenderingContext;
  try {
    await settled(big);
    big.jumpTo(scaled);
    await settled(big);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(glCanvas, 0, 0, width, height);
    // The browser reports a lost context late, after the copy has already come back empty.
    await pause(100);
    if (gl.isContextLost() || !ctx.getImageData(width >> 1, height >> 1, 1, 1).data[3]) throw new OutOfMemory();
    drawCaption(ctx, width, height, caption);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new OutOfMemory())), 'image/png'));
  } finally {
    big.remove();
    holder.remove();
  }
}

function settled(map: maplibregl.Map): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Map tiles took too long to load. Try again.')), 180_000);
    const done = (fn: () => void) => () => { clearTimeout(timer); fn(); };
    map.once('idle', done(resolve));
    map.once('webglcontextlost', done(() => reject(new OutOfMemory())));
    map.triggerRepaint();
  });
}

function drawCaption(ctx: CanvasRenderingContext2D, w: number, h: number, { title, detail }: Caption) {
  const u = Math.min(w, h) / 100;
  const font = (px: number, weight: number) => `${weight} ${px}px system-ui, sans-serif`;
  const pad = 3 * u;
  const fade = ctx.createLinearGradient(0, h - 16 * u, 0, h);
  fade.addColorStop(0, 'rgba(6,9,16,0)');
  fade.addColorStop(1, 'rgba(6,9,16,0.85)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, h - 16 * u, w, 16 * u);

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';
  ctx.font = font(3.6 * u, 650);
  ctx.fillText(title, pad, h - 7.4 * u, w - pad * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  ctx.font = font(2.2 * u, 450);
  ctx.fillText(detail, pad, h - 4.4 * u, w - pad * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = font(1.4 * u, 400);
  ctx.fillText(CREDITS, pad, h - 1.8 * u, w - pad * 2);
}
