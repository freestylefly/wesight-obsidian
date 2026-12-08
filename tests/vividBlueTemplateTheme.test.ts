import fs from 'fs/promises';
import os from 'os';
import path from 'path';

vi.mock('obsidian', () => ({
  App: class {},
  Component: class {},
  MarkdownRenderer: { render: vi.fn() },
  sanitizeHTMLToDom: (html: string) => {
    const node = new TestElement('span');
    node.textContent = html;
    return node;
  },
}));

import {
  applyCangheWechatStyles,
  serializeWeChatArticle,
} from '../src/wechat/renderer';
import { validateTemplateThemeCss } from '../src/wechat/templateThemeCss';
import {
  applyTemplateThemeFeatures,
  applyTemplateThemeStyles,
} from '../src/wechat/templateThemeRenderer';
import {
  TemplateThemeService,
  containerClassForTemplateThemeId,
  hashTemplateThemeCss,
} from '../src/wechat/templateThemeService';
import type { TemplateThemeAdapter } from '../src/wechat/templateThemeTypes';
import {
  getWeChatTheme,
  isWeChatThemeId,
  listWeChatThemes,
  setTemplateThemeDefinitions,
} from '../src/wechat/themes';

const LEGACY_VIVID_BLUE_V1_HASH = 'ea567c45b6a3179888065f17a4a21ef02e82a44bf1d2ed0f33062b1cebf12586';
const LEGACY_VIVID_BLUE_V2_HASH = 'e2a4086a77b9f130823d53dd0ce9656d3163f449105fca1d4fc9704c3a3d70db';
const LEGACY_VIVID_BLUE_V3_HASH = 'f7799320c8d04cd7b30c0673ff32b2a07dac020c2e6ee2b493d130808c000de0';
const LEGACY_VIVID_BLUE_V4_HASH = '19bbb527217210af3ed2cdaaa88fc01196e8da376b8a22a6a4c758475e66112f';

class TestTextNode {
  readonly nodeType = 3;
  parentElement: TestElement | null = null;

  constructor(public nodeValue: string) {}

  cloneNode(): TestTextNode {
    return new TestTextNode(this.nodeValue);
  }

  remove(): void {
    if (!this.parentElement) return;
    const index = this.parentElement.childNodes.indexOf(this);
    if (index >= 0) this.parentElement.childNodes.splice(index, 1);
    this.parentElement = null;
  }

  collectText(): string {
    return this.nodeValue;
  }

  serializeHtml(): string {
    return this.nodeValue
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}

type TestNode = TestElement | TestTextNode;

const fakeDocument = {
  createTextNode: (text: string) => new TestTextNode(text),
};

class TestElement {
  readonly nodeType = 1;
  readonly ownerDocument = fakeDocument;
  readonly tagName: string;
  readonly childNodes: TestNode[] = [];
  parentElement: TestElement | null = null;
  className = '';
  textContent = '';
  private rawContent = '';
  readonly attrMap: Record<string, string> = {};
  readonly styleMap: Record<string, string> = {};
  readonly style: CSSStyleDeclaration;

  readonly classList = {
    contains: (value: string) => this.className.split(/\s+/).filter(Boolean).includes(value),
  };

  constructor(tag: string, rawHtml = '') {
    this.tagName = tag.toUpperCase();
    this.rawContent = rawHtml;
    const styleObj: Record<string, unknown> = {
      setProperty: (property: string, value: string) => {
        // Simulate Chromium/Electron ignoring non-standard -webkit-overflow-scrolling in CSSOM
        // so setStyleWithFallback is also exercised realistically.
        if (property.toLowerCase() === '-webkit-overflow-scrolling') {
          return;
        }
        this.styleMap[property] = value;
        const camel = property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
        styleObj[camel] = value;
        this.syncStyleAttribute();
      },
      getPropertyValue: (property: string) => this.styleMap[property] ?? '',
    };
    this.style = new Proxy(styleObj, {
      set: (target, prop, value) => {
        if (typeof prop === 'string' && typeof value === 'string') {
          const kebab = prop.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
          this.styleMap[kebab] = value;
          target[prop] = value;
          this.syncStyleAttribute();
          return true;
        }
        target[prop as string] = value;
        return true;
      },
    }) as unknown as CSSStyleDeclaration;
  }

  private syncStyleAttribute(): void {
    const entries = Object.entries(this.styleMap);
    if (!entries.length) {
      delete this.attrMap.style;
      return;
    }
    this.attrMap.style = entries.map(([prop, val]) => `${prop}: ${val};`).join(' ');
  }

  get innerHTML(): string {
    return this.rawContent;
  }

  get children(): TestElement[] {
    return this.childNodes.filter((node): node is TestElement => node instanceof TestElement);
  }

  get attributes(): Array<{ name: string; value: string }> {
    const list: Array<{ name: string; value: string }> = [];
    if (this.className) list.push({ name: 'class', value: this.className });
    for (const [name, value] of Object.entries(this.attrMap)) {
      if (name === 'class') continue;
      list.push({ name, value });
    }
    return list;
  }

  instanceOf(_ctor: unknown): boolean {
    return false;
  }

  cloneNode(deep = false): TestElement {
    const clone = new TestElement(this.tagName, this.innerHTML);
    clone.className = this.className;
    clone.textContent = this.textContent;
    Object.assign(clone.attrMap, this.attrMap);
    Object.assign(clone.styleMap, this.styleMap);
    if (deep) {
      for (const child of this.childNodes) {
        clone.appendChild(child.cloneNode(true));
      }
    }
    return clone;
  }

  appendChild<T extends TestNode>(child: T): T {
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends TestNode>(child: T, reference: TestNode | null): T {
    child.parentElement = this;
    if (!reference) {
      this.childNodes.push(child);
      return child;
    }
    const index = this.childNodes.indexOf(reference);
    if (index >= 0) this.childNodes.splice(index, 0, child);
    else this.childNodes.push(child);
    return child;
  }

  prepend(child: TestNode): void {
    child.parentElement = this;
    this.childNodes.unshift(child);
  }

  remove(): void {
    if (!this.parentElement) return;
    const index = this.parentElement.childNodes.indexOf(this);
    if (index >= 0) this.parentElement.childNodes.splice(index, 1);
    this.parentElement = null;
  }

  replaceWith(replacement: TestElement): void {
    const parent = this.parentElement;
    if (!parent) return;
    const index = parent.childNodes.indexOf(this);
    if (index >= 0) {
      parent.childNodes.splice(index, 1, replacement);
      replacement.parentElement = parent;
      this.parentElement = null;
    }
  }

  createEl(tag: string): TestElement {
    return new TestElement(tag);
  }

  createSpan(): TestElement {
    return this.appendChild(new TestElement('span'));
  }

  getAttribute(name: string): string | null {
    if (name === 'class') return this.className || null;
    return this.attrMap[name] ?? null;
  }

  setAttribute(name: string, value: string): void {
    if (name === 'class') {
      this.className = value;
      return;
    }
    this.attrMap[name] = value;
    if (name === 'style') {
      for (const part of value.split(';')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const colon = trimmed.indexOf(':');
        if (colon === -1) continue;
        const prop = trimmed.slice(0, colon).trim();
        const val = trimmed.slice(colon + 1).trim();
        if (prop && val) this.styleMap[prop] = val;
      }
    }
  }

  removeAttribute(name: string): void {
    if (name === 'class') {
      this.className = '';
      return;
    }
    delete this.attrMap[name];
  }

  closest(selector: string): TestElement | null {
    return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null;
  }

  querySelector(selector: string): TestElement | null {
    if (selector.startsWith(':scope > ')) {
      const childSelector = selector.slice(':scope > '.length).trim();
      return this.children.find(child => child.matchesSimple(childSelector)) ?? null;
    }
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): TestElement[] {
    return this.children.flatMap(child => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }

  collectText(): string {
    if (this.childNodes.length > 0) {
      return this.childNodes.map(child => child.collectText()).join('');
    }
    return this.textContent;
  }

  serializeHtml(): string {
    const tag = this.tagName.toLowerCase();
    const attrs = this.attributes
      .map(({ name, value }) => ` ${name}="${value.replace(/"/g, '&quot;')}"`)
      .join('');
    const body = this.childNodes.length
      ? this.childNodes.map(child => child.serializeHtml()).join('')
      : this.textContent;
    return `<${tag}${attrs}>${body}</${tag}>`;
  }

  private matches(selector: string): boolean {
    return selector.split(',').some(part => {
      const tokens = part.trim().split(/\s+/);
      if (!tokens.length) return false;
      return this.matchesTokens(tokens, tokens.length - 1);
    });
  }

  private matchesTokens(tokens: string[], index: number): boolean {
    const token = tokens[index];
    if (!token || !this.matchesSimple(token)) return false;
    if (index === 0) return true;
    const prev = tokens[index - 1];
    if (prev === '+') {
      const parent = this.parentElement;
      if (!parent) return false;
      const selfIndex = parent.children.indexOf(this);
      if (selfIndex <= 0) return false;
      return parent.children[selfIndex - 1].matchesTokens(tokens, index - 2);
    }
    if (prev === '>') {
      return this.parentElement?.matchesTokens(tokens, index - 2) ?? false;
    }
    let ancestor = this.parentElement;
    while (ancestor) {
      if (ancestor.matchesTokens(tokens, index - 1)) return true;
      ancestor = ancestor.parentElement;
    }
    return false;
  }

  private matchesSimple(selector: string): boolean {
    if (selector === '*') return true;
    let remaining = selector;

    const nthMatch = remaining.match(/:nth-child\(([^)]+)\)$/);
    if (nthMatch) {
      remaining = remaining.slice(0, -nthMatch[0].length);
      const parent = this.parentElement;
      if (!parent) return false;
      const pos = parent.children.indexOf(this) + 1;
      const expr = nthMatch[1].trim();
      if (expr === 'even') {
        if (pos % 2 !== 0) return false;
      } else if (expr === 'odd') {
        if (pos % 2 !== 1) return false;
      } else if (Number(expr) !== pos) {
        return false;
      }
    }

    const attrMatch = remaining.match(/\[([\w-]+)=['"]([^'"]*)['"]\]$/);
    if (attrMatch) {
      remaining = remaining.slice(0, -attrMatch[0].length);
      if (this.getAttribute(attrMatch[1]) !== attrMatch[2]) return false;
    }

    if (!remaining) return true;
    if (remaining.startsWith('.')) {
      return this.classList.contains(remaining.slice(1));
    }
    const dotIndex = remaining.indexOf('.');
    if (dotIndex > 0) {
      const tag = remaining.slice(0, dotIndex);
      const cls = remaining.slice(dotIndex + 1);
      return this.tagName.toLowerCase() === tag.toLowerCase() && this.classList.contains(cls);
    }
    return this.tagName.toLowerCase() === remaining.toLowerCase();
  }
}

function asElement(element: TestElement): HTMLElement {
  return element as unknown as HTMLElement;
}

function tokenSpan(cls: string, text: string): TestElement {
  const span = new TestElement('span');
  span.className = cls;
  span.appendChild(new TestTextNode(text));
  return span;
}

function makeCodeLines(count: number): string {
  return `${Array.from({ length: count }, (_, idx) => `const line${idx + 1} = ${idx + 1};`).join('\n')}\n`;
}

function makeHighlightedShellAndPythonCode(): TestElement {
  const code = new TestElement('code');
  // Line 1: python -m pip install --upgrade pip
  code.appendChild(tokenSpan('token builtin', 'python'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token parameter', '-m'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token function', 'pip'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token keyword', 'install'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token parameter', '--upgrade'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token plain', 'pip'));
  code.appendChild(new TestTextNode('\n'));
  // Line 2: pip install langchain==1.2.12
  code.appendChild(tokenSpan('token function', 'pip'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token keyword', 'install'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token string', 'langchain==1.2.12'));
  code.appendChild(new TestTextNode('\n'));
  // Line 3: leading 4-space indentation + consecutive spaces before comment
  code.appendChild(new TestTextNode('    '));
  code.appendChild(tokenSpan('token keyword', 'def'));
  code.appendChild(new TestTextNode(' '));
  code.appendChild(tokenSpan('token function', 'setup_env'));
  code.appendChild(new TestTextNode('():  '));
  code.appendChild(tokenSpan('token comment', '# keep  two  spaces'));
  code.appendChild(new TestTextNode('\n'));
  return code;
}

function parsePaddingPx(value: string | undefined, baseFontSizePx = 16): number {
  if (!value) return 0;
  const trimmed = value.trim();
  if (trimmed.endsWith('px')) return Number.parseFloat(trimmed);
  if (trimmed.endsWith('em')) return Number.parseFloat(trimmed) * baseFontSizePx;
  return 0;
}

function fsAdapter(baseDir: string): TemplateThemeAdapter {
  const fullPath = (filePath: string) => path.resolve(baseDir, filePath);
  return {
    exists: async filePath => {
      try {
        await fs.access(fullPath(filePath));
        return true;
      } catch {
        return false;
      }
    },
    read: async filePath => fs.readFile(fullPath(filePath), 'utf8'),
    list: async filePath => {
      const entries = await fs.readdir(fullPath(filePath), { withFileTypes: true });
      return {
        files: entries.filter(entry => entry.isFile()).map(entry => entry.name),
        folders: entries.filter(entry => entry.isDirectory()).map(entry => entry.name),
      };
    },
    mkdir: async filePath => {
      await fs.mkdir(fullPath(filePath), { recursive: true });
    },
    write: async (filePath, content) => fs.writeFile(fullPath(filePath), content, 'utf8'),
  };
}

const TEST_PLUGIN_DIR = path.join('obsidian', 'plugins', 'wesight');

async function createTempService() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wesight-vivid-blue-'));
  return {
    tmpDir,
    service: new TemplateThemeService(fsAdapter(tmpDir), TEST_PLUGIN_DIR),
  };
}

describe('Vivid Blue (活力蓝) template theme', () => {
  beforeEach(() => {
    vi.stubGlobal('createEl', (tag: string) => new TestElement(tag));
    vi.stubGlobal('createSpan', () => new TestElement('span'));
    vi.stubGlobal('HTMLAnchorElement', class {});
    vi.stubGlobal('HTMLImageElement', class {});
    vi.stubGlobal('XMLSerializer', class {
      serializeToString(node: TestElement): string {
        return node.serializeHtml();
      }
    });
  });

  afterEach(() => {
    setTemplateThemeDefinitions([]);
    vi.unstubAllGlobals();
  });

  test('loads vivid-blue into the theme list with expected id, label, color, and valid CSS', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const themes = await service.loadTemplateThemes();
      const vividBlue = themes.find(theme => theme.manifest.id === 'vivid-blue');

      expect(vividBlue).toBeDefined();
      expect(vividBlue?.manifest.id).toBe('vivid-blue');
      expect(vividBlue?.definition.label).toBe('活力蓝');
      expect(vividBlue?.definition.color).toBe('#3da9fc');
      expect(vividBlue?.definition.kind).toBe('template');
      expect(vividBlue?.features.decorateHeading).toBe(false);
      expect(vividBlue?.features.decorateCode).toBe(true);

      // Registering into global theme registry exposes vivid-blue in template theme list.
      setTemplateThemeDefinitions(themes.map(theme => theme.definition));
      expect(isWeChatThemeId('vivid-blue')).toBe(true);
      expect(getWeChatTheme('vivid-blue')).toMatchObject({
        id: 'vivid-blue',
        label: '活力蓝',
        color: '#3da9fc',
        kind: 'template',
      });
      expect(listWeChatThemes('template').some(theme => theme.id === 'vivid-blue' && theme.label === '活力蓝')).toBe(true);

      // CSS must pass validateTemplateThemeCss and avoid pseudo-elements or CSS variables.
      expect(validateTemplateThemeCss(vividBlue?.cssText ?? '')).toEqual([]);
      expect(vividBlue?.cssText).not.toMatch(/::(?:before|after)/i);
      expect(vividBlue?.cssText).not.toMatch(/var\s*\(/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('provisions vivid-blue in an existing vault with legacy canghe-demos without overwriting user edits', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const legacyPackDir = path.join(tmpDir, TEST_PLUGIN_DIR, 'assets', 'theme', 'canghe-demos');
      const legacyThemesDir = path.join(legacyPackDir, 'themes');
      await fs.mkdir(legacyThemesDir, { recursive: true });

      const customManifest = JSON.stringify({
        packId: 'canghe-demos',
        version: '0.9.0',
        themes: [
          {
            id: 'canghe-style-tes',
            label: '用户自定义苍绿',
            color: '#112233',
            cssFile: 'themes/canghe-style-tes.css',
          },
        ],
      }, null, 2);
      const customCss = '.wesight-wechat-template-canghe-style-tes { color: #112233; /* user-edited */ }\n';

      await fs.writeFile(path.join(legacyPackDir, 'template-themes.json'), customManifest, 'utf8');
      await fs.writeFile(path.join(legacyThemesDir, 'canghe-style-tes.css'), customCss, 'utf8');

      const themes = await service.loadTemplateThemes();
      const vividBlue = themes.find(theme => theme.manifest.id === 'vivid-blue');
      const userCanghe = themes.find(theme => theme.manifest.id === 'canghe-style-tes');

      expect(vividBlue?.definition.label).toBe('活力蓝');
      expect(userCanghe?.definition.label).toBe('用户自定义苍绿');

      // User's modified CSS in canghe-demos must remain untouched.
      const diskCangheCss = await fs.readFile(path.join(legacyThemesDir, 'canghe-style-tes.css'), 'utf8');
      expect(diskCangheCss).toBe(customCss);

      // User edits to vivid-blue CSS must also survive subsequent reloads.
      const vividBlueCssPath = path.join(
        tmpDir,
        TEST_PLUGIN_DIR,
        'assets',
        'theme',
        'vivid-blue',
        'themes',
        'vivid-blue.css',
      );
      const userEditedVividCss = `${await fs.readFile(vividBlueCssPath, 'utf8')}\n/* user-vivid-blue-edit */\n`;
      await fs.writeFile(vividBlueCssPath, userEditedVividCss, 'utf8');

      service.reload();
      await service.loadTemplateThemes();
      expect(await fs.readFile(vividBlueCssPath, 'utf8')).toBe(userEditedVividCss);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('upgrades unmodified legacy vivid-blue v1, v2, and v3 CSS in an existing vault but preserves user-edited CSS', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const latestCss = await fs.readFile(
        new URL('../assets/theme/vivid-blue/themes/vivid-blue.css.txt', import.meta.url),
        'utf8',
      );
      const latestManifest = await fs.readFile(
        new URL('../assets/theme/vivid-blue/template-themes.json', import.meta.url),
        'utf8',
      );

      // Reconstruct the exact v4, v3, v2, and v1 built-in vivid-blue CSS and assert all hashes match legacy records.
      const legacyV4Css = latestCss
        .replace(/color: #333333;/g, 'color: #2b2f36;')
        .replace(/color: #1f1f1f;/g, 'color: #1f2329;')
        .replace(/color: #595959;/g, 'color: #5b636e;')
        .replace(/color: #737373;/g, 'color: #8a8f96;')
        .replace(
          '/* 强调色用蓝色并关闭中文伪斜体，避免方块汉字被推歪 */\n.wesight-wechat-template-vivid-blue em {\n  font-style: normal;',
          '/* 斜体用蓝色，不抢 B4 红色强调 */\n.wesight-wechat-template-vivid-blue em {\n  font-style: italic;',
        )
        .replace(
          '/* 分割线：克制的居中短细线 */\n.wesight-wechat-template-vivid-blue hr {\n  border: 0;\n  height: 1px;\n  width: 32%;\n  background-color: #e5e5e5;\n  margin: 36px auto;',
          '/* 分割线 */\n.wesight-wechat-template-vivid-blue hr {\n  border: 0;\n  height: 1px;\n  background-color: #e3e7ec;\n  margin: 34px 0;',
        )
        .replace(
          '/* 表格：克制蓝灰，移动端紧凑内边距减少横向滚动 */',
          '/* 表格：克制蓝灰，无大面积色块 */',
        )
        .replace(/padding: 9px 8px;/g, 'padding: 9px 12px;');
      const legacyV3Css = legacyV4Css
        .replace(
          '/* 活力蓝（vivid-blue）：16px 舒朗书卷版（H24 水彩·紧凑白字 + B4 红字淡粉底 + C3 深色卡片三点代码块） */',
          '/* 活力蓝（vivid-blue）：H24 水彩·紧凑白字 + B4 红字淡粉底 + C3 深色卡片三点代码块 */',
        )
        .replace(
          '  padding: 16px 6px 48px;\n  background-color: #ffffff;\n  color: #2b2f36;\n  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;\n  font-size: 16px;\n  line-height: 1.75;\n  letter-spacing: 0.5px;\n  text-align: left;',
          '  padding: 22px 16px 48px;\n  background-color: #ffffff;\n  color: #2b2f36;\n  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;\n  font-size: 16px;\n  line-height: 1.8;\n  letter-spacing: 0.3px;\n  text-align: justify;',
        )
        .replace(
          '  margin: 0 0 18px;\n  color: #2b2f36;\n  font-size: 16px;\n  line-height: 1.75;\n  letter-spacing: 0.5px;\n  text-align: left;',
          '  margin: 0 0 18px;\n  color: #2b2f36;\n  font-size: 16px;\n  line-height: 1.8;\n  letter-spacing: 0.3px;',
        )
        .replace(
          '  margin: 6px 0 20px;\n  font-size: 22px;\n  line-height: 1.35;',
          '  margin: 6px 0 20px;\n  font-size: 22px;\n  line-height: 1.4;',
        )
        .replace(
          '  margin: 38px 0 14px -4px;\n  padding: 3px 14px;\n  font-size: 19px;\n  line-height: 1.35;\n  letter-spacing: 0.5px;',
          '  margin: 34px 0 14px -4px;\n  padding: 3px 14px;\n  font-size: 18px;\n  line-height: 1.45;',
        )
        .replace(
          '  margin: 28px 0 10px;\n  font-size: 17px;\n  line-height: 1.4;\n  letter-spacing: 0.5px;',
          '  margin: 28px 0 10px;\n  font-size: 17px;\n  line-height: 1.5;',
        )
        .replace(
          '  margin: 22px 0 8px;\n  font-size: 16px;\n  line-height: 1.45;',
          '  margin: 22px 0 8px;\n  font-size: 16px;\n  line-height: 1.5;',
        )
        .replace(
          '  margin: 4px 0 20px;\n  padding-left: 32px;\n  color: #2b2f36;\n  font-size: 16px;\n  line-height: 1.75;\n  letter-spacing: 0.5px;',
          '  margin: 0 0 18px;\n  padding-left: 32px;\n  color: #2b2f36;\n  font-size: 16px;\n  line-height: 1.8;',
        )
        .replace(
          '  margin: 0 0 8px;\n  color: #2b2f36;',
          '  margin: 0 0 6px;\n  color: #2b2f36;',
        )
        .replace(
          '  margin: 22px 0;\n  padding: 14px 14px 14px 16px;\n  font-size: 15px;\n  line-height: 1.7;',
          '  margin: 0 0 18px;\n  padding: 12px 16px;\n  font-size: 15px;\n  line-height: 1.75;',
        )
        .replace(
          '  margin: 0;\n  font-size: 15px;\n  line-height: 1.7;',
          '  margin: 0;\n  font-size: 15px;\n  line-height: 1.75;',
        )
        .replace(
          '.wesight-wechat-template-vivid-blue figure {\n  margin: 0 0 22px;',
          '.wesight-wechat-template-vivid-blue figure {\n  margin: 0 0 18px;',
        )
        .replace(
          '  font-size: 13px;\n  line-height: 1.5;\n  letter-spacing: 0;\n  color: #8a8f96;',
          '  font-size: 13px;\n  line-height: 1.5;\n  color: #8a8f96;',
        )
        .replace(
          '  width: 100%;\n  margin: 20px 0 22px;\n  overflow-x: auto;',
          '  width: 100%;\n  margin: 0 0 18px;\n  overflow-x: auto;',
        )
        .replace(
          '  display: block;\n  margin: 20px 0 22px;\n  background-color: #1f2329;',
          '  display: block;\n  margin: 0 0 18px;\n  background-color: #1f2329;',
        );
      const legacyV2Css = legacyV3Css
        .replace(
          '  border: 0;\n  border-radius: 0;\n  overflow-x: auto;\n  text-align: left;\n  white-space: pre;\n  color-scheme: dark;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(255, 255, 255, 0.25) #1f2329;',
          '  border: 0;\n  border-radius: 8px;\n  overflow-x: auto;\n  text-align: left;\n  white-space: pre;',
        )
        .replace(
          '.wesight-wechat-template-vivid-blue .wesight-wechat-code-header {\n  display: block;\n  margin: 0;\n  padding: 10px 14px 12px;',
          '.wesight-wechat-template-vivid-blue .wesight-wechat-code-header {\n  display: block;\n  padding: 10px 14px 12px;',
        );
      const legacyV1Css = legacyV2Css
        .replace('  padding-left: 32px;\n  color: #2b2f36;', '  padding-left: 1.3em;\n  color: #2b2f36;')
        .replace('  margin: 6px 0 0;\n  padding-left: 32px;\n}', '  margin: 6px 0 0;\n}')
        .replace('  padding-left: 30px;\n  font-size: 13px;', '  padding-left: 1.3em;\n  font-size: 13px;');

      expect(hashTemplateThemeCss(legacyV4Css)).toBe(LEGACY_VIVID_BLUE_V4_HASH);
      expect(hashTemplateThemeCss(legacyV3Css)).toBe(LEGACY_VIVID_BLUE_V3_HASH);
      expect(hashTemplateThemeCss(legacyV2Css)).toBe(LEGACY_VIVID_BLUE_V2_HASH);
      expect(hashTemplateThemeCss(legacyV1Css)).toBe(LEGACY_VIVID_BLUE_V1_HASH);

      const vividPackDir = path.join(tmpDir, TEST_PLUGIN_DIR, 'assets', 'theme', 'vivid-blue');
      const vividThemesDir = path.join(vividPackDir, 'themes');
      const vividCssPath = path.join(vividThemesDir, 'vivid-blue.css');
      await fs.mkdir(vividThemesDir, { recursive: true });
      await fs.writeFile(path.join(vividPackDir, 'template-themes.json'), latestManifest, 'utf8');

      // 1) v1 with CRLF upgrades to latest v4.
      await fs.writeFile(vividCssPath, legacyV1Css.replace(/\n/g, '\r\n'), 'utf8');
      await service.loadTemplateThemes();
      const upgradedFromV1 = await fs.readFile(vividCssPath, 'utf8');
      expect(hashTemplateThemeCss(upgradedFromV1)).toBe(hashTemplateThemeCss(latestCss));
      expect(upgradedFromV1).toContain('padding-left: 32px;');
      expect(upgradedFromV1).toContain('color-scheme: dark;');
      expect(upgradedFromV1).toContain('padding: 16px 6px 48px;');
      expect(upgradedFromV1).toContain('text-align: left;');

      // 2) v2 also upgrades to latest v4.
      await fs.writeFile(vividCssPath, legacyV2Css, 'utf8');
      service.reload();
      await service.loadTemplateThemes();
      const upgradedFromV2 = await fs.readFile(vividCssPath, 'utf8');
      expect(hashTemplateThemeCss(upgradedFromV2)).toBe(hashTemplateThemeCss(latestCss));

      // 3) v3 and v4 also upgrade to latest v5.
      await fs.writeFile(vividCssPath, legacyV3Css, 'utf8');
      service.reload();
      await service.loadTemplateThemes();
      const upgradedFromV3 = await fs.readFile(vividCssPath, 'utf8');
      expect(hashTemplateThemeCss(upgradedFromV3)).toBe(hashTemplateThemeCss(latestCss));

      await fs.writeFile(vividCssPath, legacyV4Css, 'utf8');
      service.reload();
      await service.loadTemplateThemes();
      const upgradedFromV4 = await fs.readFile(vividCssPath, 'utf8');
      expect(hashTemplateThemeCss(upgradedFromV4)).toBe(hashTemplateThemeCss(latestCss));

      // 4) User-modified CSS must NOT be overwritten.
      const userModifiedCss = `${legacyV3Css}\n/* user custom tweak */\n`;
      await fs.writeFile(vividCssPath, userModifiedCss, 'utf8');
      service.reload();
      await service.loadTemplateThemes();
      expect(await fs.readFile(vividCssPath, 'utf8')).toBe(userModifiedCss);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('renders H24 watercolor heading, B4 bold, C3 dark code card with 3 dots, without inline-code leakage or h2 tail', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const vividBlue = await service.getTemplateTheme('vivid-blue');
      expect(vividBlue).not.toBeNull();
      if (!vividBlue) return;

      const root = new TestElement('section');
      root.className = containerClassForTemplateThemeId(vividBlue.manifest.id);

      const h1 = root.appendChild(new TestElement('h1'));
      h1.textContent = '一级标题';

      const h2 = root.appendChild(new TestElement('h2'));
      h2.textContent = '一、水彩标题';

      const paragraph = root.appendChild(new TestElement('p'));
      const strong = paragraph.appendChild(new TestElement('strong'));
      strong.textContent = '重点强调';
      const em = paragraph.appendChild(new TestElement('em'));
      em.textContent = '斜体说明';
      const inlineCode = paragraph.appendChild(new TestElement('code'));
      inlineCode.textContent = '行内代码';

      const pre = root.appendChild(new TestElement('pre'));
      pre.appendChild(new TestElement('code', 'const color = "#3da9fc";\nconsole.log(color);\n'));

      applyTemplateThemeFeatures(asElement(root), vividBlue);
      applyTemplateThemeStyles(asElement(root), vividBlue);

      // H24: no h2 tail appended because decorateHeading is false.
      expect(h2.querySelector(':scope > .wesight-wechat-h2-tail')).toBeNull();

      // Even if a tail element exists manually, CSS hides it.
      const manualTail = h2.appendChild(new TestElement('span'));
      manualTail.className = 'wesight-wechat-h2-tail';
      applyTemplateThemeStyles(asElement(root), vividBlue);
      expect(manualTail.styleMap['display']).toBe('none');

      // H1C key values.
      expect(h1.styleMap['color']).toBe('#3da9fc');
      expect(h1.styleMap['font-size']).toBe('22px');
      expect(h1.styleMap['text-align']).toBe('center');

      // H24 watercolor heading key values (#3da9fc = rgb(61, 169, 252), 4 linear-gradient layers).
      expect(h2.styleMap['color']).toBe('#ffffff');
      expect(h2.styleMap['font-size']).toBe('19px');
      expect(h2.styleMap['display']).toBe('table');
      expect(h2.styleMap['margin']).toBe('38px 0 14px -4px');
      expect(h2.styleMap['padding']).toBe('3px 14px');
      expect(h2.styleMap['border-radius']).toBe('14px 6px 16px 8px / 9px 13px 8px 12px');
      expect(h2.styleMap['background-repeat']).toBe('no-repeat');
      expect(h2.styleMap['background-size']).toBe('92% 9%, 100% 70%, 95% 22%, 98% 22%');
      expect(h2.styleMap['background-position']).toBe('40% 98%, 0 50%, 30% 0, 70% 100%');
      const h2BgImage = h2.styleMap['background-image'] ?? '';
      expect(h2BgImage.match(/linear-gradient\(/g)).toHaveLength(4);
      expect(h2BgImage).toContain('rgba(61, 169, 252');
      expect(h2BgImage).toContain('rgba(18, 118, 214');

      // B4 bold: #ef4565 text + #fff0f3 soft pink background.
      expect(strong.styleMap['font-weight']).toBe('700');
      expect(strong.styleMap['color']).toBe('#ef4565');
      expect(strong.styleMap['background-color']).toBe('#fff0f3');
      expect(strong.styleMap['padding']).toBe('1px 4px');
      expect(strong.styleMap['border-radius']).toBe('3px');

      // em should not use B4 red.
      expect(em.styleMap['color']).not.toBe('#ef4565');

      // Inline code has soft gray background.
      expect(inlineCode.styleMap['background-color']).toBe('#f3f5f7');
      expect(inlineCode.styleMap['color']).toBe('#3a4250');

      // C3 dark code card + 3 dots + no inline code background leakage.
      const codeSection = root.querySelector('.wesight-wechat-code-section');
      expect(codeSection).not.toBeNull();
      expect(codeSection?.styleMap['background-color']).toBe('#1f2329');
      expect(codeSection?.styleMap['border-radius']).toBe('8px');
      expect(codeSection?.styleMap['overflow']).toBe('hidden');

      const renderedPre = codeSection?.querySelector('pre');
      expect(renderedPre).not.toBeNull();
      expect(renderedPre?.styleMap['background-color']).toBe('#1f2329');
      expect(renderedPre?.styleMap['overflow-x']).toBe('auto');
      expect(renderedPre?.styleMap['white-space']).toBe('pre');

      const dots = codeSection?.querySelectorAll('.wesight-wechat-code-dot') ?? [];
      expect(dots).toHaveLength(3);
      expect(dots.map(dot => dot.styleMap['color'])).toEqual([
        '#ff5f56',
        '#ffbd2e',
        '#27c93f',
      ]);

      const codeLines = renderedPre?.querySelectorAll('code') ?? [];
      expect(codeLines).toHaveLength(2);
      for (const line of codeLines) {
        expect(line.styleMap['background-color']).toBe('transparent');
        expect(line.styleMap['background-color']).not.toBe('#f3f5f7');
        expect(line.styleMap['color']).toBe('#e6e9ee');
        expect(line.styleMap['font-size']).toBe('13px');
        expect(line.styleMap['line-height']).toBe('1.6');
        expect(line.styleMap['white-space']).toBe('pre');
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('gives vivid-blue ordered, unordered, and nested lists at least 30px (2em) left padding', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const vividBlue = await service.getTemplateTheme('vivid-blue');
      expect(vividBlue).not.toBeNull();
      if (!vividBlue) return;

      const root = new TestElement('section');
      root.className = containerClassForTemplateThemeId(vividBlue.manifest.id);

      const ol = root.appendChild(new TestElement('ol'));
      const olItem = ol.appendChild(new TestElement('li'));
      olItem.textContent = '第十项';
      const nestedUl = olItem.appendChild(new TestElement('ul'));
      const nestedUlItem = nestedUl.appendChild(new TestElement('li'));
      nestedUlItem.textContent = '嵌套无序项';

      const ul = root.appendChild(new TestElement('ul'));
      const ulItem = ul.appendChild(new TestElement('li'));
      ulItem.textContent = '无序项';
      const nestedOl = ulItem.appendChild(new TestElement('ol'));
      const nestedOlItem = nestedOl.appendChild(new TestElement('li'));
      nestedOlItem.textContent = '嵌套有序项';

      applyTemplateThemeFeatures(asElement(root), vividBlue);
      applyTemplateThemeStyles(asElement(root), vividBlue);

      expect(parsePaddingPx(ol.styleMap['padding-left'])).toBeGreaterThanOrEqual(30);
      expect(parsePaddingPx(ul.styleMap['padding-left'])).toBeGreaterThanOrEqual(30);
      expect(parsePaddingPx(nestedUl.styleMap['padding-left'])).toBeGreaterThanOrEqual(30);
      expect(parsePaddingPx(nestedOl.styleMap['padding-left'])).toBeGreaterThanOrEqual(30);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('places header before pre, hint after pre, and scopes height cap & dark scrollbar styles to pre only', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const vividBlue = await service.getTemplateTheme('vivid-blue');
      expect(vividBlue).not.toBeNull();
      if (!vividBlue) return;

      const verifySections = (sections: TestElement[]) => {
        expect(sections).toHaveLength(2);
        const [shortSection, longSection] = sections;

        // Short code block (15 lines): [header, pre], no hint, no max-height.
        expect(shortSection.children.map(el => el.className || el.tagName.toLowerCase())).toEqual([
          'wesight-wechat-code-header',
          'pre',
        ]);
        const [shortHeader, shortPre] = shortSection.children;
        expect(shortPre.querySelector('.wesight-wechat-code-header')).toBeNull();
        expect(shortPre.styleMap['max-height']).toBeUndefined();
        expect(shortPre.styleMap['overflow-y']).toBeUndefined();
        expect(shortPre.collectText()).not.toContain('●');
        expect(shortHeader.getAttribute('aria-hidden')).toBe('true');

        // Long code block (16 lines): [header, pre, hint], cap & scrollbar styles on pre only.
        expect(longSection.children.map(el => el.className || el.tagName.toLowerCase())).toEqual([
          'wesight-wechat-code-header',
          'pre',
          'wesight-wechat-code-hint',
        ]);
        const [longHeader, longPre, longHint] = longSection.children;
        expect(longSection.styleMap['max-height']).toBeUndefined();
        expect(longHeader.styleMap['max-height']).toBeUndefined();
        expect(longHint.styleMap['max-height']).toBeUndefined();

        expect(longPre.styleMap['max-height']).toBe('360px');
        expect(longPre.styleMap['overflow-y']).toBe('auto');
        expect(longPre.styleMap['overflow-x']).toBe('auto');
        expect(longPre.styleMap['white-space']).toBe('pre');
        expect(longPre.styleMap['color-scheme']).toBe('dark');
        expect(longPre.styleMap['scrollbar-width']).toBe('thin');
        expect(longPre.styleMap['scrollbar-color']).toBe('rgba(255, 255, 255, 0.24) transparent');
        expect(longPre.getAttribute('style')).toContain('-webkit-overflow-scrolling: touch');

        expect(longHint.getAttribute('aria-hidden')).toBe('true');
        expect(longHint.textContent).toBe('上下滑动查看全部 · 共 16 行');
        expect(longHint.styleMap['color']).toBe('#9aa3ad');
        expect(longHint.styleMap['border-top']).toBe('1px solid rgba(255, 255, 255, 0.12)');

        // Copying <pre> text must never include dots or scroll hint.
        expect(longPre.querySelector('.wesight-wechat-code-header')).toBeNull();
        expect(longPre.querySelector('.wesight-wechat-code-hint')).toBeNull();
        expect(longPre.collectText()).not.toContain('●');
        expect(longPre.collectText()).not.toContain('上下滑动查看全部');
      };

      // 1) Template theme renderer.
      const templateRoot = new TestElement('section');
      templateRoot.className = containerClassForTemplateThemeId(vividBlue.manifest.id);
      templateRoot.appendChild(new TestElement('pre')).appendChild(new TestElement('code', makeCodeLines(15)));
      templateRoot.appendChild(new TestElement('pre')).appendChild(new TestElement('code', makeCodeLines(16)));
      applyTemplateThemeFeatures(asElement(templateRoot), vividBlue);
      applyTemplateThemeStyles(asElement(templateRoot), vividBlue);
      verifySections(templateRoot.querySelectorAll('.wesight-wechat-code-section'));

      // 2) Default non-template renderer (applyCangheWechatStyles).
      const defaultRoot = new TestElement('section');
      defaultRoot.appendChild(new TestElement('pre')).appendChild(new TestElement('code', makeCodeLines(15)));
      defaultRoot.appendChild(new TestElement('pre')).appendChild(new TestElement('code', makeCodeLines(16)));
      applyCangheWechatStyles(asElement(defaultRoot));
      verifySections(defaultRoot.querySelectorAll('.wesight-wechat-code-section'));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('preserves spaces between highlighted spans, consecutive spaces, and indentation in DOM and exported draft HTML', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const vividBlue = await service.getTemplateTheme('vivid-blue');
      expect(vividBlue).not.toBeNull();
      if (!vividBlue) return;

      const expectedLines = [
        'python -m pip install --upgrade pip',
        'pip install langchain==1.2.12',
        '    def setup_env():  # keep  two  spaces',
      ];

      // 1) Template renderer DOM + serialized draft HTML.
      const templateRoot = new TestElement('section');
      templateRoot.className = containerClassForTemplateThemeId(vividBlue.manifest.id);
      const templatePre = templateRoot.appendChild(new TestElement('pre'));
      templatePre.appendChild(makeHighlightedShellAndPythonCode());

      applyTemplateThemeFeatures(asElement(templateRoot), vividBlue);
      applyTemplateThemeStyles(asElement(templateRoot), vividBlue);

      const renderedLines = templateRoot.querySelectorAll('pre code');
      expect(renderedLines.map(line => line.collectText())).toEqual(expectedLines);

      const exportedTemplateHtml = serializeWeChatArticle(asElement(templateRoot));
      expect(exportedTemplateHtml).not.toContain('install--upgrade');
      expect(exportedTemplateHtml).not.toContain('installlangchain==1.2.12');
      expect(exportedTemplateHtml).toContain('<span>install</span> <span>--upgrade</span>');
      expect(exportedTemplateHtml).toContain('<span>install</span> <span>langchain==1.2.12</span>');
      expect(exportedTemplateHtml).toContain('    <span>def</span> <span>setup_env</span>():  <span># keep  two  spaces</span>');

      // 2) Default renderer DOM + serialized draft HTML.
      const defaultRoot = new TestElement('section');
      const defaultPre = defaultRoot.appendChild(new TestElement('pre'));
      defaultPre.appendChild(makeHighlightedShellAndPythonCode());

      applyCangheWechatStyles(asElement(defaultRoot));

      const defaultRenderedLines = defaultRoot.querySelectorAll('pre code');
      expect(defaultRenderedLines.map(line => line.collectText())).toEqual(expectedLines);

      const exportedDefaultHtml = serializeWeChatArticle(asElement(defaultRoot));
      expect(exportedDefaultHtml).not.toContain('install--upgrade');
      expect(exportedDefaultHtml).not.toContain('installlangchain==1.2.12');
      expect(exportedDefaultHtml).toContain('<span>install</span> <span>--upgrade</span>');
      expect(exportedDefaultHtml).toContain('<span>install</span> <span>langchain==1.2.12</span>');
      expect(exportedDefaultHtml).toContain('    <span>def</span> <span>setup_env</span>():  <span># keep  two  spaces</span>');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('renders consistent external header structure and valid CSS across all built-in themes', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const themes = await service.loadTemplateThemes();
      expect(themes.length).toBeGreaterThanOrEqual(9);
      expect(themes.map(theme => theme.manifest.id)).toContain('vivid-blue');
      expect(themes.map(theme => theme.manifest.id)).toContain('canghe-style-tes');

      for (const theme of themes) {
        expect(validateTemplateThemeCss(theme.cssText)).toEqual([]);

        const root = new TestElement('section');
        root.className = containerClassForTemplateThemeId(theme.manifest.id);
        root.appendChild(new TestElement('pre')).appendChild(new TestElement('code', makeCodeLines(5)));
        root.appendChild(new TestElement('pre')).appendChild(new TestElement('code', makeCodeLines(18)));

        applyTemplateThemeFeatures(asElement(root), theme);
        applyTemplateThemeStyles(asElement(root), theme);

        const sections = root.querySelectorAll('.wesight-wechat-code-section');
        expect(sections).toHaveLength(2);

        const [shortSection, longSection] = sections;
        expect(shortSection.children.map(el => el.className || el.tagName.toLowerCase())).toEqual([
          'wesight-wechat-code-header',
          'pre',
        ]);
        expect(longSection.children.map(el => el.className || el.tagName.toLowerCase())).toEqual([
          'wesight-wechat-code-header',
          'pre',
          'wesight-wechat-code-hint',
        ]);
        expect(longSection.children[1].collectText()).not.toContain('●');
        expect(longSection.children[1].collectText()).not.toContain('上下滑动查看全部');
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('preserves long code block structure, max-height, dark scrollbar styles, and external hint in exported WeChat draft HTML', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const vividBlue = await service.getTemplateTheme('vivid-blue');
      expect(vividBlue).not.toBeNull();
      if (!vividBlue) return;

      const root = new TestElement('section');
      root.className = containerClassForTemplateThemeId(vividBlue.manifest.id);
      const pre = root.appendChild(new TestElement('pre'));
      pre.appendChild(new TestElement('code', makeCodeLines(20)));

      applyTemplateThemeFeatures(asElement(root), vividBlue);
      applyTemplateThemeStyles(asElement(root), vividBlue);

      const exportedHtml = serializeWeChatArticle(asElement(root));
      expect(exportedHtml).toContain('max-height: 360px');
      expect(exportedHtml).toContain('overflow-y: auto');
      expect(exportedHtml).toContain('overflow-x: auto');
      expect(exportedHtml).toContain('white-space: pre');
      expect(exportedHtml).toContain('-webkit-overflow-scrolling: touch');
      expect(exportedHtml).toContain('color-scheme: dark');
      expect(exportedHtml).toContain('scrollbar-width: thin');
      expect(exportedHtml).toContain('上下滑动查看全部 · 共 20 行');

      // Confirm header dots appear before <pre>, and hint appears after </pre>.
      const dotsIndex = exportedHtml.indexOf('●');
      const preOpenIndex = exportedHtml.indexOf('<pre');
      const preCloseIndex = exportedHtml.indexOf('</pre>');
      const hintTextIndex = exportedHtml.indexOf('上下滑动查看全部 · 共 20 行');
      expect(dotsIndex).toBeGreaterThan(-1);
      expect(preOpenIndex).toBeGreaterThan(dotsIndex);
      expect(preCloseIndex).toBeGreaterThan(preOpenIndex);
      expect(hintTextIndex).toBeGreaterThan(preCloseIndex);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('applies finalized Scheme A typography, spacing, 6px horizontal padding, and left alignment for vivid-blue', async () => {
    const { tmpDir, service } = await createTempService();
    try {
      const vividBlue = await service.getTemplateTheme('vivid-blue');
      expect(vividBlue).not.toBeNull();
      if (!vividBlue) return;

      const root = new TestElement('section');
      root.className = containerClassForTemplateThemeId(vividBlue.manifest.id);
      const h1 = root.appendChild(new TestElement('h1'));
      const h2 = root.appendChild(new TestElement('h2'));
      const h3 = root.appendChild(new TestElement('h3'));
      const p = root.appendChild(new TestElement('p'));
      const ol = root.appendChild(new TestElement('ol'));
      const li = ol.appendChild(new TestElement('li'));
      const bq = root.appendChild(new TestElement('blockquote'));
      const bqP = bq.appendChild(new TestElement('p'));

      applyTemplateThemeFeatures(asElement(root), vividBlue);
      applyTemplateThemeStyles(asElement(root), vividBlue);

      expect(root.styleMap['padding']).toBe('16px 6px 48px');
      expect(root.styleMap['text-align']).toBe('left');
      expect(p.styleMap['font-size']).toBe('16px');
      expect(p.styleMap['line-height']).toBe('1.75');
      expect(p.styleMap['letter-spacing']).toBe('0.5px');
      expect(p.styleMap['margin']).toBe('0 0 18px');
      expect(p.styleMap['text-align']).toBe('left');
      expect(h1.styleMap['font-size']).toBe('22px');
      expect(h1.styleMap['line-height']).toBe('1.35');
      expect(h2.styleMap['font-size']).toBe('19px');
      expect(h2.styleMap['line-height']).toBe('1.35');
      expect(h2.styleMap['margin']).toBe('38px 0 14px -4px');
      expect(h3.styleMap['font-size']).toBe('17px');
      expect(h3.styleMap['line-height']).toBe('1.4');
      expect(ol.styleMap['margin']).toBe('4px 0 20px');
      expect(parsePaddingPx(ol.styleMap['padding-left'])).toBeGreaterThanOrEqual(30);
      expect(li.styleMap['margin']).toBe('0 0 8px');
      expect(bq.styleMap['margin']).toBe('22px 0');
      expect(bqP.styleMap['font-size']).toBe('15px');
      expect(bqP.styleMap['line-height']).toBe('1.7');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
