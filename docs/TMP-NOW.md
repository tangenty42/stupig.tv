# TMP：近期需求清单

- 本文档状态：PENDING
- 覆盖范围：2026-11-21 提出的编辑与附件、Markdown、公共界面、运维和工程维护需求
- 交接说明（2026-11-23）：带 `[x]` 的条目保留为完成记录，不要重复实现；近期展示和复用整理已同步到 `TMP-UI-AUDIT.md` 及对应领域 `AGENT.md`。接手时优先看本文未勾选项，以及审查清单第 10 节仍为 `☐`、`待处理`、`待裁定` 或 `待运行复核` 的项目。
- 正文与编辑器现行约定见 [档案 STML](2_domains/4_content/2_STML/LAW.md#档案-stml) 和[实现说明](2_domains/4_content/2_STML/AGENT-DESIGN.md)。旧 Markdown 示例按当时的需求和验收记录保留。
- 验证约束：当前优先使用最小单元／组件测试、ESLint 和 `git diff --check`；除非明确安排，不运行成批 E2E。需要真实浏览器或人类裁定的项目须单独标明，不能把静态检查通过当作完成。

标有『待定』的细节在做到对应项时再确认

## 交接索引

- **近期已完成且不要重复做**：内容语义色 token、Markdown 图片帧片段复用、评分图片 URL／普通标签 helper、文件夹卡片的统一主体与跳转图标、预览中无附件列表时的 toast、深色主题 hover 变亮、carousel 无权占位不收缩、附件“+”菜单与文件夹右键菜单共享定义、已发布档案／草稿／附件列表的加载与重试（[UI-B04／B05](TMP-UI-AUDIT.md#10-实现问题复用一致性与旧逻辑)）。其他完成项的详情和验证记录见[档案](2_domains/4_content/0_stories/AGENT.md)、[STML](2_domains/4_content/2_STML/AGENT.md)和[附件](2_domains/4_content/4_attachments/AGENT.md)。
- **这一批已核对**：UI-D05／D06／L12／B12／I10 已处理，UI-B10 按既有裁定保留『TODO』标题。剩余实现问题见[审查清单第 10 节](TMP-UI-AUDIT.md#10-实现问题复用一致性与旧逻辑)。
- **首批 UI 裁定已记录**：补全、发布检查、预览文件夹、批量附件结果、图片编辑关窗时点和草稿离开提醒，见[审查清单第 10 节](TMP-UI-AUDIT.md#10-实现问题复用一致性与旧逻辑)。
- **实施批次 1 已验收**：UI-I02／I04／I05／I06／L07／B11、六个弹窗的底部『取消』、待处理行替换前缀及大图 LQIP 占位。见[审查清单第 10 节](TMP-UI-AUDIT.md#10-实现问题复用一致性与旧逻辑)和各页面条目。
- **实施批次 2 已验收**：可选事件日期、Markdown 文件夹卡片直属计数和补全来源状态（UI-I07）均通过。[验收记录](TMP-UI-AUDIT.md#批次-2-验证)
- **实施批次 3／4 已验收**：发布前检查（UI-L03）和草稿离开保护（UI-B14）。[发布与离开验收记录](TMP-UI-AUDIT.md#批次-3-和-4-验证)
- **实施批次 5 已接入**：人工走查第 6 项已通过单文件设密和目录连带设密。取消机密和删减版关系等分支见[附件状态变更确认验收](TMP-UI-AUDIT.md#批次-5-验证)。
- **实施批次 6 已完成生产复扫**：旧目录图片引用已清零。原 28 组多项轮播中，27 组已显式包裹并按两格缩进重新发布。人类确认档案 #9 第 34–35 行的两张建模卡片保留普通排版，生产轮播迁移完成。[目录图片盘点命令](2_domains/4_content/2_STML/AGENT-DESIGN.md#旧文件夹图片引用盘点)
- **查询失败后的自动退避、恢复和 Toast 已通过对话分支验收**。[加载失败反馈复核](TMP-UI-AUDIT.md#加载失败反馈复核)
- **实施批次 7 已通过对话分支验收**：云端草稿与档案详情的首载失败反馈。真实不存在按原规则处理，临时失败可手动重试。[加载失败反馈复核](TMP-UI-AUDIT.md#加载失败反馈复核)
- **实施批次 8 已验收**：用户主页与登录记录的查询状态（UI-B03／UI-L10／#95）。用户不存在时在页内显示『返回首页』，临时失败 Toast 配合『重新加载』。登录记录只有成功空结果才显示暂无记录，刷新失败保留当前用户的已读记录。[加载失败反馈复核](TMP-UI-AUDIT.md#加载失败反馈复核)
- **实施批次 9 已验收**：统一可见文案的省略号，清理草稿工具栏不可达状态，调整四处骨架屏和七处弹窗。[批次 9 验证](TMP-UI-AUDIT.md#批次-9-验证)
- **实施批次 10 已验收**：管理提示、草稿保存文案、轮播两行提示、图片编辑手势徽章和账号页格式。批量操作在服务端明确拒绝单个目标时继续，最后按失败原因汇总。[批次 10 裁定](TMP-UI-AUDIT.md#批次-10-裁定)
- **本地收尾已通过**：`pnpm check` 通过。DevTools 验证了取消机密与删减版的连带确认、删除档案和附件前的引用检查、机密封面拦截发布与公开删减版发布。[本地收尾验收](TMP-UI-AUDIT.md#2026-11-26-本地收尾验收)
- **人工走查第 7 项及 UI-B13 专项已通过**：页面打开时撤权，含已打开大图和附件操作弹窗的场景。[人工走查记录](TMP-UI-AUDIT.md#2026-11-25-决策与实现复核)
- **人工走查第 8 项已通过**：限速下的图片加载、请求拦截后的失败占位、大图预览切换。八项走查结束。[人工走查记录](TMP-UI-AUDIT.md#2026-11-25-决策与实现复核)

## 先恢复能被打断的上传和编辑

- [x] **草稿刷新保留现场**　同页刷新、重新取得编辑权后，粘贴更名弹窗保留输入，文件选择器选完仍能提交。其他页面接管时清理旧会话。[编辑页回归](../app/pages/content/%5Bid%5D/edit.nuxt.test.ts)
- [x] **取消文件读取有结果**　文件不可读时停止当前传输并提示重新选择。已受理的上传保留会话和已确认分片，选择原文件后可继续。[分片读取回归](../app/features/content/uploads/browser-upload.test.ts) · [文件选择器浏览器用例](../tests/e2e/content-upload-picker.spec.ts)
- [x] **清洗和重名可以连续解决**　选『清洗』后若又重名，只询问重名的处理方式。上传受理和附件命令按条目保留前轮决定，同批其他文件有各自的选择。[附件冲突规则](2_domains/4_content/4_attachments/LAW.md#冲突-resolve)
- [x] **上传期间继续编辑**　上传和等待服务器确认时可以继续输入。粘贴的文件落地后，按最终名称将引用插回记录的位置，保留上传期间输入的文字。[粘贴上传浏览器用例](../tests/e2e/content-upload.spec.ts)

## 附件列表、命名和正文插入

- [x] **附件选中底色和上传进度配色**　附件选中时沿用现有选中背景色。上传中的行使用比附件选中背景更浅的默认背景，进度条背景则比附件选中背景更深。`pending` 状态的附件被选中后，默认背景改为附件选中背景色，同时仍能看清上传进度。[附件行](../app/components/MyContent/Attachment/Card.vue) · [配色回归](../app/components/MyContent/Attachment/Card.nuxt.test.ts)
- [x] **待处理项的位置**　上传待处理行一生成，就挂到目标目录并展开该目录及其祖先。拖入和通过文件夹菜单上传均按此处理。上传受理后显示服务端确认的目录、层级和名称及进度，完成后原位成为普通项。用目录上传、改名、移动和替换检查同类问题，尤其是根目录下出现带 `/` 的整条路径。原地替换时只显示一行新文件的进度，取消后恢复原文件。待处理项和普通项不能混选。[附件列表](2_domains/4_content/4_attachments/LAW.md#附件列表) · [任务行投影](../app/features/content/attachments/workspace-model.ts)
  - [x] 移动和改名的请求发出后，立即按预计的目标目录或新名称显示并转圈。有成功回执时采用服务器返回的目录和名称。明确遇到冲突、需确认机密变化或其他拒绝时，回到原位置和原名称。[附件命令提交](../app/features/content/attachments/panel.ts)
  - [x] 超时或断线导致结果未知时，保留预计位置和名称，停止转圈并标记『结果待确认』。沿用原请求编号重试，按回执恢复原位置或采用服务器确认的结果
- [x] **附件列表按主干自然排序**　同一目录内应像 Windows 资源管理器那样排列：`1.png`、`1_1.png`、`1_2.png`、`2.png`、`2_1.png`、`10.png`。当前 `1_1.png` 排在 `1.png` 前面。原因是 `compare_attachment_names` 用 `localeCompare(..., 'zh-CN', { numeric: true })`，ICU 排序把 `_` 的权重排在 `.` 之前，而 `1.png` 与 `1_1.png` 恰好在第 2 个字符上比较 `_` 与 `.`，于是 `1_1.png` 更小；`numeric` 只决定数字按数值比较，不影响标点权重（`1_1` 不带扩展名时反而是 `1` 在前）。`ignorePunctuation` 实测无效。可行的修法是先比较去掉扩展名的主干、主干相同再比扩展名，主干比较仍用现有的 `localeCompare` 以保留中文顺序。[排序实现](../server/shared/content-markdown.ts) · [附件列表投影](../app/features/content/attachments/workspace-model.ts) · [冲突树](../app/features/content/attachments/list-model.ts) · [编辑器补全](../app/features/content/markdown/editor/completions.ts) · [排序回归](../server/shared/content-markdown.test.ts)
- [x] **两个确认弹窗的树**　冲突弹窗只列本轮有冲突的项目，按**本轮预计目标路径**展示，保留各自分组；无冲突的项目不再展示。清洗、自动编号或修改决定后，下一轮按重新计算的目标路径展示。附件状态变更确认按**预计最终路径**列一棵树，每行用图标和箭头显示状态变化。[冲突弹窗](../app/components/MyContent/Attachment/Resolve.vue) · [附件命令冲突回执](../server/services/content/workspace-command.service.ts) · [附件状态变更确认弹窗](../app/components/MyContent/Attachment/PrivacyConfirm.vue) · [附件 LAW](2_domains/4_content/4_attachments/LAW.md)
  - 附件状态变更确认在同一棵可滚动的树中列出全部待确认项，超过 500 项时也全部展示。展示范围与确认摘要覆盖的范围一致。[确认数据](../server/services/content/privacy-confirmation.ts) · [弹窗回归](../app/components/MyContent/Attachment/PrivacyConfirm.nuxt.test.ts)
- [x] **附件确认弹窗文案与布局**　『附件状态变更确认』和『处理冲突』说明操作尚未执行，去掉项目数量，『提交』按钮用勾图标。『空城计？』说明尚未删除，只显示命中的正文引用和草稿引用。已接入，待人工验收。[审查清单](TMP-UI-AUDIT.md#附件确认弹窗)
- [x] **粘贴命名与普通改名一致**　名称和扩展名分开显示，只编辑名称。例：粘贴 `cover.png`，改为 `封面` 后得到 `封面.png`。[普通改名规则](2_domains/4_content/4_attachments/LAW.md#改名) · [粘贴命名回归](../app/pages/content/%5Bid%5D/edit.nuxt.test.ts)
- [x] **补全替换完整目标**　旧版反馈中，在 `![](this_is_a_file_old|.png)` 中删除 `_old`，选择 `this_is_a_file_new.jpg` 后应得到 `![](this_is_a_file_new.jpg)`。反馈中的实际结果是 `![](this_is_a_file_new_jpg)|.png)`，其中 `|` 表示光标。STML 补全会替换完整的 `src` 值并保留图注。[补全实现](../app/features/content/markdown/editor/completions.ts) · [Markdown 替换回归](../app/features/content/markdown/editor/completions.test.ts) · [STML 补全回归](../app/features/content/markdown/editor/html-completion.test.ts)
- [x] **未引用标记**　编辑器侧栏和补全列表按本页当前 STML 实时判断，未引用项行尾显示紫色断链图标，提示『当前草稿未引用』。刚删除最后一处引用就更新标记，尚未发布的修改也计入。详情页按正式版判断，正文被裁剪时不展示标记。摘要的 `cover:` 计入引用，普通文件夹卡片覆盖整个子树。[引用索引](../server/shared/content-story-html.ts) · [补全实时更新回归](../app/components/MyContent/Markdown/EditorUsage.nuxt.test.ts)
- [x] **生成和插入卡片**　附件菜单使用『复制 STML』，支持单选与多选。复制和拖进正文共用同一生成函数。普通文件生成 `<file-card src="att://讲义.pdf"></file-card>`，图片生成 `<image-card src="att://封面.jpg"></image-card>`。[引用生成](../app/features/content/attachments/drag.ts) · [编辑器插入回归](../app/features/content/markdown/editor.test.ts)
  - 选区包含任意文件夹时，询问一次展开方式，对本次选区内所有文件夹生效。可选『仅文件夹』『展开直属文件』『展开直属图片』。没有符合展开方式的直属项时，复制静默跳过，拖入仍提示。
  - 正文插入点前已有空格时，从该位置直接插入。落点在摘要里时，卡片插入正文。摘要 `cover:` 的地址可用编辑器补全。历史文件夹图片引用的处理见下文。

## STML 卡片和档案日期

- [x] **STML 本轮验收**　2026-12-04 人类决定按现状先通过，包含编辑器、预览、卡片和机密占位。[验收记录](2_domains/4_content/2_STML/AGENT.md#本轮验收) · [生产切换与基线](2_domains/4_content/2_STML/AGENT.md#生产切换与基线)
- [x] **旧版 CommonMark 行内代码验收**　当时的 Markdown 渲染器和预览组件通过以下四个样例。STML 正文的行内代码写作 `<code>code</code>`。

  ```markdown
  中文`code`中文
  中文 `code` 中文
  中文`code` 中文
  中文 `code`中文
  ```

- [x] **同行卡片与 caption**　在 `<carousel>` 里混放图片、附件或档案卡片时，各项保留 caption 或卡片内文，放在同一组里横向浏览。普通图片、机密图片和删减版图片底边对齐。[渲染说明](2_domains/4_content/2_STML/AGENT-DESIGN.md#卡片) · [STML 浏览器回归](../tests/e2e/css-production-html-parity.spec.ts)
- [x] **卡片底色与图片加载**　去掉卡片虚线，改用统一纯色底，与 caption 底色区分。无权访问和加载失败的占位沿用该底色。[STML 生产样式回归](../tests/e2e/css-production-html-parity.spec.ts)
  - 档案附件图片在所有展示入口加载时，都要同时显示统一底色和加载图标，包括 STML 编辑器预览、档案正文、列表封面、详情页封面和附件大图预览
  - 图片支持懒加载。封面和正文的清晰图解码就绪后，接续当前 LQIP 的呼吸周期再渐显。大图预览加载时只显示转圈。各入口的失败状态沿用同款图标。[图片加载说明](2_domains/4_content/5_images/AGENT-DESIGN.md#处理)
- [x] **图片总像素上限**　上传校验和后台图片处理同步提高到 2,400 万像素，单边上限为 8192 px，原图大小上限为 20 MiB。开发桶实测 `6000 × 4000` 的 JPEG 可直接转码或按 EXIF 转正，均能生成 WebP、JPEG 和占位图。[上传上限](../config/app-settings.yaml) · [后台处理配置](../config/shared.yaml)
- [x] **链接和卡片统一底边**　正文和编辑预览的可跳转卡片及链接统一用主题色粗底边，默认与图标同色。悬停只改变亮度，普通链接不随机密状态换色，无权占位沿用『你无权查看此处的…』。[卡片组件](../app/components/MyContent/Html/CardFrame.ts) · [正文样式](../app/components/MyContent/Markdown/story-body.css)
- [x] **附件图标与卡片机密标记**　附件列表、补全、正文文件卡片和机密确认的状态变化说明保留文件类型图标。正文附件和图片卡片共用顶部标条：原件为琥珀色『机密附件』，实际显示删减版时为蓝色『机密附件删减版』。机密文件夹保留文件夹图标及数量，顶部标『机密文件夹』。[STML 卡片渲染](../app/components/MyContent/Html/Preview.vue)
- [x] **文件夹图片语法退役**　生产复扫 10 份正式版和 12 份云端草稿，开发复扫 2 份正式版和 67 份云端草稿，均命中 0 处。旧目录图片渲染失败占位，引用索引和删除影响均跳过该无效引用。[档案 STML](2_domains/4_content/2_STML/LAW.md#档案-stml) · [盘点命令](2_domains/4_content/2_STML/AGENT-DESIGN.md#旧文件夹图片引用盘点)
- [x] **文件夹卡片直属计数（已人工验收）**　显示 `${N} 项`。直属文件与直属子文件夹各算一项，空子文件夹也计入。[卡片说明](2_domains/4_content/2_STML/AGENT-DESIGN.md#卡片)
- [x] **事件日期可选『无确切时间』（已人工验收）**　摘要省略 `time` 时表示无确切时间。新建草稿默认省略 `time`，由作者按需补写。有 `time` 时按现有的日、月或时间段格式校验。按事件日期排序时，保留置顶优先，在置顶组和非置顶组内分别把无确切时间的档案排在有日期的前面。无确切时间的档案在列表卡片和详情页头隐藏日期栏，详情页隐藏整个『事件日历』区块，共用日历只列有日期的档案。[档案摘要与日历](2_domains/4_content/0_stories/LAW.md) · [STML 摘要格式](2_domains/4_content/2_STML/LAW.md#档案-stml) · [列表排序](../app/components/MyContent/Story/PublishedList.vue)

## 公共界面、账号与运维

- [x] **全站 UI 逐项审查清单**　逐页找出所有用户可见的 UI，包括页面常驻内容、菜单、弹窗、提示、骨架屏和其他按条件出现的内容。按『页面与入口｜UI 及状态｜触发条件｜展示逻辑｜界面文案原文｜审查状态』列清单。[审查清单](TMP-UI-AUDIT.md) 当前列有 724 个界面状态和 42 条实现问题，验收状态在清单内维护
  - 同一处 UI 若因操作、权限、数据或请求结果而改变显示内容、可用动作或文案，每种不同表现单列一项。写清怎样触发、何时出现或消失、哪些内容和按钮会改变
  - 记录用户实际看到的标题、正文、按钮和提示原文。动态文案保留变量并给出显示示例，纯图标等无可见文字的项标明『无文案』。加载、空状态、冲突、机密变化、权限不足和失败重试等分支也逐项列出
  - [ ] **人工审核界面与文案**　已裁定项继续按文档核对。另有实现或文案缺口时按[界面惯例](0_overall/1_architecture/AGENT-DESIGN.md#界面惯例)处理。需取舍的分支和 `·` 用法见[审查清单第 12 节](TMP-UI-AUDIT.md#12-待人类裁定)。实际浏览器验收仍在原清单记录。
- [x] **验证码发送按钮**　按钮直接与输入框组成输入组，共用一条接缝。生产样式在 Chromium 以 320 px 窗口核对了明暗主题、可发送（含悬停）和模拟冷却倒计时两种状态。[浏览器回归](../tests/e2e/css-production-ssr.spec.ts) · [账号规则](2_domains/1_accounts/LAW.md)
- [x] **骨架屏和弹窗验收**　批次 9 已按实际内容调整已发布档案、草稿、附件树和异常明细占位。已移除七处与关窗等价的底部『取消』，保留删除、附件冲突及状态变更等确认操作的取消入口。[验收记录](TMP-UI-AUDIT.md#批次-9-验证)
  - 新建文件夹、重命名、粘贴命名、替换、移动和图片编辑器的底部『取消』已移除并验收。见[附件](2_domains/4_content/4_attachments/AGENT.md#人类裁定)和[图片](2_domains/4_content/5_images/AGENT.md#人类裁定)的裁定。
- [x] **生产版本更新提示**　已实现。新版本就绪后，普通页面弹出『有新版本』，编辑页在工具栏显示『更新版本』。用户确认后同步草稿并暂停上传，处理成功才刷新。编辑页失败时保留现场并弹出对话框说明原因。未提交弹窗的处理暂缓。[实现说明](2_domains/0_framework/AGENT-DESIGN.md#应用版本更新) · [浏览器回归](../tests/e2e/app-version-update.spec.ts)
- [ ] **发布期间的 502 过渡页（暂缓）**　部署期间首次访问遇到 502 时，由网关展示过渡页，探测到服务恢复后打开用户原先请求的地址。[公网就绪检查](../scripts/deploy/verify-public.ts)
- [x] **本地 FRP 占用提示**　开发隧道启动时区分本机授权代理端口占用、frps 远端端口冲突和同名代理注册冲突。提示中带上相关地址、端口或代理名。[开发隧道](1_workflows/1_develop/AGENT-DESIGN.md#授权隧道与-esa-提示)
- [x] **阿里云号码认证签名配置**　`stupig` 已在共享配置中改用『恒创联众』。签名审核及真实收发按发布验收流程核对。[签名配置](../config/shared.yaml) · [号码认证初配](1_workflows/0_setup/AGENT-DESIGN.md)

## 文档与测试维护

- [ ] **待办入口和 AGENT 历史**　统一在 `docs/TODO.md` 维护全站待办，每项只维护一份。建立总表时盘点 `TMP-NOW.md` 和各领域 AGENT 等现有清单，把仍未完成的事项去重迁入。定期压缩 AGENT 中的流水记录，保留仍有效的决定、偏差和必要验收证据。Swordoc 的正式文档分工由人类更新。[现行文档分工](README.md#文档分工)
- [ ] **文档、注释和遗留代码**　按领域核对仍在生效的入口、行为与说明，区分失效分支和仍有人使用的兼容路径，记录可清理项
- [ ] **测试价值与耗时分开看**　E2E 聚焦关键流程和浏览器独有行为，重复验证的规则留在单测或组件测试。清理重复源码步骤的单测和写死组件实现细节的断言，按实际行为核对覆盖。分开测量 Vitest 与 E2E 的构建、启动及用例耗时，用同范围前后对比验证优化。[测试流程](1_workflows/2_test/DESIGN.md)
