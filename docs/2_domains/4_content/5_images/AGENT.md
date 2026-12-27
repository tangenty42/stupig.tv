# AGENT：图片的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了上传受理、OSS 图片处理、图片任务、读取授权和图片编辑器的代码，对照了 `config/app-settings.yaml`、`config/shared.yaml`；运行了相关单元测试和组件测试
- 实现设计：[SID#2.4.5.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对对象键、原件保护与删减版，历史验收沿用原记录。

## 人类裁定

| 原话或要点 | 落实 |
| --- | --- |
| 加密附件“几百年前的东西了。查清楚之后删删删” | 已改代码，见下 |
| 动图版 WebP、APNG 等多帧图片当普通文件存下 | 已改代码，见下 |
| 人类核实阿里云转出的图片不带 EXIF；原图只给有权之人，范围为『机密可读』或『完全』 | 已改代码，见下 |
| 普通文件存下的图片不去 EXIF | 现状 |
| 替换原图时可选保留旧删减版 | 历史裁定。现行删减版是独立公开文件，覆盖源图不会删除它 |
| 删减版只能手画，没有自动模糊 | 现状 |
| 删减版谁都能打开，“删减版本来就是公开版本” | 现状 |
| LAW 写明 HEIC/HEIF 进图片处理 | 已改代码，见下 |
| 死代码和死配置“删删删” | 已改代码，见下 |
| 删减版改为同文件夹去掉 `.good` 的同名公开文件，选方案甲；旧数据（档案 12 的 2 条）迁移 | 已改代码，见下 |
| 人类写了正式 [LAW](LAW.md)，Agent 审查通过 | 草稿已删除 |
| 2026-11-24：UI-B11 图片编辑保存时，本地导出成功即关闭，上传进度由附件列表显示 | 已移除未接入的 pending 状态，保留导出和编辑操作的忙碌状态及原关窗时点。已验收 |
| 2026-11-24：移除图片编辑器底部的『取消』 | 已移除。右上角 X 沿用关闭与清理流程。已验收 |

## 落实与验证

2026-11-24 大图预览加载时将 LQIP 限在暗色遮罩中央并等比显示。用实际组件与编译样式在独立 Chromium 中核对了 1280 px 和 390 px 窗口，原图加载后占位与转圈都结束。生产样式回归用例已补充，整套夹具因本地 MySQL 连接受限未启动。

2026-11-24 后续将大图加载画面改为只转圈，失败由当前请求决定。独立 Chromium 核对了延迟返回 404、关闭后重开同一地址并成功加载的全过程。封面按尺寸预留，同一渲染产物与编译样式在现代 Chromium 和 Chromium 80 校验了 24 种加载前后尺寸。正文与封面共用加载状态，头像失败时保留首字母回退，头像 URL 变化时重新加载。191 项定向单测和 61 项组件测试通过。生产样式用例已更新，运行时本地 MySQL 连接受限。

2026-11-24 正文、封面和大图的加载状态改用 450 毫秒交叉淡化，无尺寸提示时同步过渡占位框大小。独立现代 Chromium 验证了有和无 LQIP 的过渡、无尺寸封面和正文的成功及失败、大图淡入期间关闭和减少动态效果。Chromium 80 确认无尺寸图可加载，测试所用的动画枚举 API 不可用，中点测量未完成。139 项定向单测、20 项组件测试、lint 和类型检查通过。应用 E2E 在连接本地 MySQL 时收到 `EACCES`。

2026-11-24 清晰图开始淡入时冻结 LQIP 的呼吸相位，由清晰图逐渐覆盖，消除双重透明度变化造成的闪底。现代 Chromium 在明暗主题逐像素复现并验证了改善，已把取样检查加到图片加载 E2E。lint 和 E2E 类型检查通过。应用 E2E 仍在连接本地 MySQL 时收到 `EACCES`。

2026-11-24 清晰图改用 1.4 秒缓入缓出渐显，缓存命中也从占位帧渐显。独立 Chromium 核对了正文、封面、大图、占位尺寸和减少动态效果。225 毫秒时清晰图约显出 5%，700 毫秒时显出一半。142 项定向单测和 21 项组件测试通过。应用 E2E 在连接本地 MySQL 时收到 `EACCES`。

2026-11-24 有低清图时等当前呼吸自然结束，再用同一段 1.4 秒过渡完成低清图淡出和清晰图渐显。独立 Chromium 核对了加载完成与呼吸周期末尾的事件顺序，以及明暗主题下的同色、异色和透明图取样。174 项定向单测、21 项组件测试、lint 和类型检查通过。应用 E2E 在连接本地 MySQL 时收到 `EACCES`。

2026-11-30 有尺寸元数据的正文图片、引用卡及封面在图片请求失败后保留加载时的宽高，失败图标覆盖在原图框内。独立浏览器用延迟 404 验证了现代 Chromium 27 组、Chromium 80 和 Firefox 78 各 16 组图框尺寸。生产 CSS 测试通过 Markdown 和 HTML/Vue 两条引用卡路径，检查了失败过渡和窄屏重排。157 项定向单测和 22 项组件测试通过。

| 改动 | 验证 |
| --- | --- |
| 删除从未写入的 `encryption_key` 列、`legacy` 存储判断和 `server/lib/storage-location.ts`；新增 `20261116000000_drop_legacy_attachment_storage.sql` | 初次核对时相关单测 453 项通过，迁移尚未在存量库重放。11 月 27 日已在生产执行。 [生产验收](#旧附件存储删列的生产验收) |
| 多帧图片在 `upload` 模式下退回普通文件（`AnimatedImageSourceError`） | `server/services/content`、`server/lib`、`server/shared` 单元测试 1015 项通过 |
| `require_original_read`：原图要『机密可读』；无权限时隐藏「下载原图」 | 新增服务端测试；单元测试 701 项、`MyContent` 组件测试 65 项通过 |
| `processable_image_mime` 加入 `image/heic`、`image/heif` | 新增上传受理用例；相关单元测试 1611 项通过 |
| 删除 `server/lib/image-processing.ts`、`app.content.encrypt`、`app.contentImages.profile` 和 `profileVersion: 1` | `config` 等单元测试 1120 项通过；`pnpm settings:check` 通过 |
| 删减版改为同名公开文件：读取、封面、编辑器「作为删减版」、去掉菜单里的删减版操作；迁移 `20261117220000_redaction_files.sql` | 单元测试 1328 项、组件测试 75 项通过。当时只登记了迁移摘要。生产核对结果见[待办](#待办) |
| 2026-11-21 将上传和后台处理的总像素上限从 9,437,184 调整为 16,777,216 | 深圳开发桶使用实际处理代码，成功将 4096 × 3072、3072 × 4096 及 4096 × 4096 的合成 JPEG 生成 WebP、JPEG 和 LQIP，验证 EXIF 方向 1、6，随后可恢复删除临时对象 |
| 2026-11-21 按 EXIF 分流，单边上限放宽到 8192 | 用新处理代码在深圳开发桶验证 8192 × 2048 的 JPEG（EXIF 1–8）、2048 × 8192 的竖图和 4608 × 3072 的 PNG。三种产物的角点颜色与预期方向一致，WebP 和 JPEG 的像素尺寸正确且未保留 EXIF。临时对象已可恢复删除 |
| 2026-11-23 将上传校验和后台处理的总像素上限同步提高到 24,000,000 | 6 个单测文件共 225 项通过，覆盖 `6000 × 4000` 放行、`6000 × 4001` 拒绝、单边与文件大小限制，以及两处配置一致。后台单测使用 OSS 元数据替身，开发桶的实际转码记录见[开发桶验收原记录](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-NOW.md#L70)。 |
| 2026-11-23 图片覆盖受理保留源路径和机密状态。允许机密目录内的公开删减版另存为继承目录机密的副本。普通替换保留原名称时会保留 `.good` | 回归覆盖待处理项路径、上传受理、图片任务发布和覆盖后的原图保留。旧的异常覆盖会话需取消后重新保存。 |
| 2026-11-23：UI-L06 裁剪拖拽并入图片编辑器的忙碌状态，保存和历史操作共用保护 | 图片编辑器 15 项组件测试通过，覆盖拖动时拦截快捷键及松手、取消和失去指针捕获后的恢复。隔离 Chromium 验证了原生指针捕获，快捷键的浏览器联动有待复验 |
| 2026-11-23：UI-L05 视口移除未使用的工具模式参数，按现有手势判定平移 | 视口 10 项单测通过，覆盖空格、中键、Ctrl／Cmd 平移、指针捕获及普通画笔拖动 |

eslint 和 vue-tsc 均通过。

### 旧附件存储删列的生产验收

2026-11-26 的生产预检核对了 162 条附件记录，未见非阿里云记录或残留加密密钥。次日维护发布执行 `20261116000000_drop_legacy_attachment_storage.sql`，删除 `storage_location` 和 `encryption_key`，并将 `storage_provider` 限定为 `aliyun`。该迁移列在获批计划中，备份通过隔离恢复验证，发布的 5 项迁移在账本中均为 `completed`。公开图片 GET 和 HEAD 返回 200，Range 返回 206，无签名请求返回 403。 [迁移 SQL](https://github.com/tangenty42/stupig.tv/blob/8fc73f44209661de0d6acadb4b05bc4e690c88cd/migrations/20261116000000_drop_legacy_attachment_storage.sql) · [预检与验收](../../../1_workflows/3_deliver/AGENT.md#2026-11-26-生产只读预检) · [维护发布回执](https://github.com/tangenty42/stupig.tv/actions/runs/45862501317)

## 代码与 LAW 的出入

[图片 LAW](LAW.md#原图与上传处理)只明示另有统一格式的原图。[现行裁定](../AGENT.md#2026-12-27-原图权限与预热)还保护未生成独立显示版的唯一原件。建议人类在此处及[档案 LAW](../LAW.md#身份与权限)同步写明，公开附件也不公开原图。档案原图须『机密可读』，协议原图须协议管理『完全』。公开删减版是独立文件，可公开读取其独立显示版，文件自身的原图仍受保护。

## 待办

[全站待办](../../../TODO.md#稍后)导航剩余图片界面走查。旧删减版的退役依据和历次验证留在下文。

| 事项 | 核对记录 |
| --- | --- |
| 在开发环境上传一张 HEIC 照片 | 2026-11-29 已验收。通过 HTTPS 编辑页向开发桶上传 `qa-libheif.heic`，用 `ffprobe` 核对输入为 HEVC。图片处理完成后，在开发档案 #4 的已发布正文显示。Chrome 中图片请求返回 200，`Content-Type` 为 `image/webp`。[输入样本](https://github.com/strukturag/libheif/blob/master/examples/example.heic) |
| 删减版迁移与生产核对 | 2026-12-04 人类确认生产删减版均已使用新版的同名公开文件。原验收计划用档案 12 的 `寻人启事-xr.jpg`、`寻人启事-whz.jpg` 核对无权限时正文显示删减版。迁移出的文件没有原图，不能「下载原图」或回退 |

### 编辑与大图走查

对照[原图片编辑与预览](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1012-L1093)。旧批次已验收的加载、失权和切图结果见[原记录](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-NOW.md#L26-L28)，以下核对现行页面。

- [ ] 限速、断流、缓存命中、换源和关闭时检查工作区淡入、加载图标、LQIP 与失败占位。封面、正文、预览和大图分别核对尺寸与切换。
- [ ] 检查裁剪、平移、缩放、画笔和取消手势，三个手势提示使用描边徽章。分开看回退原图、无原图、冻结图片、机密图和已打开时失权。
- [ ] 对比覆盖、另存、作为删减版的权限、确认与重名。导出时检查忙碌状态与快捷键，关窗后从附件列表核对待处理行、进度、失败原因与重试。

### 已发现的遗留代码

| 事项 | 依据与清理范围 |
| --- | --- |
| 旧删减版机制 | 旧读写分支已关闭。维护迁移与验收见下。 |
| 旧图片调度器 | 已移除没有调用方的 `start_image_scheduler()`。[Nitro 插件](../../../../server/plugins/content-images.ts)和[独立 worker](../../../../scripts/background/worker.ts)复用[图片扫描适配器](../../../../server/services/content/background.service.ts)。`app` 模式下，上传封口或恢复后唤醒本进程的 runner。独立 worker 按周期扫描。 |

### 旧删减版的退役与维护发布

新请求停止写入和读取同一行的旧删减版，历史意图和已完成回执仍可读取。独立公开文件继续用于「作为删减版」、正文、封面和附件目录。[维护迁移](../../../../migrations/20261204152700_retire_legacy_redaction.ts)删除旧对象键、元数据和 LQIP，保留 `link_version_seed` 供普通固定链接和未过期的 ESA 凭证使用。

空库和两种存量基线通过演练。旧对象字段有残值或仍有可继续执行的旧任务时，迁移会停止。演练还覆盖旧审计游标及删列提交后回执丢失。 [部署演练](../../../../scripts/verify/deployment.ts)

2026-12-05，PR #93 的生产维护发布执行 `20261204152700_retire_legacy_redaction.ts`。备份恢复验证、退役迁移、应用恢复、ESA 发布及回执归档通过，生产迁移账本已完成登记，旧删减版列已清理。复测同一普通固定链接和独立公开删减版均返回 200，旧读取角色返回 404。 [维护发布回执](https://github.com/tangenty42/stupig.tv/actions/runs/47372772906)

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧图片手册（`docs-legacy/modules/content/images.md`）『图片类型与对象角色』『上传前门禁』『处理与发布』 | LAW『原图与上传处理』；AGENT-DESIGN『处理』『原图』（含对象和键的对照表）。已过时：同一行的 `redacted_*` 删减版 |
| 旧图片手册『运行时本地处理退役』 | AGENT-DESIGN『入口』；本文『落实与验证』。已过时：`image-processing.ts` 已删除；生产计数和部署事项是历史 |
| 旧图片手册『画布与保存』 | LAW『图片编辑器』；AGENT-DESIGN『图片编辑器』。已过时：删减版写回同一行 |
| 旧图片手册『删减版的生命周期』 | 已过时，现行规则见 AGENT-DESIGN『删减版』 |
| 旧图片手册『加载和失败占位』 | AGENT-DESIGN『处理』末段；占位归 `SID#2.4.2`『统一占位』。已过时：机密封面用同一行的删减表示，现按 `X.good` 找公开文件 `X` |
| 旧图片手册『服务器分段与云端信息方案』『存量 WebP 维护迁移』『转换性能基线』及其各小节 | 带日期的测量和验收记录，不再承接；测量脚本 `scripts/verify/image-performance.ts` 仍在 |
| 旧图片手册『源码与验证』 | AGENT-DESIGN『入口』 |

## 文档、注释和遗留代码盘点

- 核对基线：2026-12-04 22:29:05 +08:00（Asia/Shanghai），`52c936a0b2be980360c4834d95adfd517779b182`。起始工作区无未提交改动，与本地 `origin/main` 的 PR #92 合入提交文件树相同，见[本轮总记录](../../AGENT.md#文档注释和遗留代码盘点)。
- 核对范围：图片 LAW、实现说明、编辑器、上传与图片任务、Nitro 插件、独立 worker、读取与边缘回调、对象生命周期、迁移和测试。生产删减版采用上文人类确认。本轮未连接生产或重新统计存量。

### 已确认的清理范围

| 项 | 现状证据与影响 |
| --- | --- |
| 绘制删减笔画 | 批量绘制帮助函数和旧删减投影已移除。画布调用[单笔绘制](../../../../app/features/content/image-editor/redact.ts#L23)，见[调用处](../../../../app/features/content/image-editor/image-edit.ts#L103)和[笔画测试](../../../../app/features/content/image-editor/redact.test.ts#L56)。 |
| 图片说明和对象键注释 | 2026-12-08 已将 `maxDimension` 标为「可编辑图片的最长边」，更新了[附件服务注释](../../../../server/services/content-attachments.service.ts#L27)。[暂存键](../../../../server/services/content/attachments/uploads/transfer-session.repository.ts#L136)、[派生图键](../../../../server/services/content/attachments/images/image-job.service.ts#L191-L193)和[原图键](../../../../server/services/content/attachments/images/image-original-object.ts#L10)见[处理](AGENT-DESIGN.md#处理)。 |

### 旧删减版的在线入口和退役条件

人类已确认生产删减版全部使用独立公开文件。[历史迁移](../../../../migrations/20261117220000_redaction_files.sql#L19-L29)按路径和对象配对，成功后清空同一行的旧键、元数据和 LQIP，并递增 `redacted_revision`、`read_revision`、`node_revision`。因此已有公开文件的确认可以直接使用，仍需核对在途协议、各库的旧字段残值和链接身份。

2026-12-04 北京时间 23:12，生产 MySQL 只读事务核对 160 条附件记录。旧删减版对象键、元数据或 LQIP 非空的行共 0 条，只保留 `redacted_revision` 的行有 3 条。按旧模式和冲突策略统计，旧上传会话 4 条、图片任务 4 条，状态均为 `completed`。后续按[原版本值](../6_access/AGENT.md#文档注释和遗留代码盘点)保护普通链接。历史会话记录与现行请求的处理分开。

| 入口 | 本地实现与维护发布的影响 |
| --- | --- |
| 上传、发布与任务 | 现行「作为删减版」以 `copy` 和 `save_as_redaction=true` 写入独立公开文件。旧 `redact` 或 `redacted` 参数在受理前被拒绝。已完成的旧意图只保留数据，不能查询或重复采用。[受理独立删减版](../../../../server/services/content/attachments/uploads/upload-publication.service.test.ts#L618) · [拒绝旧参数](../../../../server/services/content/attachments/uploads/upload-publication.service.test.ts#L692) · [拒绝重放旧意图](../../../../server/services/content/attachments/uploads/upload-publication.service.test.ts#L774) · [回执边界](../4_attachments/AGENT.md#附件历史数据与现行回执) |
| 目录命令和冲突 | `delete_redacted` 和旧冲突选项在入口拒绝，旧请求不再重放。删除公开副本走普通文件删除。[查回执前拒绝旧命令的测试](../../../../server/services/content/attachments/workspace-command.service.test.ts#L551) |
| 读取与编辑来源 | 正文、附件和封面从独立公开文件投影 `redacted_url` 和 `redacted_image`。旧读取角色及旧删减版编辑请求停用。普通固定链接和未过期的普通 ESA 凭证继续使用原有版本计算。 [读取测试](../../../../server/services/content/attachments/attachment-access.service.test.ts) |
| 数据库和对象归属 | 追加维护迁移删去旧对象键、元数据和 LQIP 四列，将旧修订值原样保存在 `link_version_seed`。冻结基线保留，应用、引用、对象归属、预热和存储审计使用当前字段。 [维护迁移](../../../../migrations/20261204152700_retire_legacy_redaction.ts) · [存储说明](../7_storage/AGENT.md#文档注释和遗留代码盘点) |

维护部署停止旧实例和独立 worker 写入后，由迁移再次核对旧字段和旧任务。有旧对象字段残值时先逐键核对独立文件、迁移记录或退役账本的归属。仍可执行的旧任务沿用现有取消与清理流程。首次删列时还保留了历史意图解码。12 月 27 日已[下线旧入口](../AGENT.md#2026-12-27-附件与图片编辑清理)，历史回执数据不改写。

本地演练使用冻结基线验证空库，并在两种已发布的存量基线上保留独立公开附件、旧修订值和完成记录。演练覆盖旧对象字段和旧任务阻止迁移，以及删列已提交而回执未记录时的续跑。离线图片性能脚本仍调用本机转换实现，`maxDimension`、`redaction: true` 和编辑输出 PNG 检测仍供现行图片流程使用。 [部署演练](../../../../scripts/verify/deployment.ts)

实际执行结果及链接复测见[旧删减版的退役与维护发布](#旧删减版的退役与维护发布)。

后续现场核对见[全站待办](../../../TODO.md#稍后)。
