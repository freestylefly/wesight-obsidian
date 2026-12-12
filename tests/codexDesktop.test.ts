import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  codexDesktopBinaryCandidates,
  resolveCodexDesktopBinary,
} from '../src/runtime/codexDesktop';

function bundledPath(appRoot: string): string {
  if (process.platform === 'darwin') return path.join(appRoot, 'Contents/Resources/codex');
  if (process.platform === 'win32') return path.join(appRoot, 'resources/codex.exe');
  return path.join(appRoot, 'resources/codex');
}

function makeCodexBundle(appRoot: string, version: string, relativePath?: string): string {
  const binary = relativePath ? path.join(appRoot, relativePath) : bundledPath(appRoot);
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, `#!/bin/sh\necho "codex-cli ${version}"\n`, { mode: 0o755 });
  return binary;
}

describe('codexDesktop', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wesight-codex-desktop-'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('returns nothing when the override is empty', () => {
    expect(codexDesktopBinaryCandidates({ WESIGHT_CODEX_DESKTOP_ROOTS: '' })).toEqual([]);
    expect(resolveCodexDesktopBinary({ WESIGHT_CODEX_DESKTOP_ROOTS: '' })).toBeNull();
  });

  test('locates a single bundled Codex CLI', () => {
    const appRoot = path.join(tempDir, 'ChatGPT.app');
    const binary = makeCodexBundle(appRoot, '0.146.0');
    const env = { WESIGHT_CODEX_DESKTOP_ROOTS: appRoot };
    expect(codexDesktopBinaryCandidates(env)).toEqual([binary]);
    expect(resolveCodexDesktopBinary(env)).toBe(binary);
  });

  describe('macOS desktop bundles', () => {
    beforeEach(() => {
      vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    });

    const launcher = 'Contents/Resources/codex-cli/bin/codex';

    test('finds the new launcher without the legacy binary and deduplicates overrides', () => {
      const root = path.join(tempDir, 'ChatGPT.app');
      const binary = makeCodexBundle(root, '0.177.1', launcher);
      expect(resolveCodexDesktopBinary({ WESIGHT_CODEX_DESKTOP_ROOTS: root })).toBe(binary);
      expect(codexDesktopBinaryCandidates({
        WESIGHT_CODEX_DESKTOP_ROOTS: [root, binary].join(path.delimiter),
      })).toEqual([binary]);
    });

    test('keeps the old binary available when the new launcher is not executable', () => {
      const root = path.join(tempDir, 'Codex.app');
      const legacy = makeCodexBundle(root, '0.146.0');
      const binary = makeCodexBundle(root, '0.177.1', launcher);
      const env = { WESIGHT_CODEX_DESKTOP_ROOTS: root };
      expect(codexDesktopBinaryCandidates(env)).toEqual([binary, legacy]);
      fs.chmodSync(binary, 0o644);
      expect(resolveCodexDesktopBinary(env)).toBe(legacy);
    });
  });

  test('picks the newest CLI across several desktop apps', () => {
    const olderRoot = path.join(tempDir, 'ChatGPT.app');
    const newerRoot = path.join(tempDir, 'Codex.app');
    makeCodexBundle(olderRoot, '0.146.0-alpha.9.2');
    const newer = makeCodexBundle(newerRoot, '0.147.0');
    const env = {
      WESIGHT_CODEX_DESKTOP_ROOTS: [olderRoot, newerRoot].join(path.delimiter),
    };
    expect(resolveCodexDesktopBinary(env)).toBe(newer);
  });

  test('accepts an override pointing straight at a binary', () => {
    const appRoot = path.join(tempDir, 'ChatGPT.app');
    const binary = makeCodexBundle(appRoot, '0.146.0');
    const env = { WESIGHT_CODEX_DESKTOP_ROOTS: binary };
    expect(resolveCodexDesktopBinary(env)).toBe(binary);
  });
});
