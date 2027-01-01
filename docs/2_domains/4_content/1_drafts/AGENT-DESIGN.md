# AGENT-DESIGN：草稿机制的实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：档案和协议共用的保存、编辑权与通知，档案的草稿命令、发布、舍弃、删除、列表和编辑页。协议的预览、发布与排期另见[协议页](../0_pages/1_policy/AGENT-DESIGN.md#协议发布)
- 对应 LAW：[SID#2.4.1.LAW](LAW.md)；总则见 [SID#2.4.AGENT-DESIGN](../AGENT-DESIGN.md)

## 入口

| 位置 | 内容 |
| --- | --- |
| `server/services/content/kinds/story/draft.service.ts` | 档案的新建、读取、列表、取得编辑权、草稿命令 |
| `server/services/content/kinds/legal/policy-admin.service.ts` | 协议的草稿基线、预览、发布、排期及恢复来源 |
| `server/services/content/drafts/draft-auth.service.ts`、`lease.repository.ts` | 档案和协议在事务内复核身份、权限及编辑权，取得、续期或交还租约 |
| `server/services/content/drafts/draft-version.repository.ts`、`server/services/content/versions/write.ts` | 两类草稿共用的正文修订、版本和引用写入 |
| `server/services/content/kinds/story/draft.repository.ts`、`draft-summary.ts` | 读取草稿行、从正文前 4096 字符取标题 |
| `server/services/content/drafts/draft-notifications.ts`、`draft-sync.service.ts` | 两类草稿共用的通知入队、MQTT 读取凭据与订阅权限 |
| `server/shared/content-draft.ts`、`server/shared/types/content-draft.ts` | 编辑身份、版本标记、租约时长、命令和回执的类型 |
| `app/features/content/drafts/draft-session.ts` | 两边共用的保存调度和待确认状态 |
| `app/features/content/kinds/legal/draft.ts` | 协议版本核对、恢复来源、编辑权交接及发布前复核 |
| `app/features/content/kinds/story/draft.store.ts` | 档案租约、命令回执、正文快照、恢复区 |
| `app/features/content/kinds/story/editing.ts` | 档案状态文字、发布、舍弃、删除和上传许可 |
| `app/features/content/kinds/story/draft-list.ts`、`app/components/MyContent/Story/DraftList.vue` | 未发布草稿列表 |
| `app/pages/story/[id]/edit.vue`、`app/middleware/require-story-draft-auth.ts` | 档案编辑页和权限检查，路由 `/story/new/edit`、`/story/draft-<id>/edit`、`/story/<id>/edit` |

## 数据库结构

### `content_story_drafts`

| 列 | 含义 |
| --- | --- |
| `id` | 32 位十六进制随机串 |
| `entry_id` | 统一的内容实体 ID，可关联未发布档案和协议租约；实体删除时级联 |
| `story_id` | 已绑定的档案 ID，唯一且删除时级联。未发布的档案和协议租约都为空 |
| `created_by`、`create_request_id` | 创建者和请求 ID 组成唯一键，用于识别新建请求的重试 |
| `namespace_revision`、`title_revision` | 保存时记录的附件命名空间和档案标题修订号。快照优先返回当前修订号 |
| `published_main_revision` | 草稿基于的正式版版本号；未发布时为空 |
| `unpublished_changes` | 草稿与正式版是否不同 |
| `lease_epoch` | 编辑权的代数，每次被取得加一 |
| `lease_actor_id`、`lease_session_id`、`lease_page_id`、`lease_token_hash` | 当前持有者：用户、登录会话、页面、令牌哈希 |
| `lease_until` | 编辑权到期时间；让出时置空 |
| `last_command_seq`、`last_command_hash`、`last_command_result` | 最近一条命令的序号、指纹和回执，用于重放 |

草稿的 STML 源码、修订及可选的双 AST 保存于 `content_versions` 中的无版号版本。档案草稿的 `source` 直接取版本源码，API 的 `draft_revision` 取版本行的 `revision`，用于确认发布和舍弃。草稿附表原有的同名列在[维护迁移](../../../../migrations/20261227000000_retire_story_snapshots.ts)中移除。版本行的 `source_revision` 只在源码改变时递增，用于核对 AST。档案和协议通过[同一份草稿仓储](../../../../server/services/content/drafts/draft-version.repository.ts)写入版本。没有草稿时取该实体所有版本的最大修订加一，从未有过版本时从 1 开始。更新时每次保存增加一次 `revision`，即使正文没有改变。

草稿创建时间、更新时间和更新人保存在 `content_versions`。租约续期不改变正文更新时间。

协议第一次申请编辑权时即可有 `content_story_drafts` 行，第一次保存才有草稿版本。发布或舍弃后仍保留租约行。判断有没有草稿查 `content_versions.draft_slot`，不能看租约行是否存在。协议编辑接口的 `draft_id` 是草稿版本 ID。档案的草稿 ID 则是附表的 `id`，首次发布后继续沿用。

## 编辑权

- 租约时长 `draft_lease_ms()` = 保活间隔 + 2 × 请求超时 + 余量，按当前配置是 10 + 2 × 5 + 3 = 23 秒。
- 档案取得编辑权时，`acquireDraft` 核对 `expected_epoch` 和数据库时间。仅在租约空闲且代数一致时增加代数、清空命令记录并授予新租约。其他情况只返回快照。`occupied` 取决于剩余租期，过期但代数落后时它也为假。若原取权回包丢失，用相同页面、令牌和预期代数重试，仍在原租期内的持有者能从 `owned` 认出上次成功。重试不续期。
- 两类草稿共用[编辑身份](../../../../server/shared/content-draft.ts)。`page_id` 和 `token` 分别用 16 和 32 个随机字节，编码为 32 和 64 位小写十六进制字符串。持有者必须同时匹配用户、登录会话、页面、代数和令牌。
- [协议](../0_pages/1_policy/AGENT-DESIGN.md#编辑与恢复)的 `editLease` 合并取权和续期。空闲时同样增加代数，当前持有者可续期，其他页面只能读。保存、舍弃和发布都要带上完整租约。发布提交时交还编辑权，失败回滚不让权。
- 两类草稿保存、舍弃和发布都在事务内锁住用户、登录会话、令牌和租约。通知入队后再按数据库时间复核会话、令牌和租约，过期则回滚。已提交操作的重放另按各自的回执规则处理。
- 档案编辑页把截止时间算得比服务端早一个余量，到点就停止编辑，状态变为“连接中断”，不等网络报错。
- 档案续期按命令回执处理，见下表。编辑页无输入时仍按保活间隔发送不带 `source` 的 `sync`。
- 档案页面隐藏、`pagehide` 或离开时，先等在途命令结束。结果未知的命令按原序号和载荷重放。`release` 可携带未确认的最新正文，但已被明确拒绝且未修复的正文留在恢复区，只发不带正文的 `release`。如果 `release` 首次触发正文校验失败，服务端会续租，此时再用下一序号让权一次。成功后 `lease_until` 置空。
- 两类编辑页关页时都尽力让权。[请求客户端](../../../../app/composables/useTrpcClient.ts)只给小于 64 KiB 的档案 `release` 和协议 `editLease` 释放请求加 `keepalive`。浏览器仍可能丢弃请求，未成功让权时靠租约到期兜底。
- 客户端单发档案的 `createDraft`、`listDrafts`、`getDraft`、`acquireDraft`、`commandDraft`，两类草稿共用的 `draftSyncCredentials`，以及协议的 `editLease`。协议的保存、舍弃、预览和发布仍走普通批量通道。
- 档案的 `createDraft`、`getDraft`、`acquireDraft`、`commandDraft` 和协议的 `editLease`、`saveDraft`、`discardDraft`、`preview`、`publish` 都带 [`source_format: 'stml-id-v2'`](../../../../server/shared/content-draft.ts)。[输入校验](../../../../server/trpc/schemas.ts)拒绝旧版本及未声明的参数，校验后去掉标记。版本不符时两边都停止重试，提示刷新。有未保存的输入时保留本地文本，提醒先复制源码。档案编辑器收到缺少 `source` 的旧快照时也按版本不符处理。

## 档案草稿命令

`commandDraft` 处理 `sync`、`release`、`publish`、`reset`、`delete` 五种命令，每条都带租约和序号 `seq`。只有 `sync` 和 `release` 可以带 `source`。空字符串表示保存空正文，省略表示只处理租约。

处理顺序：
1. [事务](../../../../server/services/content/kinds/story/draft.service.ts)开始前先定位所属档案与实体。通常依次锁定标题命名空间、已绑定的档案、内容实体和草稿，再复核身份与权限。发布、舍弃、删除独占标题命名空间。只有不带 `source` 的 `sync` 跳过前三步的显式加锁，仍锁读草稿并鉴权。若首发改变了绑定，重新定位再进事务。
2. 同一持有者、同一序号和同一指纹命中保留的最后一条回执时，直接返回该回执和当前快照。原持有者让权或租约过期后也可查到仍保留的回执。重放不续期。已删除的草稿没有可重放的行。
3. 其他请求先检查持有者与剩余租期，再检查序号是否恰好加一。`lease_lost` 和 `command_order` 不消耗序号，也不续期。
4. 带正文时先按 UTF-8 字节数检查 `sourceMaxBytes`，再解析 STML、保存源码并用[有效引用](../3_references/AGENT-DESIGN.md#写法细则)更新索引。服务端读取当前附件命名空间与标题修订号。
5. `publish`、`reset` 要求 `expected_revision` 等于当前 `draft_revision`，否则返回 `snapshot_changed`。
6. 执行命令本身，见下表。400、409、413 类的业务错误回滚到保存点，回执记为 `validation_failed`。
7. 提交前再核对租期及权限。若草稿仍在，记录序号、指纹及回执。只有成功的 `release` 清空截止时间。其他被记录的结果都会续期，包括 `snapshot_changed` 和 `validation_failed`。若删除了草稿，直接返回回执和空快照。事务外抛的错误不留本次回执。[服务测试](../../../../server/services/content/kinds/story/draft.service.test.ts)

| 命令 | 效果 |
| --- | --- |
| `sync` | 有正文时保存，续期编辑权 |
| `release` | 有正文时先保存，成功后让权。不带正文时仅让权 |
| `publish` | 未发布的：`create_story` 建档案，草稿绑定 `story_id`。已发布的：先核对正式版版本号等于 `published_main_revision`，再 `update_story` |
| `reset` | 已发布时先核对正式版的源码、哈希和逐处绑定，再将原文写回草稿，按当前可用目标重建草稿索引，`unpublished_changes` 置 0。未发布时删除草稿 |
| `delete` | 已发布的：`delete_story`，草稿随外键删除。未发布的：删除草稿 |

`create_story` 和 `update_story` 由草稿事务调用，写权限在服务端核对。提交内容还需通过[发布校验](../2_STML/AGENT-DESIGN.md#发布校验)。

正式版以 LF 写入。发布成功时，关联草稿在同一事务内采用正式版的实际正文和发布基线。自动同步和让出编辑权继续保存提交的原始草稿文本。[草稿命令](../../../../server/services/content/kinds/story/draft.service.ts)

页面一侧（`draft.store.ts`）：
- 自动保存节流 `app.content.draft.saveThrottleMs`（`config/app-settings.yaml`，现为 1 秒）：距上次带正文的 `sync` 不足 1 秒时只排定时器，停手后的最后一段输入也会保存。
- 同一时刻只有一条命令在途（`flight`），这时再发命令就复用它；发布、舍弃、删除、让出都先等在途的命令结束。
- 先核对命令种类和序号，再处理编辑权。即使租约已过期，重放得到的成功回执仍能确认带正文的 `sync`、`release` 或已发布档案的 `reset`。本地保留发出时的输入供比较，舍弃时不向服务端发送这份输入。发出后又改过的正文继续待存，失权时进入恢复区。回执被拒或不匹配时不按成功处理。
- 站内离开前的 `flush_changes` 等在途命令，然后跳过节流保存最新正文。失败或达到整次导航等待期限后停止追加请求，在途回执仍可确认它对应的正文。
- `configure` 记录当前页面的身份，异步请求另按 `generation` 核对代次。403 会作废在途请求并清空草稿，当前页面仍能在换号或重新获权时重连。新页面接管同一份草稿后，旧页面的身份监听、回包和卸载清理均不能影响新会话。

## 档案操作日志

[草稿服务](../../../../server/services/content/kinds/story/draft.service.ts)的创建、发布、舍弃和删除均不写[操作日志](../../1_accounts/AGENT-DESIGN.md#操作与业务记录)。编辑会话、命令回执、重试和删除行为仍由草稿事务处理。旧日志不再展示，按原到期时间清理。

## 新建档案

`createDraft` 带页面生成的 `request_id`。同一用户重复提交时，`ON DUPLICATE KEY` 返回已有的那份。[新草稿模板](../../../../server/shared/content-story-html.ts)默认标题为『新建档案』，带评分标签 `/人上人` 和空段落 `<p></p>`，作者按需补写 `time`。成功后页面用 `replace` 跳到 `/story/draft-<id>/edit`，首次发布后再跳到 `/story/<story_id>/edit`。

## 未发布草稿列表

读不到非空标题时显示『—』。列表左上角按现有草稿提供『修改草稿』（已绑定档案）和『未发布』（未绑定档案）筛选。未选时显示全部，选中多个时匹配任一项。筛选按钮和卡片上的对应标签默认描边，选中后实底。切换视图时保留选择，与已发布档案的标签筛选相互独立。

`listDrafts` [先限定档案类型并关联草稿版本](../../../../server/services/content/kinds/story/draft.repository.ts)，一次返回 `story_id` 为空或 `unpublished_changes = 1` 的全部草稿，按更新时间倒序（同一时刻再按 `id` 倒序）。标题从正文前 4096 字符的 Front Matter 里取，不返回正文。列表页按保活间隔轮询，并订阅结果里的 `channel`。`DraftList` 在顶层 await 首次请求（水合期间跳过），只在浏览器取数。列表页在切换时借此保留旧视图，见 [档案列表页](../0_pages/0_story/AGENT-DESIGN.md#入口)。

尚无数据且正在取数时，[草稿列表](../../../../app/components/MyContent/Story/DraftList.vue)用 `MyLoading` 显示转圈。收到空结果时显示『还没有草稿~』。请求失败时显示带刷新图标的大号描边按钮『重新加载』。首载失败提示『草稿列表加载失败，请重试』。临时刷新失败提示『草稿列表更新失败』，保留原列表和订阅。403 时立即清空列表、退订私有频道，提示『当前身份无权访问云端草稿』。连续后台失败只提示一次，手动重试失败可再次提示。

## 通知

两边都在写草稿的事务中调用 [enqueue_draft_refresh](../../../../server/services/content/drafts/draft-notifications.ts)。浏览器订阅服务端下发的 `channel`，收到通知再按原权限读取。单纯续租不发通知，否则每次收到通知去核对编辑权，又会引出下一条通知。

| 订阅什么 | 档案 | 协议 |
| --- | --- | --- |
| 单份草稿（`content_draft`） | 按草稿 ID。取得编辑权、保存正文、发布、重置、让权或删除时通知 | 按事项的 `entry_id`。取得或交还编辑权、保存、舍弃或发布时通知 |
| 列表（`content_drafts`） | 未发布草稿列表。新建、保存正文、发布、重置、让权或删除时通知 | 协议管理列表。第一次保存、舍弃或发布时更新『有草稿』，单改正文不刷新整页 |

协议在第一份草稿之前就有事项，舍弃后也还是这个事项。因此版本列表和编辑页从第一次打开起就能收到这份草稿的变更，草稿重建后不用换频道。档案发布另见[档案订阅](../0_pages/0_story/AGENT-DESIGN.md#数据加载与更新)，协议发布另见[加载与更新](../0_pages/1_policy/AGENT-DESIGN.md#加载与更新)。私有连接凭据及按内容类型授权见 [SID#2.5 的通知送达](../../5_operations/AGENT-DESIGN.md#通知送达)。

[tRPC 入口](../../../../server/api/trpc/%5Btrpc%5D.ts)对档案的五个草稿接口及 `draftSyncCredentials` 设置 `Cache-Control: no-store`，协议接口设置 `private, no-store`。鉴权失败和混合批量请求也受保护。报错日志保留请求编号、接口路径及错误码，省略异常详情。

## 档案编辑页

档案编辑页在创建页面实例时[解析路由 ID](../../../../app/utils/route-id.ts)。草稿和引用查询使用同一档案编号，传给编辑器的 `entryId` 为不带前导零的十进制字符串。`new` 和 `draft-<32 位小写十六进制字符>` 保留独立入口，其他无效编号返回 404。

云端草稿就绪时，连接转圈淡出，随后编辑内容淡入。编辑页复用全站页面的过渡时长和减少动态效果设置。

编辑页头与[详情页](../0_pages/0_story/AGENT-DESIGN.md#特殊标签)共用评分水印。新增、更换或移除草稿里的评分标签时，水印随之更新。已发布档案的浏览量取自已有的列表摘要。编辑页不显示最近访客，也不记录到访。

首次读取或新建草稿失败时，显示『重新加载』并以 Toast 说明失败来源。按原保活间隔自动重试，连续失败时保留按钮并合并 Toast。手动重试期间显示连接转圈，失败时可再次提示。新建重试复用同一页的 `request_id`。首次读取确认 404 时返回档案列表。确认 403 时显示云端草稿无权访问并停止打开请求。

### 状态文字

失去完全权限或尚无云端快照时，由[编辑页](../../../../app/pages/story/%5Bid%5D/edit.vue)显示占位。连接占位与编辑内容使用 `site-page` 的先出后入过渡，减少动态效果时直接切换。

有快照后，[编辑会话](../../../../app/features/content/kinds/story/editing.ts)把状态交给 [`editor_status`](../../../../app/features/content/editor/editor-messages.ts)，按下表顺序取第一项。收到有效草稿响应后清除断线提示，包括不带正文的续租成功。可定位的拒绝原因在编辑器中标出。

| 条件 | 文字 |
| --- | --- |
| 有待恢复输入且未要求升级 | 编辑权已变更，恢复区可用 |
| 连接中断且有未确认修改 | 连接中断，修改尚未保存 |
| 连接中断且没有未确认修改 | 连接中断 |
| 有错误提示且未定位到源码 | 显示该提示 |
| 正在让出 | 正在保存并让出编辑权…… |
| 暂不可写，无显式操作，也未确认其他页面占用 | 正在取得编辑权…… |
| 正在发布、舍弃或删除 | 正在处理草稿…… |
| 恢复区已关闭且仍显示同一云端版本，没有未确认修改 | 草稿与云端一致 |
| 别的页面持有 | 其他页面正在编辑 |
| 有未确认修改且有可定位的保存错误 | 保存失败，修改尚未保存 |
| 有未确认的输入 | 修改待保存…… |
| 尚未首次发布，或有已保存的未发布修改 | 草稿已保存，尚未发布 |
| 与正式版相同 | 与已发布版本一致 |

### 恢复区

编辑权被拿走时，`draft.store.ts` 的 `lose()` 把未确认的输入放进 `recovery`，编辑器换成云端正文并变为只读。只有 `null` 表示没有待恢复的输入。档案编辑页按 `has_recovery` 打开[恢复区](../../../../app/components/MyContent/DraftRecovery.vue)。重新取得编辑权后可恢复原文，也可恢复尚未保存的清空操作。

协议编辑页沿用『最后一舞』提示和通栏复制按钮，不再显示只读文本框。关闭弹窗后本地正文仍在编辑器中，可重新打开恢复区。修订冲突时另显示覆盖云端的提示和『采用最新修订号并保留本地文本』按钮。

待恢复内容为空字符串时，提示清空操作尚未保存，隐藏复制按钮并允许直接关闭。待恢复内容非空时，档案编辑页首次点击『复制未保存内容』前隐藏关闭按钮，按 Esc 或点击遮罩也无法关闭。点击后尝试把原文写入剪贴板，同时恢复关闭入口。复制成功或失败都通过 Toast 提示，弹窗保持打开。关闭档案恢复区会将 `recovery` 重置为 `null`。恢复区只存在内存里，不写本地存储。

### 编辑器状态

- 用户 ID 或『蠢猪档案·完全』的实际授权变化时，`editing.ts` 清空正文、恢复区和命令状态。无关的权限变动保留会话。草稿失效、换成另一份草稿、其他页面接管租约或成功舍弃时，原编辑器会话也结束
- 同一草稿刷新或重新取得编辑权时，编辑器、粘贴命名弹窗及附件选择现场保留。租约代数变化或外部正文实际替换整篇文档时，清空旧文档的撤销和重做记录。编辑器自己发出的正文同步保留历史，即使粘贴和撤销发生在父组件更新前。[同步回归](../../../../app/components/MyContent/Stml/EditorUsage.nuxt.test.ts)
- 界面状态：按账号和草稿 id 分开存在 localStorage，键为 `stupig:editor-view:<用户 id>:<草稿 id>`。记录全屏、编辑或预览、预览视角、分栏比例、附件栏宽度、正文是否有焦点、光标选区，以及编辑区、预览区和页面的滚动位置（`app/features/content/stml/view-state.ts`）。隐藏页面、`pagehide`、卸载时写入，挂载后恢复。首次发布沿用同一个草稿 id 和界面状态。存储不可用或记录损坏时用默认值
- 离开时若焦点在正文，切回标签或重进同一草稿后，等正文可见并取得编辑权，再从原光标或选区继续输入。同一标签沿用编辑器当前选区。焦点在查找框、弹窗或其他控件时，由该控件继续接收输入
- 收到云端正文快照时将选区截到新正文范围内，保留视口。图片、字体等布局晚到时继续恢复滚动位置，用户滚轮、触摸、按指针或按键就停止恢复（`app/features/content/stml/editor.ts`）
- 上传字节、等待图片处理、刷新附件目录时可继续编辑。粘贴和拖入文件会记住当时的插入点，随正文改动调整。等待时若整段被替换，撤销替换后插入点回到原段落内的位置。附件落地后按实际附件 ID 插入，保留当前选区和焦点。[插入位置回归](../../../../app/features/content/stml/editor.test.ts)
- 附件落地时若正在处理发布等显式草稿动作，等操作结束后再尝试插入。仍在原档案编辑页而自动插入失败时，每批提示一次『附件已上传，但自动插入正文失败，请手动插入~』。页面在后台时，切回本页再提示。
- 查询引用时仍可输入和保存，暂缓发布。查询结果只应用到仍与请求匹配的引用。
- `EditorState.readOnly` 与 `EditorView.editable` 控制编辑界面。[编辑器](../../../../app/features/content/stml/editor.ts)在应用事务前检查写入许可。只读或 `allow_write()` 返回 `false` 时，正文改动只放行标注 `referencePresentation` 的程序更新。被拦截的撤销和重做保留历史记录，光标移动等未改正文的操作仍可执行。

### 操作

- 将云端草稿转为正式版称为『发布』。从未发布的草稿显示『首次发布』按钮，已有正式版时显示『发布』按钮。图片编辑器关闭时，Ctrl+S / ⌘S 先执行 STML 自动修复，再保存云端草稿。后台自动保存保留输入原样。主动发布先执行 STML 格式化，再同步最新草稿并校验待发布的源码。遇到 `error` 时以 Toast 提示首个错误并停止发布，`warning` 留在编辑器中，允许发布。成功后提示『档案已发布』。见 [STML 发布校验](../2_STML/AGENT-DESIGN.md#发布校验)、[图片编辑器快捷键](../5_images/AGENT-DESIGN.md#图片编辑器)。
- 站内导航离开当前编辑路径时，若仍有未确认修改，最多等待一个 `requestTimeoutMs`（现为 5 秒）保存最新正文。保存失败或超时后仍有未确认修改时，弹出『草稿尚未保存』。左侧是纯文字按钮『离开』，右侧是默认聚焦的实底按钮『留下』。关闭弹窗等同留下。点击留下保留正文，连接恢复后可按原序号补发。继续离开由卸载流程保存并让权。只有续租失败且正文已确认时可以直接离开。
- 仍有未确认修改时注册 `beforeunload`。浏览器接管刷新和关页的离开提醒。恢复区里还保留未保存文字时也启用离开保护，文字供作者复制保留。
- 当前可写时，若档案尚未发布、已有未发布修改或有待保存输入，就显示『舍弃草稿』按钮。只读、断线、正在取得编辑权或处理显式操作时隐藏按钮。点击后用确认气泡『确定要舍弃草稿吗？』，确认时如果版本、输入或写入许可已变，就不执行。
- 删除：点击原按钮后先查删除影响，等待时该按钮转圈并禁用，成功后才打开 `MyContentDeleteImpact`。失败显示 Toast『引用检查失败，请重试后再删除』，可再次点击原按钮重试。
- 删除确认保留“空城计？”标题，依次显示删除说明、引用影响和检查时点。『草稿引用』组的右侧提示云端草稿命中，组内另列当前未保存的修改中的引用位置。完整分组和位置规则见[删除前的引用确认](../3_references/AGENT-DESIGN.md#删除前的引用确认)。
- 检查时点说明居右。引用链接用 `.link` 的底边作为下划线，悬停时加粗
- 图标与文字的对齐沿用 [SID#0.1 的界面惯例](../../../0_overall/1_architecture/AGENT-DESIGN.md#界面惯例)。
- 草稿被删除（404）时跳回 `/story`。

## LAW 没写的细节

- 编辑页的标题固定为“蠢猪档案 - 编辑”，并设 `noindex, nofollow`。
- 页头摘要从当前源码解析。YAML 无效时标题显示『—』，不会沿用旧摘要。仅正文有错时仍显示有效标题。面包屑取[已发布标题](../0_pages/0_story/AGENT-DESIGN.md#详情页)。
- 从未发布的档案草稿在附件区显示『发布档案后即可上传附件』。

## 验收标准

| 条目 | 测试 |
| --- | --- |
| 连续输入时按时保存最新正文、合并在途等待、取消离页确认 | [共用会话测试](../../../../app/features/content/drafts/draft-session.test.ts) |
| 协议的编辑权交接、恢复、发布前复核和服务端事务 | 见[协议页验收标准](../0_pages/1_policy/AGENT-DESIGN.md#验收标准) |
| 开始只读，从服务端取得编辑权，不用本地存储 | `draft.store.test.ts` 的 “starts read only …” |
| 被接管时未确认的输入进恢复区 | `draft.store.test.ts` 的 “moves unconfirmed input to a read only recovery area …” |
| 到保守截止时间就停止编辑 | `draft.store.test.ts` 的 “stops editing at the conservative deadline …” |
| 丢失回复后用相同序号和内容重发 | `draft.store.test.ts` 的 “retries a lost response …” |
| 租约过期后按成功回执确认保存或舍弃，仅恢复发出后的新输入 | [草稿命令测试](../../../../app/features/content/kinds/story/draft.store.test.ts) |
| 编辑中收到 403 后可在同页重新获权或切换账号，旧页面不能接管新会话 | [编辑会话测试](../../../../app/features/content/kinds/story/editing.test.ts) |
| 403 清空草稿列表并退订，临时刷新失败保留列表和订阅 | [草稿列表测试](../../../../app/features/content/kinds/story/draft-list.test.ts) |
| 最新输入确认后才发布 | `draft.store.test.ts` 的 “only publishes after …” |
| 舍弃未发布草稿会删除它 | `draft.store.test.ts` 的 “removes an unpublished draft on discard …” |
| 舍弃的确认绑定当时的版本和输入 | `editing.test.ts` 的 “binds destructive reset approval …” |
| 区分空闲草稿和被别的页面占用的草稿 | `editing.test.ts` 的 “distinguishes an available draft …” |
| 档案未发布前不能上传附件 | `editing.test.ts` 的 “rejects attachment uploads before a story exists” |
| 跨标签页、过期、丢失回复、舍弃的完整流程 | `tests/e2e/content-draft-*.spec.ts` |
| 服务端的租约判定、命令序号、重放、`snapshot_changed`、发布基线、`reset`、列表查询范围与排序 | [draft.service.test.ts](../../../../server/services/content/kinds/story/draft.service.test.ts)使用数据库替身。实际的写入、回滚和并发见[临时库专项](../../../../scripts/verify/cloud-drafts.ts) |
| 页头评分预览、浏览量与恢复区对话框 | [编辑页组件测试](../../../../app/pages/story/[id]/edit.nuxt.test.ts) |

## 档案和协议共用的草稿会话

[编辑工作区](../../../../app/components/MyContent/EditorWorkspace.vue)用 Ctrl+Alt+P（macOS 为 ⌘⌥P）触发『发布』或『首次发布』，沿用按钮的可用状态及校验。协议进入发布预览，仍需手动确认发布。Ctrl+Enter 不发布，避免使用 Ctrl+Shift+Enter 操作卡片时误触。输入法组合、长按重复、弹窗和其他输入框不触发发布。

[保存调度](../../../../app/features/content/drafts/draft-session.ts)从适配器读取能否写入、是否有未确认内容。两边都按上一次带正文的请求开始时间节流（`saveThrottleMs`，当前 1 秒）。第一笔可以立即保存。连续输入只更新待存正文，不推迟定时器。已有请求时等回包，再按最新输入和剩余间隔安排下一次保存。快捷键、离页和应用更新可以跳过定时等待，拿到确认才继续保存新输入。若加入的普通同步仅因节流未发包，强制保存重新检查会话和发送条件，再直接推进。失权、明确拒绝和需要重新同步时结束等待。超时只结束这次等待，已发请求仍可确认自己的快照，后续自动保存按原策略继续。

- 云端 A，发出 B 后又改回 A，仍算未确认。只有 B 确认且最新输入也已保存，才能显示已保存。仅续租不算带正文的请求。已保存未发布、未确认、恢复区有内容分别判断。
- 档案和协议都以 `ReferenceEditorSnapshot.source` 同步当前源码，包括未完成的输入。语法、摘要和引用诊断不阻止存稿，引用问题只影响发布资格。草稿状态和离页确认看最新输入是否已获云端确认。权限、编辑权、修订冲突和正文大小限制照常检查。
- 两类草稿和两类正式版都按[共用版本写入规则](../AGENT-DESIGN.md#实体与版本)处理缓存和引用。
- [页面绑定](../../../../app/features/content/drafts/draft-page.ts)接入[离开保护](../../../../app/features/content/drafts/draft-leave.ts)及[应用更新工作表](../../../../app/features/app-update/work.ts)。Ctrl+S / ⌘S 调用编辑器格式化后等待草稿保存，图片编辑器在捕获阶段优先处理。隐藏通知与 pagehide 合并。换号、重开或卸载取消旧离页等待，确认只对弹窗打开时的输入有效。更新前再次检查未确认输入、恢复区和业务操作。档案在可复用的 Pinia store 登记更新保护，协议在编辑页作用域登记，浏览器监听均随页面清理。

| 差异 | [档案](../../../../app/features/content/kinds/story/draft.store.ts) | [协议](../../../../app/features/content/kinds/legal/draft.ts) |
| --- | --- | --- |
| 写入凭据 | 同一租约、命令序号及载荷重放，核对回执种类和序号 | 保存携带草稿 ID、修订、正式版 ID 和租约。结果未知先读版本，原稿须匹配下一修订、基线、正文及预期恢复来源。首次保存前按[服务端规则](../../../../server/services/content/drafts/draft-version.repository.ts)取所有版本的最大修订加一，包括已排期、已取消的版本，无历史时从 1 开始。即使正文相同，跳过修订也需要显式合并。基线未变可重试，有分歧则等显式合并 |
| 同步和交接 | `sync` 保存或单独保活都续租。`useSyncedData` 接收通知和轮询，按服务端剩余租期保守禁写。隐藏时由 `release` 携带可保存的最终正文 | 正文成功载入后才取权。保存不续租，另按共用的 `keepaliveIntervalMs` 每 10 秒保活，收到本项草稿通知或 `policies:all` 时核对版本。隐藏先限时保存，随后[立即交还已持有的租约](../0_pages/1_policy/AGENT-DESIGN.md#编辑与恢复)，回到前台先禁写再核对。干净页跟进云端，草稿消失时按需读取正式版的编辑源码或初始模板 |
| 失权和发布 | 未确认输入进入[恢复区](../../../../app/components/MyContent/DraftRecovery.vue)，重新持权后可恢复。发布命令前同步并校验最新快照 | 仅失权先重新取得并核对。分歧时保留本地正文，显式采用最新修订后才允许覆盖。[协议页](../../../../app/components/MyAdmin/PoliciesView.vue)确认发布时暂停续期，等在途租约请求结束，核对本页编辑权、修订、预览摘要、模式、原因和排期，随发布请求提交租约 |

协议适配器把草稿 ID、修订和已确认的恢复来源 `restored_id` 一起更新。加载、采用云端稿、显式合并及保存确认都使用这份基线。保存成功后版本列表可能尚未刷新，下一次保存直接使用已确认的来源。

发包前固定目标草稿 ID、正式版基线、预期下一修订、源码和预期恢复来源。仅显式恢复时提交 `restored_from`，预期来源为所选历史版。普通写入继承已有来源，首次普通写入的来源为空。回读时即使修订和正文均吻合，来源不同也要保留本地输入并等待显式合并。

结果未知时，先前已经发出的续租回包失效。重新持权并核对版本前，自动保存和快捷键都不能再发正文。即使结果与发送记录吻合，现有接口也只能核对云端状态，无法辨别产生完全相同结果的写入者。

协议舍弃事务只删除草稿版本。页面标记已舍弃后返回协议详情，离页交还租约并跳过追存。若导航被拦截且仍是原会话，重新加载同一事项。换号、权限变化、目标变化或卸载后清除身份。详见[协议编辑与恢复](../0_pages/1_policy/AGENT-DESIGN.md#编辑与恢复)。

第三种内容须提供可写条件、当前输入和确认基线、发送及判定结果的方法、远端通知和取权方式、恢复与让权策略。将业务操作和恢复区接入更新保护，目标或身份变化时重置调度并取消旧导航。发布、舍弃、历史版本和附件权限仍由业务方校验。
