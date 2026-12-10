import { createHash } from 'crypto';

import type { WeChatAssetDraft } from './types';

/**
 * 微信正文图片（uploadimg）返回的 mmbiz.qpic.cn 地址长期有效且不占永久素材配额。
 * 按「公众号 AppID + 原图内容哈希」缓存已上传 URL，改稿、换主题或先复制再发布时直接复用。
 */
export interface WeChatContentImageCacheEntry {
  url: string;
  usedAt: string;
}

export type WeChatContentImageCache = Record<string, WeChatContentImageCacheEntry>;

export const WECHAT_CONTENT_IMAGE_CACHE_LIMIT = 500;

export function contentImageAssetHash(
  asset: Pick<WeChatAssetDraft, 'contentHash' | 'body'>,
): string {
  if (asset.contentHash) return asset.contentHash;
  return createHash('sha256').update(Buffer.from(asset.body)).digest('hex');
}

export function contentImageCacheKey(appId: string, contentHash: string): string {
  return `${appId}:${contentHash}`;
}

export function normalizeContentImageCache(value: unknown): WeChatContentImageCache {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: WeChatContentImageCache = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const { url, usedAt } = entry as Record<string, unknown>;
    if (
      typeof url === 'string'
      && /^https:\/\//i.test(url)
      && typeof usedAt === 'string'
      && usedAt
    ) {
      result[key] = { url, usedAt };
    }
  }
  return result;
}

/** 写入一条记录，并按最近使用时间只保留最新的 limit 条。 */
export function rememberContentImageUrl(
  cache: WeChatContentImageCache,
  key: string,
  url: string,
  now: Date = new Date(),
  limit = WECHAT_CONTENT_IMAGE_CACHE_LIMIT,
): WeChatContentImageCache {
  const entries = Object.entries({ ...cache, [key]: { url, usedAt: now.toISOString() } })
    .sort((a, b) => b[1].usedAt.localeCompare(a[1].usedAt))
    .slice(0, limit);
  return Object.fromEntries(entries);
}
