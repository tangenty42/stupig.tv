# AGENT：公共框架的裁定、出入与待办

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：本板块的人类裁定、LAW 解读、落实与验证、代码出入、待办
- 旧文档：`docs-legacy/` 已于 2026-11-19 删除；本文提到的旧手册、旧台账以及“留在原文”的内容，原文都在 git tag `docs-legacy-final`
- 核对基线：2026-11-15 01:00:58 +08:00（Asia/Shanghai）；提交 `722c1cd3392cb4cdb5c8b051f3354c8e3905e355` 及未提交工作区
- 核对范围：导航、提示、时间、自动更新及首屏遮罩。浏览器回归结果见『落实与验证』，尚待目视核对的项目见『待办』
- 实现设计：[SID#2.0.AGENT-DESIGN](AGENT-DESIGN.md)
- 2026-12-27 按[本次基线](../../AGENT.md#2026-12-27-历史清单与领域记录)静态核对时间、全局查询与界面反馈，历史验收沿用原记录。

## 人类裁定

| 日期 | 原话或要点 | 落实 |
| --- | --- | --- |
| 2026-11-15 | 草稿『还没定的事』“只有 3 要写，1、2、4 不管” | Esc 清掉所有提示写进 LAW。其余三条不进 LAW、保持现状，记在 AGENT-DESIGN 的『LAW 没写的细节』 |
| 2026-11-15 | 切页时 Logo 转圈、面包屑变淡 | 算细节，保持现状 |
| 2026-11-15 | 退出登录到刷新之间只弹告别提示 | 保持现状 |
| 2026-11-15 | 首次访问先按 UTC 渲染，水合后切本地时区 | 保持现状 |
| 2026-11-15 | 人类写了正式 [LAW](LAW.md)，状态 DONE | LAW 草稿已删除 |
| 2026-11-15 | 删除确认框标明是快照：“可以，改代码吧” | 已改，见『落实与验证』 |
| 2026-11-19 | 统一各种错误输入对校验原文和取消操作的提示 | [error_message()](../../../app/utils/error.ts) 保留各类输入取消息的顺序，统一在取到消息后转换 |

没有待答复的问题。

## LAW 解读

- **『自动更新』的快照例外**：“已强调是某个时间点的判断快照”读作界面上有文字写明，光是数据只读一次不算。删除确认框因此加了一句说明。
- **『提示和确认』的两种方式**：一步即可确认的用气泡，需要先展示检查结果的用对话框。这是现状的归纳，LAW 没有规定哪种操作用哪种。
- **『错误处理』的“告知用户”**：弹提示或在相应位置显示都算。401 不弹提示，因为退出登录本身就是告知。
- **『时间』的“及时更新”**：读作每秒更新一次当前时间，“几分钟前”这类说法随之变化。

## 落实与验证

| 改动 | 验证 |
| --- | --- |
| [DeleteImpact.vue](../../../app/components/MyContent/DeleteImpact.vue) 在检查完成后加一行小字“以上为打开此框时的检查结果。”；检查中、检查失败时不显示 | [DeleteImpact.nuxt.test.ts](../../../app/components/MyContent/DeleteImpact.nuxt.test.ts) 新增一条，`vitest run --config vitest.component.config.ts` 该文件 4 条通过；eslint 无报错。没有在浏览器里看过 |

2026-11-19 补齐[验收表](AGENT-DESIGN.md#验收标准)的五个空项。联系页面包屑与标题、水合完成后主动移除遮罩已有 E2E。新增用例阻止浏览器加载应用脚本，核对遮罩先显示并在 15 秒后自行退场。

2026-11-24 首屏改为等 Nuxt 水合完成再揭开页面。站内换页使用页面根元素的淡出和淡入。独立 Chromium 使用实际 NuxtPage 运行时和应用样式核对了慢页加载、退场中再次导航、同页参数变化和减少动态效果。内联首屏遮罩另验证了明暗模式和超时释放。26 项组件测试、lint 和类型检查通过。应用 E2E 在连接本地 MySQL 时收到 `EACCES`。

2026-11-25 复核顶栏与公共弹窗。完全收起的 Logo 通过 `visibility: hidden` 退出键盘导航。应用组件测试覆盖滚动到达 80 px 和回到顶部的切换。独立 Chromium 核对了 Tab 会跳过隐藏的 Logo。组件测试也覆盖提交或锁定时从 X、遮罩及 Esc 关闭弹窗的行为。

| 本次检查 | 结果 |
| --- | --- |
| `pnpm exec vitest run app/utils/error.test.ts app/composables/useMyConfirm.test.ts app/composables/useTrpcClient.test.ts` | 3 文件 25 项通过。修复前，H3 校验原文和字符串／H3 两类取消提示共 3 项失败。确认气泡用真实按钮点击，核对弹出时机与定位目标 |
| `pnpm exec vitest run --config vitest.component.config.ts` | 20 文件 97 项通过，其中包含根组件按 Esc 清掉全部提示的测试 |
| 框架 E2E 的本地检查 | 当次在启动阶段连接本机 MySQL（127.0.0.1:3306）遇到 `EACCES`，未进入浏览器用例。后续结果见[框架 E2E 的 CI 复验](#2026-12-11-框架-e2e-的-ci-复验) |

### 2026-12-06 应用版本更新提示

人类确认版本更新提示已成功验收。 [实现说明](AGENT-DESIGN.md#应用版本更新) · [既有浏览器回归](../../../tests/e2e/app-version-update.spec.ts)

### 2026-12-11 框架 E2E 的 CI 复验

PR #122 的 CI 日志确认，原定向检查涉及的 4 个文件在隔离 Chromium 环境中共运行 6 个用例，全部通过。分片 1 通过账号生命周期用例。分片 3 通过首屏遮罩超时释放、主页水合及联系页导航、路由转场、减少动效与锚点导航，以及页面水合后主动移除遮罩的 5 个用例。 [分片 1](https://github.com/tangenty42/stupig.tv/actions/runs/48730578270/job/149798704470) · [分片 3](https://github.com/tangenty42/stupig.tv/actions/runs/48730578270/job/149798704437)

## 代码与 LAW 的出入

逐节对照后没有发现未处理的出入。审阅 LAW 时发现的三处已处理：确认方式补了对话框、错误处理放宽为“告知用户”（两处由人类改 LAW），删除确认框改了代码。

## 其他出入

1. **主动退出与登录失效分开处理。** [旧版 `logout()`](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/composables/useAuth.ts#L65-L87) 也处理 401，退出请求失败时仍清理本地身份。现行 [useAuth().logout()](../../../app/composables/useAuth.ts) 用 `$fetch` 主动请求 `auth.logout`。按 2026-12-27 裁定，主动退出收到 401 时清理该次登录，断网或其他错误时保留当前登录并提示重试。只有成功退出才显示告别。普通请求收到 401 时，[tRPC 客户端](../../../app/composables/useTrpcClient.ts#L137)核对请求发出时的 UID 和登录代次。两者都与当前登录一致才调用 `handle_session_expired()` 清理本地状态，避免再次请求退出时误退新会话。
2. **退出提示的实际显示时机。** 告别提示随 `onNuxtReady` 调度，整页刷新可能先完成。2026-11-25 修复 UI-B02 后，Toast 抑制按 Nuxt 应用实例存放，只在浏览器的退出流程启用。本页和跨标签退出都绕过 Nuxt 的短时间刷新防重。

## 待办

[全站待办](../../TODO.md)维护框架验收的进度。相关用例与核对点如下。

| 场景 | 核对点 |
| --- | --- |
| 删除确认框 | 核对说明小字在明暗主题下的位置和颜色 |
| 初次访问、客户端导航与焦点 | 在慢加载、取消导航、请求失败和减少动态效果下检查首屏遮罩、切页渐变、骨架屏、焦点及读屏顺序。比较首次失败、真实空数据、已有快照刷新失败和恢复 |
| 反馈和身份切换 | 检查长提示、连续失败只提示一次、错误恢复、确认框忙时关闭限制、跨标签退出与已打开弹窗中撤权。区分关闭和有业务含义的取消 |
| 应用更新 | 普通页面和两类编辑页分别触发版本更新，覆盖保存阻塞、上传待确认、下载期间继续输入、就绪检查失败与恢复。按[版本更新](AGENT-DESIGN.md#应用版本更新)判断是否能安全刷新 |

### 文案与交互复核

按[早期全站场景](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L19-L73)和[公共组件](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L232-L245)逐类对照现行界面，记录屏幕实际文案、变量替换实例、触发条件和呈现结果。图形、辅助名称和可见文字分开核对。检查全角标点、成对引号、句尾及省略号「……」。按钮和结果提示沿用同一操作名，失败后说明可以如何恢复。已有明确成功反馈时，按各领域裁定决定是否再提示。

[批次 10 裁定](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1227-L1247)已确认权限名称保留中点、管理员徽章用「管理员·大权独揽」、系统和浏览器用 ` - ` 分隔，管理操作用「设为管理员」，草稿用「保存」。其他新增或语义不清的中点、文案仍交人类审核。关闭和取消同义时只保留一个入口，提交中拦住关闭按钮、遮罩和 Esc，保留业务需要的独立取消。详见[原裁定与弹窗记录](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1256-L1279)。

[2026-11-26 收尾](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1249-L1254)记录了当时的 2,632 项单测、441 项工具测试、250 项组件测试通过和 1 项工具测试跳过。原批次另有[加载失败复核](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1169-L1176)和[骨架与弹窗验收](https://github.com/tangenty42/stupig.tv/blob/5bbbf7363d7355dc009bcb423901ad65a89dceee/docs/TMP-UI-AUDIT.md#L1219-L1226)。版本刷新已上线，未提交弹窗与更新的协作仍[暂缓](../../TODO.md#暂缓)。

## 传统与工作经验

- 首屏遮罩做成内联脚本，是因为它要在任何 JS 包加载前就盖住页面；15 秒兜底防止水合失败时遮罩永远不走。
- 明暗模式的服务端渲染只读 cookie，不读系统偏好，因为服务端拿不到；所以切换按钮也不提供“跟随系统”。
- 提示要等 `onNuxtReady` 再弹，否则水合期间弹出的提示会造成 mismatch。
- 确认气泡的定位自己算，因为 PrimeVue 4.5 只在点击文档时才重新对齐。

## 旧资料去向

2026-11-19 核对。`docs-legacy/modules/` 没有专讲导航栏和提示的手册。

| 来源 | 去向 |
| --- | --- |
| 旧同步手册（`docs-legacy/modules/realtime.md`）『SSR 与多标签登录』 | `SID#0.1.DESIGN`『SSR 与水合』；时区和时钟在 AGENT-DESIGN『时间』；跨标签登录退出归 `SID#2.1` |
| 旧同步手册『轮询的使用范围』 | AGENT-DESIGN『自动更新』；各轮询周期与 `config/app-settings.yaml` 一致。草稿命令串行与保存节流归 `SID#2.4.1` |
| 旧同步手册『同步链路』『两类发布方式』 | 归 `SID#0.1.DESIGN`『数据更新』和 `SID#2.5` |

## 文档、注释和遗留代码盘点

- 核对基线：2026-12-04 22:30:31 +08:00（Asia/Shanghai），提交 `52c936a0b2be980360c4834d95adfd517779b182`，不含未提交改动。
- 核对范围：对照 LAW 与 AGENT-DESIGN，抽查根组件、导航与遮罩、Toast 与确认、时区、tRPC、版本探测和数据更新。核对应用与测试的自动导入声明、插件启动、配置、脚本及测试引用。本轮依据静态证据，未启动应用。
- 清理任务见[全站待办](../../TODO.md)。

| 事项 | 现状与影响 | 可采用的表述或验证依据 |
| --- | --- | --- |
| 心跳说明的范围过宽 | [原说明](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/docs/2_domains/0_framework/AGENT-DESIGN.md#L121)写『没有任何请求』，容易误判哪些请求能推迟心跳。**已更新（2026-12-08）。** [自动更新](AGENT-DESIGN.md#自动更新)已限定为经 `useTrpcClient` 发出的请求，含头像上传。 | [tRPC 请求](../../../app/composables/useTrpcClient.ts#L83)和[头像上传](../../../app/composables/useTrpcClient.ts#L170)都调用 `stamp_request_activity()`。[心跳判断](../../../app/composables/useTrpcClient.ts#L250)要求距上次请求至少 4 秒，实际间隔随共用时钟调度。[版本探测](../../../app/features/app-update/browser.ts#L16)和 [useAuth().logout()](../../../app/composables/useAuth.ts) 直接用 `$fetch`，不计入这段时间。 |
| 同步查询的注释混淆资源键和查询键 | [`immediate` 原注释](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/composables/useSyncedData.ts#L10)写资源变化会取数，调用方可能漏掉影响请求参数的查询键。**已更新（2026-12-08）。** [现行注释](../../../app/composables/useSyncedData.ts#L10)区分了查询键变化和仅移动资源订阅。 | 开启 `immediate` 时，首次订阅或查询键改变后，[`start_subscription()`](../../../app/composables/useSyncedData.ts#L314) 仅在查询尚无数据时取数。查询键不变时只用 [`set_resources()`](../../../app/composables/useSyncedData.ts#L329) 调整订阅，收到通知后仍会刷新。 |
| `get_last_trpc_request_at()` 可删除，`get_trpc_error_status()` 可改私有 | 盘点时已搜索显式和自动导入、测试、脚本及字符串入口，前者只见于[原定义](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/composables/useTrpcClient.ts#L65-L67)及 `.nuxt/imports.d.ts` 等生成声明。**已核对（2026-12-08）。** #102 已删除前者。现由 [`http_error_status()`](../../../app/utils/error.ts#L31) 统一取状态码，供 [`normalize_error()`](../../../app/composables/useTrpcClient.ts#L127)、`useApi` 和主动退出共用。 | 生成声明提供自动导入候选，删除 getter 后应重新生成并检查类型。保留时间戳写入与心跳读数、错误状态提取及[请求回归](../../../app/composables/useTrpcClient.test.ts)。 |
| `QueryClient.invalidate_all()` 的仓内调用仅见单测 | 盘点时只有[原定义](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/utils/sync/query.ts#L322-L326)和[专属测试](https://github.com/tangenty42/stupig.tv/blob/fb379525dcb6fcdf71758d59ef9be46aa4db501f/app/utils/sync/query.test.ts#L346-L359)引用该方法。**已核对（2026-12-08）。** #103 已移除二者。现有[回归用例](../../../app/composables/useSyncedData.test.ts#L130)通过实际入口验证无订阅查询在身份变化后丢弃在途旧结果。 | [同步插件](../../../app/plugins/data-sync.client.ts#L22)经 [`invalidate_unsignalled_queries()`](../../../app/composables/useSyncedData.ts#L47) 调用 `invalidate_without_subscription()`。已有订阅的查询由 [`refresh_identity()`](../../../app/composables/useDataSync.ts#L619) 通知刷新。[验证码冷却](../../../app/components/MyFormField.vue#L198)按查询键前缀失效。 |

档案页面迁到 `/story` 后，旧草稿跳转页已按裁定退役。[草稿卡片用例](../../../tests/e2e/content-draft-cards.spec.ts#L32)直接访问 `/story?view=drafts` 并核对当前地址。

[`@teages/nuxt-legacy`](../../../nuxt.config.ts#L225) 和 [`legacy.vite` 配置](../../../nuxt.config.ts#L419)仍启用。[历史浏览器验收裁定](../../1_workflows/2_test/AGENT.md#已知边界与既有决定)暂停扩展覆盖，保留构建分支和 [`test:e2e:legacy`](../../../package.json#L47) 等测试入口。

LAW 对两类边界可结合既有人类裁定复核。[导航栏条文](LAW.md#导航栏)称『每个页面』。未知地址沿用 Nuxt 自带报错页，且[人类已确认不用制作自定义报错页](../2_pages/AGENT.md#1-不存在的网址显示什么)。如需把范围写清，可用『各常规页面顶上都有』。[自动更新条文](LAW.md#自动更新)与控制台异常明细的按需手动模式之间的边界，参见[控制台盘点](../3_admin/AGENT.md#文档注释和遗留代码盘点)。
