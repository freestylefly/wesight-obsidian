import {
  contentImageAssetHash,
  contentImageCacheKey,
  normalizeContentImageCache,
  rememberContentImageUrl,
} from '../src/wechat/contentImageCache';

describe('WeChat content image cache', () => {
  test('keys by app id and content hash, hashing the body when no hash is given', () => {
    const body = new TextEncoder().encode('article-image').buffer;
    expect(contentImageAssetHash({ contentHash: 'abc', body })).toBe('abc');
    expect(contentImageAssetHash({ contentHash: '', body })).toMatch(/^[0-9a-f]{64}$/);
    expect(contentImageCacheKey('wx123', 'abc')).toBe('wx123:abc');
  });

  test('remembers, refreshes and prunes the oldest entries', () => {
    let cache = rememberContentImageUrl({}, 'a', 'https://mmbiz.qpic.cn/a', new Date('2026-12-01T00:00:00Z'), 2);
    cache = rememberContentImageUrl(cache, 'b', 'https://mmbiz.qpic.cn/b', new Date('2026-12-02T00:00:00Z'), 2);
    cache = rememberContentImageUrl(cache, 'a', 'https://mmbiz.qpic.cn/a', new Date('2026-12-03T00:00:00Z'), 2);
    cache = rememberContentImageUrl(cache, 'c', 'https://mmbiz.qpic.cn/c', new Date('2026-12-04T00:00:00Z'), 2);
    expect(Object.keys(cache).sort()).toEqual(['a', 'c']);
  });

  test('normalizes stored settings and drops malformed or non-https entries', () => {
    expect(normalizeContentImageCache(null)).toEqual({});
    expect(normalizeContentImageCache([])).toEqual({});
    expect(normalizeContentImageCache({
      ok: { url: 'https://mmbiz.qpic.cn/a.png', usedAt: '2026-12-01T00:00:00Z' },
      httpOnly: { url: 'http://mmbiz.qpic.cn/b.png', usedAt: '2026-12-01T00:00:00Z' },
      noUrl: { url: '', usedAt: '2026-12-01T00:00:00Z' },
      bad: 'x',
    })).toEqual({
      ok: { url: 'https://mmbiz.qpic.cn/a.png', usedAt: '2026-12-01T00:00:00Z' },
    });
  });
});
