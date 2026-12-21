import notes164 from '../../docs/releases/1.6.4.md?raw';
import notes163 from '../../docs/releases/1.6.3.md?raw';
import notes162 from '../../docs/releases/1.6.2.md?raw';
import notes161 from '../../docs/releases/1.6.1.md?raw';
import notes160 from '../../docs/releases/1.6.0.md?raw';
import notes153 from '../../docs/releases/1.5.3.md?raw';
import notes152 from '../../docs/releases/1.5.2.md?raw';
import notes151 from '../../docs/releases/1.5.1.md?raw';
import notes150 from '../../docs/releases/1.5.0.md?raw';
import notes140 from '../../docs/releases/1.4.0.md?raw';
import notes130 from '../../docs/releases/1.3.0.md?raw';
import notes122 from '../../docs/releases/1.2.2.md?raw';
import notes121 from '../../docs/releases/1.2.1.md?raw';
import notes120 from '../../docs/releases/1.2.0.md?raw';
import notes110 from '../../docs/releases/1.1.0.md?raw';
import notes100 from '../../docs/releases/1.0.0.md?raw';

export const RECENT_RELEASE_NOTES = [
  { version: '1.6.4', title: '修复公众号草稿列表中的多余空项', markdown: notes164 },
  { version: '1.6.3', title: '修复 macOS 上的 Codex 自动检测', markdown: notes163 },
  { version: '1.6.2', title: '公众号默认作者与留言设置', markdown: notes162 },
  { version: '1.6.1', title: '修复 Antigravity 发送延迟', markdown: notes161 },
  { version: '1.6.0', title: '新增 Antigravity 引擎', markdown: notes160 },
  { version: '1.5.3', title: '代码整理与文档更新', markdown: notes153 },
  { version: '1.5.2', title: '快速转支持跳过生成直接发布', markdown: notes152 },
  { version: '1.5.1', title: '修复公众号主题配色与公式样式', markdown: notes151 },
  { version: '1.5.0', title: '腾讯文档连接器与同步更新', markdown: notes150 },
  { version: '1.4.0', title: '动态发布中心、X 图文与会员功能', markdown: notes140 },
  { version: '1.3.0', title: 'Git 团队协作与提交说明生成', markdown: notes130 },
  { version: '1.2.2', title: '词元API 更名与地址更新', markdown: notes122 },
  { version: '1.2.1', title: '修复 Chat 回复重复', markdown: notes121 },
  { version: '1.2.0', title: '模型厂商分类与选择器', markdown: notes120 },
  { version: '1.1.0', title: '会员模型与使用情况', markdown: notes110 },
  { version: '1.0.0', title: '文章转图文与多平台工作台', markdown: notes100 },
] as const;
