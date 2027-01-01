# AGENT：草稿机制的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对基线：2026-11-15 14:55（Asia/Shanghai）；提交 `722c1cd3392cb4cdb5c8b051f3354c8e3905e355` 及未提交工作区
- 核对范围：草稿服务、权限、编辑页、草稿 store、列表、表结构和配置。服务与恢复区组件测试见[落实与验证](#落实与验证)
- 实现设计：[SID#2.4.1.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对草稿租约、恢复和快捷键，历史验收沿用原记录。

## 人类裁定

| 日期 | 原话或要点 | 落实 |
| --- | --- | --- |
| 2026-11-15 | 一份共用草稿、同时只一个页面编辑；恢复区关页就丢；切后台就让出编辑权；舍弃未发布草稿会整份删除；删除档案只提示引用、不阻止：都“就这样” | 现状 |
| 2026-11-15 | 保存快捷键“写进 LAW” | 已写进 LAW |
| 2026-11-23 | 图片编辑器打开时，Ctrl+S 优先触发图片保存 | 已接入图片编辑器的保存流程 |
| 2026-11-23 | 新建草稿默认省略 `time`，作者按需补写 | 已实现，待人工验收。不再传日期。现行新建请求带 `request_id` 和[编辑器版本](AGENT-DESIGN.md#编辑权) |
| 2026-11-24 | UI-L03：Markdown lint 的 error 拦截首次创建和发布更新，warning 只提示。草稿自动保存和服务端校验照常 | 创建、保存和快捷键共同检查即将发布的云端正文。已验收 |
| 2026-11-24 | UI-B14：站内离开编辑页时，若修改尚未确认保存，先尝试保存，失败或超时再让编辑者选择留下或离开 | 已接入编辑页路径变更拦截，选择留下保留正文和编辑会话。已验收 |
| 2026-11-24 | UI-B14：刷新或关闭浏览器标签页时，若有尚未确认保存的修改，使用浏览器原生离开提醒 | 在独立 Chromium 中核对刷新、关闭标签和取消刷新。实际离开时启动保存和让权。已验收 |
| 2026-11-15 | LAW 审查后补上新档案的按钮叫『创建』 | 11 月 29 日改称『首次发布』 |
| 2026-11-15 | 恢复区“改成弹 dialog 显示”；再要求去掉“关闭恢复区”按钮，滚动条用 wrapper 收进框里 | 已改代码，见下 |
| 2026-11-25 | 恢复区提示关闭弹窗会丢失未上传内容，并用一个大按钮直接复制。首次点击复制前隐藏关闭按钮并禁止关闭 | 已替换原文本框，首次尝试复制后可关闭或继续复制 |
| 2026-11-25 | 排查草稿连接失败后带未保存内容离开 | 阻断带正文的 `commandDraft` 时，Chrome 的站内导航和刷新均提示去留。工具栏明确标出未确认修改，草稿传输错误使用中文提示 |
| 批次 10 | 草稿文案用『保存』，区分『草稿已保存，尚未发布』和『与已发布版本一致』 | 首次创建前也显示尚未发布。恢复区和删除检查沿用『未保存』，恢复区关闭后保留『草稿与云端一致』 |
| 2026-11-29 | 云端草稿转为正式版统一称『发布』。从未发布的草稿使用『首次发布』按钮，已有正式版时使用『发布』按钮。弹窗和提示统一称『发布』 | 编辑页按此呈现，[草稿 LAW](LAW.md#云端草稿)已同步按钮名称和快捷键说明 |

## 落实与验证

2026-11-25 源码核对清理 UI-L02／L04：权限撤销仍显示整屏占位，删除不可见的重复状态标签；舍弃按钮仍在显式动作期间隐藏，移除恒为 false 的忙碌别名和 props。发布检查、离开保护和上传落地提示的现有会话单测通过；没有新增人工验收结论。

批次 9 清理 UI-L01。编辑权由云端草稿租约和页面状态决定，`tab_lock_unavailable` 始终为 false，移除该变量及不可达的样式分支。真实断线和权限失败仍由草稿状态显示。编辑页状态文案的省略号也已按界面惯例统一。

2026-11-24 批次 3／4 回归覆盖发布前的确切快照、站内保存与去留、原生刷新和关页提醒、迟到回执及真正离开后的让权。见[审查清单的验证记录](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1177-L1181)。

2026-11-21 双标签页复现正常让出编辑权后误弹恢复区。服务端已确认第一个标签页提交的正文，客户端仍将它标为待确认，挡住了随后的保存操作。现在仅在成功回执对应本次 `release` 的序号、且本地正文仍与发送内容相同时清除此标记。[草稿 store 测试](../../../../app/features/content/kinds/story/draft.store.test.ts) 29 项通过，覆盖正常交接、发出后又改字、回执序号不同以及丢回执后编辑权被接管。

[双标签页 Chromium 用例](../../../../tests/e2e/content-draft-tabs.spec.ts)在两个方向的编辑权交接后都核对了接收方的正文、交出方的只读状态及恢复区，最后成功发布。定向复验与后续整套运行中的这条用例均通过。

2026-11-19 为草稿列表的翻页参数补了类型约束，进入 SQL 查询的时间与 ID 均为字符串。`pnpm exec vitest run server/services/content/kinds/story/draft.service.test.ts server/services/content/references/reference-history.service.test.ts` 共 32 项通过，包含按更新时间排序与游标翻页。

- 2026-11-15：按人类对删除提示“太丑、没有轻重强调”的反馈，重排共用 `DeleteImpact.vue`。保留“空城计？”和删除条件，将说明、分组引用及检查时点分层呈现；档案链接突出，行号、封面位置和检查说明降为次要文字。删除影响组件 5 项测试通过；生产 CSS 场景验证明暗主题、390px 窄屏及长标题换行，并保存四张截图；独立 CSS API 检查 11 项通过。当时阻断全量 lint 的图片替代文本问题已于[11 月 19 日补正](../0_pages/0_story/AGENT.md#落实与验证)。

| 改动 | 验证 |
| --- | --- |
| [编辑页](../../../../app/pages/story/%5Bid%5D/edit.vue)收到待恢复输入时弹窗，关闭即清空，当前行为见[恢复区](AGENT-DESIGN.md#恢复区) | 2026-11-19 在当时的组件测试里确认对话框关闭后清空。现有[编辑页测试](../../../../app/pages/story/%5Bid%5D/edit.nuxt.test.ts)另覆盖空字符串 |
| wrapper 写法写进 [SID#0.1.AGENT-DESIGN](../../../0_overall/1_architecture/AGENT-DESIGN.md#界面惯例) | 文档改动 |
| 2026-11-23：UI-B08 附件落地后，按编辑器的实际写入结果判断自动插入是否成功。失败提示说明附件已上传，并指引手动插入 | 编辑页会话和 Markdown 编辑器共 55 项单测通过，覆盖保存结束后补插、写入许可失效、事务拒绝、返回前台才提示及每批提示一次 |

## 代码与 LAW 的出入

12 月 28 日复核，[快捷键](LAW.md#快捷键)已区分保存与发布。图片编辑器打开时优先保存图片。

[草稿 LAW](LAW.md#云端草稿)中的『发布』和『首次发布』按钮已与编辑页一致。

## 其他出入

1. **（已解决）未发布草稿列表原先按随机 `id` 排序。** 人类裁定改为按更新时间排。`list_drafts` 按 `(updated_at DESC, id DESC)` 排序。2026-11-23 人类取消分页，查询一次返回全部未发布草稿。
2. **（已更新）新档案模板曾使用客户端当前时区的日期。** 2026-11-23 的裁定改为新建草稿默认省略 `time`，新建请求已移除 `date`。
3. **（已解决）服务端的草稿命令原先没有单元测试。** 新增 `draft.service.test.ts`，9 条：租约丢失、序号跳号、重放、同序号不同内容、`snapshot_changed`、发布基线不一致、`reset`、列表排序、游标翻页。全部通过。当时使用数据库替身。后续在[临时 MySQL 库](../../../../scripts/verify/cloud-drafts.ts)另验命令重试、回滚和并发。
4. **（已解决）`reset` 分支里的模板回落走不到。** 已删除这些回落，直接用档案行，`unpublished_changes` 固定写 0。行为不变，由上面的 `reset` 用例覆盖。

## 待办

| 事项 | 完成条件 |
| --- | --- |
| 补恢复区对话框的组件测试 | 已完成，见[落实与验证](#落实与验证) |

## 传统与工作经验

- 草稿命令必须带序号和指纹，是为了网络丢回复时能安全重发；页面重发时不能换内容，否则会被当成新命令。
- 加锁顺序固定为标题命名空间、档案、草稿。首次发布会给草稿绑定档案，所以路由读到的绑定可能过时，过时就整个事务重来，不在拿到草稿锁之后再去锁档案。

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧草稿手册（`docs-legacy/modules/content/drafts.md`）『草稿状态』『编辑权、调度与断线』 | AGENT-DESIGN『编辑权』『草稿命令』『新建』『未发布草稿列表』『恢复区』；节流、keepalive、页面代次也在这几节。旧 localStorage 键的处置是历史 |
| 旧草稿手册『编辑界面状态』『慢网速下的编辑保护』 | AGENT-DESIGN『编辑器状态』（界面状态、视口恢复、换号、慢网只读、三层只读） |
| 旧草稿手册『通知与敏感数据』 | AGENT-DESIGN『通知』；私有通知凭据见 `SID#2.5.AGENT-DESIGN`『通知送达』 |
| 旧草稿手册『三类版本』『异步重放』『引用历史维护』 | `SID#2.4.3` |
| 旧草稿手册『源码与验证』 | AGENT-DESIGN『入口』；专项演练归 `SID#1.2` |

## 2026-12-04 文档、注释和遗留代码盘点

- 核对基线：2026-12-04 22:33:12 +08:00（Asia/Shanghai）；工作区提交 `52c936a0b2be980360c4834d95adfd517779b182`，初始无未提交改动。与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的文件树相同。
- 核对范围：草稿及档案总则的文档、编辑页和草稿列表、会话 store、tRPC 和 MQTT 入口、配置、脚本、测试及数据库基线。用仓库中的 STML 重放函数验证了两种夹具文本。未运行整套草稿演练或浏览器测试，未读取生产请求或数据。[全站待办](../../../TODO.md)

### 草稿兼容入口

- **旧客户端包装已移除。** 盘点未找到 `content.create_story`、`update_story`、`delete_story` 包装的调用方，#94 已删除。编辑页经草稿命令执行 `publish` 和 `delete`。 [编辑页的 `perform`](../../../../app/features/content/kinds/story/editing.ts#L266-L273) · [`command_draft`](../../../../server/services/content/kinds/story/draft.service.ts#L140)
- **旧 tRPC 写入口已退役。** `content.createStory`、`updateStory`、`deleteStory` 曾对通过校验和鉴权的旧请求返回 409 升级提示。人类确认没有仓外旧 API 脚本，生产日志观察窗口内三个过程计数均为 0，#94 移除了端点和旧提示分支。 [退役裁定与验收](../../AGENT.md#2026-12-05-退役前核对与裁定) · [总则说明](../AGENT-DESIGN.md#已退役的接口)
- **`source_format` 用于拦截旧编辑器请求。** 12 月 4 日的[入参校验](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/trpc/schemas.ts#L39-L54)要求 `acquireDraft`、`commandDraft` 带 `archive-html`，进入服务前去掉标记。当时的[前端](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/composables/useApi.ts#L198-L199)和 [E2E 封装](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/tests/support/e2e-browser.ts#L159)都发送此值，[入参测试](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/trpc/schemas.test.ts#L56-L60)锁定缺值时的升级提示。当时要求在移除保护前先确认旧编辑器及回滚版本不会再发无标记的 Markdown 请求。[草稿写入](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/draft.service.ts#L173-L174)把 STML 存在[基线的 `markdown` 列](../../../../migrations/20261204051200_baseline.sql#L783)。[现行协议](AGENT-DESIGN.md#编辑权)已改用 `stml-id-v2` 和 [`source`](#2026-12-27-档案源码字段)，[旧编辑器升级提示测试](../../../../server/trpc/schemas.test.ts#L79-L87)覆盖缺值、`archive-html` 和 `stml-id`。
- **旧草稿跳转页已按裁定退役。** [列表页](../../../../app/pages/story/index.vue)按权限和查询参数决定视图，[浏览器测试](../../../../tests/e2e/content-draft-cards.spec.ts#L32-L35)直接访问 `/story?view=drafts`。

### 草稿说明与演练

- **2026-12-08 已核对交接和共享范围。** [草稿会话](../../../../app/features/content/kinds/story/draft.store.ts)等待在途命令及必要重放，未确认正文可随 `release` 发送。失败时靠租约到期。[草稿列表](../../../../app/features/content/kinds/story/draft-list.ts)与[服务](../../../../server/services/content/kinds/story/draft.service.ts)都按编辑权限取所有符合条件的共享草稿，不按作者筛选。
- **草稿可保留 CRLF。** [12 月 4 日的注释](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/features/content/draft.store.ts#L177-L181)称 CRLF 快照为旧快照，但当时同步与让权仍能保存原始草稿文本，正式版发布时才收敛到 LF。若直接用 CRLF 快照的偏移确认发布，会与编辑器的 LF 偏移不符。2026-12-08 已去掉注释中的 legacy 前提，改为「确认的文本仍带 CRLF 时经模型应用发布」，当时保留了该分支。现行实现见[发布后更新草稿](../../../../server/services/content/kinds/story/draft.service.ts#L182-L187)和[接收快照](../../../../app/features/content/kinds/story/draft.store.ts#L167-L185)。回归用例分别覆盖[原样自动保存](../../../../app/features/content/kinds/story/draft.store.test.ts#L316)和[接收 LF 发布回执时保留新输入](../../../../app/features/content/kinds/story/draft.store.test.ts#L330)。
- **草稿容量演练已切换到 STML。** 2026-12-06 用本机隔离 MySQL 实跑 `--capacity`。初始草稿与并发写入均使用 `<story-card src="content://…" />`。发布目标档案的新标题后，按 ID 逐份读回 **100/100** 份草稿，确认引用都改写，且摘要和每份 64 KiB 正文填充保持原样。原有写入尺寸和并发负载继续覆盖，演练通过并确认临时库已清理。 [容量演练](../../../../scripts/verify/cloud-draft-capacity.ts)

## 纯 ID 引用

2026-12-15 的纯 ID 切换曾要求未决引用暂停保存。后续裁定允许保留任何未完成输入，草稿只索引合法目标，发布时再严格校验。[现行规则](../3_references/AGENT-DESIGN.md)同时适用于档案和协议。

## 2026-12-16 保存与编辑权裁定

Ctrl+S / ⌘S 在档案和协议中只保存云端草稿，图片编辑器优先。发布或首次发布用 Ctrl+Alt+P / ⌘⌥P，仍走按钮的校验和确认流程。此项取代 11 月的快捷键裁定，见[草稿 LAW](LAW.md#快捷键)。协议恢复和同步采用 [DEC-001、DEC-004](../AGENT.md#2026-12-16--编辑工作区复用)。覆盖在途编辑、前台重新核对和快捷键的回归分别见 [协议组件测试](../../../../app/components/MyAdmin/PoliciesView.nuxt.test.ts)和[档案编辑会话测试](../../../../app/features/content/kinds/story/editing.test.ts)。

## 2026-12-17 档案和协议草稿会话

从 `5bbbf736` 上已有的未提交工作区继续。原工作区已有公共工作区、恢复面板、保存快捷键和针对两类正文的测试。本轮把保存排程、在途合并、限时追存、离页和应用更新保护接入[公共实现](AGENT-DESIGN.md#档案和协议共用的草稿会话)，协议的租约、修订核对及恢复决策移到[协议适配器](../../../../app/features/content/kinds/legal/draft.ts)。服务端、数据表、历史版和附件冻结范围保持原样。

**先复现再修复。** 在原实现上增加两项测试，取消离页后等旧请求结束，确认框会再次打开。档案收到序号不同的成功回执时，即使本次写入仍未确认，页面也会显示已保存。现在取消会中止这次等待，档案按原身份和载荷重放，直到回执匹配或按失权处理。见[离页与排程测试](../../../../app/features/content/drafts/draft-session.test.ts)和[档案命令测试](../../../../app/features/content/kinds/story/draft.store.test.ts)。

**快速切回。** 联调后补测发现，档案在保存期间隐藏又立即切回，旧保存回执会在让权完成前短暂恢复写入。现在只要让权任务还在等待，就保持禁写，交接后重新核对云端。

**回归范围。** [协议页](../../../../app/components/MyAdmin/PoliciesView.nuxt.test.ts)核对超时后落库、原基线未动、第三方修订和跳过修订但同文的处理，另测重复隐藏、快速返回、持续输入时续租、明确拒绝、换号和发布前正文变化。[档案页面](../../../../app/pages/story/%5Bid%5D/edit.nuxt.test.ts)保留实际离开时最后一次携带正文让权的断言。[编辑会话](../../../../app/features/content/kinds/story/editing.test.ts)继续覆盖发布快照、旧上传和同目标重开。上述回归场景不都在开工版本复现过。

本轮定向单测 4 个文件 89 项、组件测试 5 个文件 82 项通过。组件范围还包括[工作区](../../../../app/components/MyContent/EditorWorkspace.nuxt.test.ts)、[编辑器模式切换](../../../../app/components/MyContent/Stml/Editor.nuxt.test.ts)和[图片编辑器快捷键](../../../../app/components/MyContent/Attachment/ImageEditor.nuxt.test.ts)。

依用户要求本轮未跑 E2E，未操作真实数据或部署。真实跨标签页、浏览器后台网络交付和服务端事务仍需另行联调。后续验收见[编辑权交接、断网和冲突恢复](#2026-12-17-编辑权交接断网和冲突恢复验收)。


## 2026-12-17 草稿会话复审修复

复审的五个用例在上轮交付代码上均复现，已收入[协议页测试](../../../../app/components/MyAdmin/PoliciesView.nuxt.test.ts)和[档案命令测试](../../../../app/features/content/kinds/story/draft.store.test.ts)。

- 首次保存结果未知时，正式版修订 2 且无其他版本，只能匹配修订 3。云端修订 5 即使同文，也要保留后续输入并等待显式合并。另有已取消版本修订 7 时，首次保存可匹配修订 8。
- 保存超时前发出的旧续租回包不能解锁，后续续租重新核对版本后可恢复编辑。当时核对的是舍弃事务不会主动交还租约，现行页面返回详情时让权，换账号时更换编辑身份。
- 档案明确被拒的文字由本地恢复区保留。[离页组件测试](../../../../app/pages/story/%5Bid%5D/edit.nuxt.test.ts)原先要求再次发送被拒的正文，复核服务端发现这会续租，现已修正该断言。修复后的新正文仍随让权发送，未知结果的重放规则不变。
- 强制保存加入被节流的普通同步后，立即复核并提交最新输入。没有发包的普通同步与丢失回执分别处理。

## 2026-12-17 协议普通保存的恢复来源核对

第二次复审在[协议组件测试](../../../../app/components/MyAdmin/PoliciesView.nuxt.test.ts)补入四个场景。修复前，普通保存 B 超时后，若回读的恢复来源从空或版本 2 变为版本 1，页面都会直接基于远端修订自动提交 C。两例来源未变时原本就能追存。所复现的是客户端发出请求，未操作真实数据。

[协议适配器](../../../../app/features/content/kinds/legal/draft.ts)按[保存事务](../../../../server/services/content/kinds/legal/policy-admin.service.ts)继承恢复来源，结果未知时逐项核对。另测恢复成功后尚未刷新版本列表就普通保存并丢失回包，分别核对来源保留和来源消失两种情况。来源消失时快捷键也不能越过合并确认。

## 2026-12-17 编辑权交接、断网和冲突恢复验收

第三次复审的 8 个用例已并入[协议组件测试](../../../../app/components/MyAdmin/PoliciesView.nuxt.test.ts)。分别在页面同步新稿、显式合并、恢复请求丢回包、旧稿删除后重建四种情况下，核对下一次普通保存超时后恢复来源相同和不同的结果。相关 5 个组件测试文件共 101 项通过。

本轮 Chromium 定向 E2E 共 17 项通过，使用独立 MySQL 测试库和临时 EMQX。同一浏览器内的标签页通过可见性事件模拟前后台切换。断网测试只断开原编辑页所在的浏览器上下文，另一上下文保持联网，等待服务端租约实际到期。

- [档案双向交接](../../../../tests/e2e/content-draft-tabs.spec.ts)与[断网恢复](../../../../tests/e2e/content-draft-reconnect.spec.ts)验证接手页可以保存，离线输入回到恢复区。重新持权并点击恢复后才将本地输入写回草稿，正式版保持不变。
- [协议双向交接](../../../../tests/e2e/policy-draft-tabs.spec.ts)与[断网重连](../../../../tests/e2e/policy-draft-reconnect.spec.ts)验证短暂离线后能自动补存，接管产生冲突时快捷键不能覆盖新稿，显式合并后才按最新修订保存。
- [协议丢回包](../../../../tests/e2e/policy-draft-lost-response.spec.ts)验证服务端已保存 B 后，页面会按新修订补存用户改回的 A。[同文恢复冲突](../../../../tests/e2e/policy-draft-origin.spec.ts)验证另一标签页通过历史恢复写入同样的正文和修订时，来源变化仍会触发合并确认。

## 2026-12-19 档案操作日志

人类确认[新建、发布、舍弃和删除](AGENT-DESIGN.md#档案操作日志)接入操作日志，附件管理另议。只保存稳定条目编号和发布版号，不保存标题或正文快照。每项默认保留 168 小时。

[隔离库演练](../../../../scripts/verify/cloud-drafts.ts)通过 23 项检查，覆盖草稿重试、失败回执、正式版更新与删除、并发重试和审计。无标题草稿的占位断言已对齐[现有测试](../../../../server/services/content/kinds/story/draft-summary.test.ts)。[浏览器验收](../../../../tests/e2e/content-story.spec.ts)首次发布后再发布第 2 版，查阅首次操作，核对版号和当前正文链接。

## 2026-12-20 档案操作退出日志

人类确认移除新建草稿、发布、舍弃草稿和删除档案四项日志，包括 `story.delete`。覆盖 12 月 19 日的[原决定](#2026-12-19-档案操作日志)。[草稿专项验证](../../../../scripts/verify/cloud-drafts.ts)覆盖发布失败、重复命令和实际删除，确认不写档案操作日志。

## 2026-12-27 档案源码字段

人类确认档案 API、编辑器和服务内部统一使用 `source`，与 `content_versions.source` 和协议 API 一致。升级[草稿接口](AGENT-DESIGN.md#编辑权)，移除命令的 `base_namespace_revision` 和 `base_title_revision`，保留快照中的修订号。[维护迁移](../../../../migrations/20261226000000_retire_story_markdown.ts)核对后删除 `content_stories.markdown` 和 `content_story_drafts.markdown`，保留历史迁移和回滚材料。

## 2026-12-28 档案与协议共用私有通知

人类确认两类草稿复用[私有通知](AGENT-DESIGN.md#通知)。协议用事项 ID 认同一份草稿，首次保存前即可订阅，舍弃、重建也不用换频道。档案交还编辑权时顺带保存正文，单份草稿和列表各通知一次。

[临时 EMQX 专项](../../../../scripts/verify/cloud-draft-mqtt.ts)分别只给档案、协议的『完全』权限，能订阅对应的列表和单份草稿，跨类型订阅和订阅整个私有目录均被拒。另核对匿名连接、凭据到期和撤权。此次未验证生产反代或浏览器 E2E。

## 2026-12-28 保存与发布

人类确认两边共用[保存调度](AGENT-DESIGN.md#档案和协议共用的草稿会话)和档案现行配置。连续输入也自动保存，每秒最多一次，心跳十秒。手动保存和离页追存仍可立即执行。协议编辑页采用相同的页面标识、令牌及 `stml-id-v2`，拒绝旧请求并提示刷新，已有草稿无需迁移。

两边都须持权发布。协议在发布事务中交还编辑权，事务回滚仍可继续编辑。重复提交同一次发布仍能取回原结果。协议与档案共用可选正文缓存，详见[协议验收](../0_pages/1_policy/AGENT.md#落实与验证)。

[组件测试](../../../../app/components/MyAdmin/PoliciesView.nuxt.test.ts)覆盖连续输入、恢复来源、发布失败后继续编辑，以及打开、保存和发布时遇到版本不符。已确认停止重试，有未保存的源码时保留原文并提示复制。[档案](../../../../server/services/content/kinds/story/draft.service.test.ts)和[协议](../../../../server/services/content/kinds/legal/policy-admin.service.test.ts)分别模拟通知入队期间到期，核对不续租或回滚。[临时库专项](../../../../scripts/verify/cloud-drafts.ts)另核对两种改名和保存顺序。本轮未跑浏览器 E2E。

## 2026-12-31 协议关页交接与草稿引用

[协议组件测试](../../../../app/components/MyAdmin/PoliciesView.nuxt.test.ts)在修改前复现了续租未完成时关页不发释放请求。已持权的页面在离页保存后立即让权，迟到的续租由[服务端](../../../../server/services/content/kinds/legal/policy-admin.service.test.ts)核对代数和释放状态。[浏览器交接测试](../../../../tests/e2e/policy-draft-tabs.spec.ts)通过了实际关页、没有收到释放请求时的到期接手和两页往返编辑。

同轮验证了[协议编辑](../../../../tests/e2e/policies.spec.ts)的目录引用错误可保存、不能发布，补全版本后可预览发布。[档案附件](../../../../tests/e2e/content-reference-attachments.spec.ts)用允许发布的锚点核对改名和删除。[舍弃后继续编辑](../../../../tests/e2e/content-reference-replacement.spec.ts)从正式版末尾已有的空行输入新段落，逐字核对云端源码。独立 Chromium 与 CodeMirror 复现了 `insertText` 在文末空行插入两个前导换行时只新增一个换行。
