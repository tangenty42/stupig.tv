# TODO：全站待办

- 本文档状态：DONE
- 覆盖范围：全站待做、待裁定和暂缓的事项。首次汇总于 2026-12-04

这里是全站待办入口。每项状态维护一份，领域 AGENT 保留裁定、现状与验收证据，专项清单维护逐项结果。条目完成后从本表移出，并在领域文档或 PR 留下必要的结果。 [文档分工](README.md#文档分工)

## 近期

- [ ] **清理框架、账号与页面的闲置入口。** [框架](2_domains/0_framework/AGENT.md#文档注释和遗留代码盘点) · [账号](2_domains/1_accounts/AGENT.md#2026-12-04-文档与遗留代码盘点) · [平凡页面](2_domains/2_pages/AGENT.md#文档注释和遗留代码盘点) · [控制台](2_domains/3_admin/AGENT.md#说明与使用者)
  - [x] 删除框架闲置 getter `get_last_trpc_request_at()`，复核 Nuxt 自动导入。
  - [x] 删除账号闲置鉴权 helper `require_admin_user()` 及其专属测试和旧 mock，复核管理入口权限。
  - [x] 删除联系页空的 `<script setup>`。
  - [ ] 先将身份切换后丢弃在途旧结果的断言移到现用失效入口，再删除 `QueryClient.invalidate_all()`。
  - [ ] 清理闲置同步类型分支，复核相关调用。
  - [ ] 控制台的目标用户查询可独立改名，以反映它只检查用户存在。
- [ ] **清理上传和档案的闲置帮助函数。** 上传可单独删除单件受理 `begin`、两只旧传输 helper 和旧句柄键函数，复核分片封口、续传及回执。档案的封面、附件按 ID 读取和仅供单测的图片 helper 可按所属模块处理。 [附件与上传](2_domains/4_content/4_attachments/AGENT.md#附件上传的闲置入口) · [封面](2_domains/4_content/0_stories/AGENT.md#2026-12-04-文档与遗留代码盘点) · [图片](2_domains/4_content/5_images/AGENT.md#已确认的清理范围) · [附件读取](2_domains/4_content/6_access/AGENT.md#文档注释和遗留代码盘点)
- [ ] **简化档案写侧的重复机密检查。** 处理 `full` 已涵盖的二次检查和恒真入参，保留事务内身份与权限复核以及公开读取投影，复验权限降级、封禁和机密内容操作。 [档案总则](2_domains/4_content/AGENT.md#2026-12-04-文档与遗留代码盘点)
- [ ] **更新已证实过时的技术说明和注释。** 按模块修正框架同步与心跳、普通页公共请求、控制台状态与复制入口、账号 JWT、草稿让权与共享列表、附件每文件大小上限和封口条件、图片和附件读取、预热和后台状态命令的说明。保留作者原话和历史验证记录。 [各域依据](2_domains/AGENT.md#文档注释和遗留代码盘点)
- [ ] **移除闲置 Markdown 入口并迁移仍在用的测试夹具。** 可先删 `create_markdown_lint()`。迁移仍使用旧 Markdown 渲染和旧语言扩展的 CSS、浏览器和草稿回放测试后，再处理旧复制、补全与正文回放。用当前版 STML 的渲染和编辑入口承接断言，保留共用 CSS、现用迁移投影和冻结历史。 [STML](2_domains/4_content/2_STML/AGENT.md#2026-12-04-文档与遗留代码盘点) · [附件复制](2_domains/4_content/4_attachments/AGENT.md#附件上传的闲置入口) · [引用重放](2_domains/4_content/3_references/AGENT.md#2026-12-04-文档与遗留代码盘点)
- [ ] **测量并缩短测试耗时。** #95 的生产 CSS 和懒加载样式验收用时 8 分 41 秒。先分开测量 E2E 的构建、应用启动和用例执行，以及 Vitest 的准备和执行。用相同测试范围对比改动前后。 [CI 记录](https://github.com/tangenty42/stupig.tv/actions/runs/47496714875) · [测试流程](1_workflows/2_test/DESIGN.md)
- [ ] **核对关键流程的测试覆盖。** 按实际行为审查草稿、上传、权限和更新提示，保留关键端到端场景及浏览器特有行为，把重复规则验证归到单测或组件测试。检查照抄源码步骤的单测和写死组件内部实现的断言。 [测试编写](1_workflows/2_test/AGENT-DESIGN.md#编写与定向运行)
- [ ] **在下次正常发布时验收版本更新提示。** 在发布前打开普通页和编辑页，发布后核对提示时机，以及编辑页保存、暂停上传、确认刷新和恢复的表现。 [实现说明](2_domains/0_framework/AGENT-DESIGN.md#应用版本更新) · [浏览器回归](../tests/e2e/app-version-update.spec.ts)
- [ ] **整理 AGENT 历史和验收记录。** 按领域压缩流水记录，保留有效裁定、现存偏差与必要验收证据。补录框架场景的 CI 结果及旧附件删列迁移的后续证据，旧组件目录整理批次的验收按原范围查找已有记录。 [框架验收](2_domains/0_framework/AGENT.md#待办) · [图片验收记录](2_domains/4_content/5_images/AGENT.md#待办) · [架构验收记录](0_overall/1_architecture/AGENT.md#待办)

## 稍后

- [ ] **完成剩余的界面运行验收。** 以审查清单的逐项状态和较新验收记录为准。优先复核删除确认框在明暗主题下的说明、目录重名上传、附件图标与尚未验收的状态变更分支。 [UI 审查索引](TMP-UI-AUDIT.md#填写与验收约定) · [框架验收场景](2_domains/0_framework/AGENT.md#待办) · [附件验收场景](2_domains/4_content/4_attachments/AGENT.md#待办)
- [ ] **补附件读取的现场验收。** 选超过一小时的视频或大文件核对签名到期前后的播放、拖动和续传。核对 ESA 缓存命中后撤权的请求结果，以及从旧页面打开已删除或改为机密的附件时的提示。 [附件读取验收场景](2_domains/4_content/6_access/AGENT.md#待办) · [ESA 验收场景](1_workflows/2_test/AGENT-DESIGN.md#真实云端与系统验收) · [已完成的生产读写验收](1_workflows/3_deliver/AGENT.md#2026-11-29-生产档案-18-验收)
- [ ] **核对生产控制台授权。** 核对权限迁移后原有管理人员是否仍具备实际所需权限，需管理用户的人员由人类确认管理员身份。 [账号验收记录](2_domains/1_accounts/AGENT.md#待办)
- [ ] **清理本项目的 ACR 历史恢复材料。** 人类确认不承诺旧版本回退。逐套核对五套配置及其镜像的项目归属，再安排清理。 [GHCR 切换与历史恢复配置](1_workflows/3_deliver/AGENT.md#2026-12-04-ghcr-切换与-acr-清理)
- [ ] **核对旧 Content 明细和保护记录。** 活跃 pin 仍用于对象退役和存储审计。按旧源退出流程核对恢复范围、归档和保护交接。 [归档与退役](1_workflows/4_maintain/AGENT-DESIGN.md#迁移明细归档与退役)
- [ ] **分别收窄历史数据兼容。** 已核对的副本中没有非空 `cover_label`、仅旧解析器可读的引用、旧 STML 提示或旧回执形状。按各自消费者与恢复边界准备清理。已完成上传仍有旧删减意图，继续解码或先转换终态。 [封面](2_domains/4_content/0_stories/AGENT.md#2026-12-04-文档与遗留代码盘点) · [引用](2_domains/4_content/3_references/AGENT.md#2026-12-04-文档与遗留代码盘点) · [STML](2_domains/4_content/2_STML/AGENT.md#2026-12-04-文档与遗留代码盘点) · [上传兼容](2_domains/4_content/4_attachments/AGENT.md#附件兼容行为与待裁定)
- [ ] **在下次 OSS 专项盘点前核对独立盘点身份。** 验证目标环境已有专用用户、正确策略和可用凭据。 [维护待核对事项](1_workflows/4_maintain/AGENT.md#待核对与既有决定)
- [ ] **评估可选的维护工具改进。** 核对预热策略输出是否可只加载 ESA 配置，以及样本导出是否需要输出文件参数和跨平台验证。 [维护候选](1_workflows/4_maintain/AGENT.md#待核对与既有决定)

## 待裁定

- [ ] **请人类复核封面条文。** 默认按评分的条文已同步。封面可按需明确使用公开删减版及既有回退。 [既有裁定和建议](2_domains/4_content/0_stories/AGENT.md#人类裁定) · [现行 LAW](2_domains/4_content/0_stories/LAW.md)
- [ ] **请人类复核导航条文的页面范围。** 按已有未知地址沿用 Nuxt 报错页的裁定，确认是否将导航栏条文的「每个页面」改为「各常规页面」。 [框架条文建议](2_domains/0_framework/AGENT.md#文档注释和遗留代码盘点) · [既有人类裁定](2_domains/2_pages/AGENT.md#1-不存在的网址显示什么)
- [ ] **审核仍需人类取舍的 UI 文案。** 按待审记录核对用词与中点，沿用已裁定的权限徽章、管理员称呼和弹窗文案。 [文案审查](TMP-UI-AUDIT.md#填写与验收约定) · [已裁定项目](TMP-UI-AUDIT.md#批次-10-裁定)
- [ ] **确认是否安排生产边缘预热及自动清理。** 启用前核对交付、权限、额度、观察结果和实际外部状态。 [预热条件](2_domains/4_content/7_storage/AGENT.md#待办) · [维护边界](1_workflows/4_maintain/AGENT.md#待核对与既有决定)

## 暂缓

- [ ] **发布期间的 502 过渡页。** 部署期间首次访问遇到 502 时由网关显示过渡页，探测到应用恢复后打开用户原先请求的地址。 [公网就绪检查](../scripts/deploy/verify-public.ts)
- [ ] **版本刷新与未提交弹窗的协作。** 现行版本提示已上线。未提交弹窗的处理按需恢复。 [版本提示记录](TMP-NOW.md#公共界面账号与运维)
- [ ] **扩展历史浏览器验收。** 涉及正式 Chrome／Edge 80、Safari 13.1 和旧引擎的完整业务覆盖。 [既有决定](1_workflows/2_test/AGENT.md#已知边界与既有决定)
- [ ] **旧版本静态资源保留。** 当前保留既有发布取舍，出现旧页资源加载故障或使用条件变化时再评估。 [发布记录](1_workflows/3_deliver/AGENT.md#历史证据与已接受的边界)
- [ ] **自动恢复与定期恢复演练。** 明确需要时，再核对实际恢复身份、精确对象版本与内容、备份保留和恢复目标。 [既有决定与验收缺口](1_workflows/4_maintain/AGENT.md#待核对与既有决定)
- [ ] **独立 worker 交付。** 有真实容量或部署需求时，补生产交付和多实例验证。 [交付边界](1_workflows/4_maintain/AGENT.md#待核对与既有决定)
