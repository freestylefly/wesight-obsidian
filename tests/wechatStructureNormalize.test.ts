vi.mock('obsidian', () => ({
  App: class {},
  Component: class {},
  MarkdownRenderer: { render: vi.fn() },
  sanitizeHTMLToDom: vi.fn(),
}));

import { normalizeWeChatStructure } from '../src/wechat/renderer';

class FakeNode {
  parent: FakeElement | null = null;
  constructor(readonly nodeType: number, public nodeValue: string | null = null) {}
  remove(): void {
    if (!this.parent) return;
    const siblings = this.parent.childNodes;
    siblings.splice(siblings.indexOf(this), 1);
    this.parent = null;
  }
}

class FakeElement extends FakeNode {
  readonly childNodes: FakeNode[] = [];
  readonly tagName: string;
  constructor(tag: string, public className = '') {
    super(1);
    this.tagName = tag.toUpperCase();
  }
  appendChild(child: FakeNode): FakeNode {
    child.remove();
    child.parent = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: FakeNode, reference: FakeNode): FakeNode {
    child.remove();
    child.parent = this;
    this.childNodes.splice(this.childNodes.indexOf(reference), 0, child);
    return child;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map(part => part.trim());
    const matches = (element: FakeElement) => parts.some(part => part.startsWith('.')
      ? element.className.split(' ').includes(part.slice(1))
      : element.tagName.toLowerCase() === part);
    return this.childNodes.flatMap(child => child instanceof FakeElement
      ? [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]
      : []);
  }
}

function el(tag: string, ...children: Array<FakeNode | string>): FakeElement {
  const element = new FakeElement(tag);
  for (const child of children) {
    element.appendChild(typeof child === 'string' ? new FakeNode(3, child) : child);
  }
  return element;
}

function html(node: FakeNode): string {
  if (!(node instanceof FakeElement)) return node.nodeValue ?? '';
  const tag = node.tagName.toLowerCase();
  return `<${tag}>${node.childNodes.map(html).join('')}</${tag}>`;
}

function normalize(root: FakeElement): string {
  normalizeWeChatStructure(root as unknown as HTMLElement);
  return html(root);
}

describe('normalizeWeChatStructure', () => {
  beforeEach(() => vi.stubGlobal('createEl', (tag: string) => new FakeElement(tag)));
  afterEach(() => vi.unstubAllGlobals());

  test('drops whitespace between list items and keeps each item as one block', () => {
    const root = el('section',
      el('ul', '\n',
        el('li', el('strong', '聊天'), '：交代事情。'), '\n',
        el('li', el('strong', '帮你跟进'), '：需要等的事。'), '\n',
      ),
    );

    expect(normalize(root)).toBe(
      '<section><ul>'
      + '<li><section><strong>聊天</strong>：交代事情。</section></li>'
      + '<li><section><strong>帮你跟进</strong>：需要等的事。</section></li>'
      + '</ul></section>',
    );
  });

  test('keeps nested lists and paragraphs as their own blocks', () => {
    const bullet = new FakeElement('span', 'list-bullet');
    const root = el('section',
      el('ol',
        el('li', bullet, '\n', '父项', el('ul', '\n', el('li', '子项'), '\n'), '\n'),
        el('li', '\n', el('p', '松散列表'), '\n'),
      ),
    );

    expect(normalize(root)).toBe(
      '<section><ol>'
      + '<li><section>父项</section><ul><li><section>子项</section></li></ul></li>'
      + '<li><p>松散列表</p></li>'
      + '</ol></section>',
    );
  });

  test('drops whitespace inside tables and wraps inline cell content', () => {
    const root = el('section',
      el('table', '\n',
        el('thead', '\n', el('tr', '\n', el('th', 'H'), '\n'), '\n'), '\n',
        el('tbody', '\n', el('tr', '\n', el('td', el('strong', '粗'), '文'), '\n'), '\n'), '\n',
      ),
    );

    expect(normalize(root)).toBe(
      '<section><table>'
      + '<thead><tr><th><section>H</section></th></tr></thead>'
      + '<tbody><tr><td><section><strong>粗</strong>文</section></td></tr></tbody>'
      + '</table></section>',
    );
  });

  test('drops whitespace between blocks but keeps spaces between inline nodes', () => {
    const root = el('section',
      '\n', el('p', 'a ', el('strong', 'b'), ' ', el('em', 'c')), '\n',
      el('blockquote', '\n', el('p', '引用'), '\n'), '\n',
    );

    expect(normalize(root)).toBe(
      '<section><p>a <strong>b</strong> <em>c</em></p><blockquote><p>引用</p></blockquote></section>',
    );
  });

  test('leaves code blocks untouched', () => {
    const root = el('section', el('pre', el('code', 'line1\n  line2\n')));

    expect(normalize(root)).toBe('<section><pre><code>line1\n  line2\n</code></pre></section>');
  });
});
