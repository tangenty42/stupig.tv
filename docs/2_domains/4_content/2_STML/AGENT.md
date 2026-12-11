# AGENT：档案 STML 的裁定、出入与待办

- 本文档状态：DONE
- 覆盖范围：本目录的人类裁定、落实与验证、出入和待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对范围：读了渲染器、白名单、机密、占位相关代码；运行了 `app/features/content/markdown` 与 `server/shared` 的单元测试
- 实现设计：[SID#2.4.2.AGENT-DESIGN](AGENT-DESIGN.md)

## 本轮验收

2026-12-04 人类决定按现状先通过 STML 验收。范围包括摘要、正文、编辑器、预览及卡片渲染，原列待人工验收的 STML 项随本轮收尾。逐项实际验证见下文。部署及后续验收见[生产切换与基线](#生产切换与基线)。

最近一次清理原型后，`pnpm test:stml` 的 255 项测试通过，三份冻结迁移产物与清理前逐字节一致。此前 55 项编辑器和预览组件测试通过。生产构建的 Chromium 定向用例覆盖了发布、读取以及表格、视频和代码块的布局。[生产样式回归](../../../../tests/e2e/css-production-html-parity.spec.ts) · [冻结验证](../../../../scripts/migration/frozen.test.ts)

## 人类裁定

2026-11-30 切换之前的语法和渲染记录沿用当时的 Markdown 术语。

| 原话或要点 | 落实 |
| --- | --- |
| `[!TIP]` 标题保持英文 | 现状 |
| 所有机密内容（含 `<good>`）统一图标：机密为锁上的锁，删减版为打开的锁；取代早先的「机密框图标保持现状」 | 已改代码，见下 |
| HTML 标签白名单放 AGENT-DESIGN | 已写 |
| 机密内容原处留“无权查看”提示 | 现状 |
| 无权查看和渲染失败“搞个统一的占位符格式”，只改文字区分 | 已改代码，见下 |
| LAW 不覆盖编辑器和预览器 | 人类改 LAW 覆盖范围；编辑器和预览器只写在 AGENT-DESIGN |
| 2026-11-23 批准显式 `<carousel>`，旧文由作者手工迁移。轮播和正文间距由作者写的空白控制 | 显式语法启用，旧自动分组和文件夹展开依现行 LAW 暂时保留 |
| 2026-11-23 要求移除旧自动分组兼容，并加宽作者在轮播项目之间写出的空白 | 轮播由 `<carousel>` 显式创建。项目之间的空白占 `0.5em`，连写仍无间隔 |
| 2026-11-23 裁定文件夹图片语法退役，旧引用由人类手工迁移 | 开发与生产复扫旧语法均为 0，生产原 4 处均已改为显式图片链接并包裹 `<carousel>`。已移除渲染和引用检查的旧语法特例。[盘点命令](AGENT-DESIGN.md#旧文件夹图片引用盘点) |
| 2026-11-23 裁定文件夹卡片只数直属项目，文件与子文件夹各算一项 | 文件夹卡片显示 `N 项`，空子文件夹也计入。2026-11-25 人工验收通过 |
| 2026-11-24：UI-I07 补全无匹配时沿用现状，无需显示提示。档案或附件列表加载失败时，标明不可用来源，继续提供其他可用来源的建议 | 2026-11-25 细分失败提示：尚无快照时显示『档案来源暂不可用』或『附件来源暂不可用』，已有快照的刷新失败显示『档案列表更新失败』或『附件列表更新失败』。旧建议仍可选择，下次成功后消除提示。已人工验收 |
| 2026-11-24：UI-L07 编辑器预览的文件夹卡片保留目前无法打开的提示 | 已移除 Editor 中未用的事件转发，Preview 继续给出提示，详情页使用 Preview 的跳转事件。已验收 |
| 2026-11-24：无权阅读时，正文里的机密文件夹引用与机密附件使用同一占位 | 详情页及公开预览已接入。空目录和继承机密的子目录也适用。2026-12-04 随 [STML 本轮验收](#本轮验收)收尾 |
| 2026-11-25：移除附件路径同名时的标签与 caption 特判 | 空标签生成卡片，非空标签显示普通链接条，非空 caption 显示在图片下方。目录引用索引按同一卡片条件覆盖子树。定向单测 386 项通过 |
| 2026-11-30 批准档案切换到纯 HTML，Front Matter 使用 YAML，旧 Markdown 通过一次性迁移退役 | 开发库完成首轮迁移。STML 接入详情、编辑和引用处理。 |
| 人类裁定退役 `iframe://`，存量播放器地址直接转为 `https://`，运行时移除旧协议 | LAW 示例已改用 B 站 HTTPS 播放器地址。仍写旧协议的播放器显示失败占位，图注继续显示。[视频卡片回归](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts) |
| 2026-12-03 视频卡增加品牌标条，沿用档案卡布局。嵌入地址规则与品牌配色统一登记，B 站播放器前缀按字面匹配 | 见技术说明的[卡片](AGENT-DESIGN.md#卡片)和[发布校验](AGENT-DESIGN.md#发布校验)。 |
| 2026-12-03 档案卡片使用 `story-card`，带图注时与档案摘要分开。`link-card` 即使引用档案也按链接卡片渲染 | `@` 补全档案插入 `story-card`，支持成对和自闭合写法。档案改名时更新地址并保留作者写的图注。主体和图注内的链接可独立打开。[正文投影](../../../../server/shared/content-html-view.ts) · [组件回归](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts) |
| 2026-12-03 允许带占位发布。能从目录判断的失效引用在编辑器里发 lint 警告，HTTPS 资源由作者人工核对 | 缺失的档案和附件报 W11/W12。图片卡或封面指向非图片附件报 W43，带内容的链接卡指向文件夹报 W44。警告定位到地址，允许继续发布。[引用校验](../../../../server/shared/content-story-html.ts) |

## 落实与验证

2026-12-01 Enter 改按连续空行生成新标签。三行取中间，两行仅在下一行没有同级内容时填下方一行。回归覆盖文件末尾、父级闭标签、预先存在的空行、撤销重按和列表与表格间隙。[编辑器回归](../../../../packages/stml/src/editor.test.ts)

2026-12-01 发布格式化把连续的排版空行收成一行。回归覆盖 LF、CRLF、文件末尾空行及字面空白保护。[格式化回归](../../../../packages/stml/src/format-fixes.test.ts)

2026-12-01 缩进改按独立的开标签行计层级。同一行的多个开标签共用一级，开标签与正文同行时不加级。编辑器、lint 与代码预览共用源码行模型，历史上能识别的代码块边界仍可正常读取。[缩进检查](../../../../packages/stml/src/source-format.test.ts)

2026-12-01 自动格式化也能处理代码块首尾贴合不对称和缩进异常。回归比较代码修复前后的完整投影，并覆盖行内分隔、紧贴标签的注释和自定义样式下的有效空白。[格式化回归](../../../../packages/stml/src/format-fixes.test.ts) · [样式空白回归](../../../../packages/stml/src/styled-format.test.ts)

2026-12-01 单行代码块的排版警告可自动收合。修复复用解析器确认的代码缩进，并在重解析后核对字面内容。回归覆盖成组或分行的 `<pre><code>`、CRLF、Tab、实体和一步撤销。[格式化回归](../../../../packages/stml/src/format-fixes.test.ts)

2026-12-01 标签排版改为按内容的源码行数检查，取代首尾同行性一致检查。回归覆盖多行段落、标签成组、单行收合、代码空行及机密占位。已执行迁移继续使用冻结的旧规则。[标签排版检查](../../../../packages/stml/src/tag-layout.test.ts)

2026-12-01 裸段落进入编辑器格式 warning，安全情况在发布前自动包成 `<p>`。上线前统一迁移存量档案正文。[段落检查](../../../../packages/stml/src/paragraph-lint.ts)

2026-12-01 嵌套链接卡片只在最外层缩放字号。用项目样式在 Chromium 核对了两层、三层嵌套和旁边独立卡片的字号及基线。[链接卡片样式](../../../../app/components/MyContent/Markdown/story-body.css)

2026-12-01 纯 HTML 草稿的同步滚动按预览实际排版采样。相邻图片卡片和机密块共用行内排版时，只用整段起止作为锚点，并过滤不能用于双向插值的重复或逆序点。[锚点回归](../../../../app/features/content/markdown/preview/flow-scroll-anchors.test.ts)

2026-12-02 修复表格之后紧接其他块时丢失表尾锚点的问题。表格只标外框，合并单元格和表题随整体插值。复查标签排版时，在 Chrome 确认折叠的 `<details>` 仍可返回隐藏子块坐标，测量时只保留折叠外框，切换后重新采样。文末的滚动范围取最后一段可见排版的下沿。[锚点回归](../../../../app/features/content/markdown/preview/flow-scroll-anchors.test.ts) · [分栏回归](../../../../tests/e2e/content-editor-scroll-alignment.spec.ts)

2026-12-01 文件卡片支持 caption。四种卡片可用成对或自闭合写法，空槽由保存格式化收合，也可按 `Ctrl+Shift+Enter` 展开或收合。附件补全切换文件与图片卡片时保留 caption 和属性。历史切换迁移继续使用冻结解析器，并已核对产物哈希。[空槽检查](../../../../packages/stml/src/card-slot.ts) · [补全回归](../../../../app/features/content/markdown/editor/html-completion.test.ts)

2026-12-01 `<span>`、`<sub>` 和 `<sup>` 的外侧豁免缺空白检查。回归覆盖 `<span>` 包住代码时的边界、带内联格式的上下标、代码与上标连写，以及多余空格仍可在保存时修复。[行内间距测试](../../../../packages/stml/src/card-spacing.test.ts)

2026-12-01 卡片的外侧间距警告和保存修复扩展到受支持的行内标签。缺空白与多余空白按同一组边界判断。定向回归覆盖同义标签、嵌套、注音、行内代码、字符实体、emoji，以及保存后重复运行时保持稳定。[行内间距测试](../../../../packages/stml/src/card-spacing.test.ts)

2026-12-01 保存时可自动修复 `/>` 前的空格和块级元素的空行。回归覆盖连续块、紧凑表格与列表、注释、CRLF、机密占位和轮播排版，以及保存后一步撤销。[保存格式化测试](../../../../packages/stml/src/format-fixes.test.ts)

2026-12-01 纯 HTML 编辑器的附件补全按目录逐层显示。插入卡片或补全已有 `src` 时，光标留在地址末尾的引号内。标签名称补全带代码图标，全文标签成对时可从任一侧同步改名并一步撤销。真实 CodeMirror 菜单的定向回归覆盖目录连续选择、`src` 光标及开闭两侧的改名。[补全回归](../../../../app/features/content/markdown/editor/html-completion.test.ts)

2026-11-30 开发库通过隔离预演后执行 `20261130120000_content_html_archive.ts`。迁移覆盖 4 篇已发布档案和 69 份云端草稿，撤销旧草稿租约。迁移前备份恢复后核对了 30 张表。预演记录了 17 处格式警告及 3 处迁移前已失效的引用。公开详情由服务端投影完整遮盖 `<good>` 子树，发布校验会拒绝边界不确定的源码。

STML 档案发布前先试算标签内侧的空格与 Tab。普通正文的文字分隔、轮播的项目间隔和媒体图注都等价时才清理，再重新检查其他格式规则。轮播试算和预览使用同一套项目分组。格式检查与修复按 STML 结构和内容执行，保留字面内容的空白和属性值。[保存格式化](../../../../packages/stml/src/format-fixes.ts)

STML 编辑器要求块级元素与同级内容之间有空行。正文边界与直接相邻的父级开闭标签可以作为边界。相邻列表项或同一表格行内的单元格用普通换行即可，Enter 快捷操作遵循相同规则。HTML 标签自身用一行写完，标签名与属性名用小写，属性之间留一个空格，等号两侧不留空格，显式属性值用双引号。布尔属性可以省略值。两条规则均为格式警告。[编辑器诊断](../../../../packages/stml/src/editor-archive.ts)

2026-11-29 按人类裁定停用链接和图片的简写、折叠、完整引用式写法。Markdown-it、CodeMirror、间距试算、机密边界、引用索引和改名回放按直接目标处理。使用旧渲染规则只读盘点，开发库 4 份正式版、69 份云端草稿，生产库 10 份正式版、12 份云端草稿，实际生效的引用式链接和图片均为 0。

2026-11-29 档案正文和编辑预览里的失效普通链接保留文字，单击、中键或按 Enter 均提示『链接无效~』。全量单测 2915 项及 Markdown 组件测试 25 项通过。生产样式的 Chromium 回归核对了有效嵌套链接的点击区域、悬停与跳转。ESLint 和 Nuxt 类型检查通过。

2026-11-29 行内间距豁免扩展到粗体、斜体、粗斜体和删除线的内容内侧。边缘空白、全角标点及完整 emoji 可分隔相应一侧，嵌套标记和字符实体按内容判断。回归覆盖共享间距、代码及链接边界，以及删光会改变解析时保留一格。

2026-11-29 档案 Markdown-it 插件补配内侧紧贴全角标点的一至三颗星号。CodeMirror 复用补配范围，支持图片说明、链接标题和嵌套行内容器。间距调整经语法树和预览试算才提示。回归覆盖引用边界、既有配对、标题与列表前缀，以及表情旁会改变预览的空格。

2026-11-29 将完整 Unicode emoji 序列加入行内间距豁免，并在正文中标出多余的空格。定向测试覆盖标点、Tab、肤色、ZWJ、旗帜、键帽、重复诊断和 Markdown 排版边界。现代及旧版 Vite 构建测试验证同一个 emoji 匹配器。

2026-11-29 间距警告扩展到行内 `<good>`、轮播、图片和嵌入视频卡片。成对的行内 `<a href>` 走普通链接规则。回归覆盖卡片连排、带引号的属性、嵌套标签，以及 CRLF 文档中重复图片说明和表格单元格的定位。全量单测 2797 项、编辑器与预览组件测试 13 项通过。ESLint 和类型检查通过。

2026-11-28 统一发布校验和公开裁剪的机密边界。复核代码、注释、属性、并列图注、表格、嵌套及交错标记。已存文档的未闭合机密区域保守遮到末尾，无法确认边界时遮盖整篇正文。权限降级时预览立即按当前权限遮盖。正文接口、删除影响和详情页 SSR 响应禁止缓存。验证使用本地合成正文。

2026-11-28 复核嵌套链接卡片的悬停和点击范围。两个原生链接继续独立可聚焦，外层链接接管卡片的文字、内边距及底边，内层控件继续接收自己的操作。已用 Chrome 验证点击、键盘、中键和右键命中，并用 Chromium 80、Firefox 78 核对旧浏览器的热区和明暗悬停。

2026-11-28 复核 LAW 中的嵌套链接写法。预览保留内外目标，外层链接条提供单独的打开入口。编辑器按完整链接标签定位间距警告，空标签附件和档案卡片也参与检查。已用 Chrome 验证原例的内外目标均可由键盘激活。回归覆盖引用式链接、图片说明、轮播、原生 HTML 锚点以及机密内容的公开投影。

2026-11-28 为档案编辑器添加行内格式间距警告，覆盖行内代码、粗体、斜体、删除线和有文字的链接。定向单测 456 项通过，覆盖全角标点、嵌套格式、引用链接、表格位置及 CRLF。现有发布流程允许此类警告。

2026-11-25 复核后将标签补全与来源错误提示限制在真正的 Front Matter，正文、围栏代码及 HTML 示例不再误触发；清理 UI-L11 的重复长图文案，统一由渲染器输出『点击查看完整图片』。补全、渲染及草稿会话定向单测通过。另以实际 `Body.vue` 的服务端渲染和独立 Chromium 复现水合替换媒体节点，固定初始渲染函数后，水合及后续正文修改都保留原图片与低清层。SSR 水合、正文更新和点击转发的组件回归已通过，保留人工验收记录。

2026-11-24 批次 2 覆盖文件夹卡片的空目录、直属文件与子目录混合计数，以及数据变化后的预览。补全来源用例覆盖单源和双源失败、保留可用建议、无匹配及恢复。见[批次 2 验证](../../../TMP-UI-AUDIT.md#批次-2-验证)。

2026-11-24：定向组件核对中，在 Markdown 编辑器输入 `@`、关闭补全并保持编辑器焦点后，向编辑器发送 Ctrl+Space 的键盘事件，附件建议能再次打开。此核对不覆盖操作系统及输入法的按键分发。

| 改动 | 验证 |
| --- | --- |
| 新增 `server/shared/content-placeholder.ts`；机密、附件卡片、档案卡片、图片、iframe 的占位都改用它；`Preview.vue` 的旧占位样式换成 `content-placeholder*` | eslint、vue-tsc 通过；单元测试 540 条通过（含新增“缺失附件显示占位”）。E2E 只改了选择器，没有运行 |
| 人类看截图后要求：失败图标改三角感叹号，卡片位占位加大，图片位图标与文字居中；清理了 `story-card-dead`、`story-card-cover-empty`、`book-x` 和死档案卡片分支 | 同上 |
| 行为变化：附件路径无效原先什么都不显示，档案标题无效原先是灰色卡片，现在都显示占位 | 同上 |
| 新增 `privacy-marker.ts` 的 `PRIVATE_ICON`（`lucide:lock`）与 `REDACTION_ICON`（`lucide:lock-open`），正文的附件卡片、图片标条、`<good>` 块和行内都改用它，删减版改蓝色；不再用 `lock-keyhole` 系列 | `app/features/content` 单元测试 601 条通过（图标登记测试同时扫描 `privacy-marker.ts`）；`MyContent` 组件测试 64 条通过；eslint 通过；typecheck 只剩 3 个已有错误。没有截图确认 |
| 2026-11-22：附件列表、补全和文件卡片恢复类型图标，保留机密色；卡片的机密标签移至尺寸或文件数量前，机密目录卡片沿用文件夹图标。图片标条与确认弹窗的状态变化图标不变 | 定向单测 219 项、组件测试 38 项通过；未跑浏览器验收 |
| 2026-11-22：普通链接不套机密配色，完整版和删减版卡片各用同色文件名与图标；确认同行混排的 caption、底边对齐和滚动位置 | `pnpm exec playwright test --config tests/css-production.config.ts css-production-markdown.spec.ts` 通过，覆盖宽窄窗口与明暗主题；不涉及真实 OSS |
| 2026-11-22：卡片及图片占位共用明暗纯色底，正文与封面原生懒加载，大图打开时才请求并复用图片加载图标 | `pnpm exec playwright test --config tests/css-production.config.ts css-production-markdown.spec.ts` 2 项通过，隔离生产构建，覆盖混排、明暗底色、封面慢加载、正文按需加载和大图失败；另有定向单测 232 项、组件测试 40 项通过 |
| 2026-11-22：正文和预览的可跳转链接、卡片使用主题色 4px 底边，悬停不换色；附件和图片共用顶部机密标条，显示原件时不再区分是否有删减版 | 渲染与预览测试 183 项、生产 Chromium 测试 2 项通过，覆盖明暗主题、宽窄布局、底边主题色及 hover；未改变档案列表卡片 |
| 2026-11-22：新增内容语义色 token，统一卡片中性强调、机密／删减版强调及机密正文框色值，供附件行、机密确认和 Markdown 共用 | `pnpm test:component app/components/MyContent/Attachment/PrivacyConfirm.nuxt.test.ts` 1 项通过；`pnpm build` 客户端 CSS 构建成功，Nitro 阶段因 ali-oss 源码解析失败而终止；未运行 E2E |
| 2026-11-23：Markdown 文件夹卡片复用文件卡的尾部跳转图标，保持普通与机密文件夹的可点击提示一致 | `pnpm exec vitest run app/features/content/markdown/render/render.test.ts` 111 项通过；ESLint 与 `git diff --check` 通过；未运行 E2E |
| 2026-11-23：封面、正文图片与 iframe 共用图片加载遮罩片段；封面和正文图片共用失败图标片段，各入口保留自己的辅助标签和外层状态逻辑 | `pnpm exec vitest run app/features/content/image-frame.test.ts app/features/content/story-cover.test.ts app/features/content/markdown/render/render.test.ts` 3 个文件 114 项通过；ESLint 与 `git diff --check` 通过；未运行 E2E |
| 2026-11-23：修复横向 carousel 中附件无权占位被 flex 收缩而异常换行；占位现在与卡片一样不收缩、垂直 margin 由轮播管理 | 生产 CSS 用例补了混排回归，但按人类要求未运行 E2E；定向渲染测试与 ESLint 通过 |
| 2026-11-23 加入显式 `<carousel>`、多附件复制和拖入分组，移除固定间隔并修复普通链接折行时的重叠 | 定向单测 499 项、组件测试 40 项通过。生产 CSS 的新用例通过，覆盖折行、连写无缝和换行留一格。旧混排用例的悬停断言跑在错误主题，已修正测试前置，另以 Chromium 复核明暗悬停、翻页跳过空格和滚动位置恢复 |

2026-11-19 人类确认保留旧浏览器的 `Intl.Segmenter` 补丁。`pnpm exec vitest run app/features/content/markdown/editor/lint-legacy.test.ts` 验证首次加载、字素分割与诊断，1 项通过，本轮沿用原超时。

2026-12-03 人类确认目视验收通过，覆盖占位外观、机密附件和删减版的卡片及图片标条。

2026-12-03 附件菜单与结果提示统一为『复制 STML』『已复制 STML』『无法复制 STML』，读屏名称为『档案 STML 编辑器』。

## 代码与 LAW 的出入

- 2026-12-03 人类裁定保留 LAW 现有示例。示例的 `<blockquote var="…">` 仍会报 E53，`suppress: 双休抗议` 未对应实际的 `W` 编号。

## 迁移记录

2026-12-03 裁定现有 STML 卡片沿用原写法。旧 Markdown 转给现行编辑器时，转换入口把无标签的档案引用生成 `<story-card>`，并保留有标签的 `<link-card>`。开发预演报告列出新生成档案卡的数量。已开始的数据库迁移继续使用原冻结产物。[转换入口](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/prototypes/story-html/migration/legacy-dry-run.ts) · [预演](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/prototypes/story-html/migration/run.ts)

2026-12-03 从生产的一致性只读快照抽取 3 篇正式档案、4 份草稿和 17 条附件目录记录。生产账本已执行到 `20261123111552_clear_bcrypt_passwords.sql`。在本机隔离库用冻结产物重放后续 5 步，转换无阻断，档案、草稿和附件条数一致，草稿租约作废，3 篇正式档案均可生成公开投影，重复执行没有数据变化。样本未命中机密正文块、档案间链接或旧播放器地址。机密占位和旧播放器改写另用合成数据通过验证。

同日补取 4 篇正式档案、5 份草稿和 90 条附件目录记录，覆盖机密正文、播放器和档案引用。原样本在 `20261130120000` 阻断。档案 #12 正式版和关联草稿第 152 行的旧图片图注把 `</li></ul>` 放在 `](att://…)` 后面，转换后两处各报 5 个 HTML 结构错误。只在样本副本中把两个闭标签移进图注后，五步迁移和重复执行通过。公开投影遮盖 1 处机密正文，4 个旧播放器地址改为 HTTPS。抽样省略的档案导致 8 处引用缺失警告，生产标题目录中存在对应目标。冻结产物在正式档案样本里把 6 处无标签档案引用转成普通链接卡。生产迁移账本与待部署产物的摘要相符，生产数据保持只读。

2026-12-03 同一切换阶段加入 `20261130120001_content_stml_archive.ts`。没有切换记录的库默认选新版，已有任一版本记录的库沿用该版本的产物和检查点，两份回执并存时阻断。生产账本的只读核对选出新版，开发库原切换回执仍有效。用未经手修的定向生产样本复验，五步迁移及重复执行通过。新版在转换时修正 2 处图注列表闭标签，生成 12 张摘要卡（正式档案 6 张、草稿 6 张），改写 4 个旧播放器地址，公开投影正确遮盖 1 处机密正文。[当时的切换版本选择](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/scripts/migration/catalog.ts) · [新版转换校验](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/prototypes/story-html/migration/stml-snapshot.ts)

同日复查人类修改后的档案 #12。生产正式版为第 238 版，关联草稿正文一致且无未发布改动。重取同一批 4 篇正式档案、5 份草稿和 90 条附件目录记录后，在本机隔离库重放新版的五步迁移均通过。#12 两份正文均无需转换器修正图注闭标签。仍生成 12 张摘要卡，改写 4 个旧播放器地址，公开投影遮盖 1 处机密正文。生产库仅作只读查询。

PR #79 的 CI 发现两版切换产物的变量名压缩结果随构建环境变化。构建器交付[旧版已执行的冻结字节](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/migrations/frozen/20261130120000_content_html_archive.mjs.gz)，同时校验旧版源码依赖和冻结文件的摘要。新版切换保留变量名，使产物摘要可复验。生产只读核对时尚无新版切换回执。

旧 Markdown 轮播迁移已在生产完成 27 组显式轮播与两格缩进。档案 #9 第 34–35 行的两张建模卡片经人类确认保留普通排版。独占段落的单项另列于 `.dev/legacy-folder-images/production-implicit-carousels.md`。

## 生产切换与基线

2026-12-04 线上复核确认生产已执行新版 STML 切换及后续 4 项迁移，账本共 42 项完成。正式档案的公开投影、机密占位和附件 Range 读取已通过。[生产部署](https://github.com/tangenty42/stupig.tv/actions/runs/47269357330)

新基线 `20261204051200_baseline.sql` 已在隔离 MySQL 8.4.13 验证。用上一发布版的冻结产物分别建立旧版、新版切换后的存量库，再与空库初始化的 30 张表和正文版本触发器比较。两份存量库均只新增一条基线回执，原回执和业务表数据不变。空库保留全部覆盖的 SQL 摘要，初始化后复跑无待执行迁移。

同日另将开发库只读导出并恢复到隔离库，覆盖 4 篇正式档案、69 份草稿和 49 条附件目录记录。开发库已有旧版 STML 回执，尚缺播放器 HTTPS 回执。用 `9ff6724` 在副本补齐 HTTPS 回执，预检和执行均为 0 处地址改写。随后登记新基线并复跑，旧回执和全部业务表数据的导出摘要一致。开发库登记前仍需先补齐这条回执。

完成上述验证后，仓库退役了两版正文转换、播放器地址迁移、源码快照及专用构建逻辑。浏览器夹具直接使用 STML。历史摘要保存在基线清单，仍需补齐历史回执的库使用发布提交 `9ff6724`。下一次生产维护发布会登记新基线。[新基线](../../../../migrations/20261204051200_baseline.sql) · [回执清单](../../../../scripts/migration/baseline.ts) · [前一发布版迁移产物](https://github.com/tangenty42/stupig.tv/tree/9ff67246c4a201957904f9b3c2a5af37bfa12709/migrations)

退役后 `pnpm check` 通过。单独复验了双标签草稿交接、未闭合机密草稿和附件引用三项浏览器用例，以及 MySQL 维护包、备份恢复和中断续跑。备份恢复核对了业务数据与正文版本触发器的定义和元数据。

## 旧资料去向

2026-11-19 逐章对照源码后记录；仍成立的实现细节已补进 AGENT-DESIGN。

| 来源 | 去向 |
| --- | --- |
| 旧 Markdown 手册（`docs-legacy/modules/content/markdown.md`）『元数据』 | `SID#2.4.0` |
| 旧 Markdown 手册『业务引用』 | 卡片在 LAW 和 AGENT-DESIGN『卡片』；引用写法和改名跟随归 `SID#2.4.3` |
| 旧 Markdown 手册『启用的语法』 | LAW；AGENT-DESIGN『语法范围』『HTML 白名单』『正文里的机密内容』 |
| 旧 Markdown 手册『图片与卡片』 | AGENT-DESIGN『卡片』『统一占位』『正文里的机密附件』 |
| 旧 Markdown 手册『诊断、改写与预览』 | AGENT-DESIGN『编辑器与预览器』；引用改写的补丁规则归 `SID#2.4.3` |
| 旧集成手册（`docs-legacy/modules/integrations.md`）『Bilibili 视频卡片』 | LAW 的嵌入视频、图片卡片和 Carousel 示例，以及 AGENT-DESIGN『卡片』。旧手册的“caption 不可点击”和行内 Markdown 渲染说明随旧语法退役 |
| 旧集成手册『外链、外图与静态资源』 | LAW；静态资源和桶的分工归 `SID#2.4.7`『存放』 |
| 两份手册的『源码与验证』 | AGENT-DESIGN『入口』『验收标准』；测试归 `SID#1.2` |

## 2026-12-04 文档与遗留代码盘点

后续已删除闲置的 `create_markdown_lint()` 包装，保留旧测试使用的诊断函数和现行 STML 编辑器接线。以下为盘点时的原始记录。

媒体加载夹具的懒加载正文图片已迁到 STML 草稿预览；其余旧 Markdown 布局和对照夹具仍待迁移。

正文布局夹具的间距、嵌套轮播及嵌套链接场景使用 STML 草稿预览；混合媒体场景仍使用旧 Markdown 预览。

核对基线为 2026-12-04 22:30:23 +08:00（Asia/Shanghai），工作区起始提交 `52c936a0b2be980360c4834d95adfd517779b182`，与 PR #92 合入提交 `fb379525dcb6fcdf71758d59ef9be46aa4db501f` 的树相同，基线无未提交改动。本节静态核对 LAW、摘要和正文投影、自动注册组件、编辑器入口、生产 CSS 及历史浏览器夹具、旧 Markdown CLI 与迁移清单。生产切换沿用[已有验收记录](#生产切换与基线)。[全站待办](../../../TODO.md)

- **`create_markdown_lint()` 可独立清理。** 全仓仅见函数定义。现行 STML 编辑器组合 `parseArchiveForEditor`、`create_story_lint` 和 CodeMirror 的 lint 扩展；`build_diagnostics` 仍由旧 Markdown 单测调用，`lint-legacy.test.ts` 还验证旧浏览器 `Intl.Segmenter` 补丁。删除空置包装后，保留现行 lint、旧测试所需函数与配置。 [旧包装](https://github.com/tangenty42/stupig.tv/blob/52c936a0b2be980360c4834d95adfd517779b182/app/features/content/markdown/editor/lint.ts#L107) · [现行诊断](../../../../app/features/content/markdown/editor.ts#L244) · [现行编辑器扩展](../../../../app/features/content/markdown/editor.ts#L351) · [旧引擎测试](https://github.com/tangenty42/stupig.tv/blob/faaaa8ee3c618dfbe2644a14dd9b037688ced0d9/app/features/content/markdown/editor/lint-legacy.test.ts#L21) · [现行 STML 字素分割](../../../../packages/stml/src/card-spacing.ts#L7)
- **旧 Markdown 渲染与语言模块仍有浏览器夹具使用。** 正常详情页走 `MyContentHtmlPreview`，编辑器走 `MyContentHtmlDraftPreview`；`MyContentMarkdownPreview` 经 Nuxt 组件自动注册，仍被 Markdown 布局、媒体、生产 CSS 和 HTML 对照夹具渲染。生产 CSS 的 CI 和历史浏览器套件把这些夹具作为实际入口；CSS 官方 API 夹具也直接加载旧 CodeMirror 扩展。之前「浏览器夹具直接使用 STML」的记录适合说明新正文测试，现存 Markdown 覆盖应在说明中明确点出。迁移夹具时先将仍有价值的可见性、布局、锚点、换主题和兼容验证移到 STML 入口再去掉旧链路。当前 HTML 预览还复用 `story-body.css`、滚动、轮播和图像辅助，按实际 import 保留。 [详情](../../../../app/pages/content/%5Bid%5D/index.vue#L11) · [编辑器预览](../../../../app/components/MyContent/Markdown/Editor.vue#L155) · [Markdown 布局夹具](../../../../tests/fixtures/e2e/app/pages/markdown-layout.vue#L12) · [HTML 对照夹具](../../../../tests/fixtures/e2e/app/pages/html-preview-parity.vue#L7) · [旧 CodeMirror 夹具](../../../../tests/fixtures/css-official-apis/client.ts#L87) · [CI](../../../../.github/workflows/check.yml#L295) · [历史浏览器回归](../../../../tests/e2e/css-legacy-browsers.spec.ts#L83) · [共用样式](../../../../app/components/MyContent/Html/Preview.vue#L336)
- **旧文件夹图片命令对应迁移前的 Markdown。** 原脚本从数据库读 `markdown` 列，按旧图片标记盘点并生成 Markdown 替换建议。现行同名列存 STML。开发、生产旧写法清零的记录见[人类裁定](#人类裁定)。2026-12-11 核对应用、CI、部署和迁移均无调用后，移除了命令、扫描模块及两份专属测试。历史复查使用与旧库快照匹配的发布版本。 [历史入口](AGENT-DESIGN.md#旧文件夹图片引用盘点) · [迁移回执](../../../../scripts/migration/baseline.ts#L1)
- **切换后曾保留旧引用提示的投影。** 旧版冻结转换会生成带 `markdown-alert` 类及加粗标题段落的 STML。切换后的 `projectCutoverAlert` 在读取正文时从该结构提取标题和变体，供现行渲染器使用。12-11 盘点存量后独立退役。 [LAW 示例](LAW.md#档案-stml) · [转换记录](#迁移记录) · [盘点与退役](#2026-12-11-旧-stml-提示存量盘点)

## 2026-12-07 浏览器夹具第三批迁移

生产 CSS、历史浏览器、HTML 对照和官方 CodeMirror 夹具改用 STML 渲染与 `storyHtmlEditor()`。混合媒体、六级标题、明暗主题、滚动恢复、懒加载、公开视角、动效、封面失败和样式表数量断言保留；对照页改为真实 STML 草稿投影与手动正文树比较。旧渲染器、语言模块和迁移投影继续服务既有单测及历史记录，共用 CSS 未改。

历史引擎在编辑器与生产样式页加载时因 `packages/stml/src/card-spacing.ts` 的 `/v` 正则失败。原 Babel 插件以 `pre` 阶段只处理 JavaScript 扩展名，漏掉 Vite 的 TypeScript 输入；现改为在去类型后、Oxc 压缩及 legacy 分包前处理 `.ts`、`.mts`、`.cts` 和原 JavaScript 扩展。真实 Vite 现代与 legacy 产物回归直接导入该 STML 模块和原 `.mjs` 匹配器。

STML 轮播原先把快照留在组件实例内，卸载后丢失。现行共享快照以正文路径和投影节点为身份，排除源码行号及 LQIP，保留 32 条上限；相同兄弟轮播互不串扰，SSR 水合后的运行 DOM 不再决定身份。旧 Markdown 渲染路径仍使用原 DOM 内容身份。

`card-spacing.ts` 原在模块顶层 `new Intl.Segmenter`，Chromium 80 / Firefox 78 没有该构造器，编辑与生产样式页在输入前即 500。现改为首次使用时构造，并由 `app/plugins/intl-segmenter.client.ts` 在客户端注入既有 `@formatjs/intl-segmenter` polyfill。

验证：真实 Vite 现代/legacy 正则产物回归通过；STML 252 项测试通过；轮播组件与 20 项单元回归通过；官方 CSS 探针 11 项通过；现代生产 CSS 33 项中 32 项通过，混合媒体用例的 iframe 懒加载与链接品牌色两处旧断言按 STML 产品行为修正后定向复核。历史浏览器专项 Chromium 80 / Firefox 78 各 3 项全部通过。编辑器输入改用一次性原生 `insertText`（`tests/support/legacy-webdriver.ts`）：STML 的 YAML 列表自动延续与标签自动闭合按单字符/Enter 触发，逐字符输入会把 `  - /人上人` 改成 `-   - /人上人` 并在 x64 模拟下超时；整篇一次输入保留真实 input 事件而不触发这些逐字符行为，普通表单仍逐字符。lint、Nuxt/scripts/tests typecheck、`git diff --check` 通过。

## 2026-12-08 引用回放测试迁移

`server/shared/content-reference-replay.test.ts`（25 项）和 `app/features/content/draft.store.test.ts` 的回放辅助改用 `replay_story_html_references` 与 STML 卡片语法。生产回放本就走 STML 链路，旧 `replay_content_references` 只在测试中被直接调用。默认文件名标签、Unicode/大小写、文件夹移动、嵌套目标、CRLF、同名重建、cover、诊断等断言保留；Markdown 引用式定义随旧语法退役，改为验证代码、HTML 属性与裸文本不被回放。两个文件共 67 项用例通过，lint 与类型检查通过。

## 2026-12-08 旧复制、补全与正文回放清理

旧复制分支 `content_selection_markdown` 已删除。两条选区用例改测现行 `content_selection_html`，继续覆盖文件夹展开、去重、空文件夹和轮播分组，断言改为 HTML 卡片。`content_attachment_markdown` 与 `content_folder_markdown` 仍为冻结的旧渲染器单测保留，文件夹简写的说明改为只服务旧渲染器。

旧 Markdown 补全链已删除：`reference_completion_source`、`label_completion_source`、alert marker 补全、`create_completion_extensions` 和旧 `completion_source_messages`。`completion_source_status` 只保留 STML 的来源提示和 `Alt-/` 快捷键。`completions.test.ts` 只留 STML 补全的业务元数据用例，共用比较器的顺序断言改用 `create_story_html_completion` 的资源选项。

旧正文回放 `replay_content_references` 已删除，唯一消费者的两条回放用例随之移除；`reference-definitions.test.ts` 其余渲染与引用一致性用例保留。共用回放的旧地址兼容也已收尾。 [存量核对与实现](../3_references/AGENT.md#2026-12-11-引用回放兼容收尾)

验证：改动相关的 8 个文件 221 项通过；全量 app 与 server 单测 187 个文件 3004 项通过；改动文件 ESLint、`nuxt typecheck` 和 `git diff --check` 通过。

## 2026-12-11 退役旧 Markdown 渲染器

核对 `faaaa8ee` 的 Nuxt 注册、档案详情、编辑预览、浏览器夹具及工具测试。旧 Markdown 预览和正文组件只剩专属测试，旧渲染器还服务旧 Markdown lint 的间距试算。已移除这些入口及专属测试。现行 STML 预览继续共用正文样式、布局、滚动、吸顶标题和轮播，并通过既有投影读取迁移生成的引用提示。

把附件恢复的断言移到 STML 草稿预览，把旧直链撤权的断言移到实际附件读取服务。历史浏览器的 Unicode 集合正则仍在真实 Vite 构建中验证，缺少 `Intl.Segmenter` 的断言使用应用 polyfill 和现行 STML 诊断。 [草稿预览回归](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts) · [附件读取回归](../../../../server/services/content/attachment-access.service.test.ts) · [旧浏览器构建回归](../../../../scripts/verify/browser-regexp.test.ts)

## 2026-12-11 旧 STML 提示存量盘点

在生产只读事务中统计正式正文、云端草稿和公开投影缓存，离线解析备份中的正文与草稿。按 `projectCutoverAlert` 的实际条件匹配旧提示引用。这类引用有旧类名，缺少 `var` 和 `title`，首个非空白子节点是仅含加粗纯文本标题的段落。另统计带旧类名的引用和切换前 Markdown 中的 `> [!NOTE]` 等五类标记。 [冻结转换](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/prototypes/story-html/migration/legacy-dry-run.ts#L288)

| 范围 | 正文 | 云端草稿 | 公开投影缓存 | 旧提示命中 |
| --- | --- | --- | --- | --- |
| 当前生产库 | 9 | 11 | 9 | 0 |
| 生产发布目录的 8 份维护快照，含 #120 删列前备份 | 75 | 91 | 未查 | 0 |
| 本地 4 份切换前快照，含 11-30 开发库和 10-25 生产的两份快照 | 27 | 69（1 份含草稿表） | 未查 | 0 |
| 本地 12-04 切换后快照 | 4 | 69 | 未查 | 0 |

快照按各份记录累加。同库快照可以重复包含同一篇正文或草稿。盘点范围限于表中副本，盘点时未执行恢复演练。 [盘点时的兼容投影](https://github.com/tangenty42/stupig.tv/blob/cb7e7f5c78c72c24ba197f9ff3c2a7945d31004c/server/shared/content-html-view.ts#L163) · [#120 维护备份回执](https://github.com/tangenty42/stupig.tv/actions/runs/48727396886)

盘点后移除 `projectCutoverAlert`。正文投影直接读取引用的已解析属性和子节点。现行 `var`／`title` 提示由预览组件生成 `markdown-alert` 类并使用共用样式。公开缓存存储裁剪过的 STML 树，读取时才为当前视角生成投影，因此沿用现有缓存版本。冻结迁移与切换前库的恢复走匹配的发布版本。 [正文投影](../../../../server/shared/content-html-view.ts) · [现行预览](../../../../app/components/MyContent/Html/Preview.vue#L280) · [公开缓存](../../../../server/services/content/public-html-body.ts) · [历史升级入口](#生产切换与基线)

正文投影及档案服务的 47 项单测和 21 项预览组件测试通过。缓存回归验证访客读取会用正文重建过期快照，保留提示属性与首段，并在下一次读取时复用缓存。 [档案服务回归](../../../../server/services/content/story.service.test.ts#L157) · [现行提示组件回归](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts#L265)
