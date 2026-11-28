# 排障

按现象查。日志入口：`pm2 logs familytrip-feedback` 或 `journalctl -u familytrip-feedback -f`。

## 飞书

| 现象 | 原因 / 解法 |
|---|---|
| 飞书后台保存回调地址报错 | 服务没起，或公网访问不到，或 `challenge` 没回。先 `curl -X POST https://<域名>/feishu/event -d '{}'`，应返回 400 `bad json` |
| 事件推送成功但库里没记录 | 日志找 `[feishu] ingest failed`。多半是 `im:message` 权限没通过审核 |
| 群里发消息收不到 | 群聊默认只推 `@机器人` 的消息。私聊不受限 |
| 日志 `decrypt failed` | `FEISHU_ENCRYPT_KEY` 和控制台不一致。先把 Encrypt Key 清空试一次，能通就是它 |
| 图片没落盘 | 缺 `im:resource` 权限，或图片超 4MB |
| 飞书说超时 | 飞书要求 3 秒内回包。代码已先回 200 再后台入库；若仍超时，看是不是 nginx `proxy_read_timeout` 太短 |

## 采集

| 现象 | 原因 |
|---|---|
| 小程序提交 413 | nginx 外层 `client_max_body_size` 太小，snippet 里每个 location 要单独抬高 |
| 小程序提交失败但本机 curl 正常 | 小程序后台「服务器域名」没加 request 合法域名；必须是 HTTPS 且已备案 |
| 体验版能测、正式版不行 | 域名白名单只在开发者工具里勾了「不校验」 |

## 整理

| 现象 | 原因 |
|---|---|
| `LLM 401` | `LLM_API_KEY` 没填，或 `LLM_BASE_URL` 少了 `/v1` |
| 模型返回不是 JSON | 换了不支持 `response_format: json_object` 的模型；换掉或去掉该参数 |
| 工单里文件路径瞎猜 | `triage/prompt.md` 的目录约定没写清。宁可让它交空数组 |
| 每个 cluster 都被压住 | 看日志里 `压住 xxx：<原因>`。多是模型没给 `acceptance` |

## 建 issue

| 现象 | 原因 |
|---|---|
| 422 | 仓库缺 `feedback` / `P0` 这类标签，`node scripts/doctor.js --fix-labels` |
| 401 | token 过期或没 `issues:write` |
| 404 | `ISSUES_REPO` 格式应是 `owner/repo`，且 token 能访问该仓库 |
| 一晚上冒出好几个 PR | `MAX_ISSUES_PER_RUN` 太大，调回 2~3 |

## nginx

| 现象 | 原因 |
|---|---|
| `nginx -t` 报 certificate not found | standalone 模式下证书没签成，先只用 `nginx-http-only.conf` |
| 改完 nginx 后别的服务 404 | include 插错 server 块了。用 `deploy/apply-nginx.js` 插，它只认 `listen 443` 那块，并会备份 `.bak` |
| 502 | 8787 没进程。`pm2 describe familytrip-feedback` 看一眼 |
