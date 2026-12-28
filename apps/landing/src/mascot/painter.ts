import type { Layer } from "./poses";

const files = new Map<string, Promise<Blob>>();
const bitmaps = new Map<string, ImageBitmap>();
let wanted = new Set<string>();

async function fetchBlob(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Mascot image ${url}: HTTP ${response.status}`);
  return response.blob();
}

export function download(url: string): Promise<Blob> {
  const file = files.get(url) ?? fetchBlob(url);
  files.set(url, file);
  file.catch(() => files.delete(url));
  return file;
}

async function decode(url: string, onReady: () => void): Promise<void> {
  const bitmap = await createImageBitmap(await download(url));
  if (!wanted.has(url) || bitmaps.has(url)) {
    bitmap.close();
    return;
  }
  bitmaps.set(url, bitmap);
  onReady();
}

/** Keeps exactly these images decoded: an unpacked sprite takes 16 MB. */
export function keepDecoded(urls: string[], onReady: () => void): void {
  const added = urls.filter((url) => !wanted.has(url));
  wanted = new Set(urls);
  for (const [url, bitmap] of bitmaps) {
    if (wanted.has(url)) continue;
    bitmap.close();
    bitmaps.delete(url);
  }
  for (const url of added) decode(url, onReady).catch(() => wanted.delete(url));
}

/** Leaves the canvas as it was and returns false when an image is not decoded yet. */
export function paint(context: CanvasRenderingContext2D, layers: Layer[]): boolean {
  const visible = layers.filter(({ weight }) => weight > 0);
  if (!visible.every(({ url }) => bitmaps.has(url))) return false;
  const { width, height } = context.canvas;
  context.clearRect(0, 0, width, height);
  context.globalCompositeOperation = "lighter";
  for (const { url, col, row, cols, rows, weight } of visible) {
    const bitmap = bitmaps.get(url);
    if (!bitmap) continue;
    const cellWidth = bitmap.width / cols;
    const cellHeight = bitmap.height / rows;
    context.globalAlpha = weight;
    context.drawImage(
      bitmap,
      col * cellWidth,
      row * cellHeight,
      cellWidth,
      cellHeight,
      0,
      0,
      width,
      height,
    );
  }
  return true;
}
