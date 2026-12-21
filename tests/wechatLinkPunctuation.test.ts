vi.mock('obsidian', () => ({
  App: class {},
  Component: class {},
  MarkdownRenderer: { render: vi.fn() },
  sanitizeHTMLToDom: vi.fn(),
}));

import { splitTrailingLinkPunctuation } from '../src/wechat/renderer';

describe('splitTrailingLinkPunctuation', () => {
  it('strips a raw full-width bracket glued onto an autolinked URL', () => {
    expect(splitTrailingLinkPunctuation('https://mp.weixin.qq.com/s/94FP4Cl7JIQbxU5-i3B6og】')).toEqual({
      url: 'https://mp.weixin.qq.com/s/94FP4Cl7JIQbxU5-i3B6og',
      trailing: '】',
    });
  });

  it('strips percent-encoded trailing punctuation', () => {
    expect(splitTrailingLinkPunctuation('https://example.com/a%E3%80%82%EF%BC%89')).toEqual({
      url: 'https://example.com/a',
      trailing: '。）',
    });
  });

  it('keeps other encoded parts of the URL untouched', () => {
    const href = 'https://github.com/o/r#%E4%B8%8B%E8%BD%BD%23x';
    expect(splitTrailingLinkPunctuation(`${href}，`)).toEqual({ url: href, trailing: '，' });
  });

  it('leaves normal URLs alone', () => {
    const href = 'https://github.com/freestylefly/WeChatBridge#%E4%B8%8B%E8%BD%BD%E5%AE%89%E8%A3%85';
    expect(splitTrailingLinkPunctuation(href)).toEqual({ url: href, trailing: '' });
  });
});
