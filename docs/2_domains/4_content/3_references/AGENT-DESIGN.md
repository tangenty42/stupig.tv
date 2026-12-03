# AGENT-DESIGN：引用的实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：引用写法的解析、改名跟随、引用历史、删除前的引用确认
- 对应 LAW：[SID#2.4.3.LAW](LAW.md)；总则见 [SID#2.4.AGENT-DESIGN](../AGENT-DESIGN.md)；卡片外观和失效占位见 [STML 的实现](../2_STML/AGENT-DESIGN.md)

## 入口

| 位置 | 内容 |
| --- | --- |
| `prototypes/story-html/src/references.ts`、`server/shared/content-reference.ts` | STML 地址解析、名称校验和通用名称比较键 |
| `server/shared/content-story-html.ts` | 收集 STML 引用、按源码范围改写、统计使用的附件 |
| `server/shared/content-reference-replay.ts` | `replay_story_html_references` 按引用历史重放改名 |
| `server/shared/content-delete-impact.ts` | `find_story_html_delete_references` 查找指向待删目标的引用 |
| `server/services/content/reference-history.service.ts` | 附件改名、档案改标题时写引用历史并改写正式版和云端草稿；保存时补改 |
| `server/services/content/reference-journal.repository.ts` | 引用历史的读写与清理 |
| `server/services/content/delete-impact.service.ts` | 删除前的引用确认接口 |
| `app/components/MyContent/DeleteImpact.vue` | 删除对话框里的引用列表 |
| `app/pages/content/[id]/edit.vue` | “引用历史不可用”对话框 |

## 写法细则

STML 从卡片自身的 `src` 和 YAML 摘要的 `cover` 收集引用。改名跟随、删除前的引用检查和附件使用标记共用这个范围。卡片图注里嵌套的卡片也按自己的 `src` 计入。[引用收集](../../../../server/shared/content-story-html.ts)

- 比较名字时先做 NFC 归一化，再转小写，所以不分大小写；
- 标题和路径段允许内部 ASCII 空格。禁止空名称、首尾空白、控制字符和协议分隔符等。附件路径段还有首尾句点及保留文件名限制。具体字符规则见 [STML 引用解析](../../../../prototypes/story-html/src/references.ts)。
- 链接里的查询和片段保留原有内容，名称匹配只使用目标部分。
- 页内锚点如 `#章节` 由浏览器定位。选择编辑器的 `@` 补全会插入带 `src` 的卡片，直接书写 `@标题` 留作正文。
- `att://` 只在所属档案内解析。`content://` 在全部档案里按标题查找，写在 `<link-card>` 中显示普通链接卡，写在 `<story-card>` 中显示档案摘要卡。

## 附件未引用标记

[引用索引](../../../../server/shared/content-story-html.ts)按完整路径计入正文卡片和 `cover` 的附件引用。文件夹的 `<file-card>` 或空 `<link-card>` 覆盖整棵子树，带文字的文件夹 `<link-card>` 只计入文件夹本身。图片卡只匹配附件文件。被引用的条目也会标记其祖先目录。

机密附件完整版被计为引用时，其当前存在的删减版也计为被间接引用。文件夹引用已覆盖到的完整版同样适用。标记单向从完整版传向删减版，配对沿用现有附件删减版关系，STML 源码保持原样。

编辑页以本页 STML 为准，未保存的修改也会刷新侧栏和已打开的补全列表。未引用的存量文件和文件夹在行尾显示紫色断链图标，悬停及读屏提示『当前草稿未引用』。详情页使用正式版正文和封面，提示『未引用』。含机密内容且正文已裁剪时，服务端回传 `referenced_attachments: null`，详情页省略标记。

## 改名跟随与引用历史

| 范围 | 版本号 | 清理下限 | 说明 |
| --- | --- | --- | --- |
| 某篇档案的附件 | `content_stories.namespace_revision` | `namespace_floor` | 每次附件操作写一批，空批也写 |
| 全站档案标题 | `content_title_namespace.revision` | `revision_floor` | 改标题写一批 |

- 记录都存在 `content_reference_journals` 表，`scope_id` 为 0 表示标题，否则为档案 id；
- 一次操作是一批，批内同时生效，所以两个名字对调时不会串；文件夹改名时里面的路径一起改；
- 附件改名在同一事务里改写本档案的正式版、封面和云端草稿；改标题时扫描全部档案的正式版和全部云端草稿；
- 编辑页记下打开时的两个版本号。保存时按这之后的记录补改草稿；
- 每个范围最多保留 `app.content.reference.journalBatchLimit`（默认 200）批，更早的会被删除并抬高下限。草稿的版本号低于下限时补改不了，编辑页弹『引用历史不可用』。如果当前正文仍对应待确认的发布请求，按钮显示『继续发布』，确认后保存草稿并重新检查能否发布。其他情况下按钮显示『继续保存草稿』。
- 附件历史缺批时报 503“附件引用历史不完整”，不会静默跳过；只有标题范围（`scope_id` 为 0）不检查批次是否连续（`reference-journal.repository.ts`）；
- 改写按引用地址的源码范围替换目标，并保留查询和片段。紧贴标签的单段纯文字与旧标题、附件名或显示名匹配时也一起更新。`<story-card>` 图注始终保留。[源码改写](../../../../server/shared/content-story-html.ts)
- 云端草稿正文被改写时推进 `draft_revision`，正式档案源码被改写时由数据库推进 `body_revision`。正式发布的 `revision` 只在发布时推进。附件操作同时推进档案的 `namespace_revision`。正式正文或封面实际更新时刷新 `updated_at`。
- 编辑器收到改写时，`apply_reference_changes` 先核对原文再应用补丁，补丁本身跳过撤销历史。若只收到改写后的正文快照，`draft.store.ts` 会从新旧正文算出一个替换范围，该范围可能跨越多处引用。迟到回包按页面代次丢弃。

## 删除前的引用确认

- 接口：`get_delete_impact`，返回 `targets`、`sources`（每篇档案的 `story_id`、`title`、`references[{target,line,effect}]`）、`cloud_draft_references`；
- 删档案时查其他所有档案；删附件时只查本档案，另外查一次存储的封面，行号记为 0；
- 图片卡指向目录时跳过该引用。其余卡片按有效引用和目录关系检查影响。
- 删除删减版时，指向其完整版的有效引用也计入受影响范围，沿用原引用的位置。正式版、云端草稿和当前未保存的修改使用同一单向规则，权限裁剪规则照常。
- 没有『机密可读』权限时，先去掉机密内容再查，行号映射回原文；机密封面不查；云端草稿也不查；
- 删除整篇档案和附件都先在原删除入口发起引用检查，等待时入口显示加载状态并禁用。成功取得结果后才打开『空城计？』。失败显示 Toast『引用检查失败，请重试后再删除』，用户从原删除入口重试。
- 有引用时，『空城计？』提示尚未删除并列出命中的『正文引用』和『草稿引用』，分组无折叠按钮。没有引用时直接显示『未发现相关引用，但也请三思而后行！』。左侧『仍然删除』是红色文字按钮，右侧『取消』是带勾的主按钮。
- 删档案时，正文引用按篇缩进列出档案链接和位置。链接复用 `.link`，带档案图标，在新标签页打开。删附件时只显示本篇的位置。云端草稿命中时在『草稿引用』标题右侧显示『有引用』，本页未保存的修改中的引用位置在同组另列一行。同一来源显示首个正文行号，有其他正文行时写『第 X 行等』，封面引用另标『封面』；
- 确认后仍可删除，STML 源码保持原样。被直接引用的目标删除后，原卡片按各自的规则显示失效状态。再次出现同名目标时，原卡片直接指向它。删减版仅被间接引用时，删除它后对应完整版仍可使用。
