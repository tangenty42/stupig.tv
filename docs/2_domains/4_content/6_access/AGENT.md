# AGENT：附件读取的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了固定链接、读取授权、签名、边缘函数、鉴权回调和下载的代码，对照了 `config/shared.yaml`、`config/app-settings.yaml` 和 `SID#1.0` 的 ESA 配置；运行了相关单元测试
- 实现设计：[SID#2.4.6.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对协议附件的签发和复核，历史验收沿用原记录。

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
| 2026-11-19 按人类要求移除 ESA 附件鉴权的临时探针日志 | `pnpm exec vitest run server/lib/esa.test.ts server/services/content/attachments/edge-read.service.test.ts server/services/content/attachments/attachment-access.service.test.ts` 共 67 项通过。旧探针的一次放行、一次拒绝在修改前合计输出 6 条日志，修改后均为 0 条 |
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
| 协议跨版读取 | 取早期冻结文件，分别用直接引用、目录引用和无引用的版本行 ID 请求。旧版不得暴露后续新增文件。核对[指定版签发与任一生效版复核](AGENT-DESIGN.md#冻结协议附件)，并检查最后一处授权失效、草稿冻结、账号失权、对象身份不符时的旧地址 |
| 协议管理和公开读取 | 用只有协议管理权的账号下载正确版本的原图，普通读者只能读有公开引用的显示内容。验证同名跨版路径、伪造版本号、未处理动图以及未获管理权的目录下载 |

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
| 旧读取协议退役 | 旧固定链接角色、tRPC 下载角色及编辑来源的旧 `redacted` 参数不再签出同一行的删减版。附件菜单从独立公开项下载，面板预览用独立文件的 `redacted_url`。普通固定链接与普通 ESA 凭证沿用原有哈希。 [角色解析](../../../../server/services/content/attachments/attachment-access.service.ts) · [附件菜单](../../../../app/components/MyContent/Attachment/Workspace.vue) |
| 固定链接及签名的版本兼容 | [附件版本哈希](../../../../server/services/content-attachments.service.ts#L58)只在 `link_version_seed` 大于零时加入该值。[授权依赖哈希](../../../../server/services/content/attachments/attachment-access.service.ts#L132)保留两个空位和原修订值，以延续普通签名。[ESA 凭据](../../../../server/lib/esa-access.ts#L3)仅接受 `auto`、`display`、`fallback`、`original`。[回调](../../../../server/services/content/attachments/edge-read.service.ts#L83-L84)重算对象键和授权版本。旧删减角色不再接受。 |
| 现行下载名和边缘说明 | 普通图片下载选择 WebP，原图下载走 `original`，固定链接的自动角色随 `Accept` 选择备用版。边缘验签后，缺少 `access` 的地址直接拒绝。 [下载说明](AGENT-DESIGN.md#下载) · [边缘实现](../../../../config/esa/content-auth.mjs#L91) |
| 仅读取帮助函数已移除 | #107 已删除 `get_scope_attachment_by_id`。固定链接走 `attachment_redirect`，目录下载按所属条目和路径查行，再核对附件 ID 与读取版本。 |

2026-12-27 核对目录下载的旧菜单和同名替换。卡片菜单发现选中项已变化时停止操作。即使新目录尚未同步，签发时也会拒绝同路径的其他文件、同 ID 的新对象及协议目录中版号不符的文件。[面板](../../../../app/features/content/attachments/panel.test.ts)、[请求校验](../../../../server/trpc/schemas.test.ts)和[下载签发](../../../../server/services/content/attachments/uploads/upload.service.test.ts)的定向单测已通过，数据库与 ESA 签名使用替身。未验证线上下载。

2026-12-04 北京时间 01:30 至 23:11，生产站点反代现存日志中有 150 次附件固定链接请求，显式使用 `redacted`、`redacted_display` 或 `redacted_fallback` 的请求为 0。范围不含其他时段的书签与 tRPC 调用。同期[生产库核对](../5_images/AGENT.md#旧删减版的在线入口和退役条件)发现旧对象字段非空的行数为零，3 条历史 `redacted_revision` 后经[迁移](../../../../migrations/20261204152700_retire_legacy_redaction.ts#L48)保留为 `link_version_seed`。

LAW 的无权占位及可见的机密条目有[正文投影](../../../../server/shared/content-html-view.ts)和[面板的 `open` 权限检查](../../../../app/features/content/attachments/panel.ts#L394-L405)支撑。旧协议退出后仍需验证独立公开文件、原图鉴权以及 ESA HEAD、Range 和缓存命中。后续任务以[全站待办](../../../TODO.md)为准。
