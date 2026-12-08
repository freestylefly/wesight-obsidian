import {
  extractSourceBlocks,
  mapPosition,
  matchBlocks,
  monotonicAnchors,
  normalizeBlockKey,
} from '../src/ui/wechatScrollSync';

describe('wechat preview scroll sync', () => {
  test('lists paragraphs, headings and images but skips frontmatter and code body', () => {
    const blocks = extractSourceBlocks([
      '---',
      'title: 测试',
      '---',
      '# 先看 UU 远程免费档',
      '',
      '打开 UU 远程的**画质菜单**和网络监控浮窗。',
      '第二行不算新段落',
      '',
      '![[shot.png]]',
      '',
      '```js',
      'const a = 1;',
      '```',
      '- 列表项第一条内容',
    ]);
    expect(blocks).toEqual([
      { line: 3, key: normalizeBlockKey('先看 UU 远程免费档') },
      { line: 5, key: normalizeBlockKey('打开 UU 远程的画质菜单和网络监控浮窗') },
      { line: 8, key: 'img' },
      { line: 10, key: 'pre' },
      { line: 13, key: normalizeBlockKey('列表项第一条内容') },
    ]);
  });

  test('matches in order and skips blocks the theme rewrote', () => {
    const source = [
      { line: 0, key: normalizeBlockKey('第一段内容很长很长很长') },
      { line: 2, key: normalizeBlockKey('被主题改写掉的段落文字') },
      { line: 4, key: 'img' },
      { line: 6, key: normalizeBlockKey('最后一段内容') },
    ];
    const preview = [
      { key: normalizeBlockKey('第一段内容很长很长很长'), element: 'p1' },
      { key: normalizeBlockKey('完全不同的文字内容'), element: 'p2' },
      { key: 'img', element: 'img1' },
      { key: normalizeBlockKey('最后一段内容'), element: 'p3' },
    ];
    expect(matchBlocks(source, preview)).toEqual([
      { line: 0, element: 'p1' },
      { line: 4, element: 'img1' },
      { line: 6, element: 'p3' },
    ]);
  });

  test('interpolates between anchors in both directions', () => {
    const anchors = monotonicAnchors([
      { editor: 0, preview: 0 },
      { editor: 100, preview: 300 },
      { editor: 90, preview: 400 },
      { editor: 200, preview: 500 },
    ]);
    expect(anchors).toHaveLength(3);
    expect(mapPosition(anchors, 50, 'editor')).toBe(150);
    expect(mapPosition(anchors, 400, 'preview')).toBe(150);
    expect(mapPosition(anchors, 999, 'editor')).toBe(500);
  });
});
