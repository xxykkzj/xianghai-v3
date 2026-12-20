# AGENTS

- 现行文件只有 README.md、AGENTS.md、REQUIREMENTS.md、BOARD.md；别的说明一律不写，过时就删。
- 只用合成数据，不连生产，不提交密钥或客人资料。
- 部署和改动线上环境要先得到主人同意。
- 改代码先跑 `cd v2 && pnpm lint && pnpm typecheck && pnpm test`。
- 写东西要短，结论先行；注释只写"为什么"。

## 协作

- GitHub 是唯一的协作面：任务在 BOARD.md，任务说明在 Issue，交付在 PR，讨论在评论。不靠本地记忆或聊天记录；接手先读这四个文件和开着的 PR。
- PR 写清：对应 Issue、结果、测试数字（哪些是执行者报的、哪些是主管复跑的）、用的模型；改界面附前后截图。
- 分工：主管（Claude）定方向、拆任务、审查、合并。Codex gpt-6.2-sol 做写清文件和验收的修改、测试、清理；gpt-6.3-astra 做设计、审查、大范围改动；agy（Gemini）出第二意见。
- Codex 最多 5 个任务并行，文件不重叠；碰到同一文件就叠在前一个分支上或排队。Codex 额度 2026-12-31 过期，优先用。
- 合并：功能和测试改动等 CI 绿；文档和几行的小改动主管看过直接合。每合并约 5 个 PR 做一次只读审查（Astra 为主，约 5 次插 1 次 Opus），审查以 PR 交 `docs/reviews/*.md`，裁决进 BOARD 后删掉。
