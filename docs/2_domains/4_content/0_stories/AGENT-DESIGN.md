# AGENT-DESIGN：档案摘要、列表与详情页的实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：摘要的解析与存储、列表与正文接口、列表页、详情页、访客统计、事件日历
- 对应 LAW：[SID#2.4.0.LAW](LAW.md)；总则见 [SID#2.4.AGENT-DESIGN](../AGENT-DESIGN.md)

## 入口

| 位置 | 内容 |
| --- | --- |
| `server/shared/content-story-html.ts` | STML 摘要的解析、发布校验和标签序列化 |
| `server/shared/content-markdown.ts` | 评分、置顶和日期区间等仍在使用的共用规则 |
| `server/shared/content-html-view.ts`、`app/components/MyContent/Html/Preview.vue` | 按阅读权限生成正文投影，由详情页和编辑预览渲染 |
| `server/services/content/story.service.ts` | `list_stories`、`get_story_body`，以及发布时写入 `content_stories` 的 `create_story`、`update_story` |
| `server/services/content/story-visits.service.ts` | 记录到访、按当前权限统计访客数、选取最近一位登录读者 |
| `app/features/content/stories.ts` | `useContentStories`、`useContentStory` |
| `app/pages/content/index.vue`、`app/pages/content/[id]/index.vue` | 列表页、详情页 |
| `app/components/MyContent/Story/` | `Card`、`Header`、`Calendar`、`Cover`、`PublishedList`、`DraftList` |
| `app/components/MyContent/Story/Toolbar.vue`、`Visitors.vue` | 详情页和编辑页共用的操作栏、详情页访客统计 |
| `app/features/content/event.ts`、`story-cover.ts`、`image-frame.ts`、`story-presentation.ts` | 日期格式化、封面地址、跨入口复用的评分图 URL 与可见标签。列表、详情和正文共用 `image-frame.ts` 生成的图框 |

`app/pages/content/drafts.vue` 是兼容入口，跳到列表页的草稿视图，草稿列表归 `1_drafts`。

列表页的『已发布』和『未发布草稿』由 `<Suspense suspensible>` 包住，二选一挂载 `PublishedList` 和 `DraftList`。切到草稿时，已发布列表留在屏幕上，等草稿列表的首次请求结束后一次换上；档案数量、事件日历和分隔线跟随实际显示的视图同时切换。标签筛选和排序方式存在页面里，来回切换不会丢。写法见 [前端组件与样式](../../../0_overall/1_architecture/AGENT-DESIGN.md#前端组件与样式)。

## 摘要的来源

摘要来自 STML 首行开始的 YAML Front Matter。发布时解析并把摘要写进 `content_stories` 的相应列。

```yaml
---
title: 蠢猪大闹食堂
labels:
  - /人上人
  - 食堂
  - 爆笑
time: 2026/3/14 ~ 2026/3/16
desc: 一段说明
cover: att://cover.jpg
---
```

| 键 | 列 | 规则 |
| --- | --- | --- |
| `title` | `title` | 必填；不能为空、超长、含非法字符或与别的档案重名 |
| `time` | `event_precision`、`event_dates`（JSON 数组，排好序） | 选填，省略时 `event_dates` 为空数组。填写时用 `YYYY/M/D` 或 `YYYY/M`，也可用 `~` 连接同一精度且起止有序的区间 |
| `labels` | `label` | 选填，每行一个 YAML 列表项。空列表可写成 `labels: []`，重复项报 W02，评分标签多于一档时报 E48 |
| `desc` | `description` | 选填，纯文字 |
| `cover` | `cover` | 选填，填写 `https://` 图片地址或 `att://` 附件图片引用。存储附件封面时取引用的附件路径 |

编辑器实时检查与服务端发布共用摘要解析器。封面的替代文字使用文件名，缺少文件名则使用档案标题。档案接口给旧客户端返回 `cover_label: null`。

## 特殊标签

| STML 写法 | 效果 |
| --- | --- |
| `/拉完了` `/NPC` `/人上人` `/顶级` `/夯` | 评分，由低到高。`story_rating_rank` 返回 1 到 5，水印图为 `public/imgs/ratings/{6 - rank}.svg` |
| 无评分标签 | `story_rating` 返回“难评”，没有水印 |
| `/置顶` | `story_pinned` 为真，排在最前 |

存储和摘要接口继续用 `#` 表示这六个特殊标签。`label` 列以 Tab 分隔。卡片、详情页和筛选通过 `story-presentation.ts` 的 `visible_story_labels()` 隐藏这六项。评分水印和正文档案卡片的徽章共用 `story_rating_icon()` 选取本地 Nuxt Icon。

列表卡、详情和编辑页摘要共用 `MyContentStoryWatermark`。挂载后用 Nuxt Icon 的 CSS 模式将评分 SVG 内联为平铺遮罩，填充色取水印组件的 CSS `color`。边缘用径向渐变淡出，斜纹水印用 500 毫秒渐入。切换评分时更换遮罩，系统开启减少动态效果时直接显示水印。正文档案卡片内联 SVG 并保留各档默认色。

## 接口

`content_stories.markdown` 列存储 STML 源码。`body_revision` 是正式档案源码的版本号，初始为 1。数据库在源码字节实际变化时加一，覆盖发布、引用改写和维护写入。`revision` 仍按正式发布推进，供云草稿校验基线。

`content_stories.public_html_body` 是允许为空的 `MEDIUMTEXT`。正式发布和引用改写在写正文的同一条 SQL 中生成这份派生正文。它存放带格式版本和 `body_revision` 的 JSON，`<good>` 中的内容在写入前裁掉。访客读取时匹配两个版本号，再用当前附件与档案目录解析引用。遮盖版不可用时，服务端从源码生成投影，并在读取事务提交后尝试补写。只有源码版本和原遮盖版仍与读取时一致才写入。补写失败或生成结果超过字段上限时，仍返回已生成的权限投影。修改解析校验或存储结构时递增格式版本。草稿不生成此字段。[派生正文](../../../../server/services/content/public-html-body.ts)

| 接口 | 权限 | 返回 |
| --- | --- | --- |
| `content.listStories` | 公开 | 全部档案的摘要，按 `updated_at` 倒序；附带 `title_revision` 和各档案的 `visit_total` |
| `content.getStoryVisitors` | 公开 | 查询访客数及最近一位登录读者。页面传入需跳过的账号时，只影响最近读者的选择 |
| `content.recordStoryVisit` | 公开 | 页面可见时记录一次到访，返回总数以及最近一位其他登录读者的头像、用户名和到访时间。管理员和『蠢猪档案·完全』用户只读取统计 |
| `content.getStoryBody` | 公开，按身份决定是否删减 | 按阅读权限生成的 `html` 正文投影及摘要。传入的 `base_representation_version` 与当前一致时返回 `null`。档案不存在时返回 404 |

封面地址由 `list_cover_presentations` 生成，始终使用公开投影。旧已发布档案仍引用机密附件时，有公开删减版就显示它，没有则不返回封面地址。列表和详情沿用现有占位，正文档案引用卡省略不可读封面。

使用 `att://` 引用档案附件作封面时，发布会检查被引用附件当前有效的 `is_private`，机密附件拒绝发布并提示『封面不能使用机密附件，请改用公开图片或删减版！』。明确引用公开删减版可以发布，云端草稿自动保存照常。发布后才改变附件机密状态时，封面沿用上述公开投影回退，下一次发布再检查。新增发布检查待人工验收。

## 数据加载与更新

| 组合式函数 | 通知资源 | 说明 |
| --- | --- | --- |
| `useContentStories` | `content_stories:all` | 列表页、详情页的日历，以及正文里的档案引用共用同一份数据 |
| `useContentStory` | `content_story:<id>` | 详情页正文；404 时 `story` 置空，不弹提示；刷新失败时保留已读到的正文 |

机制见 `SID#0.1.DESIGN`；这两个资源的通知由发布和删除档案的事务写入 outbox，见 `1_drafts`。

## 列表页

- 排序在前端完成，默认按评分，置顶始终优先。按评分时，每组先按评分，再按 `event_dates` 拼接后的字符串倒序。切换到按时间时，每组先排无日期的档案，再按日期字符串倒序。同项按标题排序。
- 标题和说明左对齐，标题首行给右上角的访客数预留空间，后续行使用整行宽度。访客数沿用详情页口径，由列表接口一次按档案聚合。
- 置顶档案用带图钉图标的药丸标签，排在普通标签之前。无日期档案只在有标签时显示底部一行。
- 标签筛选的状态和排序方式都是页面内的 `reactive`/`ref`，不写进地址栏。非空列表始终提供排序按钮，不依赖普通标签；数据更新使已选标签消失后仍保留『清除』。
- `?view=drafts` 只对有 `full` 权限的人生效，其他人一律看到已发布列表。
- 宽屏为两列，卡片交替放进两列，所以阅读顺序是按行的。
- 列表卡片的封面铺满卡片宽度，上角沿用卡片圆角，下角与摘要直角相接。[档案卡片](../../../../app/components/MyContent/Story/Card.vue)
- 列表和详情的 `Cover.vue` 在水合时接续服务端输出的图片和低清层。直接打开时延续已经开始的呼吸周期，换封面地址时启动新一轮加载。
- 已发布档案查询尚无结果且正在请求时用骨架。首载失败时在空态位置显示带刷新图标、大号描边次要样式的『重新加载』按钮。取到数据后才显示数量和日历。后台刷新失败时保留已读到的列表。

## 详情页

- `MyContentStoryToolbar` 位于普通内容栏，提供返回按钮和右侧操作。详情页按写权限提供编辑按钮，编辑页提供删除和发布操作。
- `MyContentStoryHeader` 显示标题、封面、摘要和评分水印。高度动画容器与色带同宽，摘要文字对齐正文栏；封面加载引起高度变化时，色带两侧仍铺到视口边缘。
- `MyContentHtmlPreview` 渲染服务端返回的 STML 正文投影。档案查到但 `html` 为空时显示『暂无可显示的正文』。
- 无日期时省略页头的日期和整块『事件日历』。
- 页面标题为“蠢猪档案 - {标题}”；设置 `og:*` 和 `article:*` 元信息。以 `#` 开头的封面不作为 `og:image`。
- 正文中的文件夹链接会展开附件区里对应的文件夹，并滚动到附件区。
- 正文尚无快照时，加载期间显示转圈，临时失败显示『重新加载』并弹一次错误 Toast。自动重试期间保留失败界面，手动重试期间显示转圈。确认 404 时显示『档案不存在或已被删除』，不弹 Toast；已有正文刷新失败时保留正文并提示。

### 访客统计

[匿名新增限制](../../../../server/services/content/anonymous-visits.ts)使用 `app.content.story.anonymousVisits`。先按原主键更新已有到访，未命中才同步预留额度，插入失败、档案不存在或主键竞争落败时归还。每个来源在滚动 10 分钟内每篇最多新增 10 台设备、全站最多 30 台，滚动 24 小时内每篇最多 50 台。同一设备在多篇只占一个全站名额，按最近一次新增起算。超限或来源不可用时只返回统计。账号路径和正文查询独立。

[来源](../../../../server/lib/visit-source.ts)取 IPv4 地址或 IPv6 /64，按进程随机密钥做 HMAC，仅驻留内存。共享出口可能少计。全站设备和单篇设备记录合计最多 50000 条，满时跳过放不下的新记录，按期释放。进程重启会重置额度，多实例部署前需共享限流状态。[反代边界](../../../1_workflows/0_setup/AGENT-DESIGN.md)

公开范围、计数身份及权限排除见 [LAW 的档案详情页](LAW.md#档案详情页)。

#### 展示

页头与正文之间居中显示与页头同色的药丸。访客数以眼睛图标和数字显示在左边，并提供读屏说明。右边用 `MyUserIdentity` 显示最近一位符合条件的其他登录读者的小头像和用户名，旁边标注多久前来过。点击头像或姓名在新标签页打开个人主页，已认证的读者带站内共用的绿色认证标志。窄屏上两部分各占一行并居中。符合条件的本人到访也计入访客数。没有其他可展示的登录读者时居中显示访客数，访客数为零时收起统计。高度变化由 `MyHeightTransition` 处理。 [访客组件](../../../../app/components/MyContent/Story/Visitors.vue) · [小头像与用户名](../../../../app/components/MyUserIdentity.vue)

#### 请求与存储

详情页挂载且标签页可见时发出一次到访请求。之后用 `useSyncedData()` 在可见标签页轮询独立的只读接口，间隔由 `app.content.story.visitorPollIntervalSeconds` 配置，当前为 10 秒。预取、正文读取和统计轮询都不更新到访时间。 [轮询配置](../../../../config/app-settings.yaml)

登录按账号去重，未登录按设备 UUID 的摘要去重，签名和签发时间不入摘要。同一浏览器以未登录及登录身份分别到访时各计一次，cookie 过期、清理或无会话证明的旧 UUID 换新后也可能重新计入。授予写权限后，已有账号记录从总数和最近读者排序中一起排除。 [访客服务](../../../../server/services/content/story-visits.service.ts) · [设备身份](../../../../server/middleware/identity.ts)

`content_story_visits` 的主键是 `(story_id, visitor_key)`。`visitor_key` 是区分账号和设备的 32 字节摘要，匿名记录的 `user_id` 为空。重复到访只更新 UTC 的 `last_viewed_at`。档案或账号删除后级联清理对应记录。 [建表迁移](../../../../migrations/20261211102900_create_content_story_visits.sql)

## 事件日历

- 日历只收录有日期的档案。每篇取 `event_dates` 的最早和最晚日期，按月精度的档案画到最后一个月的月底。
- 横条按开始日期排序，颜色按顺序轮流取。悬停在一段横条上时，同一篇档案的所有横条一起高亮。
- 可翻范围：列表页是所有档案涉及的月份；传入 `highlight_id` 时是这篇档案的起止月份。
- 默认月份：传入 `initial_month` 时用它，否则用可翻范围里最晚的月份；还没有档案时用当前月份。手动翻页之后，数据再变化也不会自动跳走，只会被收回到可翻范围内。

## LAW 没写的细节

- 列表为空时显示“还没有档案~”；筛选后为空时显示“没有符合筛选条件的档案~”。
- 档案总数只在已发布视图里显示，写法是“N 份の 蠢猪档案！”。
- 筛选栏有“清除”，排序按钮显示『排序：按时间』或『排序：按评分』，分别配日历和星标。评分排序时按钮的 `aria-pressed` 为真。

## 验收标准

| 条目 | 测试 |
| --- | --- |
| STML Front Matter 的解析和报错 | [摘要校验测试](../../../../server/shared/content-story-html.test.ts) |
| 正文按阅读权限投影并渲染 | [正文投影测试](../../../../server/shared/content-html-view.test.ts) · [正文组件测试](../../../../app/components/MyContent/Html/Preview.nuxt.test.ts) |
| 列表和正文带相同的封面尺寸与 LQIP | `story.service.test.ts` 的 “includes the same public cover dimensions …” |
| 正文的版本标识按服务端的身份计算 | `story.service.test.ts` 的 “checks server viewer identity …” |
| 机密封面只给删减版，没有删减版就不给 | `cover-presentation.test.ts` 的 “uses only the redaction metadata …” |
| 档案不存在时共享空状态，不弹 404 提示 | `stories.test.ts` 的 “shares a confirmed missing story …” |
| 首载失败可从详情页重试，自动重试期间保留失败状态 | [详情页组件测试](../../../../app/pages/content/%5Bid%5D/index.nuxt.test.ts) 和 `stories.test.ts` 的 “keeps the first-load failure visible …” |
| 刷新失败时保留已读到的正文 | `stories.test.ts` 的 “keeps a readable story …” |
| 详情页操作栏与全宽页头分开，编辑页发布与删除走原有入口 | [详情页组件测试](../../../../app/pages/content/%5Bid%5D/index.nuxt.test.ts) · [编辑页组件测试](../../../../app/pages/content/%5Bid%5D/edit.nuxt.test.ts) |
| 详情页可见才记录到访，后续轮询只读取统计 | [详情页组件测试](../../../../app/pages/content/%5Bid%5D/index.nuxt.test.ts) |
| 访客表可随空库初始化或从历史库升级 | [隔离部署验证](../../../../scripts/verify/deployment.ts) |
| 排序、筛选、日历的可翻范围与默认月份 | [列表页与日历组件测试](../../../../app/pages/content/index.nuxt.test.ts) |
