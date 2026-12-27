# AGENT：存储与后台任务的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了对象退役、上传收尾、预热、回执压缩、孤儿清理的代码，对照了 `config/shared.yaml`、`config/app-settings.yaml` 和 `config/ram/CLOUD-AUDIT-2026-11-09.md`；本轮没有改代码，没有运行测试
- 实现设计：[SID#2.4.7.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对预热与对象退役，历史验收沿用原记录。

## 人类裁定

| 原话或要点 | 落实 |
| --- | --- |
| 两个桶已有生命周期规则，旧版本满 7 天彻底清除 | 现状（草稿中“没有生命周期”的问题撤销） |
| 没有回收站 | 现状 |
| 换桶或换站点后旧待删记录不处理，需人工到旧桶处理 | 现状 |
| 边缘函数每次请求都在线鉴权，改机密后立即生效；一年缓存只用于站点静态图片 | 现状（草稿中的缓存问题撤销） |
| 预热每日额度只是本站的保守上限，日界不一致不影响正确性 | 现状（草稿中的问题撤销） |
| 退役或预热无法执行时提示原因 | 控制台显示实际阻塞原因，有待办时用琥珀色提示，无待办时用灰色。关闭新预热后继续对账在途任务，详见[各后台任务](AGENT-DESIGN.md#各后台任务) |
| 人类写了正式 [LAW](LAW.md)，并把图片处理的产出改为 WebP、JPEG 和 LQIP，Agent 审查通过 | 草稿已删除 |
| 从 `public/assets/` 自动生成静态素材清单，随发布镜像交给审计 | 代码已落实，已写入 [LAW](LAW.md#后台任务) |

## 代码与 LAW 的出入

| 出入 | 状态 |
| --- | --- |
| 暂无 | — |

## 落实与验证

2026-11-19 核对对象退役对 `content_migration_pins` 的使用，已从[删除流程](AGENT-DESIGN.md#删除流程)链接到五张迁移明细表的统一归档说明。

### 2026-11-29 生产档案 18 对象退役

北京时间 15:59 只读核对生产。档案 #18 的正式版、草稿和附件行均为 0。删除档案时登记的 4 个 `story-delete` 对象在 14:00:37 前退役完成。图片处理用过的 1 个 `image-input` 对象也已退役完成。

5 条账本均为 `completed`，均有完成时间和 ESA 任务回执，错误码为空。逐个向启用版本控制的生产 OSS 发起 HEAD，均返回 404，携带 `x-oss-delete-marker: true` 和版本 ID。按账本任务核对 ESA，5 条清缓存任务均为 `Complete`。[档案发布与删除验收](../../../1_workflows/3_deliver/AGENT.md#2026-11-29-生产档案-18-验收)

## 待办

[全站待办](../../../TODO.md#待裁定)维护生产边缘预热的启用决定。下表保留启用条件和既有验收证据。

| 事项 | 记录与条件 |
| --- | --- |
| 边缘预热启用条件 | 交付验收通过后把 `contentPreload.enabled`、`deliveryVerified` 设为 `true`，用 `pnpm content:preload:check:*` 查额度和账本 |
| 验收生产的上传收尾和对象退役 | 已完成。档案 #18 的 JPG 和 MP4 上传后可读取，删除后已核对 [5 个 OSS 删除标记、ESA 任务和退役账本](#2026-11-29-生产档案-18-对象退役) |

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧对象生命周期手册（`docs-legacy/modules/content/object-lifecycle.md`）导言、『退役与缓存刷新』『取消、过期和迟到写入』 | AGENT-DESIGN『存放』『删除流程』『各后台任务』；旧 S3 工具和 `storage:cleanup` 已删除，属历史 |
| 旧对象生命周期手册『从暂存到正式附件』 | AGENT-DESIGN『存放』『删除流程』 |
| 旧对象生命周期手册『增量预热』 | AGENT-DESIGN『各后台任务』。已过时：AVIF |
| 旧对象生命周期手册『运维观察与恢复边界』 | 没有回收站见 AGENT-DESIGN『删除流程』；命令和恢复步骤归 `SID#1.4` |
| 旧对象生命周期手册『源码与验证』 | AGENT-DESIGN『入口』；验收归 `SID#1.2` |

## 文档、注释和遗留代码盘点

核对基线见[本轮总记录](../../AGENT.md#文档注释和遗留代码盘点)。范围包括本目录三份文档、对象退役、预热、上传收尾、回执压缩、存储审计、配置、脚本和测试。对象存储实况沿用既有验收记录。

| 项 | 当前证据、影响与建议 |
| --- | --- |
| 对象退役条文已同步 | [存储 LAW](LAW.md#后台任务)已写明添加 OSS 删除标记并清理 CDN 缓存。启用版本管理时，历史版本由桶规则清除。[既有生产验收](#2026-11-29-生产档案-18-对象退役)记录了带版本号的删除标记。 |
| 预热关闭新提交后继续对账 | 盘点时只写了「当前关闭」。2026-12-08 已补充[各后台任务](AGENT-DESIGN.md#各后台任务)，区分[共享默认关闭](../../../../config/shared.yaml#L131-L134)和[开发环境覆写开启](../../../../config/lib/loader.test.ts#L144-L147)。关闭新提交后，[扫描](../../../../server/services/content/preload.service.ts#L87-L118)继续处理 `submitting` 和 `polling`，[对象退役](../../../../server/services/content/object-retirement.service.ts#L83-L90)仍避开正在预热的对象。[关闭后轮询的测试](../../../../server/services/content/preload.service.test.ts#L244)覆盖已受理任务。[`content:preload:check:*`](../../../../package.json#L40-L41)分开发和生产环境，生产启用沿用已有裁定流程。 |
| 旧删减版列与对象归属 | #93 维护发布已退役旧列。档案删除、图片尝试清理、对象退役、预热和存储审计使用现行对象列。 [迁移和验收](../5_images/AGENT.md#旧删减版的在线入口和退役条件) |
| 审计进度兼容 | 缩减角色列表后，续扫遇到旧下标 4、5 会从下一条附件继续。历史异常沿用现有复查机制。 [仓储](../../../../server/services/storage-audit/repository.ts) · [续扫回归测试](../../../../server/services/storage-audit/service.test.ts) |
| 迁移保护和操作回执继续使用 | [对象退役](../../../../server/services/content/object-retirement.service.ts#L85-L88)和[审计](../../../../server/services/storage-audit/repository.ts#L134-L135)仍用迁移 pin 或明细保护对象。退出要沿用[归档与退役条件](../../../1_workflows/4_maintain/AGENT-DESIGN.md#迁移明细归档与退役)。[回执压缩](../../../../server/services/content/attachments/command-receipts.service.ts#L42-L46)只清已过期结果，保留身份去重。退役某条旧命令时仍须保持其他命令和上传的回执语义。 |

后续任务以[全站待办](../../../TODO.md)为准。
