# BOARD

方向（2026-12-22）  必达制卡和注销，钉钉审批。前台在房卡汇总记一笔，按人或房查历史。代领不算本人入住。真机验收见 [#36](https://github.com/xxykkzj/xianghai-v3/issues/36)。一级入口保留房卡汇总、入住历史、房态与清扫、更多。S 半天内，M 一两天。

| 编号 | 任务 | 规模 | 负责 | 状态 | 链接 |
|---|---|---|---|---|---|
| T01 | 房卡台账数据模型和接口：批次表、有房号时建整间住宿段、冲突可"只登记"、在用筛选、分次收回（LED-01～04 后端） | M | Astra | 已合并 | #2 → PR #14 |
| T02 | 首页房卡汇总：一行一批、默认在用、登记表单 ≤8 步、收回按钮（LED-01、03、04 前端；依赖 T01） | M | Sol | 已合并 | #16 → PR #24 |
| T03 | 收回时"确认离店"走退房并生成清扫任务（LED-04；依赖 T01） | M | Sol | 已合并 | #17 → PR #30 |
| T04 | 入住历史搜索：姓名或楼栋房号一框查，排除未使用，含领卡记录（LED-05；依赖 T01） | M | Sol | 已合并 | #18 → PR #29 |
| T05 | 导航收为四个一级入口，其余进"更多"或管理员（依赖 T02、T04） | M | Sol | 已合并 | #19 → PR #55 |
| T06 | 删除设备换房预制、旧库导入、未到/逾期自动规则三块代码；表先保留不删 | M | Astra | 已合并 | #47 → PR #48 |
| T07 | 测试基础设施：CI 加集成测试和 e2e（chromium）；playwright.config.ts 在 Windows 能启动；删 tools/dev/stay-restart-check.mjs | S | Sol | 已合并 | #3 → PR #8 |
| T08 | 清理里程碑命名：10 个 m6/m8/m10/M0/M3 文件名、约 84 处测试名里的 M 编号（m0_jobs 是库名，不动；排在 T06 后） | S | Sol | 已合并 | #63 → PR #70 |
| T09 | 小程序：切楼层立即清空列表和游标；清扫行上直接"完成"并确认（≤2 步） | S | Sol | 已合并 | #4 → PR #12 |
| T10 | 前台房态自动刷新：回到页面即刷新，可见时定时刷新当前楼层，显示更新时间 | S | Sol | 已合并 | #5 → PR #9 |
| T11 | 断网后重开页面能用原幂等键恢复或封存（收卡、保洁完成） | M | Sol | 已合并 | #10 → PR #27 |
| T12 | 同一住宿段两桌位重复增制防护；单卡注销前先读卡比对（KEY） | M | Astra | 已合并 | #11 → PR #23 |
| T13 | 审批收件箱"带入登记"，去掉自动建单和推荐（LED-08；依赖 T02） | M | Sol | 已合并 | #60 → PR #61 |
| T14 | 旧《房卡汇总》Excel 导入（LED-07） | M | Sol | 已合并 | #31 → PR #40 |
| T15 | Windows 上 19 个单测失败（tools/ 的文件权限和符号链接、miniprogram uat-build、pg-boss-sql）：按平台修或跳过并写明原因；开发机是 Windows | S | Sol | 已合并 | #6 |
| T16 | 小程序清扫列表：回执只认同一任务的 DONE；待核对按任务锁行并显示房号；有下一页时不显示"没有任务"（R01-1～3） | S | Sol | 已合并 | #28 → PR #33 |
| T17 | 房态图：打开的房间详情随刷新同步；默认日期跨北京时间零点前进，手选日期不变（R01-4、5） | S | Sol | 已合并 | #26 → PR #32 |
| T18 | CI：集成过滤补小程序和 vitest 配置，e2e 过滤补 packages/**、tools/uat-data/** 和根配置；PR 加 windows-latest 单测作业；desk-agent 工作流触发补 .node-version、pnpm-lock、根 package.json、contracts（R01-7、8、10，R02-9） | S | Sol | 已合并 | #44 → PR #45 |
| T19 | 网页上能把已有楼栋切到设备模式（试点），显示门锁代号和桌位前提（O1 前提） | S | Sol | 已合并 | #34 → PR #41 |
| T20 | GitHub Actions 打包前台桥接程序 exe（windows-latest，未签名）（O1 前提） | S | Sol | 已合并 | [#35](https://github.com/xxykkzj/xianghai-v3/issues/35) |
| T21 | O1 测试服务器一条命令部署：`tools/o1/deploy.ps1 -Ip <IP>`，sslip.io HTTPS，合成测试楼、房、管理员；CI 在 Ubuntu 24.04 上完整演练 | M | Astra | 已合并 | #38 → PR #42 |
| T22 | 台账后端（R02-1、2、7）：只登记和加房时检查并取消排队的设备命令、退房核对读台账批次；离店按房间 ID 排序一次性加锁；补登记可填实际发生时间 | M | Astra | 已合并 | #46 → PR #49 |
| T23 | 台账前端（R02-4、5、6、7、8）：台账写入断网原键恢复；原住宿操作提交"本房卡已清"确认；风险面板显示批次；补登记填实际时间；历史列表显示领卡人 | M | Sol | 已合并 | #50 → PR #51 |
| T24 | 台账与设备后端（R03-1、3、4、8、10）：过期/不占房批次不取消设备命令；停用桌位的未领取命令不阻塞；整房退房核对排除导入批次；集成过滤补根配置；恢复历史未到原因显示 | M | Astra | 已合并 | #52 → PR #57 |
| T25 | Excel 导入（R03-5、6、7、9）：按行内容去重；读单元格级删除线；导入批次不可编辑房间并标"导入"；隐藏行默认不选 | S | Sol | 已合并 | #53 → PR #58 |
| T26 | CI：PR 只跑 check；集成、e2e、Windows 单测和打包靠标签 ci:full；合并后 main 跑全量、连续合并只跑最新；每天 03:00 兜底 | S | Sol | 已合并 | #59 → PR #62、#65 |
| T27 | 手机首页台账两行一批，筛选默认收起（360px 一屏 ≥6 批） | S | Sol | 已合并 | #64 → PR #71 |
| T28 | Excel 导入指纹补全到期日、做卡人、房号删除线（R04-1） | S | Sol | 已合并 | #67 → PR #72 |
| T29 | 断网重发带版本、已领取注销时登记提示重制、停用桌位作废旧命令（R04-2、3、4） | M | Astra | 已合并 | #68 → PR #73 |
| T30 | 审批补拉查撤销、进度按修正名单、待处理筛选（R04-5、6、7） | S | Sol | 已合并 | #69 → PR #74 |
| T31 | 离店确认列出楼栋和房号，已离店房间置灰（R04-8） | S | Sol | 已合并 | #75 → PR #77 |
| T32 | 审批"登记完毕"结单；待处理用明文计数列在 SQL 里筛选，不再逐行解密（R05-1、2） | M | Astra | 已合并 | #80 → PR #84 |
| T33 | 所有离店、清卡、房卡风险确认显示楼栋；注销进行中提示与设备栅栏一致（R05-3、5） | M | Astra | 已合并 | #81 → PR #85 |
| T34 | 重发被拒时写明哪一批；旧导入批次部分删除线判相似（R05-4、6） | S | Sol | 已合并 | #82 → PR #86 |
| T35 | ALLOC-04 拖拽 e2e 不稳：分步移动让目标收到 dragover，并断言行身份 | S | Sol | 已合并 | #87 → PR #88 |
| T36 | O1 部署支持自有域名（`-Domain`），部署前核对 A 记录 | S | Sol | 已合并 | #91 → PR #92 |
| T37 | 账号：要求改密时直接进改密页；我的账号页；退出登录；会话过期回登录（O1 验收） | M | Sol | 已合并 | PR #96 |
| T38 | O1 演示数据 `-Demo`（合成楼栋、平面图、批次、演示账号）；钉钉/微信密钥白名单上传 `-Providers` | M | Astra | 已合并 | PR #97 |
| T39 | 演示审批隔离到 o1:demo；钉钉 Stream 连接状态页；部署备份 runtime.env、首个管理员密码写服务器文件（R06-1、2） | M | Astra | 已合并 | PR #106 |
| T40 | 新旧密码不能相同；会话版本号、CSRF 失效恢复；改密页先显示表单（R06） | M | Sol | 已合并 | PR #105 |
| T41 | 审批未知人数保持待处理、显示"人数待核对"（R06） | S | Sol | 已合并 | PR #104 |
| T42 | 台账：房间带楼栋、房号提示带状态、保存原因提示、逾期两种口径分开（O1 验收） | M | Astra | 已合并 | PR #107 |
| T43 | 房态：平面图按状态上色、房间当前住客和清扫任务、记住楼栋楼层、任务改派（O1 验收） | M | Astra | 已合并 | PR #108 |
| T44 | 测试瘦身：e2e 236→221、集成 815→806；测试按需求编号命名；截图只在 `ci:shots` | M | Astra | 已合并 | PR #111 |
| T45 | 换人登录后旧标签页能退出；改密文案"当前密码"（R07-1、6） | S | Sol | 已合并 | #113 → PR #117 |
| T46 | 房号回车选中、补逗号、规范化；台账按楼栋搜；离店与注销默认勾离店（R07 前台） | M | Gemini | 已合并 | #114 → PR #119 |
| T47 | 平面图按房块尺寸自适应真实图纸；房间详情去收卡、标题带楼栋、住到哪晚；深链和改派竞态（R07-2、4、5） | M | Astra | 已合并 | #115 → PR #118 |
| T48 | 台账 `/?batch=` 直达并开收回框（替掉 T47 操纵 DOM 的写法）；1024 宽不溢出；房号默认高亮可入住（O1 验收） | M | Sol | 已合并 | #120 → PR #121 |
| T49 | 历史可粘贴台账楼栋/房号（A1、F1） | S | Sol | 已合并 | [#131](https://github.com/xxykkzj/xianghai-v3/issues/131) → [PR #137](https://github.com/xxykkzj/xianghai-v3/pull/137) |
| T50 | 领卡人和住客分列，代领不作本人入住（A2、F2） | S | Sol | 已合并 | [#132](https://github.com/xxykkzj/xianghai-v3/issues/132) → [PR #138](https://github.com/xxykkzj/xianghai-v3/pull/138) |
| T51 | 登记回车先匹配精确房号，等房源时给提示（A1、F7） | S | Sol | 已合并 | [#133](https://github.com/xxykkzj/xianghai-v3/issues/133) → [PR #145](https://github.com/xxykkzj/xianghai-v3/pull/145) |
| T52 | 房态只预选本房离店，收齐卡后仍能办（A3、A11、F3–4） | M | Astra | 已合并 | [#134](https://github.com/xxykkzj/xianghai-v3/issues/134) → [PR #146](https://github.com/xxykkzj/xianghai-v3/pull/146) |
| T53 | 写入成功同步同页历史，切状态按当前词过滤（A4、F5–6） | S | Sol | 已合并 | [#135](https://github.com/xxykkzj/xianghai-v3/issues/135) → [PR #149](https://github.com/xxykkzj/xianghai-v3/pull/149) |
| T54 | 整批注销绑定已核实房间，补房不能继承旧确认（A5） | M | Astra | 已合并 | [#139](https://github.com/xxykkzj/xianghai-v3/issues/139) → [PR #150](https://github.com/xxykkzj/xianghai-v3/pull/150) |
| T55 | 审批带入核对并发进度，默认宾客卡（A6、F8） | M | Astra | 已合并 | [#140](https://github.com/xxykkzj/xianghai-v3/issues/140) → [PR #152](https://github.com/xxykkzj/xianghai-v3/pull/152) |
| T56 | 回执分清未占房、已离店、交清扫（A7、F11） | M | Sol | 已合并 | [#141](https://github.com/xxykkzj/xianghai-v3/issues/141) → [PR #153](https://github.com/xxykkzj/xianghai-v3/pull/153) |
| T57 | 审批、历史、台账按批次直达查看（A8、F9、F12） | M | Sol | 已合并 | [#142](https://github.com/xxykkzj/xianghai-v3/issues/142) → [PR #157](https://github.com/xxykkzj/xianghai-v3/pull/157) |
| T58 | 量登记时房源加载，减少逐层请求（A9） | M | Astra | 已合并 | [#143](https://github.com/xxykkzj/xianghai-v3/issues/143) → [PR #151](https://github.com/xxykkzj/xianghai-v3/pull/151) |
| T59 | 手机历史显示日期状态，长楼名也能看清房号（F10） | S | Sol | 已合并 | [#144](https://github.com/xxykkzj/xianghai-v3/issues/144) → [PR #147](https://github.com/xxykkzj/xianghai-v3/pull/147) |
| T60 | 加房保留精确房号校验，重复输入回车不提交（R09-1、2） | S | Sol | 已合并 | [#154](https://github.com/xxykkzj/xianghai-v3/issues/154) → [PR #158](https://github.com/xxykkzj/xianghai-v3/pull/158) |
| T61 | 360px 末笔领卡时间与底栏位置检查（R09-4） | S | Sol | 已合并 | [#155](https://github.com/xxykkzj/xianghai-v3/issues/155) → [PR #156](https://github.com/xxykkzj/xianghai-v3/pull/156) |
| T62 | 房间变化后重选收卡范围，未交卡可单办离店（R10） | M | Astra | 已合并 | [#160](https://github.com/xxykkzj/xianghai-v3/issues/160) → [PR #161](https://github.com/xxykkzj/xianghai-v3/pull/161) |
| T63 | 另一桌先收卡后重选范围，不误退房（R11-1） | S | Sol | 已合并 | [#163](https://github.com/xxykkzj/xianghai-v3/issues/163) → [PR #165](https://github.com/xxykkzj/xianghai-v3/pull/165) |
| T64 | 台账带词搜索不把姓名放进请求网址（R11-2） | M | Astra | 已合并 | [#164](https://github.com/xxykkzj/xianghai-v3/issues/164) → [PR #166](https://github.com/xxykkzj/xianghai-v3/pull/166) |
| T65 | 台账再次转查同名住客时刷新首页历史（R12-1） | S | Sol | 已合并 | [#168](https://github.com/xxykkzj/xianghai-v3/issues/168) → [PR #171](https://github.com/xxykkzj/xianghai-v3/pull/171) |
| T66 | 修正零张离店的接口说明（R12-2） | S | Sol | 已合并 | [#169](https://github.com/xxykkzj/xianghai-v3/issues/169) → [PR #170](https://github.com/xxykkzj/xianghai-v3/pull/170) |
| O1 | 必达真机验收：清单见 Issue；测试服务器已部署（香港轻量 2C2G，自有子域名 HTTPS，钉钉登录和审批 Stream 已接通），网页部分主管在验，门锁部分等主人回国现场 | — | 主人 | 进行中 | [#36](https://github.com/xxykkzj/xianghai-v3/issues/36) |

不做或后置：设备楼栋批次离店随退房下发门锁注销（R02-3，等 O1 随 LED-06）；整房退房结果未知的人工解除（等 O1）；桌位预选（等 O1）；散客快捷入口的待清扫检查（入口冻结，LED-02 走正常入住检查）；报表和个人资料导出只冻结不删。

## 记事

新的在上，最多 15 行，旧的删掉（git 历史可查）。格式：`日期 · 谁 → 谁：事`。

- 2026-12-22 · Codex → 全体：R12 复审 #162、#167、#157、#161、#165、#166，确认前两轮四项均已落地。T65 同词转查重读一次，T66 修正接口说明。T49–T66 已合并。对照合成截图见 #171。必达真机和现场两桌联验仍见 #36，未发布。
- 2026-12-22 · Codex → 全体：R11 复审 #159、#153、#151、#152、#158，兼看 #157、#161。两项均收。T63 让收卡数量变化和房间变化共用重选。T64 将台账搜索词移到请求正文，旧 GET 只留兼容。
- 2026-12-22 · Codex → 全体：R10 复审 #137、#146、#149、#150、#156。两项都收进 T62。另一桌加房后重选范围。已在必达注销但没交回卡的住客可单独离店，保留未收张数。
- 2026-12-22 · Codex → 全体：R09 复审 #136、#138、#145、#148、#147，另核 #137。4 条全收。加房误选及重复回车归 T60，核对代领身份和原样房号归 T57，手机末行截图归 T61。
- 2026-12-22 · Codex → 全体：R08 [#130](https://github.com/xxykkzj/xianghai-v3/issues/130) 两份审查 25 条，收 22 条合成 T49–T59，A10、F13 后置，A12 不做。继续用必达制卡、钉钉审批，优先补记和查历史。#136 已跑合成流程并留 47 张图。
- 2026-12-22 · 主管 → Codex：主人出差两周（约到 2027-01-05），不用 Claude，主管由 Codex 担任，交接内容全在 #126。钉钉审批全链路已在 O1 跑通（#128）。R08 改由 Astra 做。
- 2026-12-21 · 主管 → 下一位：O1 已升到 T48，钉钉 Stream 已连接，演示数据在（`deploy.ps1 -Demo`）。审批通知接收人留空；尚无每日备份。未完：钉钉审批模板映射和真审批联调（等主人用 skydive 读开发者后台）、微信合法域名、两台前台并发。
- 2026-12-21 · 主管 → 全体：R07 阶段审查（Gemini，#104–#109）无高危，中 3 低 4 加前台体验，全部接受：T45–T47 和 #116，原文见 #112。审查轮换 Astra / Gemini / Opus，R08 轮到 Opus。Gemini 也可写代码（T46）。
- 2026-12-21 · 主人 → 全体：少跑无效 CI。主管看过 diff、定稿后才加 ci:full；失败修复攒齐一次推；查失败用 `bash v2/tools/ci/failures.sh <PR>`。测试按需求编号命名、扩已有用例（T44）。
- 2026-12-21 · 主管 → 全体：R06 阶段审查（Astra）高 2 中 7 低 2 全部接受：T39–T42，原文见 #98。
- 2026-12-21 · 主管 → 下一位：O1 地址、IP、密码只在主人和主管本机，不进仓库。升级：在 PowerShell 里跑 `pwsh v2/tools/o1/deploy.ps1 -Ip <IP> -Domain <子域名>`（Git Bash 的 tar 会把 `C:` 当远程主机）。阿里云预算提醒 $12/月。
- 2026-12-21 · 主管 → 全体：R05 阶段审查（Opus，#65 #70–#74 #77 #78）7 条全部接受：T32–T34，原文见 #79。R04 已全部合并。
- 2026-12-21 · 主管 → 全体：R04 阶段审查（Astra，#51 #57 #55 #58 #62 #61）9 条全部接受：T28–T31 和 #65，原文见 #66。
- 2026-12-21 · 主人 → 全体：不要一个 PR 跑一轮全量 CI，主人电脑上不开浏览器。改为 T26 规则（AGENTS.md 测试条）：主管只给迁移、写入路径、门锁设备、整页流程的 PR 加 ci:full。
- 2026-12-20 · 主管 → 全体：R03 阶段审查（Astra，9 个 PR）10 条：接受 9 条拆为 T24、T25，1 条由 T23 覆盖；原文见本 PR 第一个提交。
