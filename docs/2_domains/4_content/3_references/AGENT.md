# AGENT：引用的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了引用解析、引用历史、删除影响的代码；运行了 `server/shared`、`server/services/content`、`app/features/content/markdown` 的单元测试
- 实现设计：[SID#2.4.3.AGENT-DESIGN](AGENT-DESIGN.md)

## 人类裁定

| 原话或要点 | 落实 |
| --- | --- |
| 删除对话框列出引用位置 | 已改代码，见下 |
| 对话框标题“空城计？”保持 | 现状 |
| 档案列表最后按标题文字排序，不看修改时间 | 已改代码，见下 |
| 附件只能被本档案引用 | 现状 |
| 旧写法已没有存量，“直接终止支持” | 已改代码，见下 |
| 人类写了正式 [LAW](LAW.md)，Agent 审查通过 | 草稿已删除 |
| 2026-11-25：引用机密附件完整版时，其对应的删减版也视为被引用 | 编辑器侧栏、补全、详情和删除检查均计入这条单向引用 |

建议人类在 [LAW『引用写法』](LAW.md#引用写法)的链接表后补充一条。引用机密附件完整版时，其对应的删减版也视为被引用。

## 落实与验证

2026-11-19 为引用历史测试的附件夹具明确文件夹可有空对象键、节点可带机密标记；复核每个范围只保留 200 批、只有附件范围要求连续。`pnpm exec vitest run server/services/content/draft.service.test.ts server/services/content/reference-history.service.test.ts` 共 32 项通过。

| 改动 | 验证 |
| --- | --- |
| `DeleteImpact.vue` 列出每篇引用的档案和行号，封面写作“封面” | 组件测试 5 项通过；eslint、vue-tsc 通过 |
| 2026-11-22：[附件未引用标记](AGENT-DESIGN.md#附件未引用标记)共用当前 Markdown 和封面的引用索引，侧栏及已打开的补全实时更新 | 定向单测 193 项、组件测试 40 项通过，未跑浏览器验收 |
| 2026-11-25：完整版引用同时覆盖现存删减版的引用状态，删减版删除检查也计入完整版引用 | 定向单测 185 项、组件测试 59 项通过，待人工验收 |
| `pages/content/index.vue` 最后按标题 `localeCompare(…, 'zh-CN')` 排序 | eslint、vue-tsc 通过 |
| 删除 `legacy_*` 引用类型、`parse_migration_ref`、`upgrade_legacy_refs` 和 `reference-migration.service.ts`；相对路径改为按普通链接原样输出 | 上述三处单元测试 984 项通过；eslint、vue-tsc 通过 |

## 代码与 LAW 的出入

没有发现。

## 待办

[全站待办](../../../TODO.md#稍后)维护界面验收进度。打开被引用档案的删除对话框时，引用列表版式已通过[人工验收](../../../TMP-UI-AUDIT.md#附件确认弹窗)。

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧 Markdown 手册（`docs-legacy/modules/content/markdown.md`）『业务引用』 | AGENT-DESIGN『写法细则』『改名跟随与引用历史』 |
| 旧草稿手册（`docs-legacy/modules/content/drafts.md`）『三类版本』『异步重放』『引用历史维护』 | AGENT-DESIGN『改名跟随与引用历史』『删除前的引用确认』；升级迁移归 `SID#1.4` |

## 2026-12-04 文档与遗留代码盘点

核对基线为 2026-12-04 22:30:23 +08:00（Asia/Shanghai），工作区起始提交 `52c936a0b2be980360c4834d95adfd517779b182`，与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的树相同，基线无未提交改动。本节静态核对 LAW、引用解析、路由、编辑器接线、数据库日志读取及相关测试。引用日志存量未查询。[全站待办](../../../TODO.md)

- **LAW 已写入删减版引用裁定。** 当前第二条明确：引用有删减版的机密附件时，完整版和删减版均视作被引用。本文件早先的条文建议可标为已落实。现行 STML 引用入口只从卡片 `src` 和 YAML `cover` 取业务引用。 [现行 LAW](LAW.md#引用写法) · [原裁定和条文建议](#人类裁定) · [解析入口](../../../../server/shared/content-story-html.ts#L227) · [附件引用索引](../../../../server/shared/content-story-html.ts#L340) · [删除影响](../../../../server/services/content/delete-impact.service.ts#L57)
- **`rewriteDraftReferences` 仍在编辑页使用。** 编辑会话把该函数交给草稿 store；store 用它重放附件空间和标题版本间未保存正文的引用。tRPC 动态入口继续注册此 mutation；保留批次数由 `journalBatchLimit` 控制，两组浏览器用例直接调用该端点验证旧基线失效行为。保留端点、日志下限和连续性检查。 [编辑会话](../../../../app/features/content/editing.ts#L51) · [草稿 store](../../../../app/features/content/draft.store.ts#L236) · [路由](../../../../server/trpc/routers/content.ts#L71) · [日志读取及裁剪](../../../../server/services/content/reference-journal.repository.ts#L17) · [配置](../../../../config/app-settings.yaml#L67) · [附件历史用例](../../../../tests/e2e/content-reference-retention.spec.ts#L51) · [标题历史用例](../../../../tests/e2e/content-reference-title-retention.spec.ts#L51)
- **旧 Markdown 正文回放只剩测试消费者，共用的旧地址解析分支仍待证。** `replay_content_references` 仍由旧渲染测试和草稿 store 单测调用，后者以旧 Markdown 构造 mock 返回。正式档案、云端草稿、实时重放和封面跟随运行在 `replay_story_html_references` 与共用的 `replay_reference_destination` 上。建议先把 store 用例换成当前 STML 正文和服务返回形状，再与旧渲染测试一起决定 Markdown 正文回放的去留。共用回放在严格解析失败时还会用 `parse_content_ref` 尝试读历史日志中的源地址；要收窄此分支，先对开发、生产及受支持的旧库快照中的有效 `from_ref`、`to_ref` 用现行解析器只读核对，并复验发布、改名、掉线恢复和低于下限的场景。 [旧正文回放](../../../../server/shared/content-reference-replay.ts#L77) · [旧渲染测试](../../../../app/features/content/markdown/render/reference-definitions.test.ts#L22) · [store 测试](../../../../app/features/content/draft.store.test.ts#L224) · [共用地址解析](../../../../server/shared/content-reference-replay.ts#L11) · [正式档案与封面](../../../../server/services/content/reference-history.service.ts#L110) · [云端草稿](../../../../server/services/content/draft.repository.ts#L44) · [日志列读取](../../../../server/services/content/reference-journal.repository.ts#L47)
