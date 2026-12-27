# AGENT-DESIGN：账号与权限的实现

- 本文档状态：PENDING（[账号专项验收](AGENT.md#2026-11-21-账号专项验收)已通过，[本地复验](../../AGENT.md#2026-11-21-全仓本地复验)已收尾，生产授权待上线后核对）
- 覆盖范围：注册登录、会话与令牌、验证码限流、资料与头像、权限判定、代操作、向其他板块提供的鉴权入口、LAW 没写的细节，以及本板块的验收标准
- 上位依据：[SID#2.1.LAW](LAW.md)、[SID#0.1.LAW](../../0_overall/1_architecture/LAW.md)、[SID#0.1.DESIGN](../../0_overall/1_architecture/DESIGN.md)
- 核对基线、裁定与偏差：[SID#2.1.AGENT](AGENT.md)

LAW 用大白话讲人能看到和做到的事。本文约束具体实现：LAW 没写的数值、规则和边界都以这里为准，改动它们要先经人类同意。目录职责、tRPC 分级、`useSyncedData` 和通知机制见 `SID#0.1.DESIGN`，这里只写本板块特有的部分。

## 入口

| 位置 | 内容 |
| --- | --- |
| [app.vue](../../../app/app.vue) | 顶栏的登录按钮和用户菜单，挂载登录注册弹窗，启动身份刷新 |
| [/u/:id](../../../app/pages/u/[id].vue) | 个人主页，由 [MyAccount/](../../../app/components/MyAccount) 下的概览、安全、登录记录等组件组成 |
| [features/account/](../../../app/features/account) | `auth.ts` 负责身份刷新和登录注册流程，`profile.ts` 负责资料、安全、登录记录的查询与操作 |
| [useAuth()](../../../app/composables/useAuth.ts) | 读写展示用户信息 cookie，退出登录 |
| [routers/](../../../server/trpc/routers) | `auth`、`profile`、`presence`、`policies` 等路由 |
| [server/services/](../../../server/services) | `auth.service`、`auth-guards.service`、`session.service`、`profile.service` |
| [permissions.ts](../../../server/shared/permissions.ts) | 权限定义和判定，前后端共用 |
| [schemas.ts](../../../server/shared/schemas.ts) | 表单校验和密码规则，前后端共用 |

控制台对用户的封禁、认证、授权等操作由 `admin` 路由和 [admin.service](../../../server/services/admin.service.ts) 提供，归管理控制台板块；它们写的是本板块的表。

## 数据库结构

用户与登录表的初始结构来自[基线迁移](../../../migrations/20261204051200_baseline.sql)。既有 `users.permissions` 值由当时的[权限维护迁移](../../../migrations/20261112160000_account_permission_levels.sql)转换，规则见 [SID#2.1.AGENT](AGENT.md#本轮落实)。时间列按 UTC 存。

### `users`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | bigint 自增，主键 | UID |
| `username` | varchar(32)，唯一 | 没有修改入口 |
| `phone` | char(11)，唯一 | |
| `password_hash` | varchar(255)，可空 | Argon2id；NULL 表示未设置密码 |
| `avatar_file` | varchar(64)，可空 | 头像文件名，对象键为 `avatar/<文件名>` |
| `avatar_version` | varchar(64)，可空 | 头像对象的 ETag，拼成 `?version=` 让缓存失效 |
| `birthday` | timestamp，可空 | |
| `is_verified`、`verified_note` | tinyint(1)、varchar(255) 可空 | 认证标记和说明 |
| `is_admin` | tinyint(1) | 为 1 时等同全部权限，`permissions` 保持 NULL |
| `permissions` | json，可空 | `[{ field, level }]`，读取时经 `normalize_permission_grants` 过滤未知项、同一项只留最高级别 |
| `is_banned` | tinyint(1) | |
| `created_at`、`updated_at` | timestamp | |

最近登录、最近活跃、是否在线都从 `user_login_sessions` 现算，`users` 上没有对应列。

### `user_login_sessions`

一行是某账号在某设备上的一次登录。

| 列 | 说明 |
| --- | --- |
| `id` | 主键 |
| `user_id` | 外键到 `users`，级联删除 |
| `device_id` | 服务端验证或签发的设备 UUID |
| `is_logged_out`、`logout_at` | 退出、被强制退出、被封禁时置位 |
| `login_at`、`last_seen_at` | `last_seen_at` 在每个非 SSR 预取的已认证请求上更新 |
| `expires_at` | 每次更新 `last_seen_at` 时重设为当前时间加 `app.auth.session.maxAgeDays` |
| `login_ip`、`last_seen_ip`、`user_agent` | IP 取 `x-forwarded-for` 的第一段，没有时取连接地址 |

[建立会话](../../../server/services/session.service.ts)与[封禁、强制下线](../3_admin/AGENT-DESIGN.md#管理操作)都先锁同一账号行。密码和短信验证在事务外完成。登录事务拿到锁后核对封禁状态与绑定手机号，密码登录和注册后的自动登录还要核对密码哈希。校验通过后，按锁定的资料决定短信登录是否提示设密，提交会话和首代令牌后才下发 cookie。

同一账号在同一设备上再次登录时，若最新一行已退出或已过期，写入时仍符合条件才复用并删掉它名下的全部令牌。若该行仍有效或已续期，另插一行。

### `user_login_session_tokens`

一行是某次登录名下的一代令牌。

| 列 | 说明 |
| --- | --- |
| `id` | 主键，同一会话内越大越新 |
| `session_id` | 外键到 `user_login_sessions`，级联删除 |
| `token_hash` | 令牌的 SHA-256，唯一。库里不存令牌原文 |
| `expires_at` | 与该令牌 JWT 的 `exp` 相同 |

### 协议决定与回执

- `policies` 以 `id` 为主键，`entry_id` 唯一关联 `content_entries`，保留事项分类和排序。英文键和创建时间属于条目。[旧副本退役](../../../migrations/20261227000400_retire_policy_snapshots.ts)核对旧版正文和切换回执，不删除现行版本、决定或回执。
- [`policy_version_settings`](../../../migrations/20261214120000_content_engine.sql#L75)以 `version_id` 为主键，`(entry_id, version_id, version)` 外键关联内容版本，另记事项、确认批次、内容哈希及算法版本、历史签署材料、发布人和通知时刻。`(published_by, publish_id)` 唯一，带提交号的发布还核对 `publish_hash`。
- [决定表](../../../migrations/20261214100000_policies.sql#L56) `account_policy_decisions` 以 `id` 为主键，`(user_id, submission_id)` 唯一。[外键 `decision_policy_content`](../../../migrations/20261214140000_content_engine_constraints.ts#L43)把 `(policy_id, policy_version_id)` 指向 `policy_version_settings(policy_id, version_id)`。版本行 ID 与展示版号分开使用。
- `account_policy_receipts` 的主键是 `(user_id, submission_id)`。它保存请求摘要，`decision_id` 外键指向决定主键。新提交重复当前有效选择时只追加回执，多条回执可以指向同一次决定。同一提交号重试时[先查旧回执](../../../server/services/policy-decisions.service.ts#L88)，摘要一致就重放原决定编号，即使此后已撤回也不会再次授权。摘要不同则拒绝。
- 用户决定、注册同意和回执的写入见[协议与本人决定](#协议与本人决定)。回执用于确认原请求结果，当前状态以重新读取的 `mine` 为准。

### 旧设备观察授权

[`device_observation_consents`](../../../migrations/20261214010000_device_observation_consents.sql)保留旧设备观察的授权和到期信息。现行认证前检查不写这张表。[登录记录](../../../server/services/session.service.ts)仍能发现可撤回的旧授权，[清理服务](../../../server/services/device-observation-cleanup.service.ts)处理撤回、远端删除重试和本地到期清理。ThirdSword 未上线，开发环境旧观察按原期限过期。

### 操作记录与核销

[维护迁移](../../../migrations/20261214040000_action_logs.sql)保留会话的原 UUID，列名改为 `device_id`。[后续迁移](../../../migrations/20261214050000_retire_action_limits.sql)删除旧短信、窗口和凭证表。切换按[旧限流排空](../../1_workflows/4_maintain/AGENT-DESIGN.md#旧限流排空)停写、备份并等待有效额度和凭证到期。遇到 `active_action_limits` 先排除阻塞，再用迁移执行器重试。回退需恢复对应备份与旧应用。

| 表 | 记录与保留 |
| --- | --- |
| `action_logs` | 每次准入一行，服务端 UUID 唯一，判定时间取主库 UTC。保存操作、用途、识别类别、规则版本、放行标志、状态、结果码、拒绝规则、冷却、重试、完成和到期时刻。按 `app.actionRetention.logHours` 逐个操作设置，安全检查、登录、注册、短信、管理员账号操作默认 4464 小时（186 天），协议回答默认永久保存 |
| `action_log_subjects` | 操作 ID 和类型为主键。本站设备和实际目标号码使用分类型、带密钥版本的 HMAC-SHA256，最长 168 小时。第三方仅存大小写敏感的应用 ID 与原始 UUID，最多 24 小时。设备、号码和第三方身份按 `subjectHours` 独立限时且不晚于主行到期。删除主行时级联 |
| `auth_challenge_redemptions` | 远程解析前独立提交 nonce，唯一键冲突拒绝，120 秒凭证的核销记录保留 150 秒 |
| `action_access_audit` | 操作者账号、访问类型、访问及到期时间，按 `app.actionRetention.accessAuditHours` 保留，默认 4464 小时（186 天）。[查询审计迁移](../../../migrations/20261214060000_action_search_audit.sql)将查询事件的命中总数与逐条访问的目标操作编号设为互斥。独立于目标操作，不存 TSI。[查阅列表迁移](../../../migrations/20261220154300_action_audit_timeline.sql)增加自增主键 `id` 和时间索引 `(created_at, id)`。审计编号只标识查阅事件，与操作编号相互独立。[反查关联迁移](../../../migrations/20261220175300_action_search_audit.sql)记录查询范围 `query_from`、`query_to` 和命中对应的 `search_query_id`。查询与当页各条命中使用相同的创建、到期时间。旧记录不回填 |
| `action_search_subjects` | 每条 TSI 反查查询以 `query_audit_id` 关联一份 UUID 前 8 位与末 10 位的脱敏片段。自查询时起按 `app.actionRetention.subjectHours.thirdsword_identity` 保留，最长 24 小时，且不超过该条审计的保留期限。读取时过滤过期片段，清理任务独立删除，删除查询审计时级联删除。样例导出排除此表 |

`logHours` 各项和 `accessAuditHours` 可填 1 到 87600 的整数小时或 `forever`。操作日志必须覆盖相应限流窗口与待完成超时。永久记录以 UTC 的 `9999-12-31 23:59:59.999` 表示，接口返回空到期时间，后台显示永久保存。重启加载配置后仅影响新记录。

#### 操作与业务记录

[用户编号迁移](../../../migrations/20261220010000_action_users.sql)记录操作者和登录注册结果账号，[操作对象迁移](../../../migrations/20261220030000_action_targets.sql)为管理员账号操作增加目标账号，旧行保留空值。三列随主日志到期，按十进制字符串查询和返回。它们不参与限流，也不延长设备、号码和第三方身份的保留期限。账号来源如下。

| 操作 | 账号依据 |
| --- | --- |
| `legal.respond` | 注册同意记录新账号的 `actor_user_id`，登录后提交记录当前用户的 `actor_user_id`。即使回答或撤回发生冲突，也能查到发起人 |
| `sms.send` | 修改密码、验证原手机号时使用已认证用户。换绑新号码时仅在会话有效时记录操作用户。登录和注册短信不从目标号码推断账号 |
| `auth.login.password`、`auth.login.phone`、`auth.register` | 成功登录或注册的账号记入 `result_user_id`。注册成功后自动登录失败仍有注册结果。失败登录、限流和结果不明留空 |
| `security.challenge` | 不关联用户 |
| `admin.*` | 准入时同时记录服务端登录态提供的 `actor_user_id` 和权限校验后的 `target_user_id`。两者可相同。`result_user_id` 留空 |

[个人主页](../../../server/trpc/routers/profile.ts)的生日、头像上传或删除、强退指定设备仅在代操作时写日志。管理员专用的免验证重置密码和更换手机号即使目标是本人也记。[控制台账号操作](../3_admin/AGENT-DESIGN.md#操作日志排查)同样使用 [execute_admin_action](../../../server/services/actions.service.ts)。参数校验和授权通过后先登记，登记失败不执行修改。业务拒绝记失败，结果无法确定时记未知。日志不存提交的字段值、文件、密码、手机号或异常原文，不进行设备识别，不占用认证额度。

[协议回答](../../../server/services/policy-decisions.service.ts)成功时按决定编号关联 `policy_decision`。新建、沿用有效决定和重放提交回执分别记作 `created`、`reused` 和 `replayed`。回执可能指向撤回前的决定。争议核对以实际决定和作答版本为准。注册时的同意由 [record_registration_answer](../../../server/services/actions.service.ts) 写入独立的 `legal.respond`，关联新决定，来源为 `registration`。账号、同意决定、回执和这条操作日志在同一事务提交，任一写入失败均回滚。注册本身仍由 `auth.register` 记录，设备和号码只跟随原有认证流程。

[execute_action](../../../server/services/actions.service.ts)在准入提交后才执行业务。准入提交失联只按本次服务端 UUID 查证。业务事务提交后交给回调的关联仅在回调成功返回时随结果一次条件更新，最多尝试三次，不重放业务。业务拒绝、回滚、提交结果不明均不写关联。业务提交与日志完成之间有间隔，进程退出或写回持续失败时可能已有决定和回执，但日志仍待完成，超时按原规则标记中断。迟到的确定结果可以覆盖中断。禁止根据时间或账号补链。

[访问审计迁移](../../../migrations/20261219020000_action_resource_audit.sql)允许单独记录 `resource` 查阅，沿用 `app.actionRetention.accessAuditHours`。[查阅结果迁移](../../../migrations/20261219040000_action_resource_read_result.sql)为每次查阅单独分配 `resource_read_id`。找不到有效关联时直接返回缺失。有有效关联时先提交 `pending`，再解析业务资源，按本次 UUID 更新这一行的 `resource_result`。成功解析记 `resolved`，无权、记录缺失、类型不支持和异常分别记 `forbidden`、`missing`、`unsupported`、`failed`。结果只描述服务端解析，无法证明人已阅读。审计新增或完成失败均不返回资源。进程中断可能留下 `pending`，旧审计和其他查阅类型两列均为空。审计不复制业务内容。

旧日志只在成功协议回答能直接关联决定时回填用户编号。其他旧行不猜测用户。[档案关联迁移](../../../migrations/20261219050000_story_action_resources.sql)与[协议操作码迁移](../../../migrations/20261220000000_legal_action_codes.sql)保留原样。档案操作和协议管理操作不再写日志，原记录从查询和统计中退出，按既有期限清理。

上述迁移均需停写，依序完成再启动新应用。操作码切换期间暂时停用 `action_resource_kind`，完成后核对该约束已恢复强制执行、四个旧码的行数均为零。新约束拒绝旧操作码。回退需按部署流程恢复匹配的数据与应用，不能直接启动仍写旧码的应用。样例导出继续整表排除日志、主体、审计、决定与回执数据。见[专项演练](../../../scripts/verify/policies.mjs)。

验证码本身由阿里云号码认证服务生成和核验，库里不存。

## 身份数据

| 数据 | 存放 | 用途 |
| --- | --- | --- |
| 登录令牌 | cookie `stupig_session`，httpOnly、secure、SameSite=Lax | 服务端认证的唯一依据。应用填写 `sub`（UID）和 `jti`，签发时由库写入 `iat` 和 `exp`；校验要求四项齐全 |
| 展示用户信息 | cookie `login`，脚本可读，JSON | 前端判断是否登录、渲染顶栏、决定入口显隐。服务端不信任它 |
| 设备身份 | cookie `stupig_identity`，HttpOnly、Secure、SameSite=Lax、Path=/，30 天 | 验证码限流的设备维度，登录时关联到会话行 |
| 会话与令牌代次 | 上面两张表 | 封禁、退出、过期的事实记录 |

令牌 cookie 只由服务端写入和清除。展示用户信息 cookie 在登录时由浏览器写入，令牌换发时由服务端同步刷新，其余时候由 `useAccountIdentity` 按最新资料更新。

[identity 中间件](../../../server/middleware/identity.ts)在页面和 API 请求上签发 `v1.<UUID>.<Unix 秒>.<HMAC-SHA256 的 base64url>`。[验签](../../../server/lib/device-identity.ts)校验用途、签名及绝对有效期。密钥轮换保留原签发时间。缺失、过期、篡改或格式错误时重新生成随机 UUID。没有共同凭据的并发首次访问各自签发，后续沿用浏览器最后保存的值。清除 cookie 后仍可重新申请。档案统计不再使用此标识。设备身份不参与账号授权。[中间件测试](../../../server/middleware/identity.test.ts) · [轮换配置](../../1_workflows/0_setup/AGENT-DESIGN.md)

迁移期仅当 JWT、数据库令牌、账号及会话均有效且设备值一致时保留旧 UUID。其余旧 UUID 换新，不发短信过渡 Cookie。2027-01-14 00:00 UTC 停止旧会话匹配，可删除 [会话核对](../../../server/services/legacy-device.service.ts)及其调用。回退时保留签名解析和 UUID 提取，旧代码直接把长 cookie 写入 36 字符列会失败。

前端只有 `useAuth()` 这一处身份来源，业务模块与它组合使用。

## 认证与令牌换发

[require_auth_user](../../../server/services/auth-guards.service.ts) 是服务端唯一的认证入口，结果缓存在 `event.context.auth_user`，一个 tRPC 批量请求内只解析一次。

1. 取令牌 cookie 并校验 JWT 签名和有效期。
2. 用令牌的哈希查出令牌行、会话行和用户行。
3. 账号被封禁、会话已退出、会话已过期，都返回 401，提示各不相同。
4. 带 `X-Nuxt-SSR` 头的请求到此结束，不更新活跃时间也不换发。
5. 其他请求只更新未退出、未过期会话的 `last_seen_at`、`last_seen_ip` 并顺延 `expires_at`。[会话复核](../../../server/services/session-authorization.ts)先锁会话和对应令牌代次，再读取数据库时钟。两者在等锁期间到期也不能续期。任一条件不符均回滚并返回 401。
6. 若出示的是该会话最新一代令牌，且剩余有效期不超过 `app.auth.jwt.renewBeforeDays`，就签一枚新令牌并尝试插入新一代。插入条件是“该会话没有比出示的这一代更新的令牌”，并发请求里只有一个能插入成功，只有它下发新的令牌 cookie 和展示用户信息 cookie。
7. 同一事务里删掉该会话已过期的令牌，并只保留最新的 `app.auth.session.maxTokenGenerations` 代。[配置校验](../../../config/lib/schema.ts)要求至少保留两代，保证同一请求换发后仍能用出示的那一代完成写入复核。[配置边界测试](../../../config/lib/loader.test.ts)

旧一代令牌在自己的 JWT 过期前仍能认证，但不触发换发。这样在途请求和没收到新 cookie 的浏览器不会被踢下线，一直收不到 cookie 的客户端也不会让令牌行无限增长。

返回的 `AuthUser` 带 `session_id` 和 `token_generation_id`。账号写入、档案及协议草稿、附件读取授权会拿这两个值回库复核。本人修改与管理员代办在[账号事务](../../../server/services/account-transaction.ts)内复核当前身份，代办还要复核管理员权限。头像上传在对象写入后复核，明确拒绝时清理新对象，提交结果不明时保留对象供核对。旧头像只在新资料提交后删除。

本人退出也在事务内核对本次出示的令牌代次。正常换发后，仍有效的旧代可以退出同一次登录。若会话行已被新登录复用，旧退出请求回滚，服务端不清除新登录的 cookie。

主动退出由 `useAuth().logout()` 直接请求 `auth.logout`。成功后清掉展示用户信息的 cookie，经 BroadcastChannel 通知其他标签页并重载。退出或普通请求收到 401 时清理该次登录，不再请求退出。断网或其他退出错误保留当前登录，提示「退出登录失败，请重试」，不刷新页面、不广播。换号或同账号重新登录后，迟到的响应不影响新登录。

## 验证码

发送流程在 [send_otp_for_request](../../../server/services/auth.service.ts)：

1. 改密和验证旧号先校验登录态、读取绑定号码，其余用途校验请求号码。按用途完成[安全检查](#认证前设备限流)。
2. 五种用途共享 `sms.send`。[判定](../../../server/services/action-policy.ts)按手机号、设备和本次可信 TSI 分别查询最近 24 小时的放行记录，按操作 ID 去重。取 UTC 当日放行次数和最大有效冷却，跨日保留未结束的冷却。按本次放行后的序号写入固定截止时间。
3. 预约提交后发布手机号和设备两个刷新通知，再调用供应商。供应商明确拒绝记失败，无法确认结果记未知，两者均占次。拒绝预约不广播。
4. 冷却预览只读本站设备和可选手机号。打开表单不采集，提交时实时识别可能额外触发限流。浏览器和通知都不持有 TSI。

人机验证在 [verify_captcha](../../../server/lib/captcha.ts)。服务端通过 [Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) 核销单次令牌。缺少令牌返回 400。请求超时、HTTP 失败或响应结构异常返回 503。验证失败、hostname 与配置的 site.url 主机名不符、action 与当前操作不符都返回 403。短信发送按用途区分 action。

核验在 `check_otp_sms`，注册、验证码登录、凭验证码改密码、更换手机号都调用它。短信服务在失败响应和 SDK 异常中给出的错误码使用同一套公开提示。验证码不匹配和已过期各有对应提示，其余错误统一显示『验证码校验失败』。[短信适配器测试](../../../server/lib/sms.test.ts)

注册和验证码登录在提交时还要再过一次人机验证，结果随请求提交，服务端在核验验证码之前校验。这样连同发验证码、密码登录、改密码、换手机号，共六个操作由服务端校验人机验证。

两个环境都要求短信和 Turnstile 凭据齐全。开发时 `app.otp.debug` 和 `app.captcha.debug` 默认开启，可独立关闭。开启哪项就跳过哪项的真实调用。配置加载器只允许开发环境开启，服务端代码还会再判断一次 `NODE_ENV`。

## 权限判定

权限定义集中在 `PERMISSIONS` 数组，新增权限项或级别只改这一处。

| 权限项 | 级别（从低到高） | 权限名称与条件 |
| --- | --- | --- |
| `admin_access` | `readonly`、`full` | 『控制台』只读、完全 |
| `action_subjects` | `inspect` | 控制台·操作日志，敏感主体排查，须同时有控制台只读权限 |
| `story_access` | `private_read`、`full` | 蠢猪档案，机密可读、完全 |
| `policy_access` | `full` | 协议与政策，完全 |

- 同一项里高级别包含低级别，`has_permission(user, field, level)` 按级别在数组里的位置比较。
- `is_admin` 为真时 `has_permission` 直接通过，管理员的 `permissions` 保持 NULL。
- `admin_access:full` 标了 `grantable: false`，是管理员特有的级别。`is_valid_permission_grant` 对它返回假，于是授权接口拒绝它，`normalize_permission_grants` 读取时丢弃它，`has_permission` 也不认非管理员手里的这一条。要求这一级的接口因此只有管理员能通过。
- `normalize_permission_grants` 还会丢弃认不出的权限项，旧名字 `content_manage`、`content_private` 就是这样失效的。

服务端用 `permission_procedure(field, level)` 守住路由，每个请求都从数据库读当前权限。前端用同一个 `has_permission` 读展示用户信息 cookie 来决定入口显隐，路由中间件也只用于跳转。

档案写入和附件管理要求 `story_access:full`，读取机密内容和档案原图要求 `story_access:private_read`。`policy_access:full` 可独立授予，允许管理协议、查阅统计和读取协议原图。两类原图按[所属类型](../4_content/6_access/AGENT-DESIGN.md#谁能读)授权。

## 代操作

LAW 把它叫『大手发力』。支持代操作的接口接收可选的 `operate_for`，统一用 `resolve_operate_target(event, operate_for, level)` 解析：省略或等于自己时操作自己，否则按 `level` 要求『控制台』权限。

- 修改类接口用默认的 `full`，只有管理员能替别人操作。
- `profile.getSessions` 代查与强制下线都需要『控制台·完全』。

这些接口用 `public_procedure` 声明，登录要求由 `resolve_operate_target` 内部的 `require_auth_user` 保证。

直接改密码、直接换手机号不需要验证码，所以单独用 `permission_procedure('admin_access', 'full')` 声明成 `resetPasswordFor`、`changePhoneFor`。

这两个入口即使操作本人，也与[控制台管理操作](../3_admin/AGENT-DESIGN.md#管理操作)共用[事务内的权限复核](../../../server/services/account-transaction.ts)。先完成新密码的哈希计算，再申请数据库锁。

## 接口

| 接口 | 访问要求 | 说明 |
| --- | --- | --- |
| `auth.register` | 公开 | 校验生效用户协议及同意凭证、安全检查与验证码。建号事务完成后单独登录，自动登录失败时[返回 `account_created: true`](../../../server/services/auth.service.ts#L63)。[弹窗切至登录](../../../app/components/MyAccount/AuthDialog.vue#L377)，[提示](../../../app/features/account/auth.ts#L80)用刚设置的账号和密码登录 |
| `auth.loginWithPassword` | 公开 | 校验人机验证。未设密码的账号提示改用手机号验证码登录 |
| `auth.loginWithPhone` | 公开 | 校验人机验证和验证码；未设密码时回执带 `needs_password_setup`，并下发设密凭据 |
| `auth.sendOtp` | 公开，部分用途要求登录 | 注册用途同样要求用户协议已生效。见[验证码](#验证码) |
| `auth.getOtpCooldown` | 公开 | 返回下次可发时间和两个冷却频道名 |
| `auth.prepareSecurity` | 公开 | 核销人机验证，按操作和设备签发一次性凭证与可用的采集票据 |
| `auth.withdrawDeviceObservations` | 登录 | 仅撤回旧版可选观察 |
| `auth.logout` | 登录 | |
| `profile.get` | 公开 | 按访问者裁剪字段 |
| `profile.getMe` | 登录 | |
| `profile.updateBirthday`、`uploadAvatar`、`deleteAvatar` | 本人，或管理员代操作 | |
| `profile.getSessions` | 本人或『控制台·完全』 | 本人自动加载。代查他人登录记录时每次读取均受审计 |
| `profile.forceLogoutSession` | 本人，或管理员代操作 | 目标会话须属于目标账号。归属无误后，若会话就是操作者当前使用的会话，则返回 400 |
| `profile.changePassword`、`changePasswordByOtp`、`changePhone` | 登录 | 只作用于自己，校验人机验证 |
| `profile.setInitialPassword` | 刚用短信登录的本人 | 登录回执的 UID 随表单作为 `expected_user_id` 提交，切换账号后关闭弹窗。服务端核对当前账号和绑定当前手机号及登录令牌的短期 HttpOnly 凭据，只写入仍未设置密码的账号 |
| `profile.resetPasswordFor`、`changePhoneFor` | 管理员 | |
| `presence.ping` | 公开 | 已登录时顺带更新活跃时间 |

## 协议与本人决定

登录用户访问协议页时，[协议状态](../../../app/features/account/policy-center.ts)在 SSR 等待本人的 `policies.mine`。目录和当前正文直接显示该结果，版本列表、历史正文及引用旧版的卡片按需读取 `versionDecisions`。页面响应使用 `private, no-store`，首屏快照按账号隔离，水合后由客户端订阅更新。匿名请求不查个人决定，切换账号清空旧状态。询问弹窗、到期刷新和提交回答均只在浏览器运行。

有协议管理权限的用户在 `/legal` 查看[管理目录](../../../app/components/MyAdmin/PoliciesView.vue)。[列表服务](../../../server/services/content/kinds/legal/policy-admin.service.ts)按相同的权限和筛选条件统计总数并读取目标页，每页 20 条，按配置顺序和事项编号排序。超过一页时显示相邻页码，可直接跳页。普通用户和访客仍一次读取全部公开事项。

[注册弹窗](../../../app/components/MyAccount/AuthDialog.vue)切到注册时读取当前用户协议。没有生效用户协议时提示注册尚未开放，和读取失败时一样可重试。表单下方显示版本链接和安全告知。点「同意并注册」后核对版本及内容摘要，发生变化就保留输入并提示重新确认。登录后询问使用[版本摘要](../../../app/components/MyAccount/PolicyBrief.vue)。主动关闭仍有效的档案访客共享时，先用确认气泡说明删除到访记录后不可恢复，取消不提交。共享已因换版暂停时，登录询问和阅读页都可直接拒绝重新授权，记录为 `declined`。旧批次足迹已不可见，由后台清理。停止共享在线状态不删除到访记录。

[初始维护迁移](../../../migrations/20261214100000_policies.sql)只登记五个事项，不发布示例。[统一引擎迁移](../../../migrations/20261214130000_content_engine_backfill.ts)保留已发布版本 ID、签署材料、决定及回执。已有账号保留登录和业务能力。新注册先核对 `terms` 的版本 ID、摘要及明确接受，再申请业务准入，验证短信后在同一事务中锁定事项、复查、建号并写接受记录。用户名或手机号在预查后被占用时返回 409，一并回滚接受记录。没有生效用户协议时暂停注册和注册短信。登录会话在事务完成后单独建立，建号成功而自动登录失败时引导前往登录。

[公开页面](../../../app/pages/legal/%5B...path%5D.vue)按数据库 UTC 读取已生效且未取消的版本，输出公开正文、摘要、结构化范围和内容哈希。回答按钮文案由前端按协议类型和共享暂停状态生成，不写入版本、不参与内容哈希或重新确认判断。仅有效的同意或知悉跨版本生效时显示「沿用第 N 版」。旧版内容哈希保留原值，删除选项文案后无法仅从库内剩余字段重算旧哈希。第 3 种哈希格式起不含按钮文案。版本号与确认批次独立。纯文档没有确认批次。可回答事项首次发布、结构化范围变化时必须重问，其余换版可沿用或主动重问。只有同一批次的接受或知悉可沿用。共享拒绝和撤回跨批次保留。询问与统计只认协议回答记录，没有记录即为从未选择。

事项由迁移登记，所有人从 `/legal` 进入列表和版本页。只有协议与政策完全权限可读取排期、取消版本、统计和草稿，也可管理发布及附件。编辑页共用 STML 编辑器和附件工作区，按会话租约保存草稿。排期生效后旧草稿须显式切换基线。发布只从编辑页发起，保存后预览、确认并让权，再复核基线和冻结清单。详情处理版本历史、恢复为草稿、取消排期和签署统计。结构化范围由 Front-Matter 提取，[预览](../../../server/services/content/kinds/legal/policy-admin.service.ts#L214)与[发布](../../../server/services/content/kinds/legal/policy-admin.service.ts#L309)共用 [`requires_renewal()`](../../../server/services/content/kinds/legal/policy-admin.service.ts#L217) 判断是否必须重新询问。 [协议页实现](../../../app/components/MyAdmin/PoliciesView.vue)

[本人接口](../../../server/trpc/routers/policies.ts)包括 `mine`、`versionDecisions`、`decide`、`withdraw` 和 `receipt`。`versionDecisions` 按本人和事项查每个生效版本上的最后一次实际决定。

提交或撤回成功后页面刷新 `mine`。[`answer()`](../../../app/features/account/policies.ts#L85) 先核对是否仍为提交时的账号。账号未变时，只有缺少 HTTP 状态或返回 5xx 才按原提交号查回执。查到后刷新当前状态，查不到则提示失败并刷新。409 等明确的客户端错误直接提示并刷新，不查回执。切换账号后忽略旧响应。见[决定与回执](#协议决定与回执)及[客户端回归](../../../app/features/account/policies.test.ts#L43)。

个人资料接口不再附带 `social_privacy`，共享状态由本人决定和当前批次确定。[保存决定](../../../server/services/policy-decisions.service.ts)按事项、账号、社交状态加锁。回答和共享撤回均须携带当前版本 ID、内容哈希和上次决定 ID。服务端加锁后核对三者，写入共享状态后再次核对生效版本。冲突返回 409，事务回滚，保留原授权与到访记录。

登录后提交回答与撤回统一记为操作日志 `legal.respond`，操作用户为已登录账号 ID，记录写入结果，不含具体答案、协议正文或请求体，不触发设备识别和认证限流。注册同意也记入 `legal.respond`。当前状态、历史与决定回执均独立于操作日志，不按其清理周期删除。部署回退仍须保留批次检查、公开历史和撤回入口。

[询问弹窗](../../../app/components/MyAccount/PolicyPrompt.vue)在登录、设密与验证弹窗结束后逐项显示，协议、个人主页和控制台与其他页面一致。仅弹窗的「查看完整协议」链接为指定数字版阅读页附加 `?from=policy-prompt`，在该页暂不显示询问。离开该页或去掉标记后恢复正常判断，不写入回答或推迟记录。同一登录会话仅由可见标签页竞争弹窗锁，切到后台时释放，回到前台时重新查询本人待答项。询问时不显示关闭按钮或进度数字，Esc 和点击遮罩都不会关闭弹窗。消息仅作刷新提示，不携带答案。正式正文、运营资料及历史数据清理期限待人类审定。

[问卷卡片](../../../app/components/MyAccount/PolicyBrief.vue)每个事项一张，登录询问和管理预览共用。弹窗头部显示标题、说明、版号和生效时间，底部显示回答按钮，作答成功后进入下一项，全部答完自动关闭。说明与询问摘要相同时只显示一次。表格先列发布说明，再列适用范围。询问弹窗中的「查看完整协议」在新标签页打开对应版本，不提交回答。全文链接在回答按钮上方居中显示。告知类允许「稍后查看」，仅在当前浏览器按登录会话和版本跳过，跨标签同步，不写回答或回执，不授予权限。发布说明在发布表单中填写，随版本公开，不写入协议 STML。

## 社交隐私

[个人主页](../../../app/pages/u/%5Bid%5D.vue)不再展示协议管理入口和设备观察提示。登录与注册前的告知保留。[个人选择](../../../app/features/account/policy-center.ts)由登录账号的私有查询提供，不写入公开列表和正文响应。列表展示当前状态，版本页区分本人在该版本上的实际记录和当前沿用状态，正文页核对当前版本 ID、版号和内容摘要后才允许作答。历史、排期和取消的版本不可作答。管理者看到的个人状态只属于其本人，与全站统计分开。

版本页保留历史版本，各版本显示本人最后一次实际回答。阅读页不再单列「我的回答」和「历史回答」。阅读页沿用版本卡片的类型、版本状态与管理恢复来源标签。仅当前生效版阅读页以交互控件替换个人回答标签。协议与共享使用 SelectButton，选中的 MyBadge 实心，未选的描边，待回答时不预选。告知未确认时显示「待确认」小字和描边的「我已知悉」，确认后仅显示实心知悉徽章。告知只记录知悉，「稍后查看」仅在浏览器内暂缓。历史版只读，个人回答加「当时」前缀并描边，返回版本列表后可选当前版。同版更改仍追加决定并保留回执，个人页面只查询每一版最后一次决定。

[正文操作](../../../app/components/MyPolicy/Actions.vue)允许用户协议在同意和不同意之间切换。改变回答沿用原有答复接口，不执行合同解除、注销或停止其他共享。告知记录知悉，可选共享单独撤回。用户在对应的协议阅读页管理档案访客共享。`account_social_privacy` 分别记录 visits、presence、各自的生效批次和变更时间。空值表示未设置，未设置和关闭都不授予权限。保存必须匹配当前账号，重复选择不重置生效时间。主动关闭仍有效的访客共享前须确认清除足迹，已因换版暂停时可直接拒绝。关闭时事务内删除参与记录，重新开启从下次到访开始。详见[档案统计](../4_content/0_stories/AGENT-DESIGN.md#访客统计)。

会话活动照常记录，本人可见。普通主页（含管理员访问）仅在双方当前批次开启且存在双方本轮开启后的活动时返回在线状态和最近活跃。其余情况两字段都为空，界面隐藏徽标。偏好只返回给本人。管理列表和登录设备接口按管理权限分别检查，后者只发设备摘要、展示用 IP、时间、状态和操作所需会话行号，原始 UA、设备标识和令牌不发给前端。

## 资料查询

用户资料的查询统一用 `select_profile_row_sql` 和 `format_profile_row()`，控制台的用户列表也复用它们。`format_profile_row` 给出两个标记：

| 标记 | 为真的条件 | 用处 |
| --- | --- | --- |
| `sensitive_readable` | 本人，或有『控制台·只读』以上 | 为假时手机号置空 |
| `editable` | 本人，或管理员 | 主页据此决定是否渲染修改入口、安全区块和登录记录里的强制退出按钮 |

标记只管界面显隐，接口各自再由 `resolve_operate_target` 或 `permission_procedure` 把关。

个人主页按[数字路由 ID 规则](../../../app/utils/route-id.ts)解析用户编号。前导零不影响资料查询和面包屑，指数、十六进制、小数和超出安全整数范围的输入均视为无效。

个人主页区分加载、确认不存在和临时读取失败。首次读取及手动重试时居中转圈，读屏提示『正在加载用户资料』。无效用户 ID 与服务端 404 都在页内显示『用户不存在』，沿用公共链接样式提供指向 `/` 的『返回首页』，不额外弹错误 Toast。网络或其他临时失败沿用 `useSyncedData()` 的默认错误 Toast，并提供『重新加载』。已有资料仅在目标用户和查看者均相同时用于刷新失败后的保留，避免换用户时误显示上一份资料。

[登录记录](../../../app/components/MyAccount/ProfileSessions.vue)仅对本人和完整管理员显示，加载前保留标题。本人查看时自动加载和更新。代查时标题下方居中显示『管理登录设备（受审计）』，点击后按钮立即显示加载状态。加载成功后，标题行右侧显示『收起』和『刷新（受审计）』。切换有效和已失效只筛选本地记录。管理员强制退出设备成功后直接更新对应记录，不额外查阅。代查不轮询、不订阅会话变更、不自动重试，收起、换号、切换目标或离开主页时清空查阅内容。

[登录记录接口](../../../server/trpc/routers/profile.ts)核对登录态、目标和权限后读取会话。若查阅他人，返回前须成功写入一条 [`session_query` 查阅审计](../../../migrations/20261220144500_session_access_audit.sql)，空结果也记录。只保存查阅人、目标用户、类型、时间和到期时间，不保存设备、IP、会话编号和条数。保留期限沿用 `app.actionRetention.accessAuditHours`。本人查看不记审计。强制退出指定设备的操作日志与查阅审计独立。

登录记录在成功取得快照且当前筛选没有记录时才显示『？！暂无记录！？』。首载失败显示错误 Toast 和重试按钮。临时刷新失败保留同一查看者、同一目标的已读记录。确认权限被拒绝时清空旧记录。成功读取后清除失败状态。

存在未退出、未过期且 `last_seen_at` 在 `app.online.timeoutSeconds` 秒内的会话时，判定账号在线。已登录且页面可见时，若距 `useTrpcClient` 上次请求已过去至少 `app.online.pingIdleIntervalSeconds` 秒，浏览器会发送 `presence.ping`。计时范围见[公共框架的自动更新](../0_framework/AGENT-DESIGN.md#自动更新)。

## 头像

顶部用户菜单、展开的资料卡和档案最近访客共用 [MyUserIdentity](../../../app/components/MyUserIdentity.vue)。调用处设置字号，头像直径为 `2em`，认证图标为 `1em`。头像与用户名间距为 `0.5em`，用户名与认证图标间距为 `0.35em`。空间不足时只截短用户名，顶部菜单在小屏上只显示头像。访客主页链接和菜单交互由各自的外层组件负责。顶部菜单可用鼠标悬停、点击、Enter 或空格打开，Tab 可进入菜单操作，Esc 关闭并将焦点还给触发按钮。退出确认期间保留菜单和确认框的锚点。

个人主页的操作按钮显示『更换头像』和『删除头像』。公共 `MyAvatar` 在头像图片加载期间显示居中转圈。加载完成时头像淡入、转圈淡出，加载失败时淡入用户名首字。无头像地址时直接显示首字，挂载时图片已加载完则直接显示图片。头像沿用全站图片过渡时长，减少动态效果时直接切换。

浏览器用 cropperjs 裁出正方形，导出 512×512、质量 0.92 的 JPEG，超过 `app.avatar.maxSizeMb` 就在本地拒绝，然后以 FormData 上传。

服务端直接读取共享设置的 `app.avatar.maxSizeMb`，在读取文件字节和写存储前拒绝超限文件（413）；恰好达到上限允许。大小限制由服务自身执行，调用方不传上限。按 MIME 或扩展名接受 JPG、PNG、WebP，不重新编码。对象键是 `avatar/<UID>-<随机 UUID>.<扩展名>`，每次上传都是新键。先写对象再更新数据库，然后尽力删除旧对象，删除失败只记日志。对象在 OSS 上是私有的，经 ESA 公开读取。

头像存储走 [static-storage.ts](../../../server/lib/static-storage.ts)，与蠢猪档案的附件是两套代码。

## 通知与轮询

本板块的写操作在数据库写入后调用 `publish_refresh()`。通知可能丢失，各查询的轮询和补查方式如下。

| 资源键 | 何时发布 | 谁订阅 | 轮询 |
| --- | --- | --- | --- |
| `auth_user:<UID>` | 资料、头像、手机号、密码、认证、权限、管理员身份、封禁状态变化；退出和强制下线 | `useAccountIdentity`，挂在 `app.vue` | `app.auth.syncPollIntervalSeconds` |
| `profile:<UID>` | 资料、头像、手机号、认证、权限、管理员身份、封禁状态变化；强制退出某设备，以及本人回答协议或撤回共享成功 | 个人主页、本人协议选择 | 主页用 `app.online.pollIntervalSeconds`，本人协议选择见下 |
| `profile_sessions:<UID>` | 登录、退出、强制退出、封禁；认证时发现会话刚过期 | 本人主页的登录记录 | `app.online.pollIntervalSeconds` |
| `otp_cooldown:<手机号>`、`otp_cooldown_by_identity:<设备身份>` | 验证码发送预约成功 | 表单里的发送按钮 | 无 |
| `policies:all` | 见[资源清单](../5_operations/AGENT-DESIGN.md#资源清单)，不含个人回答 | 管理目录与元数据、[协议阅读页](../../../app/components/MyPolicy/Reader.vue#L187)、[本人协议选择](../../../app/features/account/policies.ts#L29)及档案访客 | [公开目录、版本列表、当前正文](../../../app/components/MyPolicy/Reader.vue#L163)和本人选择在可见时每 60 秒复查。指定数字版监听当前版本变化，不独立定时轮询 |

[本人选择](../../../app/features/account/policies.ts)按账号隔离，订阅 `policies:all` 和 `profile:<本人 UID>`。登录后即使在公共页面也会查询。下个生效时刻另设刷新，恢复联网和重新可见时复查。阅读页另取正文和目录，收到协议通知或页面恢复时重查。通知不携带回答，权限直接按数据库时间判定。

两个冷却资源键里是手机号和设备身份，发布前由 [wire_resource](../../../server/lib/sync-channel.ts) 换成带密钥的摘要。浏览器算不出频道名，只能用 `auth.getOtpCooldown` 返回的那两个。

验证码发送流程结束时，本页按手机号重新查询各可用字段的冷却，补上漏掉的通知。发送失败也重新查询，因为服务端可能已经完成预约。

`useAccountIdentity` 的取数函数是 `profile.getMe`。会话失效后这个请求得到 401，传输层据此退出登录并重载页面，被封禁、被强制下线的页面就是这样自动回到未登录状态的。

登录时浏览器经 BroadcastChannel 发 `login`，[其他标签页](../../../app/composables/useDataSync.ts#L631-L643)更新内存里的登录代次并刷新查询。主动退出成功或会话失效时发 `logout`。其他标签页忽略早于本页最近一次已知登录的通知。其余通知先刷新查询，只有与通知中的 UID 相同时才由 [`handle_remote_logout()`](../../../app/composables/useAuth.ts) 清掉展示用户信息并重载。

## 前端结构

| 入口函数 | 位置 | 职责 |
| --- | --- | --- |
| `useAccountIdentity()` | `auth.ts` | 订阅 `auth_user`，把最新资料写回展示用户信息 cookie。只在 `app.vue` 调用一次 |
| `useAccountAuthFlow()` | `auth.ts` | 登录、注册、发验证码，连同人机验证和 pending 状态 |
| `useAccountProfile(id)` | `profile.ts` | 主页资料查询，给出 `is_viewing_other`（看的是别人）和 `is_operating_other`（看的是别人且自己是管理员） |
| `useAccountProfileDetails()` | `profile.ts` | 生日、删除头像 |
| `useAccountSecurity()` | `profile.ts` | 改密码、换手机号及其验证码 |
| `useAccountSessions()` | `profile.ts` | 登录记录查询和强制退出。非本人需完整管理权限并主动打开管理入口 |

表单用 `@primevue/forms` 加 Zod resolver，schema 和默认值取自 `form_schema`、`form_default`。带发送按钮的验证码输入由 [MyFormField](../../../app/components/MyFormField.vue) 提供，冷却查询的查询键是当前填写的手机号，频道名随查询结果更新。

资料标题、认证说明、字段标题和登录记录筛选项的图标与文字放在同一行内框中，沿用全站图标基线。首次设密在登录弹窗退场后打开，提交期间禁止关闭，失败保留输入，成功提示『密码设置成功！』后关闭。

顶栏用户浮层和登录记录共用 [`.card`](../../../app/assets/css/global.css) 外框。浮层用半透明底色和背景模糊，登录记录用无阴影的卡片，筛选引起的高度变化由记录区统一过渡。

[useCaptcha()](../../../app/composables/useCaptcha.ts) 按需加载 Cloudflare Turnstile，由 [验证弹窗](../../../app/components/MyAccount/TurnstileDialog.vue) 显式挂载。同一时刻只允许一次验证，取消、超时和验证结束都清理控件。每次发送短信和最终提交分别获取新令牌。

## 认证前设备限流

未配置 ThirdSword 时按本地设备执行限流。公开仓库和普通 PR 使用[停用入口](../../../config/thirdsword-disabled.ts)。本机使用 `@tangenty42/thirdsword` 0.4.0 私有包，尚未发布到 GitHub Packages。运行 `pnpm thirdsword:install <归档路径>`，程序按[固定版本](../../../config/thirdsword.ts)和 [SHA-256](../../../scripts/dev/thirdsword.mjs)校验后解包至 Git 忽略的 `.cache/thirdsword/`。重启 Nuxt 后生效。更新 SDK 时同步核对 [worker 的服务端别名](../../../scripts/tsconfig.json)。0.2.0 的创建请求不兼容此版接口，0.3.0 缺少写入故障核验。

在[本地配置](../../../config/local.example.yaml)设置两个独立 HTTPS 来源和开发应用。私有服务登记与 `site.url` 相同的主站来源及[采集器版本](../../../server/shared/device-observation.ts)。应用和密钥均需有额度，密钥需要 `attempt:create`、`attempt:resolve`、`observation:erase` 权限。主站独有的 `proofKey` 是 32 字节随机数的十六进制编码。只向浏览器提供应用 ID 与采集来源。生产流程未配置私有包下载和服务凭据。

[登录弹窗](../../../app/components/MyAccount/AuthDialog.vue)保留登录和注册前的设备检查告知。[资料安全页](../../../app/components/MyAccount/ProfileSecurity.vue)已移除这段告知，发短信仍调用[同一检查](../../../app/features/account/profile.ts#L184)。只在提交短信、登录或注册时采集，浏览普通页面和预览冷却不采集。发往 ThirdSword 的请求不含账号、手机号、密码、短信码、本站设备 UUID 或人机验证令牌。

1. 配置 ThirdSword 后，先由[主站](../../../server/services/device-observation.service.ts)核对来源并核销当前操作的 Turnstile，按本地设备限制申请频率，然后申请票据。未配置时在最终请求核销 Turnstile。
2. [浏览器](../../../app/features/account/device-observation.ts)凭票加载 FingerprintJS v5，仅提交摘要。采集服务从浏览器直连取得请求信息及可用的 JA4。每次观察最长 24 小时。
3. 浏览器的最终请求携带[签名凭证](../../../server/lib/observation-proof.ts)。通常附带事件编号 `event_id`，采集服务返回写入故障回执时改传 `collection_failure_receipt`。两者互斥，本地模式不接受这两项。凭证绑定当前应用、设备、操作、模式和尝试编号，120 秒内有效。[核销](../../../server/services/device-challenge.service.ts)依靠 MySQL 唯一键，核销后才解析结果。客户端不能指定身份、置信度或降级模式。
4. 私有服务签发失败时，主站签发仅限本地模式的凭证。正常事件核验超时、服务不可用或没有唯一身份时，沿用本地限流。没有事件也没有故障回执时，主站独立检查采集入口的 OPTIONS，入口正常则拒绝本次提交。人机验证、主站数据库错误和已命中限额都不因降级放行。
   - 采集服务通过短票、来源、采集器、期限和重复请求检查后，新观察写入或提交失败才可能在 503 中返回短期回执。浏览器只转交 SDK 的 `CollectionWriteError.failureReceipt`，普通异常、客户端自报和单独的 503 都不能证明写入故障。
   - 主站用已核销凭证绑定的尝试编号调用 `verifyCollectionFailure`，复用签名接口及 `attempt:resolve` 权限。对方复核应用、短票期限、撤回状态和回执，并确认没有已写入的事件。仅收到 `write_failed` 才降级为本站设备限流，不记录远端身份。回执无效、事件已成功写入、核验超时或报错均拒绝，不再尝试预检降级。
5. [统一预约](../../../server/services/actions.service.ts)按库名、规则、主体和版本生成有序命名锁。单写 MySQL 连接在全部取锁后开启事务。连接池排队和取锁共用 2 秒预算，提交前再次检查截止时间。每进程最多 100 个待分配的预约连接请求，超时后迟到的连接立即归还。等待超时返回 503，规则拒绝落库再返回 429。密码与验证码登录合计 10 次，注册 5 次，票据 30 次，均为滚动 600 秒。计数只看放行标志，不随规则版本或业务结果重置。
6. 释放锁后执行业务。提交不确定时按 UUID 读主库回执，回写最多尝试三次，不重跑回调。超过 300 秒的未完成预约在执行清理时标为未知，迟到的确定结果可纠正。协议回答不消耗认证限流额度。

[部署配置](../../../config/shared.yaml)的 `app.actionKeys` 独立于会话、设备及票据签名。为每个环境配置独立随机的 `ACTION_SUBJECT_SECRET`。轮换先在所有实例的 versions 中加入新密钥和版本，确认所有实例双读并加锁后切换 current，旧记录到期再移除旧钥。扩大窗口前先延长保留期并积累完整历史。修改规则同步更新 policyVersion，按交付版本回查配置。

[清理](../../../server/services/action-cleanup.service.ts)默认 enforce，每 300 秒调度一次。各类任务轮转，每批最多 500 行，每轮最多 50 批或 5 秒，达到预算后不再启动新语句，不中断在途 SQL。未处理完时 5 秒后提前调度。执行模式先完成本轮清理，再用剩余时间按索引采样各表仍未处理的最早到期时间。采样超时或失败不影响已完成的清理及续跑安排。没有采样时只记录处理量和续跑状态，不把未知延迟记为零。preview 只读，按各表当前状态精确统计已过期、可删除、暂时阻塞三项，另列超时未完成预约。启用 ThirdSword 要求 enforce。过期主体和主行读取时即隐藏。先复核未完成状态和冷却，再删主体及无剩余主体的主行。核销和访问审计各自清理。旧授权仍走独立的撤回和清理任务。

[隔离专项](../../../scripts/verify/auth-device-limits.mjs)使用开发配置、回环 MySQL 和随机 QA 库。运行 `pnpm exec tsx --tsconfig scripts/tsconfig.json scripts/verify/auth-device-limits.mjs`。加 `--thirdsword` 时还需要本机 SDK、开发服务和 `NODE_EXTRA_CA_CERTS` 指向开发 CA，使用合成摘要，消耗开发额度。短信回调不调用供应商。

## 配置

| 配置 | 当前值 | 作用 |
| --- | --- | --- |
| `app.auth.jwt.expiresInDays`、`renewBeforeDays` | 14、7 | 令牌有效期，剩余多少天开始换发 |
| `app.auth.session.maxAgeDays`、`maxTokenGenerations` | 14、8 | 会话空闲多久过期，每个会话保留几代令牌 |
| `app.auth.cookie.maxAgeDays` | 14 | 令牌 cookie 和展示用户信息 cookie 的寿命 |
| `app.auth.syncPollIntervalSeconds` | 30 | 身份轮询周期 |
| `app.otp.expiresMinutes` | 10 | 验证码有效期 |
| `app.actions.rules.sms` | 前 6 次 60 秒，第 7～9 次 30 分钟，第 10 次至次日 UTC 零点 | 发送分档 |
| `app.identity.cookieMaxAgeDays` | 30 | 设备身份 cookie 的寿命 |
| `app.online.timeoutSeconds`、`pingIdleIntervalSeconds`、`pollIntervalSeconds` | 16、4、4 | 在线判定和保活 |
| `app.avatar.maxSizeMb` | 1 | 头像大小上限 |

以上都在 [app-settings.yaml](../../../config/app-settings.yaml)。JWT 密钥、短信和人机验证的凭据属于部署配置，见 `SID#1.0`。

## 向其他板块提供的能力

| 能力 | 入口 |
| --- | --- |
| 认证当前请求 | `require_auth_user(event)`、`optional_auth_user(event)` |
| 声明接口的访问要求 | `public_procedure`、`protected_procedure`、`permission_procedure(field, level)` |
| 解析代操作目标 | `resolve_operate_target(event, operate_for, level)` |
| 判定权限 | `has_permission(user, field, level)` |
| 前端读取当前身份 | `useAuth().user` |
| 用户资料查询与裁剪 | `select_profile_row_sql`、`format_profile_row()` |
| 让某账号全部设备下线 | `logout_all_user_sessions(user_id)` |

## LAW 没写的细节

LAW 只讲大意。下面这些是现在的具体做法，LAW 没有写，由本文约束。

### 用户名

- 2 到 32 个字符，按 JavaScript 字符串长度计。
- 允许的字符：汉字、英文字母、数字、横杠、下划线，全角 ASCII 变体（U+FF01–FF60、U+FFE0–FFE6），中文标点（U+3001–303F）。空格、全角空格、其他符号和表情不允许。
- 用户名须含非数字字符，组合附标不计。全角数字、〇及杭州数字 `〡` 到 `〩` 都按数字处理，和 `utf8mb4_unicode_ci` 的比较一致。
- 全站唯一，注册后不能改。
- 规则在 `form_schema.register`，只在注册时检查，前后端共用。
- 密码登录以同一输入查手机号和用户名。如果两者命中不同账号，优先选手机号对应的账号，再核验该账号的密码和封禁状态。仅命中用户名时继续按用户名登录。发生碰撞的旧用户名账号可用自己的绑定手机号登录。

### 密码

- 8 到 64 位，不能是纯数字。
- 不能有同一字符连续 4 次。
- 不能含 4 位连续的顺序字符，包括字母序、数字序和键盘上横向或斜向相邻的键，正反向都算。数字按 0 到 9 的顺序判断，9 和 0 不相邻。`0123`、`9876` 会被拦截，`7890`、`8901`、`9012` 及其反向不会仅因这四位被拦截。登录校验不套用新设密码规则。
- 注册、首次设密、改密码、管理员重置密码用同一条规则 `password_policy_schema`。
- 用 [密码哈希入口](../../../server/lib/password.ts) 对完整输入生成 Argon2id 哈希。维护迁移清空旧 bcrypt 哈希。短信登录回执标记未设密码时，登录弹窗关闭后打开设密弹窗，用户可以点右上角关闭按钮跳过。设密凭据与短信验证码使用相同的有效时长，保存成功后清除。跳过后可从个人主页经短信验证码设密。
- 首次设密同时核对手机验证凭据和数据库更新条件。凭据失效时提示重新用手机号验证码登录，账号在请求期间已设密码或状态变化时提示从个人主页安全区重试。未设密码的账号使用旧密码改密也会被拒绝，并指引验证码方式。
- 本人改密写入时要求账号未封禁。用旧密码验证时逐字节核对原密码哈希，用短信验证时核对原绑定手机号。条件失效返回 409，不覆盖其他请求的修改。[资料服务](../../../server/services/profile.service.ts)

### 登录与退出

- 没有“忘记密码”入口。忘了密码可以用验证码登录，再凭验证码改密码。
- 账号不能注销。
- 退出登录需要二次确认。退出后本页重载，同一浏览器的其他标签页一起回到未登录状态，其他设备不受影响。
- 改密码不会让其他设备下线。
- 登录保持的时间由三个配置共同决定：令牌有效 14 天，剩余不超过 7 天时换新，会话每次访问后顺延 14 天。相邻两次访问间隔不超过 7 天时一定保持登录，连续 14 天没访问一定要重新登录，介于两者之间取决于上次换发的时间。人类已确认保持这样。
- 被封禁、被强制下线、会话过期后，已打开的页面在通知送达时立刻回到未登录状态；通知丢失时，可见的页面在下一次身份轮询（30 秒）时发现，隐藏的页面在重新可见时发现。

### 验证码与人机验证

- Nuxt 开发模式额外接受以 `10` 开头的 11 位测试手机号。测试号码的短信发送和验证仅走开发调试流程。
- 验证码 6 位，10 分钟有效。
- [短信预约](#验证码)按手机号、本站设备和可取得的可信第三方身份合并计数，同一预约只计一次。次数按 UTC 日清零，尚未结束的冷却跨日保留。当日第 1～6 次发送后冷却 60 秒，第 7～9 次后冷却 30 分钟，第 10 次后当日不能再发。
- 短信服务报错或超时的那一次也占用次数和冷却。
- 发验证码、密码登录、注册、验证码登录、改密码、换手机号，都要过人机验证并由服务端校验。

### 个人主页

- 所有人可见：头像、用户名、认证标记和说明、UID、注册时间、生日、是否被封禁、权限。
- 16 秒内有过请求算在线。
- 手机号由本人和『控制台·只读』以上查看。登录记录仅限本人及完整管理员，社交活动按双向授权显示。
- 修改入口、安全区块、登录记录里的强制退出：本人和管理员可见。
- 头像：接受 JPG、PNG、WebP，浏览器裁成 512×512 的 JPEG，不超过 1 MB。删除前二次确认。
- 本人换手机号须验证旧号和新号，写入时账号仍须未封禁且绑定原号码，否则返回 409。管理员直接换号无需验证码。两种入口都以手机号唯一索引判定是否占用，冲突返回 409。
- 认证说明最多 255 个字符。

### 权限与账号状态

- 权限显示在主页上，对所有人公开。
- 设为管理员时清空其权限列表，撤销管理员时不恢复。
- 管理员不能撤销自己的管理员身份，也不能封禁自己。在控制台按账号操作时可以强制自己下线；在登录记录里按设备操作时，只能强制退出当前会话以外的会话。
- 权限变更从对方的下一个请求起生效，对方页面上的入口随身份轮询或通知更新。
- 被封禁账号的主页仍可访问。

## 验收标准

LAW 只用大白话讲行为，可检验的标准放在这里。最后一列列出对应测试。[全站待办](../../TODO.md#稍后)维护剩余验收，[AGENT](AGENT.md#待办)保存已有证据。

| # | 标准 | 现有测试 |
| --- | --- | --- |
| 1 | 用错误验证码注册被拒；用正确验证码注册后顶栏出现用户菜单，刷新后仍在 | `tests/e2e/accounts-lifecycle.spec.ts` |
| 2 | 手机验证码登录：错误验证码被拒，正确验证码登录，刷新后仍在 | `tests/e2e/accounts-otp.spec.ts` |
| 3 | 冷却期内再次请求验证码返回 429，发送按钮不可点 | `tests/e2e/accounts-otp.spec.ts` |
| 4 | 第 6、10 次分档边界，跨日冷却和到点放行，手机号、设备、可信第三方身份命中去重，预约后超时仍占次 | [分档与去重](../../../server/services/action-policy.test.ts#L16) · [跨日与到点放行](../../../server/services/action-policy.test.ts#L28) · [三类主体并发预约](../../../scripts/verify/auth-device-limits.mjs#L285) · [超时仍占次](../../../scripts/verify/auth-device-limits.mjs#L294) |
| 5 | 旧密码错误时改密码被拒；改密码后旧密码登录失败，新密码登录成功 | `tests/e2e/accounts-lifecycle.spec.ts` |
| 6 | 退出登录后刷新，顶栏显示『登录 / 注册』 | `tests/e2e/accounts-lifecycle.spec.ts` |
| 7 | 被强制下线后，对方已打开的页面无需操作即回到未登录状态，其接口返回 401；通知丢失时约 30 秒内同样收敛，页面隐藏期间不轮询 | `tests/e2e/account-sync.spec.ts` |
| 8 | 权限变更后，对方已打开的页面无需刷新即出现或消失控制台入口 | `tests/e2e/account-sync.spec.ts` |
| 9 | 访客和普通用户在他人主页看不到编辑入口；直接调用接口修改他人资料分别得到 401、403 | `tests/e2e/pages-restricted.spec.ts` |
| 10 | 生日保存后刷新仍在 | `tests/e2e/accounts-lifecycle.spec.ts` |
| 11 | 头像裁剪上传后是 512×512，刷新后仍在；删除后刷新仍没有 | `tests/e2e/accounts-lifecycle.spec.ts` |
| 12 | 令牌剩余不足 7 天时自动换新，并发请求中只有一个拿到新令牌，其余请求不会被踢下线；SSR 预取请求不换新 | `server/services/auth-guards.service.test.ts`、`server/services/session.service.test.ts`（无端到端） |
| 13 | 登录、注册的响应体不含令牌，令牌 cookie 脚本不可读 | `server/services/auth.service.test.ts`、`server/lib/session.test.ts` |
| 14 | 访客和普通用户看不到他人的手机号；『控制台·只读』看得到但不能编辑；本人和管理员既能看也能改 | `server/services/profile.service.test.ts`（无端到端） |
| 15 | 更换手机号须新旧验证码都正确；新手机号已被使用时被拒 | `server/services/profile.service.test.ts` |
| 16 | 凭验证码修改密码 | `server/services/profile.service.test.ts` |
| 17 | 强制退出另一台设备后，那台设备回到未登录状态，本设备不受影响。接口拒绝强制退出操作者的当前会话 | `tests/e2e/accounts-lifecycle.spec.ts` 已验证两个独立浏览器会话，`server/services/profile.service.test.ts` 已验证普通用户和管理员均无法强退本机 |
| 18 | 本标签页退出登录后，同一浏览器的另一标签页也回到未登录状态 | `tests/e2e/accounts-lifecycle.spec.ts` 已在 Chromium 验证 |
| 19 | 封禁后对方全部设备下线且不能登录，解封后可以登录 | `server/services/admin.service.test.ts`、`auth.service.test.ts`、`auth-guards.service.test.ts`、`session.service.test.ts`、`tests/e2e/account-sync.spec.ts`（两个独立浏览器会话） |
| 20 | 管理员直接修改他人密码、手机号、生日、头像 | `server/services/profile.service.test.ts`、`app/features/account/profile.test.ts` |
| 21 | 直接调用上传接口时，超过大小上限的头像被拒（413）且不写存储和数据库，恰好等于上限的被接受 | `server/services/profile.service.test.ts` |
| 22 | 『蠢猪档案·完全』包含『机密可读』；只有『机密可读』不能通过任何档案写接口 | `server/shared/permissions.test.ts`、`server/trpc/router.test.ts`、`server/services/content/attachments/workspace-command.service.test.ts` |
| 23 | 『控制台·完全』不能授予：授权接口拒绝，已存的这一条不起作用；封禁、设管理员、改权限只有管理员能做 | `server/shared/permissions.test.ts`、`server/trpc/routers/admin.test.ts`、`server/services/auth-guards.service.test.ts` |
| 24 | 『控制台·只读』不能读取他人的登录记录或强制下线。管理员可按需管理登录设备 | `server/services/profile.service.test.ts`、`server/services/auth-guards.service.test.ts`、`tests/e2e/content-visitors.spec.ts` |
| 25 | 『控制台·只读』在用户列表里看得到手机号，也能按手机号筛选 | `server/trpc/routers/admin.test.ts`、`server/services/admin-filter.test.ts` |
| 26 | 管理员不能封禁自己 | `server/trpc/routers/admin.test.ts` |
| 27 | 注册和验证码登录先校验人机验证，再核验验证码 | `server/services/auth.service.test.ts`、`app/features/account/auth.test.ts` |
| 28 | 用户名的字符范围；纯数字用户名被拒 | `server/trpc/schemas.test.ts` |
| 29 | 已存授权记录按迁移规则转换 | [隔离 MySQL 发布专项](../../../scripts/verify/deployment.ts)已验证旧机密读权转换、控制台权限降级与档案权限合并、移除未知项、保留现行格式 |
| 30 | 注册受生效版本约束，建号、同意和回执原子提交，重复提交、后续撤回和冲突不覆盖决定 | [协议专项](../../../scripts/verify/policies.mjs) · [客户端待验收](AGENT.md#协议与登录走查) |
| 31 | 管理员手动代查登录记录，空结果也须写审计。本人查看不写查阅审计 | [资料权限测试](../../../server/services/profile.service.test.ts) · [登录记录审计](AGENT.md#2026-12-20-管理员查阅登录记录) |
