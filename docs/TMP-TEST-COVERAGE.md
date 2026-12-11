# TMP：关键流程测试覆盖审查清单

- 本文档状态：DONE
- 覆盖范围：草稿、上传、权限和更新提示四条关键流程的端到端、服务端单测、路由测试、组件与特性测试
- 初次静态核对基线：2026-12-08，`main` 的 `ea641eda`。下文沿用当时的行号
- 最新复核基线：2026-12-11，`main` 的 `f51fc2e8`。对照已合并改动、后续 CI 日志与现行调用路径
- 判定依据：[测试编写](1_workflows/2_test/AGENT-DESIGN.md#编写与定向运行)
- 收尾记录：[关键流程测试覆盖](1_workflows/2_test/AGENT.md#关键流程测试覆盖)
- 排除范围：有意冻结的历史测试 `content_attachment_markdown`、`content_folder_markdown`、`app/features/content/markdown/editor/language.test.ts`、`lint-legacy.test.ts`

## 填写与处理约定

- 第 1 节只记录必须留在端到端的场景与理由，不安排改动。
- 第 2–6 节是需要处理的条目，每条写「现状｜建议｜状态」。状态先记 `☐ 待处理`，处理后改 `☑ 已处理` 并补验证方式；只改了一部分的记 `◐ 部分处理`；核对后确认不该改的记 `☑ 已核对，保留现状` 并写明理由；需要人类取舍的记 `⏸ 待裁定`。
- 第 7 节记录已核对后不成立的说法，避免后续重复核对。
- 本清单只记录有源码或测试证据的项。通过记录以对应的批次、命令和 CI 为准。

## 2026-12-11 主线复核

关键流程测试改动已由 #115 合入。#116 退役旧文件夹图片盘点命令及其专属测试。最新 #126 修复等价正文反复更新预览的问题，复跑 `Preview.nuxt.test.ts` 的 23 项组件测试通过。 [关键流程测试](https://github.com/tangenty42/stupig.tv/pull/115) · [旧盘点命令退役](https://github.com/tangenty42/stupig.tv/pull/116) · [STML 预览修复](https://github.com/tangenty42/stupig.tv/pull/126)

PR #122 的浏览器 CI 实跑 `app-version-update.spec.ts`（2 项）、`content-upload-preparation.spec.ts`（1 项）和 `content-draft-tabs.spec.ts`（1 项），均通过。对应 DUP-05、DUP-09、IMPL-03、NOOP-01 和 NOOP-02。 [CI 日志](https://github.com/tangenty42/stupig.tv/actions/runs/48730578270)

本批补齐了正常关页、更新提示触发和存量授权拒绝回归，更新按钮改用可访问的草稿操作组定位。48 项处理或保留结论见下文。

## 1. 必须留在端到端

### 1.1 草稿

- **E2E-D01 租约到期接管**　`tests/e2e/content-draft-expiry.spec.ts`。依赖真实时钟与真实租约过期，替换时钟后无法验证接管时序。保留。
- **E2E-D02 跨标签交接**　`tests/e2e/content-draft-tabs.spec.ts`，用 `tests/support/e2e-browser.ts` 的 `set_page_visibility` 切换可见性。真实多标签与可见性是唯一观察点。保留。
- **E2E-D03 真实丢包重放**　`tests/e2e/content-draft-lost-response.spec.ts`。保留。
- **E2E-D04 机密正文不外泄**　`tests/e2e/content-draft-confidentiality.spec.ts`，覆盖 SSR HTML、`localStorage`／`sessionStorage` 与 401／403 响应体。保留。
- **E2E-D05 发布不改主版本**　`tests/e2e/content-cloud-draft.spec.ts`。保留。
- **E2E-D06 舍弃草稿全流程**　`tests/e2e/content-draft-discard.spec.ts`，覆盖舍弃已绑定草稿回到主版本、舍弃未发布草稿（取消保留、确认后跳 `/content`、`getDraft` 返回 404、未发布草稿列表不再出现）。保留。

### 1.2 上传

- **E2E-U01 真实分片 PUT 与续传**　`tests/e2e/content-upload-resume.spec.ts:17` 拦截 `https://e2e.oss.invalid/**` 记录分片号；错文件被拒且已确认分片不重传。应用层单测只替换 `ali-oss`，不产生真实 PUT，SDK 签名头与跨域预检只有这里能暴露。保留。
- **E2E-U02 取消与中断的真实时序**　`tests/e2e/content-cancel.spec.ts:13` 在 PUT 中途 abort，`:26` 断言服务端 `content.cancelUploadSession` 回执。保留。
- **E2E-U03 准备阶段不读字节**　`tests/e2e/content-upload-preparation.spec.ts` 用 `Blob.prototype.slice` 计数断言受理前读取为 0。保留。
- **E2E-U04 目录选择器权限失败后重选**　`tests/e2e/content-upload-picker.spec.ts:9-13` 让 `showPicker` 抛 `NotAllowedError`。保留；真实系统权限弹窗记为已知边界，暂不安排人工验收（2026-12-08）。
- **E2E-U05 选择器返回时编辑器只读、粘贴上传期间保持可写**　`content-upload-picker.spec.ts:52,62` 与 `content-upload.spec.ts`。保留。
- **E2E-U06 超大图片受理前闸门**　`tests/e2e/content-image-upload-gate.spec.ts:16,20`，用真实 8193×1 PNG 断言未发出受理请求。保留。

### 1.3 权限

- **E2E-P01 受限页面真实路由拦截**　`tests/e2e/pages-restricted.spec.ts`，匿名与普通用户进 `/admin`、`/content/new/edit`、`/content/{id}/edit` 被重定向到 `/`，且 `admin.listUsers`、`admin.getStorageAuditFindings`、`profile.updateBirthday` 返回 401／403。`app/middleware/require-admin-auth.ts` 与 `require-content-draft-auth.ts` 只在真实路由里执行 `navigateTo('/')`，组件测试刻意放行管理员，拒绝路径没有单测。保留。
- **E2E-P02 权限变更与强制退出经真实 MQTT 跨浏览器传播**　`tests/e2e/account-sync.spec.ts` 第一个用例，独立 browser context、真实 cookie 隔离与 WS 帧。保留。
- **E2E-P03 封禁后全部设备下线且不能登录**　`tests/e2e/account-sync.spec.ts` 第二个用例，需要真实 401 → `useTrpcClient` → `useAuth.logout()` → 重载的完整链路。保留。
- **E2E-P04 通知丢失时的可见轮询收敛与隐藏页不轮询**　`tests/e2e/account-sync.spec.ts` 第三个用例，用 `reader.clock` 与 `set_page_visibility`。保留。
- **E2E-P05 同浏览器另一标签页随退出登录**　`tests/e2e/accounts-lifecycle.spec.ts`。保留。
- **E2E-P06 控制台视图切换、旧链接兼容与列表轮询／隐藏暂停**　`tests/e2e/admin-views.spec.ts:344-363`。保留。
- **E2E-P07 机密内容的 SSR、浏览器存储与越权响应不泄漏**　`content-draft-confidentiality.spec.ts` 与 `content-private-projection.spec.ts`。保留。

### 1.4 更新提示

- **E2E-A01 整页替换后地址保持**　`tests/e2e/app-version-update.spec.ts` 用 `/contact?from=update#details` 断言路径、查询与哈希不变；真实整页替换无法用替身验证。保留。
- **E2E-A02 编辑页失败现场保留与『留下』默认聚焦**　同一文件第二个用例，`route.abort` 制造草稿保存失败后断言焦点落位与正文仍在。保留；已裁定不下沉到组件测试（2026-12-08）。
- **E2E-A03 重试后整页重载并回填云端草稿**　同一文件，跨更新提示与草稿两个模块的真实链路。保留。
- **E2E-A04 `online` 事件触发复查**　同一文件，`browser.ts` 的监听接线没有单测可承接。保留。
- **E2E-A05 匿名与登录两种身份面**　同一文件两个用例分别覆盖。保留。

## 2. 重复规则验证

- **DUP-01 控制台读接口的 401／403 与「只读者不能改用户」**　现状：`server/trpc/router.test.ts`（findings 与 background status 两处）、`server/trpc/routers/admin.test.ts`（逐个变更过程 FORBIDDEN）、`server/services/auth-guards.service.test.ts` 的 `resolve_operate_target`、`server/shared/permissions.test.ts` 纯函数、`pages-restricted.spec.ts` 真实 HTTP。核对结论：`router.test.ts` 的两处是不同过程各自的 401／403 与未调用断言，`admin.test.ts` 已是紧凑循环并断言未触库，再收敛会丢掉过程级接线。状态：☑ 已核对，保留现状（2026-12-08）。
- **DUP-02 存量 full 控制台授权对非管理员无效**　现状：`server/shared/permissions.test.ts`、`auth-guards.service.test.ts`、`server/trpc/routers/admin.test.ts`、`server/services/admin-filter.test.ts`、`server/services/profile.service.test.ts` 共 5 处。核对结论：`permissions.test.ts` 是规则本体，其余四处是四个不同调用点（路由过程、`resolve_operate_target`、筛选编译、主页可见性）各自验证规则生效；删除会失去「该调用点没有绕过规则」的保障。状态：☑ 已核对，保留现状（2026-12-08）。
- **DUP-03 只读控制台读者可见手机号、可按手机号筛选**　现状：`server/trpc/routers/admin.test.ts`、`server/services/admin-filter.test.ts`、`server/services/profile.service.test.ts`。核对结论：三层分别是路由返回、筛选字段开放与主页可见性，`admin.test.ts` 已只断言返回结果含手机号。状态：☑ 已核对，保留现状（2026-12-08）。
- **DUP-04 构建 ID 变化才提示**　现状：`app/features/app-update/prompt.test.ts`、`server/api/hooks/app-version.get.test.ts`、`app-version-update.spec.ts` 三层。核对结论：单测管规则、服务端单测管就绪门禁与同构建不查账本、端到端管真实加载后提示出现与不出现；三层各自可观察，删掉端到端的初始隐藏断言会丢掉「同构建加载不提示」这一用户可见行为。状态：☑ 已核对，保留现状（2026-12-08）。
- **DUP-05 就绪复核失败时保留现场**　现状：`prompt.test.ts` 断言错误文案与未调用 `refresh`，E2E 断言同一文案与地址未变。建议：E2E 改为断言 `role="alert"` 可见与地址未变，删掉重复的文案匹配。状态：☑ 已处理（2026-12-08，端到端改为断言警告可见，文案由 `prompt.test.ts` 锁定，ESLint 通过。2026-12-11，#122 CI 中该用例通过）。
- **DUP-06 `.good` 标记与路径归一化**　现状：`server/shared/content-markdown.test.ts`、`app/features/content/uploads/store.test.ts`、`server/services/content/upload-publication.service.test.ts` 三处都有相关断言。核对结论：原建议不成立。`store.test.ts` 断言客户端在发送前把扩展名归一化（`.PNG`→`.png`），`upload-publication.service.test.ts` 断言服务端受理时对直接与继承的 `.good` 声明再归一化，共享函数单测管规则本身；三层各管一段，不是同一断言。状态：☑ 已核对，保留现状（2026-12-08）。
- **DUP-07 图片编辑意图标记 `image_overwrite`／`image_save_as`**　现状：`server/services/content/upload-session.service.test.ts`（4 处）与 `upload-publication.service.test.ts`（5 处）各断言一遍。核对结论：`upload-session.service.test.ts` 测的是 `get`／`list` 的投影，`upload-publication.service.test.ts` 测的是 `begin_upload_batch` 响应的投影，两个入口各自面向调用方。状态：☑ 已核对，保留现状（2026-12-08）。
- **DUP-08 完成后不再 adopt**　现状：`app/features/content/uploads/sync.test.ts` 与 `store.test.ts` 各断言一次。核对结论：`sync.test.ts` 的用例命题就是「不发起 adopt」，`store.test.ts` 覆盖的是暂停与重置时的收敛，两者不同层、不同场景。状态：☑ 已核对，保留现状（2026-12-08）。
- **DUP-09 请求体不含 `sha256`**　现状：`tests/e2e/content-upload-preparation.spec.ts` 断言 `JSON.stringify(input)` 不含 `sha256`，`app/features/content/uploads/store.test.ts:70` 断言条目无该字段。建议：删掉字段名断言，保留「未读取文件字节」；不入请求体由 schema 保证。状态：☑ 已处理（2026-12-08，两处字段名断言已删。`content-upload.ts` 的 entries 是 `z.strictObject`，回归会表现为整批被拒。`store.test.ts` 63 例与 ESLint 通过。2026-12-11，#122 CI 中该端到端用例通过）。
- **DUP-10 伪造 URL 拒绝矩阵**　现状：`server/lib/esa.test.ts:54-80`（签名层）与 `server/services/content/edge-read.service.test.ts`（服务层）各一份，且已漂移——后者多出「重复 `access` 参数」与 `%61ccess=` 编码两个变体。建议：只在 edge-read 保留后两个（服务自身的规范化），hostname 与伪造 `access` 的变体交回 `esa.test.ts`。状态：☑ 已处理（2026-12-08，edge-read 只留无授权签名、重复 `access` 与 `%61ccess=` 编码三个变体，签名层拒绝交回 `esa.test.ts`；20 例通过）。

## 3. 照抄源码步骤的单测

- **2026-12-08 更正**：本节原判断把判定规则里「一般页面测试不绑定私有变量名或模板字符串」套到了服务端单测上。规则同时要求替换数据库边界后断言事务结果，而发给边界的 SQL 与参数就是事务结果本身，所以本节条目全部保留现状，各条写明理由。

- **SRC-01 草稿服务断言 SQL 文本与位置参数**　现状：`server/services/content/draft.service.test.ts` 断言 `toEqual([crlf, 0, 7, 1, crlf, id])`、`toEqual(['main', 2, 1, 7, 1, id])`、`toContain('WHERE (story_id IS NULL OR unpublished_changes = 1) ORDER BY updated_at DESC, id DESC')`、`not.toMatch(/\bLIMIT\b/)`、`toContain('d.markdown = s.markdown')`、`ROLLBACK TO SAVEPOINT draft_effects`。核对结论：夹具按 SQL 前缀路由，但 `row`／`main` 已是状态对象；参数与片段断言表达的是「写入哪一版修订、保留 CRLF、发布时从主版本复制」这些事务结果，删掉会失去写入内容的验证。状态：☑ 已核对，保留现状（2026-12-08）。
- **SRC-02 上传会话与生命周期测试用 SQL 前缀搭假库**　现状：`upload-session.service.test.ts`、`upload-lifecycle.service.test.ts` 对「未发出某类 SQL」做断言（`/^(?:INSERT INTO|UPDATE) content_transfer_parts/` 为 false、`sql.includes('SET status = \'verified\'')`、`every(([sql]) => sql.startsWith('SELECT'))`）；`upload-session.service.test.ts` 还断言 SQL 含 `status IN (...)`、`expires_at > CURRENT_TIMESTAMP(3)`、不含 `actor_id =`。核对结论：「未发出某类 SQL」表达的是没有写入，夹具对未识别的语句直接抛错，等于第二道防线；删除后写入内容与顺序不再被验证。状态：☑ 已核对，保留现状（2026-12-08）。
- **SRC-03 上传仓储与收尾测试断言查询形状**　现状：`upload-session.repository.test.ts` 断言 `/^SELECT /` 与参数 `[attempt.id, session.id]`；`transfer-session.repository.test.ts` 断言 `SET status = 'verified'` 的参数 `['object','version',null,attempt]`；`upload-lifecycle.service.test.ts` 与 `image-attempt-cleanup.service.test.ts` 用 `! sql.startsWith('DELETE')` 表达「只登记退役」。核对结论：仓储函数的返回值只有拒绝或完成，没有可观察状态，SQL 与参数就是它的事务结果；`! sql.startsWith('DELETE')` 表达「只登记退役、不删对象」。状态：☑ 已核对，保留现状（2026-12-08）。
- **SRC-04 图片任务测试断言 SQL 与位置参数**　现状：`upload-image.service.test.ts` 断言 SQL 含 `j.status = 'cancelled' AND j.error_code = 'image_animated_plain'` 与 `j.status NOT IN ('completed', 'cancelled')`；`image-job.service.test.ts` 断言退役 INSERT 的 7 个位置参数逐位相等；`background.service.test.ts` 断言 `toEqual([100])`、`toEqual(['7','old'])`。核对结论：job 状态由假库按 SQL 返回，扫描条件与退役登记参数就是事务结果。状态：☑ 已核对，保留现状（2026-12-08）。
- **SRC-05 附件读取测试手写生产哈希输入**　现状：`server/services/content/attachment-access.service.test.ts` 用 `digest(['etag','content/att/key','public',0,'aliyun','v1',...])` 与 `digest([[11,'1',previous_version,'raw','photo.webp','photo.jpg',null,null,null,link_version_seed]])` 复刻 `attachment-access.service.ts` 里 `dependencies.set(...)` 的字段顺序。核对结论：原建议不成立。这是历史链接兼容测试——手写摘要是旧字段顺序的规格，改用生产函数会让测试失去意义。状态：☑ 已核对，保留现状（2026-12-08）。
- **SRC-06 管理路由与服务断言 SQL 片段与参数**　现状：`server/trpc/routers/admin.test.ts` 断言 `toContain('FROM users u WHERE')`、`toEqual([1, 'ali%'])`、`toEqual([16, 1, 'ali%', '10', '10'])`、`toContain('ORDER BY u.id DESC')`；`server/services/admin.service.test.ts` 断言整条 `'UPDATE users SET is_admin = ?, permissions = IF(?, NULL, permissions) WHERE id = ?'` 与 `[1, 1, 7]`、`'UPDATE users SET is_banned = 1 WHERE id = ?'`。核对结论：`admin.service` 的更新语句用了 MySQL 的 `IF()`，无法换成 SQLite 行状态断言；路由层的参数与排序断言同时覆盖了分页绑定与计数查询不带排序。状态：☑ 已核对，保留现状（2026-12-08）。
- **SRC-07 鉴权与会话测试断言表名与 SQL 片段**　现状：`auth-guards.service.test.ts` 断言 `stringContaining('FROM user_login_session_tokens')` 与 `['hash-of-token']`；`auth.service.test.ts` 断言 `toContain('TIMESTAMPADD(DAY, 1, UTC_DATE())')` 与 `'(identity_token = ? OR phone = ?)'`；`session.service.test.ts` 断言 `'(id <=> ?) AS is_current'`、`not.toContain('token_hash')`、`'expires_at = NOW() + INTERVAL ? DAY'`、`LIMIT ${limit}` 与 `id NOT IN`。核对结论：表名与片段表达的是「按令牌哈希查代次表」「`is_current` 由会话编号算出且不读令牌哈希」，属于边界上的事务结果；`session.service.test.ts` 的假库从 SQL 读比较方向与 `LIMIT` 是有意设计。状态：☑ 已核对，保留现状（2026-12-08）。

## 4. 写死组件内部实现的断言

- **IMPL-01 组件测试直接调内部方法**　现状：`app/components/MyContent/Attachment/List.nuxt.test.ts` 用 `wrapper.vm as unknown as { pick_files, pick_folder }`；`MyContent/Markdown/Editor.nuxt.test.ts` 读 `editor_mode`；`MyContent/Markdown/EditorUsage.nuxt.test.ts` 调 `wrapper.vm.validate()`；`MyAdmin/RunDetails.nuxt.test.ts` 调 `wrapper.vm.showStorage()`。核对结论：原判断不成立。`List.vue:359`、`Editor.vue:405`、`RunDetails.vue:142` 都用 `defineExpose` 把这些成员作为对外接口（`edit.vue` 直接用 `markdown_editor?.editor_mode` 与 `validate()`），组件测试调用的正是父组件可达的入口。状态：☑ 已核对，保留现状（2026-12-08）。
- **IMPL-02 组件与端到端断言类名、图标名与布局**　现状：`tests/e2e/admin-views.spec.ts` 断言 `.my-height-transition`、`.card`、`.p-toast`、`.p-paginator`、`.p-autocomplete-input` 与布局几何，并用 `satisfies Awaited<ReturnType<typeof get_background_status>>` 构造样本；`MyAdmin/RunIssues.nuxt.test.ts` 断言 `.card`、`.my-height-transition` 与图标 `name` 属性；`MyAdmin/RunView.nuxt.test.ts` 断言 `.badge` 的 `badge-error`／`badge-error-outlined`；`MyAdmin/UsersView.nuxt.test.ts` 断言 `.admin-user-card`、`.form-error` 与 `closest('.my-height-transition')?.parentElement`。核对结论：高度过渡与布局几何（`.my-height-transition`、`.card` 计数与 `getBoundingClientRect`）断言的是动画与布局结果，没有可访问等价物；`.badge` 的 `badge-error`／`badge-error-outlined` 与图标 `name` 断言的是主题变体与图标身份，改成可访问断言需要组件先提供对应文案或角色；`.p-toast`、`.p-paginator`、`.p-autocomplete-input`、`.admin-user-card`、`.form-error` 只作范围限定，未逐个确认是否存在带可访问名的等价容器，改动还要与端到端一起验证。状态：☑ 已核对，保留现状（2026-12-08，本轮不改；如要改需先做组件源码改动）。
- **IMPL-03 端到端依赖内部行键与动画类名**　现状：上传各例使用 `[data-row-key^="node:"]`、`[data-row-key^="preparing:"]`、`.animate-spin`、`.editor-attachments-pane`；`content-draft-tabs.spec.ts` 直接用 `.cm-line`，而 `tests/support/e2e-browser.ts` 已有 `editor_text()` helper。核对结论：剩余三项没有可访问替代——附件行是 `app/components/MyContent/Attachment/Card.vue` 的纯 `div`（只有 `tabindex`，没有角色或可访问名），`data-row-key` 是区分节点行与准备行的唯一稳定句柄；`.editor-attachments-pane`（`Editor.vue`）同样没有角色或可访问名，只用来把「添加」限定在附件面板；准备失败行里的加载图标是 `MyIcon` 加 `animate-spin`，没有角色或标签。状态：☑ 已处理（2026-12-08，`content-draft-tabs.spec.ts` 三处 `.cm-line` 已改用 `tests/support/e2e-browser.ts` 的 `editor_text()`；其余三项保留现状，要改需先给行、面板与加载图标补角色或可访问名，属源码改动）。
- **IMPL-04 端到端断言埋点阶段名**　现状：`tests/e2e/content-upload.spec.ts` 断言 `performance.getEntriesByType('measure')` 的 `content.upload.*` 阶段名，同批阶段名已在 `upload-timeline.test.ts` 单测覆盖。核对结论：断言列出的是各阶段在真实链路上确实发生（字节返回、封口、采纳、DOM 更新、总计），不只是命名规范；删掉会失去端到端的阶段完整性验证，埋点命名本身由 `upload-timeline.test.ts` 覆盖。状态：☑ 已核对，保留现状（2026-12-08）。
- **IMPL-05 端到端依赖 DOM 父子结构定位**　状态：☑ 已处理（2026-12-11）。编辑页把更新和舍弃按钮放在名为「草稿操作」的可访问组内。端到端按组和按钮定位，验证普通与全屏模式的入口、刷新失败时保留正文以及重试成功。 [更新提示回归](../tests/e2e/app-version-update.spec.ts)
- **IMPL-06 逐字断言界面文案**　现状：`app/features/content/editing.test.ts` 断言 `'正在取得编辑权……'`、`'其他页面正在编辑'`、`'编辑权已变更，恢复区可用'`、`'草稿与云端一致'`、`'请先发布档案，再上传附件'`；`draft-list.test.ts` 断言 `'草稿列表加载失败，请重试'`、`'草稿列表更新失败'`。核对结论：原判断不成立。`draft_status_label` 是 composable 的返回计算属性（模板直接使用），断言它等于具体文案是在验证「状态→文案」映射；`toast` 与 `validate` 是被替换的边界，断言调用实参属于外部操作。状态：☑ 已核对，保留现状（2026-12-08）。
- **IMPL-07 单测写内部字段与调用次数**　现状：`editing.test.ts` 写 `f.editing.reference_history_warning_visible.value`、`f.store.review`，并断言 `get_draft` 调用次数、`validate` 实参与「12 次输入→2 次带正文命令」；epoch 用例直接改快照的 `lease_epoch`／`occupied`；`merges simultaneous refreshes into one request` 断言 `command` 只调用一次。核对结论：原判断不成立。`reference_history_warning_visible` 是 `editing.ts:445` 返回的可写计算属性，`review` 是草稿 store 的返回状态；`validate`、`get_draft`、`command` 是被替换的边界，调用次数与实参就是外部操作。状态：☑ 已核对，保留现状（2026-12-08）。
- **IMPL-08 特性测试断言同步层内部选项名**　现状：`app/features/admin/status.test.ts` 断言 `{ server: false, share: false, fetch_without_resource: true, polling_interval: 5000 }`；`app/features/admin/users.test.ts` 断言 `synced_call.options.query_key.value` 变化。核对结论：`useSyncedData` 在这两个用例里被 stub，轮询与共享行为不会真的发生，选项断言是唯一可观察点；换成真实轮询需要改夹具。状态：☑ 已核对，保留现状（2026-12-08）。
- **IMPL-09 客户端测试依赖 mock 数组索引**　现状：`app/features/content/uploads/store.test.ts` 用 `state.driver_apis[0]!.seal()` 驱动封口（`store.finalizing` 是 store 公开返回字段，不算私有）。核对结论：夹具按会话登记 store 创建的驱动，单会话场景下索引 0 就是那个驱动；改由公开入口驱动需要重写夹具，收益有限。状态：☑ 已核对，保留现状（2026-12-08）。
- **IMPL-10 更新提示测试与被测模块错位**　现状：`app/features/app-update/prompt.test.ts` 的 5 个用例中有 3 个实际测的是 `work.ts` 的 `create_app_update_work()`，没有 `work.test.ts`；第三个用例末尾的 `await update.refresh()` 是 no-op，因为 `prompt.ts` 的 `refresh()` 在 `pending` 为真时直接返回，而第一次调用因 `refresh_page()` 返回 `undefined` 没有清掉 `pending`，所以 `toEqual(['confirmed','paused','reloaded'])` 实际是第一次调用的结果。建议：拆出 `work.test.ts`，并把该断言改为可读的一次流程。状态：☑ 已处理（2026-12-08，已拆出 `app/features/app-update/work.test.ts`，`prompt.test.ts` 只留提示状态机；去掉 no-op 的第二次 `refresh()`，改为在第一次返回后直接断言动作顺序并注明 `pending` 保持的原因；两个文件 5 例通过）。
- **IMPL-11 服务端更新提示测试绕开真实路由并断言 stub 调用形状**　现状：`server/api/hooks/app-version.get.test.ts` 用 `vi.stubGlobal('defineEventHandler', ...)`，并断言 `status.mock.calls` 等于 `[[event, 503], [event, 503]]`、把两个场景并进一个用例。建议：拆成两个用例并分别断言 HTTP 状态码，或让真实路由参与。状态：☑ 已处理（2026-12-08，已拆成「账本不可用」与「构建 ID 不可用」两个用例，各自断言一次 503；3 例通过。2026-12-08 后续：整个文件改为真实 h3 应用加真实请求，只替换 `useRuntimeConfig` 与 `completed_migrations`，并新增「只有点名运行中构建才跳过账本」一例，现为 4 例通过）。
- **IMPL-12 端到端用二选一正则匹配失败文案**　现状：`app-version-update.spec.ts` 用 `/草稿保存失败，请确认保存后重试刷新~|草稿保存超时/`，但该场景是 `route.abort` 造成的保存失败，只应命中 `work.ts` 的 `'草稿保存失败，请确认保存后重试刷新~'`；超时路径已由 `prompt.test.ts` 覆盖。建议：按场景断言具体文案。状态：☑ 已处理（2026-12-08，已改为精确文案；`work.ts` 的 `failed` 返回与 `draft.store.ts` 的 `unconfirmed_changes` 阻断原因文案完全相同，两条分支都会命中）。

## 5. 恒真或失效的断言

- **NOOP-01 编辑页断言更新对话框隐藏**　现状：`tests/e2e/app-version-update.spec.ts` 断言 `getByRole('dialog', { name: '有新版本' })` 隐藏，但 `app/app.vue:71` 是 `v-if="! route.meta.update_in_editor_toolbar"`，`app/pages/content/[id]/edit.vue:201` 把该 meta 置为 `true`，该页根本不渲染 `MyAppUpdate`，断言恒真。建议：改为断言顶栏入口 `有新版本，查看更新提示` 计数为 0。状态：☑ 已处理（2026-12-08，已改为计数断言，ESLint 通过。2026-12-11，#122 CI 中该用例通过）。
- **NOOP-02 准备阶段按 button 角色查菜单项**　现状：`tests/e2e/content-upload-preparation.spec.ts` 断言 `getByRole('button', { name: '取消准备' })` 计数为 0，但『取消准备』是右键菜单项，同一文件后面用 `getByRole('menuitem', …)` 并断言 `toBeDisabled()`，按 button 角色查找恒为空。建议：删掉该断言，保留菜单项禁用那条。状态：☑ 已处理（2026-12-08，已删除，ESLint 通过。2026-12-11，#122 CI 中该用例通过）。

## 6. 覆盖缺口

- **GAP-01 边缘读取不区分封禁、已登出与过期**　现状：`server/services/content/edge-read.service.ts` 的会话查询带 `t.expires_at > CURRENT_TIMESTAMP AND s.is_logged_out = 0 AND s.expires_at > CURRENT_TIMESTAMP AND u.is_banned = 0`，但 `edge-read.service.test.ts` 的 mock 只按会话与代次返回行，全文件没有 banned／已登出／过期的区分断言。建议：补「封禁后已签发的 ESA 地址下次请求即 403」等用例。状态：☑ 已处理（2026-12-08，夹具增加 banned／logged_out／token_expired／session_expired 四个状态位，并按查询里实际声明的守卫过滤行，服务漏掉任一条件新用例即失败；新增四例先签发地址再置状态，断言同一地址下次请求返回 null 且事务回滚，另有一例经真实 ESA 边缘回调断言 200 变 403；该文件与其他两个文件共 71 例通过，ESLint 通过）。
- **GAP-02 `acquire_draft` 的 epoch 判定**　现状：`server/services/content/draft.service.ts` 的 `acquire_draft` 分支在 `draft.service.test.ts` 中没有用例。建议：补服务端单测。状态：☑ 已处理（2026-12-08，新增 `describe('acquire_draft')` 三例：租约过期且 epoch 匹配时接管（断言 UPDATE 参数、`lease_epoch + 1`、命令记录清空、刷新入队与返回的 `lease_epoch`／`owned`／`occupied`）、租约仍被占用时原样返回且无副作用、epoch 陈旧时拒绝并回报当前代数；该文件 19 例通过，ESLint 通过。核对补充：判定是「租约未到期」或「epoch 不匹配」两个条件的组合，共三条可区分路径；`same_holder` 用的是候选代数，所以占用分支的 `owned` 恒为 false）。
- **GAP-03 草稿 `kind: 'delete'` 的服务端单测**　现状：`draft.service.ts` 的 delete 分支在 `draft.service.test.ts` 中只 mock 了 `delete_story`；行为已由 `content-draft-discard.spec.ts` 端到端覆盖。建议：补服务端单测。状态：☑ 已处理（2026-12-08，新增两例：已绑定草稿走 `delete_story(9, actor.id, { connection, title })`、未绑定草稿直接 `DELETE FROM content_story_drafts`，都断言刷新入队两个频道、回执 `kind: 'delete'` 且 `snapshot` 为 `null`、不把回执写回已删除的草稿行；该文件 19 例通过，ESLint 通过。`story.service.ts` 的 `delete_story` 本体仍无独立单测，本次只断言调用契约）。
- **GAP-04 关页时的草稿保存与租约释放**　状态：☑ 已处理（2026-12-11）。从写入页启动起控制其计时器，等待在途草稿命令结束后输入。关页前确认云端仍是旧正文且租约在用。接受浏览器原生离开确认后，核对服务端已保存末次正文并释放旧租约，再验证另一标签在旧租约自然到期前接手。加固后连续通过 3 次，既有断网到期兜底用例也已通过。 [真实关页](../tests/e2e/content-draft-close.spec.ts) · [到期兜底](../tests/e2e/content-draft-expiry.spec.ts)
- **GAP-05 更新提示 `browser.ts` 没有测试**　现状：`app/features/app-update/` 只有 `browser.ts`、`prompt.ts`、`work.ts`、`prompt.test.ts`。客户端发 `query: { current }`，服务端读 `getQuery(event).current`，而服务端测试把 `getQuery` stub 成 `{ current: 'old' }`，两端各自 mock，任一侧改名全部测试仍绿。建议：补 `browser.ts` 单测断言参数名，并让服务端单测用真实 `Request`。状态：☑ 已处理（2026-12-08，新建 `app/features/app-update/browser.test.ts`（9 例）断言 `$fetch` 的完整实参含 `query: { current }`；`server/api/hooks/app-version.get.test.ts` 改为真实 h3 应用加真实请求，只替换 `useRuntimeConfig` 与 `completed_migrations`，并新增「只有点名运行中构建才跳过账本」一例；app 侧 3 文件 18 例、server 侧 4 例通过，ESLint 通过。残余风险：两端同时改名仍会通过，彻底钉住需在源码引入共享参数常量，属源码改动，未做）。
- **GAP-06 轮询、可见性、`pageshow` 与 `app:chunkError` 触发面**　状态：☑ 已处理（2026-12-11）。在隔离构建的真实 Chromium 中推进浏览器时钟并派发可见性、`pageshow` 和 `vite:preloadError` 事件。前台轮询、切回页面和 `pageshow` 发起探测，隐藏时轮询保持安静，Vite 错误经 Nuxt 钩子弹出更新提示。事件由夹具派发，真实后退缓存恢复和网络块加载失败仍属于现场边界。`online`、卸载清理及无构建 ID 门禁由既有用例覆盖。 [构建后的触发回归](../tests/e2e/app-version-update.spec.ts) · [触发与清理单测](../app/features/app-update/browser.test.ts)
- **GAP-07 更新提示 `pending` 期间守卫与陈旧结果丢弃**　现状：`prompt.ts` 的 `check()`、`dismiss()`、`refresh()` 有 `pending` 守卫（`reopen()` 没有），`refresh_attempts` 用于丢弃刷新期间迟到的检查结果，`prompt.test.ts` 全部串行调用。建议：补守卫用例与并发 `check()`／`refresh()` 交错用例。状态：☑ 已处理（2026-12-08，`prompt.test.ts` 追加 4 例：丢弃飞行中的第二次探测、刷新 pending 期间 check／refresh／dismiss 被丢弃而 `reopen` 仍生效、丢弃刷新开始后才到达的探测结果、构建 ID 未知时不探测；子代理另用一次性变异脚本确认去掉任一守卫都会让新断言失败，脚本已删除；该文件 6 例通过，ESLint 通过）。
- **GAP-08 更新提示的两条 blocked 原因**　现状：草稿 `register_update_draft` 的 `action_pending`／`reference_pending`（『草稿操作尚未完成』）与 `unconfirmed_changes`（『草稿保存失败…』）无测试，`draft.store.test.ts` 只覆盖成功刷新与恢复区；上传 `register_update_uploads` 的两条原因（『附件正在受理或收尾』『上传结果尚未确认』）无测试，`uploads/store.test.ts` 只覆盖 pause 路径。建议：各 store 补单测。状态：☑ 已处理（2026-12-08，`draft.store.test.ts` 补「动作回执未到时阻断刷新」与「引用复核仍持有未保存正文时阻断刷新」，`uploads/store.test.ts` 补「批次仍在受理时阻断刷新」与「受理结果未确认时阻断刷新」；四例都经真实 `app_update_work(pinia).refresh()` 断言返回原因且不重载；两文件 109 例通过，ESLint 通过。`reference_pending` 与 `action_pending` 返回同一句原因，其待定状态已由既有引用重放用例断言；刷新路径无法单独观察它，因为 `flush_changes` 会先等在途保存）。
- **GAP-09 更新提示组件无组件测试**　现状：`app/components/MyAppUpdate.vue` 与 `MyAppUpdateButton.vue` 都没有组件测试，`pending` 到按钮加载态与状态文案的 DOM 映射没有落点。建议：补 `MyAppUpdate.nuxt.test.ts`。状态：☑ 已处理（2026-12-08，新增 `app/components/MyAppUpdate.nuxt.test.ts`（5 例）与 `app/components/MyAppUpdateButton.nuxt.test.ts`（4 例）：当前构建无入口、新版本对话框开合、准备中状态文案与按钮禁用、失败警告、探测失败不触发刷新、无注入不渲染；用 `vi.mock` 替换注入来源，提示状态机走真实实现；`pnpm test:component` 两文件 9 例通过，ESLint 通过；未跑 typecheck 与全量组件测试）。
- **GAP-10 服务端上传两个上限**　现状：`server/shared/content-upload.ts` 的 `expected_size` 上限与 entries 的 `batchLimit` 上限都没有用例，`server/trpc/schemas.test.ts` 的 `upload_batch_schema` 用例只覆盖 `purpose`、`on_error`、`source`；`upload-admission.service.ts` 的 `INVALID_SIZE` 分支在全部测试中零出现（现有只有图片预算的 `INVALID_IMAGE_SIZE`）。客户端侧有 guard。建议：补服务端受理用例与一条 schema 用例。状态：☑ 已处理（2026-12-08，`upload-publication.service.test.ts` 补空文件与超过 `maxSizeMb` 两例，断言 409 `BATCH_REJECTED` 且条目 `code: 'INVALID_SIZE'`、不写入 `content_transfer_sessions`；`schemas.test.ts` 补 `batchLimit` 边界（恰好等于上限通过、多一条与空批次被拒）；上限数值都读 `settings`；两文件 138 例通过，ESLint 通过。`upload_intent_schema.expected_size` 的上限仍未单独测，它位于准入之后，属第二道闸门）。
- **GAP-11 封口时的分片完整性判定**　现状：`upload-session.service.ts` 在分片数不符、`part_number` 不连续或分片大小不符时抛 409『上传分片尚未完整确认』，测试夹具只有单个 `part_number: 1`，全仓库测试没有这句文案；`upload-session.repository.test.ts` 覆盖的是 `confirm_upload_parts` 的 etag 不符，属另一条 409。建议：补缺片与乱序用例，断言 409 且不 complete。状态：☑ 已处理（2026-12-08，`seal_fixture` 增加可选分片计划参数并按 `part_number` 路由逐片查询，补「OSS 未回报任何分片」与「只确认了计划中的第二片」两例，断言 409『上传分片尚未完整确认』、不 complete、不触发 `on_sealed`、`result` 仍为空；该文件 34 例通过，ESLint 通过。核对补充：分片大小或 ETag 与计划不符会被 `resume` 的 `confirm_upload_parts` 先拦成另一条 409，真实链路走不到封口的大小分支，该分支仍是防御性双检）。
- **GAP-12 `force_logout_user` 的服务级副作用**　现状：`server/services/admin.service.ts` 的 `force_logout_user` 未被 `admin.service.test.ts` 导入，`admin.test.ts` 也没有 `forceLogout` 用例，只有 `account-sync.spec.ts` 的端到端效果。建议：补服务级用例断言会话撤销与刷新通知。状态：☑ 已处理（2026-12-08，`admin.service.test.ts` 新增两例：成功时 `logout_all_user_sessions` 恰好调用一次、发出 `auth_user:7` 与 `profile_sessions:7` 两条刷新通知、不写 users 表，且撤销先于通知；撤销失败时错误原样抛出且不发通知；3 文件 71 例通过，ESLint 通过。路由层 `admin.forceLogout` 仍无用例，本次未越界改 `server/trpc/routers/admin.test.ts`）。
- **GAP-13 `resolve_attachment_delivery` 的会话有效性分支**　现状：`attachment-access.service.ts` 对 `session_id`／`token_generation_id` 非正安全整数抛 403『读取会话无效』，测试全文无该断言。建议：补边界用例并断言不签发地址。状态：☑ 已处理（2026-12-08，`attachment-access.service.test.ts` 新增八例边界（`session_id` 为 0／负数／小数／超出安全整数，`token_generation_id` 为 0／负数／小数／缺失），断言 403『读取会话无效』且不调用签名，另加一例合法身份仍正常签发作对照；3 文件 71 例通过，ESLint 通过）。
- **GAP-14 路由中间件与「持有 readonly 授权的非管理员进入控制台」**　现状：`app/middleware/require-admin-auth.ts` 与 `require-content-draft-auth.ts` 没有单测，拒绝路径只由 `pages-restricted.spec.ts` 间接覆盖；持有 readonly 授权的非管理员进入 `/admin` 只在组件测试里 mock `useAuth`。核对结论：后半句不成立——`tests/e2e/admin-views.spec.ts` 给非管理员写入 `admin_access: readonly` 后真实登录并进入 `/admin?view=storage`，`tests/e2e/account-sync.spec.ts` 覆盖授权后进入控制台、撤销后被重定向回 `/`，都是真实路由级验证；缺的只是中间件自身的单测。状态：☑ 已处理（2026-12-08，新增 `app/middleware/require-admin-auth.test.ts` 与 `app/middleware/require-content-draft-auth.test.ts`；保留真实 `has_permission`，只替换 `useAuth` 与 `navigateTo`；覆盖匿名、无授权、存量 full 授权无效、readonly 通过、机密只读被拒、full 通过与管理员；6 例通过，ESLint 通过）。
- **GAP-15 存量 full 授权缺少端到端覆盖**　状态：☑ 已处理（2026-12-11）。只在隔离测试库构造带历史 `admin_access: full` 的普通账号。真实登录后 `/admin` 跳回首页，控制台读取接口返回 403。测试结束清理临时账号。 [存量授权回归](../tests/e2e/admin-legacy-grant.spec.ts)
- **GAP-16 无测试文件的服务端模块**　现状：`workspace-sync.service.ts`、`draft-sync.service.ts`、`upload.service.ts`、`object-adoption.service.ts`、`sync-outbox.repository.ts`、`object-retirement.repository.ts`、`draft.repository.ts` 没有同名测试文件。状态：☑ 已处理（2026-12-08，按裁定新建四个服务层测试：`workspace-sync.service.test.ts`（6 例）、`draft-sync.service.test.ts`（17 例）、`upload.service.test.ts`（8 例）、`object-adoption.service.test.ts`（5 例）；4 文件 38 例通过，ESLint 通过。核对补充：`upload.service.ts` 的 display／auto 路径与机密 403 已被 `server/services/content.service.test.ts` 覆盖，`object-adoption.service.ts` 的 409 已被三个调用方测试间接断言，新文件只补调用方视角看不到的分支，未复制已有断言；`draft-sync.service.ts` 用应用进程时钟判定凭据有效期，而 `require_draft_actor` 用数据库时钟，两钟漂移会让边界窗口偏移，属源码问题，未改）。
- **GAP-17 客户端上传入口 guard 无直接单测**　现状：`app/features/content/uploads/admission.ts` 没有 `admission.test.ts`，两条入口 guard 只由 `store.test.ts` 间接覆盖。核对结论：`store.test.ts` 间接覆盖的是单文件大小上限与「上一批受理结果未处理」两条；「选择数超过 `batchLimit`」与「上一批仍在受理时再次选择」两条在全仓库没有断言。状态：☑ 已处理（2026-12-08，新建 `app/features/content/uploads/admission.test.ts`：超过 `batchLimit` 拒绝且不建准备项、恰好等于 `batchLimit` 正常受理、受理中再次选择被拒；上限数值读 `settings`；3 例通过，ESLint 通过）。

## 7. 已核对后不成立的说法

- **持有 readonly 授权的非管理员进入控制台只在组件测试里验证**　不成立：`tests/e2e/admin-views.spec.ts` 与 `tests/e2e/account-sync.spec.ts` 已用真实路由与真实登录覆盖授权后进入、撤销后被重定向（见 GAP-14）。

- **草稿 `delete` 命令无自动化覆盖**　不成立：`tests/e2e/content-draft-discard.spec.ts` 完整覆盖舍弃已绑定草稿与未发布草稿，缺的只是服务端 `kind: 'delete'` 单测（见 GAP-03）。
- **上传准入 `admit_upload_batch` 无覆盖**　不成立：`server/services/content/upload-publication.service.test.ts` 实际导入 `./upload-api.service` 的 `begin_upload_batch`／`adopt_upload_session`，只替换 SQL、存储与同步边界，真实走过准入（名称冲突 suffix／skip、保留名、非法名 sanitize、删减版 409、机密确认 digest、`private_read` 403）。`require_workspace_actor` 同理：`upload-api.service.test.ts` 把它 mock 掉，但上述文件与 `workspace-command.service.test.ts` 真实执行并断言 403。缺的只是同名测试文件。
- **限额数值在多处硬编码**　不成立：`server/shared/content-upload.ts`、`upload-admission.service.ts` 与 `app/features/content/uploads/admission.ts` 都读 `settings.app.content.upload.maxSizeMb` 与 `settings.app.content.workspace.batchLimit`，单一来源是配置。真正的问题是这些上限没有测试（见 GAP-10）。
- **`transfer-session.repository.test.ts` 只覆盖旧 copy 路径**　不成立：该仓储仍处理 `operation === 'upload'`，测试里也有 upload 分支用例，不是可退役的旧路径测试。
- **`cover-presentation.test.ts` 重复了历史 seed 的版本哈希规则**　不成立：该用例用生产函数 `attachment_cover_url(...)` 对比结果，属可观察行为，不是手写哈希。

## 8. 人类裁定记录

- **2026-12-08　推进范围与顺序**：不提交清单，直接开始改测试。批次按风险递增安排：先删恒真或失效断言，再收敛重复规则验证，最后补覆盖缺口。
- **2026-12-08　GAP-16**：只补四个服务层（`workspace-sync.service.ts`、`draft-sync.service.ts`、`upload.service.ts`、`object-adoption.service.ts`），三个仓储层不补。
- **2026-12-08　E2E-A02**：`autofocus` 焦点断言保留在端到端，不下沉到组件测试。
- **2026-12-08　E2E-U04**：真实系统权限弹窗记为已知边界，暂不安排人工验收，保留现有 `showPicker` 替身。
