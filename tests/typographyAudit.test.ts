import { auditWeChatTypography } from '../src/wechat/typographyAudit';

describe('auditWeChatTypography (第三梯队排版与写作规范检查)', () => {
  test('returns empty list for clean article following book-grade typography rules', () => {
    const markdown = `---
title: 测试文章
---

## 01 为什么克制更耐看

真正耐看的手机长文排版往往是隐形的。在 Markdown 初稿里，每段控制在 3 到 5 行以内，中文字与英文如 CSS 或数字如 2026 年之间留出半角空格。

### 核心要点

- **视距法则：** 393px 手机屏每行约 21 字，久读不累。
- **重点锚点：** 句末逗号放在**核心结论**外侧，不滥用感叹号。

\`\`\`ts
// 代码块里的内容不触发检查：阅读CSS指南【重点】！！
const a = "测试123";
\`\`\`
`;

    expect(auditWeChatTypography(markdown)).toEqual([]);
  });

  test('detects H1/H4 heading depth and overly long H2 headings', () => {
    const markdown = `# 正文一级标题

## 这是一个明显超过十三个字会在窄屏手机上掉孤字的二级标题

#### 四级标题不建议用
`;
    const tips = auditWeChatTypography(markdown);
    expect(tips.map(t => t.code)).toContain('typography-heading-depth');
    expect(tips.map(t => t.code)).toContain('typography-h2-length');
  });

  test('detects bold punctuation inside stars, overlong bold, and dense bolding', () => {
    const markdown = `## 01 加粗测试

这里把**句末逗号包进了星号，**而且还有一段**超过二十四个字把整句话全部加粗当扩音器用的反面教材示例**。

再多写几处**锚点一**和**锚点二**以及**锚点三**和**锚点四**与**锚点五**加**锚点六**。
`;
    const tips = auditWeChatTypography(markdown);
    const boldTip = tips.find(t => t.code === 'typography-bold-discipline');
    expect(boldTip).toBeDefined();
    expect(boldTip?.message).toContain('超过 24 字');
    expect(boldTip?.message).toContain('句末标点包在 ** 内');
  });

  test('detects long black-brick paragraphs (>140 CJK width)', () => {
    const longPara = '这是一段连续不断行的超长正文段落用来模拟手机屏幕上超过七行不换气的黑砖阅读体验。'.repeat(5);
    const tips = auditWeChatTypography(`## 01 长段测试\n\n${longPara}\n`);
    expect(tips.map(t => t.code)).toContain('typography-long-paragraph');
  });

  test('detects missing Pangu spacing while ignoring inline code and URLs', () => {
    const markdown = `## 01 混排测试

今天花了30分钟阅读CSS指南并在2026年上线。

正常写法：\`阅读CSS\` 和 [链接](https://example.com/test123) 不应误报。
`;
    const tips = auditWeChatTypography(markdown);
    const panguTip = tips.find(t => t.code === 'typography-pangu-spacing');
    expect(panguTip).toBeDefined();
    expect(panguTip?.count).toBeGreaterThanOrEqual(3);
  });

  test('detects noisy emphasis: 【】, repeated exclamation marks, and Chinese italic', () => {
    const markdown = `## 01 响度测试

【重点提醒】不要连用感叹号！！也不要给*中文加斜体*。
`;
    const tips = auditWeChatTypography(markdown);
    const noisyTip = tips.find(t => t.code === 'typography-noisy-emphasis');
    expect(noisyTip).toBeDefined();
    expect(noisyTip?.message).toContain('方头括号');
    expect(noisyTip?.message).toContain('连续感叹号');
    expect(noisyTip?.message).toContain('中文斜体');
  });
});
