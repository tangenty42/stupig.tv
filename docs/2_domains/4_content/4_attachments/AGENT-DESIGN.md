# AGENT-DESIGN：附件的实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：附件列表、上传受理、各种附件操作、冲突 resolve
- 对应 LAW：[SID#2.4.4.LAW](LAW.md)；引用跟随见 `3_references`；图片处理见 `5_images`；权限见 `6_access`；存储与后台任务见 `7_storage`

## 入口

| 位置 | 内容 |
| --- | --- |
| `app/components/MyContent/Attachment/Workspace.vue` | 附件列表、右键菜单、改名 |
| `app/components/MyContent/Attachment/Card.vue` | 单个 item 的显示，详情页、编辑页、resolve dialog、附件状态变更确认 dialog 共用 |
| `app/components/MyContent/Attachment/Resolve.vue` | 冲突 resolve dialog |
| `app/components/MyContent/Attachment/PrivacyConfirm.vue` | 附件状态变更确认 dialog |
| `server/services/content/attachments/privacy-confirmation.ts` | 计算机密状态及删减版关系的变化，未确认时拒绝整批 |
| `app/features/content/attachments/list-model.ts`、`list-interaction.ts` | 列表行、树、冲突标红；行选择和附件添加菜单的共享项定义 |
| `app/features/content/uploads/` | 上传队列、受理、运行时 |
| `server/services/content/attachments/uploads/upload-admission.service.ts` | 上传受理与冲突汇报 |
| `server/shared/content-workspace.ts` | `WorkspaceIssue` 及其 schema |
| `server/shared/api-error.ts` | `BATCH_REJECTED` 的 `items`、`valid_count`；`PRIVACY_CONFIRMATION` 的 `changes`、`total`、`digest` |

## 细则

- 详情页和编辑页的附件列表首次请求期间显示骨架。首载失败时在空态位置显示带刷新图标、大号描边次要样式的『重新加载』按钮，并以 Toast 提示『附件列表加载失败，请重试』。成功取回空目录时显示『暂无附件~』。刷新失败保留已读目录，提示『附件列表更新失败』。连续后台失败只提示一次，手动重试失败可再次提示。
- 附件目录是 `content_attachments` 里的一棵树，按 `entry_id` 归属档案或协议。每个工作区有一个根节点，`parent_id` 为 0，文件夹为显式行。行 ID 和对象键在改名及移动时保持稳定。协议发布会用 `frozen_at_version` 记录首次冻结版号，冻结状态约束工作区命令、上传采用、图片替换及退役任务。公开取件还要求由已生效的协议版本引用。 [工作区实现](../../../../server/services/content/attachments/workspace.repository.ts)
- 工作区节点的 `version` 由 `node_version` 根据节点及其子树的 ID、父节点、名字、`node_revision`、对象键、版本和机密状态计算。命令携带此版本，文件夹中任一项变化都会使旧版本失效。附件对象不再重复返回节点版本。
- 名称长度按字节计，上限 255；比较不分大小写，比较键 `attachment_name_key` 为 NFC 后转小写；
- 机密判定：`attachment_privacy`（`server/shared/content/attachment-path.ts`）。同一文件夹里有 `X.good` 时文件 `X` 是删减版，公开；其余看路径里是否有以 `.good` 结尾的段；
- 新数据按上述路径和配对关系写入。旧数据可能显式标记为机密，即使路径各段都没有 `.good` 也保留保护。[状态确认](../../../../server/shared/content-workspace.ts)与[事务末尾重算](../../../../server/services/content/references/reference-history.service.ts)遵守同一限制。恢复副本沿用[历史行复核条件](AGENT.md#附件历史数据与现行回执)。
- 上传受理时，目标名正好是某个 `X.good` 的删减版名则按公开受理，计算时排除即将被替换的旧文件。普通替换选择「保留原名称」时，使用新文件的扩展名，保留原文件和新文件自带的 `.good` 标记；
- 文件改名对话框锁住 `.good` 后缀。右键『设为机密／取消机密』操作条目自身的标记，不因上级文件夹的机密状态而禁用；仅继承机密的条目可添加自己的 `.good`，既继承又有自身标记的条目可移除自己的 `.good`。实际可见状态及删减版关系仍按整批最终结果判断。只有『取消机密』或文件夹改名成功移除自身 `.good`、但仍因祖先文件夹保持机密时，服务端才在成功回执中带回这些条目的最终路径，前端提示数量；添加标记不提示；
- 粘贴上传的更名弹窗与普通改名一致：用 `MyFileNameInput` 和 `split_attachment_editable_name` 把名称与扩展名（含 `.good`）分开，只编辑名称，扩展名作为固定后缀显示（[共用编辑工作区](../../../../app/components/MyContent/EditorWorkspace.vue)）。名称为空时上传按钮禁用。`MyFilteredInput` 对外部填入的默认值（如粘贴的原始文件名）也自动过滤非法字符，与手动输入的清洗一致；锁定后缀同样过滤（`MyFileNameInput` 显示层兜底，粘贴提交值在填入时清洗）；
- 附件列表、编辑器补全和两个确认弹窗的附件行用文件类型图标或文件夹展开箭头（`presentation.ts`）。机密文件和列表里的机密目录用琥珀色，删减版文件（服务端下发 `is_redaction`）用蓝色，公开用灰色。未入库的上传行由 `attachment_upload_privacy`（`list-model.ts`）按路径判断删减版。附件状态变更确认的箭头两侧用同一个文件类型图标或文件夹图标，以灰色、琥珀色和蓝色分别表示公开、机密和删减版，悬停及读屏仍提供状态文字。正文卡片和图片标条见 [STML 正文里的机密附件](../2_STML/AGENT-DESIGN.md#正文里的机密附件)。
- 附件状态变更确认由服务端判定，客户端按回执显示：
  - 附件操作（`workspace-command.service.ts`）和上传受理（`upload-admission.service.ts`）在冲突全部解决、整批写入之后、`finish_namespace_change` 之前，调用 `require_privacy_confirmation` 对比操作前后各 item 的 `{机密, 删减版}`；
  - 新上传的 item 以「目标路径上的一般 item」为操作前状态；替换类上传视为原行移到目标路径；被删除的 item 不列出，但它引起的其他 item 的变化要列出；
  - 『设为机密』和『取消机密』按实际执行的直接选中项 ID 判定免确认。最终机密状态符合指令且删减版关系未变时，省略该项。目录子孙、其他项目及删减版关系变化仍参与确认。
  - 有变化且请求里的 `privacy_digest` 与变化列表的 SHA-256 不符时，抛 `PRIVACY_CONFIRMATION`。回执的 `changes` 与摘要使用同一份完整列表，不受单批操作数量限制，`total` 必须等于列表长度。`workspace_transaction` 像 `BATCH_REJECTED` 一样回滚到 savepoint 并存回执；
  - 客户端弹 `PrivacyConfirm.vue`，按预计最终路径在一棵可滚动的树中列出全部待确认变化，底部注明「以上为打开此框时的检查结果」。「继续」带上 `digest`、换新 `request_id` 重交；变化不同则再问一次；
  - 上传发布（文件传完后落地）不再检查；
- 设为机密或取消机密、拖动移动、上传都直接提交，由上面的检查决定是否确认；
- 机密上传：路径还没有 `.good` 时自动补上；自带的 `.good` 保留生效；
- pending items 与正常 items、父代与子代不能同时选中；支持 Shift 区间选择；
- [卡片菜单](../../../../app/components/MyContent/Attachment/Workspace.vue)打开后若目录刷新，执行前按 ID 核对整组选中项的路径、节点版本、读取链接和冻结状态。任一项已变化就提示重新选择。复制 STML 时按 ID 取已确认的目录路径，避免改名中的临时路径指向同名文件。下载还要在[签发时复核](../6_access/AGENT-DESIGN.md#下载)。
- 移动弹窗里普通点击展开或折叠目录。Ctrl／Cmd／Shift 点击、左滑或 Enter 选中目标，换目录时直接替换原目标。框选只命中一个有效目标时也可换选。
- 删除不可撤销，需二次确认。原删除入口先发起引用检查，等待时显示加载状态并禁用，成功后才打开『空城计？』。失败显示 Toast『引用检查失败，请重试后再删除』，用户从原入口重试。引用结果与确认规则见[删除前的引用确认](../3_references/AGENT-DESIGN.md#删除前的引用确认)。

## 复制和插入 STML

- 附件菜单的复制操作与拖入编辑器共用 [STML 引用生成](../../../../app/features/content/attachments/drag.ts)。普通文件和文件夹生成 `<file-card src="att-id://42" />`，图片生成 `<image-card src="att-id://42" />`。上传完成后自动插入的卡片也使用自闭合写法。
- 复制或插入正文插槽时，只选文件就直接生成。只要选区含文件夹，就问一次展开方式。『仅文件夹』生成文件夹卡片，『展开直属文件』和『展开直属图片』都不递归。选区里单独选中的文件不受展开方式影响。复制时静默跳过没有符合条件直属项的文件夹，其他可生成的引用照常处理。拖入时仍提示这些文件夹。
- 展开和去重后至少有两项时，档案默认生成一组 `<carousel>`，协议和已有轮播内只生成卡片。多个片段直接连写，中间不补换行，不触发格式化。落点两侧原文保持不变。等文件夹选择或上传完成后，在映射后的原落点重新检查。
- [编辑器](../../../../app/features/content/stml/editor.ts)拖放和 `@` 共用卡片插槽判断与插入逻辑。合法插槽按指针或 `@` 位置原样插入，整个操作可一次撤销。每次拖放独立记录，连续拖入轮播再替换其中的附件时，第一次撤销只还原被替换的引用，第二次才移除轮播。[撤销回归](../../../../app/features/content/stml/editor.test.ts)覆盖这两步。无法定位、摘要其他字段、代码、注释及其他非法位置只提示，不移动落点。
- 拖入 `cover` 或卡片 `src` 的值时，先检查原始选择，必须只有一个目标。用对应的 `att-id://` 替换完整值，包括原先的查询或锚点，保留引号、注释、其余属性和图注。按路径[补全](../2_STML/AGENT-DESIGN.md#补全)地址时会保留可用的后缀。封面只接受非机密图片，图片卡只接受图片，文件卡和空链接卡也可引用普通文件夹。多选、系统目录、过期身份和类型不匹配均提示并停止，不展开文件夹。[落点判断](../../../../app/features/content/stml/editor/attachment-drop.ts)
- 仅编辑器的附件菜单显示『复制 STML』，包括已冻结的普通文件和文件夹。系统目录和只读详情页不显示该项。写入成功和失败分别提示『已复制 STML』和『无法复制 STML』。有生成结果时才写剪贴板并给出反馈。

## 提交与回执

- [工作区事务](../../../../server/services/content/attachments/workspace.repository.ts)先锁所属档案或协议工作区并核对管理权限，同一工作区的命令在数据库中串行执行。浏览器上传字节时不持有这把锁。
- 每条命令带 `request_id`，按 `(操作人, request_id)` 存回执，内容指纹不同或回执过期时返回 409。成功回执的 `refresh` 记录需要通知的投影，`{}` 表示无变化。成功后返回最新的附件目录，前端直接采用；
- [面板](../../../../app/features/content/attachments/panel.ts)按目标节点和路径判断影响范围。不相交的命令可同时提交，范围相交时须先处理前一条的结果。
- `BATCH_REJECTED` 和 `PRIVACY_CONFIRMATION` 分别展示冲突和状态变化，用户确认新选择后换请求号提交。其他[明确拒绝](../../../../app/composables/useApi.ts)（4xx 中除 401 外）会撤销命令的临时显示，提示失败并按需刷新。上传受理被明确拒绝时，准备行显示失败，替换的原文件恢复显示。用户可取消准备、另选一批文件、刷新页面或用原请求号重试。[受理回归](../../../../app/features/content/uploads/admission.test.ts)
- 断线、401、服务端异常等导致结果未知时保留原命令和请求号，清除前一次的确认选项。重试只查证或重做原请求，不能用旧的冲突选项另发新请求。[面板回归](../../../../app/features/content/attachments/panel.test.ts)
- 回执未确认时，附件命令显示『附件操作结果待确认』，上传受理显示『上传受理结果待确认』。失败的上传会话菜单用『重试』，主动暂停的会话用『继续』。上传重试沿用原受理请求或原上传会话。
- 同时有多条失败命令时，从右键菜单打开『查看失败操作』，弹窗显示该行对应的操作和原路径。重试只发送弹窗所示的请求，其他命令和上传受理各自保留。上传受理结果未知期间不能取消准备、改选另一批文件或通过应用更新刷新。[菜单回归](../../../../app/components/MyContent/Attachment/Workspace.nuxt.test.ts) · [刷新回归](../../../../app/features/content/uploads/store.test.ts)

## 上传协议

上传会话在 `content_transfer_sessions`，每次尝试在 `content_transfer_attempts`（入口 `upload-api.service.ts`，状态机在 `upload-session.service.ts`）：

1. 整批通过冲突检查后，每项创建一个 `queued` 上传会话，占住目标路径。同一路径上已过期的会话先作废。普通替换与覆盖编辑走 `replace`，用 `source` 指定原附件。另存为走 `create`，保留原附件。
2. 初始化：认领会话（`running`），先建尝试和对象键 `content/att/staging/<会话>/<尝试>`，再向 OSS 发起分片上传，记下 UploadId 后进入 `uploading`。若 OSS 初始化回包丢失，下一次初始化会换尝试和对象键，旧尝试留给后台按键清理。收到 UploadId 后若已进入数据库提交阶段，回包丢失时保留该上传。重试会复用已经落库的 UploadId，未落库才换新尝试。
3. 传分片：浏览器每片先报 MD5 申请签名（`sign`），服务端登记“第几片、多大、MD5”，同一片之后不能改内容；浏览器用签名 URL 直接 PUT 到 OSS，分片大小 `partSizeMb`（8 MiB）；
4. 续传和对账（`resume`）：用 ListParts 读 OSS 上已有的分片，逐片和登记的大小、MD5 核对，不符就拒绝；ListParts 期间会话若被别人完成、取消或换了尝试，结果作废；
5. 封口（`seal`）时核对分片连续、齐全且大小与计划一致。收到合并回执后，`running` 会话先在 `result.multipart` 记录本次尝试的 ID、ETag 和版本号，对外只用 `seal_pending: true` 表示合并回执已保存、仍需核对，隐藏对象身份和 UploadId。HEAD 必须与回执一致。临时失败后即使刷新页面，点『继续』或『重试』也会直接用原会话调用 `seal`，无需重选本地文件，不重复合并。明确不符时，仅当前持有执行权的处理者能把会话标为失败，将该尝试交给后台清理。回执未能落库时仍按同一尝试的对象键用 HEAD 对账。核对对象大小、版本号和私有 ACL。图片编辑上传另查 8 字节 PNG 文件头，普通图片交由后续图片任务识别。验证结果记入会话，状态进入 `verifying`，对外显示为 `ready`。
6. 采用（`adopt`）：在一个事务里把对象发布成附件行（新建或替换），会话变为 `completed` 并存下含 `refresh` 的发布回执；现行格式可重放同一结果，已完成会话的查询及迟到的初始化、续传、封口或取消请求均返回附件 ID，省去暂存对象键、UploadId 和分片信息。已完成的旧删减意图只保留历史记录，查询和采用仍拒绝，见[历史记录](AGENT.md#附件历史数据与现行回执)。普通文件由浏览器调用 `adopt_upload_session`，返回当前的附件目录和新附件的 `attachment_id`；要做图片处理的，由 `images` 扫描处理完后采用（`upload-image.service.ts`），浏览器之后查询会话时拿到同样的结果。

- 初始化或封口临时失败后，服务端复核操作者和工作区，只释放当前仍有效且匹配本次执行者、代次和尝试的执行权。保留会话、已确认分片与合并回执，允许立即重试。数据库暂不可用或授权已变时，仍由租约到期恢复。旧请求不能释放接手者的执行权。[上传恢复回归](../../../../server/services/content/attachments/uploads/upload-session.service.test.ts) · [执行权条件](../../../../server/services/content/attachments/uploads/transfer-session.repository.test.ts)
- 请求在事务外只查所属工作区。进入事务后先锁定工作区、核对账号，再读取当前会话和尝试，按锁定后的数据判断是否继续。
- 对象身份只认 ETag、OSS 版本号、大小和 ACL，不把 ETag 当摘要，也不另算字节摘要，上传、传输和图片回执均不再携带文件字节摘要；
- [会话列表](../../../../server/services/content/attachments/uploads/upload-api.service.ts)先核对当前工作区的管理权限。会话只列本人发起的上传。路径预约按工作区共享，其他管理者也能看到冲突所需的预约信息。
- 暂停只停浏览器的传输，不撤销会话；会话 24 小时后过期，由上传收尾清理，见 `SID#2.4.7`。上传收尾由后台任务 `uploads` 执行（`server/plugins/content-uploads.ts`），受 `app.contentUploads.enabled` 开关控制，只负责会话过期和清理；上传请求本身依赖 OSS 配置。会话列表返回会话和预约，过期检查由服务端执行。
- 附件区和全屏侧栏共用上传控制器。『上传』与『上传文件夹』通过原生文件输入框选择，选好后即可上传，即使正文还在重新取得草稿编辑权。在系统窗口取消选择会直接返回编辑页。若窗口打不开，或选择结束却没有交回文件，『未能添加附件』弹窗说明原因；点『重新选择』可重新打开相应的选择窗口，保留原目标目录。列表“+”菜单和文件夹右键菜单共用 `attachment_add_menu_items()`：上传准备中禁用两种上传，仍允许新建文件夹；“+”按钮本身在准备中禁用
- 向指定文件夹上传时，原生选择窗口返回或拖入的本地文件读取完毕后，前端再次核对目标目录 ID 和路径。[上传请求](../../../../server/shared/content/attachments/upload.ts)用每项的 `destination_id` 指定已有目录，路径取 `selection_root`（上传文件夹）或 `path`（单个文件）的父路径。省略 ID 只允许写入档案根目录或协议的 `current`，协议始终另传 `current_id`。冲突处理、状态确认和结果未知时的重试都保留原选择。
- [受理服务](../../../../server/services/content/attachments/uploads/upload-admission.service.ts)先按原请求重放已有回执，首次执行才在工作区锁内逐项核对目录 ID 和原路径。若目录已经移动、删除或同名重建，整批拒绝，须重新选择文件。替换和图片另存还核对源文件的父目录，因为祖先目录改名不一定改变文件的节点版本。只有上传文件夹时才从已核对的目录向下合并或新建本地子目录。[受理回归](../../../../server/services/content/attachments/uploads/upload-publication.service.test.ts)
- 仍需传输文件内容时，普通选择的文件在页面刷新后需要点『继续』重选原文件，上传会复用已确认的分片。若拖入文件时浏览器提供了文件句柄，客户端会按账号、档案和会话把句柄保存在 IndexedDB（`app.content.attachment.upload.handleStorageName`），刷新后有读权限时可直接取回文件。句柄失效或没有读取权限时同样需要重选。即使上次签名后 PUT 中断，重选文件与已登记的分片 MD5 不符时也会返回 `UPLOAD_FILE_MISMATCH`。浏览器丢弃选错的文件和句柄，保留会话和已确认分片，提示重选原文件。
- 读取图片头失败时，本批不会受理，列表指出出错的文件，可直接重新选择。受理后校验旧分片或读取新分片时失去读取权限，则停止本次传输、丢弃失效的本地文件和句柄，保留服务器会话与已确认分片。对失败行点『重试』可重新选择原文件。
- 准备行优先显示该文件的准备错误，其次显示整批受理失败的原因。行内文字和悬停提示使用同一条消息，缺少原因时只显示失败状态；
- 前端（`app/features/content/uploads/runtime.ts`）在会话 `completed` 后先采用返回的附件目录，再把最终附件交给发起上传的一方。上传行按该文件的状态显示『正在核对已上传分片』、『服务器处理中』或『校验完成，等待发布』等进度。编辑器粘贴或拖入时的 STML 插入规则见[草稿编辑器状态](../1_drafts/AGENT-DESIGN.md#编辑器状态)。

## 上传限额

| 项 | 值 |
| --- | --- |
| 每批 items | 500 |
| 每文件大小上限 | 20 GiB |
| 并行上传 | 3 |
| 上传会话过期 | 24 h |

## 冲突 resolve

| 类别 | 可选 |
| --- | --- |
| `name_conflict`、`reserved` | 普通条目可只重试、跳过或自动编号。固定原位的图片覆盖不允许改名 |
| `invalid_name` | 只重试 / 跳过 / 清洗 |
| `source_busy`、`other` | 只重试 / 跳过 |

- 有冲突则整批不处理，抛 `BATCH_REJECTED`。[附件命令](../../../../server/services/content/attachments/workspace-command.service.ts)每轮按[错误契约](../../../../server/shared/api-error.ts)最多返回 500 个未解决项。递归合并时，子项总数可能超过这个上限。每次重交都按节点 ID 应用累计选择并重新检查整批，余下的冲突分轮显示，全部解决后才写入。
- 目录移动或改名时，预约中的上传跟随父目录 ID。在规划阶段按新目录路径和预约文件名检查每条完整路径，包括各级子目录中的预约。若超过 255 个 UTF-8 字节，该目录报 `other` 冲突，整批等待处理。
- 同名目录默认合并。已有的同名文件、文件与目录重名报 `name_conflict`。占用中的上传目标报 `reserved`。[原图覆盖编辑](../../../../server/services/content/attachments/uploads/upload-admission.service.ts)锁定原路径，遇到冲突只允许失败或跳过。单项批次仍按下文隐藏跳过。
- 上传文件夹时，目标位置已有同名目录则合并。`ensure_workspace_folders` 按父目录和 `name_key` 复用目录行。[名称清洗](../../../../server/shared/content-workspace.ts)保留已选目录的原始拼写，只处理本地带入的部分。自动编号按完整路径计算字节数。
- 改名、移动或切换机密状态时遇到同名目录，递归合并。目标已有目录时保留目标 ID 和原始拼写。目标为空且同批移入多个同名目录时，保留第一个成功规划的目录，后续目录按其最终路径递归合入。[选择顺序](../../../../app/features/content/attachments/list-interaction.ts)在菜单移动和拖动中一致。收到回执前保留原树。子项单独处理冲突，例如 `docs/a.txt` 可编号为 `docs/a_1.txt`。跳过的子项留在原目录，源目录仍有预约时禁止合并，所有子项都移出后才删除空目录并记录合并去向。保留目录内的预约随父目录 ID 移动，按整批最终路径判定公开删减版，不因短暂的权限变化使原版本失效。文件保留 ID。被吸收目录的旧 ID 失效，合并去向只记入更名记录，作者需重选目录。[用例](../../../../server/services/content/attachments/workspace-command.service.test.ts)
- 新建文件夹不合并：目标位置已有同名目录或同名文件时确定按钮禁用，服务端仍以 `name_conflict` 兜底；
- 文件夹撞上同名文件（任一操作方向）仍然报 `name_conflict`；
- 上传受理和附件命令按当前批次中的条目累计处理决定。清洗后如果又重名，只询问重名处理方式；同组另一项已经选过的自动编号不应用于刚暴露的冲突。上传文件按原始选择序号匹配，文件夹根单独匹配；附件命令按节点 ID 匹配，新建文件夹只有一个目标；
- 每个类别选一种处理方式；`other`、`invalid_name` 再按原因文字分组；整批只有一项时去掉「跳过」；
- 冲突处理和附件状态变更确认弹窗打开时，附件树默认展开到每一层。冲突处理也默认展开各分组，处理方式下拉框使用 PrimeVue 的 `size="small"`。用户可手动折叠，收到新一轮结果时恢复默认展开。每组只列本轮冲突项及其祖先目录，按回执的预计目标路径展示。同一目标涉及多项时，[冲突窗口](../../../../app/components/MyContent/Attachment/Resolve.vue)标明条数。工作区命令按节点 ID 列出来源路径，上传序号只在本次上传中使用。已采纳的清洗、编号决定参与下一轮计算。`valid_count` 仅用于判断整批是否只有一项，从而去掉「跳过」；
- 文件夹上传：每个出问题的文件单独报出，`group` 为文件夹根路径；文件夹内所有问题都选跳过时，整个文件夹跳过。成员文件与独立文件上传、附件命令里的条目一样，重名时可选自动编号，编号只改这一个文件（如 `album/a.txt` → `album/a_1.txt`），文件夹结构与其余成员的相对路径不变；
- 不变量：文件夹与文件夹重名只合并、不因重名给文件夹编号；文件重名一律按冲突处理并可选编号（独立文件上传、文件夹成员、合并中的子项都是如此）；新建文件夹不合并，「名称非法」等其它类别没有编号选项；
- 底部按钮为「提交」。

## 2026-12-16 · 编辑工作区

- [附件面板](../../../../app/features/content/attachments/panel.ts) 分开判断能否读取原图、能否设置机密、是否有未确认正文。协议文件和文件夹的最终路径在服务端进入隐私确认前再次检查。复制或拖入时，引用使用选择当时的稳定 ID，多选拼接规则见[复制和插入 STML](#复制和插入-stml)。
- [拖放](../../../../app/features/content/attachments/drag-transfer.ts) 的随机标识只与发起面板内保存的节点和版本配对。普通和全屏操作复用同一个面板。移动要求整组选中项都可移动，版本变化或标识不符则终止。复制可引用已冻结的节点。
- 空空间首次建目录允许 create_folder 的 parent_id 为 0，命令在空间事务中创建或查找根目录，再用真实根节点 ID 落库。移动仍要求正数目标。读取目录不会创建数据。

## 协议的版本目录

[工作区](../../../../server/services/content/attachments/attachment-workspace.service.ts)按[冻结能力](../../../../server/services/content/attachments/version-folders.ts)决定是否分树。档案仍用原目录和机密规则。协议禁止机密操作。技术根的 parent_id 为 0。工作区对外用 0 组织系统目录，正式版 N 的目录 ID 为 -2N，current 为 -(2M+1)，M 是含已取消版的最大正式版号，首发前为 0。客户端用 system_folder 画行，命令和上传传 current_id。负数仅在所属实体内有意义。

[写入](../../../../server/services/content/attachments/workspace.repository.ts)在实体锁内核对轮次。首次写入才在技术根下创建空名实体目录，用普通名称不能包含的斜杠和轮次作 name_key。该目录的 file_name 为空，和技术根一样不参与引用。旧库未冻结的顶层普通项在同一事务改挂到它下面。后续同名、合并、预约、替换和子树操作只看这一轮。上传意图持久化轮次，采用结果时再次检查。路径在工作区、补全、预览和公开投影加前缀，签署、对象和引用索引保留原相对路径及真实 ID。

[发布](../../../../server/services/content/kinds/legal/policy-admin.service.ts)用同一份清单计算预览和发布凭据。用户目录即使为空也算成员。空轮次只移除可能遗留的空名可写目录。非空轮次在正式版、引用、签署材料和回执的事务中一次冻结，技术根除外。两种情况都提高工作区修订并写入刷新通知。取消排期与恢复草稿不修改目录。

[公开列表](../../../../server/services/content-attachments.service.ts)从生效版的公开引用向下遍历，[直链](../../../../server/services/content/attachments/attachment-access.service.ts)从文件沿真实父链核对引用。冻结时间仅限定候选范围。目录证据按父 ID 汇集，不合并不同版本的相同相对路径。编辑器可继续绑定历史节点，未引用的冻结文件保持不可公开。
