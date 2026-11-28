# 挂到已有站点上（shared 模式）

目标机器已经跑着 HTTPS 站点、nginx、PM2，只是要加一条流水线。
**不新建子域名、不碰别的服务、不加新证书。**

先摸清这五件事，再动手：

| 要查清楚 | 怎么查 |
|---|---|
| 站点域名 | nginx 配置里的 `server_name` |
| nginx 站点配置文件路径 | `ls /etc/nginx/sites-available/`（也可能是 `/etc/nginx/conf.d/`） |
| 主应用用 PM2 还是 systemd | `pm2 list` |
| 同机还有哪些服务在跑 | `ss -lntp`；**别占它们的端口和路径前缀** |
| 外层 `client_max_body_size` 多大 | 决定截图能不能传 |

## 路径前缀选哪几个

避开所有已有前缀，尤其是 `location /`（兜底反代）和静态资源目录：

| 前缀 | 用途 |
|---|---|
| `/feishu/` | 飞书事件回调 |
| `/fb-api/` | 小程序反馈页、崩溃上报 |
| `/fb-media/` | 截图证据 |

以本项目验证过的例子：宿主的 `location /` 会把所有未匹配请求转给主应用，
所以前缀必须足够特殊；`client_max_body_size` 只有 1m，必须在 location 内单独抬高。

## 步骤

```bash
# 1) 拷到目标机（或直接 git clone）
scp -r assets/toolkit ubuntu@<host>:/home/ubuntu/<project>-feedback

# 2) 演练
cd /home/ubuntu/<project>-feedback
bash deploy/install-shared.sh \
  --domain=api.example.com \
  --nginx-conf=/etc/nginx/sites-available/your-site \
  --dry-run

# 3) 正式跑（--apply-nginx 会先备份，nginx -t 失败自动回滚）
bash deploy/install-shared.sh \
  --domain=api.example.com \
  --nginx-conf=/etc/nginx/sites-available/your-site \
  --apply-nginx
```

`--dir` 默认就是脚本所在目录（就地部署）。脚本做六件事：同步代码 → 生成 `.env` →
`pm2 start deploy/pm2.feedback.config.js` → 装 nginx snippet 并 include 进 443 块 →
写 crontab（23:30）→ 自检。

## 不能自动做、也没法替你做的

- **填密钥**：`.env` 里的飞书 App ID/Secret、LLM Key、仓库 token。用 `node scripts/setup-env.js`。
- **飞书控制台**：事件订阅地址填 `https://<域名>/feishu/event`，订阅 `im.message.receive_v1`。
- **仓库标签**：`node scripts/doctor.js --fix-labels` 会自动建好，但 token 得有 `issues:write`。

## 四个坑（都踩过）

1. **外层 `client_max_body_size` 通常只有 1m**（给 JSON API 用的），反馈带截图会 413。
   `nginx-snippet.conf` 里每个 location 内部都抬到 12m —— 不写就会被外层掐掉。
2. **PM2 用独立配置文件**。别改用户现有的 `ecosystem.config.js`，那里面常含生产凭证和别的 app。
   `pm2 start deploy/pm2.feedback.config.js` 起一个独立 app 就行。
3. **共机内存有限**。默认给 96M 堆、160M 软上限。零依赖纯 stdlib 正常只占 40~60M，
   但别让它无限涨，尤其是 2G 的机器上还跑着别的服务。
4. **别用 sed 改 nginx**。`deploy/apply-nginx.js` 按花括号配对找「含 `listen 443` 的那个
   server 块」，只会插那一处，并且生成 `.bak`。手写 sed 很容易插进第一个 server 块，
   把同机另一个站点搞挂。

## 验证

```bash
curl http://127.0.0.1:8787/health                          # 本机
curl -X POST https://<域名>/feishu/event -d '{}' -H 'content-type: application/json'
# 期望 200 或 400（说明 nginx 转到了服务，只是没带 challenge）
```

飞书后台点「保存」时会立刻发一次 `challenge`，服务得活着，否则保存失败。
