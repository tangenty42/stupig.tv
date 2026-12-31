# TODO：全站待办

- 本文档状态：DONE
- 覆盖范围：全站待做、待裁定和暂缓的事项。首次汇总于 2026-12-04

这里是全站待办入口。领域 AGENT 记录具体步骤、裁定与验收证据，逐项状态在对应记录中维护。完成后从本表移出，在领域文档或 PR 留下结果。[文档分工](README.md)

## 近期

- [ ] **测量并缩短测试耗时。** #95 的生产 CSS 和懒加载样式验收用时 8 分 41 秒。先分开测量 E2E 的构建、应用启动和用例执行，以及 Vitest 的准备和执行。用相同测试范围对比改动前后。 [CI 记录](https://github.com/tangenty42/stupig.tv/actions/runs/47496714875) · [测试流程](1_workflows/2_test/DESIGN.md)

## 稍后

- [ ] **完成剩余的界面运行验收。** 优先看明暗主题下的删除确认、目录重名上传、附件状态图标和连带变化。只给实际核过的分支记结果。分组入口如下。
  - [通用界面与反馈](2_domains/0_framework/AGENT.md#待办) · [首页与联系方式](2_domains/2_pages/AGENT.md#待办) · [账号、登录与本人决定](2_domains/1_accounts/AGENT.md#协议与登录走查)
  - [跨页入口与控制台](2_domains/3_admin/AGENT.md#新增界面走查) · [档案各页](2_domains/4_content/0_pages/0_story/AGENT.md#待办) · [协议各页与发布](2_domains/4_content/0_pages/1_policy/AGENT.md#待办) · [共用页面](2_domains/4_content/0_pages/AGENT.md#待办) · [编辑与阅读](2_domains/4_content/AGENT.md#编辑与阅读走查)
  - [删除与引用](2_domains/4_content/3_references/AGENT.md#待办) · [附件上传与版本目录](2_domains/4_content/4_attachments/AGENT.md#待办) · [图片编辑与大图](2_domains/4_content/5_images/AGENT.md#编辑与大图走查)
- [ ] **补附件读取的现场验收。** 选超过一小时的视频或大文件核对签名到期前后的播放、拖动和续传。核对 ESA 缓存命中后撤权的请求结果，以及从旧页面打开已删除或改为机密的附件时的提示。 [附件读取验收场景](2_domains/4_content/6_access/AGENT.md#待办) · [ESA 验收场景](1_workflows/2_test/AGENT-DESIGN.md#真实云端与系统验收) · [已完成的生产读写验收](1_workflows/3_deliver/AGENT.md#2026-11-29-生产档案-18-验收)
- [ ] **协议上线前复核。** 人类审定正文、运营资料、适用范围和授权依据。核对首个管理员、首版用户协议生效前后的注册条件、切换时的权限与恢复。 [首版准备](1_workflows/0_setup/AGENT-DESIGN.md#首个管理员与首版用户协议) · [上线核对](2_domains/4_content/0_pages/1_policy/AGENT.md#上线前核对)
- [ ] **核对生产控制台授权。** 核对权限迁移后原有管理人员是否仍具备实际所需权限，需管理用户的人员由人类确认管理员身份。 [账号验收记录](2_domains/1_accounts/AGENT.md#待办)
- [ ] **清理本项目的 ACR 历史恢复材料。** 人类确认不承诺旧版本回退。逐套核对五套配置及其镜像的项目归属，再安排清理。 [GHCR 切换与历史恢复配置](1_workflows/3_deliver/AGENT.md#2026-12-04-ghcr-切换与-acr-清理)
- [ ] **核对旧 Content 明细和保护记录。** 活跃 pin 仍用于对象退役和存储审计。按旧源退出流程核对恢复范围、归档和保护交接。 [归档与退役](1_workflows/4_maintain/AGENT-DESIGN.md#迁移明细归档与退役)
- [ ] **在下次 OSS 专项盘点前核对独立盘点身份。** 验证目标环境已有专用用户、正确策略和可用凭据。 [维护待核对事项](1_workflows/4_maintain/AGENT.md#待核对与既有决定)
- [ ] **评估可选的维护工具改进。** 核对预热策略输出是否可只加载 ESA 配置，以及样本导出是否需要输出文件参数和跨平台验证。 [维护候选](1_workflows/4_maintain/AGENT.md#待核对与既有决定)

## 待裁定

- [ ] **审阅工作区的权威文档改动。** 档案封面、浏览量、草稿快捷键、协议与引用、原图权限、账号、控制台和导航等已有条文，按[领域对照](2_domains/AGENT.md#已裁定规则与权威文档的对照)核对原裁定。[协议 STML](2_domains/4_content/2_STML/AGENT.md#代码与-law-的出入)还须分清纯展示和需要回答的协议各要填什么。实现验收另见上方走查清单。
- [ ] **审核仍需人类取舍的 UI 文案。** 核对新增用词与中点，保留已确认的权限徽章、管理员称呼和弹窗反馈。 [文案与交互复核](2_domains/0_framework/AGENT.md#文案与交互复核)
- [ ] **确认是否安排生产边缘预热及自动清理。** 启用前核对交付、权限、额度、观察结果和实际外部状态。 [预热条件](2_domains/4_content/7_storage/AGENT.md#待办) · [维护边界](1_workflows/4_maintain/AGENT.md#待核对与既有决定)
- [ ] **确定协议相关资料的最终保留与销毁范围。** 草稿、注销、备份与冻结附件仍待裁定。版本和决定暂不自动清理。 [协议资料](2_domains/4_content/0_pages/1_policy/AGENT.md#上线前核对)

## 暂缓

- [ ] **清理已结束的登录会话。** 保留期限和触发方式待定，须保护有效会话、令牌、草稿租约及重新登录的账号。 [清理边界](2_domains/1_accounts/AGENT.md#已结束登录会话清理暂缓)
- [ ] **发布期间的 502 过渡页。** 部署期间首次访问遇到 502 时由网关显示过渡页，探测到应用恢复后打开用户原先请求的地址。 [公网就绪检查](../scripts/deploy/verify-public.ts)
- [ ] **版本刷新与未提交弹窗的协作。** 现行版本提示已上线。未提交弹窗的处理按需恢复。 [版本提示记录](2_domains/0_framework/AGENT-DESIGN.md#应用版本更新)
- [ ] **扩展历史浏览器验收。** 涉及正式 Chrome／Edge 80、Safari 13.1 和旧引擎的完整业务覆盖。 [既有决定](1_workflows/2_test/AGENT.md#已知边界与既有决定)
- [ ] **旧版本静态资源保留。** 当前保留既有发布取舍，出现旧页资源加载故障或使用条件变化时再评估。 [发布记录](1_workflows/3_deliver/AGENT.md#历史证据与已接受的边界)
- [ ] **自动恢复与定期恢复演练。** 明确需要时，再核对实际恢复身份、精确对象版本与内容、备份保留和恢复目标。 [既有决定与验收缺口](1_workflows/4_maintain/AGENT.md#待核对与既有决定)
- [ ] **独立 worker 交付。** 有真实容量或部署需求时，补生产交付和多实例验证。 [交付边界](1_workflows/4_maintain/AGENT.md#待核对与既有决定)
