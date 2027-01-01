# AGENT-DESIGN：引用的实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：稳定 ID、编辑时的名称选择、更名记录、引用索引、删除影响及反向查询
- 对应 LAW：[SID#2.4.3.LAW](LAW.md)；总则见 [SID#2.4.AGENT-DESIGN](../AGENT-DESIGN.md)；卡片外观和失效占位见 [STML 的实现](../2_STML/AGENT-DESIGN.md)

## 入口

| 位置 | 内容 |
| --- | --- |
| [STML 地址](../../../../packages/stml/src/id-references.ts) | 分别解析纯 ID、编辑态名称和只读旧格式 |
| [源码范围](../../../../packages/stml/src/reference-occurrences.ts) | 从正文卡片 src 和 Front Matter 封面提取引用并编码 |
| [CodeMirror 引用](../../../../packages/stml/src/reference-editor.ts) | 每处引用独立保存绑定、版号、后缀和状态 |
| [目标校验](../../../../server/services/content/references/targets.repository.ts) · [ID 索引写入](../../../../server/services/content/id-reference.repository.ts) | 分别核对当前目标与历史绑定，将已核对的引用按来源版本替换 |
| [历史记录](../../../../server/services/content/references/reference-history.service.ts) | 在目标所属事务中记录名称和修订，按索引选择需刷新的表现 |
| [删除预检](../../../../server/services/content/references/delete-impact.service.ts) | 按 ID 反查正式版和草稿，按读取权限裁剪 |
| [隔离切换](../../../1_workflows/4_maintain/AGENT-DESIGN.md#统一-stml-内容引擎切换) · [冻结脚本](../../../../scripts/migration/build.ts) | 旧名称转换、证据核对和切换顺序 |

## 写法细则

两个编辑器在源码中显示稳定 ID，悬停时显示对应路径或名称，详见[特殊引用的编辑显示](../2_STML/AGENT-DESIGN.md#特殊引用的编辑显示)。档案只能引用其他档案（`story-id://编号`），协议只能引用协议（`legal-id://编号/latest` 或 `legal-id://编号/版号`）。两者均可引用本条目的附件（`att-id://编号`）。`/latest` 跟随当前生效版。编辑器和服务端按[同一规则](../../../../packages/stml/src/id-references.ts)过滤补全、识别有效引用和校验发布。旧正式版继续按该版当时的逐处绑定显示。标题、路径和查询权限只在定位或显示目标时使用。

档案和协议共用[引用校验](../../../../server/services/content/references/targets.repository.ts)。保存草稿时逐处筛选，空值、未完成的名称、无效或跨类型的 ID、不可访问的目标和不适用于当前位置的引用都留在原文中，只有有效引用进入索引。发布时重新校验全部引用，发现问题会指出位置并拒绝发布。编辑器用独立的 POST 请求批量查询引用目标，只按目标和版号合并查询。两处引用即使指向同一版，锚点也各自保留。

卡片自身的 `src` 和 YAML 摘要的 `cover` 使用同一套解析范围。卡片图注内的嵌套卡片按自己的属性处理。档案、附件、协议都可在地址末尾加 `#锚点`，例如 `story-id://12#intro`、`att-id://42#page=3`、`legal-id://6/latest#scope`。协议的锚点写在版号或 `/latest` 后，不能代替选版。

[解析器](../../../../packages/stml/src/urls.ts)按第一个 `?` 或 `#` 拆出后缀。先遇到 `#`，后面的问号也是锚点的一部分。先遇到 `?`，即使没跟参数，编辑器和发布校验也都报 [E42](../../../../packages/stml/src/id-references.ts)。按名称选目标时同样检查。草稿保留输入，只跳过这一处的索引。普通 HTTPS 链接仍可带查询参数。

旧正式版仍按原绑定读取和核对，源码不改。[正文](../../../../server/shared/content-html-view.ts)和[档案封面](../../../../server/services/content/kinds/story/story.service.ts)生成实际地址时只从原文取锚点。附件的读取角色、资源版本和协议版本等参数由服务端按阅读权限和版本生成，公开删减版同样处理。

## 附件未引用标记

附件引用按所在实体的节点 ID 查到当前路径并标记祖先目录。文件夹的附件卡和空链接卡还标记当前目录子树，带文字的链接卡只记录目录本身。图片卡只接受文件。机密附件完整版的引用单向计入其删减版，仍按权限裁剪。

编辑页和详情页共用[附件引用统计](../../../../server/shared/content/references/attachment-usage.ts)。编辑页以当前草稿的封面和正文为准。详情页按权限筛选正式版引用，用已发布的封面覆盖源码里的封面，发布时清空封面也会移除旧封面的标记。正文仍引用同一文件时保留标记。需要裁剪机密内容时，服务端可省略未引用标记。

## 改名跟随与引用历史

档案改名或附件移动时更新目标、修订号和通知。正文、草稿与图注保持原样，悬停和阅读时按 ID 解析当前名称。目标删除后即使同名重建，旧 ID 仍然失效。草稿可保留原文，发布前须明确改选或删除该引用。

名称变更仍记录在 `content_reference_journals`，标题范围用 0。更名记录保留供调查及维护，草稿不再读取这些记录来重放名称。移除历史下限后，档案、协议的附件修订分别保存在 `content_stories.namespace_revision` 和 `content_legal_workspaces.namespace_revision`，标题修订保存在 `content_title_namespace.revision`。目录修订、标题唯一性、编辑租约和上传围栏继续在对应事务中使用。

## 按条目反查引用

档案编辑页的「删除」会先查引用，在「空城计？」对话框查看来源档案和行号后点「取消」即可。云端草稿只显示是否命中，历史协议只显示版本数量。结果受读取权限限制。协议条目目前没有对应的反查入口。

[共用的草稿保存](../../../../server/services/content/drafts/draft-version.repository.ts)、[档案发布](../../../../server/services/content/kinds/story/story-version.repository.ts)和[协议发布](../../../../server/services/content/kinds/legal/policy-admin.service.ts)按各自阶段调用 `validate_id_references`，再由[版本写入](../../../../server/services/content/versions/write.ts)在同一事务内调用 `replace_id_reference_index`。即使最后一处引用被删或改坏，存稿也会清掉旧索引。单纯续租或让权不重建索引。

`content_references` 每处有效引用一行。`version_id` 指来源版本，`target_entry_id` 指目标条目，固定版协议另有 `target_version_id`。`/latest` 也能按条目反查。附件用 `attachment_id` 单独查。普通网页链接及尚未发到服务器的输入不会进索引。

有相应数据读取权限的维护人员可将下方 `123` 换成目标的 `content_entries.id`。查询排除同一条目，按来源版本统计命中次数。结果包括机密引用及草稿，不能直接作为面向读者的接口返回。

```sql
WITH hits AS (
  SELECT target_entry_id, version_id, COUNT(*) AS occurrences
  FROM content_references
  WHERE target_entry_id = 123
  GROUP BY target_entry_id, version_id
)
SELECT e.id AS source_entry_id, e.kind, v.title_lookup, v.id AS source_version_id,
       v.version, hits.occurrences,
       CASE
         WHEN v.draft_slot = 1 THEN '云端草稿'
         WHEN v.cancelled_at IS NOT NULL THEN '已撤销'
         WHEN v.effective_at > UTC_TIMESTAMP(6) THEN '待生效'
         WHEN v.id = (
           SELECT cv.id FROM content_versions cv
           WHERE cv.entry_id = e.id AND cv.version IS NOT NULL
             AND cv.cancelled_at IS NULL AND cv.effective_at <= UTC_TIMESTAMP(6)
           ORDER BY cv.effective_at DESC, cv.version DESC LIMIT 1
         ) THEN '当前生效'
         ELSE '历史版本'
       END AS source_status
FROM hits
JOIN content_versions v ON v.id = hits.version_id
JOIN content_entries e ON e.id = v.entry_id
WHERE e.id <> hits.target_entry_id
ORDER BY e.id, v.version DESC;
```

如果只关心当前生效版本，查看 `source_status` 为「当前生效」的行。要定位到源码，按 `version_id` 和 `target_entry_id` 查看 `source_from`、`source_to`，两者是 UTF-16 偏移量。可参考[删除预检的行号换算](../../../../server/services/content/references/delete-impact.service.ts)和[版本选取规则](../../../../server/services/content/versions/selection.ts)。

## 删除前的引用确认

- [删除影响查询](../../../../server/services/content/references/delete-impact.service.ts)按[返回类型](../../../../server/shared/types/content-delete-impact.ts)给出 `targets`、`sources`、`cloud_draft_references`。每个来源档案有 `story_id`、`title` 和 `references`。每处引用带 `target`、`line`、`context` 和 `effect`。`line` 保留实际源码行号，封面由 `context: cover` 识别。
- 按目标实体或附件节点的索引反查条目，只读取命中位置。封面位置包含在同一索引；
- [本地未保存的输入](../../../../server/shared/content/references/delete-impact.ts)和服务端草稿索引共用[引用解析和附件适用性检查](../../../../server/shared/content/references/id-targets.ts)。跳过未完成或无效的引用，包括图片卡指向目录、媒体指向非图片、封面指向机密文件等。条目归属、实际对象和读取权限仍以服务端为准。
- 删除删减版时，指向其完整版的有效引用也计入受影响范围，沿用原引用的位置。正式版、云端草稿和当前未保存的修改使用同一单向规则，权限裁剪规则照常。
- [路由](../../../../server/trpc/routers/content.ts)按目标类型检查管理权限。档案正文命中按可读范围筛选，行号仍按原文计算。无档案机密读取权时不查档案云稿。删除整篇档案时排除自身，只有还具备协议管理权时才把旧协议云稿算入命中。协议附件只允许协议管理者查询，可查本协议云稿，冻结目录不允许删除。
- 历史协议可能仍指向档案。删档案时按来源协议版本去重，非零才返回 `frozen_policy_versions`。无协议管理权只计已到生效时间且未取消的版本，含已被替代的版本。协议管理者还计入排期中和已取消版本。这里只给数量，不列协议源码。
- 删除整篇档案和附件都先在原删除入口发起引用检查，等待时入口显示加载状态并禁用。成功取得结果后才打开『空城计？』。失败显示 Toast『引用检查失败，请重试后再删除』，用户从原删除入口重试。
- 有引用时，『空城计？』提示尚未删除并列出命中的『正文引用』和『草稿引用』，分组无折叠按钮。没有引用时直接显示『未发现相关引用，但也请三思而后行！』。左侧『仍然删除』是红色文字按钮，右侧『取消』是带勾的主按钮。
- 删档案时，正文引用按篇缩进列出档案链接和位置。链接复用 `.link`，带档案图标，在新标签页打开。删附件时只显示本篇的位置。云端草稿命中时在『草稿引用』标题右侧显示『有引用』，本页未保存的修改中的引用位置在同组另列一行。同一来源显示首个正文行号，有其他正文行时写『第 X 行等』，封面引用另标『封面』；
- 确认后仍可删除，STML 源码保持原样。被直接引用的目标删除后，原卡片按各自的规则显示失效状态。同名新目标使用不同的 ID，原卡片仍显示失效。删减版仅被间接引用时，删除它后对应完整版仍可使用。
