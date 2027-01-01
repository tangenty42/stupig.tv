# AGENT-DESIGN：档案摘要、列表与详情页的实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：摘要的解析与存储、列表与正文接口、列表页、详情页、访客统计、事件日历
- 对应 LAW：[SID#2.4.0.0.LAW](LAW.md)；总则见 [SID#2.4.AGENT-DESIGN](../../AGENT-DESIGN.md)

## 入口

| 位置 | 内容 |
| --- | --- |
| `server/shared/content-story-html.ts` | STML 摘要的解析、发布校验和标签序列化 |
| `server/shared/content/story-meta.ts` | 评分、置顶和日期区间的共用规则 |
| `server/shared/content-html-view.ts`、`app/components/MyContent/Html/Preview.vue` | 按阅读权限生成正文投影，由详情页和编辑预览渲染 |
| `server/services/content/kinds/story/story.service.ts` | `list_story_cards`、`get_story_body`，以及写入正式版的 `create_story`、`update_story` |
| `server/services/content/kinds/story/story-visits.service.ts` | 浏览量、双向授权的最近访客 |
| `app/features/content/kinds/story/stories.ts` | `useStories`、`useStory` |
| `app/pages/story/index.vue`、`app/pages/story/[id]/index.vue` | 列表页、详情页 |
| `app/components/MyContent/Story/` | `Card`、`Calendar`、`Cover`、`ImageFrame`、`PublishedList`、`DraftList`、`Visitors`、`Watermark` |
| `app/components/MyContent/EntryToolbar.vue`、`EntryHeader.vue` | 详情页和编辑页共用的操作栏和页头 |
| `app/features/content/kinds/story/{event,story-cover,story-presentation}.ts` | 日期格式化、封面地址、各处共用的卡片摘要和可见标签。列表、详情和正文共用 `ImageFrame.vue`，尺寸与低清图样式由 `app/features/content/image-frame.ts` 计算 |

有完全权限的用户可通过 `/story?view=drafts` 直接打开草稿视图，草稿列表归 `1_drafts`。

列表页的『已发布』和『未发布草稿』由 `<Suspense suspensible>` 包住，二选一挂载 `PublishedList` 和 `DraftList`。切到草稿时，已发布列表留在屏幕上，等草稿列表的首次请求结束后一次换上；档案数量、事件日历和分隔线跟随实际显示的视图同时切换。标签筛选和排序方式存在页面里，来回切换不会丢。写法见 [前端组件与样式](../../../../0_overall/1_architecture/AGENT-DESIGN.md#前端组件与样式)。

## 摘要的来源

摘要来自 STML 首行开始的 YAML Front Matter。发布时把摘要写进 [正式版](../../../../../server/services/content/kinds/story/story-version.repository.ts) 的 `content_versions.metadata`，列表和详情读取同一份摘要。标题基于 `title_lookup` 查询，创建和改名在标题命名空间的排他锁下检查重名。

```yaml
---
title: 蠢猪大闹食堂
labels:
  - /人上人
  - 食堂
  - 爆笑
time: 2026/3/14 ~ 2026/3/16
description: 一段说明
cover: att-id://123
---
```

| 键 | `metadata` 字段 | 规则 |
| --- | --- | --- |
| `title` | `title` | 必填；不能为空、超长、含非法字符或与别的档案重名 |
| `time` | `event_precision`、`event_dates`（JSON 数组，排好序） | 选填，省略时 `event_dates` 为空数组。填写时用 `YYYY/M/D` 或 `YYYY/M`，也可用 `~` 连接同一精度且起止有序的区间 |
| `labels` | `label` | 选填，每行一个 YAML 列表项。空列表可写成 `labels: []`，重复项报 SW01，评分标签多于一档时报 SE12 |
| `description` | `description` | 选填，纯文字 |
| `cover` | `cover` | 选填，填写 `https://` 图片地址或 `att-id://` 附件图片引用。`cover_version` 记录发布时的附件版本 |

编辑器实时检查与服务端发布共用摘要解析器。封面的替代文字使用文件名，缺少文件名则使用档案标题。列表和详情均不再返回旧封面说明字段。

## 特殊标签

| STML 写法 | 效果 |
| --- | --- |
| `/拉完了` `/NPC` `/人上人` `/顶级` `/夯` | 评分，由低到高。`story_rating_rank` 返回 1 到 5，水印图为 `public/imgs/ratings/{6 - rank}.svg` |
| 无评分标签 | `story_rating` 返回“难评”，没有水印 |
| `/置顶` | `story_pinned` 为真，排在最前 |

存储和摘要接口继续用 `#` 表示这六个特殊标签。`metadata.label` 以 Tab 分隔。[可见标签](../../../../../app/features/content/kinds/story/story-presentation.ts)先过滤这六项。卡片上的『置顶』单独加在普通标签之前，筛选只列出普通标签。

评分参与排序。有评分的已发布档案在列表卡片、[正文里的档案卡片](../../../../../app/components/MyContent/Html/LinkCard.vue)和详情页头显示[评分水印](../../../../../app/components/MyContent/Story/Watermark.vue)。[编辑页](../../1_drafts/AGENT-DESIGN.md#档案编辑页)按当前草稿的评分预览同款页头水印，首次发布前也显示。水印按 SVG 轮廓叠加半透明颜色，浅色主题用黑色，深色主题用白色。水印位于文字下方，不占布局空间或拦截点击。出现时从模糊变清晰，退出时模糊淡出，开启减少动态效果后直接切换。

[列表的评分基准线](../../../../../app/features/content/kinds/story/watermark.ts)按瀑布流每列的实际高度独立计算。每张卡片上沿经过基准线时，水印从卡片顶部入场。向下滚动时，水印在屏幕上逐渐上移，在卡片内逐渐接近底边。相邻卡片的间距计入前一张的移动距离，下一张到线时，前一张刚好走到底，两张水印同时开始淡出和淡入。反向滚动时按相同位置交接。较短的一列先结束，水印随末张卡片一起滚出。页面可滚动距离比列高短时，按实际距离走完全程。未评分卡片仍参与布局，不显示水印。

列表水印用 CSS `sticky` 在卡片内吸附。遮罩直接读取同站的 `/imgs/ratings/{6 - rank}.svg`，按裁边后的 SVG 比例缩放，距卡片上、下、右边缘至少 0.875rem。替换评分 SVG 时需同步核对[水印组件](../../../../../app/components/MyContent/Story/Watermark.vue)的宽高比。

正文引用卡片的水印只在品牌栏下方、图注与底边上方的摘要区内吸附。基准线取视口中线，距顶部最多 384px。详情页水印居中放在标签和访客信息之间，图形高度最多 3rem。显示时和两侧信息共用[封面模糊遮罩](../../../../../app/components/MyContent/EntrySummary.vue)。向下滚动到 112px 时隐藏，回到这段范围内重新显示。所有评分水印的遮罩不透明度为浅色主题 11%、深色主题 18%。

## 接口

`content_versions.source` 保存 STML 源码，`source_revision` 随正式源码变化推进。草稿按正式版 `version` 校验发布基线。创建新正式版和收回旧正式版在同一事务内完成。`content_stories` 只保留 `id`、`entry_kind` 和 `namespace_revision`。创建者和创建时间存于 `content_entries`，正式版更新时间取自 `content_versions.updated_at`。

列表摘要只读元数据。详情按『机密可读』权限选择 `ast` 或 `ast_public`，再按当前权限解析附件和内容目标。两份缓存都可省略，重建与回填见[正文投影](../../2_STML/AGENT-DESIGN.md#正文投影)。

| 接口 | 权限 | 返回 |
| --- | --- | --- |
| `content.listStories` | 公开 | 全部档案的摘要，按 `updated_at` 倒序；附带 `title_revision` 和各档案的 `visit_total` |
| `content.getStoryVisitors` | 公开 | 查询浏览量，根据服务端验证的双向授权返回最近访客 |
| `content.recordStoryVisit` | 公开 | 每次可见访问增加一次浏览量。仅记录已开启共享的账号，返回与查询接口同口径的统计 |
| `content.getStoryBody` | 公开，按身份决定是否删减 | 按阅读权限生成的 `html` 正文投影及摘要。传入的 `base_representation_version` 与当前一致时返回 `null`。档案不存在时返回 404 |

封面地址由 `list_cover_presentations` 生成，始终使用公开投影。旧已发布档案仍引用机密附件时，有公开删减版就显示它，没有则不返回封面地址。列表和详情沿用现有占位，正文档案引用卡省略不可读封面。

使用 `att-id://` 引用档案附件作封面时，[发布校验](../../../../../server/services/content/references/targets.repository.ts)检查该附件当前有效的 `is_private`。机密附件报 SE15，提示『封面不能使用机密附件，请改用公开图片或删减版！』。需要原图权限才能显示的图片也不能用作封面，包括只有原件、显示版或备用版指向原件的情况，报 E46。明确引用可公开显示的删减版可以发布，云端草稿自动保存照常。发布后才改变附件机密状态时，封面沿用上述公开投影回退，下一次发布再检查。新增发布检查待人工验收。

## 数据加载与更新

| [查询](../../../../../app/features/content/kinds/story/stories.ts) | 查询键 | 订阅资源 |
| --- | --- | --- |
| `useStories` | `content_stories:all` | 同名列表资源。已发布列表、日历和编辑页共用摘要 |
| `useStory` | `content_story:<id>` | 正文、`content_attachments:<id>` 和 `content_stories:all`。正文里的附件和其他档案卡片都可能随目标变化而更新 |

[档案事务](../../../../../server/services/content/kinds/story/story.service.ts)首次发布时只刷新公开列表。更新和删除同时通知列表与本篇详情，删除还会刷新附件等相关资源。草稿的私有通知另见[草稿通知](../../1_drafts/AGENT-DESIGN.md#通知)。

## 列表页

- 排序在前端完成，默认按评分，置顶始终优先。按评分时，每组先按评分，再按 `event_dates` 拼接后的字符串倒序。切换到按时间时，每组先排无日期的档案，再按日期字符串倒序。同项按标题排序。
- 浏览量沿用详情页口径，由列表接口一次查询所有计数。已发布列表在屏幕上且浏览器标签页可见时，按 `visitorPollIntervalSeconds` 刷新共享列表。切到未发布草稿后停止轮询，详情和编辑页复用列表查询时不启用该轮询。列表查询不记录到访。
- 置顶档案用带图钉图标的药丸标签，排在普通标签之前。
- 标签筛选的状态和排序方式都是页面内的 `reactive`/`ref`，不写进地址栏。非空列表始终提供排序按钮，不依赖普通标签；数据更新使已选标签消失后仍保留『清除』。
- `?view=drafts` 只对有 `full` 权限的人生效，其他人一律看到已发布列表。
- 宽屏按奇偶拆成两列，视觉上可逐行看，读屏按列。窄屏只有一列。见[瀑布流布局](#列表与编辑工作区)。
- [EntryCard](../../../../../app/components/MyContent/EntryCard.vue) 保留整卡跳转、圆角和底色。卡片封面铺满宽度，高度最多 16rem，超出时居中裁切，下沿渐隐。封面和标签重叠时，按标签所在区域柔化遮罩。
- 档案、草稿和协议卡片与详情页共用 [EntrySummary](../../../../../app/components/MyContent/EntrySummary.vue)。标签在标题上方，主要标签靠左，辅助信息靠右。标题、日期和说明居中，档案浏览量与日期同行。没有内容的行不占位。
- 列表和详情的 `Cover.vue` 在水合时接续服务端输出的图片和低清层。直接打开时延续已经开始的呼吸周期，换封面地址时启动新一轮加载。
- 已发布档案查询尚无结果且正在请求时，[已发布列表](../../../../../app/components/MyContent/Story/PublishedList.vue)用 `MyLoading` 显示转圈。首载失败时在空态位置显示带刷新图标、大号描边次要样式的『重新加载』按钮。取到数据后才显示数量和日历。后台刷新失败时保留已读到的列表。

## 详情页

详情页和编辑页共用[数字路由 ID 解析](../../../../../app/utils/route-id.ts)。只接受十进制数字组成的正安全整数，保留原网址，去掉前导零后再用于正文缓存、附件工作区、访客统计和面包屑。面包屑使用已发布标题，编辑页另加『编辑』。标题尚未取得或从未发布时显示『—』。[页面用例](../../../../../app/app.nuxt.test.ts)

- `MyContentEntryToolbar` 位于普通内容栏，提供返回按钮和右侧操作。详情页按写权限提供编辑按钮，编辑页提供删除和发布操作。
- `MyContentEntryHeader` 顶部的可选封面横幅铺满视口宽度，布局和点击区域高 10rem。图片向上延伸到页面顶部，向下延伸 3.5rem。点击区中心最清晰，向上下两端非线性淡出。裁切时在不露白的前提下尽量让图片中心对齐点击区中心。点击可预览完整图片。下方标题和摘要对齐正文栏，页头无底色，评分水印见[特殊标签](#特殊标签)。
- 档案详情页在各屏幕宽度下都居中显示标题、日期和说明，浏览量与日期同行。标题上方标签靠左，最近访客靠右，空间不足时换行。没有可展示的访客时省略访客信息。
- `MyContentHtmlPreview` 渲染服务端返回的 STML 正文投影。档案查到但 `html` 为空时显示『暂无可显示的正文』。
- 无日期时省略页头的日期和整块『事件日历』。
- 页面标题为“蠢猪档案 - {标题}”；设置 `og:*` 和 `article:*` 元信息。以 `#` 开头的封面不作为 `og:image`。
- 正文中的文件夹链接会展开附件区里对应的文件夹，并滚动到附件区。
- 正文尚无快照时，加载期间显示转圈，临时失败显示『重新加载』并弹一次错误 Toast。自动重试期间保留失败界面，手动重试期间显示转圈。确认 404 时显示『档案不存在或已被删除』，不弹 Toast；已有正文刷新失败时保留正文并提示。

### 访客统计

到访写入和查询均核对 [协议批次](../../../1_accounts/AGENT-DESIGN.md#协议与本人决定)。查看者、参与者和足迹三者均须属于当前生效的档案共享批次。旧足迹不回填，撤回或重新授权时在事务内清除该账号的历史足迹。公开 PV 独立累加。

2026-12-14 的[人类裁定](AGENT.md#人类裁定)替换旧的匿名设备去重口径。登录用户直接打开详情页时，SSR 只读一次 `getStoryVisitors`，首屏水合复用结果。站内跳转时，[详情页](../../../../../app/pages/story/%5Bid%5D/index.vue)并行请求正文、附件和 `getStoryVisitors`，等待结果后一起显示。浏览量和最近访客使用同一份快照，只用于本次进入的档案和查看者。匿名访问或查询失败时沿用列表浏览量，不显示访客。页面响应保持 `private, no-store`。详情页挂载且标签页首次可见时调用一次 `recordStoryVisit`。刷新重新计数，预取、切换账号、授权变化和后续 10 秒轮询只读取。写入失败不阻止阅读。卡片与详情的眼睛图标均表示浏览量。[访客组件](../../../../../app/components/MyContent/Story/Visitors.vue) · [轮询配置](../../../../../config/app-settings.yaml)

- `content_story_views` 每篇档案一行，所有访问者（包括管理员和编辑）均原子累加浏览量。没有个人字段，不按 Cookie、IP 或设备识别去重。
- 登录账号在累加浏览量之前，按数据库的 UTC 微秒时间核对当时生效的『档案访客记录』授权。写入 `content_story_readers` 时对授权行加共享锁，再核对当前批次和授权变更时间。等待期间才开启共享、撤回或重新授权的访问只计浏览量。足迹按档案和账号唯一，保留较晚的访问时间。关闭时和偏好更新一起删除本人的参与记录。
- 公开查询只传档案 ID。服务器从会话取得查看者，当其授权有效时才返回其他已授权读者中最近一人的资料和到访时间。匿名、未设置和关闭均不返回访客身份和到访时间。管理员没有社交查看特权。
- 新表从零开始，不从安全日志或旧表补录。[维护迁移](../../../../../migrations/20261227000200_retire_story_legacy_fields.ts)删除旧表 `content_story_visits` 及其记录，保留新表的浏览总数和授权访客。[服务](../../../../../server/services/content/kinds/story/story-visits.service.ts) · [增量迁移](../../../../../migrations/20261214020000_social_privacy.sql) · [浏览器验收](../../../../../tests/e2e/content-visitors.spec.ts)

## 事件日历

- 日历只收录有日期的档案。每篇取 `event_dates` 的最早和最晚日期，按月精度的档案画到最后一个月的月底。
- 事件按开始日期排序，颜色按顺序轮流取。标题与覆盖日期跨度的直角下划线同色。从上周或上月延续过来的线段在左下方带半箭头，延续到下月时在右下方带半箭头。箭头从与线相接的粗根部逐渐收尖。整段都可以点击。
- 月初是周一且有事件从上月延续时，日历左侧为伸出边框的事件留出宽度。月末是周日且有事件延续到下月时，右侧同理。两侧留白计入日历的横向滚动范围，七列仍至少占 56rem。
- 悬停或键盘聚焦时，同一篇档案跨周的所有下划线一起向上加粗，箭头不移动。详情页的当前事件与列表页一致，其余事件平时统一用浅色，悬停或聚焦时渐变回各自的颜色。
- 可翻范围：列表页是所有档案涉及的月份；传入 `highlight_id` 时是这篇档案的起止月份。
- 默认月份：传入 `initial_month` 时用它，否则用可翻范围里最晚的月份；还没有档案时用当前月份。手动翻页之后，数据再变化也不会自动跳走，只会被收回到可翻范围内。

## LAW 没写的细节

- 列表为空时显示“还没有档案~”；筛选后为空时显示“没有符合筛选条件的档案~”。
- 档案总数只在已发布视图里显示，写法是“N 份の 蠢猪档案！”。
- 筛选栏有“清除”，排序按钮显示『排序：按时间』或『排序：按评分』，分别配日历和星标。评分排序时按钮的 `aria-pressed` 为真。

## 验收标准

| 条目 | 测试 |
| --- | --- |
| STML Front Matter 的解析和报错 | [摘要校验测试](../../../../../server/shared/content-story-html.test.ts) |
| 正文按阅读权限投影并渲染 | [正文投影测试](../../../../../server/shared/content-html-view.test.ts) · [正文组件测试](../../../../../app/components/MyContent/Html/Preview.nuxt.test.ts) |
| 列表和正文带相同的封面尺寸与 LQIP | `story.service.test.ts` 的 “includes the same public cover dimensions …” |
| 正文的版本标识按服务端的身份计算 | `story.service.test.ts` 的 “checks server viewer identity …” |
| 机密封面只给删减版，没有删减版就不给 | [封面投影测试](../../../../../server/services/content/cover-presentation.test.ts)的 “shows the public 删减版 for a private cover …” |
| 档案不存在时共享空状态，不弹 404 提示 | `stories.test.ts` 的 “shares a confirmed missing story …” |
| 首载失败可从详情页重试，自动重试期间保留失败状态 | [详情页组件测试](../../../../../app/pages/story/%5Bid%5D/index.nuxt.test.ts) 和 `stories.test.ts` 的 “keeps the first-load failure visible …” |
| 刷新失败时保留已读到的正文 | `stories.test.ts` 的 “keeps a readable story …” |
| 详情页操作栏与全宽页头分开，编辑页发布与删除走原有入口 | [详情页组件测试](../../../../../app/pages/story/%5Bid%5D/index.nuxt.test.ts) · [编辑页组件测试](../../../../../app/pages/story/%5Bid%5D/edit.nuxt.test.ts) |
| 仅可见的已发布列表轮询浏览量，详情页复用同一数据时不额外轮询 | [列表查询测试](../../../../../app/features/content/kinds/story/stories.test.ts) |
| 详情页可见才记录到访，后续轮询只读取统计 | [详情页组件测试](../../../../../app/pages/story/%5Bid%5D/index.nuxt.test.ts) |
| 访问时和写入时均需有效授权，等锁期间新开启的共享不追记访客 | [访客服务测试](../../../../../server/services/content/kinds/story/story.service.test.ts)（数据库替身） |
| 访客表可随空库初始化或从历史库升级 | [隔离部署验证](../../../../../scripts/verify/deployment.ts) |
| 排序、筛选、日历的可翻范围与默认月份 | [列表页与日历组件测试](../../../../../app/pages/story/index.nuxt.test.ts) |
| 跨月事件伸出日历边框，窄屏横向滚到两端后仍可点击 | [日历浏览器回归](../../../../../tests/e2e/css-production-story-header.spec.ts) |
| 评分水印的显隐、滚动位置、减少动态效果 | [水印组件测试](../../../../../app/components/MyContent/Story/Watermark.nuxt.test.ts) · [浏览器回归](../../../../../tests/e2e/css-production-story-header.spec.ts) |

## 列表与编辑工作区

已发布和未发布草稿列表沿用各自取数和空态，向 [EntryWaterfall](../../../../../app/components/MyContent/EntryWaterfall.vue) 传入排好序的卡片数据。首屏按列表顺序渲染，CSS 在宽屏排成两列，窄屏排成一列。挂载后宽屏按奇偶拆成两列独立堆叠，读屏顺序按列。

编辑页向 [EditorWorkspace](../../../../../app/components/MyContent/EditorWorkspace.vue) 提供内容规格、摘要、附件控制器、草稿命令和删除入口。状态文案、图标、可用操作由 [editor_status](../../../../../app/features/content/editor/editor-messages.ts) 统一计算。离开确认和更新重试由 EditorLeaveDialog 展示。
