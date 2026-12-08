import { setIcon } from 'obsidian';

/** 手机顶部的样式：灵动岛、刘海，或带 Home 键的老机型。 */
export type WeChatPhoneCutout = 'island' | 'notch' | 'home';

export interface WeChatPhoneModel {
  id: string;
  /** 下拉里显示的名字 */
  label: string;
  /** 同尺寸的其他机型，用于提示 */
  alsoFits: string;
  /** 逻辑分辨率（pt） */
  width: number;
  height: number;
  cutout: WeChatPhoneCutout;
  /** 顶部安全区：状态栏高度 */
  safeTop: number;
  /** 底部安全区：Home 指示条高度 */
  safeBottom: number;
  /** 屏幕圆角 */
  screenRadius: number;
}

/**
 * 各尺寸档的 iPhone 逻辑分辨率，数据来自 ios-resolution.com（2026-09 更新）。
 * 同一尺寸的机型合并成一档，按新到旧排列。
 */
export const WECHAT_PHONE_MODELS: readonly WeChatPhoneModel[] = [
  {
    id: 'iphone-18-pro', label: 'iPhone 18 Pro', alsoFits: 'iPhone 17 / 17 Pro',
    width: 402, height: 874, cutout: 'island', safeTop: 62, safeBottom: 34, screenRadius: 62,
  },
  {
    id: 'iphone-16-pro', label: 'iPhone 16 Pro', alsoFits: '',
    width: 402, height: 874, cutout: 'island', safeTop: 62, safeBottom: 34, screenRadius: 62,
  },
  {
    id: 'iphone-18-pro-max', label: 'iPhone 18 Pro Max', alsoFits: 'iPhone 17 Pro Max / 16 Pro Max',
    width: 440, height: 956, cutout: 'island', safeTop: 62, safeBottom: 34, screenRadius: 62,
  },
  {
    id: 'iphone-air', label: 'iPhone Air', alsoFits: '',
    width: 420, height: 912, cutout: 'island', safeTop: 62, safeBottom: 34, screenRadius: 62,
  },
  {
    id: 'iphone-16', label: 'iPhone 16', alsoFits: 'iPhone 15 / 15 Pro / 14 Pro',
    width: 393, height: 852, cutout: 'island', safeTop: 59, safeBottom: 34, screenRadius: 55,
  },
  {
    id: 'iphone-16-plus', label: 'iPhone 16 Plus', alsoFits: 'iPhone 15 Plus / 15 Pro Max / 14 Pro Max',
    width: 430, height: 932, cutout: 'island', safeTop: 59, safeBottom: 34, screenRadius: 55,
  },
  {
    id: 'iphone-17e', label: 'iPhone 17e', alsoFits: 'iPhone 16e / 14 / 13 / 12',
    width: 390, height: 844, cutout: 'notch', safeTop: 47, safeBottom: 34, screenRadius: 47,
  },
  {
    id: 'iphone-14-plus', label: 'iPhone 14 Plus', alsoFits: 'iPhone 13 Pro Max / 12 Pro Max',
    width: 428, height: 926, cutout: 'notch', safeTop: 47, safeBottom: 34, screenRadius: 53,
  },
  {
    id: 'iphone-11', label: 'iPhone 11', alsoFits: 'iPhone 11 Pro Max / XR / XS Max',
    width: 414, height: 896, cutout: 'notch', safeTop: 48, safeBottom: 34, screenRadius: 41,
  },
  {
    id: 'iphone-13-mini', label: 'iPhone 13 mini', alsoFits: 'iPhone 12 mini / 11 Pro / X',
    width: 375, height: 812, cutout: 'notch', safeTop: 50, safeBottom: 34, screenRadius: 44,
  },
  {
    id: 'iphone-se', label: 'iPhone SE', alsoFits: 'iPhone SE 2/3 / 8 / 7',
    width: 375, height: 667, cutout: 'home', safeTop: 20, safeBottom: 0, screenRadius: 0,
  },
];

export const DEFAULT_WECHAT_PHONE_MODEL_ID = 'iphone-18-pro';

export function getWeChatPhoneModel(id: unknown): WeChatPhoneModel {
  return WECHAT_PHONE_MODELS.find(model => model.id === id)
    ?? WECHAT_PHONE_MODELS.find(model => model.id === DEFAULT_WECHAT_PHONE_MODEL_ID)
    ?? WECHAT_PHONE_MODELS[0];
}

/** 外框的边宽（黑边 + 金属边），用于计算缩放。 */
const BEZEL = 13;
/** Home 键机型上下额头/下巴的高度。 */
const HOME_CHIN = 76;

export function phoneFrameOuterSize(model: WeChatPhoneModel): { width: number; height: number } {
  const vertical = model.cutout === 'home' ? HOME_CHIN * 2 : BEZEL * 2;
  return { width: model.width + BEZEL * 2, height: model.height + vertical };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(parent: HTMLElement, viewBox: string, width: number, height: number, draw: (root: SVGSVGElement) => void): void {
  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('viewBox', viewBox);
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  root.setAttribute('aria-hidden', 'true');
  draw(root);
  parent.appendChild(root);
}

function shape(root: SVGElement, tag: string, attrs: Record<string, string>): void {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  root.appendChild(el);
}

/** iOS 风格的信号、Wi-Fi、电池图标。 */
function renderStatusIcons(parent: HTMLElement): void {
  svg(parent, '0 0 18 12', 18, 12, root => {
    [[0, 8, 3], [5, 6, 5], [10, 3, 8], [15, 0, 11]].forEach(([x, y, h]) => {
      shape(root, 'rect', { x: String(x), y: String(y + 1), width: '3', height: String(h), rx: '1', fill: 'currentColor' });
    });
  });
  svg(parent, '0 0 16 12', 16, 12, root => {
    shape(root, 'path', {
      d: 'M8 2.3c2.3 0 4.4.9 6 2.4l1.1-1.2A10.1 10.1 0 0 0 8 .6 10.1 10.1 0 0 0 .9 3.5L2 4.7a8.4 8.4 0 0 1 6-2.4Zm0 3.4c1.4 0 2.6.5 3.6 1.4l1.1-1.2A6.8 6.8 0 0 0 8 4a6.8 6.8 0 0 0-4.7 1.9l1.1 1.2c1-.9 2.2-1.4 3.6-1.4Zm0 3.4c.5 0 1 .2 1.3.5L8 11.3 6.7 9.6c.3-.3.8-.5 1.3-.5Z',
      fill: 'currentColor',
    });
  });
  svg(parent, '0 0 27 13', 27, 13, root => {
    shape(root, 'rect', { x: '0.5', y: '0.5', width: '22', height: '12', rx: '3.6', fill: 'none', stroke: 'currentColor', 'stroke-opacity': '0.4' });
    shape(root, 'rect', { x: '2', y: '2', width: '19', height: '9', rx: '2.2', fill: 'currentColor' });
    shape(root, 'path', { d: 'M24 4.5v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2Z', fill: 'currentColor', 'fill-opacity': '0.4' });
  });
}

export interface WeChatPhoneFrame {
  device: HTMLElement;
  /** 文章内容所在的滚动区域 */
  scroller: HTMLElement;
}

/**
 * 画一台 iPhone，里面是微信内置浏览器打开图文的界面：状态栏、导航栏（✕ / ···）、
 * 可滚动的正文区、底部互动栏和 Home 指示条。
 */
export function renderWeChatPhoneFrame(parent: HTMLElement, model: WeChatPhoneModel): WeChatPhoneFrame {
  const device = parent.createDiv({ cls: `wesight-phone is-${model.cutout}` });
  device.setCssProps({
    '--wesight-phone-width': `${model.width}px`,
    '--wesight-phone-height': `${model.height}px`,
    '--wesight-phone-radius': `${model.screenRadius}px`,
    '--wesight-phone-safe-top': `${model.safeTop}px`,
    '--wesight-phone-safe-bottom': `${model.safeBottom}px`,
  });
  for (const cls of ['action', 'volume-up', 'volume-down', 'power']) {
    device.createSpan({ cls: `wesight-phone-button is-${cls}`, attr: { 'aria-hidden': 'true' } });
  }

  if (model.cutout === 'home') {
    const top = device.createDiv({ cls: 'wesight-phone-forehead', attr: { 'aria-hidden': 'true' } });
    top.createSpan({ cls: 'wesight-phone-camera' });
    top.createSpan({ cls: 'wesight-phone-speaker' });
  }

  const screen = device.createDiv({ cls: 'wesight-phone-screen' });
  const status = screen.createDiv({ cls: 'wesight-phone-status', attr: { 'aria-hidden': 'true' } });
  status.createSpan({ cls: 'wesight-phone-time', text: '9:41' });
  if (model.cutout === 'island') status.createSpan({ cls: 'wesight-phone-island' });
  if (model.cutout === 'notch') status.createSpan({ cls: 'wesight-phone-notch' });
  renderStatusIcons(status.createSpan({ cls: 'wesight-phone-indicators' }));

  const nav = screen.createDiv({ cls: 'wesight-phone-nav', attr: { 'aria-hidden': 'true' } });
  setIcon(nav.createSpan({ cls: 'wesight-phone-nav-close' }), 'x');
  setIcon(nav.createSpan({ cls: 'wesight-phone-nav-more' }), 'more-horizontal');

  const scroller = screen.createDiv({ cls: 'wesight-phone-scroller' });

  const bar = screen.createDiv({ cls: 'wesight-phone-toolbar', attr: { 'aria-hidden': 'true' } });
  bar.createSpan({ cls: 'wesight-phone-comment', text: '写留言' });
  const actions = bar.createDiv({ cls: 'wesight-phone-actions' });
  for (const icon of ['share', 'star', 'thumbs-up', 'heart']) setIcon(actions.createSpan(), icon);
  if (model.safeBottom > 0) screen.createSpan({ cls: 'wesight-phone-home-indicator', attr: { 'aria-hidden': 'true' } });

  if (model.cutout === 'home') {
    const chin = device.createDiv({ cls: 'wesight-phone-chin', attr: { 'aria-hidden': 'true' } });
    chin.createSpan({ cls: 'wesight-phone-home-button' });
  }
  return { device, scroller };
}

/** 让整台手机按比例缩放到能完整放进预览区。 */
export function fitWeChatPhoneFrame(viewport: HTMLElement, device: HTMLElement, model: WeChatPhoneModel): void {
  const style = getComputedStyle(viewport);
  const availableWidth = viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const availableHeight = viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  if (availableWidth <= 0 || availableHeight <= 0) return;
  const outer = phoneFrameOuterSize(model);
  const scale = Math.max(0.4, Math.min(1, availableWidth / outer.width, availableHeight / outer.height));
  device.setCssProps({ zoom: scale.toFixed(3) });
}
