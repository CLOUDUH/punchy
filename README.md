# Punchy

一个自托管、单管理员的网页打卡工具。容器内用 Chromium 打开网页，按任务保存登录状态。所有日常配置都在中文网页中完成，无需数据库、定时器容器或必填环境变量。

[![构建与测试](https://github.com/CLOUDUH/punchy/actions/workflows/container.yml/badge.svg)](https://github.com/CLOUDUH/punchy/actions/workflows/container.yml)

## 通过 Portainer 部署

适用于 Docker Standalone。首次使用前，在 [Actions](https://github.com/CLOUDUH/punchy/actions) 确认镜像发布成功，确保主机可以拉取 `ghcr.io/clouduh/punchy:latest`。私有镜像需要先在 Portainer 设置 GHCR 凭据。

1. 打开 **Stacks → Add stack**，名称填写 `punchy`。
2. 选择 **Repository**，仓库地址填写 `https://github.com/CLOUDUH/punchy.git`，分支填写 `refs/heads/main`，Compose 路径填写 `compose.yaml`。也可选择 **Web editor** 并粘贴 [compose.yaml](./compose.yaml) 全文。端口冲突时修改 `9185:8080` 左边的数字。点击 **Deploy the stack**。
3. 在 **Containers → punchy 对应的容器 → Logs** 找到本次启动打印的 12 位 `setup code`。在可信网络打开 `http://主机IP:9185`，输入设置码并创建至少 10 位管理密码。初始化前重启会换码。初始化后不再需要设置码。
4. 初次登录后先在“任务看板”配置和验证网站，确认后再启用。运行记录在“执行记录”，通知和时区在“系统设置”。

### 直接使用 Docker Compose

```sh
git clone https://github.com/CLOUDUH/punchy.git
cd punchy
docker compose pull
docker compose up -d
```

若 GHCR 尚未发布或无法拉取，可在源码目录运行 `docker compose -f compose.local.yaml up -d --build`。构建主机需能连接 Docker Hub、Debian 软件源和 npm。

也可以用 Node.js 24 运行 `node scripts/portainer.mjs` 生成单文件构建包。在 Portainer 的 **Images → Build a new image → Upload** 上传生成的 `dist/Dockerfile`，镜像名填写 `punchy:local`。构建成功后在同一主机用 `dist/stack.yaml` 创建 Stack。仓库根目录的 Dockerfile 需要完整源码上下文。

参考 [Portainer 镜像构建](https://docs.portainer.io/user/docker/images/build) 和 [Stack 创建](https://docs.portainer.io/user/docker/stacks/add)。

## 115 好运天天见

- 截至 2027 年 2 月 19 日首次初始化时，看板预置一个暂停的任务。也可在“新建任务”里选择 115 模板。避免同时启用多个指向同一账号同一活动的任务。
- 点“登录网站”，核对画面上方的域名后，在远程浏览器里用手机扫码。需要时点击网站的登录入口。看到登录后的网页再点“保存登录并关闭”。若登录后跳到其他页面，检查时会重新打开活动地址。
- 点“检查状态”。显示“已打卡”表明已识别当天的报名结果，显示“可执行”表明找到了候选按钮。这个检查不会主动点击任务按钮。页面访问本身可能改变网站会话。
- 首次遇到尚未报名的一天，建议保持暂停，先检查、手动“立即执行”一次，再到网站查看真实结果。确认成功后再开启卡片右上角开关。活动页结构或文字变化时，请先暂停。可在编辑页修改实际按钮文字。若页面日期、结构或报名范围不匹配，程序会停止操作。
- 默认只在北京时间 08:30、12:30、18:30、22:30 调度。截止日期为 2027-02-19（含），可以修改。仅核对“好运天天见”的当日报名与成功标志，不操作其他促销、购买和周五活动，不查中奖。请自行核对活动有效期及自动化参与规则。

## 其他网站

点“新建任务 → 通用网页”。以下是示例，按目标网站修改。

| 设置 | 示例 | 用途 |
|---|---|---|
| 网页地址 | `https://example.org/checkin` | 使用登录后最终地址，包含正确的 www 和协议 |
| 步骤 1 | 点击文字 · 签到 | 精确匹配唯一的可见按钮文字 |
| 步骤 2（如需） | 等待文字 · 确认签到 | 等待确认框 |
| 步骤 3（如需） | 点击 CSS · `button.confirm` | 点击唯一的可见目标 |
| 成功标志 | 今日已签到 | 使用仅当日成功后才出现的可见文字 |
| 未登录提示 | 请先登录 | 出现时请求人工登录 |
| 页面范围 | `#checkin-panel` | 可选，限制步骤和成功标志所在区域 |
| 内嵌页面 | `iframe#main` | 可选，选择单层 iframe |

支持最多 12 步。文字点击完整匹配，等待文字和成功标志按包含匹配；可在文字中使用 `{{date}}` 表示当地 YYYY-MM-DD。也可添加最多 10000 毫秒的等待步骤。建议使用稳定且唯一的范围和具体的成功提示，避免把历史记录、说明或“未签到”中的“签到”认作成功。

每个任务都要单独登录。登录窗口支持点击、滚动和文字输入，5 分钟无操作或打开满 20 分钟自动保存并关闭。先在远程网页内选择输入框，再在下方输入文字并点“输入”。检查状态只验证第一项非延时步骤及当前状态，不预演所有后续步骤。首次实际执行应核对结果。仅在获准自动操作的可信网站使用。

## 调度与通知

- 时间按任务本地日计算，115 固定北京时间，其余任务使用系统设置中的时区。可选星期、起止日期和每天 1 至 8 个时间。容器需持续运行。一次只用一个浏览器，其他任务等待。调度约每 10 秒检查一次。
- 首次启用、重启或错过时段时，只补当天最近一次到期的任务。当天成功或确认已打卡后不再执行。点击前失败可在下个时段重试。如果点击后结果不明或执行时中断，状态为“需核对”，暂停当天自动重试。核对后可手动执行。手动执行忽略暂停和星期设置，仍遵守起止日期及当天完成限制。
- 最近 500 条记录全局共享。“检查状态”不消耗执行次数。通知默认关闭，可选择仅异常或全部执行结果。填写能接收 HTTPS POST 的公网 Webhook，保存后点“发送测试”。示例请求体为 `{"title":"Punchy · 已完成","body":"任务名 · 日期 时间和执行摘要","status":"success"}`。以 HTTP 2xx 判断送达，第三方服务有特定格式时需自行配置转换。不会推送 Cookie、网页截图或密码。
- 删除任务会删除关联登录信息和执行记录。网页端不能还原。请先备份。

## 数据与安全

- 命名卷 `punchy-data` 对应容器 `/data`。用同一卷更新镜像可保留配置。备份时停容器并完整备份该卷，恢复时确认容器内 node 用户可写。不要同时启动两个实例共用一个卷。
- 任务和记录保存在 `db.json`，登录数据在 `profiles/`，包括 Cookie、localStorage、IndexedDB。管理密码使用加盐 scrypt 摘要，网站会话和 Webhook 地址按明文保存在卷中，具有卷权限的人可能使用网站账号。请保护主机、日志和备份，不要上传数据卷。
- 默认 HTTP 端口映射到主机网络，限制仅可信设备访问。建议使用 HTTPS 反向代理或 VPN，代理保留原始 Host（含非默认端口）并传递 X-Forwarded-Proto。不要直接暴露公网。后台管理会话有效期 12 小时。
- 仅面向公网 HTTP(S) 站点。浏览器代理限制本地地址及私网解析，使用 Fake-IP 的网络可能需要为容器设置真实 DNS。该限制不能代替防火墙。Linux 容器以普通用户运行，丢弃额外权限，Chromium 自身沙箱关闭。只添加可信网页，不要给容器挂载 Docker 套接字或额外敏感目录。
- 自动步骤要求顶层页面保持配置的源。登录窗口允许跨站认证。服务工作线程、依赖 sessionStorage 的登录、通行密钥、复杂拖动、跨窗口操作、验证码或要求真人交互的网站可能无法自动完成。不要绕过站点安全验证。会话过期时请手动重新登录。

## 更新和回退

- [构建工作流](.github/workflows/container.yml) 在拉取请求中运行测试。推送到 main 后，通过测试的版本会构建 linux/amd64 和 linux/arm64 镜像，发布 `latest` 和 `sha-<前12位提交哈希>`。推送 v 开头的版本标签可发布对应版本。镜像发布需要 GitHub Packages 写权限。
- 在 Portainer 更新原 Stack，选择重新拉取镜像并重建。使用命令行时在仓库目录运行 `git pull --ff-only`、`docker compose pull` 和 `docker compose up -d`。镜像发布后，运行中的容器不会自行更新。
- 更新前备份数据卷。需要回退时，选择已发布的旧版标签并重新部署。保留原有的 `punchy-data` 卷。
- 仅提交公开源码、依赖清单、测试和通用部署模板。请将个人配置、登录会话与备份放在数据卷或 Git 已忽略的目录。不要将密码、令牌、Webhook 或私有地址写入受版本管理的模板。

## 本地开发

使用 Node.js 24、npm 和已安装的 Chrome 或 Chromium。执行 `npm ci`，按需指定 `CHROME_PATH`，用 `npm test` 运行测试。开发启动命令为 `DATA_DIR=./data PORT=9185 npm start`。Docker 部署无需填写这些变量。测试使用临时数据和离线站点，不提交真实报名。
