import { TABLE_ICON_MAX_CHARS } from '@junto/shared';

export const TABLE_ICON_PX = 64;

/**
 * Turn any image the browser can decode (PNG, JPEG, SVG, ICO, …) into a square 64 px PNG data URL
 * for a table icon (ADR 0041). The image is fitted inside the square, centred, on transparency.
 */
export async function imageFileToIcon(file: File): Promise<string> {
  if (!file.type.startsWith('image/') && !/\.(ico|svg)$/i.test(file.name)) {
    throw new Error('Choose an image file.');
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('That image could not be read.'));
      el.src = url;
    });
    const w = img.naturalWidth || TABLE_ICON_PX;
    const h = img.naturalHeight || TABLE_ICON_PX;
    const canvas = document.createElement('canvas');
    canvas.width = TABLE_ICON_PX;
    canvas.height = TABLE_ICON_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Your browser cannot resize images.');
    ctx.imageSmoothingQuality = 'high';
    const scale = TABLE_ICON_PX / Math.max(w, h);
    const dw = w * scale;
    const dh = h * scale;
    ctx.drawImage(img, (TABLE_ICON_PX - dw) / 2, (TABLE_ICON_PX - dh) / 2, dw, dh);
    const data = canvas.toDataURL('image/png');
    if (data.length > TABLE_ICON_MAX_CHARS) throw new Error('That image is too detailed to use.');
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}
