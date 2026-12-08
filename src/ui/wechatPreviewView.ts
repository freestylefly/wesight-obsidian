import {
  ItemView,
  MarkdownView,
  Menu,
  Notice,
  Platform,
  setIcon,
  TFile,
  type ViewStateResult,
  WorkspaceLeaf,
} from 'obsidian';

import wesightLogo from '../../assets/wesight-logo.png';

import { CloudAuthService } from '../share/cloudAuth';
import { CloudApiError } from '../share/cloudApi';
import type { CloudUser } from '../share/types';
import { WeChatCloudApi } from '../wechat/cloudApi';
import { openBillingModal } from './billingModal';
import type { MemberAiService } from '../memberAi/service';
import { addMemberAiUsageMenuItem } from './memberAiUsageMenuItem';
import path from 'path';
import type { RuntimeManager } from '../runtime/runtimeManager';
import {
  ThemeGenerationCancelledError,
  WeChatThemeService,
} from '../wechat/themeService';
import { mergeRuntimeText } from '../wechat/themeService';
import {
  WECHAT_ARTICLE_URL_FRONTMATTER_KEY,
  WECHAT_DRAFT_ID_FRONTMATTER_KEY,
  normalizeWeChatArticleUrl,
  parseWeChatPublishState,
  writeWeChatDraftFrontmatter,
} from '../wechat/frontmatter';
import {
  fetchWeChatArticleStats,
  resolveErrorMessage as resolveArticleStatsErrorMessage,
  type ArticleStatsResult,
} from '../wechat/articleStats';
import {
  renderWeChatArticle,
  renderStreamingWeChatThemePreview,
  replaceFormulaSvgs,
  serializeWeChatArticle,
} from '../wechat/renderer';
import {
  auditWeChatTypography,
  type TypographyAuditTip,
} from '../wechat/typographyAudit';
import {
  buildWeChatSnapshot,
  withWeChatSnapshotCover,
  withWeChatSnapshotMetadata,
} from '../wechat/snapshot';
import { persistWeChatCover } from '../wechat/coverPersistence';
import type {
  WeChatAssetDraft,
  WeChatConnectionState,
  WeChatDraftPayload,
  WeChatDraftState,
  WeChatPreviewSnapshot,
} from '../wechat/types';
import type { WeSightObsidianSettings } from '../types';
import {
  createTemplateThemeDocument,
  getWeChatTheme,
  listWeChatThemes,
  type WeChatCustomThemePreferences,
  type WeChatThemeDocument,
  type WeChatThemeId,
  type WeChatThemeKind,
} from '../wechat/themes';
import { TemplateThemeService } from '../wechat/templateThemeService';
import type { LoadedTemplateTheme } from '../wechat/templateThemeTypes';
import { recordValue } from '../utils/records';
import { confirmShareAction } from './shareConfirm';
import {
  fitWeChatPhoneFrame,
  getWeChatPhoneModel,
  renderWeChatPhoneFrame,
  WECHAT_PHONE_MODELS,
  type WeChatPhoneModel,
} from './wechatPhoneFrame';
import { isEditorScrollView, WeChatScrollSync } from './wechatScrollSync';
import { promptForCustomWeChatTheme } from './wechatCustomThemeModal';
import { promptForWeChatTitles } from './generateWeChatTitlesModal';
import { promptForWeChatCover } from './generateWeChatCoverModal';
import { createId } from '../utils/id';
import { ensureDir, safeRemoveDir } from '../utils/fs';
import { tmpDir } from '../paths';
import type { UpdateService, UpdateState } from '../update/updateService';
import { StreamingPreviewAutoFollow } from './streamingPreviewAutoFollow';
import { promptForWeChatArticleLink } from './wechatArticleLinkModal';
import {
  resolveWeChatPreviewRefreshControlState,
  resolveWeChatPreviewSourcePath,
  WeChatPreviewLoadingCoordinator,
  WeChatPreviewRequestCoordinator,
  type WeChatPreviewRequest,
} from './wechatPreviewRefresh';

export const WESIGHT_WECHAT_PREVIEW_VIEW_TYPE = 'wesight-wechat-preview';

const WESIGHT_TUTORIAL_URL =
  'https://my.feishu.cn/docx/Vy7wdUzhkoZpPhxgix4cYHELnie?from=from_copylink';

type WeChatPreviewTab = 'preview' | 'settings' | 'monitoring';
type WeChatPreviewDevice = 'desktop' | 'mobile';
const WECHAT_PREVIEW_DEVICE_STORAGE_KEY = 'wesight-wechat-preview-device';
const WECHAT_PREVIEW_PHONE_STORAGE_KEY = 'wesight-wechat-preview-phone';
const WECHAT_PREVIEW_VIEWPORT_SELECTOR = '.wesight-wechat-preview-viewport';

interface WeChatPreviewViewOptions {
  auth: CloudAuthService;
  memberAi: MemberAiService;
  api: WeChatCloudApi;
  themeService: WeChatThemeService;
  templateThemeService: TemplateThemeService;
  runtimeManager: RuntimeManager;
  updateService: UpdateService;
  getSettings: () => WeSightObsidianSettings;
  saveSettings: () => Promise<void>;
  openSettings: () => void;
}


/** 云端记录还在，但微信那边的草稿已删除、已发表或失效。云端对这种情况不一定返回 404，所以同时按提示文字判断。 */
function isWeChatDraftGoneError(error: unknown): boolean {
  return error instanceof CloudApiError
    && (error.status === 404 || error.status === 410 || /草稿不存在|已失效/.test(error.message));
}

export class WeChatPreviewView extends ItemView {
  private file: TFile | null = null;
  private connection: WeChatConnectionState | null = null;
  private snapshot: WeChatPreviewSnapshot | null = null;
  private draft: WeChatDraftState | null = null;
  private loading = false;
  private operation: string | null = null;
  private error: string | null = null;
  private errorTitle = '预览生成失败';
  private duplicatePath: string | null = null;
  private staleDraft = false;
  private acknowledgedWarnings = false;
  private titleValue = '';
  private authorValue = '';
  private digestValue = '';
  private temporaryCover: WeChatAssetDraft | null = null;
  private refreshTimer: number | null = null;
  private fileOpenSyncTimer: number | null = null;
  private previewRefreshing = false;
  private lastActiveMarkdownFile: TFile | null = null;
  private readonly fileSwitchRequests = new WeChatPreviewRequestCoordinator();
  private readonly previewLoadRequests = new WeChatPreviewRequestCoordinator();
  private readonly previewLoadingRequests = new WeChatPreviewLoadingCoordinator();
  private metadataSaveTimer: number | null = null;
  private activeTab: WeChatPreviewTab = 'preview';
  private previewDevice: WeChatPreviewDevice | null = null;
  private phoneModelId: string | null = null;
  private phoneFitObserver: ResizeObserver | null = null;
  private readonly scrollSync = new WeChatScrollSync();
  private themeDocument: WeChatThemeDocument | null = null;
  private themeMenuEl: HTMLElement | null = null;
  private themeSubmenuEl: HTMLElement | null = null;
  private themeMenuHideTimer: number | null = null;
  private themeGenerationController: AbortController | null = null;
  private themeGenerationId = 0;
  private pendingThemeId: WeChatThemeId | null = null;
  private pendingCustomTheme: WeChatCustomThemePreferences | null = null;
  private streamingThemeHtml: string | null = null;
  private accountMenu: Menu | null = null;
  private streamingPreviewIframe: HTMLIFrameElement | null = null;
  private streamingPreviewTimer: number | null = null;
  private lastStreamingPreviewAt = 0;
  private readonly streamingPreviewAutoFollow = new StreamingPreviewAutoFollow();
  private streamingPreviewScrollEl: HTMLElement | null = null;
  private streamingPreviewScrollFrame: number | null = null;
  private lastStreamingPreviewScrollTop = 0;
  private streamingPreviewTouchY: number | null = null;
  private streamingPreviewScrollbarDragging = false;
  private pendingPreviewScrollRestore: { top: number; followBottom: boolean } | null = null;
  private themeGenerationError: string | null = null;
  private publishAttempt: { signature: string; idempotencyKey: string } | null = null;
  private articleUrl = '';
  private articleStats: ArticleStatsResult | null = null;
  private articleStatsError: string | null = null;
  private articleStatsLoading = false;
  private articleStatsUpdatedAt: Date | null = null;
  private articleStatsRequestId = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly options: WeChatPreviewViewOptions,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return WESIGHT_WECHAT_PREVIEW_VIEW_TYPE;
  }

  getDisplayText(): string {
    return '公众号预览';
  }

  getIcon(): string {
    return 'message-circle';
  }

  override async onOpen(): Promise<void> {
    this.registerDomEvent(document, 'click', event => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        !target?.closest('.wesight-wechat-theme-trigger')
        && !this.themeMenuEl?.contains(target)
        && !this.themeSubmenuEl?.contains(target)
      ) this.closeThemeMenus();
    });
    this.register(this.options.auth.onChange(() => {
      void this.reload();
    }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
      const file = leaf?.view instanceof MarkdownView ? leaf.view.file : null;
      if (file?.extension === 'md') this.followActiveMarkdownFile(file);
      this.bindEditorScrollSync();
    }));
    // 切换源码/阅读模式、拆分窗格后，编辑器的滚动容器会变，重新绑定联动滚动。
    this.registerEvent(this.app.workspace.on('layout-change', () => this.bindEditorScrollSync()));
    this.registerEvent(this.app.workspace.on('file-open', (file) => {
      if (file?.extension !== 'md') return;
      if (this.fileOpenSyncTimer !== null) window.clearTimeout(this.fileOpenSyncTimer);
      this.fileOpenSyncTimer = window.setTimeout(() => {
        this.fileOpenSyncTimer = null;
        const active = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
        if (active?.extension === 'md') this.followActiveMarkdownFile(active);
      }, 0);
    }));
    this.registerEvent(this.app.vault.on('modify', (file) => {
      if (!(file instanceof TFile) || file.path !== this.file?.path) return;
      if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
      this.refreshTimer = window.setTimeout(() => {
        this.refreshTimer = null;
        void this.refreshContent();
      }, 450);
    }));
    const active = this.app.workspace.getActiveViewOfType(MarkdownView)?.file
      ?? this.markdownFile(this.app.workspace.getActiveFile());
    if (active) {
      this.lastActiveMarkdownFile = active;
      this.file = active;
    }
    await this.reload();
    this.warmUpCodexRuntime();
  }

  override async onClose(): Promise<void> {
    this.accountMenu?.hide();
    this.disconnectPhoneFit();
    this.scrollSync.detach();
    this.articleStatsRequestId += 1;
    this.fileSwitchRequests.invalidate();
    this.previewLoadRequests.invalidate();
    this.previewLoadingRequests.invalidate();
    this.loading = false;
    this.invalidateThemeGeneration();
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (this.fileOpenSyncTimer !== null) window.clearTimeout(this.fileOpenSyncTimer);
    this.fileOpenSyncTimer = null;
    this.clearCheckNoticeTimers();
    this.flushSaveMetadata();
    this.closeThemeMenus();
    this.clearTemporaryCover();
  }

  override getState(): Record<string, unknown> {
    return {
      filePath: this.file?.path ?? null,
      activeTab: this.activeTab,
    };
  }

  override async setState(
    state: Record<string, unknown>,
    result: ViewStateResult,
  ): Promise<void> {
    this.invalidateThemeGeneration();
    const filePath = typeof state.filePath === 'string' ? state.filePath : '';
    const file = filePath ? this.app.vault.getAbstractFileByPath(filePath) : null;
    if (file instanceof TFile) this.file = file;
    this.activeTab = state.activeTab === 'settings' || state.activeTab === 'monitoring'
      ? state.activeTab
      : 'preview';
    await super.setState(state, result);
    if (this.contentEl.isConnected) await this.reload();
  }

  private markdownFile(file: TFile | null): TFile | null {
    return file?.extension === 'md' ? file : null;
  }

  private followActiveMarkdownFile(file: TFile): void {
    this.lastActiveMarkdownFile = file;
    void this.setFile(file);
  }

  private resolvePreviewSourceFile(): TFile | null {
    const activeMarkdown = this.markdownFile(
      this.app.workspace.getActiveViewOfType(MarkdownView)?.file ?? null,
    );
    const recentFile = this.markdownFile(this.app.workspace.getActiveFile());
    let lastActive: TFile | null = null;
    if (this.lastActiveMarkdownFile) {
      const candidate = this.app.vault.getAbstractFileByPath(this.lastActiveMarkdownFile.path);
      if (candidate instanceof TFile) lastActive = this.markdownFile(candidate);
    }
    const sourcePath = resolveWeChatPreviewSourcePath(
      activeMarkdown?.path ?? null,
      recentFile?.path ?? null,
      lastActive?.path ?? null,
      this.file?.path ?? null,
    );
    if (!sourcePath) return null;
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    return source instanceof TFile ? this.markdownFile(source) : null;
  }

  private isCurrentPreviewLoad(
    request: WeChatPreviewRequest,
    targetFile: TFile | null,
  ): boolean {
    const targetPath = targetFile?.path ?? null;
    return this.previewLoadRequests.isCurrent(request)
      && request.sourcePath === targetPath
      && (this.file?.path ?? null) === targetPath;
  }

  async setFile(file: TFile): Promise<void> {
    if (file.extension !== 'md') return;
    this.lastActiveMarkdownFile = file;
    const alreadyLoaded = this.file?.path === file.path
      && this.snapshot?.sourcePath === file.path;
    if (alreadyLoaded || this.fileSwitchRequests.isPending(file.path)) return;

    const request = this.fileSwitchRequests.begin(file.path);
    try {
      if (this.file?.path !== file.path) await this.flushSaveMetadataNow();
      if (!this.fileSwitchRequests.isCurrent(request)) return;

      this.invalidateThemeGeneration();
      this.articleStatsRequestId += 1;
      if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
      this.file = file;
      this.activeTab = 'preview';
      this.articleUrl = '';
      this.articleStats = null;
      this.articleStatsError = null;
      this.articleStatsLoading = false;
      this.articleStatsUpdatedAt = null;
      this.clearTemporaryCover();
      this.acknowledgedWarnings = false;
      await this.reload();
    } finally {
      this.fileSwitchRequests.finish(request);
    }
  }

  async showDataMonitoring(file: TFile): Promise<void> {
    if (this.file?.path !== file.path || !this.snapshot) await this.setFile(file);
    this.activeTab = 'monitoring';
    this.readArticleUrl();
    this.render();
    if (this.articleUrl && !this.articleStats && !this.articleStatsLoading) {
      await this.refreshArticleStats();
    }
  }

  private async reload(): Promise<void> {
    const targetFile = this.file;
    const request = this.previewLoadRequests.begin(targetFile?.path ?? null);
    try {
      await this.performReload(request, targetFile);
    } finally {
      this.previewLoadRequests.finish(request);
    }
  }

  private async performReload(
    request: WeChatPreviewRequest,
    targetFile: TFile | null,
  ): Promise<void> {
    this.invalidateThemeGeneration();
    this.previewLoadingRequests.begin(request);
    this.loading = true;
    this.error = null;
    this.themeGenerationError = null;
    this.errorTitle = '预览生成失败';
    this.staleDraft = false;
    this.render();
    try {
      const user = await this.options.auth.restoreSession();
      if (!this.isCurrentPreviewLoad(request, targetFile)) return;
      if (!user || !targetFile) {
        this.connection = null;
        this.snapshot = null;
        this.draft = null;
        return;
      }
      const connection = await this.options.api.getConnection();
      if (!this.isCurrentPreviewLoad(request, targetFile)) return;
      this.connection = connection;
      if (!connection) {
        this.snapshot = null;
        this.draft = null;
        return;
      }
      const previousSnapshot = this.snapshot;
      const snapshot = await buildWeChatSnapshot(this.app, targetFile);
      if (!this.isCurrentPreviewLoad(request, targetFile)) return;
      if (previousSnapshot?.sourcePath !== snapshot.sourcePath) {
        this.sessionThemeId = null;
      }
      this.snapshot = snapshot;
      this.readArticleUrl();
      this.applySnapshotMetadata(snapshot, previousSnapshot);
      this.loadCachedThemeDocument(snapshot);
      const publishState = parseWeChatPublishState(
        this.app.metadataCache.getFileCache(targetFile)?.frontmatter,
      );
      this.duplicatePath = publishState
        ? this.findDuplicatePath(publishState.draftId)
        : null;
      this.draft = null;
      if (publishState && !this.duplicatePath) {
        try {
          const draft = await this.options.api.getDraft(publishState.draftId);
          if (!this.isCurrentPreviewLoad(request, targetFile)) return;
          this.draft = draft;
        } catch (error) {
          if (!this.isCurrentPreviewLoad(request, targetFile)) return;
          if (isWeChatDraftGoneError(error)) {
            this.staleDraft = true;
          } else {
            throw error;
          }
        }
      }
    } catch (error) {
      if (!this.isCurrentPreviewLoad(request, targetFile)) return;
      this.error = error instanceof Error ? error.message : '公众号预览加载失败';
    } finally {
      const isCurrent = this.isCurrentPreviewLoad(request, targetFile);
      if (this.previewLoadingRequests.finish(request)) {
        this.loading = false;
        this.render();
      }
      if (
        isCurrent
        && this.activeTab === 'monitoring'
        && this.articleUrl
        && !this.articleStats
        && !this.articleStatsLoading
        && !this.error
      ) {
        void this.refreshArticleStats();
      }
    }
  }


  private async refreshContent(reloadOnFailure = true): Promise<void> {
    if (
      !this.file
      || !this.snapshot
      || !this.connection
      || this.themeGenerationController
    ) {
      return this.reload();
    }
    const targetFile = this.file;
    const request = this.previewLoadRequests.begin(targetFile.path);
    try {
      const previousSnapshot = this.snapshot;
      const newSnapshot = await buildWeChatSnapshot(this.app, targetFile);
      if (!this.isCurrentPreviewLoad(request, targetFile)) return;
      this.snapshot = newSnapshot;
      this.applySnapshotMetadata(newSnapshot, previousSnapshot);
      if (!this.validThemeDocument(newSnapshot)) {
        this.loadCachedThemeDocument(newSnapshot);
      }
      if (this.activeTab === 'monitoring') {
        const previousUrl = this.articleUrl;
        this.readArticleUrl();
        this.render();
        if (this.articleUrl && this.articleUrl !== previousUrl) {
          void this.refreshArticleStats();
        }
        return;
      }
      if (this.activeTab !== 'preview') {
        // Keep snapshot/theme state fresh while publishing settings are visible.
        return;
      }
      if (this.themeNeedsGeneration(newSnapshot)) {
        return this.reload();
      }
      if (!this.contentEl.querySelector('.wesight-wechat-preview-canvas-wrap')) {
        return this.reload();
      }
      const scrollTop = this.previewViewport()?.scrollTop ?? 0;
      await this.updatePreviewArticle(
        newSnapshot,
        scrollTop,
        () => this.isCurrentPreviewLoad(request, targetFile),
      );
      if (!this.isCurrentPreviewLoad(request, targetFile)) return;
      this.updateToolbarAndSummary(newSnapshot);
    } catch (error) {
      if (!this.isCurrentPreviewLoad(request, targetFile)) return;
      if (reloadOnFailure) return this.reload();
      throw error;
    } finally {
      this.previewLoadRequests.finish(request);
    }
  }

  private async updatePreviewArticle(
    snapshot: WeChatPreviewSnapshot,
    preserveScrollTop: number,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    const viewport = this.previewViewport();
    const canvas = viewport?.querySelector<HTMLElement>('.wesight-wechat-preview-canvas');
    if (!viewport || !canvas) return;
    if (this.themeGenerationController && this.streamingThemeHtml !== null) return;

    // The visible article may have had its className overwritten by the template
    // renderer, so identify it by direct reference before appending the new one.
    const oldArticle = Array.from(canvas.children).find(
      child => child !== this.streamingPreviewIframe
        && !child.classList.contains('wesight-wechat-streaming-preview'),
    ) as HTMLElement | undefined;

    const prepared = this.preparedSnapshot();
    const newArticle = createDiv({ cls: 'wesight-wechat-preview-article' });
    newArticle.addClass('wesight-wechat-preview-article-pending');
    newArticle.setCssProps({
      position: 'absolute',
      visibility: 'hidden',
      left: '-9999px',
      width: '100%',
    });
    canvas.appendChild(newArticle);
    try {
      await renderWeChatArticle(this.app, this, prepared, newArticle, {
        themeDocument: this.validThemeDocument(prepared),
        templateTheme: this.currentTemplateTheme(),
      });
      if (!isCurrent()) {
        newArticle.remove();
        return;
      }
      this.updateMobileArticleMeta(snapshot);
      if (oldArticle?.isConnected) {
        oldArticle.replaceWith(newArticle);
      }
      newArticle.removeClass('wesight-wechat-preview-article-pending');
      newArticle.setCssProps({
        position: '',
        visibility: '',
        left: '',
        width: '',
      });
      viewport.scrollTop = Math.min(
        preserveScrollTop,
        Math.max(0, viewport.scrollHeight - viewport.clientHeight),
      );
    } catch (error) {
      newArticle.remove();
      throw error;
    }
  }

  private updateToolbarAndSummary(snapshot: WeChatPreviewSnapshot): void {
    this.replaceRendered('.wesight-wechat-publish-toolbar', host => this.renderPublishingToolbar(host, snapshot));
    this.replaceSummary(snapshot);
    this.updateBanners(snapshot);
  }

  /** 渲染函数会自己创建外层节点，所以先渲染到临时容器，再用那个节点替换旧节点，避免嵌套。 */
  private replaceRendered(selector: string, render: (host: HTMLElement) => void): void {
    const current = this.contentEl.querySelector(selector);
    if (!current) return;
    const host = createDiv();
    render(host);
    const next = host.firstElementChild;
    if (next) current.replaceWith(next);
  }

  private replaceSummary(snapshot: WeChatPreviewSnapshot): void {
    this.replaceRendered('.wesight-wechat-preview-summary', host => this.renderPreviewSummary(host, snapshot));
  }

  private updateBanners(_snapshot: WeChatPreviewSnapshot): void {
    const contentEl = this.contentEl;
    const existingBanners = Array.from(
      contentEl.querySelectorAll('.wesight-wechat-preview-banner'),
    );
    existingBanners.forEach(banner => banner.remove());
    const toolbar = contentEl.querySelector('.wesight-wechat-publish-toolbar');
    if (!toolbar) return;
    const prepared = this.preparedSnapshot();
    const banners: { icon: string; text: string }[] = [];
    if (this.duplicatePath) {
      banners.push({
        icon: 'circle-alert',
        text: `另一篇笔记“${this.duplicatePath}”关联了同一篇公众号草稿，本次只能另存为新草稿。`,
      });
    } else if (this.staleDraft) {
      banners.push({
        icon: 'circle-alert',
        text: '原公众号草稿已删除、已发布或失效，本次将创建新草稿。',
      });
    }
    if (this.themeGenerationError) {
      banners.push({ icon: 'circle-alert', text: `主题生成失败：${this.themeGenerationError}` });
    }
    if (this.themeNeedsGeneration(prepared) && !this.themeGenerationController) {
      banners.push({
        icon: 'sparkles',
        text: `${this.currentThemeLabel()} 主题待重新生成，当前暂时显示 Canghe Style 预览。`,
      });
    }
    const summary = contentEl.querySelector('.wesight-wechat-preview-summary');
    banners.forEach(({ icon, text }) => {
      const banner = contentEl.createDiv({ cls: 'wesight-wechat-preview-banner' });
      const bannerIcon = banner.createSpan();
      setIcon(bannerIcon, icon);
      banner.createSpan({ text });
      if (summary) {
        summary.before(banner);
      } else {
        toolbar.after(banner);
      }
    });
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('wesight-wechat-preview-view');
    this.renderHeader(contentEl);
    if (this.loading) {
      this.renderStatus(
        contentEl,
        'loader-circle',
        this.activeTab === 'monitoring' ? '正在加载公众号数据…' : '正在生成公众号预览…',
      );
      return;
    }
    if (!this.file) {
      this.renderEmpty(contentEl, '打开一篇 Markdown 笔记后即可预览公众号排版。');
      return;
    }
    if (!this.options.auth.getCurrentUser()) {
      this.renderLogin(contentEl);
      return;
    }
    if (this.error) {
      this.renderError(contentEl);
      return;
    }
    if (!this.connection) {
      this.renderConfigure(contentEl);
      return;
    }
    if (!this.snapshot) {
      this.renderEmpty(contentEl, '无法读取当前笔记。');
      return;
    }
    this.renderEditor(contentEl, this.snapshot);
  }

  private renderHeader(parent: HTMLElement): void {
    const header = parent.createDiv({ cls: 'wesight-wechat-preview-header' });
    const brand = header.createDiv({ cls: 'wesight-wechat-preview-brand' });
    brand.createEl('img', {
      cls: 'wesight-wechat-preview-logo',
      attr: {
        src: wesightLogo,
        alt: '',
        'aria-hidden': 'true',
      },
    });
    brand.createEl('h4', { text: 'WeSight', cls: 'wesight-wechat-preview-brand-text' });

    const actions = header.createDiv({ cls: 'wesight-wechat-preview-header-actions' });
    this.renderAccountControl(actions);
  }

  private renderAccountControl(parent: HTMLElement): void {
    parent.empty();
    const user = this.options.auth.getCurrentUser();

    if (!user) {
      const login = parent.createEl('button', {
        cls: 'wesight-login-button',
        text: '登录',
        attr: {
          type: 'button',
          'aria-label': '登录 WeSight',
        },
      });
      login.onclick = () => this.options.auth.startLogin();
      return;
    }

    const account = parent.createEl('button', {
      cls: 'clickable-icon wesight-account-button',
      attr: {
        type: 'button',
        'aria-label': `${user.nickname}，打开账户菜单`,
        title: user.nickname,
        'aria-haspopup': 'menu',
      },
    });
    const avatar = account.createSpan({ cls: 'wesight-account-avatar' });
    this.renderUserAvatar(avatar, user);
    account.onclick = (event) => {
      event.stopPropagation();
      this.openAccountMenu(account, user);
    };
    parent.appendChild(account);
  }

  private renderUserAvatar(parent: HTMLElement, user: CloudUser): void {
    parent.empty();
    const renderFallback = () => {
      parent.empty();
      const icon = parent.createSpan({ cls: 'wesight-account-avatar-fallback' });
      setIcon(icon, 'user-round');
    };
    if (!user.avatarUrl) {
      renderFallback();
      return;
    }
    const image = parent.createEl('img', {
      cls: 'wesight-account-avatar-image',
      attr: {
        src: user.avatarUrl,
        alt: '',
      },
    });
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.onerror = renderFallback;
  }

  private openAccountMenu(anchor: HTMLElement, user: CloudUser): void {
    this.accountMenu?.hide();
    const menu = new Menu().setUseNativeMenu(false);
    const profile = createFragment();
    const profileRow = createDiv();
    profileRow.className = 'wesight-account-menu-profile';
    const avatar = createSpan();
    avatar.className = 'wesight-account-avatar wesight-account-menu-avatar';
    this.renderUserAvatar(avatar, user);
    const nickname = createSpan();
    nickname.className = 'wesight-account-menu-nickname';
    nickname.textContent = user.nickname;
    profileRow.append(avatar, nickname);
    profile.append(profileRow);
    menu.addItem(item => item
      .setTitle(profile)
      .setIsLabel(true));
    const billing = this.options.auth.getBillingSummary();
    menu.addItem(item => item
      .setTitle(billing
        ? `${billing.membership.active ? '创作者会员' : '免费用户'} · ${billing.totalCreditsRemaining} 积分`
        : '正在加载积分…')
      .setIcon('gem')
      .setIsLabel(true));
    menu.addSeparator();
    this.addUpdateMenuItem(menu);
    const disposeUsage = addMemberAiUsageMenuItem(menu, this.options.memberAi, this.options.auth);
    menu.addSeparator();
    menu.addItem(item => item
      .setTitle('账户详情')
      .setIcon('circle-user-round')
      .onClick(() => this.options.auth.openAccount()));
    if (user.isAdmin) {
      menu.addItem(item => item
        .setTitle('管理后台')
        .setIcon('layout-dashboard')
        .onClick(() => this.options.auth.openAdmin()));
    }
    menu.addItem(item => item
      .setTitle('会员与积分')
      .setIcon('wallet-cards')
      .onClick(() => this.options.auth.openBilling()));
    menu.addItem(item => item
      .setTitle('使用教程')
      .setIcon('book-open')
      .onClick(() => window.open(WESIGHT_TUTORIAL_URL, '_blank', 'noopener,noreferrer')));
    menu.addSeparator();
    menu.addItem(item => item
      .setTitle('退出登录')
      .setIcon('log-out')
      .onClick(() => {
        this.options.auth.clearSession();
        new Notice('已退出 WeSight。');
      }));
    menu.onHide(() => {
      disposeUsage();
      if (this.accountMenu === menu) this.accountMenu = null;
    });
    const bounds = anchor.getBoundingClientRect();
    menu.showAtPosition({
      x: bounds.right,
      y: bounds.bottom + 4,
      left: true,
    });
    this.accountMenu = menu;
  }

  private addUpdateMenuItem(menu: Menu): void {
    const state = this.options.updateService.getState();
    if (state.status === 'checking') {
      menu.addItem(item => item
        .setTitle('正在检查更新…')
        .setIcon('refresh-cw')
        .setDisabled(true));
      return;
    }
    if (state.status === 'available') {
      menu.addItem(item => item
        .setTitle(`发现新版本 ${state.latestVersion ?? ''}`)
        .setIcon('download')
        .onClick(() => this.options.updateService.openOfficialUpdatePage()));
      return;
    }
    if (state.status === 'incompatible') {
      menu.addItem(item => item
        .setTitle(`新版本 ${state.latestVersion ?? ''} 需要 Obsidian ${state.minAppVersion ?? '更高版本'}`)
        .setIcon('triangle-alert')
        .onClick(() => this.handleKnownUpdate(state)));
      return;
    }
    menu.addItem(item => item
      .setTitle('检查更新')
      .setIcon('refresh-cw')
      .onClick(() => void this.checkForUpdatesManually()));
  }

  private async checkForUpdatesManually(): Promise<void> {
    try {
      const state = await this.options.updateService.checkForUpdates();
      if (state.status === 'available') {
        this.options.updateService.openOfficialUpdatePage();
        return;
      }
      if (state.status === 'incompatible') {
        this.handleKnownUpdate(state);
        return;
      }
      new Notice(`当前已是最新版本 ${state.currentVersion}。`);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : `检查更新失败：${String(error)}`);
    }
  }

  private handleKnownUpdate(state: Readonly<UpdateState>): void {
    if (state.status === 'incompatible') {
      new Notice(
        `WeSight ${state.latestVersion ?? '新版本'} 需要 Obsidian ${state.minAppVersion ?? '更高版本'} 或更高版本。`,
      );
      return;
    }
    this.options.updateService.openOfficialUpdatePage();
  }

  private renderLogin(parent: HTMLElement): void {
    const empty = parent.createDiv({ cls: 'wesight-wechat-preview-empty' });
    empty.createEl('h3', { text: '登录 WeSight' });
    empty.createEl('p', { text: '登录后即可连接公众号并同步后台草稿箱。' });
    const button = empty.createEl('button', {
      cls: 'mod-cta',
      text: '请先登录WeSight',
    });
    button.onclick = () => this.options.auth.startLogin();
  }

  private renderConfigure(parent: HTMLElement): void {
    const empty = parent.createDiv({ cls: 'wesight-wechat-preview-empty' });
    empty.createEl('h3', { text: '连接微信公众号' });
    empty.createEl('p', {
      text: '请先在 WeSight 设置的“发布平台”中填写 AppID 与 AppSecret。',
    });
    const button = empty.createEl('button', {
      cls: 'mod-cta',
      text: '前往发布平台设置',
    });
    button.onclick = this.options.openSettings;
  }

  private renderError(parent: HTMLElement): void {
    const error = parent.createDiv({ cls: 'wesight-wechat-preview-error' });
    const icon = error.createSpan();
    setIcon(icon, 'circle-alert');
    error.createEl('strong', { text: this.errorTitle });
    error.createEl('p', { text: this.error ?? '请稍后重试。' });
    const retry = error.createEl('button', { text: '重新生成' });
    retry.onclick = () => void this.reload();
  }

  private renderEditor(parent: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    this.renderTabs(parent, snapshot);
    if (this.activeTab === 'monitoring') {
      this.renderDataMonitoring(parent);
      return;
    }
    this.renderPublishingToolbar(parent, snapshot);

    if (this.duplicatePath) {
      this.renderBanner(
        parent,
        'circle-alert',
        `另一篇笔记“${this.duplicatePath}”关联了同一篇公众号草稿，本次只能另存为新草稿。`,
      );
    } else if (this.staleDraft) {
      this.renderBanner(
        parent,
        'circle-alert',
        '原公众号草稿已删除、已发布或失效，本次将创建新草稿。',
      );
    }

    if (this.themeGenerationError) {
      this.renderBanner(parent, 'circle-alert', `主题生成失败：${this.themeGenerationError}`);
    }

    const prepared = this.preparedSnapshot();
    if (this.themeNeedsGeneration(prepared) && !this.themeGenerationController) {
      this.renderBanner(
        parent,
        'sparkles',
        `${this.currentThemeLabel()} 主题待重新生成，当前暂时显示 Canghe Style 预览。`,
      );
    }

    if (this.activeTab === 'settings') {
      this.renderPublishingSettings(parent, snapshot);
      return;
    }

    this.renderPreviewSummary(parent, snapshot);

    const canvasWrap = parent.createDiv({ cls: 'wesight-wechat-preview-canvas-wrap' });
    const viewport = this.renderPreviewDevice(canvasWrap, snapshot);
    const canvas = viewport.createDiv({ cls: 'wesight-wechat-preview-canvas' });
    const streaming = this.streamingThemeHtml !== null && this.themeGenerationController !== null;
    this.scrollSync.attachPreview(streaming ? null : viewport);
    this.bindEditorScrollSync();
    if (this.streamingThemeHtml !== null && this.themeGenerationController) {
      this.bindStreamingPreviewAutoFollow(viewport);
      const iframe = canvas.createEl('iframe', {
        cls: 'wesight-wechat-streaming-preview',
        attr: {
          title: `${this.currentThemeLabel()} 流式排版预览`,
          sandbox: 'allow-same-origin',
          referrerpolicy: 'no-referrer',
        },
      });
      this.streamingPreviewIframe = iframe;
      renderStreamingWeChatThemePreview(prepared, iframe, this.streamingThemeHtml, {
        onResize: () => this.scheduleStreamingPreviewAutoScroll(viewport),
        onUserScrollUp: () => this.pauseStreamingPreviewAutoFollow(),
        onUserWheel: deltaY => this.forwardStreamingPreviewWheel(viewport, deltaY),
      });
      this.updateStreamingPreviewFollowButton();
      return;
    }
    this.streamingPreviewIframe = null;
    const article = canvas.createDiv({ cls: 'wesight-wechat-preview-article' });
    void renderWeChatArticle(this.app, this, prepared, article, {
      themeDocument: this.validThemeDocument(prepared),
      templateTheme: this.currentTemplateTheme(),
    })
      .then(() => this.restorePreviewScroll(viewport))
      .catch((error) => {
        if (
          this.file?.path !== snapshot.sourcePath
          || this.snapshot?.sourcePath !== snapshot.sourcePath
        ) return;
        this.error = error instanceof Error ? error.message : '排版渲染失败';
        this.render();
      });
  }

  private renderTabs(parent: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    const tabs = parent.createDiv({
      cls: 'wesight-wechat-preview-tabs',
      attr: { role: 'tablist', 'aria-label': '公众号预览页面' },
    });
    const preview = tabs.createEl('button', {
      cls: this.activeTab === 'preview' ? 'is-active' : '',
      text: `公众号预览（${this.connection?.displayName || '公众号'}）`,
      attr: {
        type: 'button',
        role: 'tab',
        'aria-selected': String(this.activeTab === 'preview'),
      },
    });
    preview.onclick = () => {
      this.flushSaveMetadata();
      this.activeTab = 'preview';
      this.render();
    };
    const settings = tabs.createEl('button', {
      cls: this.activeTab === 'settings' ? 'is-active' : '',
      attr: {
        type: 'button',
        role: 'tab',
        'aria-selected': String(this.activeTab === 'settings'),
      },
    });
    settings.createSpan({ text: '发布设置' });
    if (snapshot.warnings.length) {
      settings.createSpan({
        cls: 'wesight-wechat-preview-tab-badge',
        text: String(snapshot.warnings.length),
      });
    }
    settings.onclick = () => {
      this.activeTab = 'settings';
      this.render();
    };
    const monitoring = tabs.createEl('button', {
      cls: this.activeTab === 'monitoring' ? 'is-active' : '',
      text: '数据监控',
      attr: {
        type: 'button',
        role: 'tab',
        'aria-selected': String(this.activeTab === 'monitoring'),
      },
    });
    monitoring.onclick = () => {
      this.flushSaveMetadata();
      this.activeTab = 'monitoring';
      this.readArticleUrl();
      this.render();
      if (this.articleUrl && !this.articleStats && !this.articleStatsLoading) {
        void this.refreshArticleStats();
      }
    };
  }

  private readArticleUrl(): void {
    const frontmatter = this.file
      ? this.app.metadataCache.getFileCache(this.file)?.frontmatter
      : null;
    const nextUrl = normalizeWeChatArticleUrl(
      frontmatter?.[WECHAT_ARTICLE_URL_FRONTMATTER_KEY],
    ) ?? '';
    if (nextUrl !== this.articleUrl) {
      this.articleStatsRequestId += 1;
      this.articleStats = null;
      this.articleStatsError = null;
      this.articleStatsLoading = false;
      this.articleStatsUpdatedAt = null;
    }
    this.articleUrl = nextUrl;
  }

  private async refreshArticleStats(): Promise<void> {
    if (!this.articleUrl || this.articleStatsLoading) return;
    const requestId = ++this.articleStatsRequestId;
    this.articleStatsLoading = true;
    this.articleStatsError = null;
    this.render();
    try {
      const result = await fetchWeChatArticleStats(this.articleUrl, this.options.auth);
      if (requestId !== this.articleStatsRequestId) return;
      this.articleStats = result;
      this.articleStatsUpdatedAt = new Date();
    } catch (error) {
      if (requestId !== this.articleStatsRequestId) return;
      if (error instanceof CloudApiError && error.status === 402 && error.data) {
        openBillingModal(
          this.app,
          this.options.auth,
          error.data as import('../share/types').CloudBillingSummary,
        );
      }
      this.articleStats = null;
      this.articleStatsError = resolveArticleStatsErrorMessage(error);
    } finally {
      if (requestId === this.articleStatsRequestId) {
        this.articleStatsLoading = false;
        this.render();
      }
    }
  }

  private async editArticleUrl(): Promise<void> {
    if (!this.file) return;
    const articleUrl = await promptForWeChatArticleLink(this.app, {
      initialValue: this.articleUrl,
    });
    if (!articleUrl) return;
    try {
      await this.app.fileManager.processFrontMatter(
        this.file,
        (frontmatter: Record<string, unknown>) => {
          frontmatter[WECHAT_ARTICLE_URL_FRONTMATTER_KEY] = articleUrl;
        },
      );
      this.articleStatsRequestId += 1;
      this.articleUrl = articleUrl;
      this.articleStats = null;
      this.articleStatsError = null;
      this.articleStatsLoading = false;
      this.articleStatsUpdatedAt = null;
      this.render();
      new Notice('发布链接已绑定，正在同步文章数据。');
      await this.refreshArticleStats();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '发布链接保存失败。');
    }
  }

  private renderDataMonitoring(parent: HTMLElement): void {
    const monitoring = parent.createDiv({ cls: 'wesight-wechat-monitoring' });
    if (!this.articleUrl) {
      this.renderMonitoringEmpty(monitoring);
      return;
    }

    this.renderMonitoringHeading(monitoring);
    this.renderMonitoringLink(monitoring);
    if (this.articleStatsLoading) {
      const loading = monitoring.createDiv({
        cls: 'wesight-wechat-monitoring-state is-loading',
      });
      const icon = loading.createSpan();
      setIcon(icon, 'loader-circle');
      loading.createEl('strong', { text: '正在同步文章数据' });
      loading.createEl('p', { text: '请稍候，公众号公开数据正在加载。' });
      return;
    }
    if (this.articleStatsError) {
      const error = monitoring.createDiv({ cls: 'wesight-wechat-monitoring-state is-error' });
      const icon = error.createSpan();
      setIcon(icon, 'circle-alert');
      error.createEl('strong', { text: '数据同步失败' });
      error.createEl('p', { text: this.articleStatsError });
      const actions = error.createDiv({ cls: 'wesight-wechat-monitoring-state-actions' });
      const retry = actions.createEl('button', {
        cls: 'mod-cta',
        text: '重新同步',
        attr: { type: 'button' },
      });
      retry.onclick = () => void this.refreshArticleStats();
      const change = actions.createEl('button', {
        text: '更换链接',
        attr: { type: 'button' },
      });
      change.onclick = () => void this.editArticleUrl();
      return;
    }
    if (!this.articleStats?.data) {
      const state = monitoring.createDiv({ cls: 'wesight-wechat-monitoring-state' });
      const icon = state.createSpan();
      setIcon(icon, 'chart-no-axes-column');
      state.createEl('strong', { text: '暂时没有可展示的数据' });
      state.createEl('p', { text: '稍后可再次同步公众号文章数据。' });
      return;
    }
    this.renderMonitoringData(monitoring, this.articleStats.data);
  }

  private renderMonitoringEmpty(parent: HTMLElement): void {
    const empty = parent.createDiv({ cls: 'wesight-wechat-monitoring-empty' });
    const icon = empty.createSpan({ cls: 'wesight-wechat-monitoring-empty-icon' });
    setIcon(icon, 'link-2');
    empty.createEl('h2', { text: '添加发布链接，开始监控数据' });
    empty.createEl('p', {
      text: '文章发布后，粘贴微信公众平台的文章链接。系统将同步阅读、点赞、转发、在看、收藏和评论数据。',
    });
    const add = empty.createEl('button', {
      cls: 'mod-cta wesight-wechat-monitoring-add-link',
      attr: { type: 'button' },
    });
    const addIcon = add.createSpan();
    setIcon(addIcon, 'plus');
    add.createSpan({ text: '添加发布链接' });
    add.onclick = () => void this.editArticleUrl();
    empty.createSpan({
      cls: 'wesight-wechat-monitoring-supported',
      text: '支持 mp.weixin.qq.com 文章链接',
    });
  }

  private renderMonitoringHeading(parent: HTMLElement): void {
    const heading = parent.createDiv({ cls: 'wesight-wechat-monitoring-heading' });
    const copy = heading.createDiv();
    copy.createEl('h2', { text: '公众号文章数据' });
    copy.createEl('p', { text: '同步微信公众平台数据，快速查看文章阅读与互动表现。' });
    const actions = heading.createDiv({ cls: 'wesight-wechat-monitoring-actions' });
    actions.createSpan({
      cls: 'wesight-wechat-monitoring-updated',
      text: this.articleStatsUpdatedAt
        ? `最后更新：${this.formatArticleStatsTime(this.articleStatsUpdatedAt)}`
        : '尚未同步',
    });
    const refresh = actions.createEl('button', {
      cls: 'mod-cta wesight-wechat-monitoring-refresh',
      attr: { type: 'button' },
    });
    const refreshIcon = refresh.createSpan();
    setIcon(refreshIcon, 'refresh-cw');
    refresh.createSpan({ text: '同步数据' });
    refresh.disabled = this.articleStatsLoading;
    refresh.onclick = () => void this.refreshArticleStats();
  }

  private renderMonitoringLink(parent: HTMLElement): void {
    const linkBar = parent.createDiv({ cls: 'wesight-wechat-monitoring-link' });
    const icon = linkBar.createSpan();
    setIcon(icon, 'link-2');
    const link = linkBar.createEl('a', {
      text: this.articleUrl,
      href: this.articleUrl,
      attr: { target: '_blank', rel: 'noopener noreferrer' },
    });
    link.title = this.articleUrl;
    linkBar.createEl('a', {
      cls: 'wesight-wechat-monitoring-open',
      text: '打开原文 ↗',
      href: this.articleUrl,
      attr: { target: '_blank', rel: 'noopener noreferrer' },
    });
    const change = linkBar.createEl('button', {
      cls: 'wesight-wechat-monitoring-change',
      text: '更换链接',
      attr: { type: 'button' },
    });
    change.onclick = () => void this.editArticleUrl();
  }

  private renderMonitoringData(parent: HTMLElement, data: Record<string, unknown>): void {
    const read = this.parseArticleStatsNumber(data.read);
    const like = this.parseArticleStatsNumber(data.zan);
    const share = this.parseArticleStatsNumber(data.share_num);
    const watching = this.parseArticleStatsNumber(data.looking);
    const favorite = this.parseArticleStatsNumber(data.collect_num);
    const comment = this.parseArticleStatsNumber(data.comment_count);

    const overview = parent.createDiv({ cls: 'wesight-wechat-monitoring-overview' });
    const reading = overview.createDiv({ cls: 'wesight-wechat-monitoring-reading' });
    reading.createSpan({ text: '核心指标' });
    reading.createDiv({
      cls: 'wesight-wechat-monitoring-reading-value',
      text: this.formatArticleStatsCount(read),
    });
    reading.createEl('strong', { text: '阅读数' });
    reading.createEl('small', { text: '文章累计阅读表现' });

    const rates = overview.createDiv({ cls: 'wesight-wechat-monitoring-rates' });
    this.renderMonitoringRate(rates, '赞阅比', like, read, '点赞数 / 阅读数');
    this.renderMonitoringRate(rates, '转阅比', share, read, '转发数 / 阅读数');

    const details = parent.createDiv({ cls: 'wesight-wechat-monitoring-details' });
    const metricPanel = details.createDiv({ cls: 'wesight-wechat-monitoring-panel' });
    metricPanel.createEl('h3', { text: '互动明细' });
    const metrics = metricPanel.createDiv({ cls: 'wesight-wechat-monitoring-metrics' });
    const items = [
      { id: 'like', label: '点赞数', shortLabel: '点赞', value: like },
      { id: 'share', label: '转发数', shortLabel: '转发', value: share },
      { id: 'watching', label: '在看数', shortLabel: '在看', value: watching },
      { id: 'favorite', label: '收藏数', shortLabel: '收藏', value: favorite },
      { id: 'comment', label: '评论数', shortLabel: '评论', value: comment },
    ];
    const chartPanel = details.createDiv({ cls: 'wesight-wechat-monitoring-panel' });
    chartPanel.createEl('h3', { text: '互动数据对比' });
    const chart = chartPanel.createDiv({ cls: 'wesight-wechat-monitoring-chart' });
    const numericValues = items
      .map(item => item.value)
      .filter((value): value is number => value !== null);
    const max = Math.max(1, ...numericValues);

    for (const item of items) {
      const metric = metrics.createEl('button', {
        cls: `wesight-wechat-monitoring-metric is-${item.id}`,
        attr: { type: 'button', 'aria-pressed': 'false' },
      });
      const label = metric.createSpan({ cls: 'wesight-wechat-monitoring-metric-label' });
      label.createSpan({ cls: 'wesight-wechat-monitoring-dot' });
      label.createSpan({ text: item.label });
      metric.createEl('strong', { text: this.formatArticleStatsCount(item.value) });

      const row = chart.createDiv({
        cls: `wesight-wechat-monitoring-chart-row is-${item.id}`,
      });
      row.createSpan({ text: item.shortLabel });
      const track = row.createDiv({ cls: 'wesight-wechat-monitoring-chart-track' });
      const bar = track.createDiv({ cls: 'wesight-wechat-monitoring-chart-bar' });
      bar.style.width = `${item.value === null ? 0 : (item.value / max) * 100}%`;
      row.createEl('strong', { text: this.formatArticleStatsCount(item.value) });

      metric.onclick = () => {
        const selected = metric.getAttribute('aria-pressed') !== 'true';
        metrics.querySelectorAll<HTMLButtonElement>('.wesight-wechat-monitoring-metric')
          .forEach(element => element.setAttribute('aria-pressed', 'false'));
        chart.querySelectorAll<HTMLElement>('.wesight-wechat-monitoring-chart-row')
          .forEach(element => element.removeClass('is-selected'));
        chart.removeClass('has-selection');
        if (selected) {
          metric.setAttribute('aria-pressed', 'true');
          row.addClass('is-selected');
          chart.addClass('has-selection');
        }
      };
    }
    chartPanel.createEl('p', {
      cls: 'wesight-wechat-monitoring-chart-note',
      text: '点击左侧指标可联动突出对应数据。',
    });
  }

  private renderMonitoringRate(
    parent: HTMLElement,
    label: string,
    numerator: number | null,
    denominator: number | null,
    description: string,
  ): void {
    const rate = denominator && numerator !== null ? numerator / denominator : null;
    const card = parent.createDiv({ cls: 'wesight-wechat-monitoring-rate' });
    card.createSpan({ text: label });
    card.createEl('strong', { text: rate === null ? '—' : `${(rate * 100).toFixed(2)}%` });
    const track = card.createDiv({ cls: 'wesight-wechat-monitoring-rate-track' });
    const value = track.createDiv();
    value.style.width = `${rate === null ? 0 : Math.min(100, rate * 100)}%`;
    card.createEl('small', { text: description });
  }

  private parseArticleStatsNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private formatArticleStatsCount(value: number | null): string {
    return value === null ? '—' : new Intl.NumberFormat('zh-CN').format(value);
  }

  private formatArticleStatsTime(value: Date): string {
    return value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  private renderPublishingToolbar(parent: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    const toolbar = parent.createDiv({ cls: 'wesight-wechat-publish-toolbar' });
    const prepared = this.preparedSnapshot();
    const themeDocument = this.validThemeDocument(prepared);
    const themeNeedsGeneration = this.themeNeedsGeneration(prepared);
    const publicationHash = themeDocument?.contentHash ?? prepared.contentHash;
    const unchanged = Boolean(this.draft && publicationHash === this.draft.contentHash);
    const updateExisting = Boolean(this.draft && !this.duplicatePath && !this.staleDraft);
    const hasBlockingWarnings = snapshot.warnings.some((warning) => warning.blocking);
    const actions = toolbar.createDiv({ cls: 'wesight-wechat-publish-actions' });
    const primary = actions.createEl('button', {
      cls: 'mod-cta wesight-wechat-publish-button',
      text: updateExisting ? '更新文章' : '发文章',
      attr: { type: 'button' },
    });
    primary.disabled = Boolean(this.operation)
      || unchanged
      || themeNeedsGeneration
      || (hasBlockingWarnings && !this.acknowledgedWarnings);
    primary.onclick = () => void this.publish(false);

    const copy = actions.createEl('button', {
      cls: 'wesight-wechat-copy-button',
      text: '复制',
      attr: { type: 'button', 'aria-label': '复制公众号文章格式到剪贴板' },
    });
    copy.disabled = Boolean(this.operation) || themeNeedsGeneration;
    copy.onclick = () => void this.copyToClipboard();

    const themeTrigger = toolbar.createEl('button', {
      cls: 'wesight-wechat-theme-trigger',
      attr: {
        type: 'button',
        'aria-label': `选择公众号主题，当前为 ${this.currentThemeLabel()}`,
        'aria-haspopup': 'menu',
        'aria-expanded': String(Boolean(this.themeMenuEl)),
      },
    });
    themeTrigger.createSpan({
      cls: 'wesight-wechat-theme-trigger-label',
      text: `主题 · ${this.currentThemeLabel()}`,
    });
    const themeChevron = themeTrigger.createSpan();
    setIcon(themeChevron, this.operation?.includes('主题') ? 'loader-circle' : 'chevron-down');
    themeTrigger.disabled = Boolean(this.operation);
    themeTrigger.onclick = event => this.showThemeMenu(event, themeTrigger);

    const state = toolbar.createDiv({ cls: 'wesight-wechat-publish-state' });
    const stateIcon = state.createSpan();
    if (this.operation) {
      state.addClass('is-loading');
      setIcon(stateIcon, 'loader-circle');
      state.createSpan({ text: this.operation });
    } else if (themeNeedsGeneration) {
      setIcon(stateIcon, 'sparkles');
      state.createSpan({ text: '主题待重新生成' });
    } else if (unchanged) {
      state.addClass('is-success');
      setIcon(stateIcon, 'circle-check');
      state.createSpan({ text: '草稿已是最新' });
    } else if (updateExisting) {
      setIcon(stateIcon, 'clock-3');
      state.createSpan({ text: '草稿有更新待同步' });
    } else {
      setIcon(stateIcon, 'cloud-upload');
      state.createSpan({ text: '准备发布' });
    }

    const more = toolbar.createEl('button', {
      cls: 'clickable-icon wesight-wechat-publish-more',
      attr: { type: 'button', 'aria-label': '更多公众号草稿操作' },
    });
    setIcon(more, 'more-vertical');
    more.disabled = Boolean(this.operation);
    more.onclick = (event) => this.showPublishingMenu(event);
  }

  private showThemeMenu(event: MouseEvent, trigger: HTMLButtonElement): void {
    event.stopPropagation();
    if (this.themeMenuEl) {
      this.closeThemeMenus();
      trigger.setAttribute('aria-expanded', 'false');
      return;
    }
    const menu = createDiv({ cls: 'wesight-wechat-theme-menu' });
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '公众号主题');
    this.renderThemeCategory(menu, 'template', '模板');
    this.renderThemeCategory(menu, 'skill', '主题 Skill');

    const ai = menu.createDiv({
      cls: 'wesight-wechat-theme-menu-item is-ai',
      attr: { role: 'menuitem', tabindex: '0' },
    });
    const aiIcon = ai.createSpan({ cls: 'wesight-wechat-theme-menu-icon' });
    setIcon(aiIcon, 'sparkles');
    ai.createSpan({ text: 'AI自定义主题' });
    if (getWeChatTheme(this.currentThemeId()).kind === 'custom') {
      const check = ai.createSpan({ cls: 'wesight-wechat-theme-option-check' });
      setIcon(check, 'check');
    }
    const openCustomTheme = (aiEvent: Event): void => {
      aiEvent.stopPropagation();
      this.closeThemeMenus();
      void this.configureCustomTheme();
    };
    const focusCustomTheme = (): void => {
      this.cancelThemeMenuHide();
      this.closeThemeSubmenu();
    };
    ai.addEventListener('mouseenter', focusCustomTheme);
    ai.onfocus = focusCustomTheme;
    ai.onclick = openCustomTheme;
    ai.onkeydown = aiEvent => {
      if (aiEvent.key === 'Enter' || aiEvent.key === ' ') {
        aiEvent.preventDefault();
        openCustomTheme(aiEvent);
      }
      if (aiEvent.key === 'ArrowUp') {
        aiEvent.preventDefault();
        (ai.previousElementSibling as HTMLElement | null)?.focus();
      }
      if (aiEvent.key === 'ArrowDown') {
        aiEvent.preventDefault();
        menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
      }
      if (aiEvent.key === 'Escape') this.closeThemeMenus();
    };

    menu.addEventListener('mouseenter', () => this.cancelThemeMenuHide());
    menu.addEventListener('mouseleave', () => this.scheduleThemeMenuHide());
    document.body.appendChild(menu);
    this.themeMenuEl = menu;
    trigger.setAttribute('aria-expanded', 'true');
    this.positionThemeMenu(menu, trigger.getBoundingClientRect(), 'below');
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }

  private renderThemeCategory(
    menu: HTMLElement,
    kind: WeChatThemeKind,
    label: string,
  ): void {
    const item = menu.createDiv({
      cls: 'wesight-wechat-theme-menu-item has-submenu',
      attr: { role: 'menuitem', tabindex: '0' },
    });
    item.createSpan({ text: label });
    const arrow = item.createSpan({ cls: 'wesight-wechat-theme-menu-arrow' });
    setIcon(arrow, 'chevron-right');
    const open = (event?: Event): void => {
      event?.stopPropagation();
      this.showThemeSubmenu(kind, item);
    };
    item.addEventListener('mouseenter', open);
    item.onclick = open;
    item.onfocus = () => this.showThemeSubmenu(kind, item);
    item.onkeydown = itemEvent => {
      if (itemEvent.key === 'Enter' || itemEvent.key === ' ' || itemEvent.key === 'ArrowRight') {
        itemEvent.preventDefault();
        open(itemEvent);
        this.themeSubmenuEl?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
      }
      if (itemEvent.key === 'ArrowDown') {
        itemEvent.preventDefault();
        (item.nextElementSibling as HTMLElement | null)?.focus();
      }
      if (itemEvent.key === 'ArrowUp') {
        itemEvent.preventDefault();
        (item.previousElementSibling as HTMLElement | null)?.focus();
      }
      if (itemEvent.key === 'Escape') this.closeThemeMenus();
    };
  }

  private showThemeSubmenu(kind: WeChatThemeKind, trigger: HTMLElement): void {
    this.cancelThemeMenuHide();
    this.closeThemeSubmenu();
    trigger.addClass('is-active');

    const submenu = createDiv({ cls: 'wesight-wechat-theme-submenu' });
    submenu.setAttribute('role', 'menu');
    submenu.setAttribute('aria-label', kind === 'template' ? '模板' : '主题 Skill');
    const currentThemeId = this.currentThemeId();
    const defaultThemeId = this.defaultThemeId();
    for (const theme of listWeChatThemes(kind)) {
      const item = submenu.createDiv({
        cls: 'wesight-wechat-theme-menu-item wesight-wechat-theme-option',
        attr: { role: 'menuitem', tabindex: '0' },
      });
      const isDefault = theme.id === defaultThemeId;
      item.toggleClass('is-selected', theme.id === currentThemeId);
      const swatch = item.createSpan({ cls: 'wesight-wechat-theme-swatch' });
      swatch.style.backgroundColor = theme.color;
      item.createSpan({ cls: 'wesight-wechat-theme-option-label', text: theme.label });
      if (isDefault) {
        item.createSpan({ cls: 'wesight-wechat-theme-default-badge', text: '默认' });
      }
      const pinBtn = item.createEl('button', {
        cls: 'wesight-wechat-theme-pin',
        attr: {
          type: 'button',
          'aria-label': isDefault ? `${theme.label}（当前默认主题）` : `将${theme.label}设为默认主题`,
          title: isDefault ? '当前默认主题' : '设为默认主题',
        },
      });
      pinBtn.toggleClass('is-default', isDefault);
      setIcon(pinBtn, 'star');
      pinBtn.onclick = pinEvent => {
        pinEvent.stopPropagation();
        void this.setDefaultTheme(theme.id);
      };
      if (theme.id === currentThemeId) {
        const check = item.createSpan({ cls: 'wesight-wechat-theme-option-check' });
        setIcon(check, 'check');
      }
      const select = (selectEvent: Event): void => {
        selectEvent.stopPropagation();
        void this.selectTheme(theme.id);
      };
      item.onclick = select;
      item.onkeydown = itemEvent => {
        if (itemEvent.key === 'Enter' || itemEvent.key === ' ') select(itemEvent);
        if (itemEvent.key === 'ArrowDown') {
          itemEvent.preventDefault();
          (item.nextElementSibling as HTMLElement | null)?.focus();
        }
        if (itemEvent.key === 'ArrowUp') {
          itemEvent.preventDefault();
          (item.previousElementSibling as HTMLElement | null)?.focus();
        }
        if (itemEvent.key === 'ArrowLeft') {
          itemEvent.preventDefault();
          trigger.focus();
        }
        if (itemEvent.key === 'Escape') this.closeThemeMenus();
      };
    }
    submenu.addEventListener('mouseenter', () => this.cancelThemeMenuHide());
    submenu.addEventListener('mouseleave', () => this.scheduleThemeMenuHide());
    document.body.appendChild(submenu);
    this.themeSubmenuEl = submenu;
    this.positionThemeMenu(submenu, trigger.getBoundingClientRect(), 'side');
  }

  private closeThemeSubmenu(): void {
    this.themeSubmenuEl?.remove();
    this.themeSubmenuEl = null;
    for (const item of Array.from(this.themeMenuEl?.querySelectorAll('.is-active') ?? [])) {
      item.removeClass('is-active');
    }
  }

  private positionThemeMenu(
    menu: HTMLElement,
    trigger: DOMRect,
    placement: 'below' | 'side',
  ): void {
    const bounds = menu.getBoundingClientRect();
    let left = placement === 'below' ? trigger.left : trigger.right + 4;
    let top = placement === 'below' ? trigger.bottom + 4 : trigger.top - 4;
    if (left + bounds.width > window.innerWidth - 8) {
      left = placement === 'below'
        ? Math.max(8, window.innerWidth - bounds.width - 8)
        : trigger.left - bounds.width - 4;
    }
    if (top + bounds.height > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - bounds.height - 8);
    }
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
  }

  private scheduleThemeMenuHide(): void {
    this.cancelThemeMenuHide();
    this.themeMenuHideTimer = window.setTimeout(() => this.closeThemeMenus(), 220);
  }

  private cancelThemeMenuHide(): void {
    if (this.themeMenuHideTimer !== null) window.clearTimeout(this.themeMenuHideTimer);
    this.themeMenuHideTimer = null;
  }

  private closeThemeMenus(): void {
    this.cancelThemeMenuHide();
    this.closeThemeSubmenu();
    this.themeMenuEl?.remove();
    this.themeMenuEl = null;
    this.contentEl.querySelector('.wesight-wechat-theme-trigger')?.setAttribute('aria-expanded', 'false');
  }

  private showPublishingMenu(event: MouseEvent): void {
    const menu = new Menu();
    if (this.draft) {
      const hasUnacknowledgedBlockingWarnings = Boolean(
        this.snapshot?.warnings.some((warning) => warning.blocking)
        && !this.acknowledgedWarnings,
      );
      menu.addItem((item) => item
        .setTitle('另存为新草稿')
        .setIcon('copy-plus')
        .setDisabled(Boolean(this.operation) || hasUnacknowledgedBlockingWarnings)
        .onClick(() => void this.publish(true)));
    }
    menu.addItem((item) => item
      .setTitle('打开公众号后台')
      .setIcon('external-link')
      .onClick(() => window.open('https://mp.weixin.qq.com/', '_blank', 'noopener,noreferrer')));
    menu.showAtMouseEvent(event);
  }

  private renderPreviewSummary(parent: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    const summary = parent.createDiv({ cls: 'wesight-wechat-preview-summary' });
    const connection = summary.createDiv({ cls: 'wesight-wechat-preview-connection' });
    connection.createSpan({ cls: 'wesight-wechat-connected-dot' });
    connection.createSpan({ text: `已连接 · ${this.file?.basename ?? snapshot.title}` });

    const refresh = summary.createEl('button', {
      cls: 'clickable-icon wesight-wechat-preview-refresh',
      attr: { type: 'button' },
    });
    this.renderPreviewRefreshControl(refresh);
    refresh.onclick = () => void this.refreshPreview();

    const mobile = this.currentPreviewDevice() === 'mobile';
    const deviceToggle = summary.createEl('button', {
      cls: 'clickable-icon wesight-wechat-preview-device-toggle',
      attr: {
        type: 'button',
        'aria-label': mobile ? '切换到电脑端预览' : '切换到手机端预览',
        'aria-pressed': String(mobile),
      },
    });
    if (mobile) deviceToggle.addClass('is-active');
    setIcon(deviceToggle, mobile ? 'monitor' : 'smartphone');
    deviceToggle.onclick = () => this.setPreviewDevice(mobile ? 'desktop' : 'mobile');

    if (mobile) {
      const current = this.currentPhoneModel();
      const select = summary.createEl('select', {
        cls: 'dropdown wesight-wechat-preview-phone-select',
        attr: { 'aria-label': '选择手机机型' },
      });
      for (const model of WECHAT_PHONE_MODELS) {
        const option = select.createEl('option', {
          value: model.id,
          text: `${model.label} · ${model.width}×${model.height}`,
        });
        if (model.alsoFits) option.title = `同尺寸：${model.alsoFits}`;
      }
      select.value = current.id;
      select.title = current.alsoFits ? `同尺寸：${current.alsoFits}` : current.label;
      select.onchange = () => this.setPhoneModel(select.value);
    }

    const typographyTips = auditWeChatTypography(snapshot.markdown);
    const totalIssues = snapshot.warnings.length + typographyTips.length;
    const checkLabel = snapshot.warnings.length
      ? `检查 ${totalIssues} 项`
      : typographyTips.length
        ? `排版建议 ${typographyTips.length} 项`
        : '发布检查通过';
    const check = summary.createEl('button', {
      cls: 'wesight-wechat-preview-check',
      attr: {
        type: 'button',
        title: '点击运行发布与排版规范检查，并以消息堆叠形式推送提示',
      },
      text: checkLabel,
    });
    const icon = check.createSpan();
    setIcon(
      icon,
      snapshot.warnings.length
        ? 'chevron-right'
        : typographyTips.length
          ? 'sparkles'
          : 'circle-check',
    );
    check.onclick = () => {
      this.pushPublishCheckNotifications(snapshot, typographyTips);
      if (snapshot.warnings.length) {
        this.activeTab = 'settings';
        this.render();
      }
    };
  }

  private checkNoticeTimers: number[] = [];

  private clearCheckNoticeTimers(): void {
    for (const timer of this.checkNoticeTimers) {
      window.clearTimeout(timer);
    }
    this.checkNoticeTimers = [];
  }

  private pushPublishCheckNotifications(
    snapshot: WeChatPreviewSnapshot,
    typographyTips: readonly TypographyAuditTip[],
  ): void {
    this.clearCheckNoticeTimers();
    const messages: Array<{ text: string; duration: number }> = [];
    if (!snapshot.warnings.length && !typographyTips.length) {
      messages.push({
        text: '发布检查通过：结构层级、标题字数、加粗纪律与中英间距均符合规范。',
        duration: 4500,
      });
    } else {
      for (const warning of snapshot.warnings) {
        messages.push({
          text: `发布待确认 · ${warning.message}`,
          duration: 8000,
        });
      }
      for (const tip of typographyTips) {
        messages.push({
          text: `排版建议 · ${tip.title}：${tip.message}`,
          duration: 7500,
        });
      }
    }

    messages.forEach((item, index) => {
      if (index === 0) {
        new Notice(item.text, item.duration);
        return;
      }
      const timer = window.setTimeout(() => {
        new Notice(item.text, item.duration);
      }, index * 140);
      this.checkNoticeTimers.push(timer);
    });
  }

  private currentPreviewDevice(): WeChatPreviewDevice {
    if (this.previewDevice === null) {
      const stored: unknown = this.app.loadLocalStorage(WECHAT_PREVIEW_DEVICE_STORAGE_KEY);
      this.previewDevice = stored === 'mobile' ? 'mobile' : 'desktop';
    }
    return this.previewDevice;
  }

  private setPreviewDevice(device: WeChatPreviewDevice): void {
    if (this.currentPreviewDevice() === device) return;
    this.previewDevice = device;
    this.app.saveLocalStorage(WECHAT_PREVIEW_DEVICE_STORAGE_KEY, device);
    this.rerenderPreviewKeepingScroll();
  }

  private currentPhoneModel(): WeChatPhoneModel {
    if (this.phoneModelId === null) {
      this.phoneModelId = getWeChatPhoneModel(this.app.loadLocalStorage(WECHAT_PREVIEW_PHONE_STORAGE_KEY)).id;
    }
    return getWeChatPhoneModel(this.phoneModelId);
  }

  private setPhoneModel(id: string): void {
    const model = getWeChatPhoneModel(id);
    if (model.id === this.phoneModelId) return;
    this.phoneModelId = model.id;
    this.app.saveLocalStorage(WECHAT_PREVIEW_PHONE_STORAGE_KEY, model.id);
    this.rerenderPreviewKeepingScroll();
  }

  /** 切换电脑/手机或机型时整页重画，滚动位置交给 restorePreviewScroll 恢复。 */
  private rerenderPreviewKeepingScroll(): void {
    this.pendingPreviewScrollRestore = { top: this.currentPreviewScrollTop(), followBottom: false };
    this.render();
  }

  /** 找到正在编辑当前文章的 Markdown 编辑器，和预览联动滚动。阅读模式下没有编辑器滚动容器，不联动。 */
  private bindEditorScrollSync(): void {
    const path = this.file?.path;
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    const view = active?.file?.path === path
      ? active
      : this.app.workspace.getLeavesOfType('markdown')
        .map(leaf => leaf.view)
        .find((v): v is MarkdownView => v instanceof MarkdownView && v.file?.path === path);
    const cm: unknown = view && view.getMode() === 'source'
      ? (view.editor as unknown as { cm?: unknown }).cm
      : null;
    this.scrollSync.attachEditor(isEditorScrollView(cm) ? cm : null);
  }

  /** 正文所在的滚动容器：电脑端是整个预览区，手机端是手机屏幕里的内容区。 */
  private previewViewport(): HTMLElement | null {
    return this.contentEl.querySelector<HTMLElement>(WECHAT_PREVIEW_VIEWPORT_SELECTOR);
  }

  private disconnectPhoneFit(): void {
    this.phoneFitObserver?.disconnect();
    this.phoneFitObserver = null;
  }

  /**
   * 预览外框，返回正文的滚动容器。电脑端直接用预览区滚动；手机端按所选机型的真实逻辑分辨率
   * 画一台 iPhone，里面模拟微信内置浏览器打开文章的样子（标题、作者、公众号名，正文左右 16px 留白），
   * 整机放不下时按比例缩小。
   */
  private renderPreviewDevice(canvasWrap: HTMLElement, snapshot: WeChatPreviewSnapshot): HTMLElement {
    this.disconnectPhoneFit();
    if (this.currentPreviewDevice() !== 'mobile') {
      canvasWrap.addClass('wesight-wechat-preview-viewport');
      return canvasWrap;
    }
    canvasWrap.addClass('is-mobile');
    const model = this.currentPhoneModel();
    const { device, scroller } = renderWeChatPhoneFrame(canvasWrap, model);
    scroller.addClass('wesight-wechat-preview-viewport');

    const meta = scroller.createDiv({ cls: 'wesight-wechat-mobile-meta' });
    meta.createEl('h1', { cls: 'wesight-wechat-mobile-title' });
    const line = meta.createDiv({ cls: 'wesight-wechat-mobile-byline' });
    line.createSpan({ cls: 'wesight-wechat-mobile-author' });
    line.createSpan({ cls: 'wesight-wechat-mobile-account' });
    line.createSpan({ cls: 'wesight-wechat-mobile-date' });
    this.fillMobileArticleMeta(scroller, snapshot);

    const fit = (): void => fitWeChatPhoneFrame(canvasWrap, device, model);
    fit();
    this.phoneFitObserver = new ResizeObserver(fit);
    this.phoneFitObserver.observe(canvasWrap);
    return scroller;
  }

  private updateMobileArticleMeta(snapshot: WeChatPreviewSnapshot): void {
    const meta = this.contentEl.querySelector<HTMLElement>('.wesight-wechat-mobile-meta');
    if (meta) this.fillMobileArticleMeta(meta, snapshot);
  }

  private fillMobileArticleMeta(device: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    const title = this.titleValue.trim() || snapshot.title || this.file?.basename || '未命名文章';
    const author = this.authorValue.trim() || snapshot.author || '';
    const account = this.connection?.displayName || '公众号';
    const now = new Date();
    const date = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;
    const set = (selector: string, text: string): void => {
      const el = device.querySelector<HTMLElement>(selector);
      if (!el) return;
      el.textContent = text;
      el.toggleClass('is-empty', !text);
    };
    set('.wesight-wechat-mobile-title', title);
    set('.wesight-wechat-mobile-author', author);
    set('.wesight-wechat-mobile-account', account);
    set('.wesight-wechat-mobile-date', date);
  }

  private renderPublishingSettings(parent: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    const settings = parent.createDiv({ cls: 'wesight-wechat-publishing-settings' });
    const articleSection = settings.createDiv({ cls: 'wesight-wechat-settings-section' });
    articleSection.createEl('h2', { text: '文章信息' });
    this.renderMetadataFields(articleSection);

    const coverSection = settings.createDiv({ cls: 'wesight-wechat-settings-section' });
    coverSection.createEl('h2', { text: '文章封面' });
    this.renderCover(coverSection, snapshot);

    const checkSection = settings.createDiv({ cls: 'wesight-wechat-settings-section' });
    this.renderWarnings(checkSection, snapshot);
    checkSection.createEl('p', {
      cls: 'wesight-wechat-settings-hint',
      text: '修改后可切回预览查看最终排版',
    });
  }

  private renderMetadataFields(parent: HTMLElement): void {
    const fields = parent.createDiv({ cls: 'wesight-wechat-metadata-fields' });
    const title = fields.createEl('label', { cls: 'is-wide' });
    const titleLabelRow = title.createDiv({ cls: 'wesight-wechat-metadata-label-row' });
    titleLabelRow.createSpan({ text: '标题' });
    const generateTitleBtn = titleLabelRow.createEl('button', {
      cls: 'clickable-icon wesight-wechat-ai-generate-btn',
      attr: { type: 'button', 'aria-label': 'AI 生成爆款标题' },
    });
    setIcon(generateTitleBtn, 'sparkles');
    generateTitleBtn.disabled = Boolean(this.operation) || !this.snapshot;
    generateTitleBtn.onclick = async () => {
      if (!this.snapshot) return;
      const selected = await promptForWeChatTitles(this.app, {
        runtimeManager: this.options.runtimeManager,
        getSettings: this.options.getSettings,
        snapshot: this.preparedSnapshot(),
        auth: this.options.auth,
      });
      if (selected !== null) {
        this.titleValue = selected;
        this.render();
      }
    };
    const titleInput = title.createEl('input', { type: 'text' });
    titleInput.value = this.titleValue;
    titleInput.maxLength = 128;
    titleInput.oninput = () => {
      this.titleValue = titleInput.value;
      this.scheduleSaveMetadata();
    };
    titleInput.onblur = () => {
      this.flushSaveMetadata();
      this.render();
    };
    const author = fields.createEl('label', { cls: 'is-wide' });
    author.createSpan({ text: '作者' });
    const authorInput = author.createEl('input', { type: 'text' });
    authorInput.value = this.authorValue;
    authorInput.maxLength = 64;
    authorInput.oninput = () => {
      this.authorValue = authorInput.value;
      this.scheduleSaveMetadata();
    };
    authorInput.onblur = () => {
      this.flushSaveMetadata();
      this.render();
    };
    const digest = fields.createEl('label', { cls: 'is-wide' });
    const digestLabelRow = digest.createDiv({ cls: 'wesight-wechat-metadata-label-row' });
    digestLabelRow.createSpan({ text: '摘要' });
    const generateDigestBtn = digestLabelRow.createEl('button', {
      cls: 'clickable-icon wesight-wechat-ai-generate-btn',
      attr: { type: 'button', 'aria-label': 'AI 生成摘要' },
    });
    setIcon(generateDigestBtn, 'sparkles');
    generateDigestBtn.disabled = Boolean(this.operation) || !this.snapshot;
    generateDigestBtn.onclick = () => void this.generateDigest();
    const digestInput = digest.createEl('textarea');
    digestInput.value = this.digestValue;
    digestInput.maxLength = 600;
    digestInput.rows = 2;
    digestInput.oninput = () => {
      this.digestValue = digestInput.value;
      this.scheduleSaveMetadata();
    };
    digestInput.onblur = () => {
      this.flushSaveMetadata();
      this.render();
    };
  }

  private async generateDigest(): Promise<void> {
    if (!this.snapshot || this.operation) return;
    const runDir = path.join(tmpDir(process.env), 'wechat-digest-runs', createId('run'));
    ensureDir(runDir);
    this.operation = '正在生成摘要…';
    this.error = null;
    this.render();
    let controller: AbortController | null = null;
    try {
      const settings = this.options.getSettings();
      const agentId = settings.defaultAgentId;
      let outputText = '';
      let runtimeError: string | null = null;
      controller = new AbortController();

      await this.options.runtimeManager.runTurn({
       conversationId: createId('wechat-digest'),
       agentId,
        prompt: this.buildDigestGenerationPrompt(this.preparedSnapshot()),
       cwd: runDir,
        configSource: settings.configSources[agentId],
        providerProfileId: settings.providerProfileByAgent[agentId] || undefined,
        model: settings.localModelByAgent[agentId] || undefined,
        planMode: false,
        textOnly: true,
        signal: controller.signal,
      }, event => {
        if (event.type === 'text') {
          outputText = mergeRuntimeText(outputText, event.content);
        } else if (event.type === 'error') {
          runtimeError = [event.message, event.detail].filter(Boolean).join('：');
        }
      });

      if (controller.signal.aborted) return;
      if (runtimeError) throw new Error(runtimeError);
      const digest = this.extractGeneratedDigest(outputText);
      if (!digest) throw new Error('模型没有返回可用摘要。');
      this.digestValue = digest.slice(0, 600);
      new Notice('摘要已生成。');
    } catch (error) {
      if (controller && controller.signal.aborted) return;
      new Notice(error instanceof Error ? error.message : '摘要生成失败');
    } finally {
     safeRemoveDir(runDir);
     this.operation = null;
     if (this.contentEl.isConnected) this.render();
   }
 }

  private buildDigestGenerationPrompt(snapshot: WeChatPreviewSnapshot): string {
    const title = snapshot.title.trim();
    let article = snapshot.markdown.trim();
    const truncated = article.length > 6000;
    if (truncated) {
      article = article.slice(0, 6000);
    }
    const sections: string[] = [
      '你是微信公众号编辑助手。请根据下面文章内容，撰写一段简洁的公众号摘要，用于文章卡片/转发预览。',
      '要求：',
      '- 控制在 120 字以内，语言自然、有吸引力。',
      '- 不要输出标题、不要解释、不要代码围栏。',
      '- 只输出摘要正文。',
    ];
    if (title) {
      sections.push(`当前标题：${title}`);
    }
    sections.push('===== 文章内容 START =====');
    sections.push(article);
    if (truncated) {
      sections.push('（后文已省略）');
    }
    sections.push('===== 文章内容 END =====');
    return sections.join('\n');
  }

  private extractGeneratedDigest(output: string): string | null {
    const cleaned = output
      .replace(/```(?:\w+)?\s*([\s\S]*?)\s*```/g, '$1')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    return cleaned || null;
  }

  private renderCover(parent: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    const row = parent.createDiv({ cls: 'wesight-wechat-cover-row' });
    const preview = row.createDiv({ cls: 'wesight-wechat-cover-preview' });
    const source = this.coverPreviewSource(snapshot);
    if (source) {
      preview.createEl('img', { attr: { src: source, alt: '公众号封面预览' } });
    } else {
      const icon = preview.createSpan();
      setIcon(icon, 'image');
    }
    const copy = row.createDiv();
    copy.createEl('strong', { text: this.coverDescription(snapshot) });
    copy.createSpan({ text: '推荐尺寸 2.35:1' });
    const choose = row.createEl('button', { text: '更换封面' });
    choose.onclick = () => this.chooseTemporaryCover();

    const generateCover = row.createEl('button', {
      cls: 'clickable-icon wesight-wechat-cover-generate-btn',
      attr: { type: 'button', 'aria-label': 'AI 生成封面' },
    });
    setIcon(generateCover, 'sparkles');
    generateCover.disabled = Boolean(this.operation) || !this.snapshot;
    generateCover.onclick = async () => {
      if (!this.snapshot) return;
      const asset = await promptForWeChatCover(this.app, {
        runtimeManager: this.options.runtimeManager,
        getSettings: this.options.getSettings,
        snapshot: this.preparedSnapshot(),
      });
      if (asset) {
        await this.saveCover(asset);
      }
    };
  }

  private renderWarnings(parent: HTMLElement, snapshot: WeChatPreviewSnapshot): void {
    const typographyTips = auditWeChatTypography(snapshot.markdown);
    const box = parent.createDiv({ cls: 'wesight-wechat-preview-warnings' });
    const heading = box.createDiv({ cls: 'wesight-wechat-warnings-heading' });
    heading.createEl('h2', { text: '发布检查' });
    if (snapshot.warnings.length) {
      heading.createSpan({ text: `${snapshot.warnings.length} 项待确认` });
    }
    if (typographyTips.length) {
      heading.createSpan({
        cls: 'is-tip',
        text: `${typographyTips.length} 条排版建议`,
      });
    }
    const pushBtn = heading.createEl('button', {
      cls: 'wesight-wechat-warnings-push',
      attr: { type: 'button' },
      text: '推送提示',
    });
    pushBtn.onclick = () => this.pushPublishCheckNotifications(snapshot, typographyTips);

    if (!snapshot.warnings.length && !typographyTips.length) {
      const success = box.createDiv({ cls: 'wesight-wechat-warning-item is-success' });
      const icon = success.createSpan();
      setIcon(icon, 'circle-check');
      success.createSpan({ text: '当前内容已通过发布与排版规范检查' });
      return;
    }

    const list = box.createDiv({ cls: 'wesight-wechat-warning-list' });
    for (const warning of snapshot.warnings) {
      const item = list.createDiv({ cls: 'wesight-wechat-warning-item' });
      const icon = item.createSpan();
      setIcon(icon, 'triangle-alert');
      item.createSpan({ text: warning.message });
    }
    for (const tip of typographyTips) {
      const item = list.createDiv({ cls: 'wesight-wechat-warning-item is-tip' });
      const icon = item.createSpan();
      setIcon(icon, 'sparkles');
      item.createSpan({ text: `${tip.title}：${tip.message}` });
    }

    if (snapshot.warnings.length) {
      const acknowledgment = box.createEl('label');
      const checkbox = acknowledgment.createEl('input', { type: 'checkbox' });
      checkbox.checked = this.acknowledgedWarnings;
      checkbox.onchange = () => {
        this.acknowledgedWarnings = checkbox.checked;
        this.render();
      };
      acknowledgment.createSpan({ text: '我已检查预览，继续同步当前可发布内容' });
    }
  }

  private renderBanner(parent: HTMLElement, iconName: string, text: string): void {
    const banner = parent.createDiv({ cls: 'wesight-wechat-preview-banner' });
    const icon = banner.createSpan();
    setIcon(icon, iconName);
    banner.createSpan({ text });
  }

  private renderStatus(parent: HTMLElement, iconName: string, text: string): void {
    const status = parent.createDiv({ cls: 'wesight-wechat-preview-status' });
    const icon = status.createSpan();
    setIcon(icon, iconName);
    status.createSpan({ text });
  }

  private renderEmpty(parent: HTMLElement, text: string): void {
    parent.createDiv({ cls: 'wesight-wechat-preview-empty', text });
  }

  private sessionThemeId: WeChatThemeId | null = null;

  public syncDefaultThemeFromSettings(): void {
    this.sessionThemeId = null;
    if (this.snapshot) {
      this.loadCachedThemeDocument(this.snapshot);
    }
    this.render();
  }

  private defaultThemeId(): WeChatThemeId {
    const settings = this.options.getSettings();
    return settings.wechatDefaultThemeId || settings.wechatThemeId;
  }

  private currentThemeId(): WeChatThemeId {
    return this.pendingThemeId ?? this.sessionThemeId ?? this.defaultThemeId();
  }

  private currentTemplateTheme(): LoadedTemplateTheme | null {
    return this.options.templateThemeService
      .getLoadedTemplateThemes()
      .find(theme => theme.manifest.id === this.currentThemeId()) ?? null;
  }

  private currentThemeLabel(): string {
    const theme = getWeChatTheme(this.currentThemeId());
    if (theme.kind !== 'custom') return theme.label;
    return this.pendingCustomTheme?.name.trim()
      || this.options.getSettings().wechatCustomThemeName.trim()
      || theme.label;
  }

  private loadCachedThemeDocument(snapshot: WeChatPreviewSnapshot): void {
    const themeId = this.currentThemeId();
    this.themeDocument = getWeChatTheme(themeId).kind === 'template'
      ? createTemplateThemeDocument(snapshot, themeId)
      : this.options.themeService.getCached(snapshot, themeId);
  }

  private validThemeDocument(snapshot: WeChatPreviewSnapshot): WeChatThemeDocument | null {
    const themeId = this.currentThemeId();
    if (getWeChatTheme(themeId).kind === 'template') {
      return createTemplateThemeDocument(snapshot, themeId);
    }
    return this.themeDocument?.themeId === themeId
      && this.themeDocument.sourceHash === snapshot.themeSourceHash
      ? this.themeDocument
      : null;
  }

  private themeNeedsGeneration(snapshot: WeChatPreviewSnapshot): boolean {
    return getWeChatTheme(this.currentThemeId()).kind !== 'template'
      && !this.validThemeDocument(snapshot);
  }

  private applySnapshotMetadata(
    snapshot: WeChatPreviewSnapshot,
    previous: WeChatPreviewSnapshot | null,
  ): void {
    if (previous && previous.sourcePath === snapshot.sourcePath) {
      if (snapshot.title !== previous.title) this.titleValue = snapshot.title;
      if (snapshot.author !== previous.author) this.authorValue = snapshot.author;
      if (snapshot.digest !== previous.digest) this.digestValue = snapshot.digest;
    } else {
      this.titleValue = snapshot.title;
      this.authorValue = snapshot.author;
      this.digestValue = snapshot.digest;
    }
  }

  private scheduleSaveMetadata(): void {
    if (this.metadataSaveTimer !== null) window.clearTimeout(this.metadataSaveTimer);
    this.metadataSaveTimer = window.setTimeout(() => {
      this.metadataSaveTimer = null;
      void this.savePublishingMetadata();
    }, 600);
  }

  private flushSaveMetadata(): void {
    void this.flushSaveMetadataNow();
  }

  private async flushSaveMetadataNow(): Promise<void> {
    if (this.metadataSaveTimer === null) return;
    window.clearTimeout(this.metadataSaveTimer);
    this.metadataSaveTimer = null;
    await this.savePublishingMetadata();
  }

  private async savePublishingMetadata(): Promise<void> {
    if (!this.file || !this.snapshot) return;
    const file = this.file;
    if (this.snapshot.sourcePath !== file.path) return;
    const title = this.titleValue.trim();
    const author = this.authorValue.trim();
    const digest = this.digestValue.trim();
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const currentTitle = typeof frontmatter?.title === 'string' ? frontmatter.title.trim() : '';
    const currentAuthor = typeof frontmatter?.author === 'string' ? frontmatter.author.trim() : '';
    const currentDigest = typeof frontmatter?.digest === 'string' ? frontmatter.digest.trim() : '';
    if (
      title === currentTitle
      && author === currentAuthor
      && digest === currentDigest
    ) return;
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      if (title) fm.title = title;
      else delete fm.title;
      if (author) fm.author = author;
      else delete fm.author;
      if (digest) fm.digest = digest;
      else delete fm.digest;
    });
  }

  private warmUpCodexRuntime(): void {
    const settings = this.options.getSettings();
    if (settings.defaultAgentId !== 'codex') return;
    if (settings.configSources.codex !== 'localCli') return;
    void this.options.runtimeManager.refreshCodexStatus().catch(() => undefined);
  }

  private async refreshPreview(): Promise<void> {
    const blocked = Boolean(this.operation) || Boolean(this.themeGenerationController);
    if (this.previewRefreshing || blocked) return;

    this.previewRefreshing = true;
    this.updatePreviewRefreshControl();
    try {
      const sourceFile = this.resolvePreviewSourceFile();
      if (!sourceFile) throw new Error('请先在左侧打开一篇 Markdown 笔记');
      this.lastActiveMarkdownFile = sourceFile;
      if (
        this.file?.path !== sourceFile.path
        || this.snapshot?.sourcePath !== sourceFile.path
      ) {
        await this.setFile(sourceFile);
      } else {
        await this.refreshContent(false);
      }
      if (
        this.file?.path !== sourceFile.path
        || this.snapshot?.sourcePath !== sourceFile.path
      ) throw new Error('左侧文件已发生变化，请再次刷新');
      if (this.error) throw new Error(this.error);
      new Notice('预览已刷新。');
    } catch (error) {
      const message = error instanceof Error ? error.message : '刷新失败';
      new Notice(`刷新失败：${message}`);
    } finally {
      this.previewRefreshing = false;
      this.updatePreviewRefreshControl();
    }
  }

  private renderPreviewRefreshControl(button: HTMLButtonElement): void {
    const state = resolveWeChatPreviewRefreshControlState(
      this.previewRefreshing,
      Boolean(this.operation) || Boolean(this.themeGenerationController),
    );
    button.empty();
    const icon = button.createSpan();
    setIcon(icon, state.icon);
    button.disabled = state.disabled;
    button.toggleClass('is-loading', state.loading);
    button.setAttribute('aria-label', state.label);
    button.setAttribute('aria-busy', String(state.loading));
    button.setAttribute('title', state.label);
  }

  private updatePreviewRefreshControl(): void {
    const button = this.contentEl.querySelector<HTMLButtonElement>(
      '.wesight-wechat-preview-refresh',
    );
    if (button) this.renderPreviewRefreshControl(button);
  }

  private async selectTheme(themeId: WeChatThemeId): Promise<void> {
    this.closeThemeMenus();
    if (!this.snapshot) return;
    if (getWeChatTheme(themeId).kind === 'skill') {
      await this.generateTheme(themeId, false);
      return;
    }
    this.pendingThemeId = null;
    this.pendingCustomTheme = null;
    this.sessionThemeId = themeId;
    this.themeDocument = createTemplateThemeDocument(this.preparedSnapshot(), themeId);
    this.render();
  }

  private async setDefaultTheme(themeId: WeChatThemeId): Promise<void> {
    this.closeThemeMenus();
    const settings = this.options.getSettings();
    const theme = getWeChatTheme(themeId);
    settings.wechatDefaultThemeId = themeId;
    settings.wechatThemeId = themeId;
    this.sessionThemeId = null;
    await this.options.saveSettings();
    if (this.snapshot) {
      if (theme.kind === 'skill') {
        await this.generateTheme(themeId, false);
      } else {
        this.pendingThemeId = null;
        this.pendingCustomTheme = null;
        this.themeDocument = createTemplateThemeDocument(this.preparedSnapshot(), themeId);
        this.render();
      }
    } else {
      this.render();
    }
    new Notice(`已将「${theme.label}」设为默认主题。`);
  }

  private customThemePreferences(): WeChatCustomThemePreferences {
    const settings = this.options.getSettings();
    return {
      name: settings.wechatCustomThemeName.trim(),
      description: settings.wechatCustomThemeDescription.trim(),
    };
  }

  private async configureCustomTheme(): Promise<void> {
    if (!this.snapshot || this.operation) return;
    const preferences = await promptForCustomWeChatTheme(this.app, this.customThemePreferences());
    if (!preferences) return;
    await this.generateTheme('ai-custom', true, preferences);
  }

  private async generateTheme(
    themeId: WeChatThemeId,
    force: boolean,
    customTheme?: WeChatCustomThemePreferences,
  ): Promise<void> {
    if (!this.snapshot || this.operation) return;
    const theme = getWeChatTheme(themeId);
    const themeLabel = customTheme?.name || theme.label;
    const snapshot = this.preparedSnapshot();
    const previousDocument = this.themeDocument;
    const settings = this.options.getSettings();
    const previousThemeId = settings.wechatThemeId;
    const previousCustomTheme = this.customThemePreferences();
    const generationId = ++this.themeGenerationId;
    const controller = new AbortController();
    let generated = false;
    const previousPreviewScrollTop = this.currentPreviewScrollTop();
    this.themeGenerationController = controller;
    this.pendingThemeId = themeId;
    this.pendingCustomTheme = customTheme ?? null;
    this.streamingThemeHtml = '';
    this.streamingPreviewAutoFollow.start();
    this.themeGenerationError = null;
    this.activeTab = 'preview';
    this.operation = `正在读取 ${themeLabel} 主题组件…`;
    this.render();
    try {
      const document = await this.options.themeService.generate(snapshot, themeId, {
        force,
        customTheme,
        signal: controller.signal,
        onProgress: progress => {
          if (generationId !== this.themeGenerationId) return;
          this.operation = progress.label;
          this.updateThemeGenerationStatus(progress.label);
        },
        onPreview: html => {
          if (generationId === this.themeGenerationId) this.queueStreamingThemePreview(html);
        },
      });
      if (generationId !== this.themeGenerationId || controller.signal.aborted) return;
      this.sessionThemeId = themeId;
      settings.wechatThemeId = themeId;
      if (customTheme) {
        settings.wechatCustomThemeName = customTheme.name;
        settings.wechatCustomThemeDescription = customTheme.description;
      }
      this.themeDocument = document;
      await this.options.saveSettings();
      generated = true;
      new Notice(`${themeLabel} 主题已生成。`);
    } catch (error) {
      if (generationId !== this.themeGenerationId) return;
      settings.wechatThemeId = previousThemeId;
      settings.wechatCustomThemeName = previousCustomTheme.name;
      settings.wechatCustomThemeDescription = previousCustomTheme.description;
      this.themeDocument = previousDocument;
      const cancelled = controller.signal.aborted || error instanceof ThemeGenerationCancelledError;
      if (cancelled) {
        new Notice('已停止主题生成，已恢复上一次预览。');
      } else {
        const message = error instanceof Error ? error.message : `${themeLabel} 主题生成失败`;
        this.themeGenerationError = message;
        new Notice(message);
      }
    } finally {
      if (generationId === this.themeGenerationId) {
        this.pendingPreviewScrollRestore = generated
          ? this.captureStreamingPreviewScroll()
          : { top: previousPreviewScrollTop, followBottom: false };
        this.clearStreamingPreviewTimer();
        this.resetStreamingPreviewAutoFollow();
        this.themeGenerationController = null;
        this.pendingThemeId = null;
        this.pendingCustomTheme = null;
        this.streamingThemeHtml = null;
        this.streamingPreviewIframe = null;
        this.operation = null;
        this.render();
      }
    }
  }

  private invalidateThemeGeneration(): void {
    const controller = this.themeGenerationController;
    this.pendingPreviewScrollRestore = null;
    if (!controller && this.streamingPreviewTimer === null) {
      this.resetStreamingPreviewAutoFollow();
      return;
    }
    this.themeGenerationId += 1;
    controller?.abort();
    this.clearStreamingPreviewTimer();
    this.resetStreamingPreviewAutoFollow();
    this.themeGenerationController = null;
    this.pendingThemeId = null;
    this.pendingCustomTheme = null;
    this.streamingThemeHtml = null;
    this.streamingPreviewIframe = null;
    this.operation = null;
  }

  private queueStreamingThemePreview(html: string): void {
    this.streamingThemeHtml = html;
    if (this.streamingPreviewTimer !== null) return;
    const elapsed = Date.now() - this.lastStreamingPreviewAt;
    this.streamingPreviewTimer = window.setTimeout(() => {
      this.streamingPreviewTimer = null;
      this.lastStreamingPreviewAt = Date.now();
      if (this.snapshot && this.streamingPreviewIframe && this.streamingThemeHtml !== null) {
        renderStreamingWeChatThemePreview(
          this.preparedSnapshot(),
          this.streamingPreviewIframe,
          this.streamingThemeHtml,
          {
            onResize: () => {
              if (this.streamingPreviewScrollEl) {
                this.scheduleStreamingPreviewAutoScroll(this.streamingPreviewScrollEl);
              }
            },
            onUserScrollUp: () => this.pauseStreamingPreviewAutoFollow(),
            onUserWheel: deltaY => {
              if (this.streamingPreviewScrollEl) {
                this.forwardStreamingPreviewWheel(this.streamingPreviewScrollEl, deltaY);
              }
            },
          },
        );
      }
    }, Math.max(0, 100 - elapsed));
  }

  private clearStreamingPreviewTimer(): void {
    if (this.streamingPreviewTimer !== null) window.clearTimeout(this.streamingPreviewTimer);
    this.streamingPreviewTimer = null;
  }

  private bindStreamingPreviewAutoFollow(viewport: HTMLElement): void {
    this.streamingPreviewScrollEl = viewport;
    this.lastStreamingPreviewScrollTop = viewport.scrollTop;
    viewport.addEventListener('wheel', (event) => {
      if (
        event.deltaY < 0
        && viewport.scrollTop > 0
        && this.streamingPreviewAutoFollow.pause()
      ) {
        this.updateStreamingPreviewFollowButton();
      }
    }, { passive: true });
    viewport.addEventListener('touchstart', (event) => {
      this.streamingPreviewTouchY = event.touches[0]?.clientY ?? null;
    }, { passive: true });
    viewport.addEventListener('touchmove', (event) => {
      const currentY = event.touches[0]?.clientY;
      if (currentY === undefined || this.streamingPreviewTouchY === null) return;
      if (currentY - this.streamingPreviewTouchY > 6 && this.streamingPreviewAutoFollow.pause()) {
        this.updateStreamingPreviewFollowButton();
      }
      this.streamingPreviewTouchY = currentY;
    }, { passive: true });
    viewport.addEventListener('mousedown', (event) => {
      const bounds = viewport.getBoundingClientRect();
      this.streamingPreviewScrollbarDragging = event.clientX >= bounds.right - 18;
      if (!this.streamingPreviewScrollbarDragging) return;
      document.addEventListener('mouseup', () => {
        this.streamingPreviewScrollbarDragging = false;
      }, { once: true });
    });
    viewport.addEventListener('scroll', () => {
      const movedUp = viewport.scrollTop < this.lastStreamingPreviewScrollTop - 1;
      this.lastStreamingPreviewScrollTop = viewport.scrollTop;
      const userInitiated = this.streamingPreviewScrollbarDragging || movedUp;
      if (this.streamingPreviewAutoFollow.observeScroll(viewport, userInitiated)) {
        this.updateStreamingPreviewFollowButton();
      }
    }, { passive: true });
  }

  private pauseStreamingPreviewAutoFollow(): void {
    if (this.streamingPreviewAutoFollow.pause()) {
      this.updateStreamingPreviewFollowButton();
    }
  }

  private scheduleStreamingPreviewAutoScroll(viewport: HTMLElement): void {
    if (
      viewport !== this.streamingPreviewScrollEl
      || !viewport.isConnected
      || !this.streamingPreviewAutoFollow.isFollowing
    ) return;
    if (this.streamingPreviewScrollFrame !== null) return;
    this.streamingPreviewScrollFrame = window.requestAnimationFrame(() => {
      this.streamingPreviewScrollFrame = null;
      if (
        viewport !== this.streamingPreviewScrollEl
        || !viewport.isConnected
        || !this.streamingPreviewAutoFollow.isFollowing
      ) return;
      viewport.scrollTop = viewport.scrollHeight;
      this.lastStreamingPreviewScrollTop = viewport.scrollTop;
    });
  }

  private forwardStreamingPreviewWheel(viewport: HTMLElement, deltaY: number): void {
    if (viewport !== this.streamingPreviewScrollEl || !viewport.isConnected) return;
    viewport.scrollTop += deltaY;
    this.lastStreamingPreviewScrollTop = viewport.scrollTop;
  }

  private updateStreamingPreviewFollowButton(): void {
    this.contentEl.querySelector('.wesight-wechat-preview-follow')?.remove();
    if (!this.themeGenerationController || !this.streamingPreviewAutoFollow.isPaused) return;
    const button = this.contentEl.createEl('button', {
      cls: 'wesight-wechat-preview-follow',
      attr: { type: 'button', 'aria-label': '继续跟随最新生成内容' },
    });
    const icon = button.createSpan();
    setIcon(icon, 'arrow-down');
    button.createSpan({ text: '继续跟随' });
    button.onclick = () => {
      this.streamingPreviewAutoFollow.resume();
      this.updateStreamingPreviewFollowButton();
      if (this.streamingPreviewScrollEl) {
        this.scheduleStreamingPreviewAutoScroll(this.streamingPreviewScrollEl);
      }
    };
  }

  private resetStreamingPreviewAutoFollow(): void {
    this.streamingPreviewAutoFollow.stop();
    if (this.streamingPreviewScrollFrame !== null) {
      window.cancelAnimationFrame(this.streamingPreviewScrollFrame);
    }
    this.streamingPreviewScrollFrame = null;
    this.streamingPreviewScrollEl = null;
    this.streamingPreviewTouchY = null;
    this.streamingPreviewScrollbarDragging = false;
    this.lastStreamingPreviewScrollTop = 0;
    this.contentEl.querySelector('.wesight-wechat-preview-follow')?.remove();
  }

  private updateThemeGenerationStatus(label: string): void {
    const status = this.contentEl.querySelector('.wesight-wechat-publish-state > span:last-child');
    if (status) status.textContent = label;
  }

  private currentPreviewScrollTop(): number {
    return this.previewViewport()?.scrollTop ?? 0;
  }

  private captureStreamingPreviewScroll(): { top: number; followBottom: boolean } {
    return {
      top: this.streamingPreviewScrollEl?.scrollTop ?? 0,
      followBottom: this.streamingPreviewAutoFollow.isFollowing,
    };
  }

  private restorePreviewScroll(viewport: HTMLElement): void {
    const pending = this.pendingPreviewScrollRestore;
    if (!pending) return;
    window.requestAnimationFrame(() => {
      if (!viewport.isConnected || this.streamingThemeHtml !== null) return;
      viewport.scrollTop = pending.followBottom
        ? viewport.scrollHeight
        : Math.min(pending.top, Math.max(0, viewport.scrollHeight - viewport.clientHeight));
      if (this.pendingPreviewScrollRestore === pending) this.pendingPreviewScrollRestore = null;
    });
  }

  private preparedSnapshot(): WeChatPreviewSnapshot {
    if (!this.snapshot) throw new Error('公众号预览尚未生成');
    return withWeChatSnapshotMetadata(this.snapshot, {
      title: this.titleValue,
      author: this.authorValue,
      digest: this.digestValue,
    });
  }

  private async publish(asNew: boolean): Promise<void> {
    if (!this.file || !this.snapshot || !this.connection) return;
    const snapshot = this.preparedSnapshot();
    const themeDocument = this.validThemeDocument(snapshot);
    const theme = getWeChatTheme(this.currentThemeId());
    const templateTheme = this.currentTemplateTheme();
    if (theme.kind !== 'template' && !themeDocument) {
      new Notice(`请先重新生成 ${this.currentThemeLabel()} 主题预览。`);
      return;
    }
    if (!snapshot.title.trim()) {
      new Notice('请填写文章标题。');
      return;
    }
    const existing = !asNew && !this.duplicatePath && !this.staleDraft ? this.draft : null;
    let billing;
    try {
      billing = await this.options.auth.refreshBillingSummary(false);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '无法加载积分余额，请稍后重试');
      return;
    }
    if (billing.totalCreditsRemaining < billing.publishCost) {
      openBillingModal(this.app, this.options.auth, billing);
      return;
    }
    const confirmed = await confirmShareAction(this.app, {
      title: existing ? '更新公众号草稿？' : '发文章到公众号草稿箱？',
      message: existing
        ? '当前排版、正文图片和封面将覆盖已关联的公众号草稿。'
        : '当前笔记、正文图片和封面将作为公众号草稿发布。',
      confirmText: existing ? '确认更新' : '确认发文章',
    });
    if (!confirmed) return;
    const publishSignature = [
      existing?.id || 'new',
      snapshot.contentHash,
      themeDocument?.contentHash || '',
      snapshot.title,
    ].join(':');
    if (this.publishAttempt?.signature !== publishSignature) {
      this.publishAttempt = {
        signature: publishSignature,
        idempotencyKey: crypto.randomUUID(),
      };
    }
    const publishIdempotencyKey = this.publishAttempt.idempotencyKey;

    this.operation = '正在上传正文图片…';
    this.error = null;
    this.errorTitle = '同步草稿失败';
    this.render();
    const hidden = document.body.createDiv({ cls: 'wesight-wechat-publish-render-host' });
    try {
      const uploadedUrls = await this.uploadContentImages(snapshot);

      this.operation = `正在生成 ${this.currentThemeLabel()} 正文…`;
      this.render();
      const article = hidden.createDiv();
      await renderWeChatArticle(this.app, this, snapshot, article, {
        uploadedUrls,
        themeDocument,
        templateTheme,
      });
      await replaceFormulaSvgs(article, async (asset) => {
        this.operation = '正在上传公式图片…';
        this.render();
        const result = await this.options.api.uploadAsset('content', asset);
        if (!result.url) throw new Error('公式图片上传失败');
        return result.url;
      }, templateTheme);
      const content = serializeWeChatArticle(article);
      const thumbMediaId = await this.resolveCoverMediaId(snapshot);
      const payload: WeChatDraftPayload = {
        title: snapshot.title,
        ...(snapshot.author ? { author: snapshot.author } : {}),
        ...(snapshot.digest ? { digest: snapshot.digest } : {}),
        content,
        contentHash: themeDocument?.contentHash ?? snapshot.contentHash,
        thumbMediaId,
        ...(snapshot.contentSourceUrl ? { contentSourceUrl: snapshot.contentSourceUrl } : {}),
        ...(snapshot.needOpenComment === undefined
          ? {}
          : { needOpenComment: snapshot.needOpenComment }),
        ...(snapshot.onlyFansCanComment === undefined
          ? {}
          : { onlyFansCanComment: snapshot.onlyFansCanComment }),
      };

      this.operation = existing ? '正在更新公众号草稿…' : '正在创建公众号草稿…';
      this.render();
      const draft = existing
        ? await this.options.api.updateDraft(existing.id, payload, publishIdempotencyKey)
        : await this.options.api.createDraft(payload, publishIdempotencyKey);
      await this.writePublishState(draft);
      this.draft = draft;
      this.staleDraft = false;
      this.duplicatePath = null;
      this.publishAttempt = null;
      void this.options.auth.refreshBillingSummary().catch(() => undefined);
      new Notice(existing ? '公众号草稿已更新。' : '笔记已同步到公众号草稿箱。');
    } catch (error) {
      if (error instanceof CloudApiError && error.status === 402) {
        const latest = await this.options.auth.refreshBillingSummary(false).catch(() => null);
        if (latest) openBillingModal(this.app, this.options.auth, latest);
      }
      if (existing && isWeChatDraftGoneError(error)) {
        // 云端记录还在，但微信那边的草稿已删除、已发表或失效：切换为新建草稿，而不是停在错误页。
        this.staleDraft = true;
        this.draft = null;
        this.publishAttempt = null;
        new Notice('原公众号草稿已删除、已发表或失效。再点一次「发文章」会创建新草稿。');
        return;
      }
      this.error = error instanceof Error ? error.message : '公众号草稿同步失败';
      new Notice(this.error);
    } finally {
      hidden.remove();
      this.operation = null;
      this.render();
    }
  }

  private async resolveCoverMediaId(snapshot: WeChatPreviewSnapshot): Promise<string> {
    if (this.temporaryCover) {
      const result = await this.options.api.uploadAsset('cover', this.temporaryCover);
      if (result.mediaId) return result.mediaId;
    }
    if (snapshot.thumbMediaId) return snapshot.thumbMediaId;
    const selected = snapshot.coverAssetToken
      ? snapshot.assets.find((asset) => asset.token === snapshot.coverAssetToken)
      : snapshot.assets[0];
    if (selected) {
      this.operation = '正在上传文章封面…';
      this.render();
      const result = await this.options.api.uploadAsset('cover', selected);
      if (result.mediaId) return result.mediaId;
    }
    if (this.connection?.defaultCoverMediaId) return this.connection.defaultCoverMediaId;
    throw new Error('文章没有可用封面，请选择封面或在发布平台设置默认封面');
  }

  private async writePublishState(draft: WeChatDraftState): Promise<void> {
    if (!this.file) return;
    await this.app.fileManager.processFrontMatter(this.file, (frontmatter: Record<string, unknown>) => {
      writeWeChatDraftFrontmatter(frontmatter, {
        draftId: draft.id,
        contentHash: draft.contentHash,
        updatedAt: draft.updatedAt,
      });
    });
  }


  private async uploadContentImages(
    snapshot: WeChatPreviewSnapshot,
  ): Promise<Map<string, string>> {
    const uploadedUrls = new Map<string, string>();
    const contentAssets = snapshot.assets.filter((asset) => snapshot.markdown.includes(asset.token));
    for (let index = 0; index < contentAssets.length; index += 1) {
      const asset = contentAssets[index];
      this.operation = `正在上传正文图片 ${index + 1}/${contentAssets.length}…`;
      this.render();
      try {
        const result = await this.options.api.uploadAsset('content', asset);
        if (!result.url) throw new Error('上传后没有返回地址');
        uploadedUrls.set(asset.token, result.url);
      } catch (error) {
        const message = error instanceof Error ? error.message : '上传失败';
        throw new Error(
          `正文图片 ${index + 1}/${contentAssets.length}“${asset.fileName}”上传失败：${message}`,
        );
      }
    }
    return uploadedUrls;
  }

  private async copyToClipboard(): Promise<void> {
    if (!this.file || !this.snapshot || !this.connection) return;
    if (Platform.isMobile) {
      new Notice('移动端暂不支持复制公众号文章格式。');
      return;
    }
    const snapshot = this.preparedSnapshot();
    const themeDocument = this.validThemeDocument(snapshot);
    const theme = getWeChatTheme(this.currentThemeId());
    const templateTheme = this.currentTemplateTheme();
    if (theme.kind !== 'template' && !themeDocument) {
      new Notice(`请先重新生成 ${this.currentThemeLabel()} 主题预览。`);
      return;
    }
    if (!snapshot.title.trim()) {
      new Notice('请填写文章标题。');
      return;
    }

    this.operation = '正在准备复制…';
    this.error = null;
    this.errorTitle = '复制失败';
    this.render();
    const hidden = document.body.createDiv({ cls: 'wesight-wechat-publish-render-host' });
    try {
      const uploadedUrls = await this.uploadContentImages(snapshot);

       this.operation = `正在生成 ${this.currentThemeLabel()} 正文…`;
      this.render();
      const article = hidden.createDiv();
      await renderWeChatArticle(this.app, this, snapshot, article, {
        uploadedUrls,
        themeDocument,
        templateTheme,
      });
      await replaceFormulaSvgs(article, async (asset) => {
        this.operation = '正在上传公式图片…';
        this.render();
        const result = await this.options.api.uploadAsset('content', asset);
        if (!result.url) throw new Error('公式图片上传失败');
        return result.url;
      }, templateTheme);
      const content = serializeWeChatArticle(article);
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([content], { type: 'text/html' }),
      })]);
      new Notice('已复制公众号文章格式，请前往后台粘贴。');
    } catch (error) {
      this.error = error instanceof Error ? error.message : '复制公众号文章格式失败';
      new Notice(this.error);
    } finally {
      hidden.remove();
      this.operation = null;
      this.render();
    }
  }

  private findDuplicatePath(draftId: string): string | null {
    for (const candidate of this.app.vault.getMarkdownFiles()) {
      if (candidate.path === this.file?.path) continue;
      const value = recordValue(
        this.app.metadataCache.getFileCache(candidate)?.frontmatter,
        WECHAT_DRAFT_ID_FRONTMATTER_KEY,
      );
      if (value === draftId) return candidate.path;
    }
    return null;
  }

  private coverPreviewSource(snapshot: WeChatPreviewSnapshot): string | null {
    if (this.temporaryCover?.previewUrl) return this.temporaryCover.previewUrl;
    if (snapshot.coverAssetToken) {
      return snapshot.assets.find((asset) => asset.token === snapshot.coverAssetToken)?.previewUrl || null;
    }
    return snapshot.assets[0]?.previewUrl || null;
  }

  private coverDescription(snapshot: WeChatPreviewSnapshot): string {
    if (this.temporaryCover) return '本次临时选择的封面';
    if (snapshot.thumbMediaId) return '使用 Frontmatter 封面素材 ID';
    if (snapshot.coverAssetToken) return '使用 Frontmatter 指定封面';
    if (snapshot.assets.length) return '自动使用正文首图';
    if (this.connection?.defaultCoverMediaId) return '使用公众号默认封面';
    return '尚未选择封面';
  }

  private chooseTemporaryCover(): void {
    const input = createEl('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      void file.arrayBuffer().then((body) => {
        void this.saveCover({
          token: '',
          source: file.name,
          fileName: file.name,
          mimeType: file.type,
          contentHash: '',
          body,
          previewUrl: URL.createObjectURL(file),
        });
      });
    };
    input.click();
  }

  private async saveCover(asset: WeChatAssetDraft): Promise<void> {
    if (!this.file || !this.snapshot || this.operation) {
      if (asset.previewUrl.startsWith('blob:')) URL.revokeObjectURL(asset.previewUrl);
      return;
    }

    const articleFile = this.file;
    this.clearTemporaryCover();
    this.temporaryCover = asset;
    this.operation = '正在保存文章封面…';
    this.error = null;
    this.render();
    try {
      const persisted = await persistWeChatCover(this.app, articleFile, asset);
      if (this.file?.path === articleFile.path && this.snapshot?.sourcePath === articleFile.path) {
        this.snapshot = withWeChatSnapshotCover(this.snapshot, persisted.asset);
      }
      new Notice('文章封面已保存。');
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '文章封面保存失败');
    } finally {
      if (this.temporaryCover === asset) this.clearTemporaryCover();
      this.operation = null;
      if (this.contentEl.isConnected) this.render();
    }
  }

  private clearTemporaryCover(): void {
    if (this.temporaryCover?.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(this.temporaryCover.previewUrl);
    }
    this.temporaryCover = null;
  }
}
