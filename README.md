# 香海禅寺客房系统 v3

寺院客房管理：预订、分房、入住退房、团队、房卡、钉钉审批、保洁小程序、统计。目标是让前台和义工用起来比 Excel 省事。代码在 `v2/`（TypeScript、Vue 3、NestJS、PostgreSQL、pnpm），尚未上线。

## 本机启动

需要 Node 24.21+、pnpm 10.20（`corepack enable`）和 Docker。

```sh
cd v2
node tools/dev/start.ts          # 构建容器、建库、导入合成数据
node tools/dev/start.ts status
node tools/dev/start.ts stop     # 保留数据库卷
```

打开 <http://127.0.0.1:5173>，选合成的管理员、前台或保洁身份登录。本机凭据和密钥生成在 `v2/.runtime/dev/`，不进 Git。手动起服务时按 `v2/.env.example` 配置。

## 测试

```sh
cd v2
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test   # CI 跑这三项
pnpm test:integration                      # 真实 PostgreSQL/MySQL，需要 Docker
pnpm test:e2e                              # Playwright
pnpm verify                                # 全部检查
```

## 目录

- `v2/apps/`：`api` 后端，`web` 前台网页，`miniprogram` 保洁小程序，`desk-agent` 前台发卡器桥接程序
- `v2/packages/`：`contracts` 接口契约，`domain` 业务规则，`db` 迁移与类型，`providers` 钉钉/微信，`simulators` 模拟器
- `v2/tools/`：合成数据、旧库迁移、运维备份、性能演练

## 需求与进度

需求在 [REQUIREMENTS.md](REQUIREMENTS.md)，进度在 [BOARD.md](BOARD.md)。
