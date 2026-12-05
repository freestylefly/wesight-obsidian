/**
 * 左侧 Markdown 编辑器和右侧公众号预览的双向联动滚动。
 *
 * 不按滚动比例对齐：文章里图片、表格的高度两边差别很大，按比例滚会越滚越偏。
 * 这里先从源码里找出段落、标题、图片这些块，再在预览里按顺序找到对应元素，
 * 两两配成锚点，滚动时在相邻锚点之间做线性插值。
 */

export interface SourceBlock {
  /** 0 起的行号 */
  line: number;
  /** 'img' 表示图片，否则是归一化后的文字开头 */
  key: string;
}

export interface PreviewBlock {
  key: string;
  element: HTMLElement;
}

export interface ScrollAnchor {
  /** 编辑器内容里的纵向位置（px） */
  editor: number;
  /** 预览内容里的纵向位置（px） */
  preview: number;
}

const KEY_LENGTH = 12;
const MIN_TEXT_KEY = 4;
const LOOKAHEAD = 40;
const IMAGE_KEY = 'img';

/** 去掉空白和标点，只留文字和数字，再取开头一段，用来比对两边是不是同一段。 */
export function normalizeBlockKey(text: string): string {
  return text
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .slice(0, KEY_LENGTH)
    .toLowerCase();
}

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)+/, '')
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*_`~=]/g, '');
}

const IMAGE_PATTERN = /!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g;

/** 从 Markdown 源码里列出可以对齐的块：每个段落/标题/列表项/引用的第一行，以及每张图片。 */
export function extractSourceBlocks(lines: readonly string[]): SourceBlock[] {
  const blocks: SourceBlock[] = [];
  let index = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    if (end > 0) index = end + 1;
  }
  let inFence = false;
  let previousBlank = true;
  for (; index < lines.length; index += 1) {
    const raw = lines[index];
    const trimmed = raw.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      if (!inFence) blocks.push({ line: index, key: 'pre' });
      inFence = !inFence;
      previousBlank = false;
      continue;
    }
    if (inFence) continue;
    if (!trimmed) {
      previousBlank = true;
      continue;
    }
    const startsBlock = previousBlank
      || /^\s{0,3}(#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(raw);
    previousBlank = false;
    const images = raw.match(IMAGE_PATTERN)?.length ?? 0;
    if (startsBlock) {
      const key = normalizeBlockKey(stripInlineMarkdown(raw));
      if (key.length >= MIN_TEXT_KEY) blocks.push({ line: index, key });
    }
    for (let i = 0; i < images; i += 1) blocks.push({ line: index, key: IMAGE_KEY });
  }
  return blocks;
}

const PREVIEW_BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, table, img, figcaption';

/** 列出预览文章里可以对齐的元素。 */
export function extractPreviewBlocks(article: HTMLElement): PreviewBlock[] {
  const blocks: PreviewBlock[] = [];
  article.querySelectorAll<HTMLElement>(PREVIEW_BLOCK_SELECTOR).forEach(element => {
    const tag = element.tagName.toLowerCase();
    if (tag === 'img') {
      blocks.push({ key: IMAGE_KEY, element });
      return;
    }
    if (tag === 'pre') {
      blocks.push({ key: 'pre', element });
      return;
    }
    const key = normalizeBlockKey(element.textContent ?? '');
    if (key.length >= MIN_TEXT_KEY) blocks.push({ key, element });
  });
  return blocks;
}

/**
 * 按顺序把源码块和预览元素配对。只往前找，找不到就跳过这个源码块，
 * 这样主题改写了个别段落也不会打乱后面的对齐。
 */
export function matchBlocks<T>(
  source: readonly SourceBlock[],
  preview: readonly { key: string; element: T }[],
): { line: number; element: T }[] {
  const pairs: { line: number; element: T }[] = [];
  let cursor = 0;
  for (const block of source) {
    const limit = Math.min(preview.length, cursor + LOOKAHEAD);
    for (let i = cursor; i < limit; i += 1) {
      const candidate = preview[i].key;
      const same = block.key === candidate
        || (block.key.length >= MIN_TEXT_KEY && candidate.length >= MIN_TEXT_KEY
          && block.key !== IMAGE_KEY && candidate !== IMAGE_KEY && block.key !== 'pre' && candidate !== 'pre'
          && (block.key.startsWith(candidate) || candidate.startsWith(block.key)));
      if (same) {
        pairs.push({ line: block.line, element: preview[i].element });
        cursor = i + 1;
        break;
      }
    }
  }
  return pairs;
}

/** 在锚点之间线性插值，把一边的位置换算成另一边的位置。锚点需按两边位置都递增。 */
export function mapPosition(anchors: readonly ScrollAnchor[], value: number, from: 'editor' | 'preview'): number {
  const to = from === 'editor' ? 'preview' : 'editor';
  if (anchors.length === 0) return 0;
  if (value <= anchors[0][from]) return anchors[0][to];
  for (let i = 1; i < anchors.length; i += 1) {
    const next = anchors[i];
    if (value <= next[from]) {
      const prev = anchors[i - 1];
      const span = next[from] - prev[from];
      const ratio = span > 0 ? (value - prev[from]) / span : 0;
      return prev[to] + ratio * (next[to] - prev[to]);
    }
  }
  return anchors[anchors.length - 1][to];
}

/** 去掉会让位置倒退的锚点，保证两边都单调递增。 */
export function monotonicAnchors(anchors: readonly ScrollAnchor[]): ScrollAnchor[] {
  const result: ScrollAnchor[] = [];
  for (const anchor of anchors) {
    const last = result[result.length - 1];
    if (!last || (anchor.editor > last.editor && anchor.preview > last.preview)) result.push(anchor);
  }
  return result;
}

/** Obsidian 编辑器背后的 CodeMirror 6 视图里用到的那部分。 */
export interface EditorScrollView {
  scrollDOM: HTMLElement;
  documentTop: number;
  state: { doc: { lines: number; line(n: number): { from: number; text: string } } };
  lineBlockAt(pos: number): { top: number };
  coordsAtPos?(pos: number): { top: number } | null;
  viewport?: { from: number };
}

export function isEditorScrollView(value: unknown): value is EditorScrollView {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.scrollDOM instanceof HTMLElement
    && typeof record.lineBlockAt === 'function'
    && typeof record.state === 'object' && record.state !== null;
}

/**
 * lineBlockAt 给的是相对文档开头的高度，编辑器滚动容器里文档上方还有内联标题、笔记属性等。
 * 取一行当前已渲染的文字，用它的实际屏幕位置减去 lineBlockAt 的高度，得到两者的差。
 */
function editorContentOffset(editor: EditorScrollView): number {
  const scroller = editor.scrollDOM;
  const scrollerTop = scroller.getBoundingClientRect().top;
  const pos = editor.viewport?.from;
  if (pos !== undefined && editor.coordsAtPos) {
    const coords = editor.coordsAtPos(pos);
    if (coords) return coords.top - scrollerTop + scroller.scrollTop - editor.lineBlockAt(pos).top;
  }
  return editor.documentTop - scrollerTop + scroller.scrollTop;
}

/** 元素在滚动容器内容里的纵向位置。滚动容器被 zoom 缩放时也按容器自己的坐标算。 */
function offsetWithin(element: HTMLElement, root: HTMLElement): number {
  const rootRect = root.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  const scale = root.offsetHeight > 0 ? rootRect.height / root.offsetHeight : 1;
  return (rect.top - rootRect.top) / (scale || 1) + root.scrollTop;
}

const ACTIVITY_EVENTS = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const;

function listen(element: HTMLElement, onScroll: () => void, onActivity: () => void): void {
  element.addEventListener('scroll', onScroll, { passive: true });
  for (const type of ACTIVITY_EVENTS) element.addEventListener(type, onActivity, { passive: true, capture: true });
}

function unlisten(element: HTMLElement, onScroll: () => void, onActivity: () => void): void {
  element.removeEventListener('scroll', onScroll);
  for (const type of ACTIVITY_EVENTS) element.removeEventListener(type, onActivity, { capture: true });
}

/** 程序设置滚动位置后，短时间内忽略对方因此触发的滚动事件，避免两边来回推。 */
const ECHO_GUARD_MS = 120;

export class WeChatScrollSync {
  private editor: EditorScrollView | null = null;
  private preview: HTMLElement | null = null;
  private frame: number | null = null;
  private pendingFrom: 'editor' | 'preview' | null = null;
  private ignoreEditorUntil = 0;
  private ignorePreviewUntil = 0;
  private sourceCache: { doc: unknown; blocks: SourceBlock[] } | null = null;
  /**
   * 用户最近在操作哪一侧（滚轮、拖滚动条、触摸、键盘）。只有这一侧的滚动才去带动另一侧，
   * 这样预览刷新后恢复滚动位置、编辑器自己跳转之类的程序滚动不会反过来拉动对面。
   */
  private activeSide: 'editor' | 'preview' | null = null;

  private readonly onEditorScroll = (): void => {
    if (this.activeSide !== 'editor' || performance.now() < this.ignoreEditorUntil) return;
    this.schedule('editor');
  };

  private readonly onPreviewScroll = (): void => {
    if (this.activeSide !== 'preview' || performance.now() < this.ignorePreviewUntil) return;
    this.schedule('preview');
  };

  private readonly markEditorActive = (): void => {
    this.activeSide = 'editor';
  };

  private readonly markPreviewActive = (): void => {
    this.activeSide = 'preview';
  };

  attachEditor(editor: EditorScrollView | null): void {
    if (this.editor === editor) return;
    if (this.editor) unlisten(this.editor.scrollDOM, this.onEditorScroll, this.markEditorActive);
    this.editor = editor;
    this.sourceCache = null;
    if (editor) listen(editor.scrollDOM, this.onEditorScroll, this.markEditorActive);
  }

  attachPreview(viewport: HTMLElement | null): void {
    if (this.preview === viewport) return;
    if (this.preview) unlisten(this.preview, this.onPreviewScroll, this.markPreviewActive);
    this.preview = viewport;
    if (viewport) listen(viewport, this.onPreviewScroll, this.markPreviewActive);
  }

  detach(): void {
    this.attachEditor(null);
    this.attachPreview(null);
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private schedule(from: 'editor' | 'preview'): void {
    this.pendingFrom = from;
    if (this.frame !== null) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = null;
      const source = this.pendingFrom;
      this.pendingFrom = null;
      if (source) this.sync(source);
    });
  }

  private sync(from: 'editor' | 'preview'): void {
    const editor = this.editor;
    const preview = this.preview;
    if (!editor || !preview || !editor.scrollDOM.isConnected || !preview.isConnected) return;
    const scroller = editor.scrollDOM;
    const sourceScroll = from === 'editor' ? scroller : preview;
    const targetScroll = from === 'editor' ? preview : scroller;
    const targetMax = Math.max(0, targetScroll.scrollHeight - targetScroll.clientHeight);
    const sourceMax = Math.max(0, sourceScroll.scrollHeight - sourceScroll.clientHeight);

    let next: number;
    if (sourceScroll.scrollTop <= 1) {
      next = 0;
    } else if (sourceScroll.scrollTop >= sourceMax - 1) {
      next = targetMax;
    } else {
      const anchors = this.anchors(editor, preview);
      next = mapPosition(anchors, sourceScroll.scrollTop, from);
    }
    next = Math.max(0, Math.min(targetMax, next));
    if (Math.abs(targetScroll.scrollTop - next) < 1) return;
    const until = performance.now() + ECHO_GUARD_MS;
    if (from === 'editor') this.ignorePreviewUntil = until;
    else this.ignoreEditorUntil = until;
    targetScroll.scrollTop = next;
  }

  private sourceBlocks(editor: EditorScrollView): SourceBlock[] {
    const doc = editor.state.doc;
    if (this.sourceCache?.doc === doc) return this.sourceCache.blocks;
    const lines: string[] = [];
    for (let n = 1; n <= doc.lines; n += 1) lines.push(doc.line(n).text);
    const blocks = extractSourceBlocks(lines);
    this.sourceCache = { doc, blocks };
    return blocks;
  }

  private anchors(editor: EditorScrollView, preview: HTMLElement): ScrollAnchor[] {
    // 文章节点的 class 会被模板渲染器改写，这里从外层画布找；画布外的手机版标题栏不参与对齐。
    const article = preview.querySelector<HTMLElement>('.wesight-wechat-preview-canvas');
    const anchors: ScrollAnchor[] = [{ editor: 0, preview: 0 }];
    if (article) {
      const contentOffset = editorContentOffset(editor);
      const pairs = matchBlocks(this.sourceBlocks(editor), extractPreviewBlocks(article));
      for (const pair of pairs) {
        const pos = editor.state.doc.line(pair.line + 1).from;
        anchors.push({
          editor: contentOffset + editor.lineBlockAt(pos).top,
          preview: offsetWithin(pair.element, preview),
        });
      }
    }
    anchors.push({ editor: editor.scrollDOM.scrollHeight, preview: preview.scrollHeight });
    return monotonicAnchors(anchors);
  }
}
