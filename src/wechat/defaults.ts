import type { WeChatArticleCommentOverride, WeChatCommentMode } from './types';

export const DEFAULT_WECHAT_COMMENT_MODE: WeChatCommentMode = 'closed';

export const WECHAT_COMMENT_MODES: readonly WeChatCommentMode[] = [
  'closed',
  'all',
  'fans',
] as const;

export const WECHAT_COMMENT_MODE_LABELS: Record<WeChatCommentMode, string> = {
  closed: '不开启留言',
  all: '所有人可留言',
  fans: '仅粉丝可留言',
};

export function isWeChatCommentMode(value: unknown): value is WeChatCommentMode {
  return value === 'closed' || value === 'all' || value === 'fans';
}

export function isWeChatArticleCommentOverride(
  value: unknown,
): value is WeChatArticleCommentOverride {
  return value === 'default' || isWeChatCommentMode(value);
}

export function normalizeWeChatDefaultAuthor(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function resolveWeChatAuthor(articleAuthor: string, defaultAuthor: string): string {
  return articleAuthor.trim() || defaultAuthor.trim();
}

export function parseWeChatCommentOverride(
  needOpenComment: boolean | undefined,
  onlyFansCanComment: boolean | undefined,
): WeChatArticleCommentOverride {
  if (needOpenComment === undefined && onlyFansCanComment === undefined) {
    return 'default';
  }
  if (needOpenComment === false) {
    return 'closed';
  }
  if (needOpenComment === true) {
    return onlyFansCanComment === true ? 'fans' : 'all';
  }
  return onlyFansCanComment === true ? 'fans' : 'default';
}

export function resolveWeChatCommentFlags(
  override: WeChatArticleCommentOverride,
  defaultMode: WeChatCommentMode,
): { needOpenComment: boolean; onlyFansCanComment: boolean } {
  const mode = override === 'default' ? defaultMode : override;
  if (mode === 'all') {
    return { needOpenComment: true, onlyFansCanComment: false };
  }
  if (mode === 'fans') {
    return { needOpenComment: true, onlyFansCanComment: true };
  }
  return { needOpenComment: false, onlyFansCanComment: false };
}

export function applyWeChatCommentOverrideToFrontmatter(
  frontmatter: Record<string, unknown>,
  override: WeChatArticleCommentOverride,
): void {
  delete frontmatter['打开评论'];
  delete frontmatter['仅粉丝可评论'];
  if (override === 'default') {
    delete frontmatter.need_open_comment;
    delete frontmatter.only_fans_can_comment;
    return;
  }
  if (override === 'closed') {
    frontmatter.need_open_comment = false;
    delete frontmatter.only_fans_can_comment;
    return;
  }
  frontmatter.need_open_comment = true;
  frontmatter.only_fans_can_comment = override === 'fans';
}
