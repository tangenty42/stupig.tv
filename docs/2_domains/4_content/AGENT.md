# AGENT：内容的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：档案与协议共用的人类裁定、出入和待办。各页的记录见[档案](0_pages/0_story/AGENT.md)和[协议](0_pages/1_policy/AGENT.md)
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对基线：2026-11-15 01:45（Asia/Shanghai）；提交 `722c1cd3392cb4cdb5c8b051f3354c8e3905e355` 及未提交工作区
- 核对范围：只读了源码，读过路由、权限判定、`content-private.ts`、`story.service.ts` 的列表和正文、附件目录、下载签名；没有运行测试
- 实现设计：[SID#2.4.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对共用编辑工作区及阅读流程，历史验收沿用原记录。

## 人类裁定

### 2026-12-14 统一 STML 内容引擎

- 档案引用写作 `story-id://编号`。协议正文中引用其他协议时填写 `legal-id://编号/latest` 或 `legal-id://编号/版号`。
- 档案与协议各从独立入口创建。实体 ID 跨版本稳定。标题、说明和正文归内容版本。档案保留当前正式版，版号递增。协议保留已发布与已取消版本。
- 完整正文与公开脱敏正文分别缓存。档案延续 `<good>` 的块级布局和遮盖。公开缓存重建后仍走脱敏投影。
- 协议首版前即可上传附件。发布事务冻结当时的附件，排期取消后冻结仍有效。向公众开放需要已生效的具体版本引用，冻结本身不赋权。
- [STML](2_STML/LAW.md)和[引用](3_references/LAW.md)写明两类内容各自的引用方式。[附件](4_attachments/LAW.md)说明协议版本如何冻结，[草稿](1_drafts/LAW.md)和[协议页](0_pages/1_policy/LAW.md)分别说明共同的编辑规则和协议的发布流程。

| 日期 | 原话或要点 | 落实 |
| --- | --- | --- |
| 2026-11-15 | 摘要对所有人公开：“就这样” | 档案的机密标记只作用于正文和附件，详见[内容总则](LAW.md#概念) |
| 2026-11-15 | 机密附件的名字对没有权限者可见：“就这样”；写进子目录 | 见[附件读取](6_access/LAW.md#ui-展示) |
| 2026-11-15 | 机密内容原处留提示：“就这样”；写进子目录 | 已写进正文语法子目录，现见 [档案 STML](2_STML/LAW.md#档案-stml) |
| 2026-11-15 | 附件操作立即生效：“写进子目录里” | 见[附件](4_attachments/LAW.md#概念)和[协议的版本目录](4_attachments/AGENT-DESIGN.md#协议的版本目录) |
| 2026-11-15 | 人类写了正式 [LAW](LAW.md)，Agent 审查通过 | 草稿已删除 |

## 代码与 LAW 的出入

2026-12-28 复核，[协议 STML 的询问摘要和适用范围](2_STML/AGENT.md#代码与-law-的出入)还须区分纯展示和需要回答的事项。其他已裁定条文见[领域对照](../AGENT.md#已裁定规则与权威文档的对照)。

## 落实与验证

2026-11-19 核对八个子目录及三条下放的规则：附件操作生效时间归附件，机密文件可见性归附件与访问，正文占位归 Markdown。

- 2026-11-15 02:57 +08:00：排查新草稿反复提示“引用历史不可用”。本机开发库的 `content_title_namespace` 为 `revision=1, revision_floor=2`；当时的开发清库脚本在同一 UPDATE 中先递增 revision，再用 `revision + 1` 写下限，受 MySQL 从左到右赋值影响多加了一次。已改为让下限等于递增后的 revision，并仅将该开发库的错误下限从 2 校正为 1，保留现有草稿及正文。
- 在真实 MySQL 临时表复现原错误，并验证初始版本 0、1、250 三种情况下修正语句均保持 `revision_floor=revision`；真实引用检查服务确认现有草稿的两类引用历史均可用、文本未变。当时的开发重置测试（已退役） 7 项通过，scripts TypeScript 检查通过。未进行浏览器交互验收。
- 当时的档案列表文档有一张图片缺少替代文本，全量 `pnpm lint` 未通过。变更文件单独检查通过。11 月 19 日已[补上替代文本](0_pages/0_story/AGENT.md#落实与验证)。

- 2026-11-15：修复文件选择后读取句柄失败却无提示的问题。`uploads/picks.ts` 为选择器提供严格读取模式；`Attachment/List.vue` 显示失败文件名或空文件夹提示，不再把读取失败当作空上传批次。拖放沿用原有跳过与回退。真实 Chrome 在本地档案 #2 完成一次 `.pptx` 测试文件上传，测试附件已通过工作区删除服务清理；用户重选原 `.pptx` 后确认上传成功。相关单测 99 项、组件测试 2 项通过；隔离浏览器分别验证普通附件上传、读取失败后重新选择演示文件上传成功。全量 lint 仍被已有文档图片缺少替代文本阻断，typecheck 仍有 `draft.service.ts` 游标参数含 `undefined` 的既有错误；变更文件 lint 和 tests TypeScript 检查通过。

## 其他出入

1. **附件操作和草稿发布的重复机密检查已清理。** `full` 包含 `private_read`，写操作仍在事务里重查账号及 `full`，公开读取仍按 `private_read` 投影。
2. **[SID#2.1.LAW](../1_accounts/LAW.md) 和本板块 LAW 对『完全』的描述详略不同。** 前者是“新建、编辑、删除档案及其附件”，后者多了“发布”和“管理附件”。意思一致，#2.1 已写“详见 `SID#2.4.LAW`”。

## 待办

| 事项 | 完成条件 |
| --- | --- |
| 下放的三条规则 | 已完成，见[规则与所属子目录](AGENT-DESIGN.md#下放给子目录的规则) |
| 子目录 0 到 7 | 已完成，八个目录的入口见[领域进度](../AGENT.md#进度) |

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧档案手册总览（`docs-legacy/modules/content/README.md`）『业务入口』『主要流程』『模块导航』『实现入口』 | 本目录 AGENT-DESIGN『入口』及各子目录 |
| 旧档案手册总览『数据与身份』 | 草稿 `SID#2.4.1`、引用历史 `SID#2.4.3`、附件 `SID#2.4.4`、读取版本 `SID#2.4.6`、后台账本 `SID#2.4.7`；附件目录的 `viewer_key` 在 AGENT-DESIGN『机密内容』。已过时：删减版在同一附件行 |
| 旧档案手册总览导言 | 已过时：旧加密材料和旧存储身份已由迁移 `20261116000000` 删除；切换与恢复归 `SID#1.4` |

## 2026-12-04 文档与遗留代码盘点

后续已清理写侧重复机密检查及恒真发布参数，保留数据库内操作者复查和公开读取投影。以下为盘点时的原始记录。

核对基线为 2026-12-04 22:30:23 +08:00（Asia/Shanghai），工作区起始提交 `52c936a0b2be980360c4834d95adfd517779b182`，与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的树相同，基线无未提交改动。本节静态核对 LAW、技术说明、tRPC、前端调用、后台图片与上传入口及定向测试。[全站待办](../../TODO.md)

- **工作区写入时的第二次权限级别判断可简化。** LAW 规定『完全』包含『机密可读』，权限实现及测试锁定该包含关系。`require_workspace_actor` 从数据库加载操作者，检查账号存在、未封禁、拥有 `full`，此后对 `private_read` 的判断恒成立。附件整理、上传准入和图片任务均有调用，有些调用位于另一阶段或事务。清理可移除第二个权限参数及仅为生成它而做的计算，保留各阶段的数据库重查、存储与机密状态计算，以及 `get_attachment_workspace` 等公开读取按查看者权限投影的逻辑。验收用只有 `private_read` 的账号做公开、机密附件写操作，确认仍拒绝，并复核 `full` 正常与事务内作废场景。 [档案权限 LAW](LAW.md#身份与权限) · [当时的权限测试](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/shared/permissions.test.ts#L6-L11) · [工作区鉴权](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/workspace-auth.service.ts#L8-L12) · [命令入口](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/workspace-command.service.ts#L128) · [上传准入](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/upload-admission.service.ts#L110) · [图片任务](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/image-job.service.ts#L119) · [公开目录投影](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/attachment-workspace.service.ts#L19-L20) · [只读用户创建机密目录的回归](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/workspace-command.service.test.ts#L327)
- **草稿发布服务的 `can_private` 实参恒为真。** `command_draft` 在事务内核对账号、会话、令牌和 `full`，随后以 `true` 调用 `create_story`、`update_story`。其他实参只用于单测。旧同名 HTTP 入口原来返回 409，#94 已移除该入口。可单独收窄发布服务的签名，保留草稿事务鉴权、发布校验和公开读取的机密投影。 [当时的发布调用](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/draft.service.ts#L180-L189) · [事务授权](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/draft-auth.service.ts#L8) · [`create_story`](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/story.service.ts#L271) · [`update_story`](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/server/services/content/story.service.ts#L316) · [现行权限判定](AGENT-DESIGN.md#权限判定)

## 2026-12-16 · 编辑工作区复用

按当时的四项裁定实施，后续调整如下。

- DEC-001　档案和协议共用[恢复面板](../../../app/components/MyContent/DraftRecovery.vue)，编辑权丢失或修订冲突时保留未确认输入。保存快捷键只存草稿，图片弹窗先处理自身按键。
- DEC-002　新发协议和恢复后重发都须拒绝站内附件直链及无法打开的带文字目录链接。旧版继续按原证据读取。[现行引用规则](3_references/AGENT-DESIGN.md)还区分档案与协议。早期的附件行内按钮方案已由 ID 原文、悬停路径和分级补全取代。
- DEC-003　原图保护包含未处理图片的唯一原件。原要求跨类型查档案权限的部分已由[按所属类型授权](#2026-12-27-原图权限与预热)取代。
- DEC-004　两端回到前台都要读取最新云稿，核对编辑权及修订后再写。若本地还有未确认修改，先保护本地输入。[共用会话](1_drafts/AGENT-DESIGN.md#档案和协议共用的草稿会话)

2026-12-16 在 Windows 隔离环境分轮通过 11 个定向浏览器用例，涉及档案交接、丢响应、刷新、引用改名、协议目录与恢复等。360 像素深色页面核对过诊断提示。单测首轮 2 项失败，相关 57 项复跑通过。组件检查首轮 6 项失败，相关页面 22 项复跑通过。原图和撤权使用替身。47 个隐藏界面分支只做过静态复查及部分浏览器验证。

统一引擎切换时的本地容量记录使用隔离 MySQL 和内存对象夹具。一万个附件的目录快照约 9.7–10.3 MB，读取约 214–237 毫秒。并行处理图片时，批量改写 100 份约 64 KiB 的草稿耗时约 3.82 秒，两个写入端的保存 P99 约 3.87 秒。该批数据只供对照当时的[容量演练](../../../scripts/verify/cloud-draft-capacity.ts)，后续已取消改名回写。

## 2026-12-18 ContentKind 重构

[能力与接入说明](AGENT-DESIGN.md#contentkind-与扩展入口)列出语法、权限、参数与发布责任。选定目标后显示和存储稳定 ID，见[裁定](3_references/AGENT.md#2026-12-18-人类裁定)。旧审核中的保存调度、离开保护和协议补全已有实现，勿按早期清单重复创建。

ID 引用迁移还间接使用旧配置和错误结构。新增的仅供构建历史脚本使用的两份依赖快照位于 scripts/migration/frozen-id/server/shared，已核对原冻结摘要。线上读取只用当前配置。

## 2026-12-19 · 第二轮复核

收紧协议创作限制不应改变历史证据及版本读取。复现用例见 [policy-limits.test.ts](../../../server/shared/policy-limits.test.ts)。发布说明按原前后端实际限制统一为 1000。编辑器不再从协议 ID 有无推断 Kind。引用校验统一传入内容类型、阶段和机密读取权限。

历史脚本直接导入的索引写入函数保留原路径。另为 version.repository.ts 和 id-reference-cutover.ts 添加构建快照以保持迁移摘要，现行业务查询和预检使用新目录。记录中的旧目录只适用于冻结脚本。

## 2026-12-19 · 复审收尾

补齐协议模板最小长度、权限入口和 STML 编辑器的 Kind 必填约束。协议发布的附件快照由判别联合约束，编辑器通过 entryId 接收引用作用域。图片任务从事务已锁定的工作区取得原图所属 Kind，覆盖只有协议权限的编辑者使用原图的场景。

2026-12-19 第二轮通过类型、配置、冻结脚本 3 项、STML 263 项、应用和服务端 2,715 项、组件 445 项。ESLint 当时有 12 条换行警告。隔离库重放后单跑协议编辑用例，验证了目录冲突、重新确认、公开下载、改绑和历史绑定。远端部署脚本测试单独复跑 52 项通过。未执行真实部署。

## 2026-12-26 档案旧入口清理

按裁定退役旧档案页面跳转、列表和详情的 `cover_label` 空字段及 `content.getTitleReferenceVersion`。停止发送 `content_titles:all`，保留档案列表与详情刷新、标题修订号、更名日志和历史迁移的校验。

现行摘要、预览、附件用量和删除影响均使用 STML。旧 Markdown 解析依赖仅由[迁移构建](../../../scripts/migration/build.ts)从[冻结快照](../../../scripts/migration/frozen-stml/server/shared/)加载。涉及这批依赖的六份历史迁移产物已通过原冻结校验。

## 2026-12-27 档案冗余字段与旧访客表

按裁定移除档案及草稿的重复时间与人员字段、两处历史下限、旧访客表和图片编辑来源的两列。图片编辑和上传替换同步停止写入。保留更名记录、实际使用的修订号、草稿创建请求去重及现行访客统计。旧访客不回填。[维护迁移](../../../migrations/20261227000200_retire_story_legacy_fields.ts)

## 2026-12-27 附件与图片编辑清理

按裁定下线旧删减版的读取、上传、删除与冲突参数，旧请求在校验时拒绝。独立公开文件继续使用现行另存、预览和普通删除。移除附件及上传列表的冗余返回值，普通替换只使用 `source`。停止在图片元数据里重复写入来源和处理参数，任务记录及已有元数据保留。

[维护迁移](../../../migrations/20261227000300_retire_attachment_legacy_fields.ts)清理七列。上传会话保留实际使用的修订号和对象验证结果，上传尝试保留执行代数。图片任务保留执行代数，图片尝试保留清理和采用记录。

## 2026-12-27 原图权限与预热

人类确认原图权限由附件所属类型决定。档案沿用『机密可读』，协议管理者可读协议原图，协议无需另获档案权限。此前 DEC-003 关于唯一原件受保护的要求仍有效，权限范围以本次裁定为准。详见[原图](5_images/AGENT-DESIGN.md#原图)和[附件读取](6_access/AGENT-DESIGN.md#谁能读)。

档案与协议共用[边缘预热](7_storage/AGENT-DESIGN.md#各后台任务)。提交前重新核对各自工作区及对象状态，读取时各自授权。未改变生产环境启用条件。

## 2027-01-01 历史迁移的卡片排版

现行 STML 允许行内卡片使用块级图注。为保留六份历史迁移的原始产物，[迁移构建](../../../scripts/migration/build.ts)沿用 `a387ca4b` 的[段落排版](../../../scripts/migration/frozen-stml/packages/stml/src/archive-layout.ts.txt)。内容卡迁移另用同一版的[卡片间距](../../../scripts/migration/frozen-content-card/packages/stml/src/card-spacing.ts.txt)和[标签排版](../../../scripts/migration/frozen-content-card/packages/stml/src/tag-layout.ts.txt)。[冻结测试](../../../scripts/migration/frozen.test.ts)仍按原摘要核对。

## 编辑与阅读走查

编号沿用 2026-12-16 的 47 个场景，按现行入口和引用规则复核。既有[11 个定向用例](#2026-12-16--编辑工作区复用)和[草稿交接记录](1_drafts/AGENT.md#2026-12-17-编辑权交接断网和冲突恢复验收)只证明各自范围。未逐项跑完人工验收。核对时记录入口、身份、数据、触发动作和实际结果，重点看窄屏深色模式、中文输入法、键盘与读屏、跨标签及跨浏览器焦点。原图和撤权的替身结果不能替代[真实存储与边缘读取](6_access/AGENT.md#待办)。

### 阅读与入口

- [ ] 1、2、8　`/story` 和草稿列表分别模拟首次加载慢、失败、无数据、过滤为空、清除筛选。切换视图时检查水合与焦点。详情分开看正文为空、无权、不存在和请求失败。详见[列表与卡片](0_pages/0_story/AGENT.md#待办)。
- 3–7　[协议目录与阅读](0_pages/1_policy/AGENT.md#目录与阅读)

### 草稿与发布

- [ ] 9–11　同一稿在两个标签页交接。模拟失权、被删除、读稿失败、`authoredSource` 超时、页面恢复可见，确认没有误建稿、残留编辑权或迟到写入。
- [ ] 12–15　比较输入、引用检查、纯续租、保存中、已保存和与正式版一致时的提示。首稿断网两个心跳后重连，区分失权、修订冲突与单纯租约变化。旧输入仍可手动复制，拒绝剪贴板权限后可恢复，不能静默覆盖他页内容。
- [ ] 16–18　应用更新时继续输入，阻断保存再重试。重复返回、刷新、取消和超时后核对最新修改。分别在编辑区、预览、查找框、外层按钮、全屏和图片弹窗检查[保存与发布快捷键](1_drafts/AGENT.md#2026-12-16-保存与编辑权裁定)实际发出的请求。
- [ ] 19、20　无云稿、有云稿、保存中各试一次舍弃。延迟确认和回应，再输入或切换账号。删除影响弹窗打开后切回页面，核对快照、失权及取消。检查[引用分组](3_references/AGENT.md#待办)。
- 21–25　[协议编辑与发布](0_pages/1_policy/AGENT.md#编辑与发布)
- [ ] 两端都保存含语法错误、缺失字段、无效引用和一处合法引用的原文，再重开。仅合法目标记入索引，发布失败时定位原文、保留草稿。修正后确认旧索引已更新。区分正文诊断、权限错误和断网，检查重复提示。

### 编辑器与预览

- [ ] 26、27　正常与全屏模式重开、切换明暗主题，用键盘遍历工具栏、诊断、查找替换和关闭按钮，核对焦点、选区、滚动和读屏。参考[旧编辑状态](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L608-L760)。
- [ ] 28–31　尝试缺失分隔符、非法属性、协议缺少适用范围、空正文和无效版本。区分输入中的名称和稳定 ID。悬停只解析 ID，核对深色文字、诊断范围、原文行号、重命名、删除、同名重建、超时与失效占位。传输错误和正文诊断不能相互覆盖。
- [ ] 32　单独中断附件、档案或协议来源，区分初次失败、有快照和无匹配。空值、`@`、名称、数字目录和 ID 各走一次[逐级补全](2_STML/AGENT-DESIGN.md#补全)。核对普通档案、协议最新版与数字版、同类型限制，测试中途退格、换目标、输入法、撤销与重做。
- [ ] 33　对照预览和阅读页的空正文、部分可渲染、仅错误、资源失效、无权、封面加载失败和大图。检查机密目录有无权限、图注中的链接、卡片底边、轮播两行提示及首次滚动后收起。[原正文与预览场景](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L761-L845)中已退役的 Markdown 语法不沿用。

### 附件与图片

- [ ] 34–38　检查空工作区、首载失败、未引用长路径、选择器打不开、粘贴命名、只有孙级文件的目录和上传迟到。多选拖入属性、错类型及非法落点不得修改原文，合法落点按[复制和插入 STML](4_attachments/AGENT-DESIGN.md#复制和插入-stml)检查。换稿、重新持权或销毁页面后旧上传不得写进新稿。
- [ ] 39–42　按[附件走查](4_attachments/AGENT.md#待办)复核失败、暂停、处理中、重选、冲突分组、预约、冻结和混合选择。确认菜单理由可见。协议即使由同时持有档案权限的管理员操作也不得创建 `docs.good`。
- [ ] 43、44　以普通读者查看有无公开删减版的机密附件。分别右击普通、机密和冻结图片，核对回退、覆盖、另存和[原件保护](5_images/AGENT.md#代码与-law-的出入)。
- [ ] 45–47　分别测试云稿引用、本地未保存引用与检查失败。全屏和分栏拖到标题、分隔条时并发改名。预览与公开页分别打开空目录、同名嵌套文件及不同冻结版目录，核对可读范围。

[旧需求批次](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-NOW.md#L11-L28)中已有浏览器走查的撤权、限速加载、失败占位和大图切换保留原证据。旧名称链接、摘要内回退插入正文等做法已经由[稳定 ID](3_references/AGENT-DESIGN.md)和现行落点规则取代。
