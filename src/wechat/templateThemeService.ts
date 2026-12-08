import { createHash } from 'crypto';
import path from 'path';

import { vaultTemplateThemePacksDir } from '../paths';
import {
  type ParsedCssRule,
  parseTemplateThemeCss,
  scopeTemplateThemeCss,
  validateTemplateThemeCss,
} from './templateThemeCss';
import type {
  LoadedTemplateTheme,
  TemplateThemeAdapter,
  TemplateThemeFeatures,
  TemplateThemePackManifest,
} from './templateThemeTypes';
import type { WeChatThemeDefinition } from './themes';

// Built-in theme CSS is stored as .css.txt: Vitest replaces .css imports (including ?raw) with
// empty modules. The files are written to the vault under the manifest's cssFile names (*.css).
import cangheStyleCss from '../../assets/theme/canghe-demos/themes/canghe-style-tes.css.txt?raw';
import cangheVioletCss from '../../assets/theme/canghe-demos/themes/canghe-violet.css.txt?raw';
import cangheOrangeCss from '../../assets/theme/canghe-demos/themes/canghe-orange.css.txt?raw';
import cangheCyanCss from '../../assets/theme/canghe-demos/themes/canghe-cyan.css.txt?raw';
import cangheRedCss from '../../assets/theme/canghe-demos/themes/canghe-red.css.txt?raw';
import cangheBlueCss from '../../assets/theme/canghe-demos/themes/canghe-blue.css.txt?raw';
import cangheGeekBlackCss from '../../assets/theme/canghe-demos/themes/canghe-geek-black.css.txt?raw';
import canghePinkCss from '../../assets/theme/canghe-demos/themes/canghe-pink.css.txt?raw';
import cangheManifestRaw from '../../assets/theme/canghe-demos/template-themes.json?raw';
import vividBlueCss from '../../assets/theme/vivid-blue/themes/vivid-blue.css.txt?raw';
import vividBlueManifestRaw from '../../assets/theme/vivid-blue/template-themes.json?raw';

const MANIFEST_FILE = 'template-themes.json';

interface BuiltInPackSpec {
  packId: string;
  manifestRaw: string;
  cssByThemeId: Record<string, string>;
  legacyCssHashesByThemeId?: Record<string, readonly string[]>;
  fallbackCss: string;
}

const BUILT_IN_PACK_SPECS: readonly BuiltInPackSpec[] = [
  {
    packId: 'canghe-demos',
    manifestRaw: cangheManifestRaw,
    cssByThemeId: {
      'canghe-style-tes': cangheStyleCss,
      'canghe-violet': cangheVioletCss,
      'canghe-orange': cangheOrangeCss,
      'canghe-cyan': cangheCyanCss,
      'canghe-red': cangheRedCss,
      'canghe-blue': cangheBlueCss,
      'canghe-geek-black': cangheGeekBlackCss,
      'canghe-pink': canghePinkCss,
    },
    legacyCssHashesByThemeId: {
      'canghe-style-tes': [
        '4dad8461921f4f6549b874eb89d6e893599903a313abf5943109584f18513594',
        '0ed3c2c1b1f5e56dcf2d26814a0206b454d26c5247f6bf8161bcee8afb4b3dfb',
      ],
      'canghe-violet': [
        '402c0e01d058c036462d60ea6598efbbfd37083dcec7684e82d163bd9bc2feae',
        'd6da88e3d37f68eb18e9584e6d9c3340ae9e37dbc6c6dfcbd75d46662e2ca807',
      ],
      'canghe-orange': [
        '1ba081031129240bc72422c61bb10ea8f2ac8a4da5540d0feb2cc976597e2ef6',
        '9c498f76175eda3d3334c232ba4518fc7ad9cdb6032b3a9fde60f5089c50740f',
      ],
      'canghe-cyan': [
        'c8a5a1bef7e824d4f9cda77baa9fc40975b8615fcb23f491cb558729aa04e5e3',
        '127ba6a8ab73191a6e1e30972fdfc89b5f3371140b50bf98cc48cdd16f514e40',
      ],
      'canghe-red': [
        'd9816646bd4cf122153077e72cc729110830dbfe8219c97d772fbc1d2f8deb2b',
        '4a4d11c29590a55839a3fe486d47a0f495683a320494d992a0c7ea6d829fa882',
      ],
      'canghe-blue': [
        'ee74401690e14820cb38d88151a8fc5ebab35a657861af9f8222ab0d809a8141',
        '74fe50a9d15d073b267577cec5ce6f09965b6ee7016de2090ef1eed6ec243128',
      ],
      'canghe-geek-black': [
        '36496bd92419fef1428d4d0e02fcece6f1523efabd1aa0893a439b352cab7e4d',
        '2d69f60599e84be0372c6adb5d3e83ce3183763e2b1b81577661a5488a4e092f',
      ],
      'canghe-pink': [
        '2c367845589bef7c18c95b6d32ad8ad7689db894b623f05c62c2297aafafefc6',
        '480dec8a98feedb1c2a073c3b816dbda6fecf8ea2be3d062f56395160dbe2163',
      ],
    },
    fallbackCss: cangheStyleCss,
  },
  {
    packId: 'vivid-blue',
    manifestRaw: vividBlueManifestRaw,
    cssByThemeId: {
      'vivid-blue': vividBlueCss,
    },
    legacyCssHashesByThemeId: {
      'vivid-blue': [
        'ea567c45b6a3179888065f17a4a21ef02e82a44bf1d2ed0f33062b1cebf12586',
        'e2a4086a77b9f130823d53dd0ce9656d3163f449105fca1d4fc9704c3a3d70db',
        'f7799320c8d04cd7b30c0673ff32b2a07dac020c2e6ee2b493d130808c000de0',
        '19bbb527217210af3ed2cdaaa88fc01196e8da376b8a22a6a4c758475e66112f',
      ],
    },
    fallbackCss: vividBlueCss,
  },
];

export function hashTemplateThemeCss(cssText: string): string {
  return createHash('sha256')
    .update(cssText.replace(/\r\n/g, '\n'), 'utf8')
    .digest('hex');
}

const DEFAULT_TEMPLATE_THEME_FEATURES: Required<TemplateThemeFeatures> = {
  decorateHeading: true,
  wrapTables: true,
  decorateCode: true,
  replaceTaskCheckbox: true,
};

function loadTemplateThemePackManifest(text: string): TemplateThemePackManifest {
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object') throw new Error('清单不是 JSON 对象');
  if (!('packId' in parsed) || typeof (parsed as TemplateThemePackManifest).packId !== 'string') {
    throw new Error('清单缺少 packId');
  }
  if (!('themes' in parsed) || !Array.isArray((parsed as TemplateThemePackManifest).themes)) {
    throw new Error('清单缺少 themes 数组');
  }
  return parsed as TemplateThemePackManifest;
}

function mergeFeatures(features?: TemplateThemeFeatures): Required<TemplateThemeFeatures> {
  return {
    ...DEFAULT_TEMPLATE_THEME_FEATURES,
    ...features,
  };
}

export function containerClassForTemplateThemeId(themeId: string): string {
  return `wesight-wechat-template-${themeId}`;
}

interface ParsedBuiltInPack extends BuiltInPackSpec {
  manifest: TemplateThemePackManifest;
}

export class TemplateThemeService {
  private readonly _packsDir: string;
  private readonly builtInPacks: ParsedBuiltInPack[];
  private loadedThemes: LoadedTemplateTheme[] | null = null;

  constructor(
    private readonly adapter: TemplateThemeAdapter,
    pluginDir: string,
  ) {
    this._packsDir = vaultTemplateThemePacksDir(pluginDir);
    this.builtInPacks = BUILT_IN_PACK_SPECS.map(spec => ({
      ...spec,
      manifest: loadTemplateThemePackManifest(spec.manifestRaw),
    }));
  }

  async loadTemplateThemes(): Promise<LoadedTemplateTheme[]> {
    if (this.loadedThemes) return this.loadedThemes;
    await this.ensureBuiltInPacks();
    if (!(await this.adapter.exists(this._packsDir))) {
      return [];
    }
    const listing = await this.adapter.list(this._packsDir);
    const themes: LoadedTemplateTheme[] = [];
    for (const folder of listing.folders) {
      // Obsidian's DataAdapter returns Vault-relative paths here, while file-system
      // adapters commonly return child names. Normalize both forms to a pack id.
      const packId = path.posix.basename(folder.replace(/\\/g, '/'));
      const loaded = await this.loadPack(packId);
      if (loaded) themes.push(...loaded);
    }
    this.loadedThemes = themes;
    return this.loadedThemes;
  }

  async getTemplateTheme(themeId: string): Promise<LoadedTemplateTheme | null> {
    const themes = await this.loadTemplateThemes();
    return themes.find(theme => theme.manifest.id === themeId) ?? null;
  }

  getLoadedTemplateThemes(): LoadedTemplateTheme[] {
    return this.loadedThemes ?? [];
  }

  reload(): void {
    this.loadedThemes = null;
  }

  get packsDir(): string {
    return this._packsDir;
  }

  parseCssForTheme(theme: LoadedTemplateTheme): ParsedCssRule[] {
    return parseTemplateThemeCss(theme.cssText).rules;
  }

  private async ensureBuiltInPacks(): Promise<void> {
    for (const pack of this.builtInPacks) {
      await this.ensureBuiltInPack(pack);
    }
  }

  private async ensureBuiltInPack(pack: ParsedBuiltInPack): Promise<void> {
    const packDir = path.join(this._packsDir, pack.packId);
    const themesDir = path.join(packDir, 'themes');
    const manifestPath = path.join(packDir, MANIFEST_FILE);
    if (!(await this.adapter.exists(manifestPath))) {
      await this.adapter.mkdir(packDir);
      await this.adapter.mkdir(themesDir);
      await this.adapter.write(manifestPath, pack.manifestRaw);
      for (const theme of pack.manifest.themes) {
        await this.syncBuiltInThemeCss(pack, packDir, theme.id, theme.cssFile);
      }
      return;
    }

    let existingManifest: TemplateThemePackManifest;
    try {
      existingManifest = loadTemplateThemePackManifest(await this.adapter.read(manifestPath));
    } catch {
      return;
    }
    if (existingManifest.packId !== pack.packId) {
      return;
    }
    const existingById = new Map(existingManifest.themes.map(theme => [theme.id, theme]));
    const missingThemes = pack.manifest.themes.filter(theme => !existingById.has(theme.id));
    if (missingThemes.length) {
      await this.adapter.mkdir(themesDir);
      const updatedManifest: TemplateThemePackManifest = {
        ...existingManifest,
        version: pack.manifest.version,
        themes: [...existingManifest.themes, ...missingThemes],
      };
      await this.adapter.write(manifestPath, `${JSON.stringify(updatedManifest, null, 2)}\n`);
    }
    for (const theme of pack.manifest.themes) {
      const existingTheme = existingById.get(theme.id);
      const cssFile = existingTheme?.cssFile ?? theme.cssFile;
      await this.syncBuiltInThemeCss(pack, packDir, theme.id, cssFile);
    }
  }

  private async syncBuiltInThemeCss(
    pack: ParsedBuiltInPack,
    packDir: string,
    themeId: string,
    cssFile: string,
  ): Promise<void> {
    const cssPath = path.join(packDir, cssFile);
    const latestCss = pack.cssByThemeId[themeId] ?? pack.fallbackCss;
    if (!(await this.adapter.exists(cssPath))) {
      await this.adapter.mkdir(path.dirname(cssPath));
      await this.adapter.write(cssPath, latestCss);
      return;
    }
    const legacyHashes = pack.legacyCssHashesByThemeId?.[themeId];
    if (!legacyHashes?.length) {
      return;
    }
    let existingCss: string;
    try {
      existingCss = await this.adapter.read(cssPath);
    } catch {
      return;
    }
    const existingHash = hashTemplateThemeCss(existingCss);
    if (existingHash === hashTemplateThemeCss(latestCss)) {
      return;
    }
    if (legacyHashes.includes(existingHash)) {
      await this.adapter.write(cssPath, latestCss);
    }
  }

  private async loadPack(folder: string): Promise<LoadedTemplateTheme[] | null> {
    const packDir = path.join(this._packsDir, folder);
    const manifestPath = path.join(packDir, MANIFEST_FILE);
    if (!(await this.adapter.exists(manifestPath))) {
      return null;
    }
    let text: string;
    try {
      text = await this.adapter.read(manifestPath);
    } catch {
      return null;
    }
    let manifest: TemplateThemePackManifest;
    try {
      manifest = loadTemplateThemePackManifest(text);
    } catch {
      return null;
    }
    if (manifest.packId !== folder) {
      return null;
    }
    const loaded: LoadedTemplateTheme[] = [];
    for (const theme of manifest.themes) {
      const cssPath = path.join(packDir, theme.cssFile);
      if (!(await this.adapter.exists(cssPath))) {
        continue;
      }
      let cssText: string;
      try {
        cssText = await this.adapter.read(cssPath);
      } catch {
        continue;
      }
      const scoped = scopeTemplateThemeCss(cssText, containerClassForTemplateThemeId(theme.id));
      const errors = validateTemplateThemeCss(scoped);
      if (errors.length) {
        continue;
      }
      const definition: WeChatThemeDefinition = {
        id: theme.id,
        label: theme.label,
        kind: 'template',
        color: theme.color,
      };
      loaded.push({
        packId: manifest.packId,
        manifest: theme,
        definition,
        cssText: scoped,
        features: mergeFeatures(theme.features),
        preview: theme.preview ? path.join(packDir, theme.preview) : undefined,
        absoluteBasePath: packDir,
      });
    }
    return loaded;
  }
}
