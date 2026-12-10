import {
  contentImageAssetHash,
  contentImageCacheKey,
  rememberContentImageUrl,
  type WeChatContentImageCache,
} from './contentImageCache';
import { optimizeWeChatContentImage } from './imageOptimize';
import type { WeChatAssetDraft } from './types';

export const DEFAULT_WECHAT_IMAGE_UPLOAD_CONCURRENCY = 4;
const DEFAULT_MAX_RETRIES = 2;

export interface ContentImageUploadOptions {
  assets: WeChatAssetDraft[];
  appId: string;
  cache: WeChatContentImageCache;
  upload: (asset: WeChatAssetDraft) => Promise<string>;
  optimize?: (asset: WeChatAssetDraft) => Promise<WeChatAssetDraft>;
  concurrency?: number;
  maxRetries?: number;
  retryDelayMs?: (attempt: number) => number;
  onProgress?: (completed: number, total: number, asset?: WeChatAssetDraft) => void;
  onCacheChange?: (nextCache: WeChatContentImageCache) => void;
}

export interface ContentImageUploadResult {
  uploadedUrls: Map<string, string>;
  cache: WeChatContentImageCache;
  uploadedCount: number;
  cachedCount: number;
}

function defaultRetryDelayMs(attempt: number): number {
  return attempt === 1 ? 600 : 1500;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function errorStatusCode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

export function isRetryableWeChatUploadError(error: unknown): boolean {
  const status = errorStatusCode(error);
  if (status !== null) {
    if (status === 429 || status === 408 || status >= 500 || status === 0) {
      return true;
    }
    if (error instanceof Error) {
      return /凭证已失效|timeout|timed out|rate limit|busy|too many/i.test(error.message);
    }
    return false;
  }
  if (error instanceof Error) {
    return /timeout|timed out|network|econnreset|socket|fetch|429|502|503|504|凭证已失效/i.test(
      error.message,
    );
  }
  return false;
}

/**
 * 有限并发上传正文图片（默认 4 并发），结合三项优化提速：
 * 1. 命中持久化缓存（按 appId + 原图 contentHash）直接跳过压缩和上传；
 * 2. 同批重复内容哈希的图片去重只上传一次；
 * 3. 上传前本地智能压缩，并针对限流/瞬时网络错误自动退避重试；失败前已完成的结果会保留进缓存。
 */
export async function uploadContentImagesWithPool(
  options: ContentImageUploadOptions,
): Promise<ContentImageUploadResult> {
  const {
    assets,
    appId,
    upload,
    optimize = optimizeWeChatContentImage,
    concurrency = DEFAULT_WECHAT_IMAGE_UPLOAD_CONCURRENCY,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelayMs = defaultRetryDelayMs,
    onProgress,
    onCacheChange,
  } = options;

  let cache = options.cache;
  const uploadedUrls = new Map<string, string>();
  const pendingByHash = new Map<string, {
    asset: WeChatAssetDraft;
    tokens: string[];
    cacheKey: string;
    order: number;
  }>();
  let cachedCount = 0;

  for (const asset of assets) {
    const hash = contentImageAssetHash(asset);
    const cacheKey = appId ? contentImageCacheKey(appId, hash) : '';
    const cached = cacheKey ? cache[cacheKey] : undefined;
    if (cached) {
      uploadedUrls.set(asset.token, cached.url);
      cache = rememberContentImageUrl(cache, cacheKey, cached.url);
      cachedCount += 1;
      continue;
    }

    const existing = pendingByHash.get(hash);
    if (existing) {
      existing.tokens.push(asset.token);
    } else {
      pendingByHash.set(hash, {
        asset,
        tokens: [asset.token],
        cacheKey,
        order: pendingByHash.size + 1,
      });
    }
  }

  if (cachedCount > 0) {
    onCacheChange?.(cache);
  }

  const queue = Array.from(pendingByHash.values());
  if (!queue.length) {
    return { uploadedUrls, cache, uploadedCount: 0, cachedCount };
  }

  const workerCount = Math.max(1, Math.min(Math.floor(concurrency) || 1, queue.length));
  let nextIndex = 0;
  let completedCount = 0;
  const failure: { error: Error | null } = { error: null };

  onProgress?.(0, queue.length);

  const uploadWithRetry = async (prepared: WeChatAssetDraft): Promise<string> => {
    let attempt = 0;
    while (true) {
      try {
        const url = await upload(prepared);
        if (!url) throw new Error('上传后没有返回地址');
        return url;
      } catch (error) {
        if (attempt >= maxRetries || !isRetryableWeChatUploadError(error)) {
          throw error;
        }
        attempt += 1;
        await sleep(retryDelayMs(attempt));
      }
    }
  };

  const worker = async (): Promise<void> => {
    while (!failure.error) {
      const index = nextIndex;
      if (index >= queue.length) return;
      nextIndex += 1;
      const item = queue[index];

      try {
        const prepared = await optimize(item.asset);
        const url = await uploadWithRetry(prepared);
        for (const token of item.tokens) {
          uploadedUrls.set(token, url);
        }
        completedCount += 1;
        if (item.cacheKey) {
          cache = rememberContentImageUrl(cache, item.cacheKey, url);
          onCacheChange?.(cache);
        }
        onProgress?.(completedCount, queue.length, item.asset);
      } catch (error) {
        if (!failure.error) {
          const message = error instanceof Error ? error.message : '上传失败';
          failure.error = new Error(
            `正文图片 ${item.order}/${queue.length}“${item.asset.fileName}”上传失败：${message}`,
          );
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (failure.error) {
    throw failure.error;
  }

  return { uploadedUrls, cache, uploadedCount: completedCount, cachedCount };
}
