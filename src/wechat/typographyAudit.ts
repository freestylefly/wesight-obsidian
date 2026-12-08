export interface TypographyAuditTip {
  code:
    | 'typography-heading-depth'
    | 'typography-h2-length'
    | 'typography-bold-discipline'
    | 'typography-long-paragraph'
    | 'typography-pangu-spacing'
    | 'typography-noisy-emphasis';
  title: string;
  message: string;
  count: number;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const PANGU_CJK_TO_ALNUM_RE = /([\u4e00-\u9fff\u3400-\u4dbf])([A-Za-z0-9])/g;
const PANGU_ALNUM_TO_CJK_RE = /([A-Za-z0-9])([\u4e00-\u9fff\u3400-\u4dbf])/g;

function stripFrontmatterAndFencedCode(markdown: string): string {
  let text = markdown.replace(/\r\n/g, '\n');
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---\n', 4);
    if (end !== -1) {
      text = text.slice(end + 5);
    }
  }
  // Remove fenced code blocks (``` or ~~~) and HTML comments
  text = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  return text;
}

function stripInlineSyntaxForProse(line: string): string {
  return line
    // Remove inline code
    .replace(/`[^`\n]+`/g, ' ')
    // Remove images
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // Replace markdown links with their label text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Remove bare URLs
    .replace(/https?:\/\/\S+/g, ' ')
    // Remove HTML tags
    .replace(/<[^>]+>/g, ' ')
    // Remove math delimiters
    .replace(/\$\$?[^$\n]+\$\$?/g, ' ');
}

function visualCjkWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch) || /[\u3000-\u303f\uff00-\uffef]/.test(ch)) {
      width += 1;
    } else if (!/\s/.test(ch)) {
      width += 0.55;
    } else {
      width += 0.25;
    }
  }
  return width;
}

function truncateLabel(text: string, maxLen = 16): string {
  const cleaned = text.trim().replace(/\s+/g, ' ');
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export function auditWeChatTypography(markdown: string): TypographyAuditTip[] {
  const cleaned = stripFrontmatterAndFencedCode(markdown);
  const lines = cleaned.split('\n');
  const tips: TypographyAuditTip[] = [];

  // 1. Heading depth & H2 length
  let h1Count = 0;
  let deepHeadingCount = 0;
  const longH2s: Array<{ text: string; width: number }> = [];

  for (const rawLine of lines) {
    const match = rawLine.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const level = match[1].length;
    const headingText = stripInlineSyntaxForProse(match[2])
      .replace(/\*\*|__|~~|\*/g, '')
      .trim();
    if (level === 1) {
      h1Count += 1;
    } else if (level >= 4) {
      deepHeadingCount += 1;
    } else if (level === 2) {
      const width = Math.ceil(visualCjkWidth(headingText));
      if (width > 13) {
        longH2s.push({ text: headingText, width });
      }
    }
  }

  if (h1Count > 0 || deepHeadingCount > 0) {
    const parts: string[] = [];
    if (h1Count > 0) parts.push(`${h1Count} 处一级标题（#）`);
    if (deepHeadingCount > 0) parts.push(`${deepHeadingCount} 处四级及以下标题（####）`);
    tips.push({
      code: 'typography-heading-depth',
      title: '标题层级建议收敛',
      message: `正文包含 ${parts.join('、')}；微信原生标题栏已承担 H1，正文建议收敛在 ## 与 ### 两级，四级改用列表同行加粗。`,
      count: h1Count + deepHeadingCount,
    });
  }

  if (longH2s.length > 0) {
    const examples = longH2s
      .slice(0, 2)
      .map(item => `「${truncateLabel(item.text, 15)}」`)
      .join('、');
    tips.push({
      code: 'typography-h2-length',
      title: '二级标题偏长易掉字',
      message: `${longH2s.length} 个 ## 标题超过 13 字（如 ${examples}），360px 窄屏末尾容易折出 1–2 个孤字，建议精简至 6–13 字。`,
      count: longH2s.length,
    });
  }

  // 2. Bold discipline (punctuation inside bold, overlong bold, density)
  const proseForBold = stripInlineSyntaxForProse(cleaned);
  let boldCount = 0;
  let overlongBoldCount = 0;
  let punctuationInsideBoldCount = 0;
  const boldRegex = /\*\*([^*\n]+?)\*\*/g;
  let boldMatch: RegExpExecArray | null;
  while ((boldMatch = boldRegex.exec(proseForBold)) !== null) {
    const inner = boldMatch[1].trim();
    if (!inner) continue;
    boldCount += 1;
    if (inner.length > 24) {
      overlongBoldCount += 1;
    }
    // Punctuation inside bold (excluding list lead-in colon like "视距法则：" / "视距法则:")
    if (/[，。！？；、,.!?;]$/.test(inner)) {
      punctuationInsideBoldCount += 1;
    }
  }
  const plainBodyLen = proseForBold.replace(/\s+/g, '').length;
  const isBoldTooDense = boldCount >= 8 && plainBodyLen > 0 && boldCount / (plainBodyLen / 120) > 1;
  const boldIssueCount = overlongBoldCount + punctuationInsideBoldCount + (isBoldTooDense ? 1 : 0);
  if (boldIssueCount > 0) {
    const details: string[] = [];
    if (overlongBoldCount > 0) details.push(`${overlongBoldCount} 处单次加粗超过 24 字`);
    if (punctuationInsideBoldCount > 0) details.push(`${punctuationInsideBoldCount} 处句末标点包在 ** 内`);
    if (isBoldTooDense) details.push(`全篇共 ${boldCount} 处加粗偏密`);
    tips.push({
      code: 'typography-bold-discipline',
      title: '加粗密度与标点纪律',
      message: `检测到 ${details.join('，')}；建议单次控制在 4–18 字、每屏不超过 1 处，逗号句号放在星号外侧。`,
      count: boldIssueCount,
    });
  }

  // 3. Long "black brick" paragraphs (> 140 effective chars, ~7+ lines on phone)
  const blocks = cleaned.split(/\n{2,}/);
  const longParagraphs: string[] = [];
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    if (/^(#{1,6}\s|>|[-*+]\s|\d+\.\s|\||!\[|---+$|\*\*\*+$)/.test(trimmed)) continue;
    const singleLine = stripInlineSyntaxForProse(trimmed.replace(/\n/g, ' '))
      .replace(/\*\*|__|~~|\*/g, '')
      .trim();
    const width = visualCjkWidth(singleLine);
    if (width > 140) {
      longParagraphs.push(singleLine);
    }
  }
  if (longParagraphs.length > 0) {
    tips.push({
      code: 'typography-long-paragraph',
      title: '存在超长“黑砖”段落',
      message: `检测到 ${longParagraphs.length} 个超长段落（手机端约 7 行以上，如「${truncateLabel(longParagraphs[0], 14)}」），建议按语义拆分为 3–5 行短段。`,
      count: longParagraphs.length,
    });
  }

  // 4. Pangu spacing (CJK adjacent to ASCII letters/digits)
  const panguExamples: string[] = [];
  let panguCount = 0;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^\|/.test(trimmed)) continue;
    const prose = stripInlineSyntaxForProse(trimmed).replace(/\*\*|__|~~|\*/g, '');
    for (const re of [PANGU_CJK_TO_ALNUM_RE, PANGU_ALNUM_TO_CJK_RE]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(prose)) !== null) {
        panguCount += 1;
        if (panguExamples.length < 2) {
          const start = Math.max(0, m.index - 2);
          const end = Math.min(prose.length, m.index + m[0].length + 2);
          const snippet = prose.slice(start, end).trim();
          if (snippet && !panguExamples.includes(snippet)) {
            panguExamples.push(snippet);
          }
        }
      }
    }
  }
  if (panguCount >= 3) {
    const sampleText = panguExamples.length ? `（如「${panguExamples.join('」「')}」）` : '';
    tips.push({
      code: 'typography-pangu-spacing',
      title: '中英数间距（盘古之白）',
      message: `发现 ${panguCount} 处中文字与英文/数字紧贴${sampleText}，建议之间加半角空格提升阅读舒展度。`,
      count: panguCount,
    });
  }

  // 5. Noisy emphasis: 【】, ！！/!!, Chinese fake italic *中文*
  const bracketMatches = proseForBold.match(/【[^】\n]+】/g) ?? [];
  const exclaimMatches = proseForBold.match(/[！!]{2,}/g) ?? [];
  // Strip bold **...** first so single *...* matches only italic
  const withoutBold = proseForBold.replace(/\*\*[^*\n]+?\*\*/g, '');
  const chineseItalicMatches = withoutBold.match(/\*[^*\n]*[\u4e00-\u9fff][^*\n]*\*/g) ?? [];
  const noisyCount = bracketMatches.length + exclaimMatches.length + chineseItalicMatches.length;
  if (noisyCount > 0) {
    const noisyParts: string[] = [];
    if (bracketMatches.length > 0) noisyParts.push(`${bracketMatches.length} 处方头括号【】`);
    if (exclaimMatches.length > 0) noisyParts.push(`${exclaimMatches.length} 处连续感叹号`);
    if (chineseItalicMatches.length > 0) noisyParts.push(`${chineseItalicMatches.length} 处中文斜体 *...*`);
    tips.push({
      code: 'typography-noisy-emphasis',
      title: '克制标点与强调噪音',
      message: `发现 ${noisyParts.join('、')}；报告建议避免方头括号扩音、连串感叹号和中文伪斜体，把强调交还给精炼句式。`,
      count: noisyCount,
    });
  }

  return tips;
}
