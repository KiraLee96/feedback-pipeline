# 干净机器 / 新子域名（standalone 模式）

没有现成站点时用这个：新子域 + 独立 systemd unit + 自动 certbot。

```bash
bash deploy/install.sh --domain=fb.example.com --email=you@example.com --dry-run
bash deploy/install.sh --domain=fb.example.com --email=you@example.com
```

## 它做六件事

1. 代码同步到 `/srv/familytrip-feedback`（`--dir=` 可改）
2. 从 `.env.example` 生成 `.env`（不填值）
3. 装 systemd unit 并启动
4. nginx：先用 `nginx-http-only.conf` 起 80，让 certbot webroot 校验过，再换成完整
   `nginx.conf`（443 + 证书）。**没有证书时直接上完整配置，nginx 会起不来**，所以分两段。
5. crontab：每天 23:30 整理
6. 自检：本机 `/health` + 公网 `https://<域名>/health`

## 前置

- 域名 DNS 已指向本机
- 80 端口对公网开放（certbot 校验用）
- 这台机器上没有同名 `server_name` 的站点

## 和 shared 模式的区别

| | shared | standalone |
|---|---|---|
| 域名 | 复用现有站点，加路径前缀 | 新子域 |
| 进程 | 挂到现有 PM2 | systemd |
| 证书 | 已有 | 脚本自动签 |
| 风险 | 低（只加 location） | 中（新站点、新证书） |
| 适用 | 服务器已经跑着别的东西 | 全新机器 |

**能 shared 就 shared**。新子域名要重新备案（国内）、重新签证书，还要多维护一个站点配置。
