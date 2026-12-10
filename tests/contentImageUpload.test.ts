vi.mock('obsidian', () => ({ requestUrl: vi.fn() }));

import { CloudApiError } from '../src/share/cloudApi';
import { contentImageCacheKey } from '../src/wechat/contentImageCache';
import {
  isRetryableWeChatUploadError,
  uploadContentImagesWithPool,
} from '../src/wechat/contentImageUpload';
import {
  computeTargetDimensions,
  optimizeWeChatContentImage,
  replaceImageExtension,
  shouldUseOptimizedImage,
  WECHAT_IMAGE_MAX_UPLOAD_BYTES,
} from '../src/wechat/imageOptimize';
import type { WeChatAssetDraft } from '../src/wechat/types';

function makeAsset(id: string, overrides: Partial<WeChatAssetDraft> = {}): WeChatAssetDraft {
  return {
    token: `wesight-wechat-asset://${id}`,
    source: `${id}.png`,
    fileName: `${id}.png`,
    mimeType: 'image/png',
    contentHash: `hash-${id}`,
    body: new TextEncoder().encode(`body-${id}`).buffer,
    previewUrl: `blob:${id}`,
    ...overrides,
  };
}

describe('uploadContentImagesWithPool', () => {
  test('uploads concurrently up to the configured pool limit', async () => {
    const assets = Array.from({ length: 7 }, (_, i) => makeAsset(String(i + 1)));
    let inFlight = 0;
    let maxInFlight = 0;
    const progress: Array<[number, number]> = [];

    const result = await uploadContentImagesWithPool({
      assets,
      appId: 'wx-app',
      cache: {},
      concurrency: 3,
      optimize: async (asset) => asset,
      upload: async (asset) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        await Promise.resolve();
        inFlight -= 1;
        return `https://mmbiz.qpic.cn/${asset.fileName}`;
      },
      onProgress: (completed, total) => progress.push([completed, total]),
    });

    expect(maxInFlight).toBe(3);
    expect(result.uploadedCount).toBe(7);
    expect(result.cachedCount).toBe(0);
    expect(progress[0]).toEqual([0, 7]);
    expect(progress[progress.length - 1]).toEqual([7, 7]);
    for (const asset of assets) {
      expect(result.uploadedUrls.get(asset.token)).toBe(`https://mmbiz.qpic.cn/${asset.fileName}`);
    }
  });

  test('reuses cached URLs without optimizing or uploading and deduplicates identical hashes', async () => {
    const cachedAsset = makeAsset('cached');
    const dupA = makeAsset('dup-a', { contentHash: 'same-hash' });
    const dupB = makeAsset('dup-b', { contentHash: 'same-hash' });
    const optimize = vi.fn(async (asset: WeChatAssetDraft) => asset);
    const upload = vi.fn(async (asset: WeChatAssetDraft) => `https://mmbiz.qpic.cn/${asset.fileName}`);

    const initialCache = {
      [contentImageCacheKey('wx-app', cachedAsset.contentHash)]: {
        url: 'https://mmbiz.qpic.cn/from-cache.png',
        usedAt: '2026-12-01T00:00:00.000Z',
      },
    };

    const result = await uploadContentImagesWithPool({
      assets: [cachedAsset, dupA, dupB],
      appId: 'wx-app',
      cache: initialCache,
      optimize,
      upload,
    });

    expect(result.cachedCount).toBe(1);
    expect(result.uploadedCount).toBe(1);
    expect(optimize).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.uploadedUrls.get(cachedAsset.token)).toBe('https://mmbiz.qpic.cn/from-cache.png');
    expect(result.uploadedUrls.get(dupA.token)).toBe('https://mmbiz.qpic.cn/dup-a.png');
    expect(result.uploadedUrls.get(dupB.token)).toBe('https://mmbiz.qpic.cn/dup-a.png');
  });

  test('retries transient rate-limit and 5xx errors automatically', async () => {
    const asset = makeAsset('flaky');
    let attempts = 0;

    const result = await uploadContentImagesWithPool({
      assets: [asset],
      appId: 'wx-app',
      cache: {},
      optimize: async (a) => a,
      retryDelayMs: () => 0,
      upload: async () => {
        attempts += 1;
        if (attempts === 1) throw new CloudApiError('too many requests', 429);
        if (attempts === 2) throw new CloudApiError('gateway timeout', 504);
        return 'https://mmbiz.qpic.cn/flaky.png';
      },
    });

    expect(attempts).toBe(3);
    expect(result.uploadedUrls.get(asset.token)).toBe('https://mmbiz.qpic.cn/flaky.png');
  });

  test('does not retry non-retryable 400 errors and preserves earlier cached progress', async () => {
    const first = makeAsset('1');
    const second = makeAsset('2');
    let latestCache = {};
    let secondAttempts = 0;

    await expect(
      uploadContentImagesWithPool({
        assets: [first, second],
        appId: 'wx-app',
        cache: latestCache,
        concurrency: 1,
        retryDelayMs: () => 0,
        optimize: async (asset) => asset,
        upload: async (asset) => {
          if (asset.fileName === '2.png') {
            secondAttempts += 1;
            throw new CloudApiError('图片为空或超过 10 MB 限制', 400);
          }
          return 'https://mmbiz.qpic.cn/1.png';
        },
        onCacheChange: (next) => {
          latestCache = next;
        },
      }),
    ).rejects.toThrow('正文图片 2/2“2.png”上传失败：图片为空或超过 10 MB 限制');

    expect(secondAttempts).toBe(1);

    const retryUpload = vi.fn(async (asset: WeChatAssetDraft) => `https://mmbiz.qpic.cn/${asset.fileName}`);
    const retryResult = await uploadContentImagesWithPool({
      assets: [first, second],
      appId: 'wx-app',
      cache: latestCache,
      optimize: async (asset) => asset,
      upload: retryUpload,
    });

    expect(retryUpload).toHaveBeenCalledTimes(1);
    expect(retryUpload.mock.calls[0]?.[0].fileName).toBe('2.png');
    expect(retryResult.cachedCount).toBe(1);
    expect(retryResult.uploadedCount).toBe(1);
  });

  test('classifies retryable errors accurately', () => {
    expect(isRetryableWeChatUploadError(new CloudApiError('rate limited', 429))).toBe(true);
    expect(isRetryableWeChatUploadError(new CloudApiError('bad gateway', 502))).toBe(true);
    expect(isRetryableWeChatUploadError(new CloudApiError('图片上传凭证已失效，请重试', 401))).toBe(true);
    expect(isRetryableWeChatUploadError(new CloudApiError('图片为空或超过 10 MB 限制', 400))).toBe(false);
    expect(isRetryableWeChatUploadError(new Error('network timeout'))).toBe(true);
    expect(isRetryableWeChatUploadError(new Error('invalid format'))).toBe(false);
  });
});

describe('imageOptimize helpers', () => {
  test('scales only images wider than maxWidth', () => {
    expect(computeTargetDimensions(1200, 800, 1600)).toEqual({
      width: 1200,
      height: 800,
      resized: false,
    });
    expect(computeTargetDimensions(3200, 1800, 1600)).toEqual({
      width: 1600,
      height: 900,
      resized: true,
    });
  });

  test('replaces file extension to match output mime type', () => {
    expect(replaceImageExtension('screenshot.png', 'image/jpeg')).toBe('screenshot.jpg');
    expect(replaceImageExtension('photo.JPG', 'image/jpeg')).toBe('photo.JPG');
    expect(replaceImageExtension('noext', 'image/jpeg')).toBe('noext.jpg');
  });

  test('uses optimized image only when savings are meaningful or original exceeds 10MB', () => {
    expect(shouldUseOptimizedImage(1000, 800)).toBe(true);
    expect(shouldUseOptimizedImage(1000, 900)).toBe(false);
    expect(shouldUseOptimizedImage(1000, 1000)).toBe(false);
    expect(
      shouldUseOptimizedImage(WECHAT_IMAGE_MAX_UPLOAD_BYTES + 100, WECHAT_IMAGE_MAX_UPLOAD_BYTES - 1),
    ).toBe(true);
  });

  test('passes through GIF and non-browser environments unchanged', async () => {
    const gif = makeAsset('anim', { fileName: 'anim.gif', mimeType: 'image/gif' });
    await expect(optimizeWeChatContentImage(gif)).resolves.toBe(gif);

    const png = makeAsset('plain');
    await expect(optimizeWeChatContentImage(png)).resolves.toBe(png);
  });
});
