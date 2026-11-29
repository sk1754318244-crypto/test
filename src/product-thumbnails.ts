import sharp from 'sharp';
import { safeImageData, safeImageUrl } from './product-details.ts';

const maxDownloadBytes = 2 * 1024 * 1024;
const maxPixels = 16_000_000;
const thumbnailSize = 240;
const maxThumbnailBytes = 20 * 1024;
const webpPrefix = 'data:image/webp;base64,';
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

async function encodeThumbnail(input: Buffer) {
  try {
    const image = sharp(input, { limitInputPixels: maxPixels });
    const info = await image.metadata();
    if (info.format !== 'jpeg' && info.format !== 'png' && info.format !== 'webp') return null;
    if (info.format === 'webp' && (info.pages ?? 1) === 1 &&
        info.width <= thumbnailSize && info.height <= thumbnailSize &&
        input.length <= maxThumbnailBytes && !info.exif && !info.icc && !info.xmp) {
      // Check the pixel data too. Valid headers alone do not rule out a truncated image.
      await image.raw().toBuffer();
      return input;
    }
    for (const { size, quality } of [{ size: thumbnailSize, quality: 68 }, { size: 192, quality: 60 }, { size: 128, quality: 50 }]) {
      const thumbnail = await image.clone().autoOrient()
        .resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality }).toBuffer();
      if (thumbnail.length <= maxThumbnailBytes) return thumbnail;
    }
    return null;
  } catch {
    return null;
  }
}

export async function compressProductImage(value: unknown): Promise<string | null> {
  const data = safeImageData(value);
  if (!data) return null;
  const thumbnail = await encodeThumbnail(Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
  return thumbnail ? webpPrefix + thumbnail.toString('base64') : null;
}

// 每张列表合图最多 20 格。保留独立原缩略图供详情弹窗读取。
export async function thumbnailSheet(images:(Buffer|null)[]) {
  if (!images.some(Boolean)) return null;
  const cell=104, columns=5;
  const tiles=await Promise.all(images.map(async (bytes,index)=>bytes ? {
    input:await sharp(bytes).resize(cell,cell,{fit:'contain',background:'#ffffff'}).webp().toBuffer(),
    left:index%columns*cell,top:Math.floor(index/columns)*cell,
  } : null));
  return sharp({create:{width:columns*cell,height:4*cell,channels:3,background:'#ffffff'}})
    .composite(tiles.filter(tile=>tile!==null)).webp({quality:74}).toBuffer();
}

export async function downloadProductImage(url: string, signal: AbortSignal, fetchImage = fetch): Promise<string | null> {
  const source = safeImageUrl(url);
  if (!source) return null;
  try {
    const response = await fetchImage(source, { redirect: 'error', signal });
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (!response.ok || !type || !imageTypes.has(type) ||
        Number(response.headers.get('content-length')) > maxDownloadBytes) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > maxDownloadBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    const thumbnail = await encodeThumbnail(Buffer.concat(chunks, size));
    return thumbnail ? webpPrefix + thumbnail.toString('base64') : null;
  } catch {
    return null;
  }
}
