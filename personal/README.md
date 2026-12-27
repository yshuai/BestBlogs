# BestBlogs 个人 AI 应用日报

把近期 AI 应用文章整理成一份中文日报。先读最多三条精选，再按主题或作者翻阅完整汇总。文章保留来源摘要和原文入口。模型默认关闭，不调用付费服务。只需本目录和 Node.js 26，不依赖上游私有服务。

## 立即试读

在仓库根目录执行：

```sh
cd personal
npm ci
npm test
npm run run
npm start
```

打开 [本机阅读页](http://127.0.0.1:8787)。`run` 采集公开订阅、处理已启用的模型任务，再写入 SQLite。`start` 只启动阅读服务。定时任务和阅读服务必须指向同一个 `DB_PATH`。可用 `PORT` 更换端口，用 `HOST` 指定监听地址，默认只监听本机。

想离线发给别人看，可生成包含公开样报的单文件 HTML。文件中不包含管理口令、模型密钥、个人偏好或反馈。离线打开后反馈只保存在当前浏览器。

```sh
node cli.js html > sample.html
```

## 每天什么时候更新

日报按北京时间归档。采集保留最近 48 小时，排除以前已经刊登的文章，也保留已经在已刊内容中的不同原始链接。首次运行会包含前一天的更新。某个源失败时其他源照常使用，页面列出覆盖状态。旧日期只读取库中已保存的候选，无法恢复订阅已经撤下的文章。

今日精选最多三条，需要达到 7 分并给出可执行动作。汇总保留未入选文章，区分直达原文、转载、待核实链接和仅摘要。作者和网站声明与独立复现分开显示。链接和订阅摘要均来自外部站点，其内容可能变动。

## 作者评分与个人证据

作者按稳定账号和主题分别记录。每个独立方法只算一次，同一方法的转载不增加次数。只使用早于日报日期的核验证据。成功和失败都达到可核算状态后，试算分为 `100 × (成功 + 2) / (成功 + 失败 + 4)`，已验证不足五项显示“样本不足”且不加权。它是已核查方法的可靠性估计，不是对所有说法的正确率保证。

打开日报的“偏好与证据”可填写关注作者、主题、手动信任名单和阅读节奏。管理口令也可以用来记录核验：填写作者标识、主题、方法、核验状态、公开依据链接与日期。状态分成功、失败、待验证和冲突。未核查、结果相互矛盾或条件不同的记录不当作成功或失败。收藏和阅读反馈只改变个人兴趣。规则筛选可独立使用；配置作者证据或偏好后，同分时优先可信作者，方法证据不足仍不能入选精选。

## 自有服务器

在本目录构建镜像并以非 root 用户运行。下面的端口只绑定到服务器回环地址。

```sh
docker build -t bestblogs-personal .
export ADMIN_TOKEN="$(openssl rand -hex 32)"
export MAC_TOKEN="$(openssl rand -hex 32)"
docker run -d --name bestblogs-personal --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v bestblogs-data:/data \
  -e ADMIN_TOKEN -e MAC_TOKEN bestblogs-personal
docker exec bestblogs-personal node cli.js run
```

如需通过浏览器远程管理，请为整个站点配置 HTTPS，优先通过 VPN 或带认证的反向代理访问。不要把管理令牌写进网址、镜像、Git 或公开页面。管理口令只保护 `/api/models*`、`/api/profile`、`/api/export` 和运行接口，不替代对私有阅读页的访问控制。

### 定时任务

同一数据库只运行一个调度端。若服务器 cron 使用 UTC，下面三条命令分别对应北京时间 07:45 采集、07:50 执行直连模型任务、08:00 定稿。已经定稿的日报不会被定时重跑替换；`cli.js run` 是明确的立即刷新操作。直连模型在 `collect` 时入队，因此需要单独的 `jobs`。

```cron
45 23 * * * docker exec bestblogs-personal node cli.js collect
50 23 * * * docker exec bestblogs-personal node cli.js jobs
0 0 * * * docker exec bestblogs-personal node cli.js publish
```

单机可用 `daily.plist.example`：替换工作目录和 `command -v node` 的绝对路径，将文件放到 `~/Library/LaunchAgents/` 后按需加载。模板按系统本地时区每天 07:45 执行 `run`，完成一次采集、模型任务和出报。Mac 需已登录、磁盘可访问。可先用 `node cli.js run` 手动验证。

## 接入 MLX-Serve 和自定义模型

启动服务前设置 `ADMIN_TOKEN`。打开阅读页的“模型设置”，输入同一管理令牌。新增连接时填写名称、协议、地址和模型 ID。预设会填入本机 MLX-Serve 的 `http://127.0.0.1:11234/v1`；可以刷新模型目录，也可以手动填写目录未列出的文本模型 ID。图像、音频、向量和重排模型不能用于文字任务。模型下载、加载、卸载由 MLX-Serve 管理。

密钥只通过引用连接。例如为连接填写 `MODEL_KEY_REMOTE`，再在服务端环境或密钥存储中设置同名环境变量。页面和服务端响应不会返回密钥。模型连接可以创建多个，每个任务分别在筛选、摘要、翻译中选择连接或关闭。

远程 OpenAI 兼容接口需要同时满足以下条件：

- 在服务端设置 `MODEL_ORIGINS=https://api.example.com`，只列出可信来源，多个来源用逗号分隔。
- 在连接中显式启用远程外发，设置大于零的人民币每日预算，填写已知的元/千 Token 单价。未知价格或没有预算时不会调用。
- 默认只发送公开标题和必要摘要；个人偏好、反馈、阅读记录和密钥不发给模型。默认每个连接每日最多 100 次请求，可用 `MODEL_DAILY_REQUEST_LIMIT` 修改。重试默认最多三次，可用 `MODEL_MAX_ATTEMPTS` 调整。
- 失败、超时、无效输出或预算不足只影响模型辅助，规则版和来源摘要仍可生成日报。不会自动切换到其他收费连接。

Workers AI 属于另一种协议。部署到 Cloudflare 时可在 Wrangler 配置添加 `"ai": {"binding": "AI"}`，再添加协议为 `workers-ai`、绑定名为 `AI` 的连接。它同样需要显式远程授权、已知单价和预算。

### 服务器常驻，Mac 完成 MLX 推理

服务器运行时把连接执行方式设为“Mac 领取任务”，模型地址仍填 Mac 回环上的 `http://127.0.0.1:11234/v1`。服务器只保存连接和排队任务，不访问该回环地址。在 Mac 上配置与服务器相同的 `MAC_TOKEN`，提供服务器 HTTPS 地址后常驻轮询：

```sh
export MAC_SERVER_URL="https://digest.example.com"
export MAC_TOKEN="与服务端一致"
node mac.js
```

`node mac.js --once` 只处理一轮，便于调试。远程地址必须使用 HTTPS；本机测试才用 `http://127.0.0.1:8787`，非回环 HTTP 还需显式设置 `MAC_ALLOW_INSECURE_HTTP=1` 仅用于受控开发。密钥引用在 Mac 本机环境中解析。Mac 通过出站认证领取带过期时间的任务，提交结果时校验任务和租约。Mac 离线时服务器按时用规则和已有摘要出报，迟到结果只补详情，不重发通知。

同机运行服务器时可以直接使用“服务端直接调用”，此时模型也可在服务器能访问的本机 MLX 上执行。跨机混合部署时，页面的“测试”请求由服务器发起，不能代替 Mac 本机检查；服务器的连接配置检查仍会执行，实际推理在 Mac 领取任务后才会发生。

## 部署到 Cloudflare Workers

`worker.js` 使用 Cron Triggers、D1 和静态资源绑定，配置在 `wrangler.jsonc`。先在 Cloudflare 登录并创建数据库，将返回的数据库 ID 替换配置里的占位值。不要把真实 ID 当成密钥，但也不要误覆盖已有数据库。

```sh
npx wrangler login
npx wrangler d1 create bestblogs-personal
# 编辑 wrangler.jsonc 中的 database_id
npx wrangler d1 execute bestblogs-personal --remote --file=schema.sql
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put MAC_TOKEN
npx wrangler deploy
```

需要自定义远程模型时，再通过 Wrangler secret 设置对应的 `MODEL_KEY_*`。`MODEL_ORIGINS` 等普通变量写在配置的 `vars` 中。当前定时器为北京时间 07:00 至 07:55 每五分钟尝试一个来源，07:02 至 07:57 分批处理任务，08:00 定稿。定时器以 UTC 配置。一次调度未完成的来源留在待办状态，后续触发继续；单次失败也会重试。CPU、子请求、D1 读写和队列处理受账户套餐影响，免费额度是否足够要以实际用量为准。当前仓库没有代你创建线上数据库或部署 Worker。

## 备份与迁移

Node 和 Worker 使用相同的存储逻辑。备份包含订阅原文、日报、已刊索引、偏好、反馈和核验证据，不包含模型连接、密钥、租约或排队任务。备份是私有数据，不应提交到 Git。

```sh
# Node SQLite 备份和恢复；导入目标须为空库
node cli.js export > snapshot.json
node cli.js import < snapshot.json

# 将同一份备份导入已建表的 D1
node cli.js sql < snapshot.json > restore.sql
npx wrangler d1 execute bestblogs-personal --remote --file=restore.sql
```

大字段按块保存。D1 导入脚本拆开长字符串，每条 SQL 小于 D1 语句大小限制。迁移后需在目标端重新配置模型连接和密钥。Docker 命名卷用于保留数据库，容器升级前先备份。

## 验证边界

单元和集成测试使用离线样本验证时间窗口、去重、评分、预算、租约、迁移、鉴权和页面接口。`check-d1.js` 可在临时安装 Miniflare 后验证实际 Worker 运行时。真实公开订阅和本机 MLX 模型目录已用于验收；没有付费模型调用，没有加载模型进行推理，也没有部署到线上服务器或 Cloudflare。作者可信度需要长期填写或核验证据才能区分作者，初始的样本不足是正确状态，不是筛选失败。
