#!/usr/bin/env bash
#
# 把反馈流水线挂到已有的 FamilyTrip 站点上（不新建子域名、不动现有服务）
#
#   bash deploy/install-shared.sh                      # 先看会做什么
#   bash deploy/install-shared.sh --apply-nginx        # 连 nginx 一起改
#
# 前提：这台机器上 api.familytripallinone.cn 已经跑通（nginx + certbot + pm2）。
# 我们只是加三个路径前缀和一个小进程，不碰 food-api(:5050) 和 XLFamily(:3000)。
#
set -euo pipefail

DIR=""
DOMAIN=""
NGINX_CONF=""
PORT="8787"
APPLY_NGINX=0
DRY=0

for a in "$@"; do
  case "$a" in
    --dir=*)         DIR="${a#*=}" ;;
    --domain=*)      DOMAIN="${a#*=}" ;;
    --nginx-conf=*)  NGINX_CONF="${a#*=}" ;;
    --port=*)        PORT="${a#*=}" ;;
    --apply-nginx)   APPLY_NGINX=1 ;;
    --dry-run)       DRY=1 ;;
    *) echo "未知参数：$a"; exit 1 ;;
  esac
done

die()  { echo "错误：$*" >&2; exit 1; }
step() { echo; echo "== $*"; }
run()  { if [ "$DRY" = "1" ]; then echo "  + $*"; else eval "$@"; fi }
SUDO=""; [ "$(id -u)" = "0" ] || SUDO="sudo"

[ "$(id -u)" = "0" ] || command -v sudo >/dev/null || die "非 root 且没有 sudo"
command -v node  >/dev/null || die "没装 node"
command -v pm2   >/dev/null || die "没装 pm2（npm i -g pm2）"
node -e 'if (+process.versions.node.split(".")[0] < 20) process.exit(1)' || die "node 需要 20+"

NODE="$(command -v node)"
SRC="$(cd "$(dirname "$0")/.." && pwd)"

# 就地部署是默认姿势：脚本所在目录就是目标目录
[ -n "$DIR" ] || DIR="$SRC"
[ -n "$DOMAIN" ]    || die "缺 --domain=你的站点域名（例：--domain=api.example.com）"
[ -n "$NGINX_CONF" ] || die "缺 --nginx-conf=站点配置绝对路径（例：--nginx-conf=/etc/nginx/sites-available/your-site）"
[ -f "$NGINX_CONF" ] || die "找不到 $NGINX_CONF，确认这是不是那台跑 $DOMAIN 的机器"

echo "目录    $DIR"
echo "站点    $DOMAIN  ($NGINX_CONF)"
echo "端口    $PORT"
echo "node    $($NODE -v)"
[ "$DRY" = "1" ] && echo "模式    演练"

# ---------------------------------------------------------------- 1. 代码
step "1/6 同步代码"
# 在目标目录里就地跑时，SRC 和 DIR 是同一个路径 —— 绝不能 tar 自己拷自己
# （会套娃 + "file changed as we read it"，pipefail 下直接中断）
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

# ---------------------------------------------------------------- 2. 配置
step "2/6 配置"
if [ -f "$DIR/.env" ]; then
  echo "  已有 .env，保留"
else
  run "cp '$DIR/.env.example' '$DIR/.env'"
  run "chmod 600 '$DIR/.env'"
  echo "  已生成 .env，待填飞书 / 模型 / 仓库密钥"
fi
# 端口写进 .env，PM2 配置也读它
run "grep -q '^FEEDBACK_PORT=' '$DIR/.env' 2>/dev/null || echo 'FEEDBACK_PORT=$PORT' >> '$DIR/.env'"

# ---------------------------------------------------------------- 3. PM2
step "3/6 PM2"
run "mkdir -p '$DIR/data/logs'"
if [ "$DRY" = "0" ]; then
  pm2 start "$DIR/deploy/pm2.feedback.config.js" --update-env >/dev/null 2>&1 \
    || pm2 restart familytrip-feedback --update-env
  pm2 save >/dev/null 2>&1 || true
  sleep 1
  pm2 describe familytrip-feedback >/dev/null 2>&1 && echo "  pm2 已接管 familytrip-feedback" || echo "  pm2 没起来，看 pm2 logs familytrip-feedback"
else
  echo "  + pm2 start $DIR/deploy/pm2.feedback.config.js"
fi

# ---------------------------------------------------------------- 4. nginx
step "4/6 nginx"
run "$SUDO mkdir -p /etc/nginx/snippets /var/www/html"
run "$SUDO cp '$DIR/deploy/nginx-snippet.conf' /etc/nginx/snippets/familytrip-feedback.conf"

if [ "$APPLY_NGINX" = "1" ]; then
  if [ "$DRY" = "1" ]; then
    echo "  + node deploy/apply-nginx.js --conf=$NGINX_CONF --dry-run"
  else
    $SUDO node "$DIR/deploy/apply-nginx.js" --conf="$NGINX_CONF" || die "插入失败"
    if $SUDO nginx -t; then
      $SUDO systemctl reload nginx
      echo "  nginx 已重载"
    else
      echo "  nginx -t 失败，回滚"
      $SUDO cp "$NGINX_CONF.bak" "$NGINX_CONF"
      $SUDO nginx -t && $SUDO systemctl reload nginx
      die "配置有误，已回滚到修改前"
    fi
  fi
else
  cat <<EOF

  这一段要你手动做（改生产 nginx 我不替你拍板）：

  1) $SUDO cp $DIR/deploy/nginx-snippet.conf /etc/nginx/snippets/familytrip-feedback.conf
  2) 在 $NGINX_CONF 的 443 server 块里加一行：
       include /etc/nginx/snippets/familytrip-feedback.conf;
  3) $SUDO nginx -t && $SUDO systemctl reload nginx

  或者直接重跑： bash deploy/install-shared.sh --apply-nginx
  （会先备份成 $NGINX_CONF.bak，nginx -t 失败自动回滚）

EOF
fi

# ---------------------------------------------------------------- 5. cron
step "5/6 每晚整理"
CRON="30 23 * * * cd $DIR && AUTO_PUSH=1 $NODE triage/run.js >> $DIR/data/logs/triage.log 2>&1"
if [ "$DRY" = "1" ]; then
  echo "  + crontab: $CRON"
else
  ( crontab -l 2>/dev/null | grep -v 'triage/run.js' || true; echo "$CRON" ) | crontab -
  echo "  已写入 crontab：每天 23:30"
fi

# ---------------------------------------------------------------- 6. 自检
step "6/6 自检"
if [ "$DRY" = "1" ]; then
  echo "  + curl http://127.0.0.1:$PORT/health"
else
  sleep 1
  printf '  本机  /health： '
  curl -fsS --max-time 5 "http://127.0.0.1:$PORT/health" || printf '（没起来，pm2 logs familytrip-feedback）'
  printf '\n  公网 /feishu/： '
  curl -fsS -o /dev/null -w '%{http_code}' --max-time 8 "https://$DOMAIN/feishu/event" -X POST -d '{}' -H 'content-type: application/json' || printf '（nginx 还没配）'
  printf '\n'
fi

cat <<EOF

────────────────────────────────────────
接下来：

1) 填密钥
   nano $DIR/.env
   $NODE $DIR/scripts/doctor.js

2) 飞书开放平台 → 事件与回调
   请求地址： https://$DOMAIN/feishu/event
   订阅事件： im.message.receive_v1

3) 重启并看日志
   pm2 restart familytrip-feedback
   pm2 logs familytrip-feedback
────────────────────────────────────────
EOF
