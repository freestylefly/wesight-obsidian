import { App, Component, MarkdownRenderer, sanitizeHTMLToDom } from 'obsidian';

import { assetMap, replaceAssetTokens } from './assetTokens';
import { inlineTemplateThemeCss } from './templateThemeCss';
import type { LoadedTemplateTheme } from './templateThemeTypes';
import { containerClassForTemplateThemeId } from './templateThemeService';
import type { WeChatPreviewSnapshot } from './types';

interface RenderTemplateThemeOptions {
  uploadedUrls?: Map<string, string>;
}

export const WECHAT_LONG_CODE_LINE_THRESHOLD = 15;
export const WECHAT_LONG_CODE_MAX_HEIGHT = '360px';

const CODE_WRAPPER_STYLES: ReadonlyArray<readonly [string, string]> = [
  ['flex-direction', 'column'],
  ['overflow', 'hidden'],
];

const CODE_LINE_STYLES: ReadonlyArray<readonly [string, string]> = [
  ['white-space', 'pre'],
];

const LONG_CODE_PRE_STYLES: ReadonlyArray<readonly [string, string]> = [
  ['max-height', WECHAT_LONG_CODE_MAX_HEIGHT],
  ['overflow-y', 'auto'],
  ['overflow-x', 'auto'],
  ['white-space', 'pre'],
  ['color-scheme', 'dark'],
  ['scrollbar-width', 'thin'],
  ['scrollbar-color', 'rgba(255, 255, 255, 0.24) transparent'],
];

const LONG_CODE_PRE_FALLBACK_STYLES: ReadonlyArray<readonly [string, string]> = [
  ['-webkit-overflow-scrolling', 'touch'],
  ['color-scheme', 'dark'],
  ['scrollbar-width', 'thin'],
  ['scrollbar-color', 'rgba(255, 255, 255, 0.24) transparent'],
];

const LONG_CODE_HINT_STYLES: ReadonlyArray<readonly [string, string]> = [
  ['display', 'block'],
  ['margin', '0'],
  ['padding', '7px 0'],
  ['font-size', '12px'],
  ['line-height', '1.5'],
  ['text-align', 'center'],
  ['letter-spacing', '0.5px'],
  ['color', '#9aa3ad'],
  ['border-top', '1px solid rgba(255, 255, 255, 0.12)'],
];

const FORBIDDEN_CODE_INLINE_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'button',
]);

function applyStyleDeclarations(
  element: HTMLElement,
  declarations: ReadonlyArray<readonly [string, string]>,
): void {
  for (const [property, value] of declarations) {
    element.style.setProperty(property, value);
  }
}

function setStyleWithFallback(element: HTMLElement, property: string, value: string): void {
  element.style.setProperty(property, value);
  // 部分运行时（如 Chromium/Electron 对 -webkit-overflow-scrolling，或旧版引擎对 scrollbar-*）
  // 会忽略非标准/不支持属性的 CSSOM 写入，需要补写到 style 属性字符串中，
  // 确保发公众号草稿的序列化 HTML 仍完整保留。
  const rawStyle = element.getAttribute('style');
  if (rawStyle === null) return;
  const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:`, 'i');
  if (pattern.test(rawStyle)) return;
  const trimmed = rawStyle.trim();
  const separator = trimmed ? (trimmed.endsWith(';') ? ' ' : '; ') : '';
  element.setAttribute('style', `${trimmed}${separator}${property}: ${value};`);
}

function cloneSafeCodeElement(element: HTMLElement): HTMLElement {
  const clone = element.cloneNode(false) as HTMLElement;
  for (const attr of Array.from(clone.attributes ?? [])) {
    if (attr.name.toLowerCase().startsWith('on')) {
      clone.removeAttribute(attr.name);
    }
  }
  return clone;
}

function appendSplitCodeNodeToLines(
  node: Node,
  lines: Node[][],
  doc: Document,
): void {
  if (node.nodeType === 3) {
    const text = (node.nodeValue ?? '').replace(/\r\n/g, '\n');
    const parts = text.split('\n');
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) lines.push([]);
      const part = parts[index];
      if (part) {
        lines[lines.length - 1].push(doc.createTextNode(part));
      }
    }
    return;
  }
  if (node.nodeType !== 1) return;
  const element = node as HTMLElement;
  const tag = element.tagName.toLowerCase();
  if (FORBIDDEN_CODE_INLINE_TAGS.has(tag)) return;
  if (tag === 'br') {
    lines.push([]);
    return;
  }
  const childLines: Node[][] = [[]];
  for (const child of Array.from(element.childNodes)) {
    appendSplitCodeNodeToLines(child, childLines, doc);
  }
  for (let index = 0; index < childLines.length; index += 1) {
    if (index > 0) lines.push([]);
    const segmentNodes = childLines[index];
    if (segmentNodes.length > 0) {
      const clone = cloneSafeCodeElement(element);
      for (const segChild of segmentNodes) {
        clone.appendChild(segChild);
      }
      lines[lines.length - 1].push(clone);
    }
  }
}

export function populateCodeLines(
  pre: HTMLElement,
  source: HTMLElement | null,
  createLineElement: () => HTMLElement,
  createBreakElement: (line: HTMLElement) => void,
): number {
  if (!source) return 0;
  const doc = source.ownerDocument;
  const hasDomChildNodes = Boolean(
    doc
    && typeof doc.createTextNode === 'function'
    && source.childNodes
    && source.childNodes.length > 0,
  );
  if (hasDomChildNodes && doc) {
    // 直接按 DOM 节点树拆行，避免经过 innerHTML + sanitizeHTMLToDom 二次解析导致
    // 相邻高亮 span 之间的纯空格文本节点、连续空格或行首缩进被吞掉。
    const lineNodes: Node[][] = [[]];
    for (const child of Array.from(source.childNodes)) {
      appendSplitCodeNodeToLines(child, lineNodes, doc);
    }
    if (lineNodes.length > 1 && lineNodes[lineNodes.length - 1].length === 0) {
      lineNodes.pop();
    }
    source.remove();
    for (const nodes of lineNodes) {
      const line = createLineElement();
      if (nodes.length > 0) {
        for (const node of nodes) {
          line.appendChild(node);
        }
      } else {
        createBreakElement(line);
      }
      pre.appendChild(line);
    }
    return lineNodes.length;
  }

  const lines = source.innerHTML.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  source.remove();
  for (const lineHtml of lines) {
    const line = createLineElement();
    if (lineHtml) line.appendChild(sanitizeHTMLToDom(lineHtml));
    else createBreakElement(line);
    pre.appendChild(line);
  }
  return lines.length;
}

export function createLongCodeHint(hintElement: HTMLElement, lineCount: number): HTMLElement {
  hintElement.className = 'wesight-wechat-code-hint';
  hintElement.setAttribute('aria-hidden', 'true');
  hintElement.textContent = `上下滑动查看全部 · 共 ${lineCount} 行`;
  return hintElement;
}

export function applyLongCodeBlockStyles(
  wrapper: HTMLElement,
  pre: HTMLElement,
  hint: HTMLElement,
): void {
  applyStyleDeclarations(wrapper, CODE_WRAPPER_STYLES);
  applyStyleDeclarations(pre, LONG_CODE_PRE_STYLES);
  for (const [property, value] of LONG_CODE_PRE_FALLBACK_STYLES) {
    setStyleWithFallback(pre, property, value);
  }
  applyStyleDeclarations(hint, LONG_CODE_HINT_STYLES);
}

export function reapplyLongCodeBlockStyles(root: HTMLElement): void {
  for (const wrapper of Array.from(
    root.querySelectorAll<HTMLElement>('.wesight-wechat-code-section'),
  )) {
    applyStyleDeclarations(wrapper, CODE_WRAPPER_STYLES);
    const children = Array.from(wrapper.children) as HTMLElement[];
    const pre = children.find(child => child.tagName.toLowerCase() === 'pre');
    const hint = children.find(child => child.classList.contains('wesight-wechat-code-hint'));
    if (pre) {
      for (const child of Array.from(pre.children) as HTMLElement[]) {
        if (child.tagName.toLowerCase() === 'code') {
          applyStyleDeclarations(child, CODE_LINE_STYLES);
        }
      }
    }
    if (pre && hint) {
      applyLongCodeBlockStyles(wrapper, pre, hint);
    }
  }
}

export function sanitizeTemplateRoot(root: HTMLElement): void {
  for (const forbidden of Array.from(
    root.querySelectorAll('script,style,iframe,object,embed,form,button'),
  )) {
    forbidden.remove();
  }
}

export function replaceTaskCheckboxes(root: HTMLElement): void {
  for (const input of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) {
    const mark = root.createSpan();
    mark.className = 'wesight-wechat-task-checkbox';
    mark.setAttribute('data-checked', String(input.checked));
    mark.textContent = input.checked ? '☑' : '☐';
    input.replaceWith(mark);
  }
}

export function wrapTemplateTables(root: HTMLElement): void {
  for (const table of Array.from(root.querySelectorAll<HTMLElement>('table'))) {
    if (table.parentElement?.classList.contains('wesight-wechat-table-wrap')) continue;
    const wrapper = root.createEl('section');
    wrapper.className = 'wesight-wechat-table-wrap';
    table.replaceWith(wrapper);
    wrapper.appendChild(table);
  }
}

export function decorateTemplateCodeBlock(pre: HTMLElement): void {
  if (pre.parentElement?.classList.contains('wesight-wechat-code-section')) return;
  const source = pre.querySelector<HTMLElement>(':scope > code');
  const lineCount = populateCodeLines(
    pre,
    source,
    () => pre.createEl('code'),
    (line) => { line.createEl('br'); },
  );
  const wrapper = pre.createEl('section');
  wrapper.className = 'wesight-wechat-code-section';
  applyStyleDeclarations(wrapper, CODE_WRAPPER_STYLES);
  pre.replaceWith(wrapper);
  const header = wrapper.createEl('section');
  header.className = 'wesight-wechat-code-header';
  header.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < 3; index += 1) {
    const dot = header.createSpan();
    dot.className = 'wesight-wechat-code-dot';
    dot.textContent = '●';
  }
  wrapper.appendChild(header);
  wrapper.appendChild(pre);
  if (lineCount > WECHAT_LONG_CODE_LINE_THRESHOLD) {
    const hint = createLongCodeHint(wrapper.createEl('section'), lineCount);
    wrapper.appendChild(hint);
    applyLongCodeBlockStyles(wrapper, pre, hint);
  }
}

export function decorateTemplateHeading(heading: HTMLElement): void {
  if (heading.tagName !== 'H2' || heading.querySelector(':scope > .wesight-wechat-h2-tail')) {
    return;
  }
  const tail = heading.createSpan();
  tail.className = 'wesight-wechat-h2-tail';
  tail.setAttribute('aria-hidden', 'true');
}

export function applyTemplateThemeFeatures(
  root: HTMLElement,
  theme: LoadedTemplateTheme,
): void {
  const features = theme.features;
  if (features.replaceTaskCheckbox) replaceTaskCheckboxes(root);
  if (features.wrapTables) wrapTemplateTables(root);
  if (features.decorateCode) {
    for (const pre of Array.from(root.querySelectorAll<HTMLElement>('pre'))) {
      decorateTemplateCodeBlock(pre);
    }
  }
  if (features.decorateHeading) {
    for (const heading of Array.from(root.querySelectorAll<HTMLElement>('h2'))) {
      decorateTemplateHeading(heading);
    }
  }
}

export function applyTemplateThemeStyles(
  root: HTMLElement,
  theme: LoadedTemplateTheme,
): void {
  inlineTemplateThemeCss(root, theme.cssText, containerClassForTemplateThemeId(theme.manifest.id));
  reapplyLongCodeBlockStyles(root);
}

export async function renderTemplateThemeArticle(
  app: App,
  component: Component,
  snapshot: WeChatPreviewSnapshot,
  container: HTMLElement,
  theme: LoadedTemplateTheme,
  options: RenderTemplateThemeOptions = {},
): Promise<void> {
  const containerClass = containerClassForTemplateThemeId(theme.manifest.id);
  container.className = containerClass;
  await MarkdownRenderer.render(
    app,
    replaceAssetTokens(snapshot.markdown, assetMap(snapshot, options.uploadedUrls)),
    container,
    snapshot.sourcePath,
    component,
  );
  sanitizeTemplateRoot(container);
  applyTemplateThemeFeatures(container, theme);
  applyTemplateThemeStyles(container, theme);
}
