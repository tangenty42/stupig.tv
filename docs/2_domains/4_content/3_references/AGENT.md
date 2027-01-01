# AGENT：引用的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了引用解析、引用历史、删除影响的代码；运行了 `server/shared`、`server/services/content`、`app/features/content/markdown` 的单元测试
- 实现设计：[SID#2.4.3.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对ID 引用与删除影响，历史验收沿用原记录。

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

[LAW『引用写法』](LAW.md#引用写法)已采纳完整版同时引用删减版的裁定。

## 落实与验证

2026-11-19 为引用历史测试的附件夹具明确文件夹可有空对象键、节点可带机密标记；复核每个范围只保留 200 批、只有附件范围要求连续。`pnpm exec vitest run server/services/content/kinds/story/draft.service.test.ts server/services/content/references/reference-history.service.test.ts` 共 32 项通过。

| 改动 | 验证 |
| --- | --- |
| `DeleteImpact.vue` 列出每篇引用的档案和行号，封面写作“封面” | 组件测试 5 项通过；eslint、vue-tsc 通过 |
| 2026-11-22：[附件未引用标记](AGENT-DESIGN.md#附件未引用标记)共用当前 Markdown 和封面的引用索引，侧栏及已打开的补全实时更新 | 定向单测 193 项、组件测试 40 项通过，未跑浏览器验收 |
| 2026-11-25：完整版引用同时覆盖现存删减版的引用状态，删减版删除检查也计入完整版引用 | 定向单测 185 项、组件测试 59 项通过，待人工验收 |
| `pages/content/index.vue` 最后按标题 `localeCompare(…, 'zh-CN')` 排序 | eslint、vue-tsc 通过 |
| 删除 `legacy_*` 引用类型、`parse_migration_ref`、`upgrade_legacy_refs` 和 `reference-migration.service.ts`；相对路径改为按普通链接原样输出 | 上述三处单元测试 984 项通过；eslint、vue-tsc 通过 |

## 代码与 LAW 的出入

2026-12-28 复核，[引用写法](LAW.md#引用写法)已区分编辑中的名称、档案 ID 和带版本的协议 ID。[改名跟随](LAW.md#改名跟随)保留原文和更名记录，删除后同名重建不会接管旧引用。

2026-12-29 人类裁定三种内部链接统一允许锚点、禁止查询参数。原来的附件规则扩展到档案和协议，协议的版号要求不变。建议将[引用写法](LAW.md#引用写法)中分三类写后缀的条目改成『档案、附件和协议链接都可带 `#` 锚点，都不能带 `?` 查询参数。协议的锚点写在版号或 `/latest` 后面。』实现见[写法细则](AGENT-DESIGN.md#写法细则)。

## 待办

[全站待办](../../../TODO.md#稍后)维护界面验收进度。打开被引用档案的删除对话框时，引用列表版式已通过[人工验收](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1265-L1279)。

- [ ] 删除档案或附件前先检查引用。等待时入口禁用，失败时允许重试，拿到快照后再确认。分别检查无命中、仅正文、仅草稿、两者都有、只命中封面和多行命中。区分本地输入与云稿，确认取消后原项仍在。
- [ ] 在明暗主题和窄屏下核对命中项分组、档案跳转、原行号、封面标记、说明小字、危险操作和默认取消。更名、合并、删后同名重建不能把旧 ID 指向别的文件。
- [ ] 当前输入增删最后一个引用时同步检查侧栏和补全标记。机密完整版到公开删减版只算单向间接引用。分别核对封面、目录子树和被裁剪的正文。

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧 Markdown 手册（`docs-legacy/modules/content/markdown.md`）『业务引用』 | AGENT-DESIGN『写法细则』『改名跟随与引用历史』 |
| 旧草稿手册（`docs-legacy/modules/content/drafts.md`）『三类版本』『异步重放』『引用历史维护』 | AGENT-DESIGN『改名跟随与引用历史』『删除前的引用确认』；升级迁移归 `SID#1.4` |

## 2026-12-04 文档与遗留代码盘点

核对基线为 2026-12-04 22:30:23 +08:00（Asia/Shanghai），工作区起始提交 `52c936a0b2be980360c4834d95adfd517779b182`，与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的树相同，基线无未提交改动。本节静态核对 LAW、引用解析、路由、编辑器接线、数据库日志读取及相关测试。引用日志存量未查询。[全站待办](../../../TODO.md)

- 12 月 4 日核对的 `rewriteDraftReferences`、按批裁剪和改名回放属于当时的 STML 工作区。现行编辑器直接显示 ID，[更名记录](../../../../server/services/content/references/reference-journal.repository.ts)继续写入。`src` 和 `cover` 的[引用提取](../../../../packages/stml/src/reference-occurrences.ts)及[附件占用分析](../../../../server/shared/content/references/attachment-usage.ts)已有独立入口。

## 2026-12-11 引用回放兼容收尾

只读核对开发库 141 条、生产库 232 条有效引用历史和本地三份旧快照的 357 条保留记录。最早一份按对应版本的迁移规则离线转换 `changes` 后检查。795 个非空日志地址及开发、生产的 8 个非空封面地址均通过 STML 解析。

当时的回放回归覆盖跳过带编码斜线的源地址、继续匹配其他记录及保留查询和片段。旧回放实现与测试已退役。

## 2026-12-27 附件链接的查询参数

人类选择在编辑器报错，草稿保留原文，发布时拒绝附件查询串。适用于档案封面和两类正文卡片。锚点照常支持，旧正式版的历史核对和读取继续使用原绑定。[共享规则](../../../../packages/stml/src/id-references.ts) · [索引及发布回归](../../../../server/services/content/references/targets.repository.test.ts)

## 2026-12-29 统一内部链接的后缀

本次[裁定](#代码与-law-的出入)覆盖档案、附件和协议。[编辑器回归](../../../../app/features/content/stml/editor/inline-reference.test.ts)核对逐级选择、撤销和原位诊断。[卡片回归](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts)核对同一协议同一版的两处链接各自保留锚点。

旧内容卡迁移使用当时的 URL 模块。为免打包时混入现行解析器，[构建入口](../../../../scripts/migration/build.ts)从同一版的[引用解析快照](../../../../scripts/migration/frozen-content-card/packages/stml/src/references.ts.txt)取代码。快照取自 `81de0058`，已通过[原冻结摘要校验](../../../../scripts/migration/frozen.test.ts)。

## 纯 ID 引用

2026-12-15 切换到稳定 ID，保留更名记录和删除确认。当时用显示名替换源码的交互已由[12 月 26 日裁定](../2_STML/AGENT.md#2026-12-26-编辑器引用和附件拖放)取代。切换的隔离检查见[维护流程](../../../1_workflows/4_maintain/AGENT-DESIGN.md#统一-stml-内容引擎切换)。

## 2026-12-18 人类裁定

编辑器接受 `story://标题`，绑定后显示并存储 `story-id://稳定ID`。档案引用不支持版本标签，已有源码不迁移。名称变化不改目标身份。现行写法见[引用 LAW](LAW.md#引用写法)。

### 切换与复核记录

- 首次切换按源码范围与逐处绑定核对目标，旧日志有名称复用时阻止迁移。已被历史裁剪的日志不能单独证明当时的指向。隔离数据库验证了歧义阻断、中断续跑、签署材料、删除后同名重建和历史稿恢复。[隔离用例](../../../../scripts/verify/id-references.ts)
- 旧版曾在刷新时再次恢复历史正文，覆盖第一次恢复后的编辑。隔离 Chromium 修复复测覆盖自动保存、手动保存、前进后退、已有草稿、另页持权、修订冲突和读取失败。协议恢复只消费一次意图，后续普通保存继承恢复来源。[草稿会话](../1_drafts/AGENT-DESIGN.md#档案和协议共用的草稿会话)
- 旧版舍弃草稿曾被正式版的失效引用拦住。隔离 MySQL 专项当时通过 21 项。现行[舍弃测试](../../../../server/services/content/kinds/story/draft.service.test.ts)要求核对正式版的源文和绑定，恢复原文后仅索引当前有效目标。普通存稿同样允许无效输入。
- 多处引用交换、撤销及重做曾在 CodeMirror 事务中定向复核。需在实际输入法和浏览器操作下再看当前版本的选择与撤销，见[编辑走查](../AGENT.md#编辑与阅读走查)。
