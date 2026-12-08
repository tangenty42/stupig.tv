# AGENT：附件读取的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了固定链接、读取授权、签名、边缘函数、鉴权回调和下载的代码，对照了 `config/shared.yaml`、`config/app-settings.yaml` 和 `SID#1.0` 的 ESA 配置；运行了相关单元测试
- 实现设计：[SID#2.4.6.AGENT-DESIGN](AGENT-DESIGN.md)

## 人类裁定

| 原话或要点 | 落实 |
| --- | --- |
| 删减版谁都能打开，“删减版本来就是公开版本” | 现状 |
| 签名地址 1 小时有效；ESA 上限和边缘函数 `TTL_SECONDS` 由人类改为 3600 秒并部署 | 已改配置 |
| 没有权限时只给错误信息 | 现状 |
| 已删和机密能被区分，“这个暴露很奇怪”，要求看函数 | 已改代码，见下 |
| 接受机密附件签名地址 1 小时的转发窗口；大文件一次读取不会因过期中断 | 现状 |
| 无权占位文字改为“你无权查看此处的机密内容／机密附件” | 已改代码，见下 |
| 人类写了正式 [LAW](LAW.md)，并在本目录和 SID#2.4.2 的 LAW 补上“无删减版”的条件，Agent 审查通过 | 草稿已删除 |
| 前端已知链接无权打开时，在跳转前拦截并提示 | 附件目录打开和正文中匹配已知机密地址的链接走前端拦截 |
| 2026-11-29：在附件列表尝试打开无权读取的机密附件时，有删减版则提示「你**无权打开此机密附件**，但可查看其删减版~」 | 删减版从独立的公开条目打开，见[附件读取说明](AGENT-DESIGN.md#无权时的显示) |

## 落实与验证

| 改动 | 验证 |
| --- | --- |
| `attachment_redirect` 先核对 `version` 再查权限，版本不对与不存在同为 404“附件不存在或已变化，请刷新后重试”，去掉原来的 409 | 新增“猜错版本时机密、公开、不存在回答相同”用例；`server/services/content` 等 481 项通过，`[trpc].test.ts` 3 项为已知环境失败；eslint 通过 |
| `content-placeholder.ts` 的两条无权文字加“此处的” | 单元测试 1307 项通过 |
| 2026-11-19 按人类要求移除 ESA 附件鉴权的临时探针日志 | `pnpm exec vitest run server/lib/esa.test.ts server/services/content/edge-read.service.test.ts server/services/content/attachment-access.service.test.ts` 共 67 项通过。旧探针的一次放行、一次拒绝在修改前合计输出 6 条日志，修改后均为 0 条 |
| 附件目录打开前检查当前权限，正文按当前权限处理缓存的机密附件与已知地址 | 附件、正文和图片编辑器相关单测 201 项、组件测试 66 项通过。覆盖附件目录的机密音视频、公开图片删减版和正文旧链接的拦截 |

## 代码与 LAW 的出入

| 出入 | 状态 |
| --- | --- |
| 暂无 | — |

## 待办

[全站待办](../../../TODO.md#稍后)维护附件读取现场验收的进度。生产普通 HEAD 和 Range 已有[验收记录](../../../1_workflows/3_deliver/AGENT.md#2026-11-27-生产维护验收)。相关现场场景如下。

| 场景 | 核对点 |
| --- | --- |
| 长时间 Range 读取 | 用一个超过 1 小时的视频或大文件，核对过期前后的播放、拖进度和续传 |
| 删除或改机密后的旧页面 | 打开附件时显示“附件不存在或已变化，请刷新后重试” |

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧读取手册（`docs-legacy/modules/content/access.md`）导言、『机密声明与继承』 | `SID#2.4.7`『存储』；`SID#2.4.4` LAW『设为机密 / 取消机密』 |
| 旧读取手册『正文与附件投影』 | AGENT-DESIGN『谁能读』『无权时的显示』；预览视角在 `SID#2.4.2.AGENT-DESIGN`『编辑器与预览器』。已过时：删减版属于本附件行 |
| 旧读取手册『明确的读取操作』 | AGENT-DESIGN『谁能读』『下载』。已过时：AVIF，现为 WebP |
| 旧读取手册『在线授权链路』 | AGENT-DESIGN『固定链接与签名地址』『边缘鉴权』；ESA 部署归 `SID#1.0` |
| 旧读取手册『历史加密数据』 | 已过时：相关列已删除；恢复归 `SID#1.4` |
| 旧读取手册『源码与验证』 | AGENT-DESIGN『入口』；云端验收归 `SID#1.2` |

## 文档、注释和遗留代码盘点

核对基线见[本轮总记录](../../AGENT.md#文档注释和遗留代码盘点)。核对了 LAW、实现说明、Nuxt 文件路由、tRPC、页面与编辑器调用、ESA 配置、脚本和测试。生产数据沿用[图片领域的人类确认](../5_images/AGENT.md#文档注释和遗留代码盘点)，现场请求量和外部书签未复验。

| 项 | 当前证据、影响与建议 |
| --- | --- |
| 旧读取协议退役 | 旧固定链接角色、tRPC 下载角色及编辑来源的旧 `redacted` 参数不再签出同一行的删减版。附件菜单从独立公开项下载，面板预览用独立文件的 `redacted_url`。普通固定链接与普通 ESA 凭证沿用原有哈希。 [角色解析](../../../../server/services/content/attachment-access.service.ts) · [附件菜单](../../../../app/components/MyContent/Attachment/Workspace.vue) |
| 固定链接及签名的版本兼容 | [附件版本哈希](../../../../server/services/content-attachments.service.ts#L54)只在 `redacted_revision > 0` 时加入该值，配对迁移会给已搬移的原行加版本。[ESA grant schema](../../../../server/lib/esa-access.ts#L4)接受旧角色，[回调](../../../../server/services/content/edge-read.service.ts#L60)使用角色、对象键和授权版本重新鉴权。[授权依赖哈希](../../../../server/services/content/attachment-access.service.ts#L92)还纳入三个旧字段的值或默认值。删列时应逐个比较普通行、迁移后的机密原行与独立公开行的固定链接和已有签名。固定链接若要失效、保留或定向转到公开文件，需要人类确认旧链接行为。签名可按已签发的读取 3600 秒、下载 300 秒上限协调退役，或保留等价哈希直到旧签名出窗。[边缘函数](../../../../config/esa/content-auth.mjs#L59)容忍签发时间略超前 30 秒，达到到期时间立即拒绝。固定链接没有这个有效期。 |
| 现行下载名和边缘说明 | 普通图片下载选择 WebP，原图下载走 `original`，固定链接的自动角色随 `Accept` 选择备用版。边缘验签后，缺少 `access` 的地址直接拒绝。 [下载说明](AGENT-DESIGN.md#下载) · [边缘实现](../../../../config/esa/content-auth.mjs#L91) |
| 无使用者的按 ID 仅读取帮助函数 | [`get_scope_attachment_by_id`](../../../../server/services/content-attachments.service.ts#L114)在源码和测试中只有定义。文件路由走 `attachment_redirect`，tRPC 下载按路径查行，公开目录和正文投影走 `list_scope_attachments`。检查了同模块导入、字符串索引和扫描入口。可随内部帮助函数清理，保留上述现用入口。**已核对（2026-12-08）。** `get_scope_attachment_by_id` 已由 #107 删除。 |

2026-12-04 北京时间 01:30 至 23:11，生产站点反代现存日志中有 150 次附件固定链接请求，显式使用 `redacted`、`redacted_display` 或 `redacted_fallback` 的请求为 0。该结果覆盖现存日志中的请求，期限外的书签与 tRPC 调用仍须按各自来源核对。同期[生产库核对](../5_images/AGENT.md#旧删减版的在线入口和退役条件)确认旧对象字段为零。当前读取要求旧对象具备有效删减版字段，显式旧角色因此无法从生产库旧字段取得对象。3 条历史 `redacted_revision` 仍参与附件版本计算，普通固定链接的版本兼容也在退役范围内。[读取入口](../../../../server/services/content/attachment-access.service.ts#L47) · [版本计算](../../../../server/services/content-attachments.service.ts#L54)

LAW 的无权占位及可见的机密条目有[正文投影](../../../../server/shared/content-html-view.ts)和[面板打开检查](../../../../app/features/content/attachments/panel.ts#L296)支撑。旧协议退出后仍需验证独立公开文件、原图鉴权以及 ESA HEAD、Range 和缓存命中。后续任务以[全站待办](../../../TODO.md)为准。
