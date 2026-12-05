# AGENT：蠢猪档案的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：档案板块总体的人类裁定、出入和待办；子目录的写在子目录
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对基线：2026-11-15 01:45（Asia/Shanghai）；提交 `722c1cd3392cb4cdb5c8b051f3354c8e3905e355` 及未提交工作区
- 核对范围：只读了源码，读过路由、权限判定、`content-private.ts`、`story.service.ts` 的列表和正文、附件目录、下载签名；没有运行测试
- 实现设计：[SID#2.4.AGENT-DESIGN](AGENT-DESIGN.md)

## 人类裁定

| 日期 | 原话或要点 | 落实 |
| --- | --- | --- |
| 2026-11-15 | 摘要对所有人公开：“就这样” | 现状；LAW 概念表里的“机密内容”包括正文里的机密 Markdown 和机密附件，不包括摘要 |
| 2026-11-15 | 机密附件的名字对没有权限者可见：“就这样”；写进子目录 | 已写进 `4_attachments` 草稿；`6_access` 待写 |
| 2026-11-15 | 机密内容原处留提示：“就这样”；写进子目录 | 已写进正文语法子目录，现见 [档案 STML](2_STML/LAW.md#档案-stml) |
| 2026-11-15 | 附件操作立即生效：“写进子目录里” | 已写进 `4_attachments` 草稿 |
| 2026-11-15 | 人类写了正式 [LAW](LAW.md)，Agent 审查通过 | 草稿已删除 |

## 代码与 LAW 的出入

没有发现。

## 落实与验证

2026-11-19 核对八个子目录及三条下放的规则：附件操作生效时间归附件，机密文件可见性归附件与访问，正文占位归 Markdown。

- 2026-11-15 02:57 +08:00：排查新草稿反复提示“引用历史不可用”。本机开发库的 `content_title_namespace` 为 `revision=1, revision_floor=2`；[开发清库脚本](../../../scripts/content/reset-dev.ts)在同一 UPDATE 中先递增 revision，再用 `revision + 1` 写下限，受 MySQL 从左到右赋值影响多加了一次。已改为让下限等于递增后的 revision，并仅将该开发库的错误下限从 2 校正为 1，保留现有草稿及正文。
- 在真实 MySQL 临时表复现原错误，并验证初始版本 0、1、250 三种情况下修正语句均保持 `revision_floor=revision`；真实引用检查服务确认现有草稿的两类引用历史均可用、文本未变。`scripts/content/reset-dev.test.ts` 7 项通过，scripts TypeScript 检查通过。未进行浏览器交互验收。
- 全量 `pnpm lint` 被本次未改动的 `0_stories/AGENT-DESIGN.md:30` 图片缺少替代文本阻断；本次变更文件单独检查通过。

- 2026-11-15：修复文件选择后读取句柄失败却无提示的问题。`uploads/picks.ts` 为选择器提供严格读取模式；`Attachment/List.vue` 显示失败文件名或空文件夹提示，不再把读取失败当作空上传批次。拖放沿用原有跳过与回退。真实 Chrome 在本地档案 #2 完成一次 `.pptx` 测试文件上传，测试附件已通过工作区删除服务清理；用户重选原 `.pptx` 后确认上传成功。相关单测 99 项、组件测试 2 项通过；隔离浏览器分别验证普通附件上传、读取失败后重新选择演示文件上传成功。全量 lint 仍被已有文档图片缺少替代文本阻断，typecheck 仍有 `draft.service.ts` 游标参数含 `undefined` 的既有错误；变更文件 lint 和 tests TypeScript 检查通过。

## 其他出入

1. **附件操作的机密检查实际上不起作用。** `require_workspace_actor` 先要求 `full`，涉及机密时再要求 `private_read`；但 `full` 已包含 `private_read`，所以第二项永远成立。`create_story`、`update_story` 的 `can_private` 检查同理。这和 LAW 一致，只是多余，留作记录。如果将来把两级拆开，这些检查才会生效。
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

核对基线为 2026-12-04 22:30:23 +08:00（Asia/Shanghai），工作区起始提交 `52c936a0b2be980360c4834d95adfd517779b182`，与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的树相同，基线无未提交改动。本节静态核对 LAW、技术说明、tRPC、前端调用、后台图片与上传入口及定向测试。[全站待办](../../TODO.md)

- **工作区写入时的第二次权限级别判断可简化。** LAW 规定『完全』包含『机密可读』，权限实现及测试锁定该包含关系。`require_workspace_actor` 从数据库加载操作者，检查账号存在、未封禁、拥有 `full`，此后对 `private_read` 的判断恒成立。附件整理、上传准入和图片任务均有调用，有些调用位于另一阶段或事务。清理可移除第二个权限参数及仅为生成它而做的计算，保留各阶段的数据库重查、存储与机密状态计算，以及 `get_attachment_workspace` 等公开读取按查看者权限投影的逻辑。验收用只有 `private_read` 的账号做公开、机密附件写操作，确认仍拒绝，并复核 `full` 正常与事务内作废场景。 [档案权限 LAW](LAW.md#身份与权限) · [权限覆盖测试](../../../server/shared/permissions.test.ts#L6) · [工作区鉴权](../../../server/services/content/workspace-auth.service.ts#L8) · [命令入口](../../../server/services/content/workspace-command.service.ts#L128) · [上传准入](../../../server/services/content/upload-admission.service.ts#L110) · [图片任务](../../../server/services/content/image-job.service.ts#L119) · [公开目录投影](../../../server/services/content/attachment-workspace.service.ts#L19) · [命令回归](../../../server/services/content/workspace-command.service.test.ts#L327)
- **草稿发布服务的 `can_private` 实参恒为真。** `command_draft` 在事务内核对账号、会话、令牌和 `full`，随后以 `true` 调用 `create_story`、`update_story`。其他实参只用于单测。旧同名 HTTP 入口原来返回 409，#94 已移除该入口。可单独收窄发布服务的签名，保留草稿事务鉴权、发布校验和公开读取的机密投影。 [草稿发布入口](../../../server/services/content/draft.service.ts#L145) · [事务授权](../../../server/services/content/draft-auth.service.ts#L8) · [发布服务](../../../server/services/content/story.service.ts#L271) · [技术说明](AGENT-DESIGN.md#权限判定)
