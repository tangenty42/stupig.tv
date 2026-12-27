# AGENT-DESIGN：蠢猪档案的总体实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：档案板块各子目录共用的入口、权限判定、机密内容机制和通知；各子目录的实现写在子目录的 AGENT-DESIGN
- 对应 LAW：[SID#2.4.LAW](LAW.md)

## 入口

| 位置 | 内容 |
| --- | --- |
| `server/trpc/routers/content.ts` | 档案板块全部 tRPC 接口 |
| `server/services/content/kinds/story/story.service.ts`、`server/services/content/attachments/uploads/upload.service.ts` | 分别提供档案列表与正文、附件下载签名 |
| `server/services/content/versions/`、`drafts/`、`stml-version.ts` | 版本选择与缓存修复、共用草稿和租约、完整与公开 AST |
| `server/services/policy-store.ts`、`server/services/content/kinds/legal/policy-admin.service.ts` | 协议版本选择、发布、冻结与发布历史，签署规则归[账号](../1_accounts/AGENT-DESIGN.md#协议与本人决定) |
| `server/services/content/` | `kinds/` 各管档案和协议，`references/` 管目标校验、索引和删除影响，`attachments/` 管工作区、上传、图片和读取。对象退役、预热与扫描入口仍在上层目录。详见[领域对照](../AGENT-DESIGN.md#源码与领域对照) |
| `server/shared/content/`、`server/shared/content-*.ts` | 前后端共用的内容类型、引用、附件和投影工具 |
| `packages/stml/src/`、`server/shared/content-story-html.ts`、`server/shared/content-html-view.ts` | STML 解析与编辑诊断、业务校验、按查看权限投影正文 |
| `app/pages/story/`、`server/shared/content/story-path.ts` | 档案列表、详情、编辑页面及前后端共用的路径生成函数 |
| `app/components/MyContent/Html/`、`app/components/MyContent/Stml/Editor.vue` | STML 正文、草稿预览和编辑器 |
| `app/features/content/` | `stml/` 下包含 STML 编辑及预览，附件、上传和图片编辑分别见 `attachments/`、`uploads/`、`image-editor/` |

## 实体与版本

`content_entries` 保存稳定 ID 和类型。`content_versions` 保存源码、元信息和双 AST，同一实体只有一个空版号的草稿。档案正式版提交后递增版号并收回上一版，协议保留已发布的版本。详情按实体和版本关联读取。档案业务附表继续承载命名空间版本、统计等档案能力，草稿附表承载租约及请求回执。

`content_references` 按源码版本保存稳定目标、版本选择和公开可见性。改名只更改目标自身和更名记录。原有 ID 保持不变，同名重建不会接管旧引用。草稿保留原始输入，只有当前能确认的合法引用进入索引。发布时重新严格校验，详见[引用](3_references/AGENT-DESIGN.md)。

## 权限判定

权限的含义和比较方式见 [SID#2.1.AGENT-DESIGN](../1_accounts/AGENT-DESIGN.md#权限判定)。级别按高低比较，所以 `full` 包含 `private_read`，管理员恒为真。

| 判定点 | 要求 | 位置 |
| --- | --- | --- |
| 草稿、附件管理、上传、删除影响、图片编辑器等写接口 | 档案要求 `story_access:full`，协议要求 `policy_access:full` | 按所属事项校验权限 |
| 档案草稿和协议草稿、协议发布及取消定时发布 | 在事务里加锁重读用户、会话、令牌，再查所属类型的 `full` 权限 | `draft-auth.service.ts` 的 `require_draft_actor` |
| 附件操作 | 在事务里重读用户，查 `full` | `workspace-auth.service.ts` 的 `require_workspace_actor` |
| 档案列表、正文与附件读取 | 摘要公开，正文和附件按当前查看权限投影，原图另行鉴权 | [附件读取](6_access/AGENT-DESIGN.md) |
| 协议阅读与附件 | 公开读取受版本生效和冻结引用范围限制，管理读取按协议权限 | [协议管理](../3_admin/AGENT-DESIGN.md) |

路由层检查请求时的身份。写操作在服务层事务里重读数据库，防止检查后权限被撤销。协议写入先锁定事项，再复核会话和权限。编辑器持有效租约保存草稿，版本页发布前必须结束编辑租约。发布命令重放也要复核身份。

## 机密内容

| 对象 | 机制 | 位置 |
| --- | --- | --- |
| 正文 | STML 的 `<good>…</good>` 可在块内或行内使用，也可嵌套 | [档案 STML](2_STML/LAW.md#档案-stml) |
| 正文对没有权限者 | 服务端输出占位节点，界面显示『你无权查看此处的机密内容』。解析错误使正文无法安全投影时，服务端不给出公开正文 | [正文投影](../../../server/shared/content-html-view.ts) |
| 附件 | 档案按路径和旧私密标记判断，协议另有版本目录 | [附件工作区](4_attachments/AGENT-DESIGN.md) |
| 附件对没有权限者 | 档案机密附件保留名称，链接按可读性给出。删减版使用独立公开文件，唯一原件仍须原图权限 | [读取授权](6_access/AGENT-DESIGN.md) |
| 摘要 | 元数据公开，封面按可公开展示的图片选择 | [档案展示](0_stories/AGENT-DESIGN.md) |

详情接口给出按查看权限生成的正文节点。`representation_version` 基于查看者拿到的内容计算，因此公开正文和有权查看的正文各有对应的版本标识。[详情服务](../../../server/services/content/kinds/story/story.service.ts)

公开正文查询读取 `ast_public`。缓存格式、解析器版本或源码版本失效时，从源码重建并仍按公开权限投影，解析失败时不返回正文。附件与条目目标在读取时重新鉴权。协议附件还要求由已经生效的具体版本引用并通过冻结检查。

附件目录同理，带 `viewer_key`：`<用户 id 或 anon>:<是否可读机密>`（`attachment-workspace.service.ts`）。前端只在 `viewer_key` 相同、新快照的版本又更旧时丢弃新快照；查看者或权限一变，就无条件采用新的投影（`app/features/content/attachments/model.ts`）。

## 通知

档案的变化经 `content_sync_outbox` 送达，机制见 [SID#2.5.AGENT-DESIGN](../5_operations/AGENT-DESIGN.md#content_sync_outbox)。各子目录在自己的事务里写 outbox，资源名如 `content_story:<id>`，写在各子目录。

## 已退役的接口

`createStory`、`updateStory`、`deleteStory` 及其旧页升级提示已退役。档案的创建、修改、删除走云端草稿，见 `1_drafts`。

## 下放给子目录的规则

| 规则 | 写在 |
| --- | --- |
| 附件操作立即生效、不随草稿发布 | `4_attachments` |
| 机密附件对没有权限者列出名字但打不开 | `4_attachments`、`6_access` |
| 机密内容原处留『无权查看』提示 | [`2_STML`](2_STML/LAW.md#档案-stml) |

## 验收标准

| 条目 | 测试 |
| --- | --- |
| STML 机密元素的解析和公开投影 | `packages/stml/src/core.test.ts`、`server/shared/content-html-view.test.ts` |
| 访客拿到的正文里机密内容已换成占位，`private_readable` 为 false | `server/services/content/kinds/story/story.service.test.ts` |
| 只有『机密可读』的人不能做附件操作，涉及机密目录时也一样 | [创建机密目录](../../../server/services/content/attachments/workspace-command.service.test.ts#L459) · [将公开文件移入机密目录](../../../server/services/content/attachments/workspace-command.service.test.ts#L502) · [将文件设为机密](../../../server/services/content/attachments/workspace-command.service.test.ts#L927) |

## 2026-12-16 · 共用编辑工作区

协议管理列表通过 useSyncedData 订阅 `policies:all`，按当前页重新查询，临时读取失败沿用共享重试策略。首次创建和舍弃协议草稿时，在同一事务内写入刷新事件以更新「有草稿」标记。已有草稿的正文修改不触发列表刷新。

协议详情和编辑页首次请求时保留返回按钮，只在等待数据的区域显示 MyLoading。协议读取、正文和当前版回答统计临时失败后自动重试，等待间隔从 5 秒逐步延长到 60 秒。历史版回答统计支持手动重试。恢复联网或收到协议事件时可提前刷新，编辑器只在正文就绪后申请编辑权。公开协议的 404 不定时重试。

档案和协议编辑页头从当前草稿的 YAML 元数据读取标题。缺失或校验失败时标题显示「—」，不沿用旧元数据。正文错误不影响有效的页头。协议编辑页始终显示事项标识和草稿卡片的标签，协议类型排在第一位。

[工作区](../../../app/components/MyContent/EditorWorkspace.vue) 接受编辑规格、工具栏与页头数据、EditorCommands、附件面板和上传适配器。规格见 [editor-config](../../../app/features/content/editor/editor-config.ts)，运行状态见 [editor-messages](../../../app/features/content/editor/editor-messages.ts)。业务提供发布、舍弃等具体命令，浏览器快捷键与导航确认由 [draft-leave](../../../app/features/content/drafts/draft-leave.ts) 协调。切换编辑会话时更新 `historyKey`，清除旧的插入位置和撤销历史。同一草稿重新取得编辑权时保留目录展开和粘贴命名，切换面板或目录时关闭命名框。

编辑器自动保存草稿，保留保存快捷键。档案两种预览和协议预览遇到致命错误时均停止渲染，使用控制台共用的错误提示。共用诊断使用 E/W，档案专用规则使用 SE/SW，协议专用规则使用 LE/LW。询问摘要缺失为 LE01，适用范围无效为 LE02，正文无有效内容为 LE05。旧 suppress 注释中的 W02、W03、W04、W09、W47 仍映射到对应的档案警告。

[协议解析](../../../server/shared/policies.ts) 的 publicationOrigin 仅用于编辑诊断和新发布校验。预览与提交都经 [发布状态查询](../../../server/services/content/kinds/legal/policy-admin.service.ts) 验证实际目录语义。历史缓存重建沿用原校验口径。版本证据覆盖全空间，公开交付仍取对应有效版本的引用子集。

[共用工作区的裁定与验收](AGENT.md#2026-12-16--编辑工作区复用)记录历史范围。未完成的[交互走查](AGENT.md#编辑与阅读走查)按现行页面复核。

## ContentKind 与扩展入口

[共享定义](../../../server/shared/content/kinds.ts) 以 STML 的 ArchiveKind 为类型来源。PolicyKind 只表示协议内部分类。权限字段指明服务端要核验的授权项，能力本身不授予权限。编辑器由 EditorWorkspace 注入规格，引用作用域单独传字符串 ID，未发布时允许为空。

| 入口 | story | legal |
| --- | --- | --- |
| 编辑、预览 | 编辑及两种读者投影，可编辑标签、封面、轮播 | 编辑和公开预览，使用协议 Front Matter 和标签白名单 |
| 附件 | 直接目录，机密与删减仍查权限 | current 可写，发布后冻结为 vN，系统目录只导航 |
| 引用 | 可引用其他档案和本篇附件，发布时阻止自引 | 可引用协议和本协议附件，引用协议需写明版号或 `/latest` |
| 发布 | 档案首次发布与更新 | 先预览再确认，排期、撤销、恢复及确认批次由协议服务处理 |

协议需要重现当时的签署正文与附件。附件目录按发布版本冻结。协议引用保留作者写入的数字版号或 `/latest`，后者在读取时解析为当前生效版，不回写已签署的正文。协议正文只有公开投影，现行语法白名单排除了机密内容和轮播。语法限制见 [core](../../../packages/stml/src/core.ts)、[Front Matter](../../../packages/stml/src/front-matter.ts) 和 [版号规则](../../../packages/stml/src/id-references.ts)。协议决定、撤回与账户状态仍由 policies 处理。

运行参数统一由 [app-settings](../../../config/app-settings.yaml) 生成。app.content.draft 管公共保存和租约，attachment 管全路径字节上限、重名后缀、工作区、传输、读取、图片和删减。kinds.story 中标题、标签、摘要、封面和正文均按 UTF-8 字节计。kinds.legal 的标题、询问摘要、变更说明、正文和 scope 各字段沿用 Zod 字符串长度。数据库上限保留在 Schema。档案和协议的编辑器及草稿 API 统一用 `source` 表示 STML 源码，对应 `content_versions.source`。公开档案详情的 `html` 只包含按权限生成的展示内容。

### 诊断、引用与协议版本

工作区、编辑器、预览、附件面板和草稿、原件权限入口都要求明确的 Kind。引用作用域由工作区传入字符串 entryId，新档案传 null。图片任务按锁定的工作区 Kind 核验原图权限。编辑器按 [诊断表](../../../app/features/content/editor/diagnostics.ts) 选择实现，新增 Kind 时 TypeScript 会检查是否遗漏。档案检查机密、资源和标题引用，协议检查合法标签，并合并协议类型要求的摘要、范围和发布地址诊断。原件读取使用 access 与 originalRead 组合，服务端独立核权。发布流程由各业务服务实现，能力表没有发布开关。

[引用校验](../../../server/services/content/references/targets.repository.ts) 显式区分 kind、phase、privateRead。协议发布要求显式传入 inventory 附件快照，无附件时传空数组。草稿和档案发布不接收快照。选择档案时，`story://标题` 是补全过程中的输入，选定后写 `story-id://稳定ID`。直接保存未完成输入只存原文，见[编辑显示](2_STML/AGENT-DESIGN.md#特殊引用的编辑显示)。附件占用分析共用 STML 解析结果，删除预检先查 Entry 的实际类型。版本选择条件在 [selection](../../../server/services/content/versions/selection.ts) 中统一。

协议创作使用当前 YAML 限制。新建模板先按字段上限缩短示例，整篇仍然超限时改用精简模板。sourceMaxLength 最低 99 个字符，以容纳带完整 scope 的精简模板。parse_policy_draft 保留可修复的错误，parse_policy_stml 在发布前拒绝错误。发布说明先去除首尾空白，沿用原发布接口有效上限 1000 字符。配置 Schema 限制可配置范围。历史读取用 stored_policy_text 检查结构，重建证据用 parse_stored_policy 按 STML 原格式上限解析，不套用新创作限额。已经发布的版本重新编辑后再次发布须符合现行规则。

### 接入第三种内容

1. 先核对数据库 kind 枚举、查询列宽、版本生效规则、权限和引用协议，按需新增迁移。历史脚本和哈希保持冻结。
2. 在 STML 增加 Kind、Front Matter、标签、卡片和版号约束，验证解析、补全、格式化试算及公开渲染。若允许被引用，还要补显示协议、ID 协议和路由。
3. 在共享表声明能力、在诊断表登记实现，在 YAML 和 Schema 添加运行参数，再执行 `pnpm settings:generate` 与 `pnpm settings:check`。
4. 在 app/features/content/kinds 和 server/services/content/kinds 添加业务实现，组合 editor、drafts 和 attachments。服务端按数据库事实核对权限、所有者和发布条件。补齐工作区查找、引用检索、发布与读者投影，再接路由和组件。
5. 扩展 Kind 矩阵、手动保存与撤销测试，验证草稿重连、版本和授权。引用查找接口传 kind，扩展时要同步更新服务端输入枚举并拒绝未知类型。
