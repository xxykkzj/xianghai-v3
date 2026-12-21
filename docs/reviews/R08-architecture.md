# R08 架构和代码审查

先让前台能按原样房号查到历史、分清谁领卡谁入住，再补收卡与审批并发保护。继续用必达制卡、钉钉带入、台账记一笔。保留 LED-02 占房、P2 功能和原有锁，O1 真机与设备联办后置。

基线为 `xxykkzj/xianghai-v3` main `89f89c67d48ac2ff88fc42dd24de22496b71123f`。按 #113–128 变更追读相关主路径，以下为合成场景静态推演，未连接实例或运行测试。路径均相对 `v2/`。S 为半天内，M 为一两天，L 为两天以上。

## 先修一线操作

- **A1 · M · 同一房号在登记和历史里含义不同。** 东楼 102 在住、1020 空闲，输入“东楼102”时，包含匹配去掉斜杠，精确排序却保留，回车可能选中 1020。复制台账的“东楼/102”到历史又查不到。统一房号比较规则，兼容空白和两种斜杠，保留前导零，先精确再按可用性排序，重号保留楼栋消歧。覆盖同一组登记、查询用例。见 `apps/web/src/ledger/form.ts:16–18,33–35,45–69`、`apps/web/src/components/home/CardBatchRooms.vue:135–153`、`apps/api/src/ledger-read.ts:74–89`、`apps/api/src/stay-history-read.ts:36–47,55–66`。
- **A2 · S · 代领人容易被当成住客。** 无名单整间登记后，搜代领人会看到“实际入住”与其姓名并排，详情才显示住客未登记。保留真实住宿段和按领卡人查询，在无住客的结果行直接写“领卡人 ××，住客未登记”，不从审批名单推算。见 `apps/api/src/stay-history-read.ts:87–97`、`apps/web/src/history/results.ts:9–12,39`、`apps/web/src/components/people/StayHistoryResults.vue:28–37,49,70–72`。
- **A3 · S · 收齐后仍在住，房态页失去离店入口。** 先全收后退房，批次退出默认在用列表，房态详情也隐藏“去收卡”。前台须切到已收齐重找，漏退会让房间一直在住、保洁没有任务。在住且已收齐时显示“办理离店”，复用现有批次直达和零张离店。见 `apps/web/src/components/RoomCurrent.vue:16–27`、`apps/api/src/ledger-read.ts:67–70`、`apps/web/src/components/home/CardLedger.vue:241–247`、`apps/api/src/integration/ledger.test.ts:297–327`。
- **A4 · S · 同页查到的历史在写入后仍是旧结果。** 先查某房再在首页办离店，成功回执只刷新台账，历史仍可能显示“在住”。让台账收到确定成功回执后通知首页，保留已输入条件，取消旧请求并从第一页重查。空查询无需请求。见 `apps/web/src/views/HomeView.vue:65–67`、`apps/web/src/components/home/CardLedger.vue:88–104`、`apps/web/src/components/people/StayHistorySearch.vue:25–26,55–76`。
- **A5 · M · 整批注销确认没有绑定房间范围。** 甲开着仅有 101 的收卡框，乙补加 102，甲随后按旧画面确认全批必达注销。已收数未变，整批标记生效，102 的旧卡风险也被过滤。反向顺序下已注销但未收齐的批次仍能加房。确认注销时在批次锁内比对所见关联 ID 集合，变化则列出房号重新确认。已注销批次补房也要重新核实注销范围。见 `apps/web/src/components/home/CardReturnForm.vue:58–61`、`packages/contracts/src/ledger.ts:57–66`、`apps/api/src/ledger-write.ts:83–96,107–118`、`apps/api/src/card-risk.ts:42–47`、`apps/api/src/room-checkout.ts:39–45`。
- **A6 · M · 审批剩余人数过期后仍能按原值保存。** 两台前台各看到剩余 2 人，分选不同房，沿用默认值可累计为 4/2。锁能串行写入，但请求只带审批 ID，计数更新也没有改审批版本。提交时带所见审批版本、总数和已办数，锁内发现变化就回显最新进度，让前台核对。保留明确选择的“再登记一批”。见 `apps/web/src/components/home/CardBatchForm.vue:14–20,56–60`、`apps/api/src/ledger-write.ts:59–69`、`packages/db/migrations/0039_approval_registration.sql:30–41`、`apps/api/src/integration/approval-http.test.ts:149–155`。
- **A7 · S · 过期补登记只记领卡，回执没说清。** 过期批次填了房号，服务器按既定规则只登记，界面仍笼统提示“已保存批次”。前台按实际入住找不到这笔。回执按返回的房间关联列出“只登记，未占房”的房号和待核对状态，保留过期补录规则。见 `apps/api/src/ledger-write.ts:56–73,107–109`、`apps/api/src/integration/ledger.test.ts:129–142`、`apps/web/src/components/home/CardLedger.vue:88–98`。
- **A8 · S · 关联批次可见却不能直达。** 同一领卡人分批办卡后，审批列出多笔文字，历史详情只链到订单。前台核对或收回还要按姓名重搜，容易选错批次。用已有批次 ID 加“查看批次”只读入口，另保留明确的“去收卡”动作，避免查历史自动打开收回表单。见 `apps/web/src/views/ApprovalDetailView.vue:287–293`、`apps/web/src/components/people/StayHistoryResults.vue:59–61,70–80`、`apps/web/src/components/home/CardLedger.vue:157–163,241–247`。

## 随功能修改精简

- **A9 · M · 每次开登记表都要等全楼房态。** 一次输入触发楼栋、每栋楼层、每层房态共 1 + 楼栋数 + 楼层数次请求。任一楼层失败，其他楼的房号也无法选择。用单次请求返回登记需要的房号、楼栋、性别和状态，复用现有房态计算，保存时仍在数据库锁内复核。见 `apps/web/src/ledger/api.ts:41–55`、`apps/web/src/components/home/CardBatchRooms.vue:92–107,159–165`、`apps/api/src/ledger-rooms.ts:93–101`。
- **A10 · M · 台账登记在持锁期间拼装两份未使用的完整订单。** 分房和入住分别读取订单视图，台账只取风险审计和住宿段，退房也丢弃逐单响应。两桌同时办理时增加等待。把写事实、审计与组装订单响应分开，普通订单接口继续组装，台账只组装批次回执。保留同房有序锁、版本校验、清扫和幂等。见 `apps/api/src/ledger-rooms.ts:48–52,61–81`、`apps/api/src/reservation-allocation.ts:110–112`、`apps/api/src/stay-common.ts:80–89`、`apps/api/src/ledger-departures.ts:58–65`、`apps/api/src/reservation-read.ts:66–74,92–100`。
- **A11 · S · 收卡按钮的判断重复三次。** 手机行、桌面行和批次直达各判一次“收回、离店与注销、补记注销”。加上房态入口后，更容易出现同一批次换页就找不到动作。提取一个按未收数、在住段和注销标记返回可办动作的纯函数，权限仍由页面检查。见 `apps/web/src/components/home/CardLedgerRow.ts:28–30`、`apps/web/src/components/home/CardLedger.vue:241–247,350–355`、`apps/web/src/components/RoomCurrent.vue:26–27`。
- **A12 · S · 历史“其他”没有数据来源。** 查询只生成住宿与仅领卡两类，其他计数写死为零，页面仍为不存在的第三类计算总数和按钮。当前用户看不到此按钮。精简页面为两类，旧契约暂保留零值兼容，无需新建数据类型。见 `apps/api/src/stay-history-read.ts:95–105,182`、`apps/web/src/components/people/StayHistorySearch.vue:30–35`、`packages/contracts/src/stay-history.ts:5–10,54`。
