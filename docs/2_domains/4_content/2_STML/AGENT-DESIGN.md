# AGENT-DESIGN：档案 STML 的实现

- 本文档状态：DONE
- 覆盖范围：STML 解析与校验、正文投影与渲染、卡片与轮播、机密内容、编辑器与预览器
- 对应 LAW：[SID#2.4.2.LAW](LAW.md)；总则见 [SID#2.4.AGENT-DESIGN](../AGENT-DESIGN.md)；引用写法与改名跟随见 `3_references`

## 入口

应用通过 workspace 私有包 `@stupig/stml` 使用下表的解析与编辑功能。旧 Markdown 转换、播放器地址迁移及冻结产物的恢复入口见 [生产切换与基线](AGENT.md#生产切换与基线)。

| 位置 | 内容 |
| --- | --- |
| `packages/stml/src/` | `front-matter.ts` 解析 YAML。`core.ts` 用 Lezer 解析 HTML 片段并校验标签、属性和结构。`editor.ts` 提供 CodeMirror 语言与编辑操作，`editor-archive.ts` 汇集编辑器的格式检查 |
| `server/shared/content-story-html.ts` | 前后端共用的发布校验、摘要提取、引用定位与改写 |
| `server/shared/content-html-view.ts`、`server/services/content/public-html-body.ts` | 正文按阅读权限投影、解析资源、缓存可公开的正文树 |
| `app/components/MyContent/Html/` | `DraftPreview.vue` 投影草稿，`Preview.vue` 将正文树渲染为 Vue 节点。卡片、轮播和占位组件同目录维护 |
| `app/features/content/markdown/editor.ts`、`app/features/content/markdown/editor/` | 产品编辑器接线、诊断、补全数据、查找替换和视图状态 |
| `app/features/content/markdown/preview/` | 轮播交互、滚动位置采样、表格限宽和吸顶标题 |
| `app/components/MyContent/Markdown/Editor.vue`、`story-body.css` | 产品编辑器界面和 STML 正文共用样式 |

## 语法范围

STML 用文首 `---` 包住 YAML Front Matter，之后是 HTML 正文片段。摘要字段为 `title`、`labels`、`time`、`desc` 和 `cover`。`labels` 使用 YAML 序列，每项占一行，受支持的特殊标签以 `/` 开头。[摘要解析](../../../../packages/stml/src/front-matter.ts) · [特殊标签](../../../../packages/stml/src/labels.ts)

标题、强调、链接、图片、代码和换行均使用 HTML 或档案专用标签。正文里的裸网址和 Markdown 标记按文本显示。表格支持 `caption`、多个 `tbody`、`colspan` 和 `rowspan`。跨行和跨列的检查按实际行组及单元格占位计算。[正文解析](../../../../packages/stml/src/core.ts) · [表格跨度](../../../../packages/stml/src/table-spans.ts)

## HTML 白名单

原生标签和档案专用标签都在 `core.ts` 注册。每个标签分别声明是否需要成对书写、允许哪些属性和直属子元素。全局属性包括 `id`、`class`、`title`、`lang`、`dir`、`aria-label` 和 `aria-hidden`。不受支持的标签或属性报错。渲染器从解析后的正文树生成节点。[语法表](../../../../packages/stml/src/core.ts) · [正文渲染](../../../../app/components/MyContent/Html/Preview.vue)

嵌入视频使用受支持的 HTTPS 播放器地址。视频卡保留作者所写的查询参数和片段，按浏览器原生的懒加载处理。图注用 STML 正文语法，可含独立链接。播放器加载完成后淡入，加载遮罩淡出。[地址规则](../../../../packages/stml/src/urls.ts) · [视频卡片](../../../../app/components/MyContent/Html/MediaCard.vue) · [媒体框](../../../../app/components/MyContent/Story/ImageFrame.vue)

## 图片帧

列表封面、详情封面、正文档案卡片的封面及图片卡片共用 `ImageFrame.vue`，按各自布局使用尺寸元数据、低清层、加载遮罩和失败图标。媒体框监听缓存图片和原生加载事件，水合时保留已有图片节点。图框尺寸分别适应卡片宽度、详情封面限高和正文图片的裁剪规则。视频卡和大图预览复用加载遮罩，大图也采用同款失败图标。大图的失败由当前请求的原生错误事件决定。[媒体框](../../../../app/components/MyContent/Story/ImageFrame.vue) · [图片帧](../../../../app/features/content/image-frame.ts) · [加载状态](../../../../app/features/content/image-placeholders.ts)

正文图片和档案详情页的可预览封面悬停时，浅色主题亮度降至 90%，深色主题升至 125%。嵌入档案卡片的封面随整张卡片一起变亮或变暗。

## 卡片

`<file-card>` 用附件路径显示文件或文件夹卡片，可带图注。为兼容已有 STML，空内容的 `<link-card src="att://…">` 也可显示附件卡片，有内容时渲染为链接条。`<story-card>` 显示档案摘要，可带图注。`<image-card>` 在图片下显示作者写的图注。[正文投影](../../../../server/shared/content-html-view.ts) · [卡片渲染](../../../../app/components/MyContent/Html/Preview.vue)

`<iframe-card>` 与档案引用卡共用 `CardFrame` 的品牌标条。调用方传入名称、配色和图标插槽，`CardFrame` 负责排版。嵌入地址规则同时登记品牌名称、图标和配色。B 站旧版字标由 Nuxt Icon 内联，填充色跟随标条的 CSS `color`。两种主题下标条均为 `#fb7299`，名称和字标均为白色。视频卡的标条仅展示品牌信息，交互由播放器控件和图注链接各自处理。[地址与品牌规则](../../../../packages/stml/src/urls.ts) · [品牌标条](../../../../app/components/MyContent/Html/CardBrand.vue)

普通链接条在作者写的内容右侧显示跳转箭头。目标为 `content://档案标题` 的 `<link-card>` 也使用普通链接条，空内容时显示解析后的档案地址。空的外部链接用目标地址作标签。链接条嵌套时，每层的箭头打开该层的目标。

链接卡内容可以包含内层链接卡和机密内容。内容有独立控件时，外层链接的点击区避开这些控件，末尾图标标示外层目标。悬停时由指针所在的链接提供亮度反馈。内外层各有自己的键盘焦点。

草稿预览和正式版共用链接卡片样式。最外层链接卡片的字号为所在文字的 `0.875em`，内层链接卡片继承当前文字的字号。同行的链接标签按文字基线对齐。

档案正文和编辑预览中，失效的链接卡片保留链接文字和键盘焦点。渲染器移除跳转地址。单击、中键或按 Enter 时提示『链接无效~』。

文件夹卡片显示 `N 项`。`folder_item_count()` 汇合附件路径和显式文件夹路径，按第一层子路径去重。直属文件和子文件夹各算一项，空子文件夹也计入。

正文和编辑预览中的卡片、图片框与占位共用一套明暗纯色底。图注使用另一底色。可打开的链接和引用卡片由 `CardFrame` 绘制 4px 主题色实线底边。文件与文件夹卡片共用主体样式和末尾跳转图标。悬停时浅色主题变暗，深色主题变亮。卡片底色使用 `global.css` 的 `--content-card-surface`，中性、机密和删减版强调色使用 `--content-accent-*`，由附件行、机密确认和正文样式共用。文件夹卡片保留键盘交互。宿主能展开附件列表时触发 `folder-open`，否则提示预览中无法打开附件列表。

正文样式定义与页面同色的底色，供表格和吸顶标题使用。表格使用页面底色，表头与表身的配色关系在引用和机密框内也一致。表头用纯色底，在浅色主题下比机密附件底色更深，在深色主题下更浅。表格四周没有外框。内部的横线和竖线只在接近外沿的末端淡出，表头和表身的底色画至各自边缘。内部网格线在浅色主题下用较深的灰色，深色主题下用较浅的灰色。表头下沿为直角，表头与表身以底色区分。贯穿表头和表身的竖线在交界附近从表头线色渐变到表身线色。原生表题保持完整显示，淡出范围从网格边缘计算。机密内容框内的代码和卡片用页面底色区分层级，表格内恢复普通卡片底色。普通标题透出所在容器的背景。[正文样式](../../../../app/components/MyContent/Markdown/story-body.css)

成对的 `<carousel>…</carousel>` 创建轮播，可独立成块或放在段落里。独立轮播内的列表、表格、引用、代码块和内层轮播各自保留结构。放在段落内时，子内容遵循行内约束。经校验的 `id`、`class`、`title` 等属性加到轮播外框。整排超出宽度时横向滚动。源码中的空格或换行会在相邻轮播项目间产生 `0.5em` 的间隔，紧挨着写时连排。正文里的文字空格用 `word-spacing: 0.25em` 加宽，普通换行按 HTML 折叠规则处理，显式换行用 `<br>`。[项目分组](../../../../packages/stml/src/carousel-items.ts) · [轮播组件](../../../../app/components/MyContent/Html/Carousel.vue)

轮播里的普通、机密和删减版图片按完整卡片底边对齐，机密标条不另加竖向外边距。轮播直属链接卡和行内占位保留自身宽度。正文里的图片、视频和对应占位留上下间距。图片附件须指向图片文件，`<image-card src="att://文件夹" />` 显示『渲染失败：图片无效』，`<file-card src="att://文件夹" />` 显示文件夹卡片。

正文和预览栏共用滚动条样式。轨道透明，滑块沿用明暗主题的中性色，覆盖代码块、轮播和全屏预览栏。优先用 `scrollbar-color`，旧版 Chromium 和 Safari 用 `::-webkit-scrollbar` 系列样式。[共用样式](../../../../app/assets/css/global.css)

轮播右侧还有内容且尚未滚动时，右箭头旁的药丸按钮高 2.75rem，左内边距为 1rem，两行文字左对齐。第二行『可左右滚动』用 0.6875rem，颜色比第一行『右边还有！』更浅。首次滚动时文字淡出，按钮在 300 ms 内收成圆形箭头。系统要求减少动态效果时直接收起。

预览里的图片带（`preview/carousel.ts`、`carousel-motion.ts`）：翻页动画 300 ms ease，浏览器不支持平滑滚动时自己补动画，系统要求减少动态效果时不做动画；挂载时恢复各条的滚动位置，图片晚加载好时再试一次；卸载时清理监听。

### 旧文件夹图片引用盘点

旧工具扫描 Markdown 中的文件夹图片写法，并生成显式图片链接或文件夹卡片的替换建议。开发与生产复扫均为 0 后移除了自动展开。现行正式版及草稿使用 STML，盘点命令已退役。[复扫记录](AGENT.md#人类裁定)

复查切换前的 Markdown，按恢复约定使用与快照匹配的发布版本，在隔离副本上做只读盘点。`9ff6724` 保存了盘点命令、扫描模块和专属测试。[恢复约定](../../../1_workflows/4_maintain/AGENT-DESIGN.md#运维工具的交付范围) · [历史盘点命令](https://github.com/tangenty42/stupig.tv/blob/9ff67246c4a201957904f9b3c2a5af37bfa12709/scripts/content/legacy-folder-image-inventory.ts)

## 统一占位

无权查看和渲染失败共用一种占位，只有文字和图标不同：

| 类名 | 含义 |
| --- | --- |
| `content-placeholder-denied` / `-failed` | 无权查看（`lucide:ban`）/ 渲染失败（`lucide:triangle-alert`） |
| `content-placeholder-inline` / `-block` / `-media` | 行内位置 / 独立块位置 / 媒体位（图标和文字纵向居中） |
| `content-placeholder-private` | 正文机密内容的无权占位，行内和独占一行都用 `inline-block`，共用尺寸和留白。图标随字号缩放，沿用正文图文基线 |

| 情形 | 文字 |
| --- | --- |
| 无权查看正文里的机密内容 | 你无权查看此处的机密内容 |
| 机密附件无权 | 你无权查看此处的机密附件 |
| 附件路径无效 | 渲染失败：附件不存在 |
| 档案标题无效 | 渲染失败：档案不存在 |
| 图片地址无效 | 渲染失败：图片无效 |
| iframe 不合格 | 渲染失败：嵌入内容不可用 |

图片地址有效且请求失败时，共用图框隐藏 `<img>`，显示 `lucide:image-off` 图标（`image-unavailable`，读屏提示『图片加载失败』）。正文图片和档案引用卡封面有尺寸元数据时，失败态沿用加载时的宽高约束，图标覆盖在图框内，因此卡片和图注不会因失败移动。无尺寸元数据的图片请求失败时使用 16:9 回退框。见[图框样式](../../../../app/assets/css/global.css)和[正文样式](../../../../app/components/MyContent/Markdown/story-body.css)。

视频卡在地址无效时沿用图片失败占位的纵排样式，图标在上、文字在下，整体居中。占位与有效播放器共享 16:9 宽高比，图注紧贴框体下沿。有效地址在同一尺寸内显示加载遮罩。[视频卡片](../../../../app/components/MyContent/Html/MediaCard.vue)

预览和详情使用原生 `<table>` 和 `<pre>`。服务端渲染表格时先用满宽固定布局。浏览器测量后，自动布局能放下的表格恢复自然宽度，仍超宽的表格继续使用满宽固定布局，尺寸变化后重新试算。代码块保留预格式化文本的换行和去除结构缩进后的内容，长行在代码块内横向滚动。图片、播放器、卡片和嵌套标题受所在容器约束。轮播里的表格按内容宽度占位，代码块仍在内部滚动。[正文渲染](../../../../app/components/MyContent/Html/Preview.vue) · [正文样式](../../../../app/components/MyContent/Markdown/story-body.css) · [表格限宽](../../../../app/features/content/markdown/preview/table-widths.ts)

`Placeholder.vue` 根据原因和位置选择图标、文案与尺寸。轮播按源码节点分组，显示为占位的卡片仍保留原项目位置。失效链接卡保留文字，使用链接自身的失败提示。[占位组件](../../../../app/components/MyContent/Html/Placeholder.vue) · [占位文案](../../../../server/shared/content-placeholder.ts)

## 正文里的机密内容

`<good>` 可独立成块、置于行内或嵌套。有 `private_read` 的人看到带锁形标条的「机密内容」区域，子内容沿用 STML 排版。行内的 `<good>` 作为一个整体随段落折行。[机密内容组件](../../../../app/components/MyContent/Html/PrivateContent.vue)

块级机密框收掉首尾子块外侧的上下外边距，正文区的底部与左右统一留 8px，表格或卡片放在末尾时同样适用。

机密边界由 STML 解析树中的 `<good>` 元素确定。HTML 注释、属性值及以字符实体写出的字面标签不参与配对。服务端公开投影和编辑器『微服私访』将整个机密子树替换成占位。摘要、正文结构或标签属性有错误时，公开视角省略整份正文。标签配对和结构错误也会在编辑器和发布校验中报告。[正文投影](../../../../server/shared/content-html-view.ts) · [草稿预览](../../../../app/components/MyContent/Html/DraftPreview.vue)

服务端公开读取可复用按正文修订号和解析版本校验的公开正文树。缓存内容已去除机密子树，保留排版所需信息。附件及档案目标按当前阅读权限重新解析。缓存缺失或不匹配时重新解析源码，再按修订号尝试回填。[公开正文缓存](../../../../server/services/content/public-html-body.ts) · [详情读取](../../../../server/services/content/story.service.ts)

## 正文里的机密附件

附件卡片与图片共用顶部机密标条。文件名、文件类型图标和尺寸沿用普通卡片的样式，STML 通过顶部标条区分机密状态。

| 情形 | 顶部标条 |
| --- | --- |
| 显示机密原件 | 琥珀色锁形图标和「机密附件」，有无删减版都一样 |
| 显示删减版 | 蓝色打开的锁和「机密附件删减版」，直接引用和因无权读取原件而展示删减版都一样 |
| 有权读取机密文件夹 | 琥珀色「机密文件夹」，卡片主体保留文件夹图标和直属项目数 |
| 无权读取机密文件夹，或无权读取文件且没有删减版 | 统一占位 |

链接卡引用附件时，按查看者可读版本解析地址，底边颜色可反映机密或删减版状态。原件和删减版都不可读时显示无权占位。文件、图片和 `<good>` 的标条复用 `Brand.vue` 与机密图标规则。[标签组件](../../../../app/components/MyContent/Html/Brand.vue) · [链接卡](../../../../app/components/MyContent/Html/LinkCard.vue)

正文的机密文件夹引用按有效路径判断机密状态，以当前阅读权限决定是否显示卡片。公开预览按无机密权限渲染，机密目录的名称、直属项目数和跳转入口一并换成「你无权查看此处的机密附件」。附件列表的目录展示遵循 [SID#2.4.6.LAW](../6_access/LAW.md)。

## 编辑器与预览器

- 左写右看，按源码范围和预览实际排版双向同步滚动。
- 手动进入和退出全屏编辑时，普通页面与全屏分栏用浏览器视图过渡交叉淡化。旧浏览器先淡出再淡入。重新进入草稿或刷新后恢复全屏时，全屏分栏用 300 毫秒淡入。系统要求减少动画时直接切换。两种布局由同一个编辑器实例切换（`Editor.vue`）。
- 预览里的标题按层级吸顶，遇到同级或更高级的标题就被推走（`preview/sticky-headings.ts`）。
- 预览有两个视角。「天子上朝」显示编辑者可读的全文。「微服私访」根据公开阅读权限显示同一份草稿。[草稿预览](../../../../app/components/MyContent/Html/DraftPreview.vue)
- 诊断合并共享解析器、发布规则和编辑器的排版检查。CodeMirror 用编号、来源和源码范围显示结果。发布时同步检查当前快照，有编号的错误提示使用『编号：说明』。服务端再检查发布规则。[产品诊断](../../../../app/features/content/markdown/editor/diagnostics.ts) · [编辑器解析](../../../../packages/stml/src/editor-archive.ts)
- 行内间距检查通过 `Intl.Segmenter` 定位 emoji 字素。浏览器构建通过 Babel 转换 `/v` 正则。[间距实现](../../../../packages/stml/src/card-spacing.ts) · [构建转换](../../../../config/browser-transforms.ts)
- 支持查找替换、标签及其属性的补全和卡片资源补全。摘要标签建议只在 YAML Front Matter 的 `labels` 列表项中出现。
- 草稿预览和详情共用 `Html/Preview.vue`。Vue 根据正文树生成节点，媒体加载状态由对应组件维护。[正文渲染](../../../../app/components/MyContent/Html/Preview.vue)
- 草稿预览逐项比较档案、附件和文件夹列表。等值列表沿用旧引用，跳过正文投影。列表变化时重新投影正文，若结果相同则沿用旧预览，避免重测表格和吸顶标题。源码变更仍会按当前文本计算滚动锚点。[草稿预览](../../../../app/components/MyContent/Html/DraftPreview.vue)
- 档案详情收到新的服务端投影时，沿用等值的正文节点。摘要单独更新，等值正文不重测表格和吸顶标题。[详情正文](../../../../app/components/MyContent/Html/Preview.vue)
- 档案与附件来源各自维护加载状态。请求失败且尚无快照时，补全旁显示『档案来源暂不可用』或『附件来源暂不可用』。已有快照的刷新失败显示『档案列表更新失败』或『附件列表更新失败』，成功的空列表也算已有快照。提示不可选中，旧建议和其他来源的建议仍可选择。下次成功后消除提示，加载中或成功但没有匹配时不显示失败提示。
- 在有补全建议的位置，可按 Alt+/ 重新打开补全。
- 正文标签名使用蓝色系高亮，浅色主题用 `#2563eb`，深色主题用 `#93c5fd`。YAML 字段名、边界和列表标记单独着色。YAML 字符串与 HTML 带引号的属性值同色，数字、布尔值和空值按 YAML 1.2 解析结果着色。[编辑器配色](../../../../app/features/content/markdown/editor/themes.ts) · [摘要高亮](../../../../packages/stml/src/yaml-highlights.ts)

### 草稿的同步滚动

草稿预览将源码范围标记在渲染节点两侧。测量时按浏览器当前的外部 `display` 合并相邻的行内内容，以整段最上沿和最下沿作为起止锚点。源码分行与预览自动折行都由段内插值处理。实际上独立成块的内容单独测量，标题临时解除吸顶后取自然位置。两侧以同一组单调递增的锚点做双向插值。源码范围标记只在草稿编辑预览里生成。[排版测量](../../../../app/features/content/markdown/preview/flow-scroll-anchors.ts) · [滚动映射](../../../../app/features/content/markdown/scroll-sync.ts)

独立表格以外框上下沿对应源码首尾，表题、行组和合并单元格共用同一段插值。代码块、媒体和轮播也以整体排版测量。紧接下一块的源码行如果同时承担两个可见边界，上一块的结束锚点移到其最后一行中点，留出两块之间的距离。普通纵向容器保留可见子块的位置，折叠的 `<details>` 以外框测量，状态切换时重新对齐。尾部滚动空间按最后一段可见排版的下沿计算，也覆盖裸文字和高度不同的同行元素。

开启全屏分栏、恢复全屏位置，或任一侧尺寸及预览内容变化时，按当前源码视口重新对齐预览。全屏恢复以保存的编辑器位置为准，预览的纵向位置用当前排版重新映射。浏览器因重排调整预览滚动时，锚点位置的变化用于识别这次调整，继续以源码视口为准。[滚动回归](../../../../app/features/content/markdown/scroll-sync.test.ts)

### 发布校验

每条 lint 规则拥有固定的 `E` 或 `W` 编号。在 Front Matter 行内写 `# suppress: W03`，或在正文行内写 `<!-- suppress: W28 -->`，可隐藏起始位置与 `suppress:` 同源码行的指定 warning，并跳过对应的保存自动修复。块标量封面在地址上显示引用警告，在 `cover: >-` 或 `cover: |-` 所在行写 YAML 注释来抑制。多行 HTML 注释中的所有编号归到 `suppress:` 所在的一行。同一行可以写多条指令。字面内容和属性值里的文字不被识别为指令。注释中的 `E` 编号无效，错误始终显示并阻止发布。[编号表](../../../../packages/stml/src/lint-codes.ts)

`desc` 读取 YAML 字符串，保留其中的尖括号、字符实体写法和 Markdown 记号。摘要按原文字面显示。说明长度以 UTF-8 字节为单位检查。[摘要解析](../../../../packages/stml/src/core.ts)

正文和封面的外部地址使用 `https://`。原生链接和链接卡都可以写页内锚点，例如 `<a href="#规则">规则</a>` 和 `<link-card src="#规则">规则</link-card>` 都会在本页定位到 `id="规则"`。完整网址和内部引用也可带 `#片段`。不支持的地址形式或对当前档案的自我引用会阻止发布。远端资源的实际加载由预览或详情页的浏览器处理。[地址规则](../../../../packages/stml/src/urls.ts)

编辑器根据档案和附件目录检查站内引用。目标缺失分别报 `W11`（档案）和 `W12`（附件）。图片卡或封面指向文件夹或非图片文件时报 `W43`。带内容的链接卡指向文件夹时报 `W44`，可以改用附件卡片。还没有目录快照时，暂缓对应的检查。刷新失败时沿用最近一次目录。警告定位到引用地址，允许带占位发布。块标量封面经引用跟随改写时保留块标量记号、缩进和头部注释。[发布校验](../../../../server/shared/content-story-html.ts) · [编辑器诊断接线](../../../../app/features/content/markdown/editor.ts)

列表项和表格结构标签必须放在对应的直属父标签内。例如嵌套列表用 `<li><ul><li>…</li></ul></li>`，定义项直接放在 `<dl>` 内。表格支持直接写 `<tr>`，预览和详情会用 `<tbody>` 包住相邻的行。表格结构标签之间只允许 HTML 的 ASCII 空白，单元格和表题里可以照常写 `&nbsp;` 和全角空格。直属文字违规时，`E36` 从实际违规字符或字符实体开始定位。[结构校验](../../../../packages/stml/src/core.ts)

若解析器因不允许的嵌套提前结束元素，并能从源码确认正常书写的开闭标签，校验在触发提前结束的标签上报 `E35`。段落、列表项、定义列表、表格和注音都沿用此规则。多余的闭标签在原位置提示 `E26`，空元素的闭标签会说明应删除。由同一处结构问题引起的后续配对报错会合并到根因。结构错误仍阻止发布。[标签配对诊断](../../../../packages/stml/src/tag-recovery.ts) · [结构校验](../../../../packages/stml/src/core.ts)

媒体来源 `<source>` 必须直接放在 `<audio>` 或 `<video>` 内。需要遮盖时，用 `<good>` 包住整个播放器，使浏览器能在有权阅读时选取音源或视频源，访客则看到遮盖提示。[结构校验](../../../../packages/stml/src/core.ts)

正文只在卡片的 `src` 中解析档案协议。`att://` 可用于附件卡、图片卡和链接卡，`content://` 可用于档案卡和链接卡。摘要的 `cover` 也可引用 `att://` 图片。在原生元素的 `href`、`src` 或 `poster` 里写档案协议时，编辑器会列出该属性允许的地址形式，渲染时省略该地址。站内固定附件地址按查看权限选择原件、删减版或无权占位。[地址投影](../../../../server/shared/content-html-view.ts)

`<iframe>` 和 `<iframe-card>` 的 `src` 共用嵌入地址规则。当前只接受字面前缀 `https://player.bilibili.com/player.html`，其后可以为空，或接 `?` 查询参数或 `#` 片段。嵌入地址诊断 `E43` 和 `W09` 归到 `reference`，统一提示填写受支持的嵌入地址。[地址规则](../../../../packages/stml/src/urls.ts) · [编号表](../../../../packages/stml/src/lint-codes.ts)

正文的 `<a>` 渲染为原生锚点，有地址时显示带下划线的文字。悬停或通过键盘聚焦时，下划线从 1px 加粗到 2px，链接文字在浅色主题下变深、深色主题下变亮。颜色和线宽过渡为 200ms，系统开启减少动态效果时直接切换。浏览器按作者写的 `href`、`target` 和 `download` 处理跳转和下载。书签使用 `<a id="…">`。外层锚点在包含独立链接的子元素前结束，内外目标均可操作。需要内外两层各有卡片和跳转箭头时，两层都使用 `<link-card>`。[原生锚点](../../../../packages/stml/src/native-anchor.ts) · [正文渲染](../../../../app/components/MyContent/Html/Preview.vue)

提示框直接在 `<blockquote>` 上写 `var="info"`、`var="warning"`、`var="error"` 或 `var="tip"`。可用 `title="…"` 自定义纯文字标题，省略时使用该类型的默认标题。`tip` 的默认标题为英文「TIP」。标题与图标沿用全站的行内基线，标题换行时图标留在首行。只有 `title` 的引用用普通引用样式显示标题。正文第一个段落照常显示。编辑器插入的 `<blockquote>` 默认省略这两个属性。[正文渲染](../../../../app/components/MyContent/Html/Preview.vue) · [共享校验](../../../../packages/stml/src/core.ts)

普通引用和提示框共用圆角，只绘制 4px 左边框。提示框按类型设置左边框颜色和纯色背景。[正文样式](../../../../app/components/MyContent/Markdown/story-body.css)

冻结的 Markdown 切换迁移生成的提示框在正文投影时转为以上属性形式，保存的正文源码保留原样。[正文投影](../../../../server/shared/content-html-view.ts)

正式版详情重新解析时跳过 YAML 和正文的排版检查，继续校验结构、标签属性和地址。代码块仍扣除结构缩进，机密内容按阅读权限投影。编辑器会显示排版警告并在发布前尝试修复。[详情读取](../../../../server/services/content/story.service.ts)

### 发布格式化

发布时源码统一使用 LF。编辑器按 LF 试算自动修复，服务端在引用历史改写后以 LF 文本生成正式正文和公开投影。[编辑器发布入口](../../../../app/features/content/markdown/editor.ts) · [档案发布](../../../../server/services/content/story.service.ts)

保存格式化保持已抑制的格式警告与其指令同行。YAML 标签列表须统一缩进，如果其中一项抑制了 `W03`，保存时保留整个列表的缩进。

摘要内不留排版空行。有正文时，结束分隔符 `---` 与正文第一行之间恰好留一个空行。不符合时编辑器提示 `W45`，发布前整理。YAML 多行值里的字面空行按原样保存。[编辑器排版检查](../../../../packages/stml/src/editor-archive.ts)

正文里连续的排版空行提示 warning，发布前收成一行。代码、注释和属性值里的字面空行按原样保存。[原文格式检查](../../../../packages/stml/src/source-format.ts)

文件末尾留一个可见空行。最后一行内容后加一个换行符，仅含摘要时从结束分隔符算起。缺少时 `W46` 标在最后一行内容的末尾，发布前补齐。多余时 `W17` 标在文末空白处，发布前只保留第一个换行符。[编辑器排版检查](../../../../packages/stml/src/editor-archive.ts)

块边界或段末与 HTML 注释相邻的连续空白提示 `W29`，可收成一格并保留注释所在行。YAML 行内注释前的连续空白也收成一格，按 YAML 词法区分真注释与字符串中的 `#`。独立注释行的缩进依现有缩进规则处理。[HTML 间距](../../../../packages/stml/src/prose-spacing.ts) · [YAML 间距](../../../../packages/stml/src/front-matter.ts)

缩进以只包含开标签的源码行为单位。`<pre><code>` 同行打开时，代码只增加两格。`<pre>` 和 `<code>` 分行打开时，逐行增加一级。同行跟着正文或闭标签的开标签不增加层级。编辑器自动缩进、格式检查和代码预览使用同一套层级计算。预览扣除排版缩进后保留真实代码的剩余空白。[源码缩进](../../../../packages/stml/src/source-indent.ts)

标签排版按首尾有效内容所在的源码行判断。单行内容与开闭标签同行，多行内容上下各有只放标签的行。只有一个包裹子节点时，可以把多对首尾标签成组排放，例如 `<pre><code>` 与 `</code></pre>`。`W22` 标出需要分行的边界，`W23` 标出需要合行的边界，`W21` 标在对应的 `<pre>` 上。发布前会试算 warning 的修复。单行代码块可去掉解析器已确认的结构换行和基础缩进。首尾贴合不对称或缩进异常的纯文本代码块会补齐结构排版，保留原来进入预览的缩进、行尾空格和空行。行内换行调整须保留可见词间距。可能改变机密占位或有意义的外围空白时保留提示。[标签排版](../../../../packages/stml/src/tag-layout.ts)

非空的 `<ul>`、`<ol>`、`<dl>`、`<table>`、`<thead>`、`<tbody>`、`<tfoot>` 以及含 `<col>` 的 `<colgroup>`，开闭标签各自与直属项分行。表格允许直属 `<tr>`。用 `span` 声明列数的空 `<colgroup>` 可以紧凑书写。

`<tr>` 只有一个 `<td>` 或 `<th>`，且该单元格的有效内容为单行时，行标签与单元格同行。`colspan` 合并的是列位置，仍按实际写出的单元格个数判断。多个单元格或单格有效内容跨行时，`<tr>` 的开闭标签各自与直属单元格分行。`<td>`、`<th>`、`<caption>`、`<dt>`、`<dd>` 和 `<li>` 的内容沿用通用排版规则。相邻项的间距继续由 `W31` 检查，发布自动修复须与原预览等价。

独立轮播有两个及以上渲染项目时，开闭标签各自独占一行。相邻直属项目已有源码空白的，用一次换行隔开，换行后的项目按轮播内容层级缩进。贴边连写以及含注释或空白实体的间隔保留原样。项目按预览分组计算，同组的文字和行内节点共用一个项目。独立单项目轮播和段落内轮播保留作者写法。排版问题报 `W47`，同一间隔的连续空行或连续空白不重复提示。发布时按轮播整体试算，预览会变化时保留这一组提示。[项目分组](../../../../packages/stml/src/carousel-items.ts)

表格单元格可用 `text-left`、`text-center`、`text-right` 对齐，默认左对齐从表格继承。源码排版检查和自动修复按 STML 结构和内容执行，逐字保留 `class` 属性的值。单行 `<code>` 的外层标签可以合行，标签内部的字面空白保留。[格式化](../../../../packages/stml/src/format-fixes.ts)

正文根层和普通正文容器的直属文字、行内内容应组成显式 `<p>`。只含行内内容的卡片和 `<good>` 独占源码一行时也遵循此规则。包含段落、列表等块级内容的卡片或 `<good>` 可以独立，独立的 `<carousel>` 同样可以。编辑器对裸段落提示 warning，发布前按真实空行和同级块分段，优先给能安全处理的段落补标签，再整理空白。仅含空行内标签的段落也会补 `<p>`。标题、图注、卡片内容、轮播直属项和紧凑列表项或表格单元格可以保留直属文字和行内节点。给仅含行内轮播的内容包段可能改变放置方式，编辑器保留提示。发布格式化可一步撤销。[裸段落诊断](../../../../packages/stml/src/paragraph-lint.ts) · [发布格式化](../../../../packages/stml/src/format-fixes.ts)

保存时把自闭合标签的 `/>` 前统一成一个空格。块级元素之间补空行。相邻的列表项和同一行的表格单元格只需一次换行。独立轮播的项目间距按 `W47` 检查。块后间距跨过多行注释时，`W31` 标在实际需要补换行的位置。包裹下方段落后，原来写在前一块闭标签同行的 `W31` 抑制继续作用于这处间距。块间修复先比较排版，可能改变轮播间距或行内卡片位置时保留警告。整批块间修复未通过时，在原有容器结构内逐处试算间隙，再把筛选后的改动送入整篇校验。其余标签排版可按顶层元素拆开试算，合并后仍须通过整篇校验。保存的格式改动可一起撤销。[保存格式化](../../../../packages/stml/src/format-fixes.ts)

正文投影与格式试算共用块级后代、行内约束、独占源码行和轮播项目的判断。试算覆盖完整内容和机密占位、附件不可访问时的排版，保留已有的正文分隔、轮播间距和读屏文字。`W21` 至 `W23`、`W31` 和 `W47` 的发布自动修复须通过这项排版比较。`W27` 可按行内规则补词间空格，`W30` 只添加段落包裹并保留其中的内容。[共享块级排版](../../../../packages/stml/src/archive-layout.ts) · [格式试算](../../../../packages/stml/src/format-layout.ts)

受支持的行内元素与行内卡片共用同一套外侧间距检查。旁边是正文时留空白。全角标点与完整 emoji 采用同一条规则，允许直接相邻，多加一格空格或 Tab 也会警告。粗体、斜体等格式元素按首尾可见文本判断，卡片按自身外侧判断。`W27` 跳过轮播实际渲染项目之间的边界，每个项目内部继续按行内规则检查。已有的项目分隔、会影响 emoji 字素组合的分隔仍保留。相邻元素共用一条警告。`<span>` 自身不要求空白，包住的行内元素仍按其边界检查。`<sub>` 和 `<sup>` 可以贴着文字、代码等基底，内部相邻元素仍按各自规则检查。多余空白照常检查。`<br>` 本身分隔行，`<wbr>` 和 `<source>` 本身不要求间距。`<ruby>` 检查整组注音的外侧，`<rt>` 和 `<rp>` 保留与正文的紧贴关系。保存时可补齐缺失空格，代码内部仍按字面保留。[行内间距](../../../../packages/stml/src/inline-spacing.ts)

### 补全

在 HTML 或 YAML 注释中开始输入 `suppress:`，可补全指令所在源码行尚未抑制的 warning。正在输入指令名时，选中编号会一并补齐指令名。粘贴指令、退格修改编号，或按 Alt+/ 也可打开菜单。菜单显示编号及规则说明，同编号只列一次。[补全回归](../../../../app/features/content/markdown/editor/html-completion.test.ts)

Enter 按换行后的源码选择新标签的位置。连续三个空行时填中间一行。连续两个空行且下一行没有同级内容时填下方一行。文件末尾和父级闭标签都算同级内容的结束。段落、列表、引用和表格按所在容器生成允许的标签，已有段落、列表项或单元格的拆分仍走各自的编辑操作。[Enter 处理](../../../../packages/stml/src/editor.ts)

正文输入 `@` 可插入卡片，选中档案时插入空的 `<story-card>`。卡片插入或 `src` 补全后，光标在地址末尾、结束引号前。附件菜单只列当前目录的直属文件和子目录，选项显示单个名称。选择子目录会写入以 `/` 结尾的完整地址，并打开下一层建议。`<story-card>` 的 `src` 只补全档案，已有 `<link-card>` 补全地址时保留标签及内容。

`file-card` 和 `story-card` 的 caption 分别显示在文件详情和档案摘要下方，caption 内的链接可独立操作。`file-card`、`story-card`、`image-card`、`link-card` 和 `iframe-card` 都支持成对和自闭合写法。自动插入使用成对写法，发布前格式化把空内容缩成自闭合。只有空白的内容也可收合，注释和字符实体计入内容。`Ctrl+Shift+Enter` 切换光标或选区所在的最内层空卡片，展开后光标进入 caption。

文件、文件夹、档案、图片和视频卡共用卡壳，按顺序渲染标条、主体和图注。文件、文件夹和档案带图注时，主体链接与图注为同级元素。调用方通过 `bottom-border` 指定是否显示底边，`CardFrame` 统一取色。普通卡片默认使用 `slate.700`／`slate.300`，档案卡沿用站点 `primary`，视频卡通过 `brand.color` 沿用提供方品牌色。机密附件使用琥珀色，删减版使用天蓝色，底边取对应机密标条的文字色。文件拒绝访问时只显示占位，图片拒绝访问时仍可显示公开图注。[共用卡壳](../../../../app/components/MyContent/Html/CardFrame.ts)

`story-card` 的 `src` 使用 `content://档案标题`。档案改名时更新 `src`，作者填写的图注独立保留。使用 `content://` 的 `link-card` 按普通链接卡渲染，没有链接文字时显示解析后的跳转地址。[档案卡片](../../../../app/components/MyContent/Html/LinkCard.vue) · [引用改写](../../../../server/shared/content-story-html.ts)

含块级内容的图注四边各留 10px，收掉首尾子块贴外侧的外边距。行内图注上下各留 6px，左右各留 10px。[正文样式](../../../../app/components/MyContent/Markdown/story-body.css)

图片和视频卡可用图注生成备用文字。作者填写的 `alt` 或 `title` 优先。提取时用空格分隔段落、列表项等块级内容及 `<br>`，保留行内文字原有的分隔关系。预览和保存校验共用这套规则，公开视图只提取公开内容。[备用文字](../../../../packages/stml/src/format-layout.ts)

在文件卡片或图片卡片的 `src` 补全中，实际附件类型决定使用 `file-card` 还是 `image-card`。成对标签的两侧同步替换，caption 和其他属性一并保留。目录使用 `file-card`。

开标签和闭标签的名称选项都显示代码图标。全文结构有效时，接受任一侧的名称补全会一起改名，并可一步撤销。位置在标签名中间时，菜单按光标前的字符筛选，接受后替换整个标签名。[菜单来源](../../../../app/features/content/markdown/editor/completions.ts) · [编辑器事务](../../../../packages/stml/src/editor.ts)

HTML 属性名和 YAML 字段名的补全选项共用滑块图标。

在 `<blockquote>` 的 `var` 引号内可补全 `info`、`warning`、`error` 和 `tip`。选中 `var` 属性名时会自动打开值补全。选中一个值会替换引号内的完整值。

## 验收标准

[本轮验收及实际验证范围](AGENT.md#本轮验收)记录在人类裁定旁。

| 条目 | 测试 |
| --- | --- |
| YAML 摘要、标签与属性、地址、发布规则 | [解析器测试](../../../../packages/stml/src/core.test.ts) · [发布校验测试](../../../../server/shared/content-story-html.test.ts) |
| 行内间距、裸段落与发布格式化 | [间距测试](../../../../packages/stml/src/card-spacing.test.ts) · [段落测试](../../../../packages/stml/src/paragraph-lint.test.ts) · [格式化测试](../../../../packages/stml/src/format-fixes.test.ts) |
| 标签、属性及资源补全、编辑器状态 | [补全测试](../../../../app/features/content/markdown/editor/html-completion.test.ts) · [编辑命令测试](../../../../packages/stml/src/editor.test.ts) · [视图状态测试](../../../../app/features/content/markdown/editor/view-state.test.ts) |
| 机密投影、附件显示范围、缓存回填 | [正文投影测试](../../../../server/shared/content-html-view.test.ts) · [详情服务测试](../../../../server/services/content/story.service.test.ts) |
| 卡片、媒体、轮播混排和资源失败占位 | [正文组件测试](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts) · [媒体组件测试](../../../../app/components/MyContent/Html/MediaCard.nuxt.test.ts) · [轮播交互测试](../../../../app/features/content/markdown/preview/carousel.test.ts) |
| 生产样式和首次渲染的水合 | [生产样式测试](../../../../tests/e2e/css-production-html-parity.spec.ts) · [详情水合测试](../../../../tests/e2e/content-html-hydration.spec.ts) |
