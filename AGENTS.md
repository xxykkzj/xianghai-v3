# AGENTS

- 现行文件只有 README.md、AGENTS.md、REQUIREMENTS.md、BOARD.md；别的说明一律不写，过时就删。
- 只用合成数据，不连生产，不提交密钥或客人资料。
- 部署和改动线上环境要先得到主人同意。
- 改代码先跑 `cd v2 && pnpm lint && pnpm typecheck`，测试交给 PR 上的 CI。
- 写东西要短，结论先行；注释只写"为什么"。

## 协作

- GitHub 是唯一的协作面：任务在 BOARD.md，任务说明在 Issue，交付在 PR，讨论在评论。不靠本地记忆或聊天记录；接手先读这四个文件和开着的 PR。
- PR 写清：对应 Issue、结果、测试数字（哪些是执行者报的、哪些是主管复跑的）、用的模型；改界面附前后截图。
- 分工：主管（Claude）定方向、拆任务、审查、合并。Codex gpt-6.2-sol 做写清文件和验收的修改、测试、清理；gpt-6.3-astra 做设计、审查、大范围改动；agy（Gemini）出第二意见。
- Codex 最多 5 个任务并行，文件不重叠；碰到同一文件就叠在前一个分支上或排队。Codex 额度 2026-12-31 过期，优先用。
- 合并：功能和测试改动等 CI 绿；文档和几行的小改动主管看过直接合。每合并约 5 个 PR 做一次只读审查（Astra 为主，约 5 次插 1 次 Opus），审查以 PR 交 `docs/reviews/*.md`，裁决进 BOARD 后删掉。
- 测试：本机只跑 lint 和 typecheck，不开浏览器、不跑 Playwright 或 Docker。PR 上默认只跑 check（lint、typecheck、单测）；主管给涉及迁移、写入路径、门锁设备或整页流程的 PR 加标签 `ci:full`，才跑集成、e2e、Windows 单测和打包。合并到 main 后跑一次全量，连续合并只跑最新一次；每天北京时间 03:00 兜底一次。主管不在本机复跑。
- 少跑无效 CI：主管看过 diff、代码定稿后才加 `ci:full`；全量失败后把修复攒齐一次推送。查失败用 `bash v2/tools/ci/failures.sh <PR 号或 run id>`，不读整份日志。改了页面角色、文案或测试数据，先搜 e2e 和集成测试里的定位器与造数写法；新集成测试照抄已有的建房建床写法；单条 e2e 控制在 60 秒内。
