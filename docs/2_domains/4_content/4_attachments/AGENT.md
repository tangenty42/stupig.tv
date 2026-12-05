# AGENT：附件的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了附件列表、上传受理、resolve dialog 的代码；运行了附件相关组件测试和单元测试
- 实现设计：[SID#2.4.4.AGENT-DESIGN](AGENT-DESIGN.md)

## 人类裁定

| 原话或要点 | 落实 |
| --- | --- |
| 2026-11-22：机密状态操作不受是否继承限制；仅删除后缀时提示 | 菜单按自身标记决定可执行的动作。按 [LAW](LAW.md#设为机密--取消机密)，取消机密或文件夹改名移除 `.good` 后，仍继承机密才提示；实际状态或删减版关系有变化仍走原确认流程 |
| 机密附件的名称可见，“就这样” | 现状 |
| 『机密可读』不能做任何写操作 | 现状 |
| 文件夹改名加上、去掉 `.good` 都要提醒 | 已改代码，见下 |
| 删除不可撤销、名称按字节计，“就这样” | 现状 |
| 上传 items 自带的 `.good` 保留生效 | 现状 |
| resolve dialog 共用 item 组件，按原因每组选一种处理方式 | 现状 |
| 无权时右键空白处显示浏览器原生菜单 | 现状 |
| 「报错」改名为「只重试」 | 已改代码，见下 |
| 文件夹上传冲突按原因分组，列出整个文件夹，出问题的标红 | 已改代码，见下 |
| dialog 底部按钮改为「提交」 | 已改代码，见下 |
| LAW 改为：同一文件夹里有 `X.good` 时 `X` 是公开的删减版；操作会改变机密状态时都要提示 | 已改代码，见下 |
| 人类写了正式 [LAW](LAW.md)，Agent 审查通过 | 草稿已删除 |
| 警告从冲突里单列，只复用 resolve dialog 的组件；任何改变机密状态的操作（含显式设为机密、取消机密、上传）都弹机密状态变更确认，一棵文件树列出全部变化 | 已改代码，见下 |
| 2026-11-23：通过图片编辑器显式保存为「删减版」时，该图片不应再有机密状态变更提示 | 保存确认已说明该图将公开。受理时核对最终落点，仅省略这张同名公开删减版的重复提示 |
| 2026-11-24：执行『设为机密』或『取消机密』时，直接选中项符合操作意图的机密状态变化免于重复确认。目录子孙和其他项目的连带变化仍需确认 | 已实现，待人工验收。删减版关系变化继续列入确认，图片编辑显式另存同名公开删减版按原有规则处理 |
| 2026-11-24：将弹窗改名为『附件状态变更确认』 | 弹窗、读屏标签、服务端提示和 [LAW](LAW.md#附件状态变更确认) 使用同一名称。确认涵盖机密状态与删减版关系 |
| 2026-11-23：UI-I05 结果待确认时，重试按钮统一叫「重试」，正文简短说明 | 已修改附件命令、上传受理和上传传输的简短提示。失败会话显示「重试」，主动暂停可「继续」。沿用现有命令请求编号和上传会话。已验收 |
| 2026-11-23：UI-I06 的「复制 Markdown」成功后弹出「已复制 Markdown」 | 已接在剪贴板写入成功之后，失败沿用错误提示。已验收 |
| 2026-11-24：复制 Markdown 时静默跳过没有符合条件直属文件或图片的文件夹。有生成结果且剪贴板写入成功时只提示「已复制 Markdown」。没有生成结果时不写剪贴板、不提示。拖入仍保留空文件夹提示 | 批次 1 的补充裁定，已验收。剪贴板写入失败仍有提示 |
| 2026-11-23：UI-I06 的图片编辑保存成功时直接更新附件列表，失败时给提示 | 已裁定，沿用现有反馈方式 |
| 2026-11-24：UI-I06 的下载和打开新标签交给浏览器反馈，站内不弹成功提示 | 已裁定，沿用现有反馈方式 |
| 2026-11-24：UI-B09 批量附件操作完成后更新附件列表，跳过、自动编号或文件名清洗不另显示结果摘要 | 已裁定，沿用现有反馈方式 |
| 2026-11-24：普通替换的待处理行显示『替换』，图片编辑覆盖显示『图片替换』 | 已验收。准备项和上传会话都标识图片覆盖，悬停提示使用同一前缀。前缀使用 `text-primary`，失败说明仍为红色 |
| 2026-11-24：图片编辑普通另存和另存为删减版的待处理行显示『图片另存』 | 已实现，待人工验收。准备项和上传会话按图片另存意图显示同一主题色前缀，悬停提示使用相同文案 |
| 2026-11-24：冲突处理弹窗的处理方式下拉框改为 PrimeVue 小号 | 已实现，待人工验收 |
| 2026-11-24：移除新建文件夹、重命名、粘贴命名、替换和移动弹窗底部的『取消』 | 已验收。X 和遮罩沿用关闭状态和清理流程，点遮罩仍可能触发主列表的点外清选 |
| 2026-11-24：移动弹窗的单选可直接切换到任意有效目录 | 已修复，待人工验收。换选与目录层级无关，提交使用最后选中的目标 |
| 机密为琥珀色锁上的锁，删减版为蓝色打开的锁；列表、上传行和正文渲染都要一致 | 已改代码，见下 |
| 2026-11-22：目录重名不算冲突，只针对文件类 item 提起冲突 | 已改代码，见下；LAW 已补全三种方向 |
| 2026-11-22：新建目录遇同名保持原表现（重名则按钮 disable） | 已改代码：确定按钮对同名文件或目录都禁用，服务端仍有冲突兜底 |
| 2026-11-22：改名/移动目录撞同名目录走合并；合并时内部文件撞名按冲突处理 | 已改代码：目录合并、子项按普通 item 规划，被跳过的子项留在原目录 |
| 2026-11-22：冲突处理弹窗的处理方式下拉框恢复 PrimeVue 默认尺寸 | 已改代码 |
| 2026-11-22：彻底根除 resolve dialog 的「其余 N 项无错误」分组 | 已改代码：弹窗与契约都不再带无冲突项目 |
| 2026-11-22：彻底移除冲突处理弹窗里「其余 N 项无错误」分组。`Resolve.vue` 只渲染冲突分组，删掉 `valid_targets` 驱动的树；`BATCH_REJECTED` 契约、上传受理和附件命令都不再下发 `valid_targets`，`valid_count` 保留，仅用于判断整批是否只有一项以去掉「跳过」 | `Resolve.nuxt.test.ts` 新增「只列冲突项、不出现无错误分组」回归并改掉原双树用例；全量 app/server 单测 2199 项通过；typecheck 只剩既有 `browser-upload.test.ts` 错误；变更文件 eslint 通过 |
| 2026-11-22：文件夹上传合并后，成员文件重名同样可选「自动编号」…… 该决定曾被同日后续裁定回退，最终确认保留，见下 | 已确认 |
| 2026-11-22（最终）：成员文件重名可选「自动编号」。此前追查「没有自动编号选项」时曾误判为旧逻辑残留而回退，实际是回退引入了缺陷。现在上传受理与附件命令的目录合并都把成员/子项当作普通条目解析：`allowed` 保留 `suffix`，成员名称策略不再强制 `name_conflict`/`reserved` 为 `fail`。编号只改这一个文件（`album/a.txt` → `album/a_1.txt`），文件夹结构、其余成员相对路径和其他文件的属性都不变。`reserved` 仍按冲突处理（不并入 `name_conflict`），编号选项对 `reserved` 同样可用 | `upload-publication.service.test.ts` 覆盖成员冲突 `allowed` 含 `suffix`、合并文件夹内成员编号；`workspace-command.service.test.ts` 覆盖合并子项编号（只改该子项、同批其他文件不变）与跳过时子项留在原目录；全量 app/server 单测 2201 项通过；变更文件 eslint 通过 |

## 落实与验证

| 改动 | 验证 |
| --- | --- |
| `Workspace.vue` 文件夹改名涉及 `.good` 时显示提醒 | 组件测试通过 |
| 2026-11-22：[复制和插入 Markdown](AGENT-DESIGN.md#复制和插入-stml)共用引用生成；选区包含文件夹时统一选择展开方式，编辑器跟踪等待选择期间移动的落点 | 定向单测 186 项、组件测试 45 项通过；未跑浏览器验收 |
| `attachment_privacy` 判定删减版；`finish_namespace_change` 重算 `is_private`；上传受理按公开受理删减版名 | 新增单元测试；单元测试 1328 项通过 |
| 服务端 `privacy-confirmation.ts` 在附件操作和上传受理中判定机密状态变化，未确认时返回 `PRIVACY_CONFIRMATION`；客户端 `PrivacyConfirm.vue` 列出变化，「继续」带 `privacy_digest` 重交；删除了客户端预测 `privacy-effects.ts` 和各对话框里的提示 | 新增 2 项服务端测试，原有服务端测试改为先确认再提交；`pnpm exec vitest run --project app --project server` 2098 项通过，4 项失败为无关的 `[trpc].test.ts`（环境）和 markdown `language.test.ts`；`MyContent` 组件测试 64 项通过；eslint 通过 |
| `upload-admission.service.ts` 逐个报出文件夹内的问题，并返回 `group_targets`；全选跳过时跳过整个文件夹 | 新增 2 项服务端测试，56 项通过 |
| `Resolve.vue` 在每组列出整个文件夹；`list-model.ts`、`Card.vue` 把冲突的文件行标红 | 新增组件测试；`MyContent` 组件测试 65 项通过 |
| 2026-11-22：冲突机制改为目录重名不算冲突。上传受理的文件根检查只对文件行提起冲突，同名的已有目录改为合并（文件进入已有目录）；`workspace-command.service.ts` 的改名/移动/设为机密把目录移到同名目录位置时合并，子项按普通 item 规划（重名文件仍报 `name_conflict`，重名子目录递归合并），被跳过的子项留在原目录，源目录清空后才删除；合并掉的目录通过 `finish_namespace_change` 的 `folder_moves` 让正文引用跟随，不变成删除提示；新建文件夹保持服务端冲突兜底，前端确定按钮在目标已有同名目录或同名文件时禁用。前端 `project_workspace_commands` 对目录合并跳过预计投影，等回执替换整棵树。`Resolve.vue` 的下拉框恢复 PrimeVue 默认尺寸 | `workspace-command.service.test.ts` 新增合并、合并内文件冲突、移动合并、引用跟随、目录撞文件、新建目录冲突回归；`upload-publication.service.test.ts` 把同名目录上传改为合并；`workspace-model.test.ts` 与 `Workspace.nuxt.test.ts` 覆盖合并投影与新建目录禁用；服务端 content/shared 712 项、前端 attachments/uploads 235 项、`MyContent` 组件测试通过；变更文件 eslint 通过 |
| 2026-11-22：待处理项位置与预计状态。`workspace-model.ts` 的 `project_workspace_rows` 把准备中的上传行按目标路径挂到已存在的目录；目标目录尚不存在（目录上传受理前、新文件夹未同步到）时按路径逐级合成 `pending-folder:` 目录行（无 node、不可编辑、始终展开），不再在根目录显示带 `/` 的整条路径。replace/redact 准备阶段即隐藏原文件、取消后原样恢复；新增 `workspace_deepest_folder_id` 与 `project_workspace_commands`。`panel.ts` 为待处理行自动展开最深已存在祖先目录及其上级，改名/移动命令在发出后立即按预计目录与名称投影（含文件夹子孙），收到成功回执采用服务器结果，`BATCH_REJECTED`、`PRIVACY_CONFIRMATION` 及其他明确 4xx 拒绝立即回到原位置原名，结果未知时保留预计状态并在行上标记『结果待确认』、沿用原 `request_id` 重试。`admission.ts` 的准备项携带 purpose/source/replacement 以支持替换隐藏。合成目录行与待处理项同组，不能与普通项混选，右键无菜单 | `workspace-model.test.ts`、`panel.test.ts` 新增投影、展开、合成目录、替换、结果待确认回归；单元 142 项、`MyContent` 组件测试 53 项通过；nuxt typecheck 仅剩既有 `browser-upload.test.ts` 类型错误；变更文件 eslint 通过 |
| `Resolve.vue` 选项「只重试」，按钮「提交」 | Resolve 组件测试 13 项通过；eslint、vue-tsc 通过 |
| 服务端下发 `is_redaction`，`presentation.ts` 按机密、删减版、公开三种出图标和颜色；`PrivacyConfirm.vue` 显示变化前后的标记；上传行用 `attachment_upload_privacy` 判定删减版；正文卡片和图片标条改配色（见 [SID#2.4.2.AGENT](../2_STML/AGENT.md)） | markdown 与 attachments 单元测试 401 项通过（含新增上传行判定）；`MyContent` 组件测试 64 项通过；eslint 通过；typecheck 只剩 3 个已有错误 |
| 2026-11-23：列表“+”菜单和文件夹右键菜单共用 `attachment_add_menu_items()`；上传准备中禁用上传和上传文件夹，但仍可新建文件夹，根目录“+”按钮继续整体禁用 | `list-interaction.test.ts` 16 项、附件 List/Workspace 组件测试 39 项通过；定向 ESLint 与 `git diff --check` 通过 |
| 2026-11-23：UI-B06 上传准备行在单文件错误为空时显示整批受理错误。正文和悬停提示共用失败文案 | Workspace 和 Card 的 49 项组件测试通过，覆盖原因回退、单文件错误优先、无原因时的简短文案，以及受理错误清除后恢复进度 |

2026-11-24 批次 5 核对直接操作豁免和整批回滚。覆盖目录子孙、其他项目、删减版关系及被跳过条目的连带变化。见[机密确认验收](../../../TMP-UI-AUDIT.md#批次-5-验证)。

## 待办

[全站待办](../../../TODO.md#稍后)维护附件界面的验收进度，逐项结果见 [UI 审查清单](../../../TMP-UI-AUDIT.md#填写与验收约定)。本领域的典型场景如下。

| 场景 | 核对点 |
| --- | --- |
| 文件夹上传重名 | `pnpm dev` 下上传一个含重名文件的文件夹，查看冲突弹窗 |
| 『附件状态变更确认』 | 在 `x.good` 文件夹里放 `a.jpg`，再上传或改名出 `a.jpg.good`，应先弹 dialog；显式设为机密或取消机密时，直接选中项的预期变化不弹框，目录子孙及其他项的连带变化仍列出，点『继续』后才执行 |
| 附件状态图标 | 列表、上传中的行、确认 dialog 里机密为琥珀色锁上的锁，删减版为蓝色打开的锁 |

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧工作区手册（`docs-legacy/modules/content/workspace.md`）导言、『名称与目录』 | LAW『改名』『设为机密 / 取消机密』；AGENT-DESIGN『细则』（节点树、节点版本、名称比较键） |
| 旧工作区手册『并发与预约』 | LAW；AGENT-DESIGN『提交与回执』『冲突 resolve』 |
| 旧工作区手册『批量与 resolve』 | AGENT-DESIGN『冲突 resolve』。已过时：“已有删减版”冲突和「重试」按钮，现为「提交」 |
| 旧工作区手册『列表交互』 | LAW『附件列表』『删除』；删除前的引用检查归 `SID#2.4.3`。已过时：同一行删减版的蓝色标记和单独删除删减版 |
| 旧上传手册（`docs-legacy/modules/content/uploads.md`）『接入与文件类型』 | LAW『上传』；AGENT-DESIGN『细则』『上传限额』 |
| 旧上传手册『统一对象校验与摘要存储』『会话流程』『暂停、继续与重新选文件』『替换与发布衔接』 | AGENT-DESIGN『上传协议』；替换规则在 LAW『替换』 |
| 旧上传手册『清理与验证』『上传耗时与资源观测』 | 清理归 `SID#2.4.7`『各后台任务』；观测归 `SID#2.5`『后台状态』；测量数据是历史 |
| 两份手册的『源码与验证』 | AGENT-DESIGN『入口』 |

## 2026-12-04 文档、注释和遗留代码盘点

- 核对基线：2026-12-04 22:34:34 +08:00（Asia/Shanghai）；工作区提交 `52c936a0b2be980360c4834d95adfd517779b182`，初始无未提交改动。与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的文件树相同。
- 核对范围：附件与档案总则的文档、详情页和编辑页的附件工作区、复制及拖放、受理和分片协议、tRPC 路由、Nitro 插件、配置、账本和迁移、测试及维护脚本。仅做静态核对，未运行上传、查生产数据库或验证对象存储。[全站待办](../../../TODO.md)

### 附件上传的闲置入口

- **可清理的单件受理入口。** [upload-session.service.ts:155–172、315](../../../../server/services/content/upload-session.service.ts#L155) 的 `begin` 未被应用、脚本或测试调用。公开的 [`beginUploadBatch`:45](../../../../server/trpc/routers/content.ts#L45) 走 [upload-api.service.ts:57–62](../../../../server/services/content/upload-api.service.ts#L57) 的 `admit_upload_batch`，分片阶段才调用 `initialize`。动态的 `uploads[operation]` 仅接受 `get`、`initialize`、`resume`、`seal`、`cancel`。[会话 API:81–104](../../../../server/services/content/upload-api.service.ts#L81) · [浏览器运行时:270](../../../../app/features/content/uploads/runtime.ts#L270)。可删除 `begin` 和只随它生效的工厂参数，保留现行 schema 与批量受理对单文件大小及会话过期的校验，回归受理重放、续传和替换。
- **可清理的旧分片写入和发布函数。** [transfer-session.repository.ts:158、197](../../../../server/services/content/transfer-session.repository.ts#L158) 的 `record_transfer_part` 和 `complete_transfer_in_transaction` 的消费者仅是 [同仓库单测:3](../../../../server/services/content/transfer-session.repository.test.ts#L3)。实际续传、封口、采用走 [upload-session.service.ts:208、275、309](../../../../server/services/content/upload-session.service.ts#L208) 和 [upload-session.repository.ts:108、133](../../../../server/services/content/upload-session.repository.ts#L108)，承载分片授权核对和采用回执。可在验证现用路径后删除两函数及专测。`accept_transfer`、`claim_transfer`、`verify_transfer_attempt` 和会话、尝试、分片表仍在用，存储盘点和测试环境清理也读这些表。[受理:199](../../../../server/services/content/upload-admission.service.ts#L199) · [存储审计:124–132](../../../../server/services/storage-audit/repository.ts#L124) · [开发库清理:99](../../../../scripts/content/reset-dev.ts#L99)
- **可清理的旧句柄键函数。** [upload-file-handle.ts:17–24](../../../../app/features/content/uploads/upload-file-handle.ts#L17) 的 `upload_source_handle_key` 生成 `<story_id>:item:<item_id>`，只有定义。现行运行时用 `<actor_id>:<scope_id>:session:<session_id>` 读写 `handleStorageName` 指定的 IndexedDB，仍支持刷新后恢复、句柄无权时重选文件。文件顶部的 `GoldenRetriever` 容量说明来自已替换的方案，现行依赖与调用中无 GoldenRetriever。可删旧键函数并给历史说明补适用时期，保留作者原话、现行键和 IndexedDB 内容。[运行时:52–90](../../../../app/features/content/uploads/runtime.ts#L52) · [配置:80](../../../../config/app-settings.yaml#L80) · [刷新续传用例](../../../../tests/e2e/content-upload-resume.spec.ts)
- **可随 STML 清理的旧复制分支。** [drag.ts:69–74](../../../../app/features/content/attachments/drag.ts#L69) 的 `content_selection_markdown` 只由 [旧序列化单测:177](../../../../app/features/content/attachments/drag-transfer.test.ts#L177) 调用。现行复制、拖入共用 [markdown-action.ts:12](../../../../app/features/content/attachments/markdown-action.ts#L12) 的 `content_selection_html`，上传后由 [editing.ts:420](../../../../app/features/content/editing.ts#L420) 插入 HTML；仍需保留公用的选区展开、去重和轮播分组。`content_attachment_markdown` 与 `content_folder_markdown` 另被旧编辑器补全引用，清理应与 [STML 领域](../2_STML/AGENT.md) 的旧补全核对一起做。[旧补全:139、149](../../../../app/features/content/markdown/editor/completions.ts#L139) · [现用 STML 补全:23](../../../../app/features/content/markdown/editor.ts#L23)

### 附件兼容行为与待裁定

- **历史会话和回执的保留期各不相同。** [workspace.repository.ts:122–151](../../../../server/services/content/workspace.repository.ts#L122) 对附件命令和上传受理重放有效回执，无 `refresh` 时仍走保守通知，截断的旧确认回执仍给 409。命令回执有效期为 [配置:71](../../../../config/app-settings.yaml#L71) 的 24 小时，过期后 [后台:42–45](../../../../server/services/content/command-receipts.service.ts#L42) 只压缩结果，保留指纹和请求编号以防重复执行。完成的上传会话仍可直接查询或重复采用，[upload-session.service.ts:79、300–311](../../../../server/services/content/upload-session.service.ts#L79) 会读取旧发布回执，无 `refresh` 时同样补发通知。[旧回执测试:600、762](../../../../server/services/content/workspace-command.service.test.ts#L600) · [完成旧会话的测试:646](../../../../server/services/content/upload-publication.service.test.ts#L646)。退役旧格式解析前分别确认仍可重放的两种账本中没有旧形状，或先迁移旧值并验证重放。完成会话仍可读取，单凭 24 小时不足以退役。
- **旧传输模式仍有数据约束。** [transfer-session.repository.ts:9–22、138、180–187](../../../../server/services/content/transfer-session.repository.ts#L9) 留有 `copy`、`restore`、`legacy_public`、`legacy_private` 与非上传任务的 SHA 校验，当前受理只写 `upload`、`aliyun`。[基线 SQL:379–388](../../../../migrations/20261204051200_baseline.sql#L379) 仍保留这些枚举，[工作区预约:97–108](../../../../server/services/content/workspace.repository.ts#L97) 与 [存储审计:124–132](../../../../server/services/storage-audit/repository.ts#L124) 仍查询共享账本，[收尾清理:111](../../../../server/services/content/upload-lifecycle.service.ts#L111) 明确跳过旧位置。若要简化，先核对各操作、位置、状态的行数及清理中的 attempt、对象版本和历史恢复点，明确清理或保留归属后再变更 schema。现有基线与已冻结迁移仍用于升级验证。
- **旧纯路径拖放解码已退役。** #94 按裁定移除了旧标签页发送纯路径的兼容分支。现行 JSON 拖放及无效数据拒绝由定向回归覆盖。 [拖放实现](../../../../app/features/content/attachments/drag-transfer.ts) · [拖放测试](../../../../app/features/content/attachments/drag-transfer.test.ts) · [退役裁定与验收](../../AGENT.md#2026-12-05-退役前核对与裁定)
- **历史机密附件统一按 `.good` 路径规则处理。** 2026-12-04 人类裁定统一。当日北京时间 23:12 在生产库的 160 条附件记录中，只读统计 `is_private=1` 且路径各段均未以 `.good` 结尾的行，共 0 条。[LAW:67–70](LAW.md#L67)用同名删减版规则和路径后缀判定机密。当前[影响预估](../../../../server/shared/content-workspace.ts#L87)、[引用历史重算](../../../../server/services/content/reference-history.service.ts#L62)仍保留路径无 `.good` 的历史机密行，[上传替换测试](../../../../server/services/content/upload-publication.service.test.ts#L381)也覆盖该形态。核对旧恢复点时也应统计，若有历史行，统一时须保持机密权限，核对改名冲突、同名公开删减版和引用跟随，再演练存量迁移。[附件状态变更命令](../../../../server/services/content/workspace-command.service.ts#L244)
- **旧删减版与独立公开文件共用部分上传和读取名称。** 现行另存仍走 `copy` 和 `save_as_redaction`。本地受理已停接旧 `redact` 或 `redacted`，保留完成会话的历史意图与回执读取。 [旧模式与任务记录](../5_images/AGENT.md#旧删减版的在线入口和退役条件)

### 附件上传说明

- **修正 20 GiB 的单位对象。** [现有设计:82–89](AGENT-DESIGN.md#L82) 写成每批总大小 20 GiB。当前 [配置:69、84](../../../../config/app-settings.yaml#L69) 限每批 500 项、每文件 20 GiB。[浏览器受理:156、171](../../../../app/features/content/uploads/admission.ts#L156) 和 [服务端受理:111](../../../../server/services/content/upload-admission.service.ts#L111) 都按单文件检查字节数，批次 schema 仅限制条目数。[批次 schema:25–44](../../../../server/shared/content-upload.ts#L25)。维护者按旧说明会误以为整个批次共享 20 GiB 上限。技术文档可据此校正。
- **补全封口和配置边界。** [设计:70](AGENT-DESIGN.md#L70) 的文件头检查应写成至多 12 字节，只用于有来源的图片编辑上传或旧的无图片意图删减版上传。普通图片上传后续由图片任务识别和处理。[封口实现:248–270](../../../../server/services/content/upload-session.service.ts#L248) · [图片扫描:68–96](../../../../server/services/content/upload-image.service.ts#L68)。[Nitro 插件:3](../../../../server/plugins/content-uploads.ts#L3) 自动登记上传收尾，由 [任务注册:35](../../../../server/services/content/background.service.ts#L35) 调用带 `app.contentUploads.enabled` 开关的扫描。这个开关控制过期和清理，上传请求依赖 OSS 配置，现行会话列表在服务可用时 `enabled: true`。[运行配置:134–137](../../../../config/shared.yaml#L134) · [服务:52–55、119–127](../../../../server/services/content/upload-api.service.ts#L119) · [插件登记测试](../../../../server/plugins/content-uploads.test.ts#L9)
