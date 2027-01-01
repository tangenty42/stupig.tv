# AGENT-DESIGN：档案页和协议页的共用部分

- 本文档状态：PENDING（待人类审阅）
- 覆盖范围：页面入口、列表分栏、卡片、页头与操作栏
- 对应 LAW：[SID#2.4.0.LAW](LAW.md)
- 上位文档：[内容总则](../AGENT-DESIGN.md)

## 入口

| 页面 | [档案](0_story/AGENT-DESIGN.md) | [协议](1_policy/AGENT-DESIGN.md) |
| --- | --- | --- |
| 列表 | `/story`，草稿视图用 `?view=drafts` | `/legal` |
| 版本列表 | 无 | `/legal/<英文标签>` |
| 阅读 | `/story/<档案编号>` | `/legal/<英文标签>/latest` 或把 `latest` 换成版号 |
| 编辑 | `/story/<档案编号>/edit`，新建及未发布草稿另见[档案路径](../../../../server/shared/content/story-path.ts) | `/legal/<英文标签>/edit` |

页面地址、[STML 中的引用](../3_references/LAW.md)各有各的写法。比如协议页按英文标签找事项，STML 里按内容条目的编号引用同一事项。程序里的内容类型叫 `story` 和 `legal`。

## 卡片和页头

- 排序、筛选和分组由各页完成。[EntryWaterfall](../../../../app/components/MyContent/EntryWaterfall.vue) 首屏先按原顺序排一列，挂载后视口宽度达到 640 px 时才按奇偶分列。宽屏视觉上可逐行看，读屏按列。协议的正文组和历史组各排各的。
- [EntryCard](../../../../app/components/MyContent/EntryCard.vue) 和 [EntryHeader](../../../../app/components/MyContent/EntryHeader.vue) 共用 [EntrySummary](../../../../app/components/MyContent/EntrySummary.vue)。标签在标题上方，主要标签靠左，辅助信息靠右。标题、日期和说明居中，没有内容的行不占位。
- [EntryToolbar](../../../../app/components/MyContent/EntryToolbar.vue) 左侧返回，右侧放各页提供的操作。传入 `backTo` 时返回指定页面，省略时按浏览器历史返回。编辑页共用 [EditorWorkspace](../../../../app/components/MyContent/EditorWorkspace.vue)，各自提供草稿和发布命令，见[共用编辑工作区](../AGENT-DESIGN.md#2026-12-16--共用编辑工作区)。

## 验收标准

| 场景 | 检查 |
| --- | --- |
| 点卡片 | [档案列表](../../../../app/pages/story/index.nuxt.test.ts)展示档案摘要和浏览量。[协议列表](../../../../app/pages/legal/%5B...path%5D.nuxt.test.ts)先到版本列表，再到指定版正文 |
| 编辑 | [工作区](../../../../app/components/MyContent/EditorWorkspace.nuxt.test.ts)使用当前类型提供的操作。保存、交接和退出见[草稿](../1_drafts/AGENT-DESIGN.md) |
| 分栏与键盘顺序 | 读屏和宽窄屏切换按[页面走查](AGENT.md#待办)人工核对 |
