# AGENTS

- 现行文件只有 README.md、AGENTS.md、REQUIREMENTS.md、BOARD.md；别的说明一律不写，过时就删。
- 只用合成数据，不连生产，不提交密钥或客人资料。
- 部署和改动线上环境要先得到主人同意。
- 改代码先跑 `cd v2 && pnpm lint && pnpm typecheck`，测试交给 PR 上的 CI。
- 写东西要短，结论先行；注释只写"为什么"。

## 协作

- GitHub 是唯一的协作面：任务在 BOARD.md，任务说明在 Issue，交付在 PR，讨论在评论。不靠本地记忆或聊天记录；接手先读这四个文件和开着的 PR。
- PR 写清：对应 Issue、结果、测试数字（哪些是执行者报的、哪些是主管复跑的）、用的模型；改界面附前后截图。
- 分工：主管（Claude）定方向、拆任务、审查、合并。Codex gpt-6.2-sol 做写清文件和验收的修改、测试、清理；gpt-6.3-astra 做设计、审查、大范围改动；agy（Gemini）出第二意见，也写边界清楚的前端改动。
- Codex 最多 5 个任务并行，文件不重叠；碰到同一文件就叠在前一个分支上或排队。Codex 额度 2026-12-31 过期，优先用。
- 合并：功能和测试改动等 CI 绿；文档和几行的小改动主管看过直接合。每合并约 5 个 PR 做一次只读审查（Astra、Gemini、Opus 轮换），审查以 PR 交 `docs/reviews/*.md`，裁决进 BOARD 后删掉。
- 测试：本机只跑 lint 和 typecheck，不开浏览器、不跑 Playwright 或 Docker。PR 上默认只跑 check（lint、typecheck、单测）；主管给涉及迁移、写入路径、门锁设备或整页流程的 PR 加标签 `ci:full`，才跑集成、e2e、Windows 单测和打包。合并到 main 后跑一次全量，连续合并只跑最新一次；每天北京时间 03:00 兜底一次。主管不在本机复跑。
- 少跑无效 CI：主管看过 diff、代码定稿后才加 `ci:full`；全量失败后把修复攒齐一次推送。查失败用 `bash v2/tools/ci/failures.sh <PR 号或 run id>`，不读整份日志。改了页面角色、文案或测试数据，先搜 e2e 和集成测试里的定位器与造数写法；新集成测试照抄已有的建房建床写法；单条 e2e 控制在 60 秒内。新用例以需求编号命名，先扩已有同需求用例，不按任务号新开；e2e 只验整页流程，PR 截图用 `@shots`，加 `ci:shots` 标签单独跑。

## 钉钉联调（dws）

钉钉官方 CLI [dws](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli) 只用来核对钉钉真实返回什么：审批模板的控件编号和类型、一条审批实例的原始字段，以及在测试模板上发合成审批。它不是项目依赖：不进 `package.json`、CI 和服务器，产品代码只走 `v2/packages/providers` 里的钉钉接入。

- 安装和登录归主人：主人在自己电脑上 `dws auth login`，以本人身份访问企业数据；企业管理员要先在开发者后台的"CLI 访问管理"里开通。Codex、agy 不安装、不登录，不读 `~/.dws`。只装 `dws.exe` 本体，不装它附带的 Agent Skills：触发描述太宽，还带批量同意审批的脚本。
- 需要真实结构时，在回复里写明要查什么（模板编号或实例号），由主管执行。主管只用查询命令，加 `--format json` 并用 `--jq` 只取需要的字段：
  - `dws oa approval form-schema --process-code <模板编号>`：控件编号、类型、标题
  - `dws oa approval detail --instance-id <实例号>`：一条审批提交的原始字段
  - `dws schema "<命令>" --compact`、`dws <命令> --help`：确认命令和参数
- 能用查询命令确认的（模板结构、审批状态、提交和同意时间），不再让 skydive 等界面代理操作钉钉后台；界面代理只做 CLI 做不了的事，比如改应用配置、扫码。
- 写操作（发起、同意、拒绝、撤销、转交审批，改模板，`dws api` 的非 GET 请求，发消息、建待办）每次都要主人同意，只用于测试模板和合成数据，先 `--dry-run`，不随手加 `--yes`。
- 查到的结果不原样贴进仓库或 Issue：去掉真实姓名、userId、corpId、电话，只保留控件编号、类型和数据形状。真实形状和测试夹具不一致时，改接入层，再把形状用合成数据补进 `v2/packages/providers` 的测试。例：日期区间控件的名称是 `["住宿日期","结束时间"]` 这样的数组（#123）。
