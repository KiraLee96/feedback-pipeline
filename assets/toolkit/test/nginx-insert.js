/**
 * nginx 配置插入测试（Windows 上没有 nginx，只验证文本层面）。
 *   node test/nginx-insert.js
 *
 * 注意：这里直接 require 那个模块，不走 child_process —— 沙箱里 spawn 带管道的子进程
 * 会 EPERM，而"调用逻辑是否正确"根本不需要真的起进程。
 */
const fs = require('node:fs')
const path = require('node:path')
const { applyNginxUpdate } = require('../deploy/apply-nginx')

const dir = path.join(__dirname, '.tmp-nginx')
fs.mkdirSync(dir, { recursive: true })
const conf = path.join(dir, 'family-trip')

// 结构上模仿 FamilyTrip 真实站点：一个带 default_server 的 80 块（food-api）、
// 一个 80 跳转块、一个 443 块，块里有嵌套花括号和 = 精确匹配
const fixture = `
# 共机红线：别动 food-api
server {
    listen 80 default_server;
    server_name 82.156.30.50;
    location /api/ { proxy_pass http://127.0.0.1:5050; }
}

server {
    listen 80;
    server_name api.familytripallinone.cn;
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    http2 on;
    server_name api.familytripallinone.cn;
    ssl_certificate /etc/letsencrypt/live/api.familytripallinone.cn/fullchain.pem;

    location /media-files/upload {
        proxy_pass http://127.0.0.1:3010;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location = /health {
        proxy_pass http://127.0.0.1:3010/health;
    }
}
`.trim()
fs.writeFileSync(conf, fixture, 'utf8')

let failed = 0
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) failed++
}

const r1 = applyNginxUpdate(conf)
const after = fs.readFileSync(conf, 'utf8')
const lines = after.split('\n')
const incIdx = lines.findIndex((l) => l.includes('familytrip-feedback.conf'))

ok('第一次插入', r1.changed === true)
ok('插入了 include 行', incIdx > -1)
ok('落在 443 块内', lines.slice(0, incIdx).filter((l) => /listen\s+[^;]*443/.test(l)).length === 1)
ok('80 块没被碰', lines.slice(0, incIdx).filter((l) => /listen\s+80/.test(l)).length === 2)
ok('food-api 还在', after.includes('127.0.0.1:5050'))
ok('include 在最外层 server 的末尾前', /familytrip-feedback\.conf;\s*\n\}/.test(after))

const bal = [...after].reduce((n, ch) => n + (ch === '{' ? 1 : ch === '}' ? -1 : 0), 0)
ok('花括号平衡', bal === 0, `balance=${bal}`)

const r2 = applyNginxUpdate(conf)
ok('重复执行幂等', r2.changed === false)
ok('备份已生成', fs.existsSync(conf + '.bak'))
ok('备份是原文', fs.readFileSync(conf + '.bak', 'utf8') === fixture)

const conf2 = path.join(dir, 'dry')
fs.writeFileSync(conf2, fixture, 'utf8')
const rd = applyNginxUpdate(conf2, { dryRun: true })
ok('dry-run 不落盘', rd.dryRun === true && fs.readFileSync(conf2, 'utf8') === fixture)

let threw = false
try { applyNginxUpdate(path.join(dir, 'nope')) } catch { threw = true }
ok('文件不存在时报错', threw)

fs.rmSync(dir, { recursive: true, force: true })
console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
process.exit(failed ? 1 : 0)
