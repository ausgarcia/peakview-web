import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

interface OpenedFile { name: string; url: string }
interface PeakViewPlugin {
  /** Files handed over by "Open with" or "Share" since the last call. */
  takeOpenedFiles(): Promise<{ files: OpenedFile[] }>;
  saveImage(options: { name: string; data: string }): Promise<{ uri: string }>;
  shareImage(options: { uri: string }): Promise<void>;
  addListener(event: 'filesOpened', fn: () => void): Promise<PluginListenerHandle>;
}

const plugin = registerPlugin<PeakViewPlugin>('PeakView');
const isApp = Capacitor.isNativePlatform();

export async function onFilesOpened(handle: (files: File[]) => void, fail: (message: string) => void) {
  if (!isApp) return;
  const take = async () => {
    try {
      const { files } = await plugin.takeOpenedFiles();
      if (!files.length) return;
      handle(await Promise.all(files.map(async (f) => {
        const res = await fetch(Capacitor.convertFileSrc(f.url));
        return new File([await res.blob()], f.name);
      })));
    } catch {
      fail('Could not open that file. Try "Add hikes" and pick it there.');
    }
  };
  await plugin.addListener('filesOpened', take);
  await take();
}

export interface Saved { message: string; share?: () => Promise<void> }

export async function saveImage(blob: Blob, name: string): Promise<Saved> {
  if (isApp) {
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve((r.result as string).split(',')[1]);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
    const { uri } = await plugin.saveImage({ name, data });
    return { message: 'Saved to Pictures/PeakView', share: () => plugin.shareImage({ uri }) };
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  const file = new File([blob], name, { type: blob.type });
  return {
    message: 'Image downloaded',
    share: navigator.canShare?.({ files: [file] }) ? () => navigator.share({ files: [file] }) : undefined,
  };
}
