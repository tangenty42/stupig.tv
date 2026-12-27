# AGENT-DESIGN：附件读取的实现

- 本文档状态：PENDING（初稿，待人类审阅）
- 覆盖范围：谁能读哪个附件、固定链接与签名地址、边缘鉴权、下载、无权时的显示
- 对应 LAW：[SID#2.4.6.LAW](LAW.md)；原图的权限见 `5_images`；删减版的判定见 `4_attachments`；存储与 ESA 配置见 `7_storage` 和 `SID#1.0`

## 入口

| 位置 | 内容 |
| --- | --- |
| `server/api/links/attachments/[id].ts` | 固定链接 `/api/links/attachments/<id>?version=…&role=…`，302 到 ESA 签名地址 |
| `server/services/content/attachments/attachment-access.service.ts` | `attachment_redirect`、`resolve_attachment_role`、`resolve_attachment_delivery`、`require_attachment_read`、`require_original_read` |
| `server/services/content/attachments/uploads/upload.service.ts` 的 `sign_attachment_download` | 附件目录右键「下载」；tRPC `content.signAttachmentDownload` |
| `server/lib/esa.ts`、`server/lib/esa-access.ts` | 签名地址和其中的读取凭据（grant） |
| `config/esa/content-auth.mjs` | ESA 边缘函数：验签名，再回调本站鉴权 |
| `server/api/hooks/esa/authorize.post.ts`、`server/services/content/attachments/edge-read.service.ts` | 鉴权回调 `authorize_edge_read` |
| `server/services/content-attachments.service.ts` 的 `format_row`、`attachment_object_url`、`attachment_access_version` | 下发给前端的附件数据和固定链接 |
| `server/shared/content-html-view.ts`、`server/shared/content-placeholder.ts` | STML 权限投影和占位文字，样式见 [STML 统一占位](../2_STML/AGENT-DESIGN.md#统一占位) |

## 谁能读

| 对象 | 条件 | 无权时 |
| --- | --- | --- |
| 公开档案的普通附件、独立显示版和可公开读取的删减版 | 任何人，不用登录 | — |
| 协议正文中的普通文件和独立显示版 | [签发时核对指定生效版本](#冻结协议附件)，须有公开引用覆盖该文件 | 不符合公开范围时返回 404 |
| 机密附件 | 『机密可读』（『完全』包含它） | 固定链接返回 403。正文和附件目录可链接到独立公开删减版 |
| 原图、未处理图片的唯一原件 | 档案要求『机密可读』，协议要求协议管理『完全』，各自独立 | 未获原图权限时拒绝读取，不以删减版代替原图请求 |
| 文件夹 | 不能读，固定链接只查 `is_folder = 0` 的行 | 404 |

- 附件目录公开机密附件的名称和大小，附件对象不返回原始 ETag。无机密读取权限时，完整版的 `url` 为空，有可读的删减版时才下发 `redacted_url`。正文的无权占位适用于没有可读删减版的引用。
- 图片默认给显示版（WebP）；`Accept` 不含 `image/webp` 时给备用版（JPEG）。 公开视图不下发依赖原图权限的显示链接、尺寸和低清图。即使编辑者可读原图，公开预览也按公开权限显示。不能公开读取的封面不展示。需要原图权限才能展示的附件可以按权限引用在正文，但不能新发布为档案封面。

## 固定链接与签名地址

固定链接读取接受 `auto`、`display`、`fallback`、`original`。下载接受 `display`、`original`。编辑来源请求只接受附件 ID 和版本。旧删减版角色及 `redacted` 参数在入口拒绝，独立公开文件使用自身链接。

1. 正文和附件数据里只放固定链接，不放会过期的地址。`attachment_access_version` 对 ETag、对象键、桶、机密状态、存储服务标识及 OSS 版本号取 SHA-256。历史 `link_version_seed` 大于零时，沿用旧算法把它附在这些字段后一起取哈希。对象键和 OSS 版本号不下发，没有权限的人算不出机密附件的当前 `version`；
2. `attachment_redirect` 按顺序检查：
   - 行不存在、`version` 不对：一律 404“附件不存在或已变化，请刷新后重试”；
   - 机密附件无权读取时返回 403；
   - 其余交给 `resolve_attachment_delivery` 选对象并生成 grant，冻结协议附件另返回预期对象身份供回调核对；
3. 版本必须先于权限检查，否则任何人逐个试编号就能分出已删、机密、公开（人类 2026-11-19 裁定）；
4. grant 记下附件编号、签出人的会话和令牌代次、读取角色，以及当时授权所依赖字段的哈希（`revision`），一起签进地址；
5. 签名地址有效期为 `min(请求的有效期, aliyun.esa.urlTtlSeconds)`：页面读取 `app.content.attachment.read.urlTtlSeconds` 为 3600 秒，下载 `app.content.attachment.download.urlTtlSeconds` 为 300 秒，上限 3600 秒。上限须与边缘函数的 `TTL_SECONDS` 一致。

[旧回执清理迁移](../../../../migrations/20261221100000_retire_attachment_receipts.sql)会从部分图片的 `image_metadata` 中移除旧摘要。固定链接的 `version` 不变，但这些图片在清理前签发的临时地址会因授权 `revision` 变化而提前失效。维护后从固定链接重新获取签名地址即可。若需让已签发地址自然到期，在停发新地址后等待原签名有效期和时钟偏差窗口再执行迁移。[回归用例](../../../../server/services/content/attachments/attachment-access.service.test.ts)

## 边缘鉴权

每个到 ESA `/content/` 的请求，包括缓存命中、HEAD 和 Range，都先进边缘函数：

1. `authorize_content_request` 验签名、有效期（允许 30 秒时钟偏差）、参数名和编码；
2. `create_content_authorizer` POST 到 `CONTENT_AUTH_URL`（本站 `/api/hooks/esa/authorize`），超时 5000 ms；
3. `authorize_edge_read` 在主库事务里重新查签出人的会话、令牌、封禁和权限，再查附件行，用 `resolve_attachment_delivery` 重算对象键和 `revision`，冻结协议附件还须通过下文的 OSS 元数据核对，都一致才回 204 加 `X-Content-Authorization` 证明；
4. 边缘函数核对证明后放行（`ResponseBypass(true)`），字节由 ESA 缓存或回源送出；任何拒绝、超时或证明不符都不放行，不缓存允许结果。

签名格式（`content-auth.mjs`、`server/lib/esa.ts`）：

- `auth_key` 为 `v2-<签发时刻>-<到期时刻>-<32 位十六进制 nonce>-<64 位十六进制签名>`；
- 签名是 HMAC-SHA256，内容为 JSON `['content-url-v2', origin, pathname, ['GET','HEAD'], 签发, 到期, nonce, 文件名参数, access]`，按恒定时间比较；
- 查询参数只允许 `auth_key`、`response-content-disposition`、`access`，各最多一个；编码与签名方生成的不一致就拒绝；
- 旧的 MD5 式签名链接一律拒绝。

由此：

- 签出人退出登录、被封禁、权限变了，或该附件被替换、改机密，下一次请求就失败。独立删减版凭证随其公开附件行校验；
- 边缘只核对签出人，不核对打开的人。有效期内签名地址转给别人也能打开，机密附件也一样（人类 2026-11-19 接受）；
- 鉴权只在请求开头做一次。一次 GET 开始后过了有效期不会中断；ESA 回源的 1 MB Range 分片对浏览器不可见。但浏览器的新请求（播放器续读、拖进度、续传下载）用的还是那个签名地址，过期后失败。

## 下载

- 档案详情和编辑页都能从附件目录发起下载。详情页目录为只读，仍可下载有权读取的附件。双击普通文件也会发起下载。
- [附件面板](../../../../app/features/content/attachments/panel.ts)发起下载时提交所属条目、完整路径、附件 ID、固定链接中的读取版本 `version` 和下载角色。读取版本由 `attachment_access_version` 生成，与工作区命令使用的节点版本不同。[请求校验](../../../../server/trpc/schemas.ts)拒绝仅带路径的旧请求。
- [目录下载](../../../../server/services/content/attachments/uploads/upload.service.ts)签发前核对条目、路径、附件 ID 和读取版本。文件已删除、路径换了文件或读取版本变化时返回 404，提示刷新后重试。通过权限检查后签发的地址有效期 300 秒，使用 `Content-Disposition: attachment`。协议目录须有协议管理『完全』，并核对含系统版本目录的完整路径。公开正文的读取链接不授予协议目录下载权。
- 下载处理过的图片时默认取 WebP，名称使用实际格式的扩展名（`image_download_name`）。备用版由固定链接按 `Accept` 选择。原图下载用上传时记下的名字，其他文件用附件名（`attachment_download_name`）；
- 附件目录里双击有权读取的图片会预览该条目的显示版（`app/features/content/attachments/panel.ts`）。删减版从它自己的公开条目打开。

## 无权时的显示

- `buildPublicContentHtmlBody` 裁去正文 `<good>` 的属性及其内容，`projectContentHtml` 在相应位置给出占位『你无权查看此处的机密内容』。无权读机密的详情请求只收到裁剪后的投影。
- 无权、且没有删减版的机密附件卡片和图片，渲染成占位『你无权查看此处的机密附件』。有权读删减版时渲染删减版，见 [STML 正文里的机密附件](../2_STML/AGENT-DESIGN.md#正文里的机密附件)。 公开文件只有受保护的原图时，正文提示『你无权查看此处的原图』，附件面板说明缺少原图权限。
- 档案详情页也展示附件目录。机密条目的名称和项目正常显示，能打开、预览或下载的内容随读取权限决定。
- 双击附件行或按 Enter 时先判断当前读取权限。无权打开机密附件且有删减版时，提示「你**无权打开此机密附件**，但可查看其删减版~」。无删减版时提示「无权打开此机密附件！」。
- 详情页收到读取权限变化时按当前权限重新请求正文。机密读取权限撤销后，旧的完整正文在新投影到位前退出显示。固定链接的服务端鉴权按请求时的权限执行。

### 冻结协议附件

公开正文的[固定链接](../../../../server/services/content-attachments.service.ts)附 `policy_version`，值为版本行 ID，另有附件自身的 `version`。两者的用途不同。

1. [应用签发](../../../../server/services/content/attachments/attachment-access.service.ts)时，带 `policy_version` 就按指定版本核对，管理者也一样。该版须与文件同属一份协议、已生效且未取消，版号不得早于文件冻结版号。公开引用须直接指向该文件或覆盖它的目录，沿途目录必须公开且冻结时间不晚于子项。没有这一参数的协议链接只供管理者使用。原图另查本类型的权限。
2. ESA 签名地址只带读取凭据。凭据的 `revision` 绑定附件状态、冻结版号和对象身份，冻结后旧草稿签名失效。签名地址不带 `policy_version` 或 OSS 版本号。
3. [边缘回调](../../../../server/services/content/attachments/edge-read.service.ts)复查当前管理权限，或查**任一**满足上述条件的生效版本。旧版仍可提供公开引用。某版失去资格后，该版固定链接不能再按它签发。只要另一版仍覆盖同一文件、凭据和对象仍有效，已签出的公开地址在过期前仍可通过复核。

每次 GET、HEAD 和 Range 请求（包括缓存命中）先检查权限、引用范围、角色、对象键与 revision。释放数据库连接后，仅对冻结协议附件调用一次 OSS GetObjectMeta，按所选普通文件、显示版、回退版或原图比对当前 ETag、OSS 版本号和大小。对象缺失或不一致时拒绝授权，查询故障时返回 503。应用不接收文件字节。

该机制依赖唯一对象键和业务冻结。元数据查询与 ESA 取件之间仍有时间窗口，且查询无法验证缓存中的实际字节。异常覆盖时须核查源对象与缓存，恢复后清理受影响的缓存再验收。
