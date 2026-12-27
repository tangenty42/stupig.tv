# AGENT：档案摘要、列表与详情页的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、出入和待办
- 核对基线：2026-11-15 02:15（Asia/Shanghai）；提交 `722c1cd3392cb4cdb5c8b051f3354c8e3905e355` 及未提交工作区
- 核对范围：列表页、详情页、卡片、事件日历、列表与正文服务及 Front Matter。2026-11-19 补了列表与日历的[组件测试](#落实与验证)
- 实现设计：[SID#2.4.0.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对档案展示和刷新，历史验收沿用原记录。

## 人类裁定

2026-12-14，人类裁定浏览量对每次可见访问加一，包含所有身份。参与访客按已同意的账号去重，与『最近来过』共用一项双向授权。未设置和关闭均不记录到访明细，也不能查看他人到访。此裁定替代 [LAW](LAW.md#档案详情页) 的旧去重、公开和排除规则，权威原文待人类更新。

| 日期 | 原话或要点 | 落实 |
| --- | --- | --- |
| 2026-11-15 | 多个标签筛选取“任一”：“就这样” | 现状 |
| 2026-11-15 | 详情页日历只能翻这篇档案的月份：“就这样” | 现状 |
| 2026-11-15 | 评分五档和“难评”：“写进 LAW” | 已写进 LAW |
| 2026-11-15 | 筛选和排序刷新后不保留：“就这样” | 现状 |
| 2026-11-15 | LAW 审查时两处改了 LAW，代码不动：普通标签只用于筛选；列表页日历默认显示最晚一篇档案的月份 | 已改，LAW 状态 DONE |
| 2026-11-23 | 事件日期可省略，新草稿默认不写 `time`。按事件日期排序时，置顶组和非置顶组内各自先排无日期档案。无日期时，列表卡片与详情页头隐藏日期，详情页隐藏事件日历，列表页日历只收有日期的档案 | 2026-11-25 人工验收通过。见[批次 2 验证](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1161-L1168) |
| 2026-11-23 | UI-I01 排序按钮显示当前排序，并配图标 | 已实现，时间用日历，评分用星标 |
| 2026-11-25 | 无普通标签的非空档案列表也按 LAW 提供排序入口 | 已移除排序入口对普通标签的依赖；旧筛选在数据更新后失效时仍可清除。对应组件回归已通过，待人工验收 |
| 2026-11-25 | 使用档案附件作封面时，只允许公开图片，可明确引用公开删减版。首次发布和保存更新检查被引用附件的有效 `is_private`，云端草稿继续自动保存。旧档案和发布后才设密的封面沿用现有公开删减版或占位，下一次发布再检查 | 机密附件封面拒绝文案为『封面不能使用机密附件，请改用公开图片或删减版！』。新增发布检查待人工验收 |
| 2026-12-03 | 档案列表默认从按时间改为按评分 | 代码已落实，置顶优先，仍可切换按时间。[LAW 的档案列表页](LAW.md#档案列表页)待人类同步 |
| 2026-12-11 | 访客统计默认公开，已登录按账号、未登录按设备计数，排除有档案写权限的账号 | 已写入 [LAW 的档案详情页](LAW.md#档案详情页) |
| 2026-12-11 | 「具体显示方式我不写了，后面可能还要改，就下放给AGENT-DESIGN之类」。本人符合条件时计入总数，显示最近读者时跳过本人 | [当前展示规则](AGENT-DESIGN.md#访客统计) |
| 2026-12-12 | #130 保留卡片和最近访客展示改进，沿用每篇档案按账号或匿名设备去重的规则 | [访客统计](AGENT-DESIGN.md#访客统计) |

建议人类将 [LAW 摘要表](LAW.md#摘要)的封面说明改为『封面图，最多一张。使用档案附件作封面时，必须引用公开图片，可引用公开删减版。』。本轮未修改权威文档。

## 其他出入

1. **`list_stories` 的排序没有被用上。** 服务端按 `updated_at` 倒序返回，列表页在前端按置顶和选择的评分或日期规则重新排序，日历也自己排序。服务端的排序只决定其他使用者拿到的顺序，不影响页面。
2. **日期排序用的是拼接后的字符串。** `event_dates.join(',')` 的字典序在日期格式统一时等于按最早日期排序，再按后续日期比较。如果将来日期格式变化（比如没有补零），排序会出错。目前写入时已排序并统一格式，所以没有实际问题。

## 落实与验证

2026-12-03 复核 STML 切换后的摘要与详情。摘要从 YAML Front Matter 提取，作者用 `labels` 列表与 `cover` 图片地址填写。详情从正文接口接收按阅读权限生成的 HTML 投影。旧 Markdown 字段写法及其渲染记录保留为切换前的历史。卡片正文和资源失效的规则见 [SID#2.4.2.AGENT](../2_STML/AGENT.md)。[摘要校验](../../../../server/shared/content-story-html.test.ts) · [正文投影](../../../../server/shared/content-html-view.test.ts)

2026-11-24 批次 2 接入无确切日期。定向用例覆盖新草稿省略 `time`、发布及更新保存空日期数组、既有日期精度、置顶与非置顶组内排序、日期行和详情日历显示。列表页的共用日历仍覆盖有日期档案的月份和翻页边界。见[批次 2 验证](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1161-L1168)。

2026-11-23 新增 `app/features/content/kinds/story/story-presentation.ts`，统一评分 SVG URL 映射与普通标签过滤，列表卡、详情头、已发布列表和 Markdown 档案卡复用；卡片壳与水印呈现保持原样。`pnpm exec vitest run app/features/content/kinds/story/story-presentation.test.ts app/features/content/markdown/render/render.test.ts` 113 项通过；`pnpm test:component app/pages/content/index.nuxt.test.ts` 3 项通过；定向 ESLint 与 `git diff --check` 通过。

2026-11-25，列表卡、详情和编辑页摘要改用同一评分水印组件，由 SVG 加载成功触发渐入。编辑评级时读取最新一档图片，系统开启减少动态效果时直接显示。

2026-11-19 为封面示例补了替代文本。[列表页与日历测试](../../../../app/pages/story/index.nuxt.test.ts)点击排序、切换多个标签，再从列表和单篇档案各自的默认月份翻到边界。`pnpm exec vitest run --config vitest.component.config.ts` 中这 3 项均通过。

2026-11-23 封面和 Markdown 正文共用图片加载遮罩及失败图标的 HTML 片段，文案、外层 frame 与加载状态仍由各入口管理。`pnpm exec vitest run app/features/content/image-frame.test.ts app/features/content/kinds/story/story-cover.test.ts app/features/content/markdown/render/render.test.ts` 3 个文件 114 项通过；ESLint 与 `git diff --check` 通过，未运行 E2E。

## 待办

| 事项 | 完成条件 |
| --- | --- |
| 补列表排序、标签筛选、日历可翻范围和默认月份的测试 | 已完成 |
| 列表、卡片、日历和草稿 | [编辑与阅读走查](../AGENT.md#编辑与阅读走查)中的 1、2、8。用[原场景](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L502-L607)复核排序与筛选、慢加载、列表可见时轮询、卡片和封面。测试切换不丢筛选、置顶组内排序、事件标题、月份边界和浏览器后退。已通过无日期专项的项目只在现行入口复核 |
| 详情、授权和删除 | 分别查看访客、本人、双向共享、共享已暂停、无机密读权的情况。删除影响按[引用验收](../3_references/AGENT.md#待办)检查 |

## 2026-12-04 文档与遗留代码盘点

核对基线为 2026-12-04 22:30:23 +08:00（Asia/Shanghai），工作区起始提交 `52c936a0b2be980360c4834d95adfd517779b182`，与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的树相同，基线无未提交改动。本节静态核对 LAW、技术说明、列表、详情、封面投影、sitemap 路由及测试。现网封面字段未经查询。[全站待办](../../../TODO.md)

- **默认排序已同步到 LAW。** [人类裁定](#人类裁定)记载默认按评分。[列表条文](LAW.md#档案列表页)已写明默认从高到低，可切换为按事件日期从新到旧，置顶优先。页面初始值和组件回归采用相同规则。 [页面入口](../../../../app/pages/story/index.vue) · [组件回归](../../../../app/pages/story/index.nuxt.test.ts)
- **封面条文可写清公开删减版及既有回退。** LAW 要求封面不能为机密附件，既有裁定允许发布时明确选公开删减版，并为已发布后设密的附件保留公开回退。发布依据附件实际的机密状态拒绝机密封面，而封面输出始终取公开投影。建议人类沿用[本领域已有的条文建议](#人类裁定)，如要覆盖既有档案，再加一句「已发布的封面随后变为机密时，读者看到公开删减版。没有公开删减版时显示封面占位。」 [LAW 摘要表](LAW.md#摘要) · [现行封面校验](../../../../server/services/content/references/targets.repository.ts#L132-L135) · [公开封面规则](AGENT-DESIGN.md#接口)
- **当时的封面字段盘点。** 后续已完成[删列](#2026-12-11-停止读取和写入旧封面说明)和[响应字段下线](../AGENT.md#2026-12-26-档案旧入口清理)。以下为 12 月 4 日的依据。 Git 跟踪的代码、Nuxt 入口、脚本和测试中，`cover_version_from` 只命中自身定义，发布直接用已找到的附件行写版本。旧 `cover_label` 列仍随列表和详情返回，参与当前卡片、详情页头和 STML 档案引用卡的替代文字。新 STML 发布以及 `9ff6724` 的两版正文迁移均将它写空，旧版迁移还读取这一列作输入摘要。删列前需只读统计存量非空记录、决定如何保留替代文字、对照冻结基线确认升级路径，并验证新旧客户端响应。`cover_alt` 的注释可先写清「兼容历史封面说明。缺省时使用文件名或档案标题。」 [`cover_version_from`](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/story.service.ts#L135) · [当时的发布写入](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/story.service.ts#L361-L362) · [STML 摘要](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/shared/content-story-html.ts#L198) · [卡片替代文字](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/components/MyContent/Story/Card.vue#L7) · [档案引用卡投影](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/shared/content-html-view.ts#L131) · [基线列](../../../../migrations/20261204051200_baseline.sql#L31) · [两版迁移的历史记录](../2_STML/AGENT.md#迁移记录)
- **列表 SQL 的 `ORDER BY updated_at DESC` 仍会决定 API 和 sitemap 的输出次序。** 已发布列表 UI 重新排序，但公开 tRPC 和 Nitro sitemap 都调用同一列表服务，sitemap 直接 `.map` 结果。移除排序会改变这些响应的顺序且缺少显式替代。作性能优化时先确认消费者是否需要稳定顺序，并用 API、sitemap 和组件测试对照。 [SQL](../../../../server/services/content/kinds/story/story.service.ts) · [公开 tRPC](../../../../server/trpc/routers/content.ts) · [sitemap](../../../../server/api/hooks/sitemap/urls.get.ts) · [列表排序](../../../../app/components/MyContent/Story/PublishedList.vue)

## 2026-12-11 停止读取和写入旧封面说明

开发库 4 篇、生产库 9 篇档案及五份可用旧快照共 31 条档案记录，均无非空 `cover_label`。对线上与开发数据执行只读计数，旧快照离线检查。

档案列表、详情与发布已去掉对该列的查询和写入，当时列表与详情还发出 `cover_label: null` 兼容旧客户端，[12 月 26 日已撤掉响应字段](../AGENT.md#2026-12-26-档案旧入口清理)。封面替代文字继续使用文件名或档案标题。应用版本 `0986b881` 已部署。 [档案查询](../../../../server/services/content/kinds/story/story.service.ts) · [档案卡投影](../../../../server/shared/content-html-view.ts) · [应用部署](https://github.com/tangenty42/stupig.tv/actions/runs/48723952430)

独立维护迁移在计划和执行时检查非空值。有存量说明就阻止删列，列已删除时可安全重跑并校验结构。 [删列迁移](../../../../migrations/20261211055749_drop_cover_label.ts) · [隔离验证](../../../../scripts/verify/deployment.ts)

2026-12-11，#120 合并后，生产预检确认 9 篇档案的旧列均为空。维护发布完成一致性备份和隔离恢复验证后执行删列。发布后只读核对确认生产列已删除、迁移账本为 `completed` 且有完成时间，仍有 9 篇档案。公网健康检查、档案列表和详情抽查通过，旧客户端响应继续提供 `cover_label` 空值。 [#120](https://github.com/tangenty42/stupig.tv/pull/120) · [生产维护发布](https://github.com/tangenty42/stupig.tv/actions/runs/48727396886)

## 2026-12-11 访客统计与档案操作栏

核对基线为 2026-12-11 19:36:44 +08:00（Asia/Shanghai），主工作树提交 `9cc94c0d` 加未提交改动。访客统计设在摘要和正文之间。详情页与编辑页共用 `MyContentStoryToolbar`，操作栏跟随普通内容栏宽度，摘要色带保留全宽。档案列表及详情页的分隔线使用共用的图标入口。 [详情页入口](../../../../app/pages/story/%5Bid%5D/index.vue) · [编辑页入口](../../../../app/pages/story/%5Bid%5D/edit.vue) · [共用分隔线](../../../../app/components/MyDivider.vue)

当时的隔离 MySQL 已核对账号和设备去重、写权限排除、跳过本人和档案删除时清理访问记录。隔离部署验证通过空库初始化与存量升级。本机开发库已执行到访客表迁移并核对账本完成。浏览器抽查覆盖窄屏和桌面布局、深浅模式及只读轮询。详情页、编辑页和高度过渡组件测试共 22 项通过，类型检查通过。此次在开发环境验证的是旧统计规则，12 月 14 日已改用双向授权。 [迁移验证](../../../../scripts/verify/deployment.ts) · [详情页组件测试](../../../../app/pages/story/%5Bid%5D/index.nuxt.test.ts) · [编辑页组件测试](../../../../app/pages/story/%5Bid%5D/edit.nuxt.test.ts)

## 2026-12-14 双向共享验收

匿名刷新加一次浏览量，失败不阻断正文。管理员和普通账号开启前只计浏览量，开启后重复到访增加浏览量、参与人数不变。撤回即删个人明细，重开不恢复。本机 Playwright 隔离库验证通过，见 `tests/e2e/content-visitors.spec.ts`。未部署生产。

## 2026-12-16 工作区复用

已合并档案与协议列表列布局和编辑操作入口。[组件测试](../../../../app/components/MyContent/EditorWorkspace.nuxt.test.ts) 覆盖两个消费者的保存、发布、舍弃、更新、定位与只读状态。断点和读屏检查见[编辑与阅读走查](../AGENT.md#编辑与阅读走查)。

## 2026-12-27 列表与详情

人类确认列表和详情暂时隐藏评分水印，保留组件和评分排序。与 [LAW](LAW.md) 的显示要求有差异，待人类后续决定恢复时间。已发布列表可见时自动刷新浏览量，复用详情的轮询间隔。详情记录到访和刷新访客的方式不变。

建议人类更新[详情条文](LAW.md#档案详情页)。每次可见访问都增加浏览量，所有身份都计入。最近访客只在双方都已开启且仍在同一有效授权批次时显示，跳过本人。评分保留排序用途，水印暂时隐藏。
