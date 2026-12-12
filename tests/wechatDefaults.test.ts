import {
  applyWeChatCommentOverrideToFrontmatter,
  isWeChatArticleCommentOverride,
  isWeChatCommentMode,
  normalizeWeChatDefaultAuthor,
  parseWeChatCommentOverride,
  resolveWeChatAuthor,
  resolveWeChatCommentFlags,
} from '../src/wechat/defaults';

describe('WeChat publishing defaults', () => {
  test('validates comment modes and article overrides', () => {
    expect(isWeChatCommentMode('closed')).toBe(true);
    expect(isWeChatCommentMode('all')).toBe(true);
    expect(isWeChatCommentMode('fans')).toBe(true);
    expect(isWeChatCommentMode('default')).toBe(false);
    expect(isWeChatCommentMode('')).toBe(false);

    expect(isWeChatArticleCommentOverride('default')).toBe(true);
    expect(isWeChatArticleCommentOverride('all')).toBe(true);
    expect(isWeChatArticleCommentOverride('unknown')).toBe(false);
  });

  test('resolves article author with plugin default fallback', () => {
    expect(normalizeWeChatDefaultAuthor('  苍何  ')).toBe('苍何');
    expect(normalizeWeChatDefaultAuthor(undefined)).toBe('');

    expect(resolveWeChatAuthor('特邀作者', '苍何')).toBe('特邀作者');
    expect(resolveWeChatAuthor('   ', '苍何')).toBe('苍何');
    expect(resolveWeChatAuthor('', '  苍何  ')).toBe('苍何');
    expect(resolveWeChatAuthor('', '')).toBe('');
  });

  test('parses frontmatter comment flags into article override state', () => {
    expect(parseWeChatCommentOverride(undefined, undefined)).toBe('default');
    expect(parseWeChatCommentOverride(false, undefined)).toBe('closed');
    expect(parseWeChatCommentOverride(false, true)).toBe('closed');
    expect(parseWeChatCommentOverride(true, undefined)).toBe('all');
    expect(parseWeChatCommentOverride(true, false)).toBe('all');
    expect(parseWeChatCommentOverride(true, true)).toBe('fans');
    expect(parseWeChatCommentOverride(undefined, true)).toBe('fans');
    expect(parseWeChatCommentOverride(undefined, false)).toBe('default');
  });

  test('resolves effective WeChat comment flags from override and default', () => {
    expect(resolveWeChatCommentFlags('default', 'closed')).toEqual({
      needOpenComment: false,
      onlyFansCanComment: false,
    });
    expect(resolveWeChatCommentFlags('default', 'all')).toEqual({
      needOpenComment: true,
      onlyFansCanComment: false,
    });
    expect(resolveWeChatCommentFlags('default', 'fans')).toEqual({
      needOpenComment: true,
      onlyFansCanComment: true,
    });
    expect(resolveWeChatCommentFlags('closed', 'all')).toEqual({
      needOpenComment: false,
      onlyFansCanComment: false,
    });
    expect(resolveWeChatCommentFlags('fans', 'closed')).toEqual({
      needOpenComment: true,
      onlyFansCanComment: true,
    });
  });

  test('writes and clears article comment overrides in frontmatter', () => {
    const frontmatter: Record<string, unknown> = {
      打开评论: true,
      仅粉丝可评论: false,
    };

    applyWeChatCommentOverrideToFrontmatter(frontmatter, 'fans');
    expect(frontmatter).toEqual({
      need_open_comment: true,
      only_fans_can_comment: true,
    });

    applyWeChatCommentOverrideToFrontmatter(frontmatter, 'all');
    expect(frontmatter).toEqual({
      need_open_comment: true,
      only_fans_can_comment: false,
    });

    applyWeChatCommentOverrideToFrontmatter(frontmatter, 'closed');
    expect(frontmatter).toEqual({
      need_open_comment: false,
    });

    applyWeChatCommentOverrideToFrontmatter(frontmatter, 'default');
    expect(frontmatter).toEqual({});
  });
});
