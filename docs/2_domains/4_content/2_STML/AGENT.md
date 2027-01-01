# AGENT：档案 STML 的裁定、出入与待办

- 本文档状态：DONE
- 覆盖范围：人类裁定、实现偏差、生产切换和验收证据
- 实现设计：[SID#2.4.2.AGENT-DESIGN](AGENT-DESIGN.md)
- 历史材料：旧手册存于 git tag `docs-legacy-final`。分批实现和验收原记录见[整理前版本](https://github.com/tangenty42/stupig.tv/blob/058fd1eae827d50f438b9e62fcfc31391843440c/docs/2_domains/4_content/2_STML/AGENT.md)。
- 2026-12-27 按[本次基线](../../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对校验、补全与插入，历史验收沿用原记录。

## 2026-12-17 档案说明字段

人类裁定档案 STML 的 `desc` 直接退役，旧字段经迁移改为 `description`。现行 LAW 示例和字段说明仍待人类同步。[维护迁移](../../../../migrations/20261217000000_story_description.ts)只处理档案草稿与版本，保留协议及历史签署材料。[隔离演练](../../../../scripts/verify/story-description.ts)覆盖分批续跑、引用偏移、缓存与重复执行。

## 2026-12-20 编辑器引用

人类裁定附件、档案、协议和封面统一显示可编辑的 ID 和带底色的字面链接，取代 12 月 16 日的附件行内卡片。无效输入不得覆盖上次绑定或继续保存。整段复制采用 ID，单独复制字面链接保留可读文本。协议排除机密、轮播和档案专属补全，发布检查阻止带文字的目录链接。档案保留 W44 警告。[行为说明](AGENT-DESIGN.md#特殊引用的编辑显示) · [定向测试](../../../../app/features/content/stml/editor/inline-reference.test.ts)

## 2026-12-26 编辑器引用和附件拖放

人类裁定以 ID 链接悬停显示解析路径，取代 12 月 20 日的可编辑字面链接。附件拖放和 `@` 共用正文插槽判断与原位插入，不主动排版。拖入合法引用值时替换整个值，多选或其他非法输入只提示并保留原文。[行为说明](AGENT-DESIGN.md#特殊引用的编辑显示) · [附件拖放](../4_attachments/AGENT-DESIGN.md#复制和插入-stml)

正文 `@`、卡片 `src` 和档案 `cover` 共用协议和路径补全。空值只列可用协议，仍需选择下一层时先写入名义链接，选定最终目标后才写入 ID 链接。`@` 在选定最终目标前保留为文本。编辑 ID 链接时从对应协议的根目录重新选择。档案直接使用 `story-id://编号`，不附带版本，不迁移已有源码。协议的版本列表在最上方增加「最新版」，同时保留当前版的数字版号。[补全规则](AGENT-DESIGN.md#补全) · [补全回归](../../../../app/features/content/stml/editor/html-completion.test.ts)

## 2026-12-27 草稿保存与发布校验

人类裁定档案和协议统一保存含错误的草稿，取代 12 月 20 日有关无效输入暂停保存的约定。引用索引只收录合法引用，发布仍严格校验。[草稿会话](../1_drafts/AGENT-DESIGN.md#档案和协议共用的草稿会话) · [引用索引](../3_references/AGENT-DESIGN.md#写法细则)

## 本轮验收

2026-12-04 人类决定按现状先通过 STML 验收，范围包括摘要、正文、编辑器、预览和卡片渲染。2026-12-03 已目视核对占位外观、机密附件和删减版的卡片与图片标条。生产验收及其范围见[生产切换与基线](#生产切换与基线)。

切换期间 `pnpm test:stml` 的 255 项测试通过，三份冻结迁移产物与原型清理前逐字节一致。55 项编辑器及预览组件测试通过，生产构建的 Chromium 定向用例覆盖发布、读取及表格、视频和代码块布局。此后浏览器夹具和旧入口的回归见[遗留代码盘点](#2026-12-04-文档与遗留代码盘点)。 [冻结验证](../../../../scripts/migration/frozen.test.ts) · [生产样式回归](../../../../tests/e2e/css-production-html-parity.spec.ts)

## 人类裁定

| 裁定 | 落实与验收 |
| --- | --- |
| 2026-11-30 档案改用 HTML 正文和 YAML Front Matter，旧 Markdown 通过一次性迁移退役 | 详情、编辑及引用处理均使用 STML。标签白名单、编辑器与预览器写在 AGENT-DESIGN。 [语法和白名单](AGENT-DESIGN.md#html-白名单) · [编辑器与预览器](AGENT-DESIGN.md#编辑器与预览器) |
| `[!TIP]` 的默认标题沿用英文 | 现行 `var="tip"` 的默认标题为 `TIP`。 [预览组件](../../../../app/components/MyContent/Html/Preview.vue) |
| 机密内容统一用锁上的锁，删减版用打开的锁。机密原位显示“无权查看”，无权和渲染失败共用占位格式 | 详情及公开预览中，机密空目录和继承机密的子目录按相同规则占位。2026-12-03 占位与标条目视验收通过。 [正文里的机密内容](AGENT-DESIGN.md#正文里的机密内容) · [统一占位](AGENT-DESIGN.md#统一占位) |
| 2026-11-23 由作者显式编写 `<carousel>`，移除旧自动分组和文件夹图片语法 | 项目有空白时加宽 `0.5em`，连写无间隔。作者将生产的 4 处旧文件夹图片引用改为显式图片后，开发与生产复扫均为 0。 [盘点记录](AGENT-DESIGN.md#旧文件夹图片引用盘点) |
| 2026-11-23 文件夹卡片只数直属项目，每个文件和子目录各算一项 | 2026-11-25 人工验收通过。编辑器预览遇到无法打开的文件夹仍显示提示（UI-L07），详情页可跳转。 |
| 2026-11-24 补全无匹配沿用原表现，档案和附件来源失败分别提示（UI-I07） | 有快照时保留旧建议，另一来源可用时继续给建议。恢复后消除提示。单源及双源失败已验收。 [补全](AGENT-DESIGN.md#补全) · [批次 2 验证](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1161-L1168) |
| 2026-11-25 移除附件路径同名时的标签和 caption 特判 | 空标签用卡片，非空标签用链接条，非空 caption 在图片下方显示。目录引用按同一卡片条件覆盖子树。 |
| 人类裁定播放器改用 HTTPS 并退役 `iframe://`。2026-12-03 视频卡采用品牌标条，B 站播放器前缀按字面匹配 | LAW 已更新播放器示例。旧协议显示失败占位，仍显示图注。 [卡片](AGENT-DESIGN.md#卡片) · [发布校验](AGENT-DESIGN.md#发布校验) |
| 2026-12-03 档案卡用 `story-card`，图注与摘要分开。`link-card` 引用档案时按链接卡渲染 | `@` 补全插入 `story-card`，支持成对和自闭合。改名回放保留图注，主体和图注链接分别打开。既有 STML 卡片保持原写法。 [引用回放](../3_references/AGENT.md#2026-12-11-引用回放兼容收尾) · [切换规则](#迁移记录) |
| 2026-12-21 档案摘要标签改名为 `content-card`，沿用原有范围，退役 `story-card` | [维护迁移](../../../../migrations/20261221003000_content_card.ts)直接更新档案草稿和正式版，保留引用身份和图注。[专项验证](../../../../scripts/verify/content-card.ts)覆盖跨批次迁移、引用位置、正文缓存及重复执行。当时协议正文仍用 `link-card`。 |
| 后续裁定：两类正文共用 `content-card`，只嵌入同类内容 | 档案卡片使用 `story-id://编号`，协议卡片使用 `legal-id://编号/latest` 或固定数字版号。同类限制也适用于 `link-card`。已有正式版的跨类型链接保持原样，重新保存或发布时须修正。 |
| 2026-12-03 允许带占位发布，由作者人工核对 HTTPS 资源 | 目录中缺失的档案或附件报 W11/W12，非图片附件用于图片卡或封面报 W43，带内容的链接卡指向文件夹报 W44。警告定位到地址。 [引用校验](../../../../server/shared/content-story-html.ts) |

## 落实与验证

- **编辑与发布格式。** Enter 按相邻空行及父级边界插入标签，缩进以独占行的开标签为准。保存可收合安全的空行、代码块及卡片空槽并包裹裸段落。格式回归覆盖 CRLF、注释、字面空白、标签布局与撤销。轮播间距、正文分隔和图注在修复前后做等价检查。 [发布格式化](AGENT-DESIGN.md#发布格式化) · [格式化回归](../../../../packages/stml/src/format-fixes.test.ts) · [行内间距回归](../../../../packages/stml/src/card-spacing.test.ts)
- **编辑器补全。** 标签建议只在真实 YAML Front Matter 触发。附件按目录补全，保留地址光标、caption 和属性。成对标签可从任一侧改名并一步撤销。菜单文案为『复制 STML』『已复制 STML』『无法复制 STML』，编辑器读屏名称为『档案 STML 编辑器』。2026-11-24 的旧 Markdown `Ctrl+Space` 记录只验证组件键盘事件，现行补全重开键为 `Alt+/`。 [补全回归](../../../../app/features/content/stml/editor/html-completion.test.ts)
- **草稿预览与详情。** 预览按实际排版测量锚点，表格外框和折叠 `<details>` 尤其需要保留完整边界。详情与预览共用卡片、轮播、吸顶标题、懒加载和失败占位。链接回归涵盖嵌套链接的独立操作以及失效时的『链接无效~』提示。旧版曾复现 SSR 水合替换媒体节点，现行回归检查水合保留原节点。 [滚动回归](../../../../tests/e2e/content-editor-scroll-alignment.spec.ts) · [水合回归](../../../../tests/e2e/content-html-hydration.spec.ts) · [预览组件回归](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts)
- **机密边界。** 自 2026-11-28 起，发布校验与公开裁剪共用边界规则。未闭合区域按机密处理到文末，无法确认边界时保守遮盖整篇。权限降级立即按当前视角遮盖。该次落实核对用本地合成正文覆盖了代码、注释、属性、图注、表格和嵌套。上线后的访问验收范围见[生产切换与基线](#生产切换与基线)。 [机密边界](AGENT-DESIGN.md#正文里的机密内容) · [投影回归](../../../../server/shared/content-html-view.test.ts)

## 代码与 LAW 的出入

- 2026-12-03 人类裁定保留 LAW 的原例。示例的 `<blockquote var="…">` 值会报 E53，`suppress: 双休抗议` 未对应实际的 `W` 编号。 [LAW 示例](LAW.md#档案-stml) · [诊断编号](../../../../packages/stml/src/lint-codes.ts)
- 2026-12-28 复核，[档案 STML](LAW.md#档案-stml)已用 `description` 和 `content-card`，各类卡片与封面的内部地址都用[稳定 ID](../3_references/LAW.md#引用写法)。上面的两处示意文字按原裁定保留。
- 同日人类裁定「沿用现状，须有询问摘要（可用 description 代替）且填齐 scope 四项，草稿照存」。[协议 STML](LAW.md#协议-stml)现将两项合写成『可选填』。建议改为『纯展示的协议可不填询问摘要和适用范围。要用户回答的，发布预览和发布时须填齐适用范围的四项，还要有询问摘要。省略 `summary` 就用 `description`。没填齐也能存草稿。』见[协议校验](../../../../server/shared/policies.ts#L92-L109)。

## 迁移记录

| 阶段 | 范围与结果 |
| --- | --- |
| 2026-11-29 切换前盘点 | 按旧渲染规则盘点实际生效的引用式链接与图片，开发 4 篇正文和 69 份草稿、生产 10 篇正文和 12 份草稿均为 0。生产另完成 27 组显式轮播和两格缩进。档案 #9 第 34–35 行两张建模卡片经人类确认保留普通排版。 |
| 2026-11-30 开发切换 | 隔离预演后执行 `20261130120000_content_html_archive.ts`，覆盖 4 篇正文和 69 份云端草稿，撤销旧租约。恢复迁移前备份后核对 30 张表。预演有 17 处格式警告、3 处迁移前已失效的引用。 |
| 2026-12-03 隔离预演 | 从账本完成到 `20261123111552_clear_bcrypt_passwords.sql` 的生产只读快照取样。首批 3 篇、4 份草稿、17 条附件目录记录，五步执行及重跑通过，机密正文、档案间链接及旧播放器未在该样本出现。第二批 4 篇、5 份草稿、90 条附件目录记录命中这些场景。旧版转换因档案 #12 正文及草稿图注闭标签阻断，隔离副本手修后可通过。 |
| 2026-12-03 新版切换复验 | 新版 `20261130120001_content_stml_archive.ts` 在未手修样本中修正 2 处闭标签，生成 12 张摘要卡，转换 4 个播放器地址并遮盖 1 处机密正文。人类修改 #12 后重取同批样本，五步复验通过且无需再修闭标签。生产取样均为只读。 |

切换时无既有回执的库选择新版，有任一版本回执的库沿用相应的冻结产物与检查点，两份回执并存时阻断。新版将无标签的 Markdown 档案引用转为 `story-card`，带标签的仍转为 `link-card`。#79 的 CI 发现变量名压缩会影响冻结摘要，旧版保留已执行字节，新版固定变量名。 [转换入口](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/prototypes/story-html/migration/legacy-dry-run.ts) · [版本选择](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/scripts/migration/catalog.ts) · [旧版冻结字节](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/migrations/frozen/20261130120000_content_html_archive.mjs.gz) · [新版校验](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/prototypes/story-html/migration/stml-snapshot.ts)

## 生产切换与基线

2026-12-04 生产复核确认新版 STML 切换和随后 4 项迁移完成，当时账本共 42 项。公开正文、机密占位和附件 Range 读取通过。同日随后完成登记新基线的维护发布，账本为 43 条完成、0 条待执行。 [初次生产部署](https://github.com/tangenty42/stupig.tv/actions/runs/47269357330) · [基线登记回执](https://github.com/tangenty42/stupig.tv/actions/runs/47295024098)

`20261204051200_baseline.sql` 在 MySQL 8.4.13 隔离演练中对照新版、旧版切换后的两个存量库及空库初始化。比较了 30 张表及正文版本触发器。两个存量库只新增基线回执，原回执和业务数据一致。空库初始化后复跑无待执行迁移。另用开发快照（4 篇正文、69 份草稿、49 条附件目录记录）演练补齐缺失的播放器 HTTPS 回执，地址改写为 0，登记基线并复跑后数据摘要一致。

仍缺历史回执的库先用发布版本 `9ff6724` 补齐回执再登记新基线。已登记的库按现行清单校验，两版旧转换、旧播放器迁移、源码快照及原专用构建已随基线退役。退役后 `pnpm check`、双标签草稿交接、未闭合机密草稿、附件引用及 MySQL 备份恢复和中断续跑复验通过。 [新基线](../../../../migrations/20261204051200_baseline.sql) · [回执清单](../../../../scripts/migration/baseline.ts) · [冻结产物](https://github.com/tangenty42/stupig.tv/tree/9ff67246c4a201957904f9b3c2a5af37bfa12709/migrations)

## 旧资料去向

2026-11-19 逐章对照源码后记录。

| 来源 | 去向 |
| --- | --- |
| 旧 Markdown 手册（`docs-legacy/modules/content/markdown.md`）的元数据和业务引用 | 元数据归 `SID#2.4.0.0`，卡片归 LAW 和 AGENT-DESIGN，引用与改名跟随归 `SID#2.4.3`。 |
| 旧 Markdown 手册的语法、图片、卡片、诊断和预览 | 语法见 LAW；解析、机密、卡片、占位和编辑器见 AGENT-DESIGN；引用改写归 `SID#2.4.3`。 |
| 旧集成手册（`docs-legacy/modules/integrations.md`）的 Bilibili 视频卡片、外链和外图 | LAW 与 AGENT-DESIGN 的卡片规则；静态资源和桶归 `SID#2.4.7`。旧手册的“caption 不可点击”和行内 Markdown 随旧语法退役。 |
| 两份旧手册的源码与验证 | AGENT-DESIGN 的入口和验收标准，测试流程归 `SID#1.2`。 |

## 2026-12-04 文档与遗留代码盘点

以 `52c936a0`（与 #92 合入提交树相同）盘点过 LAW、运行入口、浏览器夹具、旧命令和迁移清单。各项收尾及接手的回归如下。

| 收尾 | 现行覆盖与证据 |
| --- | --- |
| 删除闲置 Markdown lint 包装 | STML 编辑器继续使用 `parseArchiveForEditor` 和 `create_stml_lint`。旧诊断入口随后随渲染器退役。 [#111](https://github.com/tangenty42/stupig.tv/pull/111) · [现行诊断](../../../../app/features/content/stml/editor/diagnostics.ts) |
| 迁移生产 CSS、对照页、历史浏览器和官方 CodeMirror 夹具 | 夹具使用 STML 草稿预览与 `stmlEditor()`，覆盖混排、滚动、懒加载、动效、公开视角和样式表数量。12-07 的批次记录为生产 CSS 32/33，混合媒体断言修正后定向复核。官方 CSS 探针 11 项、Chromium 80 和 Firefox 78 各 3 项通过。 [#112](https://github.com/tangenty42/stupig.tv/pull/112) · [历史浏览器回归](../../../../tests/e2e/css-legacy-browsers.spec.ts) |
| 清理旧复制、补全、回放与文件夹图片盘点命令 | 用现行 HTML 选区复制及 STML 卡片覆盖目录展开、同名重建、机密边界和引用改名。旧图片命令退出前核对应用、CI、部署和迁移均无调用。复查切换前快照时使用匹配旧库的发布版本。 [#113](https://github.com/tangenty42/stupig.tv/pull/113) · [#116](https://github.com/tangenty42/stupig.tv/pull/116) · [#117](https://github.com/tangenty42/stupig.tv/pull/117) |
| 退役旧 Markdown 渲染器和专属测试 | 附件恢复覆盖迁入 STML 草稿预览，旧直链撤权移到实际附件读取服务，共用正文样式继续由 STML 预览加载。 [#118](https://github.com/tangenty42/stupig.tv/pull/118) · [草稿预览回归](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts) · [附件读取回归](../../../../server/services/content/attachments/attachment-access.service.test.ts) |

历史浏览器仍使用经人类确认的 `Intl.Segmenter` 补丁。STML 字素匹配按需创建分段器，构建在去类型后、Oxc 压缩和 legacy 分包前处理 `/v` 正则。历史浏览器编辑器夹具用一次原生 `insertText` 输入整篇，避免把标签自动闭合与 YAML 列表自动延续混入正文加载场景。轮播的共享快照按正文路径和投影节点区分，排除源码行号及 LQIP，最多保留 32 条。 [浏览器补丁](../../../../app/plugins/intl-segmenter.client.ts) · [构建回归](../../../../scripts/verify/browser-regexp.test.ts) · [轮播快照](../../../../app/features/content/stml/preview/carousel.ts)

## 2026-12-11 旧 STML 提示存量盘点

按旧投影的实际条件匹配引用，统计旧类名、缺少 `var` 和 `title`，且首个非空白子节点为仅含加粗纯文本标题的段落。另查带旧类名的引用和切换前 Markdown 的五类提示标记。生产在线核对使用只读事务，快照离线解析。 [盘点时的兼容投影](https://github.com/tangenty42/stupig.tv/blob/cb7e7f5c78c72c24ba197f9ff3c2a7945d31004c/server/shared/content-html-view.ts#L163)

| 范围 | 正文 | 云端草稿 | 公开投影缓存 | 旧提示命中 |
| --- | --- | --- | --- | --- |
| 当前生产库 | 9 | 11 | 9 | 0 |
| 生产发布目录的 8 份维护快照，含 #120 删列前备份 | 75 | 91 | 未查 | 0 |
| 本地 4 份切换前快照，含 11-30 开发库和 10-25 生产的两份快照 | 27 | 69（1 份含草稿表） | 未查 | 0 |
| 本地 12-04 切换后快照 | 4 | 69 | 未查 | 0 |

快照按行累加，同一内容可出现在多份快照中。盘点限于表中副本，未执行恢复演练。 [#121 盘点](https://github.com/tangenty42/stupig.tv/pull/121) · [#120 备份回执](https://github.com/tangenty42/stupig.tv/actions/runs/48727396886)

PR #122 移除 `projectCutoverAlert` 后，正文直接投影引用的已解析属性和子节点。现行 `var`／`title` 提示仍用共用 CSS，公开缓存仍存投影前裁剪过的 STML 树，因此沿用原缓存版本。47 项单测、21 项预览组件测试、1 项生产 CSS 浏览器用例通过，覆盖过期快照重建、后续命中及提示样式。PR CI 与 Deploy #145 通过，公网健康、9 篇档案列表及抽查一篇正文读取正常。 [现行回归用例验证引用块快照重建与复用](../../../../server/services/content/kinds/story/story.service.test.ts#L271) · [#122](https://github.com/tangenty42/stupig.tv/pull/122) · [部署回执](https://github.com/tangenty42/stupig.tv/actions/runs/48731836666)
