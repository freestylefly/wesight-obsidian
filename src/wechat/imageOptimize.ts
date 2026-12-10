import path from 'path';

import type { WeChatAssetDraft } from './types';

export const WECHAT_IMAGE_MAX_WIDTH = 1600;
export const WECHAT_IMAGE_MIN_BYTES_TO_COMPRESS = 250 * 1024;
export const WECHAT_IMAGE_JPEG_QUALITY = 0.86;
export const WECHAT_IMAGE_MIN_SAVING_RATIO = 0.15;
export const WECHAT_IMAGE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const OPTIMIZABLE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const MIME_TO_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function replaceImageExtension(fileName: string, mimeType: string): string {
  const expectedExt = MIME_TO_EXTENSION[mimeType];
  if (!expectedExt) return fileName;
  const currentExt = path.posix.extname(fileName);
  if (currentExt.slice(1).toLowerCase() === expectedExt) return fileName;
  const stem = currentExt ? fileName.slice(0, -currentExt.length) : fileName;
  return `${stem || 'image'}.${expectedExt}`;
}

export function shouldUseOptimizedImage(
  originalBytes: number,
  optimizedBytes: number,
  minSavingRatio = WECHAT_IMAGE_MIN_SAVING_RATIO,
): boolean {
  if (optimizedBytes <= 0 || optimizedBytes >= originalBytes) return false;
  if (originalBytes > WECHAT_IMAGE_MAX_UPLOAD_BYTES) return true;
  return optimizedBytes <= originalBytes * (1 - minSavingRatio);
}

export function computeTargetDimensions(
  width: number,
  height: number,
  maxWidth = WECHAT_IMAGE_MAX_WIDTH,
): { width: number; height: number; resized: boolean } {
  if (width <= 0 || height <= 0 || width <= maxWidth) {
    return { width, height, resized: false };
  }
  return {
    width: maxWidth,
    height: Math.max(1, Math.round((height * maxWidth) / width)),
    resized: true,
  };
}

function canvasHasTransparency(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  const { data } = ctx.getImageData(0, 0, width, height);
  // 抽样步长：按总像素控制在 ~60k 次检查内，既快又能准确发现透明背景。
  const totalPixels = width * height;
  const pixelStep = Math.max(1, Math.floor(totalPixels / 60_000));
  const byteStep = pixelStep * 4;
  for (let i = 3; i < data.length; i += byteStep) {
    if (data[i] < 250) return true;
  }
  return false;
}

function canvasToArrayBuffer(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<ArrayBuffer | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        void blob.arrayBuffer().then(resolve, () => resolve(null));
      },
      mimeType,
      quality,
    );
  });
}

async function encodeOnCanvas(
  source: CanvasImageSource,
  width: number,
  height: number,
  mayHaveAlpha: boolean,
  resized: boolean,
): Promise<{ body: ArrayBuffer; mimeType: string } | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    const hasAlpha = mayHaveAlpha && canvasHasTransparency(ctx, width, height);
    if (hasAlpha && !resized) return null;
    const outputMime = hasAlpha ? 'image/png' : 'image/jpeg';
    const blob = await canvas.convertToBlob({
      type: outputMime,
      ...(outputMime === 'image/jpeg' ? { quality: WECHAT_IMAGE_JPEG_QUALITY } : {}),
    });
    return { body: await blob.arrayBuffer(), mimeType: outputMime };
  }
  if (typeof createEl === 'function') {
    const canvas = createEl('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    const hasAlpha = mayHaveAlpha && canvasHasTransparency(ctx, width, height);
    if (hasAlpha && !resized) return null;
    const outputMime = hasAlpha ? 'image/png' : 'image/jpeg';
    const outputQuality = outputMime === 'image/jpeg' ? WECHAT_IMAGE_JPEG_QUALITY : undefined;
    const body = await canvasToArrayBuffer(canvas, outputMime, outputQuality);
    return body ? { body, mimeType: outputMime } : null;
  }
  return null;
}

async function decodeImageSource(
  body: ArrayBuffer,
  mimeType: string,
): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
} | null> {
  if (typeof Blob === 'undefined') return null;
  const blob = new Blob([body], { type: mimeType });
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      dispose: () => bitmap.close(),
    };
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      dispose: () => URL.revokeObjectURL(objectUrl),
    };
  } catch {
    URL.revokeObjectURL(objectUrl);
    return null;
  }
}

/**
 * 上传前在内存中轻量压缩/缩放正文图片（不修改本地原图）：
 * - 跳过 GIF（保留动图）和不受支持格式；
 * - 未超宽且小于 250 KB 的图片原样直传；
 * - 无透明通道的大图转为高质量 JPEG（0.86），仅当体积明显缩小（>=15%）或原图超 10 MB 时采用；
 * - 任何环境不支持或解码失败时静默回退原图，不影响正常上传。
 */
export async function optimizeWeChatContentImage(
  asset: WeChatAssetDraft,
): Promise<WeChatAssetDraft> {
  if (!OPTIMIZABLE_MIME_TYPES.has(asset.mimeType)) return asset;
  if (typeof OffscreenCanvas === 'undefined' && typeof createEl !== 'function') {
    return asset;
  }

  let decoded: Awaited<ReturnType<typeof decodeImageSource>> = null;
  try {
    decoded = await decodeImageSource(asset.body, asset.mimeType);
    if (!decoded || decoded.width <= 0 || decoded.height <= 0) return asset;

    const target = computeTargetDimensions(decoded.width, decoded.height);
    if (!target.resized && asset.body.byteLength < WECHAT_IMAGE_MIN_BYTES_TO_COMPRESS) {
      return asset;
    }

    const mayHaveAlpha = asset.mimeType === 'image/png' || asset.mimeType === 'image/webp';
    const encoded = await encodeOnCanvas(
      decoded.source,
      target.width,
      target.height,
      mayHaveAlpha,
      target.resized,
    );
    if (!encoded || !shouldUseOptimizedImage(asset.body.byteLength, encoded.body.byteLength)) {
      return asset;
    }

    return {
      ...asset,
      mimeType: encoded.mimeType,
      fileName: replaceImageExtension(asset.fileName, encoded.mimeType),
      body: encoded.body,
    };
  } catch {
    return asset;
  } finally {
    decoded?.dispose();
  }
}
