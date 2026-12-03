# 档案 Markdown 原型

这是一个独立的浏览器原型，使用本地样例演示档案 Markdown 的解析、编辑和渲染。

## 运行

在已安装本仓库依赖的环境下，从仓库根目录执行以下命令。

```sh
node prototypes/story-markdown/build.mjs
node --test "prototypes/story-markdown/src/*.test.ts"
pnpm exec tsc -p prototypes/story-markdown/tsconfig.json
```

构建输出为 `dist/index.html`，其中已包含 JavaScript 和 CSS。单独复制这个文件即可打开演示。

如果将整个原型目录复制到仓库之外，请在该目录中使用 Node.js 24 或更新版本运行以下命令。

```sh
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

## 代码入口

| 文件 | 职责 |
| --- | --- |
| `src/syntax.ts` | 基于 Lezer 的语法配置，集中定义可启用的语法模块 |
| `src/core.ts` | 将语法树转为可渲染节点、直接引用及其原文范围，提供独立解析入口 |
| `src/editor.ts` | CodeMirror 高亮集成、语法诊断和补全 |
| `src/private.ts` | Node 可用的机密正文脱敏入口 |
| `src/vue.tsx` | 默认 Vue 渲染及按节点覆盖的 TSX 渲染接口 |
| `src/demo.tsx` | 双栏演示与本地示例数据 |
| `src/demo-completion.ts` | 演示业务提供的候选、图标、分组和标记 |
| `src/preview-scroll.ts`、`src/sticky-headings.ts` | 预览双向滚动与标题分层悬挂 |

`createMarkdown({ modules })` 配置要启用的内置模块。也可以通过 `createMarkdown({ extensions: [{ syntax, nodes }] })` 添加 Lezer 规则及对应的节点转换函数，为新节点定义高亮和渲染。CodeMirror 的增量语法树同时供源码高亮、预览、直接引用和语法诊断使用。浏览器外也能调用 `createMarkdown().parse(source)` 得到相同结构。

`createMarkdownEditor` 接受诊断规则和 `completion` 配置。引用诊断通过 `knownDestinations` 获取已知目标。补全配置包含以下入口。

- `sources` 接收 CodeMirror 补全请求和 Markdown 光标上下文。地址上下文提供链接或图片类型、完整地址范围、光标前缀以及缺少的闭合符号。业务来源决定候选、分组、筛选和插入内容，也可以直接提供原生 CodeMirror 来源。
- `shouldResume` 同步判断删除、粘贴和点击后的光标位置是否适合重新打开菜单。实际候选查询由 CodeMirror 调度。
- `menu` 传入 CodeMirror 的 `icons`、`optionClass`、`tooltipClass`、`addToOptions` 和 `compareCompletions`。演示通过这些接口加入业务图标和标记，菜单样式写在 `src/demo.css`。

`MarkdownView` 接受资源地址解析器和按节点类型提供的 TSX 渲染函数。渲染函数可以读取节点和原文范围，调用默认渲染、重用子节点或替换整个节点。

- 滚动同步使用 `MarkdownView` 的 `sourceAnchors` 源码锚点，将 CodeMirror 和预览的滚动位置按块对应。宿主通过 `./editor` 的 `attachMarkdownScrollSync(view, pane)` 连接两个滚动容器。
- 标题悬挂启用 `stickyHeadings`，该选项也会输出源码锚点。宿主导入 `./sticky-headings.css`，通过 `./vue` 的 `attachMarkdownStickyHeadings(pane)` 计算各级标题的停靠位置。两个挂载函数都返回清理回调。
- `onOpenLink` 接收链接、解析出的地址和原生事件。业务决定附件下载、档案跳转和失效提示。图片激活通过 `onOpenImage` 交给宿主，自定义 TSX 可调用 `renderMedia()` 复用可点击的图片和键盘操作。

## 服务端公开正文

```ts
import { redactPrivateMarkdown } from 'story-markdown-prototype/private'

const publicBody = redactPrivateMarkdown(markdown)
```

公开读取使用 `publicBody.markdown`。确认的机密块会连标签和原文一起替换成空的 `<good></good>`，公开预览把它显示为占位。若返回 `ok: false`，`markdown` 只含整篇占位，`code` 为 `invalid-private-boundary`。写入或发布前可用 `ok` 拒绝边界无法确认的正文。

`<good>` 和普通 HTML 标签共用配对逻辑。语法树完成后，公开预览和 Node 入口都按确认的原文区间遮盖。HTML `<code>` 中的真实子标签仍参与配对。Markdown 反引号代码、围栏、注释、属性值和纯文本 HTML 元素里的字面标签保留原样。

接口按原型的默认语法解析，适用于确认边界的行内与段内机密内容。跨多个 Markdown 块的 `<good>`、交错或畸形标签，以及无法确认语法范围的 HTML 容器，都会得到整篇占位和错误码。正式读写接口的接入和附件权限由宿主管理。

## 演示内容

- 样例中的 `的**『团队协作』模式**` 可以直接加粗。语法模块也覆盖普通 Markdown 格式、表格、受支持的 HTML 标签、链接空标题和嵌套标题、提示框、`<good>` 和 `<carousel>`。链接和图片语法写在同一源码行，图片图注可以包含 HTML 列表和 Markdown 链接。
- 输入链接或图片地址时会自动出现候选。也可以按 `Alt + /` 或点击「补全」在光标处打开菜单。选中地址候选会替换整个地址，保留图注、链接标题和括号。源码也支持用 `@` 插入附件或档案，补全 `<good>` 和 `<carousel>` 成对标签。
- 点击一条诊断或直接引用可跳到源位置。内置诊断演示缺失目标、嵌入写法及已解析强调节点的相邻文字间距。
- `./editor` 的 `containerHighlighting` 为 `<good>` 和 `<carousel>` 的开闭标签添加琥珀色和紫色底。
- 编辑区和预览区双向滚动。滚动预览时，标题按层级悬挂，遇到同级或更高层标题会切换。
- 样例规则附件点击后下载，比赛档案跳到本地样例的「比赛记录」，失效链接显示提示。点击图面打开大图，支持左右键换图和 Esc 关闭，图注链接保留自己的点击行为。
- 「自定义 TSX」切换示例渲染方案。「显示机密样例」切换预览里的占位和内容。遇到未确认的 `<good>` 边界，编辑器报错，公开预览遮盖整份内容。编辑器保留供作者编辑的原文。

引用式链接关闭。当前版本没有 Front Matter 解析，`<good>` 和 `<carousel>` 围住多个 Markdown 块的写法尚未实现，命名字符实体只覆盖一部分。完整档案语法兼容、间距规则细节和长文档性能仍待验证。资源目标使用本地样例，附件索引、改名和删除影响尚待接入。
