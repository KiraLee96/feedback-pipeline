#!/usr/bin/env bash
#
# familytrip 反馈流水线 · 一键部署（在服务器上以 root 运行）
#
#   bash deploy/install.sh --domain=fb.example.com --email=you@example.com
#   bash deploy/install.sh --domain=fb.example.com --dry-run
#
# 做什么：同步代码 → 生成 .env → 装 systemd → 配 nginx + 证书 → 写 crontab
# 不做：不替你填密钥，不改你已有的 nginx 站点
#
set -euo pipefail

DOMAIN=""
EMAIL=""
DIR="/srv/familytrip-feedback"
RUNUSER=""
DRY=0

for a in "$@"; do
  case "$a" in
    --domain=*) DOMAIN="${a#*=}" ;;
    --email=*)  EMAIL="${a#*=}" ;;
    --dir=*)    DIR="${a#*=}" ;;
    --user=*)   RUNUSER="${a#*=}" ;;
    --dry-run)  DRY=1 ;;
    *) echo "未知参数：$a"; exit 1 ;;
  esac
done

die()  { echo "错误：$*" >&2; exit 1; }
step() { echo; echo "== $*"; }
run()  { if [ "$DRY" = "1" ]; then echo "  + $*"; else eval "$@"; fi }

# 用 | 当分隔符，避免路径里出现 # 时炸掉
render() {
  local tpl="$1" out="$2"
  if [ "$DRY" = "1" ]; then
    echo "  + render $tpl → $out"
  else
    sed -e "s|__DOMAIN__|${DOMAIN}|g" \
        -e "s|__DIR__|${DIR}|g" \
        -e "s|__NODE__|${NODE}|g" \
        -e "s|__RUNUSER__|${RUNUSER}|g" \
        "$tpl" > "$out"
  fi
}

[ -n "$DOMAIN" ] || die "必须给 --domain（建议子域，如 fb.example.com）"
[ "$(id -u)" = "0" ] || die "需要 root"
command -v node >/dev/null 2>&1 || die "没装 node，先装 Node 20+"
NODE="$(command -v node)"
NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "node 版本太低（$("$NODE" -v)），需要 20+"
RUNUSER="${RUNUSER:-$(id -un)}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"

echo "域名    $DOMAIN"
echo "目录    $DIR"
echo "运行者  $RUNUSER"
echo "node    $("$NODE" -v)"
[ "$DRY" = "1" ] && echo "模式    演练（不改系统）"

# ---------------------------------------------------------------- 1. 代码
step "1/6 同步代码"
# 就地跑时源和目标同一路径，不能 tar 自己拷自己
if [ -d "$DIR" ] && [ "$(cd "$DIR" && pwd -P)" = "$(cd "$SRC" && pwd -P)" ]; then
  echo "  代码已在 $DIR，跳过同步"
else
  run "mkdir -p '$DIR'"
  run "tar -C '$SRC' -cf - \
  --exclude=./.git --exclude=./data --exclude=./state --exclude=./outbox \
  --exclude=./.env --exclude=./node_modules --exclude=./.tmp-smoke-data . \
  | tar -C '$DIR' -xf -"
fi
run "mkdir -p '$DIR/data' '$DIR/state' '$DIR/outbox'"
run "chown -R '$RUNUSER': '$DIR'"

# ---------------------------------------------------------------- 2. 配置
step "2/6 配置"
if [ -f "$DIR/.env" ]; then
  echo "  已存在 .env，保留不动"
else
  run "cp '$DIR/.env.example' '$DIR/.env'"
  run "chmod 600 '$DIR/.env'"
  echo "  已生成 .env —— 待填飞书 App ID/Secret/Token、LLM Key、仓库信息"
fi

# ---------------------------------------------------------------- 3. systemd
step "3/6 systemd"
render "$SRC/deploy/familytrip-feedback.service" /etc/systemd/system/familytrip-feedback.service
run "systemctl daemon-reload"
run "systemctl enable familytrip-feedback"

if [ "$DRY" = "1" ]; then
  echo "  + systemctl restart familytrip-feedback"
else
  systemctl restart familytrip-feedback || true
  sleep 1
  if systemctl is-active --quiet familytrip-feedback; then
    echo "  服务已启动"
  else
    echo "  服务没起来，看日志：journalctl -u familytrip-feedback -n 40"
  fi
fi

# ---------------------------------------------------------------- 4. nginx
step "4/6 nginx"
command -v nginx >/dev/null 2>&1 || die "没装 nginx（apt install nginx / yum install nginx）"

run "mkdir -p /var/www/certbot /etc/nginx/conf.d"
CONF=/etc/nginx/conf.d/familytrip-feedback.conf
CERT_DIR="/etc/letsencrypt/live/$DOMAIN"

if [ -d "$CERT_DIR" ]; then
  echo "  证书已存在，直接上完整配置"
else
  echo "  没有证书，先起 HTTP 阶段让 certbot 校验"
  render "$SRC/deploy/nginx-http-only.conf" "$CONF"
  run "nginx -t"
  run "systemctl reload nginx"

  if ! command -v certbot >/dev/null 2>&1; then
    echo "  装 certbot…"
    if command -v apt-get >/dev/null 2>&1; then
      run "apt-get update -qq && apt-get install -y -qq certbot"
    elif command -v yum >/dev/null 2>&1; then
      run "yum install -y certbot"
    else
      die "装不了 certbot，请手动签发证书后重跑"
    fi
  fi

  EMAIL_FLAG="--register-unsafely-without-email"
  [ -n "$EMAIL" ] && EMAIL_FLAG="-m $EMAIL"
  echo "  签发证书（要求：$DOMAIN 的 DNS 已指向本机，80 端口对公网开放）"
  run "certbot certonly --webroot -w /var/www/certbot -d '$DOMAIN' --non-interactive --agree-tos $EMAIL_FLAG"
fi

render "$SRC/deploy/nginx.conf" "$CONF"
run "nginx -t"
run "systemctl reload nginx"

# ---------------------------------------------------------------- 5. 定时整理
step "5/6 每晚整理"
CRON="30 23 * * * cd $DIR && AUTO_PUSH=1 $NODE triage/run.js >> /var/log/familytrip-triage.log 2>&1"
if [ "$DRY" = "1" ]; then
  echo "  + crontab: $CRON"
else
  ( crontab -l 2>/dev/null | grep -v 'triage/run.js' || true; echo "$CRON" ) | crontab -
  echo "  已写入 crontab：每天 23:30"
fi

# ---------------------------------------------------------------- 6. 自检
step "6/6 自检"
if [ "$DRY" = "1" ]; then
  echo "  + curl http://127.0.0.1:8787/health"
  echo "  + curl https://$DOMAIN/health"
else
  sleep 1
  printf '  本机 /health： '
  curl -fsS --max-time 5 http://127.0.0.1:8787/health || printf '（服务没起来）'
  printf '\n  公网 https：   '
  curl -fsS --max-time 8 "https://$DOMAIN/health" || printf '（nginx 或证书还没通）'
  printf '\n'
fi

cat <<EOF

────────────────────────────────────────
部署完成。接下来三件事：

1) 填密钥
   nano $DIR/.env
   $NODE $DIR/scripts/doctor.js     # 全绿再往下

2) 飞书开放平台 → 你的应用 → 事件与回调
   请求地址： https://$DOMAIN/feishu/event
   订阅事件： im.message.receive_v1

3) 重启并观察
   systemctl restart familytrip-feedback
   journalctl -u familytrip-feedback -f
────────────────────────────────────────
EOF
